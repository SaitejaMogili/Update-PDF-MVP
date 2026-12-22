/**
 * In-memory JobLifecycle with the same rules as the SQL functions (one charge,
 * at most one refund, no completion after failure/expiry). For fast MOCKED runner
 * tests; the real SQL is covered by tests/db/job-reconciliation.test.ts.
 */
import { vi } from "vitest";
import type { JobLifecycle } from "@/lib/jobs/lifecycle";

export const JOB_ID = "00000000-0000-4000-8000-00000000j0b1";

export function fakeLifecycle(opts: {
  balance?: number;
  startError?: string;
  failDbError?: boolean;
  completeError?: string;
  /** Simulate the reconciler refunding the job while it was processing. */
  refundedDuringProcessing?: boolean;
} = {}) {
  const state = {
    balance: opts.balance ?? 100,
    jobs: new Map<string, { status: string; refunded: boolean; cost: number; code?: string; message?: string; outputFileId?: string | null; ttlSeconds: number; params: unknown }>(),
    refunds: 0,
  };
  const lc = {
    start: vi.fn<JobLifecycle["start"]>(async ({ cost, ttlSeconds, params }) => {
      if (opts.startError) return { ok: false, error: opts.startError };
      if (state.balance < cost) return { ok: false, error: "insufficient_credits" };
      state.balance -= cost;
      state.jobs.set(JOB_ID, { status: "processing", refunded: false, cost, ttlSeconds, params });
      return { ok: true, jobId: JOB_ID, expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString() };
    }),
    complete: vi.fn<JobLifecycle["complete"]>(async (id, outputFileId) => {
      if (opts.completeError) return { ok: false, error: opts.completeError };
      const j = state.jobs.get(id);
      if (!j) return { ok: false, error: "not_found" };
      if (opts.refundedDuringProcessing && j.status === "processing") {
        j.status = "failed"; j.refunded = true; state.balance += j.cost; state.refunds++;
      }
      if (j.status !== "processing" || j.refunded) return { ok: false, error: "not_processing", status: j.status };
      j.status = "done"; j.outputFileId = outputFileId;
      return { ok: true };
    }),
    fail: vi.fn<JobLifecycle["fail"]>(async (id, code, message) => {
      if (opts.failDbError) return { ok: false, error: "db_error" };
      const j = state.jobs.get(id);
      if (!j) return { ok: false, error: "not_found" };
      if (j.status !== "processing") return { ok: true, refunded: false, status: j.status };
      j.status = "failed"; j.code = code; j.message = message;
      if (!j.refunded) { j.refunded = true; state.balance += j.cost; state.refunds++; }
      return { ok: true, refunded: true, status: "failed" };
    }),
    reconcile: vi.fn<JobLifecycle["reconcile"]>(async () => ({ ok: true, refunded: 0, jobIds: [] })),
  };
  return { lifecycle: lc as JobLifecycle & typeof lc, state };
}
