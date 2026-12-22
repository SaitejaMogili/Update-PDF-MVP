# PDF tools — operating costs and processing (2026-12-22)

Sources: PDF.co official docs (developer.pdf.co: credits-per-api-function, async-and-sync-mode, url-input-and-request-limits, response-codes) and https://pdf.co/pricing, read 2026-12-22, **plus a real PDF.co test run on 2026-12-22** (approved budget 350 credits; results below).

## Real API test results (2026-12-22, synthetic documents)

Balance **9,775 → 9,525 = 250 credits used** (budget 350). Verified with PDF.co's balance endpoint before and after, and per call from `remainingCredits`. Note: the `credits` field PDF.co returns from job/check was **0** for every successful job — only the balance moved — so the app must not rely on that field for accounting.

| Operation | Input | Credits | Time | Output | Verified |
|---|---|---|---|---|---|
| Compress, 1 page | 659 KB | 25 | 4.3 s | 36 KB (**95 % smaller**) | opens, 1 page, text intact; mild JPEG softening of the photo |
| Compress, 3 pages | 1.98 MB | 25 | 4.1 s | 100 KB (**95 % smaller**) | opens, 3 pages, text intact (viewed) |
| PDF→JPG, 1 page | 659 KB | 25 | 7.5 s | 221 KB .jpg | 1275×1650 (150 DPI), sharp text (viewed) |
| PDF→JPG, 3 pages | 1.98 MB | 25 | 5.6 s | 664 KB ZIP | opened with Windows Expand-Archive: 3 JPGs, page order correct |
| PDF→PNG, 1 page | 659 KB | 25 | 5.3 s | 1.71 MB .png | 1275×1650 |
| PDF→PNG, 3 pages | 1.98 MB | 25 | 6.7 s | 5.13 MB ZIP | opened with Windows: 3 PNGs, 1275×1650 |
| Edit, text only (bold red, page 2) | 1.98 MB | 25 | 13.1 s | 1.99 MB | text on the right pages (extracted) |
| Edit, italic text + image | 659 KB | 25 | 12.4 s | 718 KB | text and image exactly at the requested top-left coordinates (viewed) |
| Fill form, text on 2 pages | 3 KB | 25 | 4.1 s | 12 KB | fields kept editable and filled |
| Fill form, checkbox + text | 3 KB | 25 | 6.8 s | 12 KB | checkbox ticked, name filled (viewed) |
| Encrypted file → compress / edit | — | **0** | 2.4–5.5 s | — | clear "password-protected" 400 (after fix below) |
| Damaged file → compress / edit | — | **0** | 2.5–5.6 s | — | clear "damaged" 400 (after fix below) |

**Found by the real run and fixed:** PDF.co reports failures in text, not codes — a failed async job only says `"failed"`, and in sync mode a password-protected file returns **HTTP 401** (which the client had mapped to "temporarily unavailable"). The client now classifies PDF.co's failure text (password / damaged / not a PDF / page range) without ever showing or logging it. Re-ran the 4 failure cases for real: all now give the specific message; balance unchanged (failed jobs are free).

**Retries and duplicate charges:** only 429/502/503/504 start responses are re-sent (PDF.co did not accept the job); polls and downloads are free. The 14 calls cost exactly 10 × 25 — no duplicate charge. Failed jobs cost 0 (confirmed twice).

Output samples: `docs/samples/pdf-tools/`. Test: `PDFCO_REAL=1 npx vitest run tests/pdf-tools/real-pdfco.test.ts` (skipped otherwise).

## Unit cost

| | Value | Source |
|---|---|---|
| PDF.co credits per call (compress, to JPG/PNG/text, add/fill) | **25 per call, not per page** | credits-per-api-function |
| Job status checks, downloads, form-field info | 0 | same |
| Failed PDF.co jobs | refunded by PDF.co | same |
| Cheapest plan | Basic: $8.99/mo for 16,500 credits ≈ **$0.000545/credit** | pdf.co/pricing (derived) |
| → Cost of one PDF.co call | **≈ $0.0136** (Basic) · ≈ $0.0140 (Business 1: $44.99 / 80,500) | derived |
| Free trial | 10,000 credits, no card | pdf.co/pricing |
| Input limit | 100 MB per input URL; 4 MB request body | url-input-and-request-limits |
| Time limit | 30 s for sync calls; async jobs up to ~3 min | async-and-sync-mode |
| Result links | expire after 60 min by default (Basic–Business 1) | pdf.co/pricing |

### What that means against our prices (no pricing change made — for decision)

| Our plan | Revenue per UpdatePDF credit | PDF.co cost of a 1-credit tool | Margin per PDF.co tool run |
|---|---|---|---|
| Free (100 credits) | $0 | $0.0136 | −$0.0136 → up to **−$1.36 per free user/month** if all credits go to PDF.co tools |
| Pro ($19 / 2,000) | $0.0095 | $0.0136 | **−$0.0041 (loss)** |
| Business ($49 / 10,000) | $0.0049 | $0.0136 | **−$0.0087 (loss)** |

Every PDF.co-backed tool currently loses money at 1 credit. Options for the founder: charge 2–3 credits for PDF.co tools, move tools to free local/browser processing (table below), or accept as a loss-leader. Hosting cost for local processing is not included (small: see timings).

## Per tool

| Tool | Processing now | External API | Credits we charge | PDF.co credits / call | Est. cost per success | Processing time | Size limit | Browser-side alternative? |
|---|---|---|---|---|---|---|---|---|
| Compress | PDF.co `POST /v2/pdf/compress` (medium), async + job/check | PDF.co | 1 | 25 | ≈ $0.014 | **4.1–4.3 s** (1–3 pages, ~2 MB) | 50 MB (upload bucket); PDF.co 100 MB | **Partial.** Structural clean-up is easy (pdf-lib); real savings need image recompression → WASM (qpdf is Apache-2.0; Ghostscript/MuPDF are AGPL — licence risk). Medium effort. |
| PDF → Word | **Switched off** (503, no charge) | none — PDF.co has no PDF→DOCX endpoint | 0 | — | — | — | — | **No.** Needs a layout-reconstruction service (e.g. Adobe PDF Services, ConvertAPI, CloudConvert — paid, needs approval) or a LibreOffice worker (weak quality). |
| Fill PDF form | Field names checked locally (pdf-lib, free) → PDF.co `POST /v1/pdf/edit/add` `fields` | PDF.co | 1 | 25 | ≈ $0.014 | **4.1–6.8 s** | 50 MB | **Yes — high.** pdf-lib fills AcroForm text/checkbox/radio/dropdown fields in the browser. Not XFA forms. |
| Edit PDF (add text/images) | PDF.co `POST /v1/pdf/edit/add` `annotations` + `images` | PDF.co | 1 | 25 | ≈ $0.014 | **12.4–13.1 s** | 50 MB; images 10 MB | **Yes — high.** pdf-lib + our Noto engine draw text/images; the editor already renders pages with pdf.js. |
| PDF → JPG | PDF.co `POST /v1/pdf/convert/to/jpg` (150 DPI, q85); ZIP built on our server for >1 page | PDF.co | 1 | 25 | ≈ $0.014 | **5.6–7.5 s** | 50 MB | **Yes — high.** pdf.js renders pages to canvas in the browser (already used by the Edit page); canvas → JPG. Large docs use device memory. |
| PDF → PNG | same, `/convert/to/png` | PDF.co | 1 | 25 | ≈ $0.014 | **5.3–6.7 s** | 50 MB | **Yes — high.** Same as JPG. |
| PDF → Text | **Local** pdf.js on our server (no OCR) | none | 1 | 0 | ≈ $0 (server CPU only) | **measured:** 1 page 6 ms · 10 pages 25 ms · 100 pages 209 ms (synthetic, dev laptop) | 50 MB | **Yes — high.** Same pdf.js code runs in the browser. Scanned PDFs need OCR (PDF.co OCR = 100 credits ≈ $0.055). |

Not in this milestone but also on PDF.co: OCR (`/v1/pdf/makesearchable`, **100 credits ≈ $0.055** per call — we charge 5 credits ≈ $0.0475 on Pro, also a loss) and Protect (`/v1/pdf/security/add`, 25 credits).

## Real API test plan (approved and run 2026-12-22 — results above)

Uses synthetic PDFs only. PDF.co charges per call; failed jobs are refunded by PDF.co.

| Test | Calls | Credits |
|---|---|---|
| Compress: 1-page + 3-page | 2 | 50 |
| PDF→JPG: 1-page + 3-page | 2 | 50 |
| PDF→PNG: 1-page + 3-page | 2 | 50 |
| Edit: text-only + text+image | 2 | 50 |
| Fill form: text + checkbox | 2 | 50 |
| Error cases (encrypted, damaged) on compress and edit | 4 | 0 expected (refunded); up to 100 worst case |
| PDF→Text, PDF→Word | 0 | 0 (local / switched off) |
| **Total** | **14** | **≈ 250 expected, ≤ 350 worst case** (≈ $0.14–$0.19 on Basic; fits easily in the free 10,000-credit trial) |

The run will record, per call: credits reported by PDF.co (`credits`, `remainingCredits`), duration, page count, output size, and whether the output opens.

## Processing options compared (recommendation per tool)

Costs: PDF.co = measured 25 credits ≈ $0.014 per run. Local server = our Vercel function CPU (PDF→Text measured 0.2 s per 100 pages → fractions of a cent). Browser = $0 to us.

| Tool | PDF.co (today) | Local server | Browser | **Recommended** |
|---|---|---|---|---|
| Compress | ✅ 95 % smaller on photo-heavy PDFs, 4 s; $0.014; file leaves us (to PDF.co, deleted after 60 min) | Medium effort: pdf-lib can't recompress images; needs sharp + qpdf (Apache) — good results on photos, weaker on scans; heavy CPU per file | Hard: WASM image pipeline, large downloads; licence risk with Ghostscript/MuPDF (AGPL) | **Keep PDF.co**, charge to cover cost (decision BUG-034). Revisit sharp+qpdf at scale. |
| PDF→JPG / PNG | ✅ 150 DPI, 5–7 s; $0.014 | Possible (pdf.js + node-canvas) but native deps on Vercel are fragile | **Easy**: pdf.js already renders pages in the Edit page; canvas → JPG/PNG, ZIP in browser. No upload at all — best privacy | **Browser** (≈ 1 day). Keep PDF.co as fallback for very large files. |
| PDF→Text | not used (would be 25 credits) | ✅ **now**: pdf.js, 0.2 s / 100 pages, ~$0 | Easy (same code) | **Local server** (done); browser later for privacy. Scans → OCR (PDF.co 100 credits). |
| Fill form | ✅ fields stay editable, 4–7 s; $0.014 | Easy: pdf-lib fills text/checkbox/radio/dropdown | **Easy**: pdf-lib in browser; we already list fields locally | **Browser or local** (≈ 0.5–1 day). Not for XFA forms (rare). |
| Edit (text/images) | ✅ exact placement, 12–13 s (slowest); $0.014 | Easy: pdf-lib + our Noto engine (Unicode, ₹) | **Easy**: same in browser; editor already has page geometry | **Local server** first (reuses Noto engine, ≈ 1 day), browser later. |
| PDF→Word | ❌ no endpoint | ❌ LibreOffice import is poor | ❌ not feasible | **Paid provider** (Adobe PDF Services / ConvertAPI / CloudConvert) — needs approval and a cost check. |

Privacy: browser > local server > PDF.co (third party, files kept up to 60 min). Scalability: browser scales for free; local server scales with Vercel (CPU/memory per function); PDF.co scales but costs per call and has a per-minute rate limit.
