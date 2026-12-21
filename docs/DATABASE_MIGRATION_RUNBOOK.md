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
