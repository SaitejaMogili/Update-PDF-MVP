# Charging routes inventory (BUG-041) — 2026-12-22

> **Status: all 21 migrated (BUG-041 resolved in code).** Batch 1 AI `3f2bc8f`, batch 2 page tools `9c52b70`, batch 3 finance/templates `3502efb`. All 29 charging routes now use the durable lifecycle with an explicit `maxDuration`. No route calls `debit_credits`/`refund_credits` directly. Needs migrations 0012 + 0013 (+ 0014) applied before deploy.

| Batch | Routes | Helper | maxDuration | Tests |
|---|---|---|---|---|
| 1 — AI | chat, brain chat | `chargedStream` | 300 | tests/routes/ai-routes.test.ts |
| 1 — AI | summarize, health-score, translate, voice-to-doc | `runJob` | 300 | same |
| 2 — page tools | merge, split, rotate, delete/extract/duplicate/reorder pages, add blank page, page numbers, watermark, jpg-to-pdf | `runFileTool` | 60 | tests/routes/page-tools.test.ts |
| 3 — finance | cheque, invoice, invoices/{id}/generate, templates/{slug}/render | `runJob` | 60 | tests/routes/finance-templates.test.ts |

Every API route that spends user credits. Already on the durable lifecycle before BUG-041 (migration 0012): compress, pdf-to-jpg, pdf-to-png, pdf-to-text, edit, fill-form, ocr, protect (8 routes).

**Old pattern (all 21 below):** `debit_credits` → (sometimes) insert `tool_jobs` → work → refund in app code. If the server is killed after the debit, the credits are lost and the job (if any) stays `processing` forever. Several also refund **without a job reference**, save raw error text (`String(err)`) to the job row, and `console.error` the raw error.

Durations are **estimates** (not measured; AI times depend on OpenAI load and document size). No route set `maxDuration`, so each ran at the project default (300 s with Fluid compute; see §Scheduler review).

## Batch 1 — AI (highest risk: slow, external, paid per token)

| Route | Cost | External | Est. time | Streams | Current charge/refund | Specific risks |
|---|---|---|---|---|---|---|
| `POST /api/tools/chat/message` (Chat with PDF) | 5 | OpenAI embeddings + gpt-4o-mini (stream) | 3–30 s | **SSE** | debit (ref = session id) before streaming; refund on any stream error **without reference**; no job row | killed mid-stream = lost credits; client disconnect throws on `enqueue` → refund after tokens were already generated; raw error logged |
| `POST /api/brain/workspaces/{id}/chat` (Brain multi-doc chat) | 5 | OpenAI embeddings + gpt-4o-mini (stream) | 5–40 s | **SSE** | debit (ref = workspace); refunds without reference on session-create failure and stream errors; no job row | same as chat; user message saved before charge outcome is known |
| `POST /api/tools/summarize` | 3 | OpenAI gpt-4o-mini | 5–60 s | no | debit (ref = file) → job → refund on catch; result returned in JSON (no file) | killed = lost credits; `String(err)` stored on job |
| `POST /api/tools/health-score` | 5 | OpenAI gpt-4o-mini | 5–60 s | no | same as summarize | same |
| `POST /api/tools/translate` | 5 | OpenAI gpt-4o-mini (per page) | 10–200 s | no | debit → job → file → refund on catch | slowest AI route — closest to the 300 s limit |
| `POST /api/tools/voice-to-doc` | 10 | OpenAI Whisper + gpt-4o-mini | 10–120 s | no | debit → job → upload → refund on catch | output **not recorded in `files`** (never auto-deleted, breaks rule 9) |

**Migration:** non-streaming → generic `runJob` (same lifecycle as `runFileTool`; `runFileTool` becomes a thin wrapper, no duplicate logic). Streaming → `chargedStream` (lifecycle extension below). Explicit `maxDuration = 300` on each. OpenAI client gets a 240 s timeout; rate limits/outages map to clear "not charged" messages.

**Tests:** success; provider failure (5xx/timeout/429); insufficient credits; unauthorized; killed after charge → expiry refund; late completion refused; streaming: provider error mid-stream, client disconnect, persistence failure, success charged once.

## Batch 2 — local page tools (pdf-lib, fast)

| Route | Cost | External | Est. time | Notes |
|---|---|---|---|---|
| `POST /api/tools/merge` | 1 | none (pdf-lib) | < 3 s | multi-file input; output `merged.pdf` |
| `POST /api/tools/split` | 1 | none | < 2 s | validates page spec **before** charging (keep) |
| `POST /api/tools/rotate` | 1 | none | < 2 s | |
| `POST /api/tools/delete-pages` | 1 | none | < 2 s | |
| `POST /api/tools/extract-pages` | 1 | none | < 2 s | |
| `POST /api/tools/duplicate-pages` | 1 | none | < 2 s | |
| `POST /api/tools/reorder-pages` | 1 | none | < 2 s | |
| `POST /api/tools/add-blank-page` | 1 | none | < 2 s | |
| `POST /api/tools/page-numbers` | 1 | none | < 3 s | |
| `POST /api/tools/watermark` | 1 | none | < 3 s | |
| `POST /api/tools/jpg-to-pdf` | 1 | none | < 5 s | image inputs (png/jpeg/webp), order preserved |

All: debit → job → work → upload → files → done; refund on catch. Low timeout risk; same structural hole (killed between debit and refund), `String(err)` on job, raw error logged, output `files` insert error ignored.
**Migration:** `runFileTool` (same names, costs, messages). **Tests:** success writes the right file name; failure refunds once; insufficient credits.

## Batch 3 — finance and templates

| Route | Cost | External | Est. time | Current | Specific risks |
|---|---|---|---|---|---|
| `POST /api/tools/cheque` | 1 | none (Noto PDF engine) | < 2 s | debit → upload → files → cheques row → signed URL; refund on catch **without reference**; **no job row** | no job = no audit/reconciliation |
| `POST /api/tools/invoice` | 1 | none | < 2 s | debit → … → `tool_jobs` inserted **after** success as "done"; refund without reference | same |
| `POST /api/invoices/{id}/generate` | 1 | none | < 2 s | same as invoice | same |
| `POST /api/templates/{slug}/render` | template.credits (1–5) | none | < 3 s | same; job inserted after success | same |

**Migration:** `runJob` with their existing response shapes (`downloadUrl`, `filename`, …). **Tests:** success, failure refund once, insufficient credits, DocumentInputError → 400 and refunded.

## Lifecycle extensions needed (documented before implementing)

1. **Jobs without an output file** (summarize, health-score, chat): `complete_tool_job` must accept `p_output_file_id = null`. New migration **0013** (0012 stays untouched). A non-null output must still belong to the same user.
2. **Streaming "delivered" rule** (chat, Brain chat):
   - The job starts (and charges) before the provider is called, exactly like other tools.
   - **Delivered = the provider finished the answer AND the answer was saved to the conversation history.** Then `complete_tool_job(job, null)` → charged. The user can always see a saved answer by reopening the conversation, even if their connection dropped at the very end.
   - **Provider error / rate limit / save failure** → `fail_tool_job` → refunded once; the client receives `{error}` (same event shape as today).
   - **Client disconnects mid-stream** → the provider request is aborted and the job is failed and refunded (unchanged from today's behaviour, now linked to the job).
   - **Server killed mid-stream** → job expires (maxDuration 300 + 60 s) → refunded by reconciliation.
   - A stream can't outlive its function, so a completion after expiry can't happen; if `complete_tool_job` ever refuses (expired/refunded), the answer is already on screen — we log it and keep the refund (the user is never charged twice; worst case they got one answer free).
3. **Dashboard:** chat jobs now create `tool_jobs` rows; the dashboard's "recent jobs" list hides `chat` and `brain-chat` so it isn't flooded.
