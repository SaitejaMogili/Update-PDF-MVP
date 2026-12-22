/**
 * MOCKED tests: reconciliation endpoint auth, expiry config, and OCR / Protect after
 * moving them onto the shared runner. No network, no PDF.co credits, no secrets.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { authorizeCron, reconcileAll, reconcileIfExpired } from "@/lib/jobs/reconcile";
import { jobTtlSeconds, graceSeconds } from "@/lib/jobs/config";
import { rpcLifecycle } from "@/lib/jobs/lifecycle";
import { pdfCoSettings } from "@/lib/pdf-co";
import { runOcr } from "@/lib/tools/ocr";
import { protectPdf } from "@/lib/tools/protect";
import { bytes, json, mockFetch, RESULT } from "./mock-pdfco";
import { textPdf } from "./fixtures";

const SECRET = "s".repeat(40);
const IN = "https://storage.example/u/file.pdf?token=SECRET";

describe("authorizeCron — who may trigger reconciliation", () => {
  const env = { CRON_SECRET: SECRET };
  it("accepts the exact bearer secret", () => expect(authorizeCron(`Bearer ${SECRET}`, env)).toEqual({ ok: true }));
  it.each([
    ["no header", null],
    ["wrong secret", `Bearer ${"x".repeat(40)}`],
    ["secret prefix only", `Bearer ${SECRET.slice(0, 20)}`],
    ["secret without Bearer", SECRET],
    ["empty bearer", "Bearer "],
  ])("rejects %s with 401", (_n, header) => expect(authorizeCron(header, env)).toEqual({ ok: false, status: 401 }));
  it("fails closed when CRON_SECRET is unset or weak (503, even with a matching header)", () => {
    expect(authorizeCron("Bearer ", {})).toEqual({ ok: false, status: 503 });
    expect(authorizeCron("Bearer short", { CRON_SECRET: "short" })).toEqual({ ok: false, status: 503 });
  });
});

describe("POST/GET /api/internal/reconcile-jobs", () => {
  const rpc = vi.fn();
  beforeEach(() => {
    vi.resetModules();
    rpc.mockReset();
    vi.doMock("@/lib/supabase/service", () => ({ createServiceClient: () => ({ rpc }) }));
  });
  afterEach(() => {
    vi.doUnmock("@/lib/supabase/service");
    vi.unstubAllEnvs();
  });
  const call = async (auth?: string) => {
    const { GET } = await import("@/app/api/internal/reconcile-jobs/route");
    return GET(new Request("http://x/api/internal/reconcile-jobs", { headers: auth ? { authorization: auth } : {} }));
  };

  it("unauthorized request → 401 and the database is never touched", async () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    const res = await call("Bearer wrong");
    expect(res.status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("not configured → 503 and the database is never touched", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await call(`Bearer ${SECRET}`)).status).toBe(503);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("authorized → reconciles and reports counts only (no ids)", async () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    rpc.mockResolvedValue({ data: { ok: true, refunded: 2, job_ids: ["a", "b"] }, error: null });
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, refunded: 2, batches: 1, more: false });
    expect(rpc).toHaveBeenCalledWith("reconcile_expired_tool_jobs", { p_limit: 100, p_job_id: null });
  });

  it("database down → 500 (the next scheduled run retries)", async () => {
    vi.stubEnv("CRON_SECRET", SECRET);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    rpc.mockResolvedValue({ data: null, error: { message: "connection refused" } });
    expect((await call(`Bearer ${SECRET}`)).status).toBe(500);
  });
});

describe("reconcile helpers", () => {
  it("reconcileAll stops at the batch cap and says more remain", async () => {
    const lc = rpcLifecycle({ rpc: async () => ({ data: { ok: true, refunded: 5, job_ids: [] }, error: null }) });
    expect(await reconcileAll(lc, { batchSize: 5, maxBatches: 3 })).toEqual({ ok: true, refunded: 15, batches: 3, more: true });
  });
  it("reconcileAll never throws when the client throws", async () => {
    const lc = rpcLifecycle({ rpc: async () => { throw new Error("network"); } });
    expect(await reconcileAll(lc)).toMatchObject({ ok: false });
  });
  it("reconcileIfExpired leaves live, unexpired and finished jobs alone", async () => {
    const rpc = vi.fn();
    const lc = rpcLifecycle({ rpc });
    const future = new Date(Date.now() + 60_000).toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();
    expect(await reconcileIfExpired({ id: "j", status: "processing", expires_at: future }, lc)).toEqual({ status: "processing", error: null });
    expect(await reconcileIfExpired({ id: "j", status: "done", expires_at: past }, lc)).toEqual({ status: "done", error: null });
    expect(await reconcileIfExpired({ id: "j", status: "processing", expires_at: null }, lc)).toEqual({ status: "processing", error: null });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("reconcileIfExpired keeps showing processing if the database is down (scheduler retries)", async () => {
    const lc = rpcLifecycle({ rpc: async () => ({ data: null, error: { message: "down" } }) });
    const past = new Date(Date.now() - 60_000).toISOString();
    expect((await reconcileIfExpired({ id: "j", status: "processing", expires_at: past }, lc)).status).toBe("processing");
  });
});

describe("expiry thresholds", () => {
  it("TTL = maxDuration + grace (default 60 s)", () => {
    expect(jobTtlSeconds(300, {})).toBe(360);
    expect(jobTtlSeconds(120, {})).toBe(180);
    expect(jobTtlSeconds(undefined, {})).toBe(360);
  });
  it("grace is configurable within 30–3600 s; bad values fall back to 60", () => {
    expect(graceSeconds({ JOB_EXPIRY_GRACE_SECONDS: "120" })).toBe(120);
    expect(graceSeconds({ JOB_EXPIRY_GRACE_SECONDS: "5" })).toBe(60);
    expect(graceSeconds({ JOB_EXPIRY_GRACE_SECONDS: "abc" })).toBe(60);
    expect(jobTtlSeconds(800, { JOB_EXPIRY_GRACE_SECONDS: "120" })).toBe(920);
  });
});

describe("OCR and Protect on the shared runner (mocked PDF.co)", () => {
  const saved = { ...pdfCoSettings };
  beforeEach(() => {
    process.env.PDF_CO_API_KEY = "synthetic-test-key";
    Object.assign(pdfCoSettings, { pollDelaysMs: [1], startRetryDelaysMs: [1, 1], deadlineMs: 2000 });
  });
  afterEach(() => {
    Object.assign(pdfCoSettings, saved);
    vi.unstubAllGlobals();
  });

  it("OCR: same endpoint and language, async, returns a validated searchable PDF with a clear name", async () => {
    const out = await textPdf(["Scanned page"]);
    const m = mockFetch({
      "/v1/pdf/makesearchable": json({ jobId: "o1" }),
      "/v1/job/check": json({ status: "success", url: `${RESULT}/s.pdf` }),
      [`${RESULT}/s.pdf`]: bytes(out),
    });
    const r = await runOcr(IN, "Scan 2024.pdf", "deu");
    expect(r).toMatchObject({ filename: "Scan 2024-searchable.pdf", mimeType: "application/pdf", extension: "pdf" });
    expect((await PDFDocument.load(r.bytes)).getPageCount()).toBe(1);
    expect(m.starts("/v1/pdf/makesearchable")[0].body).toMatchObject({ url: IN, lang: "deu", async: true });
  });

  it("OCR: a non-PDF result is rejected (no garbage delivered, so the job is refunded)", async () => {
    mockFetch({ "/v1/pdf/makesearchable": json({ url: `${RESULT}/s.pdf` }), [`${RESULT}/s.pdf`]: bytes(new TextEncoder().encode("<html>error</html>")) });
    await expect(runOcr(IN, "a.pdf")).rejects.toMatchObject({ httpStatus: expect.any(Number) });
  });

  it("Protect: same endpoint and permissions; password sent only to PDF.co", async () => {
    const out = await textPdf(["Secret"]);
    const m = mockFetch({ "/v1/pdf/security/add": json({ url: `${RESULT}/p.pdf` }), [`${RESULT}/p.pdf`]: bytes(out) });
    const r = await protectPdf(IN, "Contract.pdf", "synthetic-pass-123");
    expect(r.filename).toBe("Contract-protected.pdf");
    expect(m.starts("/v1/pdf/security/add")[0].body).toMatchObject({
      url: IN, ownerPassword: "synthetic-pass-123", userPassword: "synthetic-pass-123", allowPrinting: true, allowCopying: false, allowModifying: false,
    });
  });

  it("Protect: PDF.co failure becomes a clear error (the runner then refunds)", async () => {
    mockFetch({ "/v1/pdf/security/add": json({ jobId: "p" }), "/v1/job/check": json({ status: "failed", message: "The file is damaged" }) });
    await expect(protectPdf(IN, "a.pdf", "synthetic-pass-123")).rejects.toMatchObject({ code: "pdfco_damaged_file", httpStatus: 400 });
  });
});
