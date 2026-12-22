# UpdatePDF — Public Beta Launch Checklist

Status as of 2026-12-22. ✅ done · ⬜ to do · 🔒 needs founder action

## Gate 1 — Security (must pass before ANY real user)
- ✅ Repo has its own `.git`, matches GitHub `main` (`8a4b77f`)
- ✅ `.env*` files ignored; real key values never appeared in git history (scanned all commits)
- ✅ Server-only keys (service role, Stripe, OpenAI, PDF.co) never imported in browser code; modules guarded with `server-only`
- ✅ All 45 API routes reject anonymous requests (401); Stripe webhook verifies signatures
- ✅ Tool routes only load files where `user_id = current user`
- ✅ Storage buckets private; upload bucket limited to PDF, 50 MB; downloads via 1-hour signed URLs
- ✅ RLS enabled on all 22 tables
- ✅ BUG-001 / 012 / 015 — fixed in migration 0009 and tested locally
- 🔒 Apply migration 0009 to the live Supabase database
- ✅ BUG-020/021/022/023/024 — billing fixed in code (0010 + webhook), 38 billing tests
- ✅ Rollback scripts for 0009/0010 written and tested; runbook in `DATABASE_MIGRATION_RUNBOOK.md`
- 🔒 Approve billing policy decisions (`BILLING_POLICY.md`)
- 🔒 Back up production, then apply 0009 → 0010 following the runbook
- 🟡 BUG-010 — scheduled deletion of expired files: built + tested locally (0015, cleanup route, daily cron) — ⬜ apply 0015 — ⬜ optional 15-min schedule (`supabase/scripts/schedule_cleanup_files.sql`, after confirming pg_cron/pg_net on your plan) — ⬜ verify a test upload disappears after expiry in production
- ⬜ BUG-013 — rate limiting (per user + per IP) on tool and auth routes
- 🔒 Disable the stray git repo at `C:\Users\shabb\.git` (rename to `.git-old`)
- 🔒 Confirm in Supabase dashboard: email confirmation ON, leaked-password protection ON

## Gate 2 — Core tools work end-to-end
- ✅ BUG-002 cheque fixed in code (2026-12-22) — founder to print one sample at 100% scale on plain paper and check alignment
- ✅ BUG-003 (₹ / Unicode) and BUG-004 (templates) fixed in code (2026-12-22) — founder to generate one INR invoice and one resume while signed in
- ✅ BUG-005–009 PDF tools fixed; real PDF.co run 14/14 passed (2026-12-22, 250 credits) — ⬜ signed-in browser test of each tool
- 🟡 Credit reconciliation for all 29 charging routes (BUG-039/041) built and tested locally — ⬜ apply migrations 0011–0016 in order (founder approval, runbook) — ⬜ set `CRON_SECRET` (≥ 32 chars) in Vercel — ⬜ schedule pg_cron (`supabase/scripts/schedule_reconcile_jobs.sql`) — ⬜ deploy
- ✅ All charging routes on the job lifecycle (BUG-041, 2026-12-22)
- ✅ Lint clean (0 errors, 0 warnings)
- ⬜ Pull request reviewed and merged (founder)
- ✅ CI on every PR (type-check, lint, tests, build, audit, secret scan) — ⬜ enable GitHub "Dependency graph" so the dependency-review job can run
- ✅ Dependency vulnerabilities fixed (BUG-049)
- ✅ Retention notices accurate (BUG-048) — ✅ Privacy policy + Terms pages drafted (BUG-011) — ⬜ **fill in operator, address, contact email, governing law in `frontend/src/lib/config/legal.ts`, lawyer review, then set `reviewed: true`** (the "Draft" notice disappears)
- ✅ Account deletion blocked while a subscription can still charge (BUG-050)
- ⬜ Staging project + preview (docs/STAGING_SETUP.md) — ⬜ signed-in smoke test (docs/SMOKE_TEST_CHECKLIST.md)
- ⬜ Account deletion works in production (needs 0016, BUG-046)
- ⬜ Deploy order: migrations 0011–0016 **before** the app code (new code needs `start_tool_job`; old code keeps working after the migrations)
- ⬜ Apply migration 0011 (uploads bucket accepts images, for Edit PDF) — founder approval
- ⬜ Decide PDF→Word provider (BUG-005) and PDF.co tool pricing (BUG-034, see PDF_TOOLS_COSTS.md)
- ✅ Vercel: 300 s is the Hobby maximum and default with Fluid compute (docs checked) — routes use 300
- ⬜ BUG-032: move page-numbers / translate / voice-to-doc / watermark to the new font engine
- 🔒 Do not advertise Hindi/Telugu document support (BUG-031) or Indian cheque layouts (FUT-01)
- 🔒 Cheque marketing copy: do **not** claim bank compatibility or MICR compliance (MICR line is layout only, no magnetic ink)
- ⬜ Confirm/fix BUG-009 (text extraction)
- 🔒 Founder runs the **manual test script** below while signed in
- ⬜ Every launch tool passes: happy path + corrupt file + oversized file

## Gate 3 — Configuration
- 🔒 Add to `frontend/.env.local` (never paste keys in chat): `OPENAI_API_KEY`, `STRIPE_SECRET_KEY` (test mode `sk_test_…`), `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRO_PRICE_ID`, `STRIPE_BUSINESS_PRICE_ID`, `NEXT_PUBLIC_APP_URL`
- ⬜ Test AI tools and record real cost per run
- ⬜ Stripe test-mode: checkout, webhook, credits added, cancel, failed payment (logic already covered by synthetic-event tests)
- 🔒 Subscribe the webhook to: checkout.session.completed, invoice.paid, invoice.payment_succeeded, invoice.payment_failed, customer.subscription.updated, customer.subscription.deleted
- 🔒 Decide final pricing ($19/$49 credits vs $7.99/$14.99/$29.99)

## Gate 4 — Legal, privacy, SEO
- 🟡 `/privacy` and `/terms` pages built (BUG-011) — 🔒 founder details + legal review of wording
- ⬜ Cookie/analytics consent if analytics added
- ⬜ `sitemap.xml`, `robots.txt`, per-tool titles/descriptions, Open Graph images
- ⬜ Decide guest access: public tool pages (needed for SEO + ads) vs login-only beta
- ⬜ Custom 404 page

## Gate 5 — Deploy (only with founder approval)
- ⬜ Vercel preview deployment with production env vars
- ⬜ Supabase production migrations applied and verified
- ⬜ Error monitoring (Sentry free tier) and basic analytics
- 🔒 Approve public launch

---

## Manual test script (founder, ~60–90 min)

Use only synthetic documents (e.g. a 2–3 page PDF you create yourself — no real client or personal data).

1. Start the app: in a terminal, `cd C:\Users\shabb\Projects\UpdatePDF\frontend` then `npm run dev`, open http://localhost:3000.
2. **Signup:** create a test account with a test email you control. Record: confirmation email arrives? redirected to dashboard? 100 credits shown?
3. **Logout / login / forgot password:** each works?
4. **For each tool** (Merge, Split, Rotate, Delete, Extract, Reorder, Duplicate, Blank page, Page numbers, Watermark, JPG→PDF, PNG→PDF, Protect, OCR, Compress, PDF→Word, PDF→JPG, PDF→PNG, PDF→Text, Edit, Fill form):
   - upload → run → download → **open the downloaded file**
   - credits went down by the right amount?
   - try a non-PDF file renamed to `.pdf` → clear error + credits refunded?
5. **Cheque** and **Invoice** (try USD and INR) → open PDFs.
6. **Templates:** each of the 10, type text with line breaks in big text boxes.
7. **Settings:** change name, password.
8. **Mobile:** repeat 2 tools on your phone (same Wi-Fi: `http://10.2.0.2:3000`) or in the browser's mobile view.
9. Record each result as ✅ / ❌ + a one-line note in `DEVELOPMENT_LOG.md`.

Claude can run steps 4–8 itself in the browser pane once you have signed in there.
