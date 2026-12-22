/**
 * File retention — one place for how long user files live (CLAUDE.md rule 9).
 * Every value is read from the environment with safe bounds, so a typo can't
 * make files live forever or disappear mid-job.
 *
 *   FILE_RETENTION_MINUTES     uploads and generated outputs      default 60   (5–1440)
 *   BRAIN_FILE_RETENTION_DAYS  raw PDF of a Brain document        default 30   (1–365)
 *   CLEANUP_GRACE_SECONDS      extra wait after expiry before
 *                              deletion (in-flight requests)      default 900  (60–86400)
 *   ORPHAN_MIN_AGE_SECONDS     min age of a Storage object with
 *                              no file row before it is removed   default 7200 (3600–604800)
 *                              (≥ the 2 h signed-upload-URL lifetime)
 *
 * Chat and Brain search indexes are kept while their chat session / workspace
 * exists; only the raw file is removed on schedule (migration 0015).
 */
type Env = Record<string, string | undefined>;

function bounded(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function retention(env: Env = process.env) {
  return {
    fileMinutes: bounded(env, "FILE_RETENTION_MINUTES", 60, 5, 1440),
    brainFileDays: bounded(env, "BRAIN_FILE_RETENTION_DAYS", 30, 1, 365),
    cleanupGraceSeconds: bounded(env, "CLEANUP_GRACE_SECONDS", 900, 60, 86_400),
    orphanMinAgeSeconds: bounded(env, "ORPHAN_MIN_AGE_SECONDS", 7200, 3600, 604_800),
  };
}

/** expires_at for a new upload or output. */
export function fileExpiresAt(now: number = Date.now(), env: Env = process.env): string {
  return new Date(now + retention(env).fileMinutes * 60_000).toISOString();
}

/** expires_at for a Brain document's raw PDF. */
export function brainFileExpiresAt(now: number = Date.now(), env: Env = process.env): string {
  return new Date(now + retention(env).brainFileDays * 86_400_000).toISOString();
}

/** True if the file's retention period is over (it must not be used or downloaded). */
export function isFileExpired(file: { expires_at?: string | null }, now: number = Date.now()): boolean {
  return !!file.expires_at && Date.parse(file.expires_at) <= now;
}

/**
 * Lifetime for a signed download URL: at most 1 hour, and never past the file's
 * own expiry (so a link can't outlive the retention period). Minimum 60 s.
 */
export function signedUrlSeconds(file: { expires_at?: string | null }, now: number = Date.now()): number {
  if (!file.expires_at) return 3600;
  const left = Math.floor((Date.parse(file.expires_at) - now) / 1000);
  return Math.max(60, Math.min(3600, left));
}

export const EXPIRED_FILE_MESSAGE = "This file has expired and was deleted for your privacy. Please upload it again.";
export const EXPIRED_OUTPUT_MESSAGE = "This download has expired and was deleted for your privacy. Please run the tool again.";
