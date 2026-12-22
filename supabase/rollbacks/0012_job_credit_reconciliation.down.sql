-- ============================================================
-- ROLLBACK for 0012_job_credit_reconciliation.sql — emergency only.
--
-- BEFORE running:
--   1. Deploy app code that does NOT call start_tool_job / complete_tool_job /
--      fail_tool_job (the commit before 0012's app changes), or tools will 503.
--   2. Refund anything still in flight, so no user is left charged:
--        update public.tool_jobs set expires_at = now() - interval '1 second'
--        where status in ('queued','processing') and expires_at is not null;
--        select public.reconcile_expired_tool_jobs(1000);   -- repeat until refunded = 0
--   3. If scheduled with pg_cron: select cron.unschedule('reconcile-tool-jobs');
--
-- Ledger rows (job_charge:* / job_refund:*) are kept: credit_ledger is append-only.
-- ============================================================

drop function if exists public.reconcile_expired_tool_jobs(int, uuid);
drop function if exists public.fail_tool_job(uuid, text, text);
drop function if exists public.complete_tool_job(uuid, uuid);
drop function if exists public.heartbeat_tool_job(uuid, int, int);
drop function if exists public.start_tool_job(uuid, text, int, uuid[], jsonb, int);

drop trigger if exists enforce_tool_job_transition on public.tool_jobs;
drop function if exists public.enforce_tool_job_transition();

drop index if exists public.credit_ledger_one_refund_per_job;
drop index if exists public.credit_ledger_one_charge_per_job;
drop index if exists public.tool_jobs_expiring_idx;

alter table public.tool_jobs drop constraint if exists tool_jobs_status_check;

alter table public.tool_jobs
  drop column if exists heartbeat_at,
  drop column if exists expires_at,
  drop column if exists refunded_at,
  drop column if exists failure_code,
  drop column if exists updated_at;

-- Restore the pre-0012 user write access exactly as 0002 created it.
grant insert, update, delete on table public.tool_jobs to anon, authenticated;
drop policy if exists "users insert own jobs" on public.tool_jobs;
create policy "users insert own jobs" on public.tool_jobs for insert with check (auth.uid() = user_id);
drop policy if exists "users update own jobs" on public.tool_jobs;
create policy "users update own jobs" on public.tool_jobs for update using (auth.uid() = user_id);
