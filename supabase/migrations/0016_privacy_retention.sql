-- ============================================================
-- 0016 — Privacy fixes: chat retention and account deletion (BUG-046, BUG-047)
--
-- BUG-047: chat_sessions.expires_at (30 days) was never acted on, so chat
-- conversations — which can quote the document — were kept forever, and an
-- expired session's search index lived on until its file row went.
-- purge_expired_chat_sessions() deletes expired sessions (messages cascade);
-- claim_file_cleanup (0015) then deletes the now-unreferenced file rows, which
-- removes their search index (chat_embeddings, on delete cascade).
--
-- BUG-046: deleting an account failed for anyone who had run a tool:
-- tool_jobs.user_id is ON DELETE SET NULL, but the 0012 trigger rejected any
-- owner change. Setting the owner to NULL (account deletion) is now allowed;
-- the job history stays, anonymised. brain_agents / audit_logs referenced the
-- user with no ON DELETE rule, which would also block deletion.
--
-- NOT APPLIED to the live database — founder approval needed. Apply after 0015.
-- Rollback: supabase/rollbacks/0016_privacy_retention.down.sql
-- ============================================================

-- ── account deletion: allow the owner → NULL change only ─────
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
     -- the owner may only be cleared (account deleted: FK ON DELETE SET NULL), never changed
     or (new.user_id is distinct from old.user_id and new.user_id is not null) then
    raise exception 'job owner and charge cannot change' using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

alter table public.brain_agents drop constraint if exists brain_agents_user_id_fkey;
alter table public.brain_agents add constraint brain_agents_user_id_fkey
  foreign key (user_id) references public.profiles(id) on delete cascade;
alter table public.audit_logs drop constraint if exists audit_logs_user_id_fkey;
alter table public.audit_logs add constraint audit_logs_user_id_fkey
  foreign key (user_id) references public.profiles(id) on delete set null;

-- ── chat retention ───────────────────────────────────────────
create index if not exists chat_sessions_expires_at_idx on public.chat_sessions (expires_at);

create or replace function public.purge_expired_chat_sessions(p_limit int default 500)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
begin
  with doomed as (
    select id from public.chat_sessions
     where expires_at < now()
     order by expires_at
     limit greatest(least(p_limit, 5000), 1)
     for update skip locked
  )
  delete from public.chat_sessions s using doomed d where s.id = d.id;  -- chat_messages cascade
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.purge_expired_chat_sessions(int) from public, anon, authenticated;
grant execute on function public.purge_expired_chat_sessions(int) to service_role;
