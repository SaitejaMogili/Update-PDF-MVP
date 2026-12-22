-- ============================================================
-- OPTIONAL: run file cleanup (BUG-010) every 15 minutes from Supabase Cron.
-- Not a migration. Run manually in the SQL Editor AFTER 0015 is applied and the
-- app is deployed, with approval.
--
-- Why: Vercel Cron on Hobby runs at most once a day (frontend/vercel.json has the
-- daily fallback). Expired files are already unreachable (no links, no tool use)
-- the moment they expire; this only shortens how long the bytes physically remain.
--
-- Storage objects can only be deleted through the Storage API, so pg_cron calls the
-- app's cleanup endpoint over HTTP with pg_net. VERIFY FIRST in the dashboard:
--   * pg_cron and pg_net are available on your plan (Free-plan availability is not
--     stated in Supabase's docs as of 2026-12-22);
--   * Vault is available for the secret.
-- The secret is read from Vault at run time — never paste it into this file.
-- ============================================================

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net;

-- 1. Store the secret once (SQL Editor → run separately, typing the value there, not in git):
--      select vault.create_secret('<CRON_SECRET value>', 'cron_secret');
--      select vault.create_secret('https://<your-domain>', 'app_base_url');

-- 2. Schedule:
select cron.schedule(
  'cleanup-files',
  '*/15 * * * *',
  $$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'app_base_url') || '/api/internal/cleanup-files',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret'),
      'Content-Type', 'application/json'),
    timeout_milliseconds := 55000
  )
  $$
);

-- Check it ran (HTTP status of recent calls):
--   select status_code, created from net._http_response order by created desc limit 5;
-- Undo:
--   select cron.unschedule('cleanup-files');
