import "server-only";

/**
 * Job lifecycle — thin wrappers over the database functions in migration 0012.
 * All money movement for a tool job happens inside Postgres, keyed by the job id:
 *
 *   start_tool_job              create job + charge (one transaction)
 *   complete_tool_job           done, only if still processing and not refunded
 *   fail_tool_job               failed + refund, at most once
 *   reconcile_expired_tool_jobs fail + refund every job past expires_at
 *
 * These functions never throw: they return a result, so callers always decide
 * what the user sees. A database error is reported as { ok: false, error: "db_error" }.
 */

/** The subset of the Supabase client used here. */
export interface RpcClientLike {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
}

export type StartResult =
  | { ok: true; jobId: string; expiresAt: string }
  | { ok: false; error: "insufficient_credits" | "user_not_found" | "invalid_amount" | "invalid_tool" | "invalid_ttl" | "db_error" | string };

export type CompleteResult = { ok: true } | { ok: false; error: "not_processing" | "not_found" | "db_error" | string; status?: string | null };

export type FailResult = { ok: true; refunded: boolean; status: string } | { ok: false; error: "not_found" | "db_error" | string };

export type ReconcileResult = { ok: true; refunded: number; jobIds: string[] } | { ok: false; error: string };

export interface JobLifecycle {
  start(input: { userId: string; tool: string; cost: number; inputFileIds: string[]; params: Record<string, unknown> | null; ttlSeconds: number }): Promise<StartResult>;
  /** outputFileId null = result is not a file (JSON answer, chat reply). Needs migration 0013. */
  complete(jobId: string, outputFileId: string | null): Promise<CompleteResult>;
  fail(jobId: string, code: string, publicMessage: string): Promise<FailResult>;
  reconcile(opts?: { limit?: number; jobId?: string }): Promise<ReconcileResult>;
}

type Json = Record<string, unknown>;

async function call(client: RpcClientLike, fn: string, args: Json): Promise<Json | null> {
  try {
    const { data, error } = await client.rpc(fn, args);
    if (error || !data || typeof data !== "object") return null;
    return data as Json;
  } catch {
    return null;
  }
}

export function rpcLifecycle(client: RpcClientLike): JobLifecycle {
  return {
    async start({ userId, tool, cost, inputFileIds, params, ttlSeconds }) {
      const r = await call(client, "start_tool_job", {
        p_user_id: userId,
        p_tool: tool,
        p_cost: cost,
        p_input_file_ids: inputFileIds,
        p_params: params,
        p_ttl_seconds: ttlSeconds,
      });
      if (!r) return { ok: false, error: "db_error" };
      if (r.ok === true && typeof r.job_id === "string") return { ok: true, jobId: r.job_id, expiresAt: String(r.expires_at) };
      return { ok: false, error: String(r.error ?? "db_error") };
    },

    async complete(jobId, outputFileId) {
      const r = await call(client, "complete_tool_job", { p_job_id: jobId, p_output_file_id: outputFileId });
      if (!r) return { ok: false, error: "db_error" };
      if (r.ok === true) return { ok: true };
      return { ok: false, error: String(r.error ?? "db_error"), status: (r.status as string | null) ?? null };
    },

    async fail(jobId, code, publicMessage) {
      const r = await call(client, "fail_tool_job", { p_job_id: jobId, p_code: code, p_message: publicMessage });
      if (!r) return { ok: false, error: "db_error" };
      if (r.ok === true) return { ok: true, refunded: r.refunded === true, status: String(r.status) };
      return { ok: false, error: String(r.error ?? "db_error") };
    },

    async reconcile({ limit = 100, jobId } = {}) {
      const r = await call(client, "reconcile_expired_tool_jobs", { p_limit: limit, p_job_id: jobId ?? null });
      if (!r || r.ok !== true) return { ok: false, error: "db_error" };
      return { ok: true, refunded: Number(r.refunded ?? 0), jobIds: Array.isArray(r.job_ids) ? (r.job_ids as string[]) : [] };
    },
  };
}
