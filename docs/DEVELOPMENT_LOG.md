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
