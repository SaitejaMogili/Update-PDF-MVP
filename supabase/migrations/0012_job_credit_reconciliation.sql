-- ============================================================
-- 0012 — Job state machine + credit reconciliation (BUG-039, BUG-035)
--
-- Problem: a tool request is charged, then processed inside one HTTP request.
-- If the server is killed (Vercel timeout, crash, deploy) after the charge and
-- before the refund, the user loses the credits and the job stays
-- "processing" forever.
--
-- After this migration:
--   * start_tool_job()   creates the job AND charges for it in one transaction;
--                        the ledger row carries the job id.
--   * complete_tool_job() marks a job done only if it is still processing, not
--                        refunded and not past expires_at (a late success can't
--                        deliver output after — or instead of — a refund).
--   * fail_tool_job()    marks a job failed and refunds it — at most once.
--   * reconcile_expired_tool_jobs() fails + refunds jobs past expires_at.
--                        Safe to run any number of times, concurrently.
--   * heartbeat_tool_job() records progress and can extend a job's deadline
--                        up to a hard cap (for future long-running workers).
--   * Unique indexes make a second charge or refund for the same job impossible.
--   * Users can no longer insert/update tool_jobs directly (reads only).
--
-- Compatible with 0009 (uses debit_credits/refund_credits, service-role only),
-- 0010 (billing untouched) and 0011 (storage untouched).
-- Jobs created by older code (no expires_at) are never auto-refunded here,
-- because those routes refund themselves; see the runbook for reviewing them.
--
-- NOT APPLIED to the live database — apply only with founder approval
-- (docs/DATABASE_MIGRATION_RUNBOOK.md, section 0012).
-- ============================================================

-- ── tool_jobs: lifecycle columns ────────────────────────────
alter table public.tool_jobs
  add column if not exists heartbeat_at timestamptz,
  add column if not exists expires_at   timestamptz,
  add column if not exists refunded_at  timestamptz,
  add column if not exists failure_code text,
  add column if not exists updated_at   timestamptz default now();

-- Allowed states. NOT VALID: legacy rows are left alone, new writes are checked.
alter table public.tool_jobs drop constraint if exists tool_jobs_status_check;
alter table public.tool_jobs
  add constraint tool_jobs_status_check
  check (status in ('queued', 'processing', 'done', 'failed')) not valid;

create index if not exists tool_jobs_expiring_idx
  on public.tool_jobs (expires_at)
  where status in ('queued', 'processing') and expires_at is not null;

-- ── state machine ───────────────────────────────────────────
--   queued → processing | failed
--   processing → done | failed
--   done, failed: final
-- refunded_at can be set once and never cleared; money fields never change.
create or replace function public.enforce_tool_job_transition()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status is distinct from old.status then
    if not (
         (old.status = 'queued'     and new.status in ('processing', 'failed'))
      or (old.status = 'processing' and new.status in ('done', 'failed'))
    ) then
      raise exception 'invalid tool job transition % -> %', old.status, new.status
        using errcode = '23514';
    end if;
  end if;
  if old.refunded_at is not null and new.refunded_at is distinct from old.refunded_at then
    raise exception 'refunded_at cannot change once set' using errcode = '23514';
  end if;
  if new.credits_charged is distinct from old.credits_charged
     or new.user_id is distinct from old.user_id then
    raise exception 'job owner and charge cannot change' using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists enforce_tool_job_transition on public.tool_jobs;
create trigger enforce_tool_job_transition
  before update on public.tool_jobs
  for each row execute function public.enforce_tool_job_transition();

-- ── one charge and one refund per job, enforced by the database ──
create unique index if not exists credit_ledger_one_charge_per_job
  on public.credit_ledger (reference_id)
  where reason like 'job_charge:%';

create unique index if not exists credit_ledger_one_refund_per_job
  on public.credit_ledger (reference_id)
  where reason like 'job_refund:%';

-- ── users: read their jobs, never write them ────────────────
-- (All job writes go through the service-role functions below.)
drop policy if exists "users insert own jobs" on public.tool_jobs;
drop policy if exists "users update own jobs" on public.tool_jobs;
revoke insert, update, delete on table public.tool_jobs from anon, authenticated;

-- ── start: create job + charge, atomically ──────────────────
create or replace function public.start_tool_job(
  p_user_id        uuid,
  p_tool           text,
  p_cost           int,
  p_input_file_ids uuid[] default null,
  p_params         jsonb  default null,
  p_ttl_seconds    int    default 360
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job   uuid := gen_random_uuid();
  v_debit jsonb;
  v_exp   timestamptz;
begin
  if p_tool is null or p_tool !~ '^[a-z0-9-]{1,64}$' then
    return jsonb_build_object('ok', false, 'error', 'invalid_tool');
  end if;
  if p_ttl_seconds is null or p_ttl_seconds < 30 or p_ttl_seconds > 86400 then
    return jsonb_build_object('ok', false, 'error', 'invalid_ttl');
  end if;

  -- Locks the profile row, checks the balance, writes the ledger row (reference = job id).
  v_debit := public.debit_credits(p_user_id, p_cost, 'job_charge:' || p_tool, v_job);
  if not coalesce((v_debit ->> 'ok')::boolean, false) then
    return jsonb_build_object('ok', false, 'error', v_debit ->> 'error', 'balance', v_debit -> 'balance');
  end if;

  v_exp := now() + make_interval(secs => p_ttl_seconds);
  insert into public.tool_jobs
    (id, user_id, tool_slug, input_file_ids, params, status, credits_charged,
     started_at, heartbeat_at, expires_at)
  values
    (v_job, p_user_id, p_tool, p_input_file_ids, p_params, 'processing', p_cost,
     now(), now(), v_exp);
  -- Any error above raises and rolls back the charge with it.

  return jsonb_build_object('ok', true, 'job_id', v_job, 'balance', v_debit -> 'balance', 'expires_at', v_exp);
end;
$$;

-- ── heartbeat: record progress, optionally extend (capped) ──
create or replace function public.heartbeat_tool_job(
  p_job_id               uuid,
  p_extend_seconds       int default 0,
  p_max_lifetime_seconds int default 3600
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_exp timestamptz;
begin
  update public.tool_jobs
  set heartbeat_at = now(),
      expires_at = greatest(
        expires_at,
        least(now() + make_interval(secs => greatest(coalesce(p_extend_seconds, 0), 0)),
              started_at + make_interval(secs => least(greatest(coalesce(p_max_lifetime_seconds, 3600), 30), 86400))))
  where id = p_job_id and status = 'processing' and refunded_at is null
  returning expires_at into v_exp;

  if v_exp is null then
    return jsonb_build_object('ok', false, 'error', 'not_processing');
  end if;
  return jsonb_build_object('ok', true, 'expires_at', v_exp);
end;
$$;

-- ── complete: only a live, unrefunded job can deliver output ──
create or replace function public.complete_tool_job(
  p_job_id         uuid,
  p_output_file_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id     uuid;
  v_status text;
  v_exp    timestamptz;
begin
  update public.tool_jobs j
  set status = 'done',
      output_file_id = p_output_file_id,
      completed_at = now(),
      heartbeat_at = now()
  where j.id = p_job_id
    and j.status = 'processing'
    and j.refunded_at is null
    and (j.expires_at is null or j.expires_at >= now())   -- past its deadline = abandoned; only a refund is allowed
    and exists (select 1 from public.files f where f.id = p_output_file_id and f.user_id = j.user_id)
  returning j.id into v_id;

  if v_id is null then
    select status, expires_at into v_status, v_exp from public.tool_jobs where id = p_job_id;
    return jsonb_build_object('ok', false, 'status', v_status, 'error',
      case when v_status is null then 'not_found'
           when v_status in ('queued', 'processing') and v_exp < now() then 'expired'
           when v_status in ('queued', 'processing') then 'invalid_output'
           else 'not_processing' end);
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- ── fail: mark failed and refund — at most once ─────────────
create or replace function public.fail_tool_job(
  p_job_id  uuid,
  p_code    text,
  p_message text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.tool_jobs%rowtype;
begin
  -- Row lock: serialises with complete_tool_job and other reconcilers.
  select * into v_job from public.tool_jobs where id = p_job_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if v_job.status not in ('queued', 'processing') then
    -- Already final: nothing to do (idempotent).
    return jsonb_build_object('ok', true, 'refunded', false, 'status', v_job.status);
  end if;

  update public.tool_jobs
  set status = 'failed',
      failure_code = left(coalesce(p_code, 'failed'), 64),
      error_message = left(p_message, 500),
      completed_at = now(),
      refunded_at = case when coalesce(v_job.credits_charged, 0) > 0 then now() else null end
  where id = p_job_id;

  if coalesce(v_job.credits_charged, 0) > 0 then
    perform public.refund_credits(v_job.user_id, v_job.credits_charged, 'job_refund:' || v_job.tool_slug, p_job_id);
  end if;

  return jsonb_build_object('ok', true, 'refunded', coalesce(v_job.credits_charged, 0) > 0, 'status', 'failed');
end;
$$;

-- ── reconcile: fail + refund jobs past their deadline ───────
create or replace function public.reconcile_expired_tool_jobs(
  p_limit  int  default 100,
  p_job_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id    uuid;
  v_res   jsonb;
  v_count int := 0;
  v_ids   uuid[] := '{}';
begin
  for v_id in
    select id from public.tool_jobs
    where status in ('queued', 'processing')
      and expires_at is not null
      and expires_at < now()
      and (p_job_id is null or id = p_job_id)
    order by expires_at
    limit least(greatest(coalesce(p_limit, 100), 1), 1000)
    for update skip locked
  loop
    v_res := public.fail_tool_job(v_id, 'expired', 'This job did not finish in time. Your credits have been refunded.');
    if coalesce((v_res ->> 'refunded')::boolean, false) then
      v_count := v_count + 1;
      v_ids := v_ids || v_id;
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'refunded', v_count, 'job_ids', to_jsonb(v_ids));
end;
$$;

-- ── only server code (service role) may call these ──────────
revoke all on function public.start_tool_job(uuid, text, int, uuid[], jsonb, int) from public, anon, authenticated;
revoke all on function public.heartbeat_tool_job(uuid, int, int)                 from public, anon, authenticated;
revoke all on function public.complete_tool_job(uuid, uuid)                      from public, anon, authenticated;
revoke all on function public.fail_tool_job(uuid, text, text)                    from public, anon, authenticated;
revoke all on function public.reconcile_expired_tool_jobs(int, uuid)             from public, anon, authenticated;
revoke all on function public.enforce_tool_job_transition()                      from public, anon, authenticated;
grant execute on function public.start_tool_job(uuid, text, int, uuid[], jsonb, int) to service_role;
grant execute on function public.heartbeat_tool_job(uuid, int, int)                 to service_role;
grant execute on function public.complete_tool_job(uuid, uuid)                      to service_role;
grant execute on function public.fail_tool_job(uuid, text, text)                    to service_role;
grant execute on function public.reconcile_expired_tool_jobs(int, uuid)             to service_role;
