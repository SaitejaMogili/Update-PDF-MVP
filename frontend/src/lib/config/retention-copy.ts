/**
 * User-facing retention wording — the ONLY place these promises are written.
 * Client-safe (no env access). tests/files/retention-copy.test.ts checks that the
 * numbers here still match the real schedule (retention defaults + cleanup cron),
 * so a change to either fails CI until the wording is updated.
 *
 * Why "within 48 hours": files expire after FILE_RETENTION_MINUTES (60) — links stop
 * working and tools refuse them — and the cleanup job deletes them after a 15-min
 * grace. On Vercel Hobby the cleanup runs once a day, so the worst case is about
 * 25 h; 48 h leaves margin. Tighten once the 15-minute schedule is live.
 * Backups are covered in the privacy policy, not here.
 */
export const RETENTION_COPY = {
  /** Hours a download link / uploaded file stays usable. */
  usableHours: 1,
  /** Upper bound, in hours, before expired files are permanently deleted. */
  deletedWithinHours: 48,
  /** Days a Chat with PDF conversation and its text index are kept. */
  chatDays: 30,
  /** Days the raw PDF of a Brain document is kept (= BRAIN_FILE_RETENTION_DAYS default). */
  brainFileDays: 30,
  /**
   * Upper bound, in days, before deleted data is gone from database backups.
   * Supabase keeps daily backups for 7 (Pro) or 14 (Team) days and point-in-time
   * recovery for up to 28; 30 covers all of these. Re-check if the plan changes.
   */
  backupDays: 30,
} as const;

/** Standard tools (files only, no AI). */
export const FILE_NOTICE =
  `Files are encrypted in transit. Downloads expire after ${RETENTION_COPY.usableHours} hour and files are permanently deleted within ${RETENTION_COPY.deletedWithinHours} hours.`;

/** Tools that send the file to our PDF processing provider. */
export const PDFCO_FILE_NOTICE =
  `${FILE_NOTICE} The file is processed by our PDF processing provider (PDF.co).`;

/** AI tools that send the document's text to the AI provider. */
export const AI_FILE_NOTICE =
  `${FILE_NOTICE} To produce the result, the document's text is processed by our AI provider (OpenAI).`;

/** Chat with PDF: the text index and conversation outlive the file. */
export const CHAT_NOTICE =
  `Your PDF is deleted within ${RETENTION_COPY.deletedWithinHours} hours. Its extracted text and this conversation are kept for ${RETENTION_COPY.chatDays} days so you can keep chatting, then deleted. Questions and document text are processed by our AI provider (OpenAI).`;

/** Voice to Document: audio goes to the transcription provider, never to our storage. */
export const VOICE_NOTICE =
  `Your recording is sent to our AI provider (OpenAI) for transcription and is not saved by UpdatePDF. The generated document follows the same rule: downloads expire after ${RETENTION_COPY.usableHours} hour, deleted within ${RETENTION_COPY.deletedWithinHours} hours.`;

/** Pricing page / plan feature line. */
export const PLAN_FEATURE_FILES = `Files expire after ${RETENTION_COPY.usableHours} hour`;
export const PRICING_NOTICE =
  `All files are encrypted in transit, expire after ${RETENTION_COPY.usableHours} hour and are permanently deleted within ${RETENTION_COPY.deletedWithinHours} hours. AI features send document text to our AI provider (OpenAI); our team never opens your documents.`;
