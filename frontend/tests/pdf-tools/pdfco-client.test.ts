/**
 * MOCKED PDF.co tests — fetch is replaced by a fake PDF.co (no network, no credits).
 * They pin the request format to the official docs (developer.pdf.co, checked 2026-12-22)
 * and check the files we keep are real files, not PDF.co's JSON wrappers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { downloadPdfCoOutputs, PdfCoError, pdfCoSettings, runPdfCoJob } from "@/lib/pdf-co";
import { bytes, json, mockFetch, RESULT } from "./mock-pdfco";
import { jpg, textPdf } from "./fixtures";

const saved = { ...pdfCoSettings };

beforeEach(() => {
  process.env.PDF_CO_API_KEY = "synthetic-test-key";
  Object.assign(pdfCoSettings, { pollDelaysMs: [1], startRetryDelaysMs: [1, 1], deadlineMs: 2000, requestTimeoutMs: 1000 });
});
afterEach(() => {
  Object.assign(pdfCoSettings, saved);
  vi.unstubAllGlobals();
});

describe("PDF.co job flow (mocked)", () => {
  it("starts jobs with async:true and polls POST /v1/job/check with {jobid} until success", async () => {
    const m = mockFetch({
      "/v2/pdf/compress": json({ error: false, status: 200, jobId: "job-1", url: `${RESULT}/out.pdf` }),
      "/v1/job/check": [json({ status: "working" }), json({ status: "working" }), json({ status: "success", url: `${RESULT}/out.pdf`, pageCount: 2, credits: 25 })],
    });
    const r = await runPdfCoJob("/v2/pdf/compress", { url: "https://in.example/a.pdf" });
    expect(r.url).toBe(`${RESULT}/out.pdf`);
    expect(r.credits).toBe(25);
    const start = m.starts("/v2/pdf/compress");
    expect(start).toHaveLength(1);
    expect(start[0].body).toMatchObject({ async: true, url: "https://in.example/a.pdf" });
    expect(start[0].headers["x-api-key"]).toBe("synthetic-test-key");
    const polls = m.starts("/v1/job/check");
    expect(polls).toHaveLength(3);
    expect(polls.every((p) => p.method === "POST" && p.body?.jobid === "job-1")).toBe(true);
    // BUG-006 regression: the old client polled GET /job/check?jobid=… and never saw "success".
    expect(m.calls.some((c) => c.url.includes("?jobid="))).toBe(false);
  });

  it.each(["failed", "aborted"])("a %s job raises job_failed (422), not a timeout", async (status) => {
    mockFetch({
      "/v1/pdf/convert/to/png": json({ error: false, jobId: "j" }),
      "/v1/job/check": json({ status, message: "internal detail that must not leak" }),
    });
    const err = await runPdfCoJob("/v1/pdf/convert/to/png", {}).catch((e) => e);
    expect(err).toBeInstanceOf(PdfCoError);
    expect(err.code).toBe("pdfco_job_failed");
    expect(err.httpStatus).toBe(422);
    expect(err.publicMessage).not.toContain("internal detail");
  });

  // Real PDF.co failure texts captured 2026-12-22 (synthetic files) — see docs/PDF_TOOLS_COSTS.md.
  it.each([
    ["password (compress, async)", "This file is password-protected. Please ensure you’ve entered the correct password using the password parameter, or remove the password using PDF.co’s security/password removal endpoint.", "pdfco_password_protected", 400],
    ["not a PDF (compress)", "Only PDF files are supported for URL input. If your file isn’t a PDF yet, you can convert it first using our Anything to PDF tool.", "pdfco_damaged_file", 400],
    ["damaged (edit)", "Input file is damaged, not publicly accessible, or of unsupported type.", "pdfco_damaged_file", 400],
    ["not a PDF (to png)", "We couldn’t process your file. It is not a PDF file.", "pdfco_damaged_file", 400],
    ["unknown text", "Something else went wrong", "pdfco_job_failed", 422],
  ])("real failed-job text: %s → %s", async (_l, message, code, http) => {
    mockFetch({ "/v2/pdf/compress": json({ jobId: "j" }), "/v1/job/check": json({ status: "failed", message, credits: 0 }) });
    const err = await runPdfCoJob("/v2/pdf/compress", {}).catch((e) => e);
    expect(err.code).toBe(code);
    expect(err.httpStatus).toBe(http);
    expect(err.publicMessage).not.toContain("PDF.co");
  });

  it("sync-mode password error arrives as HTTP 401 — must say password, not 'unavailable'", async () => {
    mockFetch({ "/v2/pdf/compress": json({ error: true, status: 401, errorCode: 401, message: "This file is password-protected. Please ensure…" }, 401) });
    await expect(runPdfCoJob("/v2/pdf/compress", {})).rejects.toMatchObject({ code: "pdfco_password_protected", httpStatus: 400 });
  });

  it("gives up with a timeout error when the job never finishes", async () => {
    pdfCoSettings.deadlineMs = 50;
    pdfCoSettings.pollDelaysMs = [10];
    mockFetch({ "/v2/pdf/compress": json({ jobId: "slow" }), "/v1/job/check": json({ status: "working" }) });
    const err = await runPdfCoJob("/v2/pdf/compress", {}).catch((e) => e);
    expect(err.code).toBe("pdfco_timeout");
    expect(err.httpStatus).toBe(504);
  });

  it("rides out a transient job/check error (polling is free)", async () => {
    mockFetch({
      "/v2/pdf/compress": json({ jobId: "j" }),
      "/v1/job/check": [json({ error: true, message: "busy" }, 503), json({ status: "success", url: `${RESULT}/o.pdf` })],
    });
    await expect(runPdfCoJob("/v2/pdf/compress", {})).resolves.toMatchObject({ url: `${RESULT}/o.pdf` });
  });

  it.each([
    [441, "pdfco_password_protected", 400],
    [442, "pdfco_damaged_file", 400],
    [443, "pdfco_permissions_restricted", 400],
    [449, "pdfco_page_range", 400],
    [402, "pdfco_out_of_credits", 503],
    [401, "pdfco_not_configured", 503],
    [445, "pdfco_timeout", 504],
  ])("PDF.co status %i maps to %s (HTTP %i)", async (status, code, http) => {
    mockFetch({ "/v1/pdf/edit/add": json({ error: true, status, message: "Some PDF.co text with https://signed.example/?token=x" }) });
    const err = await runPdfCoJob("/v1/pdf/edit/add", {}).catch((e) => e);
    expect(err.code).toBe(code);
    expect(err.httpStatus).toBe(http);
    expect(err.message).not.toContain("token");
  });

  it("re-sends a start request PDF.co refused with 429 (not charged) — once per backoff step", async () => {
    const m = mockFetch({
      "/v2/pdf/compress": [json({ error: true, message: "Too many requests" }, 429), json({ url: `${RESULT}/o.pdf` })],
    });
    await expect(runPdfCoJob("/v2/pdf/compress", {})).resolves.toMatchObject({ url: `${RESULT}/o.pdf` });
    expect(m.starts("/v2/pdf/compress")).toHaveLength(2);
  });

  it("does NOT re-send a request PDF.co rejected (400) — avoids a second charge", async () => {
    const m = mockFetch({ "/v2/pdf/compress": json({ error: true, status: 400, message: "bad" }, 400) });
    await expect(runPdfCoJob("/v2/pdf/compress", {})).rejects.toMatchObject({ code: "pdfco_rejected" });
    expect(m.starts("/v2/pdf/compress")).toHaveLength(1);
  });

  it("stops retrying 429 after the backoff schedule", async () => {
    const m = mockFetch({ "/v2/pdf/compress": json({ error: true }, 429) });
    await expect(runPdfCoJob("/v2/pdf/compress", {})).rejects.toMatchObject({ code: "pdfco_rate_limited", httpStatus: 503 });
    expect(m.starts("/v2/pdf/compress")).toHaveLength(3); // first try + 2 retries
  });

  it("refuses to run without an API key", async () => {
    delete process.env.PDF_CO_API_KEY;
    const m = mockFetch({});
    await expect(runPdfCoJob("/v2/pdf/compress", {})).rejects.toMatchObject({ code: "pdfco_not_configured", httpStatus: 503 });
    expect(m.calls).toHaveLength(0);
  });

  it("rejects a non-JSON start response", async () => {
    mockFetch({ "/v2/pdf/compress": new Response("<html>gateway</html>", { status: 200 }) });
    await expect(runPdfCoJob("/v2/pdf/compress", {})).rejects.toMatchObject({ code: "pdfco_bad_response" });
  });
});

describe("downloading results (mocked)", () => {
  it("returns the real PDF bytes", async () => {
    const pdf = await textPdf(["one", "two"]);
    mockFetch({ [`${RESULT}/o.pdf`]: bytes(pdf, "application/pdf") });
    const [out] = await downloadPdfCoOutputs({ url: `${RESULT}/o.pdf` }, "pdf");
    expect((await PDFDocument.load(out)).getPageCount()).toBe(2);
  });

  it("BUG-007/008 regression: follows a JSON wrapper to the real files, in page order", async () => {
    mockFetch({
      [`${RESULT}/list.json`]: json([`${RESULT}/p1.jpg`, `${RESULT}/p2.jpg`, `${RESULT}/p3.jpg`]),
      [`${RESULT}/p1.jpg`]: bytes(jpg(1)),
      [`${RESULT}/p2.jpg`]: bytes(jpg(2)),
      [`${RESULT}/p3.jpg`]: bytes(jpg(3)),
    });
    const files = await downloadPdfCoOutputs({ url: `${RESULT}/list.json` }, "jpg");
    expect(files.map((f) => f[12])).toEqual([1, 2, 3]);
  });

  it("accepts {\"url\": …} wrappers", async () => {
    const pdf = await textPdf(["x"]);
    mockFetch({ [`${RESULT}/w.json`]: json({ url: `${RESULT}/real.pdf` }), [`${RESULT}/real.pdf`]: bytes(pdf) });
    const [out] = await downloadPdfCoOutputs({ url: `${RESULT}/w.json` }, "pdf");
    expect(Buffer.from(out.subarray(0, 5)).toString()).toBe("%PDF-");
  });

  it("rejects a result that is not the expected file type", async () => {
    mockFetch({ [`${RESULT}/o.pdf`]: bytes(jpg(1)) });
    await expect(downloadPdfCoOutputs({ url: `${RESULT}/o.pdf` }, "pdf")).rejects.toMatchObject({ code: "pdfco_bad_response" });
  });

  it("rejects non-https result links", async () => {
    mockFetch({});
    await expect(downloadPdfCoOutputs({ url: "http://insecure.example/o.pdf" }, "pdf")).rejects.toMatchObject({ code: "pdfco_bad_response" });
  });

  it("retries a download once after a 5xx", async () => {
    const pdf = await textPdf(["x"]);
    const m = mockFetch({ [`${RESULT}/o.pdf`]: [new Response("err", { status: 503 }), bytes(pdf)] });
    await expect(downloadPdfCoOutputs({ url: `${RESULT}/o.pdf` }, "pdf")).resolves.toHaveLength(1);
    expect(m.calls).toHaveLength(2);
  });
});
