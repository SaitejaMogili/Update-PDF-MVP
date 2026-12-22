# Signed-in browser smoke test — every enabled tool

Run on the **staging preview** first (see `docs/STAGING_SETUP.md`), then a short pass on production after deploy.
Use **synthetic files only** (`docs/samples/`, or throw-away PDFs). Two test users: **U1** (main) and **U2** (cross-user checks).

**For every tool, record:** ✅/❌, the credit balance before → after, and anything odd. A failed run must show a clear message and **no net charge** (refund appears in Settings → credit history, if shown).

Before you start: note U1's credit balance on the dashboard. Paid providers: with `PDF_CO_API_KEY` / `OPENAI_API_KEY` unset, those tools should answer "not configured", with **no charge**. That is the first check. Only add keys when you approve paid testing.

## A. Account and access
- [ ] Sign up U1 (email confirm works), log out, log in, forgot-password email arrives
- [ ] Logged out: `/dashboard` and every `/tools/*` page redirect to login; `/api/jobs/<any>` → 401
- [ ] Settings: change name, saved
- [ ] Pricing page loads; "Upgrade" while logged out goes to login (Stripe **test mode** only, if enabled)

## B. Local tools (no outside provider; 1 credit each)
| Tool | Happy path | Error case | Credits |
|---|---|---|---|
| Merge | 2 PDFs → one file, order kept | 1 file only → clear error, no charge | −1 |
| Split | Range `1-2` → file with 2 pages | Range `9-12` on a 3-page PDF → error before charge | −1 |
| Rotate | 90° → pages rotated | Damaged file (rename a .txt to .pdf) → error, refunded | −1 |
| Delete pages | Remove p2 of 3 → 2 pages | Delete all pages → rejected | −1 |
| Extract pages | p1,3 → 2 pages | Page out of range → error | −1 |
| Duplicate pages | p1 ×2 → +1 page | Invalid list → error | −1 |
| Reorder pages | 3,1,2 → new order | Incomplete order → error | −1 |
| Add blank page | After p1 → +1 page | Damaged file → refunded | −1 |
| Page numbers | Numbers visible | Damaged file → refunded | −1 |
| Watermark | Text visible on every page | Empty text → validation error | −1 |
| JPG → PDF / PNG → PDF | 2 images → 2-page PDF | A PDF uploaded as image → rejected | −1 |
| PDF → Text | Text file with line breaks | Scanned (image-only) PDF → "run OCR first", refunded | −1 |
| Cheque | Synthetic payee/amount → PDF; amount in words correct; INR and USD | Invalid date → 400, refunded | −1 |
| Invoice (tool) | 3 line items + tax → totals correct | Invalid date → 400, refunded | −1 |
| Saved invoice → Generate | Draft → PDF; status "generated" | Another user's invoice id (U2) → 404 | −1 |
| Templates (each of the 10) | Fill required fields → PDF | Missing required field → 400 before charge | template cost |

## C. PDF.co tools (only with an approved PDF.co key; each run spends PDF.co credits)
| Tool | Happy path | Error case |
|---|---|---|
| Compress | Smaller file | Password-protected PDF → clear error, refunded |
| PDF → JPG / PNG | Images (ZIP if several pages) | Damaged file → refunded |
| Edit PDF | Add text + image → visible | Image > limit → rejected before charge |
| Fill form | Fields filled | Non-form PDF → clear message |
| OCR (5 credits) | Scanned PDF → searchable | Damaged file → refunded |
| Protect | Password required to open | Weak/empty password → validation error |
| PDF → Word | **Disabled** (BUG-005): shows "not available", **no charge** | — |

## D. AI tools (only with an approved OpenAI key)
| Tool | Happy path | Error case | Credits |
|---|---|---|---|
| Summarize | Summary shown | Image-only PDF → "run OCR", refunded | −3 |
| Health score | Score + findings | Same | −5 |
| Translate | Translated PDF downloads | Unsupported/empty → refunded | −5 |
| Chat with PDF | Ingest → ask 2 questions → answers cite pages | Close the tab mid-answer → that message refunded | −5 per answer |
| Brain | Workspace → add 2 PDFs → ask a cross-doc question | Delete a document → it's no longer cited | −5 per answer |
| Voice → Document | 20 s recording → PDF | Deny the microphone → clear message, no charge | −10 |

## E. Jobs, downloads and retention
- [ ] Dashboard "recent jobs" lists tool runs (not chat messages)
- [ ] A download link works; the file name is sensible (`<name>-compressed.pdf`, etc.)
- [ ] **Cross-user:** copy a job id from U1 → as U2 open `/api/jobs/<id>` and `/api/jobs/<id>/download` → 404
- [ ] **Expiry** (staging with `FILE_RETENTION_MINUTES=10`): upload → wait 11 min → use in a tool → "expired", **no charge**; an old download link → "expired"
- [ ] **Cleanup:** call `/api/internal/cleanup-files` with the staging secret → counts > 0; Supabase Storage no longer has those objects
- [ ] **Reconcile:** call `/api/internal/reconcile-jobs` → `{"ok":true,...}`
- [ ] Without the secret, both endpoints → 401

## F. Privacy notices (copy check)
- [ ] Tool pages show "Downloads expire after 1 hour … deleted within 48 hours" (+ "PDF.co" or "OpenAI" where relevant)
- [ ] The Chat page shows the 30-day text/conversation rule
- [ ] The Voice page shows the transcription notice

## G. Account deletion (needs 0016)
- [ ] U2 runs one tool, then Settings → Delete account → succeeds
- [ ] In Supabase: U2's profile, files, chat and Brain rows are gone; U2's job rows remain with an empty owner
- [ ] After the next cleanup run (≥ 2 h later), U2's Storage folder is empty

## H. Sign-off
Tester, date, environment (staging/prod), commit hash, pass count / total, issues filed as BUG-0xx.
