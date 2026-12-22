/**
 * MOCKED job-runner tests — fake Supabase client and fake credit functions.
 * They check money and privacy rules: one debit, at most one refund, nothing private in logs.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { NextResponse } from "next/server";
import { loadUserPdf, parseJsonBody, runFileTool, type CreditFns } from "@/lib/jobs/run-file-tool";
import { PdfCoError } from "@/lib/pdf-co";
import { ToolError } from "@/lib/tools/errors";
import { DocumentInputError } from "@/lib/pdf/text";
import { fakeService } from "./fake-service";

const USER = "00000000-0000-4000-8000-0000000000u1";
const FILE = "00000000-0000-4000-8000-0000000000f1";

function credits(opts: { debitOk?: boolean; refundThrows?: boolean; refundOk?: boolean } = {}) {
  const c = {
    debit: vi.fn(async () => (opts.debitOk === false ? { ok: false, error: "insufficient_credits" } : { ok: true })),
    refund: vi.fn(async () => {
      if (opts.refundThrows) throw new Error("db down");
      return opts.refundOk ?? true;
    }),
  };
  return c as typeof c & CreditFns;
}

const pdfOutput = { bytes: new TextEncoder().encode("%PDF-1.7 synthetic"), filename: "Report-compressed.pdf", mimeType: "application/pdf", extension: "pdf" };

afterEach(() => vi.restoreAllMocks());

describe("runFileTool", () => {
  it("success: one debit, no refund, output stored with the right path, MIME type and name", async () => {
    const { service, writes } = fakeService();
    const c = credits();
    const res = await runFileTool({ service, userId: USER, tool: "compress", cost: 1, inputFileIds: [FILE], failureMessage: "x", credits: c, process: async () => pdfOutput });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ status: "done" });
    expect(c.debit).toHaveBeenCalledTimes(1);
    expect(c.refund).not.toHaveBeenCalled();
    expect(writes.uploads).toEqual([{ bucket: "outputs", path: `${USER}/00000000-0000-4000-8000-00000000j0b1.pdf`, bytes: pdfOutput.bytes, contentType: "application/pdf" }]);
    expect(writes.files[0]).toMatchObject({ filename: "Report-compressed.pdf", mime_type: "application/pdf", size_bytes: pdfOutput.bytes.length });
    expect(writes.jobUpdates.at(-1)).toMatchObject({ status: "done" });
  });

  it("text output keeps charset in the upload but stores a plain MIME type", async () => {
    const { service, writes } = fakeService();
    await runFileTool({ service, userId: USER, tool: "pdf-to-text", cost: 1, inputFileIds: [FILE], failureMessage: "x", credits: credits(),
      process: async () => ({ bytes: new Uint8Array([0x41]), filename: "a.txt", mimeType: "text/plain; charset=utf-8", extension: "txt" }) });
    expect(writes.uploads[0].contentType).toBe("text/plain; charset=utf-8");
    expect(writes.files[0].mime_type).toBe("text/plain");
  });

  it("insufficient credits → 402 and the tool never runs", async () => {
    const { service, writes } = fakeService();
    const process = vi.fn();
    const res = await runFileTool({ service, userId: USER, tool: "compress", cost: 1, inputFileIds: [FILE], failureMessage: "x", credits: credits({ debitOk: false }), process });
    expect(res.status).toBe(402);
    expect(process).not.toHaveBeenCalled();
    expect(writes.jobs).toHaveLength(0);
  });

  it.each([
    ["a PDF.co password error", new PdfCoError("password_protected"), 400, "This PDF is password-protected. Remove the password and try again."],
    ["a PDF.co timeout", new PdfCoError("timeout"), 504, "Processing took too long. Try a smaller file or try again."],
    ["a document input error", new DocumentInputError("Text is too long"), 400, "Text is too long"],
    ["an unexpected crash", new Error("boom at https://x.example/?token=abc"), 500, "Compression failed. You have not been charged."],
  ])("%s → refunded exactly once, job failed, safe message", async (_label, error, status, message) => {
    const { service, writes } = fakeService();
    const c = credits();
    const res = await runFileTool({ service, userId: USER, tool: "compress", cost: 1, inputFileIds: [FILE], failureMessage: "Compression failed. You have not been charged.", credits: c,
      process: async () => { throw error; } });
    expect(res.status).toBe(status);
    expect((await res.json()).error).toBe(message);
    expect(c.refund).toHaveBeenCalledTimes(1);
    expect(c.refund).toHaveBeenCalledWith(USER, 1, "compress_failed", "00000000-0000-4000-8000-00000000j0b1");
    expect(writes.jobUpdates.at(-1)).toMatchObject({ status: "failed", error_message: message });
    expect(writes.uploads).toHaveLength(0);
  });

  it("output upload failure → refunded once", async () => {
    const { service } = fakeService({ failUpload: true });
    const c = credits();
    const res = await runFileTool({ service, userId: USER, tool: "edit", cost: 1, inputFileIds: [FILE], failureMessage: "x", credits: c, process: async () => pdfOutput });
    expect(res.status).toBe(500);
    expect(c.refund).toHaveBeenCalledTimes(1);
  });

  it("output record failure → refunded once", async () => {
    const { service } = fakeService({ failFileInsert: true });
    const c = credits();
    await runFileTool({ service, userId: USER, tool: "edit", cost: 1, inputFileIds: [FILE], failureMessage: "x", credits: c, process: async () => pdfOutput });
    expect(c.refund).toHaveBeenCalledTimes(1);
  });

  it("empty output → refunded, not stored", async () => {
    const { service, writes } = fakeService();
    const c = credits();
    const res = await runFileTool({ service, userId: USER, tool: "edit", cost: 1, inputFileIds: [FILE], failureMessage: "x", credits: c,
      process: async () => ({ ...pdfOutput, bytes: new Uint8Array() }) });
    expect(res.status).toBe(502);
    expect(c.refund).toHaveBeenCalledTimes(1);
    expect(writes.uploads).toHaveLength(0);
  });

  it("job row can't be created → refunded once, tool never runs", async () => {
    const { service } = fakeService({ failJobInsert: true });
    const c = credits();
    const process = vi.fn();
    const res = await runFileTool({ service, userId: USER, tool: "compress", cost: 1, inputFileIds: [FILE], failureMessage: "x", credits: c, process });
    expect(res.status).toBe(500);
    expect(c.refund).toHaveBeenCalledTimes(1);
    expect(process).not.toHaveBeenCalled();
  });

  it("a failing refund is logged (for follow-up) and the user still gets the error", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { service } = fakeService();
    const c = credits({ refundThrows: true });
    const res = await runFileTool({ service, userId: USER, tool: "compress", cost: 1, inputFileIds: [FILE], failureMessage: "x", credits: c,
      process: async () => { throw new PdfCoError("damaged_file"); } });
    expect(res.status).toBe(400);
    expect(c.refund).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.some((args) => JSON.stringify(args).includes('"stage":"refund"'))).toBe(true);
  });

  it("logs contain no document text, file names, signed URLs or API keys", async () => {
    process.env.PDF_CO_API_KEY = "synthetic-secret-api-key";
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { service, writes } = fakeService();
    await runFileTool({ service, userId: USER, tool: "pdf-to-text", cost: 1, inputFileIds: [FILE], failureMessage: "x", credits: credits(),
      process: async () => {
        throw new Error("Confidential salary of Jane Doe in Payroll-March.pdf at https://storage.example/u?token=SECRET-SIGNED-TOKEN key synthetic-secret-api-key");
      } });
    const logged = JSON.stringify(log.mock.calls) + JSON.stringify(writes.jobUpdates);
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
