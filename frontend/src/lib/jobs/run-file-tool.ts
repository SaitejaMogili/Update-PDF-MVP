import "server-only";
import { NextResponse } from "next/server";
import { rpcLifecycle, type JobLifecycle, type RpcClientLike } from "@/lib/jobs/lifecycle";
import { jobTtlSeconds } from "@/lib/jobs/config";
import { ToolError } from "@/lib/tools/errors";
import type { ToolOutput } from "@/lib/tools/output";
import { DocumentInputError } from "@/lib/pdf/text";

/** Output files expire after one hour (rule 9). */
const OUTPUT_TTL_MS = 60 * 60 * 1000;

/** The subset of the Supabase service client this module uses (keeps tests simple). */
export interface ServiceClientLike extends Partial<RpcClientLike> {
  from(table: string): any; // eslint-disable-line @typescript-eslint/no-explicit-any
  storage: { from(bucket: string): any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface UserFile {
  id: string;
  storage_path: string;
  filename: string;
  size_bytes: number | null;
  mime_type: string | null;
}

/**
 * Load a file the user owns and check it is a PDF within the size limit.
 * Returns the row, or a ready error response. Runs before any credits are charged.
 */
export async function loadUserPdf(
  service: ServiceClientLike,
  userId: string,
  fileId: string,
  maxBytes: number,
): Promise<UserFile | NextResponse> {
  const { data: file, error } = await service
    .from("files")
    .select("id, storage_path, filename, size_bytes, mime_type")
    .eq("id", fileId)
    .eq("user_id", userId)
    .single();
  if (error || !file) return NextResponse.json({ error: "File not found" }, { status: 404 });

  const f = file as UserFile;
  const isPdf = (f.mime_type ?? "").toLowerCase() === "application/pdf" || /\.pdf$/i.test(f.filename);
  if (!isPdf) return NextResponse.json({ error: "Please upload a PDF file." }, { status: 415 });
  if (f.size_bytes !== null && f.size_bytes > maxBytes) {
    return NextResponse.json({ error: `This file is too large. The limit for this tool is ${Math.floor(maxBytes / (1024 * 1024))} MB.` }, { status: 413 });
  }
  if (f.size_bytes === 0) return NextResponse.json({ error: "This file is empty." }, { status: 400 });
  return f;
}

/** Download an uploaded file's bytes from Storage. */
export async function downloadUpload(service: ServiceClientLike, storagePath: string): Promise<Uint8Array> {
  const { data, error } = await service.storage.from("uploads").download(storagePath);
  if (error || !data) throw new ToolError("source_missing", "Your uploaded file has expired or is missing. Please upload it again.", 410);
  return new Uint8Array(await (data as Blob).arrayBuffer());
}

/** Short-lived signed URL PDF.co can fetch the upload from. */
export async function signUpload(service: ServiceClientLike, storagePath: string, seconds = 600): Promise<string> {
  const { data, error } = await service.storage.from("uploads").createSignedUrl(storagePath, seconds);
  if (error || !data?.signedUrl) throw new ToolError("sign_failed", "Your uploaded file has expired or is missing. Please upload it again.", 410);
  return data.signedUrl as string;
}

/** Turn any error into a safe status + message for the user. */
export function publicError(err: unknown, fallback: string): { status: number; message: string; code: string } {
  if (err instanceof ToolError) return { status: err.httpStatus, message: err.publicMessage, code: err.code };
  if (err instanceof DocumentInputError) return { status: 400, message: err.message, code: "document_input" };
  return { status: 500, message: fallback, code: "internal" };
}

/**
 * Log a tool failure without document contents, file names, URLs or credentials:
 * only the tool, job id, error class and code.
 */
export function logToolFailure(tool: string, jobId: string | null, err: unknown, extra: Record<string, string | number> = {}): void {
  const e = err as { name?: string; code?: string; providerStatus?: number };
  console.error(`[${tool}] failed`, {
    jobId,
    error: e?.name ?? typeof err,
    code: err instanceof ToolError ? err.code : undefined,
    providerStatus: e?.providerStatus,
    ...extra,
  });
}

export interface RunFileToolOptions {
  service: ServiceClientLike;
  userId: string;
  tool: string;
  cost: number;
  inputFileIds: string[];
  /** Stored on the job row. Never put secrets (passwords) or document text here. */
  params?: Record<string, unknown>;
  /** Message for unexpected errors. */
  failureMessage: string;
  /** Does the work. Called once, after the job exists and credits are reserved. */
  process: (jobId: string) => Promise<ToolOutput>;
  /** The route's maxDuration; sets when an abandoned job may be refunded. Default 300. */
  maxDurationSeconds?: number;
  /** Defaults to the database functions from migration 0012 via service.rpc. */
  lifecycle?: JobLifecycle;
}

export const EXPIRED_MESSAGE = "This job took too long and was cancelled. Your credits have been refunded.";
export const PENDING_REFUND_MESSAGE = "Something went wrong. If your credits were charged they will be refunded automatically within a few minutes.";

/**
 * start_tool_job (job + charge, atomic) → process → store output → complete_tool_job.
 *
 * Money rules (BUG-039, BUG-035):
 *  - The charge and the job row are created in one database transaction.
 *  - Any failure calls fail_tool_job, which refunds at most once (enforced in SQL).
 *  - If this request is killed mid-way, the job expires and reconciliation refunds it.
 *  - A job refunded meanwhile cannot be completed: its output is deleted and the
 *    user is told the credits were refunded (no free output after a refund).
 */
export async function runFileTool(opts: RunFileToolOptions): Promise<NextResponse> {
  const { service, userId, tool, cost } = opts;
  const lifecycle = opts.lifecycle ?? rpcLifecycle(service as RpcClientLike);

  const started = await lifecycle.start({
    userId,
    tool,
    cost,
    inputFileIds: opts.inputFileIds,
    params: opts.params ?? null,
    ttlSeconds: jobTtlSeconds(opts.maxDurationSeconds),
  });
  if (!started.ok) {
    if (started.error === "insufficient_credits") return NextResponse.json({ error: "Insufficient credits" }, { status: 402 });
    logToolFailure(tool, null, new Error(started.error), { stage: "start" });
    // start_tool_job is one transaction: on error nothing was charged (or, if the reply was
    // lost after commit, the job never runs and reconciliation refunds it).
    return NextResponse.json({ error: "We couldn't start this job. You have not been charged." }, { status: 503 });
  }
  const jobId = started.jobId;

  let outputPath: string | null = null;
  let outputFileId: string | null = null;

  try {
    const output = await opts.process(jobId);
    if (!output.bytes?.length) throw new ToolError("empty_output", opts.failureMessage, 502);

    outputPath = `${userId}/${jobId}.${output.extension}`;
    const { error: uploadError } = await service.storage
      .from("outputs")
      .upload(outputPath, output.bytes, { contentType: output.mimeType, upsert: false });
    if (uploadError) {
      outputPath = null;
      throw new ToolError("output_upload_failed", opts.failureMessage, 500);
    }

    const { data: outputFile, error: fileError } = await service
      .from("files")
      .insert({
        user_id: userId,
        filename: output.filename,
        size_bytes: output.bytes.byteLength,
        mime_type: output.mimeType.split(";")[0],
        storage_path: outputPath,
        expires_at: new Date(Date.now() + OUTPUT_TTL_MS).toISOString(),
      })
      .select("id")
      .single();
    if (fileError || !outputFile) throw new ToolError("output_record_failed", opts.failureMessage, 500);
    outputFileId = (outputFile as { id: string }).id;
  } catch (err) {
    const pub = publicError(err, opts.failureMessage);
    logToolFailure(tool, jobId, err);
    await discardOutput(service, outputPath, outputFileId);
    const failed = await lifecycle.fail(jobId, pub.code, pub.message);
    if (!failed.ok) {
      // Database unreachable: the job stays "processing" and is refunded on expiry.
      logToolFailure(tool, jobId, new Error(failed.error), { stage: "fail" });
      return NextResponse.json({ error: PENDING_REFUND_MESSAGE, jobId }, { status: 503 });
    }
    return NextResponse.json({ error: pub.message, jobId }, { status: pub.status });
  }

  const done = await lifecycle.complete(jobId, outputFileId as string);
  if (done.ok) return NextResponse.json({ jobId, status: "done" }, { status: 202 });

  if (done.error === "not_processing" || done.error === "expired") {
    // Late result: the job is past its deadline (and may already be refunded). Don't deliver it;
    // make sure the refund happened (fail_tool_job is a no-op if it already did).
    await discardOutput(service, outputPath, outputFileId);
    if (done.error === "expired") await lifecycle.fail(jobId, "expired", EXPIRED_MESSAGE);
    logToolFailure(tool, jobId, new Error("late_completion"), { stage: "complete" });
    return NextResponse.json({ error: EXPIRED_MESSAGE, jobId }, { status: 409 });
  }

  // Unknown outcome (database error). If the job is still processing, fail + refund it now;
  // if completion actually committed, fail_tool_job reports "done" and we deliver.
  const failed = await lifecycle.fail(jobId, "complete_failed", opts.failureMessage);
  if (failed.ok && failed.status === "done") return NextResponse.json({ jobId, status: "done" }, { status: 202 });
  await discardOutput(service, outputPath, outputFileId);
  logToolFailure(tool, jobId, new Error(done.error), { stage: "complete" });
  if (!failed.ok) return NextResponse.json({ error: PENDING_REFUND_MESSAGE, jobId }, { status: 503 });
  return NextResponse.json({ error: opts.failureMessage, jobId }, { status: 500 });
}

/** Best effort: remove an output that must not be delivered. Its 1-hour expiry is the backstop. */
async function discardOutput(service: ServiceClientLike, path: string | null, fileId: string | null): Promise<void> {
  try {
    if (fileId) await service.from("files").delete().eq("id", fileId);
    if (path) await service.storage.from("outputs").remove([path]);
  } catch {
    /* swallow: cleanup must never change the response */
  }
}

/** Parse and validate a JSON body. On failure returns a 400 with a readable message (not a zod object). */
export async function parseJsonBody<T>(request: Request, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }): Promise<T | NextResponse> {
  const body = await request.json().catch(() => undefined);
  if (body === undefined) return NextResponse.json({ error: "Request body must be JSON." }, { status: 400 });
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path?.length ? `${issue.path.map(String).join(".")}: ` : "";
    return NextResponse.json({ error: `Invalid request — ${where}${issue?.message ?? "check the fields"}` }, { status: 400 });
  }
  return parsed.data;
}
