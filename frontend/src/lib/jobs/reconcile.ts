import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import type { JobLifecycle } from "@/lib/jobs/lifecycle";

/**
 * Who may trigger reconciliation over HTTP: only a caller with the shared secret
 * CRON_SECRET (Vercel Cron sends it as "Authorization: Bearer <CRON_SECRET>").
 * Fails closed: if CRON_SECRET is unset or shorter than 32 characters, nobody can.
 */
export type CronAuth = { ok: true } | { ok: false; status: 401 | 503 };

export function authorizeCron(authHeader: string | null, env: Record<string, string | undefined> = process.env): CronAuth {
  const secret = env.CRON_SECRET;
  if (!secret || secret.length < 32) return { ok: false, status: 503 };
  const m = /^Bearer (.+)$/.exec(authHeader ?? "");
  if (!m) return { ok: false, status: 401 };
  // Hash both sides so the comparison is constant-time regardless of length.
  const a = createHash("sha256").update(m[1]).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b) ? { ok: true } : { ok: false, status: 401 };
}

export interface ReconcileSummary {
  ok: boolean;
  refunded: number;
  batches: number;
  /** True if more expired jobs may remain (hit the batch cap). */
  more: boolean;
}

/**
 * Refund every expired job, in batches, until none are left or maxBatches is hit.
 * Idempotent and safe to run concurrently: the database skips rows another run has
 * locked and refunds each job at most once. Never throws.
 */
export async function reconcileAll(lifecycle: JobLifecycle, opts: { batchSize?: number; maxBatches?: number } = {}): Promise<ReconcileSummary> {
  const batchSize = opts.batchSize ?? 100;
  const maxBatches = opts.maxBatches ?? 10;
  let refunded = 0;
  for (let i = 1; i <= maxBatches; i++) {
    const r = await lifecycle.reconcile({ limit: batchSize });
    if (!r.ok) return { ok: false, refunded, batches: i, more: true };
    refunded += r.refunded;
    if (r.refunded < batchSize) return { ok: true, refunded, batches: i, more: false };
  }
  return { ok: true, refunded, batches: maxBatches, more: true };
}

/**
 * Reconcile-on-read: when a user polls a job that is past its deadline, refund it
 * right away instead of waiting for the scheduler. Returns the status to show.
 */
export async function reconcileIfExpired(
  job: { id: string; status: string; expires_at?: string | null; error_message?: string | null },
  lifecycle: JobLifecycle,
  now: number = Date.now(),
): Promise<{ status: string; error: string | null }> {
  const live = job.status === "queued" || job.status === "processing";
  const expired = !!job.expires_at && Date.parse(job.expires_at) < now;
  if (!live || !expired) return { status: job.status, error: job.error_message ?? null };
  const r = await lifecycle.reconcile({ jobId: job.id, limit: 1 });
  if (!r.ok) return { status: job.status, error: job.error_message ?? null }; // scheduler will retry
  // Refunded now, or by a concurrent run / the scheduler — either way it is failed.
  return { status: "failed", error: "This job did not finish in time. Your credits have been refunded." };
}
