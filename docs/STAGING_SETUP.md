# Staging setup guide — Supabase + Vercel

**Purpose:** a separate place to apply migrations 0009–0016 and test the app signed in, using synthetic data only, before anything touches production.
**Written:** 2026-12-23. **Nothing here has been done.** Every step that creates infrastructure or touches production needs your approval, and it says so where it applies.

> **Rules for every step**
> - Production is **read-only** until the "Production rollout" section, and that section needs approval.
> - No real customer documents in staging: use the synthetic files in `docs/samples/`.
> - Secrets go into dashboards or environment variables, never into commands, chat or git (CLAUDE.md rule 27).
> - Plan limits and prices change. Check the current Supabase and Vercel pricing pages before choosing anything; this guide doesn't assume them.

---

## 0. Decide where staging lives (your decision)

| Option | Cost | Isolation | Notes |
|---|---|---|---|
| **A. Second Supabase project on the Free plan** (recommended to start) | Free plan limits apply (check how many free projects your organization may have) | Full: separate database, auth, storage and keys | Free projects pause after 7 days of inactivity. Unpause before testing |
| B. Supabase branching | Paid feature (check current pricing) | Per-branch database | Convenient later, not needed now |
| C. Local Supabase (Docker + Supabase CLI) | Free | Full, on your machine | Good for migrations; Vercel preview can't reach it |

For Vercel, use **Preview deployments** of the PR branch with **Preview-only environment variables** pointing at the staging Supabase project. No second Vercel project is needed.

---

## 1. Check production first (read-only)

Supabase dashboard → **production project** → SQL Editor. These are read-only queries.

```sql
-- 1a. Which migrations are recorded? (only if migrations were applied with the Supabase CLI)
select version, name from supabase_migrations.schema_migrations order by version;

-- 1b. If that table is missing or empty (migrations pasted into the SQL Editor), detect by objects:
select
  to_regprocedure('public.protect_profile_billing_fields()') is not null as has_0009,
  to_regclass('public.billing_events')                      is not null as has_0010,
  to_regprocedure('public.start_tool_job(uuid,text,integer,uuid[],jsonb,integer)') is not null as has_0012,
  exists (select 1 from pg_policies where tablename='objects' and policyname='users read own outputs') as still_has_pre_0014_policy,
  exists (select 1 from information_schema.columns where table_name='files' and column_name='object_deleted_at') as has_0015,
  to_regprocedure('public.purge_expired_chat_sessions(integer)') is not null as has_0016;
```

Before relying on 1b, compare each object name against the migration file (`supabase/migrations/00NN_*.sql`): `has_0009` uses the function name from 0009, `has_0010` the table from 0010.

- **Expected today:** 0009 and 0010 present (applied earlier), 0011–0016 absent. **If 0009 or 0010 is missing, stop.** Apply them first (runbook §0009/§0010), because 0012+ depend on them.
- **Write down the result** in `docs/DATABASE_MIGRATION_RUNBOOK.md` ("Production state on <date>").

---

## 2. Backups and restore

1. **Supabase dashboard → Database → Backups.** Check what your plan includes (on Free, check whether you can download one at all).
2. **Take your own backup regardless** (from a trusted machine with the Supabase CLI logged in via `supabase login`, never a password on the command line):
   ```powershell
   supabase link --project-ref <production-ref>
   ```
   ```powershell
   supabase db dump --linked -f backup-prod-schema.sql
   ```
   ```powershell
   supabase db dump --linked --data-only -f backup-prod-data.sql
   ```
   Keep these files **outside the repository** (they contain user data). Delete them once the rollout is verified and you no longer need them.
3. **Test the restore on staging, not production:** restore the **schema** dump into the staging project to prove the backup is usable. Do **not** load production data into staging.
4. **Storage objects are not in database dumps.** Production files expire within 48 hours by design, so losing them in a disaster is acceptable. Note this in the incident plan.

---

## 3. Create the staging database (needs approval: creates a project)

1. Supabase → **New project** → name `updatepdf-staging`, region close to production, **Free plan**, strong DB password stored in your password manager.
2. **Storage → Buckets:** create `uploads` and `outputs`, both **private** (match production; check production's bucket list and size limits).
3. **Auth → URL configuration:** Site URL = your Vercel preview domain pattern; add `https://*-<your-team>.vercel.app/**` as a redirect URL.
4. **Apply all migrations in order** (0001 → 0016), using either:
   - the CLI: `supabase link --project-ref <staging-ref>` then `supabase db push` (the link approach, no `--db-url` with a password), **or**
   - the SQL Editor: paste each file in number order.
5. **Synthetic data only:**
   - Sign up 2 test users (use addresses you control, e.g. `+staging1`/`+staging2` aliases).
   - New accounts start with 100 free credits, enough for the whole checklist. If you need more **on staging only**, add them in the SQL Editor (it runs as `postgres`, past the 0009 user lock): insert a `credit_ledger` row (reason `staging_grant`) **and** raise `profiles.credits_balance` by the same amount in one transaction, so the ledger and balance agree. Never do this on production.
   - Test files: `docs/samples/**` (synthetic PDFs) plus your own throw-away PDFs.

### 3a. Migration compatibility checks (run on staging after each migration)

| After | Check (SQL) | Expect |
|---|---|---|
| 0009 | `update profiles set credits_balance = 999999 where id = auth.uid();` as a user (SQL Editor → "Run as" a user, or the app) | error / 0 rows |
| 0010 | `select count(*) from billing_events;` | 0, table exists |
| 0011 | see runbook §0011 | — |
| 0012 | `select to_regprocedure('public.start_tool_job(uuid,text,integer,uuid[],jsonb,integer)');` | not null |
| 0013 | `select public.complete_tool_job(gen_random_uuid(), null);` | `{"ok": false, "error": "not_found"}` |
| 0014 | `select policyname from pg_policies where tablename='objects';` | no "users read own outputs" |
| 0015 | `select proname, has_function_privilege('authenticated', oid, 'execute') from pg_proc where proname in ('claim_file_cleanup','list_orphan_storage_objects');` | both `false` |
| 0016 | same check for `purge_expired_chat_sessions` | `false` |

Then run the automated suite locally (it applies every migration to an in-memory database, so failures here mean a migration bug):
```powershell
cd frontend; npm test
```

---

## 4. Staging environment variables (Vercel → Project → Settings → Environment Variables → **Preview only**)

| Variable | Staging value | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | staging project URL | **Preview** scope only |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | staging anon key | Preview only |
| `SUPABASE_SERVICE_ROLE_KEY` | staging service-role key | Preview only; never the production key |
| `CRON_SECRET` | new random value ≥ 32 chars, different from production | Preview only |
| `PDF_CO_API_KEY` | leave **unset** at first (tools answer "not configured", nothing charged); add a separate low-credit key only when you approve paid testing | Avoid spending credits by accident |
| `OPENAI_API_KEY` | unset until approved; then a key with a low monthly limit | Same reason |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, price IDs | **Stripe test mode** keys only (`sk_test_…`) | Never live keys in Preview |
| `FILE_RETENTION_MINUTES` | e.g. `10` | Speeds up retention testing on staging |
| `CLEANUP_GRACE_SECONDS` | `60` | Same |

**Isolation check:** Vercel → Settings → Environment Variables. Every production value must be scoped to **Production** only. If any production key is scoped to "All environments", change it to Production before creating a preview (otherwise previews talk to production).

---

## 5. Preview deployment (needs approval: a deployment, even if it's a preview)

1. Vercel builds a Preview for each push to the PR branch automatically, if the Git integration is connected. Check Vercel → Deployments.
2. Open the preview URL. Check the footer or network tab: requests must go to the **staging** Supabase URL.
3. **Vercel Deployment Protection** (Settings → Deployment Protection): keep previews protected (Vercel Authentication) so only you can open them.

---

## 6. Scheduler (staging)

- **Vercel Cron runs only on Production deployments**, not Previews. On staging, trigger the jobs by hand from your terminal, with the secret read from an env var:
  ```powershell
  $s = Read-Host "Staging cron secret" -AsSecureString; $env:STAGING_CRON_SECRET = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
  ```
  ```powershell
  curl.exe -H "Authorization: Bearer $env:STAGING_CRON_SECRET" https://<preview-url>/api/internal/reconcile-jobs
  ```
  ```powershell
  curl.exe -H "Authorization: Bearer $env:STAGING_CRON_SECRET" https://<preview-url>/api/internal/cleanup-files
  ```
  Expect JSON counts (`{"ok":true,...}`). `401` = wrong secret; `503` = `CRON_SECRET` not set.
  If Deployment Protection blocks curl, use a protection bypass token for automation (Vercel → Deployment Protection) stored the same way.
- **Optional pg_cron on staging:** Database → Extensions: check whether `pg_cron`, `pg_net` and Vault can be enabled on Free. If yes, run `supabase/scripts/schedule_reconcile_jobs.sql`, then `schedule_cleanup_files.sql` with the staging URL and secret stored in Vault. Verify with the queries at the bottom of each script.

---

## 7. Signed-in browser testing

Follow `docs/SMOKE_TEST_CHECKLIST.md` on the preview URL with the two staging users. Minimum before production:
- Every enabled tool: happy path + one error case; the credit balance changes by the right amount; refunded on error.
- Retention: with `FILE_RETENTION_MINUTES=10`, upload → wait 11 min → using it gives "expired"; run cleanup → the file disappears from Storage.
- Cross-user: user 2 can't open user 1's job or download (`/api/jobs/<id>` → 404).
- Account deletion: delete user 2 in Settings → succeeds (needs 0016).

---

## 8. Production rollout (separate approval)

1. Backup (step 2).
2. Apply 0011 → 0016 in order (runbook). Each one is backward-compatible with the currently deployed code.
3. Set production `CRON_SECRET`.
4. Merge the PR → Vercel deploys Production.
5. Smoke test signed in (short version of the checklist), then confirm the Cron Jobs tab shows both jobs.
6. Rollback plan: redeploy the previous Vercel deployment (instant). Migration rollbacks in `supabase/rollbacks/` are emergency-only and listed in the runbook.
