# UpdatePDF — Bug Tracker

Opened 2026-12-22 from the beta-readiness audit. Every bug below was **reproduced by a test** unless marked "code review" or "likely".

Severity: **S1 Critical** (security/money, or a hero feature fully broken) · **S2 High** (feature broken) · **S3 Medium** · **S4 Low**

| ID | Sev | Area | Title | Status | Est. fix |
|---|---|---|---|---|---|
| BUG-001 | S1 | Database security | Users can set their own credit balance and plan | Fixed in code (0009/0010) — tested, not applied to live DB | 1–2h |
| BUG-012 | S1 | Database security | `refund_credits` / `debit_credits` callable from any browser for any user | Fixed in code (0009/0010) — tested, not applied to live DB | (with 001) |
| BUG-002 | S1 | Cheque | Cheque PDF crashes on every cheque | **Fixed in code** (Unicode font + vector MICR symbols) — 34 tests, samples in `docs/samples/cheque/`; not yet tested signed-in | done |
| BUG-005 | S2 | PDF.co | PDF→Word and Fill Form call endpoints that don't exist (404) | **Fill Form fixed in code** (`/v1/pdf/edit/add` fields). **PDF→Word: PDF.co has no such endpoint** — tool switched off (503, no charge) until a provider is chosen | decision |
| BUG-006 | S2 | PDF.co | Compress times out (60s) even on a 2-page file | **Fixed in code:** root cause was polling `GET /job/check?jobid=` (docs: POST with body) and the deprecated `/pdf/optimize`; now `/v2/pdf/compress` + POST job/check, 240 s budget. Real PDF.co run passed 2026-12-22 | done |
| BUG-007 | S2 | PDF.co | PDF→JPG / PDF→PNG save a JSON list of links as a ".zip" | **Fixed in code:** real images downloaded and checked; 1 page → image, more → ZIP built on our server. Real PDF.co run passed 2026-12-22 | done |
| BUG-008 | S2 | PDF.co | Edit PDF saves PDF.co's JSON link file instead of the PDF | **Fixed in code:** output checked to be a PDF; also fixed wrong field names (`page/fontSize/fontColor` → `pages/size/color`) and images sent in the text list. Real PDF.co run passed 2026-12-22 | done |
| BUG-010 | S2 | Privacy | Uploaded/output files are never deleted (no cleanup job) | **Fixed in code 2026-12-22:** migration 0015 (`claim_file_cleanup`, `list_orphan_storage_objects`) + `/api/internal/cleanup-files` (daily Vercel Cron; optional 15-min pg_cron script). Expired files are refused (410) and never signed even before physical deletion; signed links never outlive the file. Retention configurable (`lib/config/retention.ts`). Needs 0015 applied | done (pending migration) |
| BUG-003 | S2 | Fonts | "₹" and other non-Latin characters crash PDF generation | **Fixed in code (2026-12-22):** shared document engine `lib/pdf/` with bundled Noto Sans (OFL) — invoice, cheque and all 10 templates. ₹ prints; Indian grouping; DD/MM dates for INR/EUR/GBP. Hindi/Telugu rejected with a clear message (BUG-031) | done |
| BUG-004 | S2 | Templates | Multi-line text crashes Resume, Salary slip, Daily planner, Content calendar | **Fixed in code (2026-12-22):** every template wraps, keeps paragraphs, paginates (max 40 pages, page numbers), repeats table headers; no silent truncation | done |
| BUG-009 | S2 (likely) | Text extraction | pdf.js `workerSrc = ""` fails in Node — may break PDF→Text, Chat, Summarize, Translate, Health Score, Brain | **Fixed in code:** worker module pre-loaded; pdf.js kept external in the build (worker traced). Real local tests | done |
| BUG-011 | S2 | Legal | Signup links to /terms and /privacy, both 404 | **Pages built 2026-12-23** (draft notice shown until founder details + legal review: `lib/config/legal.ts`) | 🔒 founder + lawyer |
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
| BUG-026 | S4 | Code quality | Pre-existing lint problems — 4 errors (unescaped quotes in chat page) + 5 warnings | **Fixed 2026-12-22:** quotes escaped, unused state/imports removed, signature previews use `next/image`, icon renamed (false `alt` warning). `eslint .` → 0 problems | done |
| BILL-01…07 | — | Billing | Gaps between founder billing direction and code (wallet, prorated upgrades, next-cycle downgrades, grace period, refunds, free refresh, final pricing) — see BILLING_POLICY.md | Not started | — |
| BUG-028 | S3 | Cheque | Two different `amountToWords` copies; server copy printed "One Million  Thousand Five" for 1,000,005 | Fixed (one shared copy) | done |
| BUG-029 | S3 | Cheque | Long payee/memo/bank text overflowed into other fields; amount in words was silently truncated | Fixed (shrink-to-fit, 2-line wrap, clear error) | done |
| BUG-030 | S4 | Cheque | Corrupt signature image silently skipped (cheque printed unsigned with no warning) | Fixed (clear 400 error) | done |
| BUG-027 | S3 | Billing | Refunds/chargebacks don't claw back credits; free plan has no monthly refresh despite pricing copy — see BILLING_POLICY.md | Needs decision | — |
| BUG-031 | S3 | Fonts | Hindi, Telugu and other Indic scripts can't be printed. Font coverage alone isn't enough: tested with official Noto Devanagari/Telugu — @pdf-lib/fontkit crashes during shaping, and with a workaround the vowel signs and conjuncts are drawn wrongly. Now rejected with a clear 400 message | Open — needs a HarfBuzz shaping step (harfbuzzjs) or a different renderer; see `frontend/src/assets/fonts/README.md` | 1–2 days |
| BUG-032 | S3 | Fonts | page-numbers, translate, voice-to-doc and watermark still use Helvetica (StandardFonts) and will crash on ₹ / non-Latin text | Open — move them to `lib/pdf/engine.ts` | 2–3h |
| BUG-033 | S3 | PDF | pdf-lib writes all ToUnicode entries in one block; strict readers garble copy/paste/search after 100 different glyphs | Fixed in engine (`saveDocument` splits blocks); regression-tested | done |
| BUG-034 | S2 | Costs | Every PDF.co tool costs us ≈ $0.014 per run (25 PDF.co credits) but earns $0.0095 (Pro) / $0.0049 (Business) / $0 (Free) at 1 credit; OCR costs ≈ $0.055 vs $0.0475 earned — see PDF_TOOLS_COSTS.md | Needs pricing decision (no change made) | — |
| BUG-035 | S3 | Credits | `refund_credits` had no database-level idempotency | **Fixed in code 2026-12-22 (migration 0012, not applied):** unique ledger indexes allow one `job_charge:*` and one `job_refund:*` per job; refunds go through `fail_tool_job` (row-locked, once). Applies to the 8 runner tools; see BUG-041 for the rest | done (pending migration) |
| BUG-036 | S2 | Storage | `uploads` bucket only allows `application/pdf`, so Edit PDF image uploads are rejected by Storage | Fixed in migration 0011 — **not applied** to live DB | apply |
| BUG-037 | S4 | Edit PDF | WebP images can be uploaded but Edit PDF refuses them (PDF.co WebP support unverified); image rotation is refused (PDF.co images have no rotation) | Open — clear 415/400 message today | 0.5h |
| BUG-038 | S3 | PDF.co | OCR and Protect used the old pattern (charge before job, raw errors stored and logged, unchecked output) | **Fixed 2026-12-22:** both on `runFileTool` — same endpoints, options, costs; output checked as PDF; password never stored; OCR language limited to the UI list. Mocked tests only (no paid calls) | done |
| BUG-039 | S2 | Hosting / credits | Vercel kills a function at `maxDuration` (300 s Hobby) with no cleanup; a request killed after charging left the user charged and the job stuck | **Fixed in code 2026-12-22 — needs migration 0012 applied + a scheduler.** Job + charge atomic (`start_tool_job`), state machine, expiry = maxDuration + 60 s, refund-once, reconcile on poll + `/api/internal/reconcile-jobs` + optional pg_cron. 42 real-SQL tests. Covers the 8 PDF tools on the runner; see BUG-041 | done (pending migration) |
| BUG-041 | S2 | Credits | 21 charging routes debited before creating a job and refunded in app code (some without a job reference, some with no job row), so a killed request could lose credits | **Fixed in code 2026-12-22** (3 local commits): all 21 on the durable lifecycle — AI routes via `runJob`/`chargedStream` (streamed answers charged only once saved; disconnects and provider errors refunded), page tools via `runFileTool`, cheque/invoices/templates via `runJob`. Needs migrations 0012–0014 applied. Inventory: docs/CHARGING_ROUTES_INVENTORY.md | done (pending migrations) |
| BUG-042 | S2 | Storage / credits | Policy 0005 "users read own outputs" let users list and download objects in outputs/<uid>/ directly — including the output of a job that was later refunded (killed after upload, late result) | **Fixed in code 2026-12-22:** migration 0014 drops the policy; downloads are signed URLs from server code only, and only for done jobs (rule 4). Tested on PGlite | done (pending migration) |
| BUG-044 | S2 | Security / privacy | Users could INSERT `files` rows directly (0002 policy) with any `storage_path` and `expires_at`: a row pointing at another user's object would let tools read it via the service role (needs the victim's user id + file id, both random UUIDs), and `expires_at = null` opted out of deletion | **Fixed in code 2026-12-22:** 0015 removes user INSERT/UPDATE on files (all inserts are server-side) and requires new paths inside the owner's folder; cleanup only deletes objects in the row owner's folder. Tested | done (pending migration) |
| BUG-045 | S2 | Data | Deleting a `files` row would (a) fail for any file referenced by jobs/cheques/invoices/template instances (FKs without ON DELETE) and (b) cascade-delete Chat with PDF's search index after 1 hour, breaking chat | **Fixed in code:** 0015 sets those FKs to ON DELETE SET NULL (history kept); files used by a live chat session or Brain workspace keep their row (index) and only lose the raw object | done (pending migration) |
| BUG-046 | S1 | Privacy / accounts | **Account deletion fails** for anyone who has run a tool: `tool_jobs.user_id` is ON DELETE SET NULL but the 0012 trigger rejects owner changes ("job owner and charge cannot change"); `brain_agents`/`audit_logs` FKs also had no ON DELETE | **Fixed in code 2026-12-23:** 0016 allows owner → NULL only (history anonymised), cascades agents, nulls audit logs. Tested (before/after/rollback) | done (pending migration) |
| BUG-047 | S2 | Privacy | Chat conversations (can quote documents) were never deleted — `chat_sessions.expires_at` unused; expired sessions could still be messaged (charged, empty search); deleting a Brain workspace left its text index up to 30 days | **Fixed in code:** 0016 `purge_expired_chat_sessions` (run by cleanup, then file + index removed in the same run); expired chat → 410, not charged; ingest won't reuse expired sessions; workspace delete removes its files/index. Tested | done (pending migration) |
| BUG-048 | S2 | Privacy / legal | User-facing claims were false: "automatically deleted after 1 hour" (nothing was deleted; chat text kept 30 days), "audio never stored", "we never read your documents" (text goes to OpenAI; files to PDF.co) | **Fixed:** single source `lib/config/retention-copy.ts` (expire 1 h, deleted ≤ 48 h, processor named); a test fails if wording and schedule drift. See docs/PRIVACY_DATA_LIFECYCLE.md | done |
| BUG-049 | S1 | Security | Production dependencies had 27 known vulnerabilities (3 critical: Next.js middleware bypass, server-action DoS; pdf.js JS execution on malicious PDFs, which we parse server-side) | **Fixed:** Next 16.5.3, pdf.js 6.5 (API change handled), `npm audit fix`; production audit 0; CI now fails on new high/critical | done |
| BUG-050 | S1 | Billing | **Deleting an account does not cancel the Stripe subscription**, so a deleted user keeps being charged with no account to use or cancel from (`deleteAccount` in `app/actions/settings.ts` only deletes the auth user) | **Fixed 2026-12-23:** deletion refused while a subscription can still charge (active/trialing/past_due/unpaid/incomplete and not cancelling at period end); fails closed if the check errors; no Stripe calls. Settings warning corrected (it falsely said deletion cancels the subscription). Tested | done |
| BUG-043 | S3 | Tests | Billing DB tests timed out intermittently when 12 workers each ran in-memory Postgres instances | **Fixed:** vitest capped at 4 workers + 60 s hook timeout; every full run since has been clean | done |
| BUG-040 | S3 | PDF.co | PDF.co reports failures in text (async jobs just say "failed"; sync password errors come back as HTTP 401), so users got generic errors / "unavailable" | Fixed (found by the real run): failure text classified, never shown or logged; re-verified for real at 0 credits | done |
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

### Fix for BUG-005–009 (2026-12-22, branch `fix/pdf-tools-reliability`, uncommitted)
- **Docs checked:** developer.pdf.co (job-check, pdf-compress, pdf-add, fill-pdf-forms, pdf-to-image, response-codes, credits, limits).
- **Client** (`frontend/src/lib/pdf-co.ts`): every job async + `POST /v1/job/check {jobid}` (working/success/failed/aborted), 240 s budget; PDF.co status codes mapped to clear user messages (441 password, 442 damaged, 443 permissions, 449/450 page range, 402/401 → "temporarily unavailable"); start requests re-sent only on 429/502/503/504 (PDF.co didn't take the job, so no double charge); polling/downloads retried; results followed through JSON wrappers and checked by file signature (`%PDF-`, JPEG, PNG). No raw PDF.co text or URLs in errors/logs.
- **Job runner** (`frontend/src/lib/jobs/run-file-tool.ts`): debit → job → process → store → done; any failure refunds **once**, marks the job failed with a safe message, logs only tool/job id/code. Checks before charging: owner, PDF type (415), size (413), empty (400). Downloads now keep the real file name (`Content-Disposition`).
- **Tools:** Compress `/v2/pdf/compress`; JPG/PNG one image or ZIP; Edit correct field names; Fill Form `/v1/pdf/edit/add` with local field-name check (free); PDF→Text local pdf.js; PDF→Word switched off (503, no charge, banner on page).
- **Tests:** `frontend/tests/pdf-tools/` — 77 always-on tests (**mocked** PDF.co + **real local** pdf.js) and 14 **real PDF.co** tests (skipped unless `PDFCO_REAL=1`). Real run 2026-12-22: 14/14 passed, **250 credits** (9,775 → 9,525). See docs/PDF_TOOLS_COSTS.md. **No signed-in browser tests** yet.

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
- **Done (2026-12-22, code):** migration 0015 + `/api/internal/cleanup-files`. Rules: due = expired + 15 min grace; never files of queued/processing jobs or brand-kit logos; chat/Brain files lose only the object while referenced; orphaned objects (interrupted uploads/outputs, failed removals) removed after 2 h. Access is blocked at expiry regardless of when the bytes go.

### BUG-011 — Terms and Privacy pages missing (S2)
- Signup says "By signing up you agree to our Terms and Privacy Policy" — both links 404. Required before any public user signs up.
