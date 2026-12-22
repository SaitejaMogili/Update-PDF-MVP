import "server-only";
import { NextResponse } from "next/server";
import { debitCredits, refundCredits } from "@/lib/credits";
import { ToolError } from "@/lib/tools/errors";
import type { ToolOutput } from "@/lib/tools/output";
import { DocumentInputError } from "@/lib/pdf/text";

/** Output files expire after one hour (rule 9). */
const OUTPUT_TTL_MS = 60 * 60 * 1000;

/** The subset of the Supabase service client this module uses (keeps tests simple). */
export interface ServiceClientLike {
  from(table: string): any; // eslint-disable-line @typescript-eslint/no-explicit-any
  storage: { from(bucket: string): any }; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface CreditFns {
  debit: (userId: string, amount: number, reason: string, referenceId?: string) => Promise<{ ok: boolean; error?: string }>;
  refund: (userId: string, amount: number, reason: string, referenceId?: string) => Promise<boolean | void>;
}

const defaultCredits: CreditFns = { debit: debitCredits, refund: refundCredits };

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
  params?: Record<string, unknown>;
  /** Message for unexpected errors. */
  failureMessage: string;
  /** Does the work. Called once, after credits are debited and the job row exists. */
  process: (jobId: string) => Promise<ToolOutput>;
  credits?: CreditFns;
}

/**
 * Debit → create job → process → store output → mark done.
 * On any failure after the debit, credits are refunded exactly once and the job is marked failed.
 */
export async function runFileTool(opts: RunFileToolOptions): Promise<NextResponse> {
  const { service, userId, tool, cost } = opts;
  const credits = opts.credits ?? defaultCredits;

  const debit = await credits.debit(userId, cost, tool, undefined);
  if (!debit.ok) {
    return NextResponse.json({ error: debit.error === "insufficient_credits" ? "Insufficient credits" : "Credit error" }, { status: 402 });
  }

  let refunded = false;
  const refundOnce = async (reason: string, jobId?: string) => {
    if (refunded) return;
    refunded = true;
    try {
      const ok = await credits.refund(userId, cost, reason, jobId);
      if (ok === false) logToolFailure(tool, jobId ?? null, new Error("refund_failed"), { stage: "refund" });
    } catch (err) {
      logToolFailure(tool, jobId ?? null, err, { stage: "refund" });
    }
  };

  const { data: job, error: jobError } = await service
    .from("tool_jobs")
    .insert({
      user_id: userId,
      tool_slug: tool,
      input_file_ids: opts.inputFileIds,
      params: opts.params ?? null,
      status: "processing",
      credits_charged: cost,
      started_at: new Date().toISOString(),
    })
    .select("id")
    .single();

  if (jobError || !job) {
    await refundOnce(`${tool}_job_create_failed`);
    return NextResponse.json({ error: "Failed to create job" }, { status: 500 });
  }
  const jobId = (job as { id: string }).id;

  try {
    const output = await opts.process(jobId);
    if (!output.bytes?.length) throw new ToolError("empty_output", opts.failureMessage, 502);

    const outputPath = `${userId}/${jobId}.${output.extension}`;
    const { error: uploadError } = await service.storage
      .from("outputs")
      .upload(outputPath, output.bytes, { contentType: output.mimeType, upsert: false });
    if (uploadError) throw new ToolError("output_upload_failed", opts.failureMessage, 500);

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

    await service
      .from("tool_jobs")
      .update({ status: "done", output_file_id: (outputFile as { id: string }).id, completed_at: new Date().toISOString() })
      .eq("id", jobId);

    return NextResponse.json({ jobId, status: "done" }, { status: 202 });
  } catch (err) {
    const pub = publicError(err, opts.failureMessage);
    await refundOnce(`${tool}_failed`, jobId);
    await service
      .from("tool_jobs")
      // error_message holds our own user-facing text only — never raw provider text or URLs.
      .update({ status: "failed", error_message: pub.message, completed_at: new Date().toISOString() })
      .eq("id", jobId);
    logToolFailure(tool, jobId, err);
    return NextResponse.json({ error: pub.message, jobId }, { status: pub.status });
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
