# UpdatePDF — Development Log

## 2026-12-22 — Day 1: Repo cleanup + beta-readiness audit

**Time:** 1 session · **Who:** Saiteja + Claude

### Done
- Found 3 copies of the project and a git repo accidentally covering the whole user folder.
- Backed up 6 unsaved tools (add blank page, duplicate, reorder, PDF→PNG, PDF→Text, PNG→PDF); added `.gitignore` protecting secrets.
- Created the clean repo at `C:\Users\shabb\Projects\UpdatePDF`; GitHub `main` now = latest code (`8a4b77f`).
- Security scan: no secrets in git history; server keys never reach the browser; all 45 API routes require login.
- Started the dev server (http://localhost:3000); homepage, pricing, login, signup, forgot-password load with no console errors.
- Engine-tested 28 tool/template cases locally + 8 PDF.co tools on synthetic PDFs.

### Results
- 22 GREEN (engine), 9 YELLOW, 13 RED, 14 GREY — see `FEATURE_AUDIT.md`.
- 2 critical database security holes (users could give themselves credits / Business plan).
- Cheque printing (a hero feature) crashes on every cheque.
- 5 PDF.co tools broken (wrong endpoints, timeout, wrong result handling).
- Files are never deleted, despite the "deleted after 1 hour" promise.

### PDF.co cost measured (2-page synthetic PDF)
PDF→JPG 25 · PDF→PNG 25 · Protect 25 · Edit 25 · OCR 100 credits. Account balance: 10,000 credits.

### Blocked on founder
- Sign in to the app in the browser pane for logged-in testing.
- Add OpenAI + Stripe test keys to `.env.local` yourself.
- Pricing decision.

### Next session
Fix BUG-001/012 (database security) — smallest change, biggest risk.

### Later the same day — critical security fix
- Branch `fix/lock-credits-security`: migration `0009_lock_credits_and_plan.sql` closes BUG-001, BUG-012, BUG-015.
- Tested on a throwaway local Postgres: 8/8 attacks blocked, 10/10 normal flows still work.
- Found BUG-020 (renewal gives double credits) while reading the webhook.
- Pending: apply 0009 to the live database (founder approval).

### Later the same day — security review + BUG-020 billing fix (branch `fix/lock-credits-security`)
- Reviewed 0009: found the backup trigger ran as owner (always passed) → switched to SECURITY INVOKER, added a test that proves it now blocks.
- Rollback scripts for 0009 and 0010 (`supabase/rollbacks/`), both tested.
- Migration history: no conflicts (no 0006 ever existed in git).
- BUG-020 fixed plus 4 related billing bugs (no unique key on subscriptions, no idempotency, swallowed DB errors, plan from metadata).
- New: `docs/BILLING_POLICY.md` (9 decisions for approval), `docs/DATABASE_MIGRATION_RUNBOOK.md`.
- Tooling: ESLint config added (Next 16 dropped `next lint`), PGlite dev dependency for DB tests.
- Results: 67/67 tests pass, `tsc` clean, production build passes, lint runs (10 pre-existing errors, none in new code).
- Nothing applied to the live DB, nothing pushed.
- Next: BUG-002 cheque printing.
- **Commit:** `853f8a7` "Lock credits/plan and make Stripe billing idempotent" on `fix/lock-credits-security` (22 files; not pushed; `main` untouched at `8a4b77f`).

### Later the same day — billing direction + BUG-002 cheque fix
- `BILLING_POLICY.md`: founder billing direction (10 points) + gap analysis vs code → tasks BILL-01…07. No code or pricing changed.
- BUG-002 fixed: Liberation Sans (OFL) embedded with fontkit; MICR symbols drawn as shapes; layout unchanged. Also fixed BUG-028 (amount-in-words bug for millions), BUG-029 (text overflow / truncated words), BUG-030 (bad signature silently dropped).
- Added optional currency (USD/CAD/AUD/EUR/GBP/INR) to the cheque API; INR prints "INR" (no ₹ glyph in bundled font).
- 15 synthetic sample PDFs in `docs/samples/cheque/` (opened with pdf-lib, pdf.js and visually inspected).
- Results: 101/101 tests (67 old + 34 cheque), `tsc` clean, production build passes and traces the fonts, lint unchanged (10 errors / 6 warnings, all pre-existing, none in changed files).
- Not done: signed-in browser test, physical print test, ₹ glyph, Indian CTS layout.
- **Commit:** `171d390` "Fix cheque printing (BUG-002) and document billing direction" (32 files; not pushed).

---

## 2026-12-22 — Day 1 (cont.): Unicode font engine, INR invoices, templates, cheque UI
### Objective
Fix BUG-003 (₹ crashes) and BUG-004 (multi-line template crashes) with one reusable PDF engine; add the cheque currency picker.
### Done
- Downloaded Noto Sans from the official notofonts repo; checked OFL 1.1; trimmed with HarfBuzz (`scripts/build-fonts.mjs`); license bundled.
- Tested Hindi/Telugu shaping with official Noto Indic fonts: **fails** (crash, then wrong rendering) → rejected with a clear message, logged BUG-031.
- New `lib/pdf/` engine; invoice, cheque and all 10 templates moved onto it. Found and fixed BUG-033 (pdf-lib ToUnicode >100 glyphs).
- Cheque UI: currency selector, "US-style" label, bank/MICR disclaimer.
- Samples: `docs/samples/invoices/` (13), `docs/samples/templates/` (19), `docs/samples/cheque/` (15, regenerated).
### Checks
- vitest 164/164 · tsc clean · build OK (fonts traced into all 4 PDF routes) · lint 6 errors / 5 warnings, all pre-existing (BUG-026).
### Not done / notes
- Not tested signed in (UI, real routes). Branch was already pushed earlier for the PR; this work is **uncommitted** and not pushed.
- Next: BUG-032, then PDF.co tools (BUG-005–008).

## 2026-12-22 — Day 1 (cont.): PDF tool reliability (BUG-005–009)
### Objective
Restore Compress, PDF→Word, Fill Form, Edit, PDF→JPG/PNG, PDF→Text; make processing reliable and safe for credits and privacy; document costs.
### Done
- Checked PDF.co's official docs first. Findings: compress moved to `/v2/pdf/compress`; job/check is POST with a body (the old GET polling is why compress "timed out"); fill forms is `/v1/pdf/edit/add` `fields`; **no PDF→Word endpoint exists**.
- New PDF.co client, shared job runner (one refund per failure, safe logs, checks before charging), seven tools rewritten; PDF→Word switched off with no charge.
- PDF→Text fixed locally (BUG-009); image tools return a real image or ZIP; downloads keep their names.
- Migration 0011 written (uploads accept images) — not applied.
- Costs: docs/PDF_TOOLS_COSTS.md — PDF.co ≈ $0.014 per run, which loses money at 1 credit on every plan.
### Checks
- vitest 235/235 (164 old + 71 new) · tsc clean · build OK · lint 4 errors / 5 warnings, all pre-existing.
### Not done
- Real PDF.co calls (needs approval, ≈ 250 credits) · signed-in browser tests · migration 0011 · PDF→Word provider · pricing decision.
- Branch `fix/pdf-tools-reliability` (from `fix/lock-credits-security`), uncommitted, not pushed.

## 2026-12-22 — Day 1 (cont.): real PDF.co verification + hosting risk
### Done
- Real PDF.co run (approved, budget 350): 14/14 passed, **250 credits** (balance 9,775 → 9,525). Compress 95 % smaller; JPG/PNG ZIPs open in Windows; edit placement exact; form fields filled. Outputs in `docs/samples/pdf-tools/`.
- Found BUG-040 (PDF.co failure text / sync 401 for passwords) → fixed, re-verified for real at 0 credits.
- Vercel limits checked (300 s Hobby max, killed with no hook) → BUG-039 raised to S2; proposal in docs/JOB_PROCESSING_PROPOSAL.md.
- Tool-by-tool PDF.co / local / browser comparison in docs/PDF_TOOLS_COSTS.md.
### Checks
- See the commit for this milestone: full suite, tsc, build.

## 2026-12-22 — Day 1 (cont.): Stage 1 credit reconciliation (BUG-039)
### Done
- Migration 0012 (new, not applied): job state machine (queued → processing → done/failed, enforced by trigger), lifecycle columns (heartbeat_at, expires_at, refunded_at, failure_code, updated_at), `start_tool_job` (job + charge in one transaction), `complete_tool_job` (refuses after refund or expiry), `fail_tool_job` (refund once, row lock), `reconcile_expired_tool_jobs` (SKIP LOCKED, batched), `heartbeat_tool_job`; unique ledger indexes (one charge / one refund per job); users lose direct write access to tool_jobs. Rollback + re-apply tested.
- Runner uses the lifecycle; expiry = route maxDuration + 60 s (`JOB_EXPIRY_GRACE_SECONDS`). A late result after expiry/refund is deleted, not delivered.
- Recovery: reconcile when the user polls the job; `/api/internal/reconcile-jobs` (CRON_SECRET, fails closed) with a daily Vercel Cron; optional pg_cron every 5 min (script, not applied).
- OCR + Protect moved onto the runner (BUG-038). No paid API calls.
### Checks
- 308 tests pass (241 kept; 2 runner cases adapted to the new lifecycle; 67 new incl. 42 real-SQL), 14 real-PDF.co skipped. tsc clean; lint unchanged (4 errors / 5 warnings, old pages); build passes.

## 2026-12-22 — Day 1 (cont.): BUG-041 — every charging route on the job lifecycle
### Done
- Inventory of the 21 remaining charging routes (docs/CHARGING_ROUTES_INVENTORY.md).
- Batch 1 (AI, `3f2bc8f`): `runJob` (generic lifecycle; `runFileTool` now wraps it) for summarize, health score, translate, voice-to-doc; `chargedStream` for chat and Brain chat (charged only when answer streamed + saved; provider errors, rate limits, save failures, client disconnects refunded; provider aborted on disconnect). Migration 0013: jobs without an output file. OpenAI 240 s timeout; AI errors → clear "not charged" messages. Chat jobs hidden from dashboard.
- Batch 2 (page tools, `9c52b70`): 11 local tools on `runFileTool`, same names/costs/messages.
- Batch 3 (finance, `3502efb`): cheque, invoice, invoice-from-draft, template render on `runJob`; history rows written only after the charge is final.
- Review: scheduler docs re-checked; every lifecycle route has an explicit maxDuration; found and fixed BUG-042 (direct output reads after refund) with migration 0014; test flakiness fixed (BUG-043).
### Checks
- See final commit: full suite, tsc, lint, build.

## 2026-12-22 — Day 1 (cont.): GitHub checkpoint, readiness audit, file retention
### Done
- Pushed `fix/pdf-tools-reliability` (no PR yet: `gh` not installed, browser not signed in to GitHub). Branch diff reviewed; secret scan clean; no CI configured in the repo.
- Read-only audit: no Supabase/Vercel CLI or connector access from this machine → manual verification steps written (report). Found that **no file cleanup existed** (0014's comment assumed one).
- BUG-010: migration 0015 + `lib/files/cleanup.ts` + `/api/internal/cleanup-files` (daily cron) + optional pg_cron/pg_net script; retention config `lib/config/retention.ts`; expired files refused (410) and never signed; signed links capped at file expiry.
- BUG-044 (users could insert files rows → cross-user reads / retention bypass) and BUG-045 (FKs blocking deletion; chat index cascade) fixed in 0015.
- BUG-026: lint 4 errors + 5 warnings → 0.
- Verify PRD + roadmap entry (docs only).
### Checks
- 449 tests pass (36 new), 14 real-API skipped; tsc 0; lint 0 problems; build 0. Full suite run twice.

## 2026-12-23 — Day 2: PR, CI, dependency fixes, privacy review
### Done
- PR #1 opened (ready for review, not merged): https://github.com/SaitejaMogili/Update-PDF-MVP/pull/1
- CI workflow (.github/workflows/ci.yml): npm ci, tsc, lint, tests, build, prod audit, gitleaks, dependency review; read-only permissions, no secrets. First run: verify job ✅ (449 tests); gitleaks flagged a synthetic test password (reviewed, added to .gitleaksignore); dependency review needs "Dependency graph" enabled in repo settings.
- BUG-049: Next 16.2.6 → 16.5.3, pdf.js 5 → 6, npm audit fix → 0 production vulnerabilities.
- Privacy review (docs/PRIVACY_DATA_LIFECYCLE.md): BUG-046 (account deletion broken), BUG-047 (chat never deleted), BUG-048 (false retention claims) fixed with migration 0016, app changes and tests.
- Staging guide (docs/STAGING_SETUP.md) and smoke-test checklist (docs/SMOKE_TEST_CHECKLIST.md).
### Checks
- See final commit message (full suite, tsc, lint, build).

## Template for each session

```
## YYYY-MM-DD — Day N: <one-line goal>
**Time:** __ h
### Objective
### Done
### Bugs found / fixed
### Decisions
### New ideas (→ parking lot, don't build yet)
### Commit
### Tomorrow's one task
```
