# Privacy review — document data lifecycle

**Reviewed:** 2026-12-23 from the code on `fix/pdf-tools-reliability` (migrations through 0016).
**Status:** code fixes are local and tested; **production has none of migrations 0011–0016 yet**, so in production today **nothing is deleted automatically** (BUG-010 is still live there).

Retention values below are the defaults from `lib/config/retention.ts` and can be changed by env var. User-facing wording comes from `lib/config/retention-copy.ts`, and a test fails if the wording and the schedule drift apart.

## 1. What happens to each kind of data

| Data | Where it lives | Kept for | Deleted by | Notes / remaining risk |
|---|---|---|---|---|
| **Uploaded document** (tools) | Storage `uploads/<uid>/…` + `files` row | Usable 1 h; physically gone within 48 h (daily cleanup + 15 min grace; ~25 h worst case on Vercel Hobby) | `cleanup-files` (0015) | Refused (410) and never linked once expired, even before the bytes go |
| **Generated output** | Storage `outputs/<uid>/…` + `files` row | Same as uploads | `cleanup-files` | Download links capped at the file's expiry (≤ 1 h). Refunded/late outputs are discarded at once; leftovers are swept as orphans |
| **Abandoned upload** (row created, file never sent) | `files` row with `storage_path ''` or no object | 1 h + grace | `cleanup-files` | Tested |
| **Interrupted output** (server killed after upload) | Object without a row | ≥ 2 h (orphan minimum age, longer than the 2 h signed-upload window) | Orphan sweep | Tested |
| **Failed job output** | Discarded immediately by the runner; else as above | — | Runner, then cleanup | |
| **OCR result** | An output PDF (as above). The text isn't stored elsewhere | As outputs | `cleanup-files` | PDF.co receives the file (see §2) |
| **Extracted text — Summarize / Health score / Translate** | Not stored. Sent to OpenAI and the result returned in the response | Request only | — | `tool_jobs.params` stores only options (language, doc type), never content (tested) |
| **Chat with PDF — document text index** | `chat_embeddings.content` (verbatim chunks) + vectors | **30 days** (chat session lifetime) | 0016 purges expired sessions, then 0015 deletes the file row → index cascades | **Outlives the PDF** (PDF gone within 48 h). Now stated on the Chat page |
| **Chat messages** (questions + answers, can quote the document) | `chat_messages` | 30 days with the session | 0016 `purge_expired_chat_sessions` | **Before 0016: kept forever (BUG-047)** |
| **Brain document — raw PDF** | Storage + `files` | 30 days (`BRAIN_FILE_RETENTION_DAYS`) | `cleanup-files` (object only while still in a workspace) | |
| **Brain document — text index** | `chat_embeddings` | Until the document or workspace is deleted | Document delete (explicit), workspace delete (now explicit, BUG-047), account delete (cascade) | Persistent by design (it's the product). Must be stated in the privacy policy |
| **Brain conversations** | `brain_sessions` / `brain_messages` | Until workspace or account deletion | Cascade | No time limit; disclose, or add one later |
| **Voice recording** | Not stored by us; sent to OpenAI for transcription | Request only | — | Output PDF follows output rules |
| **Invoices / cheques history** | `invoices`, `cheques` (payee, amounts, line items, logo as base64) | Until the user deletes them or the account | User / account deletion | Business records by design; cheque account/routing numbers are never stored on jobs (tested) |
| **Job history** | `tool_jobs` (tool, status, credits, options) | Indefinitely; anonymised (owner → NULL) on account deletion | — | No document content |
| **Credit ledger** | `credit_ledger` | Deleted with the account (cascade) | | Append-only while the account exists |

## 2. Outside processors (data leaves our systems)

| Processor | What it receives | When |
|---|---|---|
| **PDF.co** | The PDF file (via a short-lived signed URL), plus the password for Protect | Compress, PDF→JPG/PNG, Edit, Fill form, OCR, Protect |
| **OpenAI** | Document text (chunks or whole text), user questions, voice audio | Summarize, Health score, Translate, Chat, Brain, Voice |
| **Stripe** | Email, plan, payment details (entered on Stripe's page) | Checkout / portal |
| **Supabase** | Everything above, stored | Always |
| **Vercel** | Requests in transit; function logs | Always |

Each tool page now names its processor (PDF.co or OpenAI). Their own retention policies apply. **Check each provider's current data-retention and training terms before launch** (not verified here) and list them in the privacy policy.

## 3. Account and workspace deletion

- **Account deletion** (`Settings → Delete account` → `auth.admin.deleteUser`) cascades to the profile, files rows (→ search index), chat, Brain, invoices, cheques and ledger. Storage objects left without rows are removed by the orphan sweep within the next cleanup run after 2 h.
  - **BUG-046: in production today this fails** for anyone who has run a tool (0012 trigger vs `ON DELETE SET NULL`). Fixed in 0016 (job history kept, anonymised). Tested.
- **Brain workspace deletion:** now deletes the workspace's files rows first, so the text index goes immediately instead of up to 30 days later.
- **Brain document deletion:** already deleted the index and file row.

## 4. Logs, backups and caches

- **Application logs:** routes log failure codes and counts only. Provider error text, prompts, file names and user ids are not logged (CLAUDE.md rule 10; AI error mapping tested). Vercel keeps function logs for its own retention period.
- **Error monitoring:** Sentry isn't wired in yet. When it is, scrub request bodies and enable "data scrubbing" before turning it on.
- **Database backups:** deleted rows (chat, index, invoices) remain in Supabase backups until the backups age out (depends on plan; check the dashboard). Disclose this in the privacy policy ("removed from backups within N days").
- **Storage CDN / browser cache:** signed URLs expire (≤ 1 h). Supabase's CDN may cache an object for the cache-control period after deletion. Outputs are uploaded without a long cache header; confirm in staging.
- **Our own test fixtures:** synthetic only (`docs/samples/`, tests).

## 5. User-facing claims — before vs after

| Where | Before | After |
|---|---|---|
| 13 tool pages | "automatically deleted after 1 hour" (false: nothing deleted; chat text kept 30 days) | Accurate notices: expiry 1 h, deleted within 48 h, plus the processor name |
| Chat page | Same 1-hour claim | Says the PDF is deleted within 48 h, while the text index and conversation are kept 30 days |
| Voice page | "never stored beyond your session" | Says the recording goes to OpenAI for transcription and isn't saved by us |
| Pricing page | "deleted after 1 hour. We never read your documents." | Expiry, 48 h deletion, AI processing disclosed, "our team never opens your documents" |
| Plan features | "Files deleted after 1 hour" | "Files expire after 1 hour" |

## 6. The reported chat inconsistency — answer

**Question:** do old chat sessions keep a searchable index after the source file expires?

**Before these fixes:**
- The raw PDF was never deleted.
- After 0015 alone, the PDF went within 48 h, but the text index stayed until the session's 30-day expiry.
- After that, the file row was deleted and the index with it. The **messages, though, were never deleted**, and an expired session could still be messaged. The search found nothing, but the user was still charged.

**Now (0016 + app changes):**
- Expired sessions are purged together with their messages.
- The file row and index go in the same cleanup run.
- Expired sessions are refused with 410 (not charged).
- Ingest never reuses an expired session.
- The Chat page states the 30-day rule.

## 7. Still open

1. **Privacy policy and terms pages don't exist** (`/privacy` is linked from sign-up and returns 404; BUG-011). They must cover §2 processors, §4 backups and Brain's indefinite retention. **Launch blocker.**
2. **Production runs none of this yet:** apply 0011–0016.
3. Brain conversations have no time limit (product decision).
4. Physical deletion can take up to ~25 h on Hobby. The 15-minute pg_cron schedule would tighten it to about 1.5 h; then lower `deletedWithinHours` in `retention-copy.ts`.
5. Provider terms (PDF.co, OpenAI) not verified here.
