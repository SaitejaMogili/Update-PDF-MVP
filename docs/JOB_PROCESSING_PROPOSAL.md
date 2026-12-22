# Proposal: durable job processing and credit reconciliation (2026-12-22)

**Status:** Stage 1 **implemented in code 2026-12-22** (branch `fix/pdf-tools-reliability`, migration 0012 **not applied**). Stage 2 still a proposal. No pricing or allowance change.

## The problem

Tool routes do everything inside one HTTP request: debit credits → create `tool_jobs` row → call PDF.co → store output → mark done (or refund on error).

Vercel facts (official docs, read 2026-12-22 — vercel.com/docs/functions/limitations, /configuring-functions/duration, /functions-api-reference/vercel-functions-package):

- With Fluid compute the default **and Hobby maximum is 300 s**; Pro/Enterprise can go to 800 s (1,800 s in beta).
- Over the limit, Vercel **kills the invocation** and returns **504 FUNCTION_INVOCATION_TIMEOUT**. No code runs afterwards; `waitUntil()`/`after()` work shares the same deadline and is cancelled.

So if a request is killed (timeout, crash, deploy, out-of-memory) **after the debit and before the refund**, the user loses the credit permanently and the job stays `processing` forever. Our routes set `maxDuration = 300` and stop PDF.co work at 240 s, and real jobs took 4–13 s, so this is rare today — but it is not prevented, and it can't be detected later because nothing looks for stuck jobs.

## Goals

1. A user can never permanently lose credits for work that did not finish.
2. Refunds happen at most once per job, even with retries and concurrent sweepers.
3. Every debit and refund is traceable to a job in `credit_ledger`.
4. No long work inside a user's HTTP request (also CLAUDE.md rule 16).

## Proposed design (in two stages)

### Stage 1 — reconciliation (small, do first; ≈ 1 day + migration)

1. **Link money to the job.** Create the `tool_jobs` row first (status `queued`), then debit with `p_reference_id = job.id`, all in one database function `start_tool_job(user, tool, cost, …)` so the debit and job row are atomic.
2. **Add `tool_jobs.deadline_at`** (start + 330 s) and **`refunded_at`**.
3. **One refund function, idempotent:** `refund_tool_job(job_id, reason)` does
   `UPDATE tool_jobs SET status='failed', refunded_at=now() WHERE id=$1 AND refunded_at IS NULL AND status IN ('queued','processing') RETURNING …` and only if a row came back inserts the ledger refund. A unique index on `credit_ledger(reference_id) WHERE reason LIKE '%refund%'` makes a double refund impossible even under races. (Fixes BUG-035.)
4. **Sweep stuck jobs:** anything `processing` past `deadline_at` → `refund_tool_job`. Run it
   - when the user polls `GET /api/jobs/{id}` (reconcile-on-read — works on every plan, instant for the affected user), and
   - from a Vercel Cron job (Hobby: once a day; Pro: every few minutes) as a safety net, and
   - optionally a `pg_cron` job inside Supabase every minute (no Vercel dependency).
5. **Alert** if a sweep refunds anything (Sentry event with job id only) — it means a timeout or crash happened.

With Stage 1, a killed request costs the user nothing: at worst they wait until the next poll or sweep for the refund.

### Stage 2 — durable queue (the spec's target architecture; ≈ 3–5 days)

CLAUDE.md already specifies BullMQ + Redis (Upstash) with workers on Railway/Fly.io:

```
POST /api/tools/{slug}  → start_tool_job() (job + debit, atomic) → enqueue {jobId} → 202 {jobId}
Worker (Railway/Fly)    → claim job (status queued→processing, set deadline) → run lib/tools fn
                        → store output → mark done      | on error → refund_tool_job()
Browser                 → polls /api/jobs/{id} (already built)
Sweeper                 → refund_tool_job() for jobs past deadline (Stage 1 code, unchanged)
```

- Workers have no 300 s limit, retry transient failures with backoff, and use the job id as the idempotency key, so a retried job never debits again (the debit happened once, at enqueue).
- Retrying a PDF.co call after a worker crash can create a second PDF.co charge (not a customer charge). Mitigation: store the PDF.co `jobId` on the row and resume polling it instead of starting a new call.
- Alternative on Vercel only: **Vercel Queues** (beta on all plans, at-least-once delivery) or **Vercel Workflows**. Lower ops effort, but beta — pricing/limits not yet verified.

## Recommendation

Do **Stage 1 now** (it protects money regardless of where processing runs), and move PDF.co tools to **Stage 2** before heavier tools (OCR on large files, Brain indexing) are promoted. Pair this with moving cheap tools to the browser/local server (see PDF_TOOLS_COSTS.md), which removes most long-running work entirely.

## Not decided here

Pricing per tool (BUG-034), which queue (BullMQ vs Vercel Queues), and the Vercel plan.

---

## Stage 1 — as built (2026-12-22)

**Database (migration 0012):** `start_tool_job` locks the profile, charges via `debit_credits` (ledger reason `job_charge:<tool>`, reference = job id) and inserts the job in the same transaction. `complete_tool_job` only succeeds while the job is `processing`, unrefunded, before `expires_at`, with an output file owned by the same user. `fail_tool_job` row-locks the job, marks it failed and refunds once (`job_refund:<tool>`). `reconcile_expired_tool_jobs` fails + refunds expired jobs with `FOR UPDATE SKIP LOCKED`. Unique indexes make a second charge or refund per job impossible. A trigger enforces the state machine.

**State machine:** `queued → processing | failed`, `processing → done | failed`; `done` and `failed` are final. Today jobs are created directly as `processing` (work starts in the same request); `queued` is ready for Stage 2.

**Expiry:** `expires_at = start + maxDuration + grace` (300 + 60 = 360 s for PDF.co tools, 180 s for PDF→Text). Vercel cannot run the request longer than maxDuration, so a job past its expiry is certainly abandoned — no early refunds. Grace is `JOB_EXPIRY_GRACE_SECONDS` (30–3600). `heartbeat_tool_job` can extend a deadline up to a hard cap for future long-running workers.

**Late results:** if processing finishes after expiry or after a refund, the output file is deleted and the user gets "took too long … credits refunded" (409). Users never get both the output and the refund.

**Recovery triggers (in order of speed):**
1. The request itself refunds on any error it can catch.
2. Reconcile-on-read: `GET /api/jobs/{id}` refunds an expired job the moment the user polls it.
3. Scheduler → `reconcile_expired_tool_jobs`.

### Scheduling — choice
| Option | Plan limits (official docs, 2026-12-22) | Cost | Notes |
|---|---|---|---|
| **Supabase Cron (pg_cron)** | Standard cron down to every minute (sub-minute supported); guidance ≤ 8 concurrent jobs, < 10 min each. Free-plan availability not stated in the docs pages read — confirm in the dashboard | $0 | Runs inside Postgres: no HTTP, no secret, no cold start. Free projects can be paused after inactivity, but then no requests run either |
| Vercel Cron | Hobby: **once per day**, within the hour; Pro: every minute | $0 (counts as function usage) | Needs `CRON_SECRET`; endpoint fails closed |
| Reconcile-on-read | — | $0 | Instant for the affected user; doesn't help users who never come back |

**Recommendation (lowest cost, reliable):** pg_cron every 5 minutes (`supabase/scripts/schedule_reconcile_jobs.sql`) + reconcile-on-read + the daily Vercel Cron as an independent backup (`frontend/vercel.json`). All three call the same idempotent function, so overlap is harmless.

**If the scheduler fails:** charges stay held on expired jobs; nothing is lost. The next successful run of any trigger refunds the whole backlog in batches (tested with a failed run followed by recovery). Monitoring query in the runbook.

**Endpoint security:** `/api/internal/reconcile-jobs` requires `Authorization: Bearer <CRON_SECRET>` (≥ 32 chars, constant-time compare); unset/weak secret → 503 for everyone; wrong secret → 401; it never touches the database before auth. It accepts no parameters and returns counts only.

### Known limits of Stage 1
- 21 other charging routes still use the old pattern (BUG-041).
- A PDF.co call already started when the request is killed may still finish at PDF.co and cost PDF.co credits (not customer credits).
- PGlite tests can't run true parallel connections; correctness relies on Postgres row locks, SKIP LOCKED and unique indexes (the indexes are tested directly).

### Scheduler re-check (2026-12-22, BUG-041 review — official docs)
- **Vercel Cron** (`frontend/vercel.json`, GET + `Authorization: Bearer <CRON_SECRET>`): still supported on all plans; Hobby = once per day within the hour. Vercel labels Cron Jobs "legacy, will be migrated to Schedules"; no end date given. **Schedules** (beta) allows every 15 min on Hobby and can keep GET via `requestMethod` — a future option, not adopted while in beta.
- **Supabase Cron (pg_cron):** the docs list pg_cron with no plan restriction and pricing shows no cron charge, but Free-plan availability is **not explicitly stated** — confirm in the dashboard before relying on it. Free projects pause after 7 days of inactivity; whether cron runs while paused is not documented (no requests arrive then either, so no new jobs are created).
- **Vercel limits vs this project:** the repo isn't linked to a Vercel project locally, so the plan and Fluid setting couldn't be read. Fluid is the default for new projects (Hobby 300 s max). Every charging route sets its own `maxDuration` (60/120/300 s) and the job expiry is computed from that same value + 60 s, so a job can never be refunded while its request could still be running. If the real limit were lower (Fluid off), functions die earlier and refunds come later — never early.
- **Abuse checks:** users can't write `tool_jobs` or call the job/credit functions (0009/0012, tested); refunded or expired jobs never get a download link (`/api/jobs` and download only sign `done` jobs; `runJob` returns links only after completion); direct storage reads of outputs removed (0014).
