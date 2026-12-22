import "server-only";
import { rpcLifecycle, type JobLifecycle, type RpcClientLike } from "@/lib/jobs/lifecycle";
import { jobTtlSeconds } from "@/lib/jobs/config";
import { logToolFailure, publicError } from "@/lib/jobs/run-file-tool";

/**
 * Durable lifecycle for streamed (SSE) AI answers — chat and Brain chat (BUG-041).
 *
 * "Delivered" rule (docs/CHARGING_ROUTES_INVENTORY.md):
 *  - Charged when `run` resolves: the provider finished AND the answer was saved
 *    to the conversation history → complete_tool_job(job, null).
 *  - Provider error, rate limit or save failure → fail_tool_job → refunded once;
 *    the client gets the route's usual error event.
 *  - Client disconnects mid-answer → the provider call is aborted (signal) and the
 *    job is failed and refunded.
 *  - Server killed → the job expires (maxDuration + grace) → reconciliation refunds it.
 */
export interface ChargedStreamOptions {
  service: RpcClientLike;
  userId: string;
  tool: string;
  cost: number;
  inputFileIds: string[];
  /** Stored on the job row — never the message, prompt or document text. */
  params?: Record<string, unknown>;
  maxDurationSeconds?: number;
  lifecycle?: JobLifecycle;
  /** The incoming request's abort signal (fires when the client goes away). */
  requestSignal?: AbortSignal;
  /** Optional setup after charging, before streaming. Return a Response to stop (job refunded). */
  prepare?: (jobId: string) => Promise<Response | null>;
  /** Streams the answer with `send(data)` (one SSE `data:` line) and saves it. Throw on failure. */
  run: (ctx: { jobId: string; send: (data: string) => void; signal: AbortSignal }) => Promise<void>;
  /** The SSE data line to send when the answer fails, e.g. JSON.stringify({ error: "Stream failed" }). */
  errorData: string;
  failureMessage: string;
}

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export async function chargedStream(opts: ChargedStreamOptions): Promise<Response> {
  const { tool } = opts;
  const lifecycle = opts.lifecycle ?? rpcLifecycle(opts.service);

  const started = await lifecycle.start({
    userId: opts.userId,
    tool,
    cost: opts.cost,
    inputFileIds: opts.inputFileIds,
    params: opts.params ?? null,
    ttlSeconds: jobTtlSeconds(opts.maxDurationSeconds),
  });
  if (!started.ok) {
    if (started.error === "insufficient_credits") return json({ error: "Insufficient credits" }, 402);
    logToolFailure(tool, null, new Error(started.error), { stage: "start" });
    return json({ error: "We couldn't start this request. You have not been charged." }, 503);
  }
  const jobId = started.jobId;

  if (opts.prepare) {
    try {
      const stop = await opts.prepare(jobId);
      if (stop) {
        await lifecycle.fail(jobId, "prepare_stopped", opts.failureMessage);
        return stop;
      }
    } catch (err) {
      logToolFailure(tool, jobId, err, { stage: "prepare" });
      await lifecycle.fail(jobId, publicError(err, opts.failureMessage).code, opts.failureMessage);
      return json({ error: opts.failureMessage }, 500);
    }
  }

  const abort = new AbortController();
  let clientGone = false;
  const onClientGone = () => {
    clientGone = true;
    abort.abort();
  };
  if (opts.requestSignal?.aborted) onClientGone();
  opts.requestSignal?.addEventListener("abort", onClientGone, { once: true });

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (data: string) => {
        if (clientGone) return;
        try {
          controller.enqueue(encoder.encode(`data: ${data}\n\n`));
        } catch {
          onClientGone();
        }
      };

      try {
        await opts.run({ jobId, send, signal: abort.signal });
        const done = await lifecycle.complete(jobId, null);
        if (!done.ok) {
          // The answer was already streamed; keep the refund rather than charge twice.
          if (done.error === "expired") await lifecycle.fail(jobId, "expired", "Answer arrived after the job expired.");
          else if (done.error !== "not_processing") await lifecycle.fail(jobId, "complete_failed", opts.failureMessage);
          logToolFailure(tool, jobId, new Error(`complete_${done.error}`), { stage: "complete" });
        }
      } catch (err) {
        const pub = publicError(err, opts.failureMessage);
        const code = clientGone ? "client_disconnected" : pub.code;
        logToolFailure(tool, jobId, err, { stage: clientGone ? "client_disconnected" : "stream" });
        const failed = await lifecycle.fail(jobId, code, pub.message);
        if (!failed.ok) logToolFailure(tool, jobId, new Error(failed.error), { stage: "fail" });
        send(opts.errorData);
      } finally {
        opts.requestSignal?.removeEventListener("abort", onClientGone);
        try { controller.close(); } catch { /* already closed by the client */ }
      }
    },
    cancel() {
      onClientGone();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
