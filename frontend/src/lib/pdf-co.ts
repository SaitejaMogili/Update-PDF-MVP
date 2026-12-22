import "server-only";
import { ToolError } from "@/lib/tools/errors";
import { detectKind, type FileKind } from "@/lib/file-output";

/**
 * PDF.co client (https://developer.pdf.co/api, checked 2026-12-22).
 *
 * - Every job is started with `async: true` (sync calls are cut off by PDF.co after 30 s)
 *   and polled with POST /v1/job/check {"jobid"} — statuses: working | success | failed | aborted.
 * - Errors become a `PdfCoError` (a ToolError) with a code that is safe to log and a message
 *   that is safe to show. Raw PDF.co messages and URLs are never put in errors or logs,
 *   because they can contain signed storage URLs or the document's file name.
 * - Retries never start a second PDF.co job unless PDF.co said the first one was not
 *   accepted (HTTP 429 / 502 / 503 / 504). Polling and downloads are free and are retried.
 */

const API_ROOT = "https://api.pdf.co";

/** Tunables — tests shrink the delays. */
export const pdfCoSettings = {
  /** Total time allowed for one job, start to downloaded result. Keep below the route's maxDuration. */
  deadlineMs: 240_000,
  /** Delay before each job/check poll; the last value repeats. */
  pollDelaysMs: [1500, 2000, 3000, 4000, 5000],
  /** Backoff before re-sending a request PDF.co refused with 429/502/503/504. */
  startRetryDelaysMs: [2000, 5000],
  /** Per-request network timeout. */
  requestTimeoutMs: 30_000,
  /** Largest single result file we will download. */
  maxDownloadBytes: 200 * 1024 * 1024,
  /** Most files a JSON result list may point to (one per page). */
  maxResultFiles: 500,
};

/** PDF.co only fetches input URLs up to 100 MB. */
export const PDFCO_MAX_INPUT_BYTES = 100 * 1024 * 1024;

export type PdfCoErrorCode =
  | "not_configured"
  | "password_protected"
  | "damaged_file"
  | "permissions_restricted"
  | "page_range"
  | "rejected"
  | "input_unreachable"
  | "out_of_credits"
  | "rate_limited"
  | "timeout"
  | "job_failed"
  | "service_error"
  | "bad_response";

const ERRORS: Record<PdfCoErrorCode, { http: number; message: string }> = {
  not_configured: { http: 503, message: "This tool is temporarily unavailable. Please try again later." },
  password_protected: { http: 400, message: "This PDF is password-protected. Remove the password and try again." },
  damaged_file: { http: 400, message: "This file looks damaged or isn't a valid PDF." },
  permissions_restricted: { http: 400, message: "This PDF's security settings don't allow this change." },
  page_range: { http: 400, message: "A page number is outside this document." },
  rejected: { http: 422, message: "We couldn't process this PDF. It may be damaged or use features we don't support." },
  input_unreachable: { http: 502, message: "The processing service couldn't read your file. Please try again." },
  out_of_credits: { http: 503, message: "This tool is temporarily unavailable. Please try again later." },
  rate_limited: { http: 503, message: "The processing service is busy. Please try again in a minute." },
  timeout: { http: 504, message: "Processing took too long. Try a smaller file or try again." },
  job_failed: { http: 422, message: "We couldn't process this PDF. It may be damaged or use features we don't support." },
  service_error: { http: 502, message: "The processing service had a problem. Please try again." },
  bad_response: { http: 502, message: "The processing service returned an unexpected result. Please try again." },
};

export class PdfCoError extends ToolError {
  constructor(
    code: PdfCoErrorCode,
    /** PDF.co's numeric status, when known — safe to log. */
    public readonly providerStatus?: number,
  ) {
    super(`pdfco_${code}`, ERRORS[code].message, ERRORS[code].http);
    this.name = "PdfCoError";
  }
}

/** Map a PDF.co status number (HTTP status or the `status` field) to our error code. */
export function codeForStatus(status: number): PdfCoErrorCode {
  switch (status) {
    case 401: return "not_configured";
    case 402: return "out_of_credits";
    case 403: return "input_unreachable";
    case 408:
    case 445: return "timeout";
    case 429: return "rate_limited";
    case 441: return "password_protected";
    case 442: return "damaged_file";
    case 443: return "permissions_restricted";
    case 449:
    case 450: return "page_range";
    case 452: return "input_unreachable";
    case 400:
    case 444:
    case 454:
    case 456: return "rejected";
    default: return status >= 500 ? "service_error" : "rejected";
  }
}

/**
 * PDF.co's failure text is more specific than its status (a failed async job only says
 * "failed"; a password-protected file comes back as HTTP 401 in sync mode). Read the text to
 * pick our code — the text itself is never shown or logged. Patterns from real responses
 * observed 2026-12-22.
 */
export function classifyFailureMessage(message: unknown): PdfCoErrorCode | null {
  if (typeof message !== "string" || !message) return null;
  if (/password/i.test(message)) return "password_protected";
  if (/damaged|corrupt|not a pdf|only pdf files are supported|unsupported type|invalid pdf/i.test(message)) return "damaged_file";
  if (/out of range|page index|invalid page/i.test(message)) return "page_range";
  return null;
}

const RETRYABLE_START = new Set([429, 502, 503, 504]);

function apiKey(): string {
  const key = process.env.PDF_CO_API_KEY;
  if (!key) throw new PdfCoError("not_configured");
  return key;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (controller.signal.aborted) throw new PdfCoError("timeout");
    void err; // network error details can include the request URL — not logged
    throw new PdfCoError("service_error");
  } finally {
    clearTimeout(timer);
  }
}

/** Fields PDF.co returns on success (start response and job/check). */
export interface PdfCoResult {
  url?: string;
  urls?: string[];
  body?: string;
  pageCount?: number;
  credits?: number;
  remainingCredits?: number;
  duration?: number;
}

interface RawResponse extends PdfCoResult {
  error?: boolean;
  status?: number | string;
  jobId?: string;
  message?: string;
}

async function readJson(res: Response): Promise<RawResponse> {
  const text = await res.text();
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") return parsed as RawResponse;
  } catch {
    /* fall through */
  }
  if (!res.ok) throw new PdfCoError(codeForStatus(res.status), res.status);
  throw new PdfCoError("bad_response", res.status);
}

/** Throw if a PDF.co JSON body (or its HTTP status) signals an error. */
function assertOk(res: Response, data: RawResponse): void {
  const bodyStatus = typeof data.status === "number" ? data.status : undefined;
  if (data.error === true || !res.ok) {
    const status = bodyStatus && bodyStatus >= 400 ? bodyStatus : res.status >= 400 ? res.status : 500;
    throw new PdfCoError(classifyFailureMessage(data.message) ?? codeForStatus(status), status);
  }
}

async function post(path: string, body: Record<string, unknown>, deadline: number): Promise<{ res: Response; data: RawResponse }> {
  const key = apiKey();
  for (let attempt = 0; ; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new PdfCoError("timeout");
    const res = await fetchWithTimeout(
      `${API_ROOT}${path}`,
      { method: "POST", headers: { "x-api-key": key, "Content-Type": "application/json" }, body: JSON.stringify(body) },
      Math.min(pdfCoSettings.requestTimeoutMs, remaining),
    );
    // 429/5xx mean PDF.co did not take the job — safe to send again without a second charge.
    if (RETRYABLE_START.has(res.status) && attempt < pdfCoSettings.startRetryDelaysMs.length) {
      void res.body?.cancel().catch(() => {}); // don't await: cancelling can stall on some runtimes
      await sleep(pdfCoSettings.startRetryDelaysMs[attempt]);
      continue;
    }
    return { res, data: await readJson(res) };
  }
}

/**
 * Start a PDF.co job and wait for it. Returns the final result fields
 * (merged from the start response and the last job/check).
 */
export async function runPdfCoJob(path: string, body: Record<string, unknown>): Promise<PdfCoResult> {
  const deadline = Date.now() + pdfCoSettings.deadlineMs;
  const { res, data } = await post(path, { ...body, async: true }, deadline);
  assertOk(res, data);

  const start: PdfCoResult = { url: data.url, urls: data.urls, body: data.body, pageCount: data.pageCount, credits: data.credits, remainingCredits: data.remainingCredits };
  if (!data.jobId) {
    // Some endpoints answer synchronously even when async is requested.
    if (!data.url && !data.urls?.length && data.body === undefined) throw new PdfCoError("bad_response");
    return start;
  }

  const delays = pdfCoSettings.pollDelaysMs;
  for (let i = 0; ; i++) {
    const wait = delays[Math.min(i, delays.length - 1)];
    if (Date.now() + wait >= deadline) throw new PdfCoError("timeout");
    await sleep(wait);

    let check: { res: Response; data: RawResponse };
    try {
      check = await post("/v1/job/check", { jobid: data.jobId }, deadline);
    } catch (err) {
      // Polling is free: ride out transient network/service errors until the deadline.
      if (err instanceof PdfCoError && (err.code === "pdfco_service_error" || err.code === "pdfco_rate_limited")) continue;
      throw err;
    }
    if (!check.res.ok) {
      if (check.res.status >= 500 || check.res.status === 429) continue;
      throw new PdfCoError(codeForStatus(check.res.status), check.res.status);
    }

    const status = String(check.data.status ?? "").toLowerCase();
    if (status === "working") continue;
    if (status === "success") {
      return {
        ...start,
        url: check.data.url ?? start.url,
        urls: check.data.urls ?? start.urls,
        body: check.data.body ?? start.body,
        pageCount: check.data.pageCount ?? start.pageCount,
        credits: check.data.credits ?? start.credits,
        remainingCredits: check.data.remainingCredits ?? start.remainingCredits,
      };
    }
    if (status === "failed" || status === "aborted") {
      throw new PdfCoError(classifyFailureMessage(check.data.message) ?? "job_failed");
    }
    throw new PdfCoError("bad_response");
  }
}

// ── Result download ───────────────────────────────────────────────────────────

async function downloadBytes(url: string): Promise<Uint8Array> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new PdfCoError("bad_response");
  }
  if (parsed.protocol !== "https:") throw new PdfCoError("bad_response");

  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetchWithTimeout(url, { method: "GET" }, pdfCoSettings.requestTimeoutMs * 2);
    if (res.status >= 500 && attempt === 0) {
      void res.body?.cancel().catch(() => {}); // don't await: cancelling can stall on some runtimes
      await sleep(1000);
      continue;
    }
    if (!res.ok) throw new PdfCoError("bad_response", res.status);
    const declared = Number(res.headers.get("content-length") ?? "0");
    if (declared > pdfCoSettings.maxDownloadBytes) throw new PdfCoError("bad_response");
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > pdfCoSettings.maxDownloadBytes) throw new PdfCoError("bad_response");
    return bytes;
  }
  throw new PdfCoError("bad_response");
}

/** Pull file URLs out of a JSON result: ["…"], {"urls":[…]}, {"url":"…"} or [{"url":"…"}]. */
function urlsFromJson(bytes: Uint8Array): string[] {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes).replace(/^\uFEFF/, ""));
  } catch {
    throw new PdfCoError("bad_response");
  }
  const out: string[] = [];
  const visit = (v: unknown) => {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) v.forEach(visit);
    else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if (o.error === true) throw new PdfCoError(typeof o.status === "number" ? codeForStatus(o.status) : "job_failed");
      if (Array.isArray(o.urls)) visit(o.urls);
      else if (typeof o.url === "string") out.push(o.url);
    }
  };
  visit(value);
  return out;
}

/**
 * Download the real output file(s) of a finished job and check they are what we expect.
 * PDF.co's `url` can point at the file itself or at a JSON list of file links (multi-page
 * image jobs) — both are handled, and the list order (page order) is kept.
 */
export async function downloadPdfCoOutputs(result: PdfCoResult, expect: Exclude<FileKind, "zip" | "json" | "unknown">): Promise<Uint8Array[]> {
  let urls = result.urls?.filter((u) => typeof u === "string" && u) ?? [];
  if (urls.length === 0 && result.url) urls = [result.url];
  if (urls.length === 0) throw new PdfCoError("bad_response");

  const files: Uint8Array[] = [];
  const queue = [...urls];
  let followedJson = false;
  while (queue.length) {
    const bytes = await downloadBytes(queue.shift()!);
    const kind = detectKind(bytes);
    if (kind === expect) {
      files.push(bytes);
    } else if (kind === "json" && !followedJson && files.length === 0 && queue.length === 0) {
      followedJson = true; // only one level of indirection
      const listed = urlsFromJson(bytes);
      if (listed.length === 0) throw new PdfCoError("bad_response");
      queue.push(...listed);
    } else {
      throw new PdfCoError("bad_response");
    }
    if (files.length + queue.length > pdfCoSettings.maxResultFiles) throw new PdfCoError("bad_response");
  }
  return files;
}

// ── Endpoint wrappers ────────────────────────────────────────────────────────

/** POST /v2/pdf/compress (replaces the deprecated /v1/pdf/optimize). */
export async function pdfCoCompress(fileUrl: string, level: "low" | "medium" | "high" = "medium"): Promise<{ bytes: Uint8Array; result: PdfCoResult }> {
  const result = await runPdfCoJob("/v2/pdf/compress", { url: fileUrl, compressionLevel: level, name: "compressed.pdf" });
  const [bytes] = await downloadPdfCoOutputs(result, "pdf");
  return { bytes, result };
}

/** POST /v1/pdf/convert/to/jpg | png — one image per page, in page order. */
export async function pdfCoToImages(fileUrl: string, format: "jpg" | "png", resolutionDpi = 150): Promise<{ images: Uint8Array[]; result: PdfCoResult }> {
  const profiles: Record<string, number> = { RenderingResolution: resolutionDpi };
  if (format === "jpg") profiles.JPEGQuality = 85;
  const result = await runPdfCoJob(`/v1/pdf/convert/to/${format}`, {
    url: fileUrl,
    pages: "0-",
    name: `page.${format}`,
    profiles: JSON.stringify(profiles), // this endpoint takes profiles as a JSON string
  });
  const images = await downloadPdfCoOutputs(result, format);
  return { images, result };
}

/** Text/image annotation in PDF.co's /v1/pdf/edit/add format (origin top-left, PDF points). */
export interface PdfCoTextAnnotation {
  text: string;
  x: number;
  y: number;
  size: number;
  color: string; // RRGGBB
  fontName: string;
  fontBold?: boolean;
  fontItalic?: boolean;
  pages: string; // 0-based, e.g. "0"
  RotationAngle?: number;
}

export interface PdfCoImage {
  url: string;
  x: number;
  y: number;
  width: number;
  height: number;
  pages: string;
  keepAspectRatio?: boolean;
}

export interface PdfCoFormField {
  fieldName: string;
  text: string;
  pages?: string;
}

/** POST /v1/pdf/edit/add — add text and images, and/or fill form fields. */
export async function pdfCoEditAdd(
  fileUrl: string,
  edits: { annotations?: PdfCoTextAnnotation[]; images?: PdfCoImage[]; fields?: PdfCoFormField[] },
): Promise<{ bytes: Uint8Array; result: PdfCoResult }> {
  const body: Record<string, unknown> = { url: fileUrl, name: "output.pdf" };
  if (edits.annotations?.length) body.annotations = edits.annotations;
  if (edits.images?.length) body.images = edits.images;
  if (edits.fields?.length) body.fields = edits.fields;
  const result = await runPdfCoJob("/v1/pdf/edit/add", body);
  const [bytes] = await downloadPdfCoOutputs(result, "pdf");
  return { bytes, result };
}

// ── OCR / Protect (moved onto the shared runner 2026-12-22; same endpoints and options) ──

/** POST /v1/pdf/makesearchable — OCR a scanned PDF into a searchable PDF (100 PDF.co credits). */
export async function pdfCoOcr(fileUrl: string, language = "eng"): Promise<{ bytes: Uint8Array; result: PdfCoResult }> {
  const result = await runPdfCoJob("/v1/pdf/makesearchable", { url: fileUrl, lang: language, name: "searchable.pdf" });
  const [bytes] = await downloadPdfCoOutputs(result, "pdf");
  return { bytes, result };
}

/** POST /v1/pdf/security/add — password-protect a PDF (printing allowed; copying/editing blocked). */
export async function pdfCoProtect(fileUrl: string, password: string): Promise<{ bytes: Uint8Array; result: PdfCoResult }> {
  const result = await runPdfCoJob("/v1/pdf/security/add", {
    url: fileUrl,
    ownerPassword: password,
    userPassword: password,
    allowPrinting: true,
    allowCopying: false,
    allowModifying: false,
    name: "protected.pdf",
  });
  const [bytes] = await downloadPdfCoOutputs(result, "pdf");
  return { bytes, result };
}
