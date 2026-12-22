# Runbook — Applying migrations 0009 and 0010 to production

**Status:** NOT applied. Do not run without founder approval.
**Order:** backup → pre-checks → 0009 → verify → 0010 → verify → deploy matching app code.
**Never** paste a database password into a command or chat (project rule 27). Use the dashboard, or set `$env:PGPASSWORD` / `supabase link` yourself.

## 0. What these migrations change

| Migration | Changes | Needs app code? |
|---|---|---|
| `0009_lock_credits_and_plan.sql` | Users can edit only `full_name`, `avatar_url`, `updated_at` on their profile; guard trigger on billing fields; ledger read-only for users; credit functions service-role-only and reject amounts ≤ 0 | No — current app already compatible |
| `0010_billing_idempotency.sql` | Unique `subscriptions.user_id` and `stripe_subscription_id`; new `billing_events` table; new `apply_billing_event()` | **Yes** — deploy the new webhook code *after* 0010. The new webhook fails (500, Stripe retries) without 0010; the old webhook keeps working with 0010 applied. |

Safe order: **0009 → 0010 → deploy app**. Each step can be done on a different day.

## 1. Backup (always first)

**Option A — dashboard (simplest):** Supabase dashboard → **Database → Backups**. Check the date of the latest backup. Available backup/restore options depend on your plan; if there is no recent restorable backup, use Option B.

**Option B — your own dump with the Supabase CLI** (already in `frontend/devDependencies`):
```powershell
cd C:\Users\shabb\Projects\UpdatePDF\frontend
npx supabase login
npx supabase link --project-ref <your-project-ref>
npx supabase db dump --linked -f ..\backups\schema-2026-12-22.sql
npx supabase db dump --linked --data-only -f ..\backups\data-2026-12-22.sql
```
`link` asks for the DB password interactively — it is not stored in shell history. Keep `backups/` out of git (add it to `.gitignore` before creating it) — it contains user data.

**Option C — in-database snapshot of the money tables** (fast, run in SQL Editor):
```sql
create schema if not exists backup_20261222;
revoke all on schema backup_20261222 from public, anon, authenticated;
create table backup_20261222.profiles      as table public.profiles;
create table backup_20261222.credit_ledger as table public.credit_ledger;
create table backup_20261222.subscriptions as table public.subscriptions;
```
(A separate schema is used so the copies are not exposed through the API.)

## 2. Pre-checks (SQL Editor, read-only)

```sql
-- a) migration history (if the CLI was ever used). Look for an applied "0006" or other surprises.
select version, name from supabase_migrations.schema_migrations order by version;  -- may not exist; that's OK

-- b) 0010 will FAIL if any user has two subscription rows. Must return 0 rows:
select user_id, count(*) from public.subscriptions group by user_id having count(*) > 1;
select stripe_subscription_id, count(*) from public.subscriptions
  where stripe_subscription_id is not null group by 1 having count(*) > 1;

-- c) objects these migrations create must not already exist:
select to_regclass('public.billing_events') as billing_events,
       to_regprocedure('public.apply_billing_event(text,text,uuid,text,text,jsonb,timestamptz,text)') as fn;

-- d) record current balances for comparison after:
select count(*) users, sum(credits_balance) total_credits from public.profiles;
```
Migration history note: the repo has no `0006` file (it never existed in git). If (a) shows a `0006` applied in production, stop and tell Claude before continuing.

## 3. Apply 0009

SQL Editor → paste the whole of `supabase/migrations/0009_lock_credits_and_plan.sql` → **Run**.
(Or with the CLI: `npx supabase db push --linked` — this pushes *all* pending migrations, so only use it when you intend to apply both.)

### Verify 0009
```sql
-- grants: authenticated should have UPDATE only on full_name, avatar_url, updated_at
select column_name, privilege_type from information_schema.column_privileges
 where table_schema='public' and table_name='profiles' and grantee='authenticated' and privilege_type='UPDATE';

-- functions: only service_role (and owner) may execute
select p.proname, r.rolname,
       has_function_privilege(r.rolname, p.oid, 'execute') as can_execute
from pg_proc p cross join (values ('anon'),('authenticated'),('service_role')) r(rolname)
where p.proname in ('debit_credits','refund_credits') order by 1,2;
-- expect: anon=false, authenticated=false, service_role=true

-- totals unchanged:
select count(*) users, sum(credits_balance) total_credits from public.profiles;
```
Then in the live app (signed in): **Settings → change your name** (must work) and **run one basic tool** (credits must go down by 1).

## 4. Apply 0010

SQL Editor → paste `supabase/migrations/0010_billing_idempotency.sql` → **Run**.

### Verify 0010
```sql
select to_regclass('public.billing_events');                               -- not null
select indexname from pg_indexes where tablename='subscriptions';          -- includes the two new unique indexes
select has_function_privilege('authenticated',
  'public.apply_billing_event(text,text,uuid,text,text,jsonb,timestamptz,text)', 'execute');  -- false
```

## 5. Deploy the matching app code (separate approval)
Merge branch `fix/lock-credits-security` → deploy. Then in **Stripe test mode**: Developers → Webhooks → send test events, or with the Stripe CLI `stripe trigger invoice.payment_succeeded`; check `select * from public.billing_events order by processed_at desc limit 10;`.

## 6. Rollback (emergency only)

| Problem | Action |
|---|---|
| App broken after 0010 | Run `supabase/rollbacks/0010_billing_idempotency.down.sql` and redeploy the previous app version |
| App broken after 0009 (e.g. settings can't save) | Run `supabase/rollbacks/0009_lock_credits_and_plan.down.sql` — ⚠ **re-opens the security holes**; fix forward quickly |
| Data damaged | Restore from Option C snapshot, e.g. `update public.profiles p set credits_balance = b.credits_balance, plan = b.plan from backup_20261222.profiles b where b.id = p.id;` — or restore the full backup |

Rollbacks are tested: `frontend/tests/db/credits-security.test.ts` → "rollback script".
Clean up the snapshot schema once stable: `drop schema backup_20261222 cascade;`

## 7. Compatibility with real Supabase — what was and wasn't verified

| Verified (in tests, PGlite + Supabase-style shim) | Not verified (needs the real project) |
|---|---|
| Roles `anon`, `authenticated`, `service_role` (BYPASSRLS) and Supabase's default grants | PostgREST/GoTrue themselves |
| `auth.uid()` / `auth.role()` with Supabase's real definitions (`request.jwt.claims`) | That production matches migrations 0001–0008 exactly (dashboard edits would not be in git) |
| RLS on profiles/ledger; column grants; trigger as invoker; security-definer functions owned by the migration owner | Function owner in prod is `postgres` (default when run from SQL Editor/CLI — assumed) |
| Signup trigger still creates profiles | Behaviour under real concurrent connections (logic covered; true parallelism not possible in PGlite) |

Run the tests any time: `cd frontend; npm test`.

---

# Migration 0012 — job state machine + credit reconciliation (BUG-039)

**Not applied.** Apply only with founder approval, after 0009, 0010 and 0011.

## What it changes
- `tool_jobs`: new columns `heartbeat_at`, `expires_at`, `refunded_at`, `failure_code`, `updated_at`; a status check (`queued|processing|done|failed`, NOT VALID so old rows are left alone); a trigger that allows only queued→processing|failed and processing→done|failed, never clears `refunded_at`, and never changes `credits_charged`/`user_id`.
- New service-role-only functions: `start_tool_job`, `complete_tool_job`, `fail_tool_job`, `reconcile_expired_tool_jobs`, `heartbeat_tool_job`.
- `credit_ledger`: unique partial indexes — one `job_charge:*` and one `job_refund:*` row per job id.
- Users can no longer INSERT/UPDATE `tool_jobs` (reads unchanged). The app writes jobs only with the service role.

## Pre-checks (read-only)
```sql
-- Any status values outside the new set? (fine — NOT VALID — but good to know)
select status, count(*) from public.tool_jobs group by 1;
-- No existing ledger rows use the new reasons (must be 0, or the unique indexes fail)
select count(*) from public.credit_ledger where reason like 'job_charge:%' or reason like 'job_refund:%';
-- Jobs stuck from before (old code never refunded these — review by hand, see below)
select id, tool_slug, credits_charged, started_at from public.tool_jobs
where status in ('queued','processing') and started_at < now() - interval '15 minutes';
```

## Apply
1. Backup (section 1 above).
2. SQL Editor → paste `supabase/migrations/0012_job_credit_reconciliation.sql` → Run (or `supabase db push` via `supabase link`; never `--db-url` with a password).
3. Deploy the matching app code in the same window — after 0012, the old app code still works (it uses the service role and the old functions), but only the new code gets the protection.
4. Set `CRON_SECRET` in Vercel (32+ random characters). Optional: `JOB_EXPIRY_GRACE_SECONDS` (default 60).
5. Schedule: run `supabase/scripts/schedule_reconcile_jobs.sql` (pg_cron, every 5 min). `frontend/vercel.json` adds a daily Vercel Cron as backup.

## Verify
```sql
select proname from pg_proc where proname like '%tool_job%';                     -- 5 functions + trigger fn
select has_function_privilege('authenticated', 'public.fail_tool_job(uuid,text,text)', 'execute');  -- false
select public.reconcile_expired_tool_jobs(1);                                   -- {"ok": true, "refunded": 0, ...}
```
Then run one cheap tool (e.g. PDF→Text) and check: `select status, expires_at, refunded_at from tool_jobs order by created_at desc limit 1;` → `done`, expiry set, not refunded; ledger row reason `job_charge:pdf-to-text` with `reference_id` = job id.

## Stuck jobs from before 0012
Old-style jobs have no `expires_at`, so reconciliation ignores them (their routes refunded in app code). If the pre-check found stuck ones, compare with the ledger (a refund row with that `reference_id`?) and, if unrefunded, refund by hand with `refund_credits(user, amount, 'manual_refund:<tool>', job_id)` after review.

## If the scheduler stops
Nothing is lost: expired jobs stay `processing` with the charge held. They are refunded (a) as soon as the user polls the job, or (b) on the next successful run of any scheduler — there is no time limit, each run clears up to 500 (pg_cron) or 1,000 (endpoint) and the next run continues. Monitor:
```sql
select count(*) from public.tool_jobs where status in ('queued','processing') and expires_at < now() - interval '15 minutes';  -- should be 0
```

## Rollback (emergency)
Follow the steps at the top of `supabase/rollbacks/0012_job_credit_reconciliation.down.sql` (deploy old app code, refund in-flight jobs, unschedule cron), then run it. Ledger rows are kept. Tested: `frontend/tests/db/job-reconciliation-rollback.test.ts` (rollback, then re-apply).

## Tested (isolated PGlite, no live database)
`frontend/tests/db/job-reconciliation.test.ts` — 41 tests on the real SQL: compatibility with 0009/0010/0011, permissions, atomic start, transaction failures, exactly-once refund, unique indexes, concurrent complete/fail/reconcile, expiry, late results, backlog recovery. Not covered: pg_cron itself (not available in PGlite) and true multi-connection parallelism.

---

# Migrations 0013 and 0014 (BUG-041)

**Not applied.** Apply in order after 0012, in the same maintenance window, **before** deploying the BUG-041 app code.

| Migration | Change | Risk | Rollback |
|---|---|---|---|
| `0013_jobs_without_output.sql` | `complete_tool_job` accepts `p_output_file_id = null` (AI summary/health score, chat answers). A non-null output must still be the user's own file. | Low — replaces one function, same signature and grants | `supabase/rollbacks/0013_jobs_without_output.down.sql` (deploy older app code first) |
| `0014_outputs_signed_urls_only.sql` | Drops storage policy "users read own outputs" — outputs only via server-signed URLs | Low — no client code reads outputs directly (checked) | `supabase/rollbacks/0014_outputs_signed_urls_only.down.sql` (re-opens BUG-042) |

## Verify
```sql
select public.complete_tool_job(gen_random_uuid(), null);   -- {"ok": false, "error": "not_found"} (accepts null)
select policyname from pg_policies where schemaname='storage' and tablename='objects';  -- no "users read own outputs"
```
Then: run Summarize once (job `done`, `output_file_id` null, one `job_charge:summarize` ledger row) and open one tool's download link (still works — signed URL).

## Deploy order
1. Backup. 2. Apply 0012 → 0013 → 0014 → 0015 → 0016. 3. Deploy app code. 4. Set `CRON_SECRET` (≥ 32 chars). 5. Optional pg_cron scripts.
Old app code keeps working after the migrations (it uses the service role and the old functions); the new app code **does not** work before them (tools answer 503 "couldn't start this job — not charged").

## Tested (isolated PGlite)
`tests/db/jobs-without-output.test.ts` (0013 before/after, ownership, expiry, permissions, rollback) and `tests/db/outputs-policy.test.ts` (0014 before/after, uploads unaffected, rollback).


---

# Migration 0015 — file retention cleanup (BUG-010, BUG-044, BUG-045)

**Not applied.** Apply after 0014. Compatible both ways: old app code works after it (all `files` inserts already use the service role), and the new app code works before it (the cleanup route just reports `ok: false` until the functions exist).

| Change | Risk | Note |
|---|---|---|
| Drop policy "users insert own files"; revoke user INSERT/UPDATE on `files` | Low — no client code writes `files` (checked) | Users can still read/delete their own rows |
| `files_storage_path_owner` CHECK (NOT VALID) | Low — enforced on new writes only | Existing odd rows don't block the migration |
| `files.object_deleted_at` column | None | |
| FKs on tool_jobs/cheques/template_instances/invoices.output_file_id → ON DELETE SET NULL | Low — brief lock on each table | History rows survive file deletion |
| `claim_file_cleanup`, `list_orphan_storage_objects` (security definer, service_role only) | Low | Read `storage.objects`; never delete Storage rows directly |

## Before applying — check (read-only SQL)
```sql
-- rows that would violate the new path rule (informational; NOT VALID won't fail on them)
select count(*) from public.files where storage_path <> '' and storage_path not like user_id::text || '/%';
-- confirm the FK names match the defaults the migration replaces
select conname from pg_constraint where conname like '%output_file_id_fkey';
-- how many files are already expired (first cleanup run size)
select count(*) from public.files where expires_at < now();
```
If the first count is not 0, look at those rows before the first cleanup run (they may point at another user's folder — BUG-044).

## Verify after applying
```sql
-- read-only: functions exist and users cannot call them (do NOT call claim_file_cleanup by hand — it deletes)
select proname, has_function_privilege('authenticated', oid, 'execute') as users_can_call
  from pg_proc where proname in ('claim_file_cleanup', 'list_orphan_storage_objects');  -- expect false, false
select policyname from pg_policies where tablename = 'files';  -- no "users insert own files"
```
Then call the endpoint once with the secret (from a trusted shell, secret from an env var): `curl -H "Authorization: Bearer $CRON_SECRET" https://<domain>/api/internal/cleanup-files` → counts JSON.

## Rollback
`supabase/rollbacks/0015_file_retention_cleanup.down.sql` (remove the cleanup cron first). Deleted files cannot be restored — they had expired.

## Tested (isolated PGlite)
`tests/db/file-cleanup.test.ts` (18: rules, running jobs, chat/Brain, logos, history FKs, abandoned uploads, cross-user, orphans, retries, permissions, before/after, rollback) and `tests/files/cleanup.test.ts` (runner + Storage failures + config + route auth).


---

# Migration 0016 — chat retention and account deletion (BUG-046, BUG-047)

**Not applied.** Apply after 0015. Backward-compatible: the old app code doesn't call the new function, and the new code treats a missing function as a non-fatal cleanup error.

| Change | Risk | Note |
|---|---|---|
| `enforce_tool_job_transition`: allow `user_id` → NULL only | Low — owner changes to another user are still rejected (tested) | Fixes account deletion |
| `brain_agents.user_id` → ON DELETE CASCADE; `audit_logs.user_id` → ON DELETE SET NULL | Low — brief lock | |
| `purge_expired_chat_sessions(limit)` (service_role only) + index on `chat_sessions.expires_at` | Low | **First run deletes every chat older than 30 days** (intended; they were promised to expire) |

## Before applying (read-only)
```sql
select count(*) from public.chat_sessions where expires_at < now();   -- conversations the first cleanup run will delete
select count(*) from public.brain_agents where user_id is not null;   -- custom agents that now cascade with their owner
```

## Verify after applying (read-only)
```sql
select has_function_privilege('authenticated', 'public.purge_expired_chat_sessions(integer)', 'execute');  -- false
```
Then on **staging**: create a user, run one tool, delete the account in Settings → succeeds; the job row remains with `user_id` null.

## Rollback
`supabase/rollbacks/0016_privacy_retention.down.sql` — re-breaks account deletion; purged chats can't be restored.

## Tested (isolated PGlite)
`tests/db/privacy-retention.test.ts` (account deletion before/after, anonymised history, owner change still blocked, chat purge + index removal, permissions, rollback/re-apply), `tests/files/cleanup.test.ts` (purge inside the cleanup run; purge failure non-fatal).

## Production state check (fill in before applying anything)
Use the queries in `docs/STAGING_SETUP.md` §1 and record: date, which of 0009–0016 are present.
