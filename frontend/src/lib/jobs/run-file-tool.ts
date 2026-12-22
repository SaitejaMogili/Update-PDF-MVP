import "server-only";
import { NextResponse } from "next/server";
import { rpcLifecycle, type JobLifecycle, type RpcClientLike } from "@/lib/jobs/lifecycle";
import { jobTtlSeconds } from "@/lib/jobs/config";
import { ToolError } from "@/lib/tools/errors";
import type { ToolOutput } from "@/lib/tools/output";
import { DocumentInputError } from "@/lib/pdf/text";
import { EXPIRED_FILE_MESSAGE, fileExpiresAt, isFileExpired, retention } from "@/lib/config/retention";
import { aiProviderError } from "@/lib/ai-errors";

/** Output files expire after one hour (rule 9). */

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
  expires_at?: string | null;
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
    .select("id, storage_path, filename, size_bytes, mime_type, expires_at")
    .eq("id", fileId)
    .eq("user_id", userId)
    .single();
  if (error || !file) return NextResponse.json({ error: "File not found" }, { status: 404 });

  const f = file as UserFile;
  if (isFileExpired(f)) return NextResponse.json({ error: EXPIRED_FILE_MESSAGE }, { status: 410 });
  const isPdf = (f.mime_type ?? "").toLowerCase() === "application/pdf" || /\.pdf$/i.test(f.filename);
  if (!isPdf) return NextResponse.json({ error: "Please upload a PDF file." }, { status: 415 });
  if (f.size_bytes !== null && f.size_bytes > maxBytes) {
    return NextResponse.json({ error: `This file is too large. The limit for this tool is ${Math.floor(maxBytes / (1024 * 1024))} MB.` }, { status: 413 });
  }
  if (f.size_bytes === 0) return NextResponse.json({ error: "This file is empty." }, { status: 400 });
  return f;
}

/**
 * Load several files the user owns, in the order requested. Returns the rows or a ready
 * 404 (missing / not theirs). Runs before any credits are charged.
 */
export async function loadUserFiles(
  service: ServiceClientLike,
  userId: string,
  fileIds: string[],
  notFoundMessage = "One or more files not found",
): Promise<UserFile[] | NextResponse> {
  const { data, error } = await service
    .from("files")
    .select("id, storage_path, filename, size_bytes, mime_type, expires_at")
    .in("id", fileIds)
    .eq("user_id", userId);
  const rows = (data ?? []) as UserFile[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ordered = fileIds.map((id) => byId.get(id));
  if (error || ordered.some((r) => !r)) return NextResponse.json({ error: notFoundMessage }, { status: 404 });
  if (ordered.some((r) => isFileExpired(r!))) return NextResponse.json({ error: EXPIRED_FILE_MESSAGE }, { status: 410 });
  return ordered as UserFile[];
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
  const ai = aiProviderError(err);
  if (ai) return ai;
  // pdf-lib's EncryptedPDFError doesn't survive instanceof across bundles; match the class name.
  if ((err as { name?: string })?.name === "EncryptedPDFError") {
    return { status: 400, message: "This PDF is password-protected. Remove the password and try again.", code: "encrypted_pdf" };
  }
  return { status: 500, message: fallback, code: "internal" };
}

/**
 * Log a tool failure without document contents, file names, URLs or credentials:
 * only the tool, job id, error class and code.
 */
export function logToolFailure(tool: string, jobId: string | null, err: unknown, extra: Record<string, string | number> = {}): void {
  const e = err as { name?: string; code?: string; providerStatus?: number; status?: unknown };
  console.error(`[${tool}] failed`, {
    jobId,
    error: e?.name ?? typeof err,
    code: err instanceof ToolError ? err.code : undefined,
    providerStatus: e?.providerStatus ?? (typeof e?.status === "number" ? e.status : undefined),
    ...extra,
  });
}

interface JobBase {
  service: ServiceClientLike;
  userId: string;
  tool: string;
  cost: number;
  inputFileIds: string[];
  /** Stored on the job row. Never put secrets (passwords), prompts or document text here. */
  params?: Record<string, unknown>;
  /** Message for unexpected errors. */
  failureMessage: string;
  /** The route's maxDuration; sets when an abandoned job may be refunded. Default 300. */
  maxDurationSeconds?: number;
  /** Defaults to the database functions from migrations 0012/0013 via service.rpc. */
  lifecycle?: JobLifecycle;
}

export interface RunFileToolOptions extends JobBase {
  /** Does the work. Called once, after the job exists and credits are reserved. */
  process: (jobId: string) => Promise<ToolOutput>;
}

/** What a job's work produced. */
export interface JobResult {
  /** files.id of the stored output, or null when the result is not a file. */
  outputFileId: string | null;
  /** Builds the success response (only called once the job is safely marked done). */
  respond: () => Promise<NextResponse> | NextResponse;
  /** Removes anything that must not be delivered (late result / refund). Best effort. */
  discard?: () => Promise<void>;
}

export interface RunJobOptions extends JobBase {
  /** Does the work. Throw on failure (ToolError / DocumentInputError for user-facing messages). */
  work: (jobId: string) => Promise<JobResult>;
}

export const EXPIRED_MESSAGE = "This job took too long and was cancelled. Your credits have been refunded.";
export const PENDING_REFUND_MESSAGE = "Something went wrong. If your credits were charged they will be refunded automatically within a few minutes.";

/**
 * The durable job lifecycle for any charged operation:
 * start_tool_job (job + charge, atomic) → work → complete_tool_job.
 *
 * Money rules (BUG-039, BUG-035, BUG-041):
 *  - The charge and the job row are created in one database transaction.
 *  - Any failure calls fail_tool_job, which refunds at most once (enforced in SQL).
 *  - If this request is killed mid-way, the job expires and reconciliation refunds it.
 *  - A job refunded or expired meanwhile cannot be completed: its output is discarded and the
 *    user is told the credits were refunded (no free output after a refund).
 */
export async function runJob(opts: RunJobOptions): Promise<NextResponse> {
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

  let result: JobResult;
  try {
    result = await opts.work(jobId);
  } catch (err) {
    const pub = publicError(err, opts.failureMessage);
    logToolFailure(tool, jobId, err);
    const failed = await lifecycle.fail(jobId, pub.code, pub.message);
    if (!failed.ok) {
      // Database unreachable: the job stays "processing" and is refunded on expiry.
      logToolFailure(tool, jobId, new Error(failed.error), { stage: "fail" });
      return NextResponse.json({ error: PENDING_REFUND_MESSAGE, jobId }, { status: 503 });
    }
    return NextResponse.json({ error: pub.message, jobId }, { status: pub.status });
  }

  const discard = async () => {
    try { await result.discard?.(); } catch { /* cleanup must never change the response */ }
  };

  const done = await lifecycle.complete(jobId, result.outputFileId);
  if (done.ok) return result.respond();

  if (done.error === "not_processing" || done.error === "expired") {
    // Late result: the job is past its deadline (and may already be refunded). Don't deliver it;
    // make sure the refund happened (fail_tool_job is a no-op if it already did).
    await discard();
    if (done.error === "expired") await lifecycle.fail(jobId, "expired", EXPIRED_MESSAGE);
    logToolFailure(tool, jobId, new Error("late_completion"), { stage: "complete" });
    return NextResponse.json({ error: EXPIRED_MESSAGE, jobId }, { status: 409 });
  }

  // Unknown outcome (database error). If the job is still processing, fail + refund it now;
  // if completion actually committed, fail_tool_job reports "done" and we deliver.
  const failed = await lifecycle.fail(jobId, "complete_failed", opts.failureMessage);
  if (failed.ok && failed.status === "done") return result.respond();
  await discard();
  logToolFailure(tool, jobId, new Error(done.error), { stage: "complete" });
  if (!failed.ok) return NextResponse.json({ error: PENDING_REFUND_MESSAGE, jobId }, { status: 503 });
  return NextResponse.json({ error: opts.failureMessage, jobId }, { status: 500 });
}

/**
 * Store a produced file in the outputs bucket and record it in `files` (1-hour expiry).
 * Returns the file id and a discard function; throws ToolError on failure (after cleaning up).
 */
export async function storeOutput(
  service: ServiceClientLike,
  userId: string,
  jobId: string,
  output: ToolOutput,
  failureMessage: string,
): Promise<{ fileId: string; path: string; discard: () => Promise<void> }> {
  if (!output.bytes?.length) throw new ToolError("empty_output", failureMessage, 502);
  const path = `${userId}/${jobId}.${output.extension}`;
  const { error: uploadError } = await service.storage
    .from("outputs")
    .upload(path, output.bytes, { contentType: output.mimeType, upsert: false });
  if (uploadError) throw new ToolError("output_upload_failed", failureMessage, 500);

  const { data: outputFile, error: fileError } = await service
    .from("files")
    .insert({
      user_id: userId,
      filename: output.filename,
      size_bytes: output.bytes.byteLength,
      mime_type: output.mimeType.split(";")[0],
      storage_path: path,
      expires_at: fileExpiresAt(),
    })
    .select("id")
    .single();
  if (fileError || !outputFile) {
    await discardOutput(service, path, null);
    throw new ToolError("output_record_failed", failureMessage, 500);
  }
  const fileId = (outputFile as { id: string }).id;
  return { fileId, path, discard: () => discardOutput(service, path, fileId) };
}

/** File tools: process → store output → 202 { jobId, status: "done" } (polled via /api/jobs/{id}). */
export async function runFileTool(opts: RunFileToolOptions): Promise<NextResponse> {
  const { process, ...base } = opts;
  return runJob({
    ...base,
    work: async (jobId) => {
      const output = await process(jobId);
      const stored = await storeOutput(opts.service, opts.userId, jobId, output, opts.failureMessage);
      return {
        outputFileId: stored.fileId,
        discard: stored.discard,
        respond: () => NextResponse.json({ jobId, status: "done" }, { status: 202 }),
      };
    },
  });
}

/** Signed download URL for a stored output (1 hour), with the friendly file name. */
export async function signOutput(service: ServiceClientLike, path: string, filename?: string): Promise<string | null> {
  const { data } = await service.storage.from("outputs").createSignedUrl(path, Math.min(3600, retention().fileMinutes * 60), filename ? { download: filename } : undefined);
  return (data?.signedUrl as string | undefined) ?? null;
}

/** Best effort: remove an output that must not be delivered. Its expiry + the cleanup job are the backstop. */
async function discardOutput(service: ServiceClientLike, path: string | null, fileId: string | null): Promise<void> {
  try {
    if (fileId) await service.from("files").delete().eq("id", fileId);
    if (path) await service.storage.from("outputs").remove([path]);
  } catch {
    /* swallow: cleanup must never change the response */
  }
}

/** A readable one-line message from a zod error (instead of returning the zod object). */
export function invalidMessage(error: { issues: { path: PropertyKey[]; message: string }[] }): string {
  const issue = error.issues[0];
  const where = issue?.path?.length ? `${issue.path.map(String).join(".")}: ` : "";
  return `Invalid request — ${where}${issue?.message ?? "check the fields"}`;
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
