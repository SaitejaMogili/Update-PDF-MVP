# UpdatePDF — Feature Audit

**Audit date:** 2026-12-22 · **Code version:** `main` @ `8a4b77f` · **Auditor:** Claude (CTO/QA role)

## How features were tested

| Method | What it proves |
|---|---|
| **Engine test** | The tool's processing code was run directly on synthetic PDFs (pdf-lib locally, or real PDF.co API calls) and the output file was opened and checked. |
| **API test** | The endpoint was called over HTTP against the running dev server. |
| **Browser test** | The page was loaded in a real browser (desktop + 375px mobile). |
| **Code review** | Code was read only. **Never used to mark a feature GREEN.** |

**Not yet done:** full logged-in browser flow (upload → process → download). Signing in goes through Supabase Auth (a remote service), which Claude is not permitted to sign into — the founder must sign in for that pass. See `LAUNCH_CHECKLIST.md` → "Manual test script".

## Status key

- 🟢 **GREEN** — functionally tested and working (engine-level unless stated)
- 🟡 **YELLOW** — implemented but incomplete or not yet tested end-to-end
- 🔴 **RED** — broken (a test failed)
- ⚪ **GREY** — missing, or blocked by missing configuration

> Every 🟢 below is **engine-tested**, not yet end-to-end through the UI. A feature becomes "launch-ready" only after the logged-in manual pass.

## Summary

| Status | Count |
|---|---|
| 🟢 GREEN (engine) | 22 |
| 🟡 YELLOW | 9 |
| 🔴 RED | 13 (from 8 distinct bugs) |
| ⚪ GREY | 14 |

(Counted per row in sections 1–9; platform checks in section 10 are listed separately.)

---

## 1. PDF manipulation tools (pdf-lib, run on server)

| Feature | FE | BE | Tested | Result | Missing config | Bugs | Fix time | Cost / run | Priority |
|---|---|---|---|---|---|---|---|---|---|
| Merge | ✅ | ✅ | Engine | 🟢 2+3 pages → 5; corrupt file rejected | — | — | — | ~$0 (server CPU) | P0 |
| Split | ✅ | ✅ | Engine | 🟢 page-range parsing + output correct | — | — | — | ~$0 | P0 |
| Rotate | ✅ | ✅ | Engine | 🟢 all pages rotated 90° | — | — | — | ~$0 | P0 |
| Delete pages | ✅ | ✅ | Engine | 🟢 5 → 3 pages; "delete all" rejected | — | — | — | ~$0 | P0 |
| Extract pages | ✅ | ✅ | Engine | 🟢 | — | — | — | ~$0 | P0 |
| Reorder pages | ✅ | ✅ | Engine | 🟢 | — | — | — | ~$0 | P1 |
| Duplicate pages | ✅ | ✅ | Engine | 🟢 | — | — | — | ~$0 | P2 |
| Add blank page | ✅ | ✅ | Engine | 🟢 | — | — | — | ~$0 | P2 |
| Page numbers | ✅ | ✅ | Engine | 🟢 | — | — | — | ~$0 | P1 |
| Watermark | ✅ | ✅ | Engine | 🟢 (with UI colour format) | — | BUG-016 (no colour validation) | 0.5h | ~$0 | P1 |
| Sign PDF | ❌ | lib only | — | ⚪ no page/route | — | — | — | — | P3 |

## 2. Conversion tools

| Feature | FE | BE | Tested | Result | Missing config | Bugs | Fix time | Cost / run* | Priority |
|---|---|---|---|---|---|---|---|---|---|
| JPG → PDF | ✅ | ✅ | Engine (PNG input) | 🟢 | — | — | — | ~$0 | P0 |
| PNG → PDF | ✅ | shares JPG route | Engine | 🟢 | — | — | — | ~$0 | P1 |
| PDF → JPG | ✅ | ✅ | Engine (PDF.co) | 🟢 fixed — real PDF.co run passed 2026-12-22 (output files verified); signed-in UI test pending. 1 page → .jpg, more → ZIP of page images | — | BUG-007 | done | 25 PDF.co credits/call (≈ $0.014) | P0 |
| PDF → PNG | ✅ | ✅ | Engine (PDF.co) | 🟢 fixed — real PDF.co run passed 2026-12-22 (output files verified); signed-in UI test pending. 1 page → .png, more → ZIP | — | BUG-007 | done | 25 credits/call | P2 |
| PDF → Word | ✅ (shows "unavailable") | ✅ (503, no charge) | — | ⛔ switched off: PDF.co has no PDF→Word endpoint. Needs a provider decision | — | BUG-005 | decision | — | P0 |
| PDF → Text | ✅ | ✅ | Local pdf.js (free) | 🟢 fixed in code — real local tests (1/3 pages, Unicode, scanned, encrypted, corrupt); needs signed-in check | — | BUG-009 | done | ~$0 (100 pages ≈ 0.2 s) | P1 |
| Compress | ✅ | ✅ | Engine (PDF.co) | 🟢 fixed — real PDF.co run passed 2026-12-22 (output files verified); signed-in UI test pending. Now /v2/pdf/compress + correct job polling | — | BUG-006 | done | 25 credits/call | P0 |
| Protect (password) | ✅ | ✅ | Engine (PDF.co) | 🟢 valid PDF returned; on shared runner since 2026-12-22 (mocked tests; no new paid run) | — | — | — | 25 credits | P1 |
| Word/Excel/PPT → PDF, PDF → Excel/PPT, HTML → PDF | ❌ | partial lib | — | ⚪ not built | — | — | — | — | P3 (post-beta) |

\* PDF.co credits measured on this account (10,000 credits available on 2026-12-22). Dollar cost depends on your PDF.co plan — divide plan price by plan credits.

> **Costs:** see [PDF_TOOLS_COSTS.md](PDF_TOOLS_COSTS.md) — every PDF.co tool costs ≈ $0.014 per run, more than a 1-credit charge earns on any plan.

> **Credits safety (2026-12-22, BUG-039/041):** **every** charging tool (29 routes: PDF tools, page tools, AI tools incl. streamed chat, cheque, invoices, templates) creates its job and charge in one database transaction and is refunded automatically — exactly once — if it fails or the server is killed. Chat answers are charged only once fully streamed and saved. Needs migrations 0012–0014 applied. See docs/CHARGING_ROUTES_INVENTORY.md.

> **File retention (2026-12-22, BUG-010):** uploads and outputs expire after `FILE_RETENTION_MINUTES` (default 60). Expired files are refused and never get download links; the cleanup job deletes them (daily on Vercel Hobby, optional every 15 min via pg_cron). Chat/Brain keep their search index while the session/workspace exists. Needs migration 0015.

## 3. OCR & editing

| Feature | FE | BE | Tested | Result | Missing config | Bugs | Fix time | Cost / run | Priority |
|---|---|---|---|---|---|---|---|---|---|
| OCR | ✅ | ✅ | Engine (PDF.co) | 🟢 searchable PDF returned; on shared runner since 2026-12-22 (mocked tests; no new paid run) | — | — | — | **100 credits** (2 pages) — most expensive tool | P1 |
| Edit PDF (add text/image) | ✅ | ✅ | Engine (PDF.co) | 🟢 fixed — real PDF.co run passed 2026-12-22 (output files verified); signed-in UI test pending. Images also need migration 0011 (BUG-036) | — | BUG-008 | done | 25 credits/call | P1 |
| Fill PDF Form | ✅ | ✅ | Engine (PDF.co) | 🟢 fixed — real PDF.co run passed 2026-12-22 (output files verified); signed-in UI test pending. Field names checked locally before charging | — | BUG-005 | done | 25 credits/call | P2 |

## 4. AI tools

| Feature | FE | BE | Tested | Result | Missing config | Bugs | Fix time | Est. cost | Priority |
|---|---|---|---|---|---|---|---|---|---|
| Chat with PDF | ✅ | ✅ | No | ⚪ blocked | `OPENAI_API_KEY` | BUG-009 may affect ingest | 2h test | Not measurable yet | P1 |
| Summarize | ✅ | ✅ | No | ⚪ blocked | `OPENAI_API_KEY` | BUG-009 may affect | 1h test | Not measurable yet | P1 |
| Translate | ✅ | ✅ | No | ⚪ blocked | `OPENAI_API_KEY` | BUG-009; non-Latin output likely hits BUG-003 | 1h test | Not measurable yet | P2 |
| Health Score | ✅ | ✅ | No | ⚪ blocked | `OPENAI_API_KEY` | BUG-009 may affect | 1h test | Not measurable yet | P2 |
| Voice → Document | ✅ | ✅ | No | ⚪ blocked | `OPENAI_API_KEY` (Whisper + GPT) | — | 1h test | Not measurable yet | P3 |

Note: the AI tools use **OpenAI** (not Anthropic, despite `ANTHROPIC_API_KEY` being referenced in `lib/anthropic.ts`).

## 5. Document Brain

| Feature | FE | BE | Tested | Result | Missing config | Bugs | Fix time | Priority |
|---|---|---|---|---|---|---|---|---|
| Workspaces (create/list/delete) | ✅ | ✅ | API: 401 without login ✅ | 🟡 logged-in flow untested | — | — | 1h test | P3 |
| Add documents / indexing | ✅ | ✅ | No | ⚪ blocked | `OPENAI_API_KEY` (embeddings) | BUG-009 may affect | 2h test | P3 |
| Cross-doc search | ✅ | ✅ | No | ⚪ blocked | `OPENAI_API_KEY` | — | — | P3 |
| Multi-doc chat | ✅ | ✅ | No | ⚪ blocked | `OPENAI_API_KEY` | — | — | P3 |
| Library Health | UI "Coming soon" | ❌ | — | ⚪ | — | — | — | P4 |
| Knowledge graph / custom agents / workflow marketplace | ❌ | ❌ | — | ⚪ not built | — | — | — | P4 |

## 6. Finance

| Feature | FE | BE | Tested | Result | Missing config | Bugs | Fix time | Priority |
|---|---|---|---|---|---|---|---|---|
| Cheque printing | ✅ | ✅ | Engine + 34 tests | 🟡 **fixed in code 2026-12-22** — renders, samples verified visually; signed-in flow + physical print not yet tested. MICR line is layout only (not E-13B) | — | BUG-002 ✅ | 0.5h test | P0 (hero feature) |
| Cheque — amount to words | — | ✅ | Engine | 🟢 "$4,820" → "Four Thousand Eight Hundred Twenty and 00/100" | — | — | — | P0 |
| Invoice generator (USD/EUR/GBP…) | ✅ | ✅ | Engine | 🟢 professional output verified visually | — | — | — | P0 |
| Invoice in INR (₹) | ✅ | ✅ | Engine | 🟢 fixed in code 2026-12-22 (₹, Indian grouping, DD/MM) | — | BUG-003 | done | needs signed-in test |
| Saved invoices (list/edit/delete) | ✅ | ✅ | API: 401 ✅ | 🟡 logged-in flow untested | — | — | 1h test | P1 |

## 7. Templates (10)

Tested by rendering every template with sample values. *Update 2026-12-22:* all 10 templates now render through the shared engine — multi-line text, long text, ₹/€/£, special characters and empty optional fields tested; samples in `docs/samples/templates/` checked visually.

| Template | Single-line values | Multi-line text (Enter key) | Status | Priority |
|---|---|---|---|---|
| Invoice | 🟢 | 🟢 | 🟢 | P1 |
| Resume (AI-assisted) | 🟢 | 🟢 fixed 2026-12-22 | 🟡 needs signed-in test | P1 |
| Contract | 🟢 | 🟢 | 🟢 | P2 |
| Proposal (AI-assisted) | 🟢 | 🟢 | 🟢 | P2 |
| Salary slip | 🟢 | 🟢 fixed 2026-12-22 | 🟡 needs signed-in test | P2 |
| Daily planner | 🟢 | 🟢 fixed 2026-12-22 | 🟡 needs signed-in test | P3 |
| Content calendar | 🟢 | 🟢 fixed 2026-12-22 | 🟡 needs signed-in test | P3 |
| Business plan (AI-assisted) | 🟢 | 🟢 | 🟢 | P2 |
| Cheque | 🟢 (fixed 2026-12-22; ₹ prints, currency picker in UI, labelled US-style) | n/a (single-line fields; newlines rejected with a message) | 🟡 needs signed-in test | P1 |
| Job description | 🟢 | 🟢 | 🟢 | P2 |

AI-assist for templates was not tested (needs `OPENAI_API_KEY`). Free-tier watermark on templates (in spec) is **not implemented**.

## 8. Accounts & settings

| Feature | FE | BE | Tested | Result | Bugs | Priority |
|---|---|---|---|---|---|---|
| Signup page | ✅ | ✅ | Browser (desktop + mobile), no console errors | 🟡 page loads; account creation not tested (needs founder) | BUG-011 (Terms/Privacy links 404) | P0 |
| Login page | ✅ | ✅ | Browser | 🟡 page loads; sign-in not tested | — | P0 |
| Forgot / reset password | ✅ | ✅ | HTTP 200 | 🟡 email flow untested | — | P0 |
| Protected pages redirect to login | — | ✅ | HTTP | 🟢 `/dashboard`, `/tools/*` → `/login?next=…` | — | P0 |
| Settings (profile, email, password, delete account) | ✅ | ✅ | No | 🟡 needs login | — | P1 |
| Google OAuth / magic link (in spec) | ❌ | ❌ | — | ⚪ not built | — | P3 |

## 9. Payments & credits

| Feature | FE | BE | Tested | Result | Missing config | Bugs | Priority |
|---|---|---|---|---|---|---|---|
| Stripe checkout / portal | ✅ | ✅ | API: 401 without login | ⚪ blocked | `STRIPE_SECRET_KEY`, `STRIPE_PRO_PRICE_ID`, `STRIPE_BUSINESS_PRICE_ID` | — | P1 |
| Stripe webhook | — | ✅ | 18 tests with synthetic signed events (real signature verification, synthetic secret) | 🟢 logic tested: renewals, duplicates, failed payments, plan changes, cancel, error→retry. Not yet tested against Stripe test mode | `STRIPE_WEBHOOK_SECRET` | BUG-020–024 fixed in code | P1 |
| Credit debit/refund | — | ✅ | 29 DB security tests (PGlite, Supabase-style roles) | 🟢 at DB level; holes closed by 0009 (not yet applied to live DB) | — | BUG-001/012/015 fixed in code | P0 |
| Subscription credits (start/renewal/upgrade/downgrade/cancel) | — | ✅ | 20 DB tests | 🟢 at DB level — policy pending approval (BILLING_POLICY.md) | — | BUG-020 fixed in code | P1 |
| Monthly credit refresh | — | ? | No | 🟡 depends on webhook | — | — | P1 |

## 10. Platform

| Area | Tested | Result | Notes |
|---|---|---|---|
| Homepage | Browser | 🟢 loads, no console errors | Mobile: no horizontal overflow measured; recheck by hand |
| Pricing page | Browser | 🟢 desktop + mobile | Shows $19 / $49 — pricing decision pending |
| Dashboard | — | 🟡 needs login | |
| Mobile responsiveness | Browser (375px) | 🟡 public pages OK; app pages need login | |
| Loading/error states | Code review | 🟡 failed tools refund credits; untested in UI | |
| All 45 API routes reject anonymous calls | API | 🟢 401 (webhook 400) | |
| Type-check | `tsc --noEmit` | 🟢 0 errors | |
| Automated tests | `npm test` | 🟢 67 tests (DB security, billing, webhook) | Tool/UI e2e tests still missing |
| Lint | `npm run lint` | 🟢 0 problems (BUG-026 fixed 2026-12-22) | |
| Production build | `npm run build` | 🟢 passes | |
