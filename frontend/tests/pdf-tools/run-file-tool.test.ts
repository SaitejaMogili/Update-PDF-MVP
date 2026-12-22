/**
 * MOCKED job-runner tests — fake Supabase client and an in-memory JobLifecycle that
 * follows the same rules as the SQL (see fake-lifecycle.ts). They check money and
 * privacy rules: one charge, at most one refund, nothing private in logs.
 * The real SQL behaviour is tested in tests/db/job-reconciliation.test.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { NextResponse } from "next/server";
import { EXPIRED_MESSAGE, PENDING_REFUND_MESSAGE, loadUserPdf, parseJsonBody, runFileTool } from "@/lib/jobs/run-file-tool";
import { PdfCoError } from "@/lib/pdf-co";
import { ToolError } from "@/lib/tools/errors";
import { DocumentInputError } from "@/lib/pdf/text";
import { fakeService } from "./fake-service";
import { JOB_ID, fakeLifecycle } from "./fake-lifecycle";

const USER = "00000000-0000-4000-8000-0000000000u1";
const FILE = "00000000-0000-4000-8000-0000000000f1";

const pdfOutput = { bytes: new TextEncoder().encode("%PDF-1.7 synthetic"), filename: "Report-compressed.pdf", mimeType: "application/pdf", extension: "pdf" };
const base = { userId: USER, cost: 1, inputFileIds: [FILE], failureMessage: "x" };

afterEach(() => vi.restoreAllMocks());

describe("runFileTool", () => {
  it("success: one charge, no refund, output stored with the right path, MIME type and name", async () => {
    const { service, writes } = fakeService();
    const { lifecycle, state } = fakeLifecycle();
    const res = await runFileTool({ ...base, service, tool: "compress", lifecycle, process: async () => pdfOutput });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ status: "done", jobId: JOB_ID });
    expect(lifecycle.start).toHaveBeenCalledTimes(1);
    expect(lifecycle.fail).not.toHaveBeenCalled();
    expect(lifecycle.complete).toHaveBeenCalledWith(JOB_ID, "00000000-0000-4000-8000-0000000f11e1");
    expect(state.balance).toBe(99);
    expect(writes.uploads).toEqual([{ bucket: "outputs", path: `${USER}/${JOB_ID}.pdf`, bytes: pdfOutput.bytes, contentType: "application/pdf" }]);
    expect(writes.files[0]).toMatchObject({ filename: "Report-compressed.pdf", mime_type: "application/pdf", size_bytes: pdfOutput.bytes.length });
    expect(state.jobs.get(JOB_ID)?.status).toBe("done");
  });

  it("job expiry = route maxDuration + 60 s grace (never before Vercel would kill the request)", async () => {
    const { service } = fakeService();
    const { lifecycle } = fakeLifecycle();
    await runFileTool({ ...base, service, tool: "compress", lifecycle, maxDurationSeconds: 300, process: async () => pdfOutput });
    expect(lifecycle.start.mock.calls[0][0].ttlSeconds).toBe(360);
    await runFileTool({ ...base, service, tool: "pdf-to-text", lifecycle, maxDurationSeconds: 120, process: async () => pdfOutput });
    expect(lifecycle.start.mock.calls[1][0].ttlSeconds).toBe(180);
  });

  it("text output keeps charset in the upload but stores a plain MIME type", async () => {
    const { service, writes } = fakeService();
    await runFileTool({ ...base, service, tool: "pdf-to-text", lifecycle: fakeLifecycle().lifecycle,
      process: async () => ({ bytes: new Uint8Array([0x41]), filename: "a.txt", mimeType: "text/plain; charset=utf-8", extension: "txt" }) });
    expect(writes.uploads[0].contentType).toBe("text/plain; charset=utf-8");
    expect(writes.files[0].mime_type).toBe("text/plain");
  });

  it("insufficient credits → 402 and the tool never runs", async () => {
    const { service, writes } = fakeService();
    const { lifecycle } = fakeLifecycle({ balance: 0 });
    const process = vi.fn();
    const res = await runFileTool({ ...base, service, tool: "compress", lifecycle, process });
    expect(res.status).toBe(402);
    expect(process).not.toHaveBeenCalled();
    expect(writes.uploads).toHaveLength(0);
  });

  it.each([
    ["a PDF.co password error", new PdfCoError("password_protected"), 400, "This PDF is password-protected. Remove the password and try again."],
    ["a PDF.co timeout", new PdfCoError("timeout"), 504, "Processing took too long. Try a smaller file or try again."],
    ["a document input error", new DocumentInputError("Text is too long"), 400, "Text is too long"],
    ["an unexpected crash", new Error("boom at https://x.example/?token=abc"), 500, "Compression failed. You have not been charged."],
  ])("%s → refunded exactly once, job failed, safe message", async (_label, error, status, message) => {
    const { service, writes } = fakeService();
    const { lifecycle, state } = fakeLifecycle();
    const res = await runFileTool({ ...base, service, tool: "compress", lifecycle, failureMessage: "Compression failed. You have not been charged.",
      process: async () => { throw error; } });
    expect(res.status).toBe(status);
    expect((await res.json()).error).toBe(message);
    expect(lifecycle.fail).toHaveBeenCalledTimes(1);
    expect(lifecycle.fail.mock.calls[0][0]).toBe(JOB_ID);
    expect(lifecycle.fail.mock.calls[0][2]).toBe(message);
    expect(state.refunds).toBe(1);
    expect(state.balance).toBe(100);
    expect(state.jobs.get(JOB_ID)).toMatchObject({ status: "failed", message });
    expect(writes.uploads).toHaveLength(0);
  });

  it("output upload failure → refunded once", async () => {
    const { service } = fakeService({ failUpload: true });
    const { lifecycle, state } = fakeLifecycle();
    const res = await runFileTool({ ...base, service, tool: "edit", lifecycle, process: async () => pdfOutput });
    expect(res.status).toBe(500);
    expect(state.refunds).toBe(1);
  });

  it("output record failure → refunded once and the stored output is taken away", async () => {
    const { service, writes } = fakeService({ failFileInsert: true });
    const { lifecycle, state } = fakeLifecycle();
    await runFileTool({ ...base, service, tool: "edit", lifecycle, process: async () => pdfOutput });
    expect(state.refunds).toBe(1);
    expect(writes.discarded).toEqual([`${USER}/${JOB_ID}.pdf`]);
  });

  it("empty output → refunded, not stored", async () => {
    const { service, writes } = fakeService();
    const { lifecycle, state } = fakeLifecycle();
    const res = await runFileTool({ ...base, service, tool: "edit", lifecycle,
      process: async () => ({ ...pdfOutput, bytes: new Uint8Array() }) });
    expect(res.status).toBe(502);
    expect(state.refunds).toBe(1);
    expect(writes.uploads).toHaveLength(0);
  });

  it("job can't be started (database error) → 503, nothing charged, tool never runs", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { service } = fakeService();
    const { lifecycle, state } = fakeLifecycle({ startError: "db_error" });
    const process = vi.fn();
    const res = await runFileTool({ ...base, service, tool: "compress", lifecycle, process });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/not been charged/);
    expect(state.balance).toBe(100);
    expect(process).not.toHaveBeenCalled();
  });

  it("refund can't be recorded (database down) → logged, user told it will be refunded automatically", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { service } = fakeService();
    const { lifecycle } = fakeLifecycle({ failDbError: true });
    const res = await runFileTool({ ...base, service, tool: "compress", lifecycle,
      process: async () => { throw new PdfCoError("damaged_file"); } });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe(PENDING_REFUND_MESSAGE);
    expect(lifecycle.fail).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.some((args) => JSON.stringify(args).includes('"stage":"fail"'))).toBe(true);
  });

  it("late result after the job was refunded → output deleted, not delivered, no second refund", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { service, writes } = fakeService();
    const { lifecycle, state } = fakeLifecycle({ refundedDuringProcessing: true });
    const res = await runFileTool({ ...base, service, tool: "compress", lifecycle, process: async () => pdfOutput });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(EXPIRED_MESSAGE);
    expect(state.refunds).toBe(1);
    expect(state.balance).toBe(100);
    expect(writes.deletedFiles).toEqual(["00000000-0000-4000-8000-0000000f11e1"]);
    expect(writes.discarded).toEqual([`${USER}/${JOB_ID}.pdf`]);
  });

  it("late result after expiry but before the sweep → refunded now, output not delivered", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { service, writes } = fakeService();
    const { lifecycle } = fakeLifecycle({ completeError: "expired" });
    const res = await runFileTool({ ...base, service, tool: "compress", lifecycle, process: async () => pdfOutput });
    expect(res.status).toBe(409);
    expect(lifecycle.fail).toHaveBeenCalledWith(JOB_ID, "expired", EXPIRED_MESSAGE);
    expect(writes.discarded).toHaveLength(1);
  });

  it("completion outcome unknown (database error) → job failed and refunded, output not delivered", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { service, writes } = fakeService();
    const { lifecycle, state } = fakeLifecycle({ completeError: "db_error" });
    const res = await runFileTool({ ...base, service, tool: "compress", lifecycle, process: async () => pdfOutput });
    expect(res.status).toBe(500);
    expect(state.refunds).toBe(1);
    expect(writes.discarded).toHaveLength(1);
  });

  it("logs contain no document text, file names, signed URLs or API keys", async () => {
    process.env.PDF_CO_API_KEY = "synthetic-secret-api-key";
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { service } = fakeService();
    const { lifecycle } = fakeLifecycle();
    await runFileTool({ ...base, service, tool: "pdf-to-text", lifecycle,
      process: async () => {
        throw new Error("Confidential salary of Jane Doe in Payroll-March.pdf at https://storage.example/u?token=SECRET-SIGNED-TOKEN key synthetic-secret-api-key");
      } });
    const logged = JSON.stringify(log.mock.calls) + JSON.stringify(lifecycle.fail.mock.calls);
    for (const secret of ["Jane Doe", "Payroll-March.pdf", "SECRET-SIGNED-TOKEN", "synthetic-secret-api-key", "salary"]) {
      expect(logged).not.toContain(secret);
    }
    expect(logged).toContain("pdf-to-text");
  });
});

describe("loadUserPdf (checks before charging)", () => {
  const base = { id: FILE, user_id: USER, storage_path: `${USER}/${FILE}.pdf`, filename: "a.pdf", size_bytes: 1000, mime_type: "application/pdf" };
  const load = async (row: Record<string, unknown> | null, max = 100 * 1024 * 1024) => {
    const { service } = fakeService({ files: row ? { [FILE]: row } : {} });
    return loadUserPdf(service, USER, FILE, max);
  };
  const status = (r: unknown) => (r instanceof NextResponse ? r.status : 200);

  it("returns the file when it is the user's PDF", async () => expect(status(await load(base))).toBe(200));
  it("another user's file → 404", async () => expect(status(await load({ ...base, user_id: "someone-else" }))).toBe(404));
  it("missing file → 404", async () => expect(status(await load(null))).toBe(404));
  it("not a PDF → 415", async () => expect(status(await load({ ...base, filename: "a.docx", mime_type: "application/msword" }))).toBe(415));
  it("over the size limit → 413", async () => expect(status(await load({ ...base, size_bytes: 101 * 1024 * 1024 }))).toBe(413));
  it("empty file → 400", async () => expect(status(await load({ ...base, size_bytes: 0 }))).toBe(400));
});

describe("parseJsonBody", () => {
  const schema = z.object({ fileId: z.string().uuid() }).strict();
  const req = (body: string) => new Request("http://x/api", { method: "POST", body });

  it("rejects unknown fields with a readable message", async () => {
    const r = await parseJsonBody(req(JSON.stringify({ fileId: FILE, extra: 1 })), schema);
    expect(r).toBeInstanceOf(NextResponse);
    const body = await (r as NextResponse).json();
    expect(typeof body.error).toBe("string");
    expect(body.error).toMatch(/Invalid request/);
  });
  it("rejects non-JSON", async () => {
    const r = await parseJsonBody(req("not json"), schema);
    expect((r as NextResponse).status).toBe(400);
  });
  it("passes valid bodies through", async () => {
    expect(await parseJsonBody(req(JSON.stringify({ fileId: FILE })), schema)).toEqual({ fileId: FILE });
  });
});

describe("ToolError", () => {
  it("keeps a public message separate from internals", () => {
    const e = new ToolError("x", "Shown to user", 418);
    expect(e.publicMessage).toBe("Shown to user");
    expect(e.httpStatus).toBe(418);
  });
});
