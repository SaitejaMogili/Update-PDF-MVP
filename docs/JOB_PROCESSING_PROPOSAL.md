# Proposal: durable job processing and credit reconciliation (2026-12-22)

**Status:** proposal only — nothing here is implemented. No pricing or allowance change.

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
