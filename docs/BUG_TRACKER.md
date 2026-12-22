# UpdatePDF — Bug Tracker

Opened 2026-12-22 from the beta-readiness audit. Every bug below was **reproduced by a test** unless marked "code review" or "likely".

Severity: **S1 Critical** (security/money, or a hero feature fully broken) · **S2 High** (feature broken) · **S3 Medium** · **S4 Low**

| ID | Sev | Area | Title | Status | Est. fix |
|---|---|---|---|---|---|
| BUG-001 | S1 | Database security | Users can set their own credit balance and plan | Fixed in code (0009/0010) — tested, not applied to live DB | 1–2h |
| BUG-012 | S1 | Database security | `refund_credits` / `debit_credits` callable from any browser for any user | Fixed in code (0009/0010) — tested, not applied to live DB | (with 001) |
| BUG-002 | S1 | Cheque | Cheque PDF crashes on every cheque | **Fixed in code** (Unicode font + vector MICR symbols) — 34 tests, samples in `docs/samples/cheque/`; not yet tested signed-in | done |
| BUG-005 | S2 | PDF.co | PDF→Word and Fill Form call endpoints that don't exist (404) | Open | 1–2h |
| BUG-006 | S2 | PDF.co | Compress times out (60s) even on a 2-page file | Open | 1–2h |
| BUG-007 | S2 | PDF.co | PDF→JPG / PDF→PNG save a JSON list of links as a ".zip" | Open | 1–2h |
| BUG-008 | S2 | PDF.co | Edit PDF saves PDF.co's JSON link file instead of the PDF | Open | 1h |
| BUG-010 | S2 | Privacy | Uploaded/output files are never deleted (no cleanup job) | Open | 2–3h |
| BUG-003 | S2 | Fonts | "₹" and other non-Latin characters crash PDF generation | **Fixed in code (2026-12-22):** shared document engine `lib/pdf/` with bundled Noto Sans (OFL) — invoice, cheque and all 10 templates. ₹ prints; Indian grouping; DD/MM dates for INR/EUR/GBP. Hindi/Telugu rejected with a clear message (BUG-031) | done |
| BUG-004 | S2 | Templates | Multi-line text crashes Resume, Salary slip, Daily planner, Content calendar | **Fixed in code (2026-12-22):** every template wraps, keeps paragraphs, paginates (max 40 pages, page numbers), repeats table headers; no silent truncation | done |
| BUG-009 | S2 (likely) | Text extraction | pdf.js `workerSrc = ""` fails in Node — may break PDF→Text, Chat, Summarize, Translate, Health Score, Brain | Confirm in app | 1–2h |
| BUG-011 | S2 | Legal | Signup links to /terms and /privacy, both 404 | Open | 2h (+ legal review) |
| BUG-013 | S3 | Abuse/cost | No rate limiting anywhere | Open | 3–4h |
| BUG-014 | S3 | Plans | Plan limits not enforced (50 MB for everyone; spec: 25 MB free) and no free-tier watermark on templates | Open | 2h |
| BUG-015 | S3 | Database | Users can insert arbitrary rows into their own `credit_ledger` (fake history) | Fixed in code (0009/0010) — tested, not applied to live DB | (with 001) |
| BUG-016 | S4 | Watermark | Colour value not validated; "#FF0000" crashes (UI sends "FF0000", so users don't hit it today) | Open | 0.5h |
| BUG-017 | S4 | Dev setup | Stray `C:\Users\shabb\package-lock.json` makes Next.js pick the wrong workspace root | Open | 0.1h (`turbopack.root`) |
| BUG-018 | S4 | Templates | Section headings sit tight against the first line (cosmetic) | Open | 0.5h |
| BUG-020 | S2 | Billing | Subscription renewal sets balance to the allowance AND adds the allowance again (double credits each month) | Fixed in code (0010 + webhook) — tested, not applied | done |
| BUG-021 | S2 | Billing | `subscriptions.user_id` had no unique key → webhook upsert failed, so no subscription row was stored (renewals couldn't find the user) | Fixed in code (0010) | done |
| BUG-022 | S2 | Billing | No webhook idempotency — duplicate/retried/concurrent Stripe events could grant credits again | Fixed in code (0010 + webhook) | done |
| BUG-023 | S2 | Billing | Webhook ignored database errors and returned 200, so Stripe never retried failed updates | Fixed (webhook) | done |
| BUG-024 | S3 | Billing | Plan read from subscription metadata, so portal upgrades/downgrades never changed the plan | Fixed (plan from price id) | done |
| BUG-025 | S3 | Tooling | No ESLint config; `next lint` removed in Next.js 16, so linting never ran | Fixed (eslint.config.mjs) | done |
| BUG-026 | S4 | Code quality | Pre-existing lint problems — now 6 errors (4 unescaped quotes in chat page, 2 `any` in pdf-text) + 5 warnings; cheque page and renderer ones fixed | Open | 0.5h |
| BILL-01…07 | — | Billing | Gaps between founder billing direction and code (wallet, prorated upgrades, next-cycle downgrades, grace period, refunds, free refresh, final pricing) — see BILLING_POLICY.md | Not started | — |
| BUG-028 | S3 | Cheque | Two different `amountToWords` copies; server copy printed "One Million  Thousand Five" for 1,000,005 | Fixed (one shared copy) | done |
| BUG-029 | S3 | Cheque | Long payee/memo/bank text overflowed into other fields; amount in words was silently truncated | Fixed (shrink-to-fit, 2-line wrap, clear error) | done |
| BUG-030 | S4 | Cheque | Corrupt signature image silently skipped (cheque printed unsigned with no warning) | Fixed (clear 400 error) | done |
| BUG-027 | S3 | Billing | Refunds/chargebacks don't claw back credits; free plan has no monthly refresh despite pricing copy — see BILLING_POLICY.md | Needs decision | — |
| BUG-031 | S3 | Fonts | Hindi, Telugu and other Indic scripts can't be printed. Font coverage alone isn't enough: tested with official Noto Devanagari/Telugu — @pdf-lib/fontkit crashes during shaping, and with a workaround the vowel signs and conjuncts are drawn wrongly. Now rejected with a clear 400 message | Open — needs a HarfBuzz shaping step (harfbuzzjs) or a different renderer; see `frontend/src/assets/fonts/README.md` | 1–2 days |
| BUG-032 | S3 | Fonts | page-numbers, translate, voice-to-doc and watermark still use Helvetica (StandardFonts) and will crash on ₹ / non-Latin text | Open — move them to `lib/pdf/engine.ts` | 2–3h |
| BUG-033 | S3 | PDF | pdf-lib writes all ToUnicode entries in one block; strict readers garble copy/paste/search after 100 different glyphs | Fixed in engine (`saveDocument` splits blocks); regression-tested | done |
| FUT-01 | — | Cheque | Indian cheque layout (CTS-2010: IFSC, "or Bearer", A/C payee, Indian date boxes). Today only the US-style layout exists; UI says so | Future task — needs physical validation with an Indian bank | — |
| FUT-02 | — | Invoice | Invoice has no discount field (not a bug: never built). Totals/taxes/decimals tested | Future feature if wanted | — |
| BUG-019 | S4 | Cheque | MICR line is not E-13B and not magnetic ink — printed cheques are not machine-readable by banks | Open — needs a licensed E-13B font + MICR toner + bank validation; do not advertise MICR | 2h + physical test |

---

## Details

### BUG-001 — Users can set their own credit balance and plan (S1)
- **Where:** `supabase/migrations/0002_rls.sql` → policy `"users update own profile"`.
- **Problem:** The policy allows a signed-in user to update **any column** of their own `profiles` row, including `credits_balance` and `plan`.
- **Repro (do not run against production):** signed in, in the browser console: `supabase.from('profiles').update({ credits_balance: 999999, plan: 'business' }).eq('id', myId)`.
- **Fix:** revoke column UPDATE and grant only safe columns (e.g. `full_name`, `avatar_url`), or add a `BEFORE UPDATE` trigger that rejects changes to `credits_balance`, `plan`, `credits_refresh_at` unless the caller is `service_role`.
- **Verified:** code review of migrations. Not tested against the live database (no write tests on production data).

### Fix for BUG-001 / 012 / 015 (2026-12-22, branch `fix/lock-credits-security`)
- New migration `supabase/migrations/0009_lock_credits_and_plan.sql`:
  - users may only update `full_name`, `avatar_url`, `updated_at` on their profile (column-level grant) and can no longer insert profiles;
  - `BEFORE UPDATE` trigger rejects changes to `credits_balance`, `plan`, `credits_refresh_at`, `email`, `id` unless the caller is the service role (second line of defence);
  - ledger insert policy dropped; users can only read their ledger;
  - `debit_credits` / `refund_credits` reject amounts ≤ 0, pin `search_path`, and are executable only by `service_role`.
- **Verified** on an in-memory Postgres (PGlite) with Supabase-style roles: all 8 attacks succeed before the migration (user reached 1,004,999 credits + Business plan) and are blocked after it; all 10 legitimate flows (rename, reads, service-role plan/credit changes, debit, refund, signup trigger) still pass.
- **Not yet applied to the live Supabase database** — needs founder approval.
- No application code changes were needed (all credit/plan writes already use the service role).

### Fix for BUG-020 / 021 / 022 / 023 / 024 (2026-12-22)
- Migration `0010_billing_idempotency.sql`: unique indexes on `subscriptions`, `billing_events` log (event id PK, grant key UNIQUE), and `apply_billing_event()` — one locked transaction per event; renewal **resets** to the allowance; duplicates by event id or by invoice are no-ops; unique-key races roll back and report duplicate.
- Webhook logic moved to `frontend/src/lib/billing/webhook.ts`; route is a thin wrapper. Plan comes from the price id; every DB error → HTTP 500 so Stripe retries.
- Policy documented in `docs/BILLING_POLICY.md` (9 items need approval).
- Tests: `tests/db/billing.test.ts` (20) + `tests/billing/webhook.test.ts` (18, incl. real Stripe signature verification with a synthetic secret).

### Review note on 0009 (caught before production)
- The backup trigger `protect_profile_billing_fields` was first written as `SECURITY DEFINER`, which made its caller check always pass (it ran as the owner). Changed to `SECURITY INVOKER`; a regression test now re-opens the column grant on purpose and proves the trigger blocks the change. The main column lock was unaffected.

### BUG-020 — Renewal doubles credits (S2)
- **Where:** `app/api/webhooks/stripe/route.ts` renewal handler: sets `credits_balance = allowance`, then calls `refund_credits(allowance)` "to append to ledger", which adds the allowance again.
- **Fix:** do the reset and the ledger row in one database function (e.g. `reset_credits`), or compute the delta and refund only that.

### BUG-012 — Credit functions callable by anyone (S1)
- **Where:** `0005_storage_and_credits.sql` → `debit_credits`, `refund_credits` are `SECURITY DEFINER`, take any `p_user_id`, and have no `REVOKE`. Postgres grants EXECUTE to PUBLIC by default, and Supabase exposes functions over its REST endpoint.
- **Impact:** anyone with the public anon key could call `rpc('refund_credits', { p_user_id: <any>, p_amount: 1000000 })`.
- **Fix:** `revoke execute on function … from public, anon, authenticated;` (server code uses the service role, so it keeps working). Also reject `p_amount <= 0`.

### Fix for BUG-002 / 028 / 029 / 030 (2026-12-22, branch `fix/lock-credits-security`)
- **Root cause:** pdf-lib's built-in Helvetica only encodes WinAnsi; the MICR line always contained "⑆" (U+2446), so every cheque crashed.
- **Font:** Liberation Sans Regular/Bold (SIL OFL 1.1 — commercial embedding allowed), copied from the already-installed `pdfjs-dist` package into `frontend/src/assets/fonts/` with its license. Embedded via `@pdf-lib/fontkit` (MIT), subset to used glyphs (~23 KB PDFs). Helper: `frontend/src/lib/pdf/fonts.ts`.
- **MICR line:** transit/on-us symbols drawn as vector shapes, digits in Courier. **Layout only — not E-13B, not magnetic ink, not validated by any bank.**
- **Unchanged:** page size 612×264 pt (8.5"×3.667"), every field position, print at 100% scale.
- **New:** optional `currency` (USD default, CAD, AUD, EUR, GBP, INR). Date order per currency (MM/DD/YYYY for USD/CAD, DD/MM/YYYY otherwise). INR uses Indian grouping (12,34,567.00) and "RUPEES ONLY". ₹ prints as "INR" because the bundled font has no ₹ glyph.
- **Errors:** unsupported characters (e.g. Telugu/Devanagari), multi-line text, impossible dates, letters in bank numbers, text too long, corrupt signature → `ChequeInputError` → HTTP 400 with a clear message + credit refund.
- **Not done:** India layout (CTS-2010 format, IFSC, "Bearer", A/C payee lines) — no Indian layout existed before, so none was added (FUT-01). *Update: the font switch to Noto (BUG-003 fix) now prints ₹, and the UI got a currency picker.*
- **Tests:** `frontend/tests/cheque/cheque.test.ts` (34). Each PDF re-opened with pdf-lib and pdf.js (text extracted). `CHEQUE_SAMPLES_DIR=… npx vitest run tests/cheque` regenerates the samples.

### Fix for BUG-003 / 004 / 031–033 (2026-12-22, uncommitted on `fix/lock-credits-security`)
- **Engine:** `frontend/src/lib/pdf/` — `fonts.ts` (embed Noto), `text.ts` (normalize, printable check, wrap), `format.ts` (currencies, Indian grouping, dates), `document.ts` (page flow, 40-page cap, footers, ToUnicode fix), `engine.ts` (one import). Used by invoice, cheque and templates.
- **Font:** Noto Sans Regular/Bold from the official notofonts repo, SIL OFL 1.1 (commercial use, embedding and redistribution allowed; no Reserved Font Name, so trimming is allowed). Trimmed with `frontend/scripts/build-fonts.mjs` to Latin/Greek/Cyrillic/currency (~195 KB each, from ~600 KB); PDFs embed only the glyphs used (12–25 KB). Liberation Sans removed.
- **Cheque:** ₹ now a real glyph. UI has a currency selector and says "US-style cheque layout" with a no-bank/no-MICR disclaimer.
- **Errors:** unsupported script, field over 20,000 characters, over 40 pages, cell taller than a page, bad numbers/dates → `DocumentInputError` → HTTP 400 + refund.
- **Tests:** `frontend/tests/documents/` (invoice + templates) and `tests/cheque`. Samples: `docs/samples/{invoices,templates,cheque}/`.

### BUG-002 — Cheque printing always crashes (S1) — original report
- **Where:** `frontend/src/lib/tools/cheque.ts:176-177`.
- **Error:** `WinAnsi cannot encode "⑆" (0x2446)`. The MICR line always contains "⑆", even when no bank numbers are entered, and the built-in Helvetica font can't draw it.
- **Impact:** Cheque tool **and** cheque template fail 100% of the time (credits are refunded).
- **Fix:** embed an E-13B MICR font (also fixes BUG-019), or as a stop-gap draw the transit symbols as shapes / use plain characters.

### BUG-003 — Non-Latin characters crash PDF generation (S2)
- **Where:** all pdf-lib generators using `StandardFonts` (invoice, cheque, templates, likely translate output).
- **Error:** `WinAnsi cannot encode "₹"`. INR is one of the 6 currencies in the invoice form.
- **Fix:** register `@pdf-lib/fontkit` and embed a Unicode TTF (e.g. Noto Sans) for text drawing.

### BUG-004 — Multi-line text crashes 4 templates (S2)
- **Where:** `frontend/src/lib/templates/renderer.ts` (resume, salary-slip, daily-planner, content-calendar paths).
- **Error:** `WinAnsi cannot encode "\n"`. Pressing Enter in any textarea field crashes the render.
- **Fix:** split on `\n` and draw line by line (the contract/proposal paths already do this — reuse that helper).

### BUG-005 — Wrong PDF.co endpoints (S2)
- **Where:** `frontend/src/lib/pdf-co.ts` → `pdfCoToWord` (`/pdf/convert/to/docx`), `pdfCoFillForm` (`/pdf/form/fill`).
- **Result:** both return HTTP 404 from PDF.co.
- **Fix:** check the current endpoints in the PDF.co docs (form filling is done via `/pdf/edit/add` with form fields).

### BUG-006 — Compress times out (S2)
- **Where:** `pdfCoCompress` → `/pdf/optimize` with a custom `profiles` string; polling gives up after 60s.
- **Fix:** check the endpoint/profile format against PDF.co docs; consider a longer poll window for large files.

### BUG-007 / BUG-008 — PDF.co result wrapper saved as the output (S2)
- **Where:** `app/api/tools/pdf-to-jpg`, `pdf-to-png`, `edit` routes.
- **Problem:** for these jobs PDF.co's result URL points to a **JSON file** (a list of page-image links, or `{"url": …}`), not the final file. The routes download it and save it as `.zip` / `.pdf`, so users would download a broken file.
- **Fix:** detect a JSON response, then fetch the real file(s); for images, build the ZIP server-side (or use PDF.co's ZIP output option).

### BUG-009 — pdf.js worker (S2, likely)
- **Where:** `frontend/src/lib/pdf-text.ts` sets `GlobalWorkerOptions.workerSrc = ""`.
- **Observed:** isolated test fails with `No "GlobalWorkerOptions.workerSrc" specified`. Needs confirming inside the running app (logged-in PDF→Text test).
- **Impact if real:** PDF→Text, Chat ingest, Summarize, Translate, Health Score, Brain indexing all fail.

### BUG-010 — Files never deleted (S2, privacy)
- `files.expires_at` defaults to now()+1 hour and the pricing page promises "Files deleted after 1 hour", but no cron/job deletes rows or Storage objects.
- **Fix:** Supabase `pg_cron` job or a scheduled Vercel cron route that deletes expired Storage objects and rows.

### BUG-011 — Terms and Privacy pages missing (S2)
- Signup says "By signing up you agree to our Terms and Privacy Policy" — both links 404. Required before any public user signs up.
