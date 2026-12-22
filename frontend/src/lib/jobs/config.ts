/**
 * Job expiry settings (BUG-039).
 *
 * A job is only refunded by reconciliation once it is certainly dead: Vercel
 * kills a function at its `maxDuration`, so after maxDuration + grace the
 * request that owns the job can no longer be running. Legitimate jobs are
 * therefore never refunded early.
 *
 * Override with JOB_EXPIRY_GRACE_SECONDS (30–3600). Default 60 s.
 */
export const DEFAULT_MAX_DURATION_SECONDS = 300;
export const DEFAULT_GRACE_SECONDS = 60;

export function graceSeconds(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.JOB_EXPIRY_GRACE_SECONDS);
  if (!Number.isFinite(n) || n < 30 || n > 3600) return DEFAULT_GRACE_SECONDS;
  return Math.floor(n);
}

/** Seconds from job start until reconciliation may refund it. */
export function jobTtlSeconds(maxDurationSeconds = DEFAULT_MAX_DURATION_SECONDS, env: Record<string, string | undefined> = process.env): number {
  const max = Number.isFinite(maxDurationSeconds) && maxDurationSeconds > 0 ? Math.ceil(maxDurationSeconds) : DEFAULT_MAX_DURATION_SECONDS;
  return Math.min(max + graceSeconds(env), 86400);
}
