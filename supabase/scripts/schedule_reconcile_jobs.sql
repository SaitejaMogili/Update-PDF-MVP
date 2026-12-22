-- ============================================================
-- OPTIONAL scheduler for job reconciliation (BUG-039) — Supabase Cron (pg_cron).
-- Not a migration. Run manually in the SQL Editor AFTER 0012 is applied, with approval.
--
-- Why pg_cron: it runs inside the database (no HTTP, no secret to leak), can run
-- every few minutes, and costs nothing extra. Vercel Cron on Hobby is limited to
-- once a day. See docs/JOB_PROCESSING_PROPOSAL.md ("Scheduling").
-- Supabase guidance: keep jobs short (< 10 min) and ≤ 8 running at once — this one
-- takes milliseconds.
-- ============================================================

create extension if not exists pg_cron with schema pg_catalog;

-- Every 5 minutes: refund up to 500 expired jobs. Idempotent; safe if runs overlap.
select cron.schedule(
  'reconcile-tool-jobs',
  '*/5 * * * *',
  $$ select public.reconcile_expired_tool_jobs(500) $$
);

-- pg_cron never cleans its own history; keep 7 days.
select cron.schedule(
  'cron-history-cleanup',
  '0 4 * * *',
  $$ delete from cron.job_run_details where end_time < now() - interval '7 days' $$
);

-- Check it ran:
--   select status, return_message, start_time from cron.job_run_details
--   where jobid = (select jobid from cron.job where jobname = 'reconcile-tool-jobs')
--   order by start_time desc limit 5;
-- Undo:
--   select cron.unschedule('reconcile-tool-jobs');
--   select cron.unschedule('cron-history-cleanup');
