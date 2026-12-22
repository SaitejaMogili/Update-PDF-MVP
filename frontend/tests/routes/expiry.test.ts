/**
 * Retention is enforced at the door (BUG-010): an expired upload can't be used
 * (410, nothing charged), and an expired output never gets a download link —
 * even if the cleanup job hasn't physically deleted it yet. Synthetic data only.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { balance, setBalance } from "../db/pglite-rpc";
import { createHarness, FILE_ID, post, seedPdf, USER_A, type Harness } from "./harness";
import { textPdf } from "../pdf-tools/fixtures";

const state = vi.hoisted(() => ({ user: null as null | { id: string }, service: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: state.user } }) } }),
}));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => state.service }));

const PAST = new Date(Date.now() - 60_000).toISOString();
const SOON = new Date(Date.now() + 10 * 60_000).toISOString();
const JOB_ID = "bbbbbbbb-0000-4000-8000-000000000001";
let h: Harness;

beforeAll(async () => { h = await createHarness(); });
beforeEach(async () => {
  state.user = { id: USER_A };
  state.service = h.service;
  h.tables.files = [];
  await setBalance(h.db, USER_A, 10);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("expired uploads can't be used (checked before charging)", () => {
  it("single-file tool → 410, not charged, no job", async () => {
    seedPdf(h, USER_A, FILE_ID, await textPdf(["One"]));
    h.tables.files[0].expires_at = PAST;
    const before = (await h.db.query(`select count(*)::int n from public.tool_jobs`)).rows[0];
    const res = await (await import("@/app/api/tools/rotate/route")).POST(post({ fileId: FILE_ID, angle: 90 }));
    expect(res.status).toBe(410);
    expect((await res.json()).error).toMatch(/expired/i);
    expect(await balance(h.db, USER_A)).toBe(10);
    expect((await h.db.query(`select count(*)::int n from public.tool_jobs`)).rows[0]).toEqual(before);
  });

  it("multi-file tool → 410 if any file expired", async () => {
    const second = "aaaaaaaa-0000-4000-8000-000000000002";
    seedPdf(h, USER_A, FILE_ID, await textPdf(["One"]));
    seedPdf(h, USER_A, second, await textPdf(["Two"]));
    h.tables.files[1].expires_at = PAST;
    const res = await (await import("@/app/api/tools/merge/route")).POST(post({ fileIds: [FILE_ID, second] }));
    expect(res.status).toBe(410);
    expect(await balance(h.db, USER_A)).toBe(10);
  });

  it("a file that is still within retention works normally", async () => {
    seedPdf(h, USER_A, FILE_ID, await textPdf(["One"]));
    h.tables.files[0].expires_at = SOON;
    const res = await (await import("@/app/api/tools/rotate/route")).POST(post({ fileId: FILE_ID, angle: 90 }));
    expect(res.status).toBe(202);
  });
});

describe("expired outputs never get a link", () => {
  /** Minimal service stub for the job routes (embedded files(...) select). */
  function jobService(expiresAt: string) {
    const signed: number[] = [];
    const svc = {
      signed,
      from: () => {
        const q = {
          select: () => q, eq: () => q,
          single: async () => ({
            data: { id: JOB_ID, status: "done", error_message: null, expires_at: null, output_file_id: "f1",
              files: { storage_path: `${USER_A}/${JOB_ID}.pdf`, size_bytes: 10, filename: "out.pdf", mime_type: "application/pdf", expires_at: expiresAt } },
            error: null,
          }),
        };
        return q;
      },
      rpc: async () => ({ data: null, error: null }),
      storage: { from: () => ({ createSignedUrl: async (_p: string, seconds: number) => { signed.push(seconds); return { data: { signedUrl: "https://storage.example/s" }, error: null }; } }) },
    };
    return svc;
  }
  const params = { params: Promise.resolve({ jobId: JOB_ID }) };

  it("job status: expired output → no downloadUrl, clear message, nothing signed", async () => {
    const svc = jobService(PAST);
    state.service = svc;
    const res = await (await import("@/app/api/jobs/[jobId]/route")).GET(new Request("http://x"), params);
    const json = await res.json();
    expect(json).toMatchObject({ status: "done", downloadUrl: null });
    expect(json.error).toMatch(/expired/i);
    expect(svc.signed).toEqual([]);
  });

  it("job status: live output → link valid only until the file expires (≤ 1 h)", async () => {
    const svc = jobService(SOON);
    state.service = svc;
    const json = await (await (await import("@/app/api/jobs/[jobId]/route")).GET(new Request("http://x"), params)).json();
    expect(json.downloadUrl).toBe("https://storage.example/s");
    expect(svc.signed[0]).toBeGreaterThan(500);
    expect(svc.signed[0]).toBeLessThanOrEqual(600);
  });

  it("download route: expired output → 410, nothing signed", async () => {
    const svc = jobService(PAST);
    state.service = svc;
    const res = await (await import("@/app/api/jobs/[jobId]/download/route")).GET(new Request("http://x"), params);
    expect(res.status).toBe(410);
    expect(svc.signed).toEqual([]);
  });

  it("download route: unauthenticated → 401", async () => {
    state.user = null;
    const res = await (await import("@/app/api/jobs/[jobId]/download/route")).GET(new Request("http://x"), params);
    expect(res.status).toBe(401);
  });
});
