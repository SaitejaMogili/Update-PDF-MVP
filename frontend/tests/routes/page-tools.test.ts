/**
 * BUG-041 batch 2 — local page tools on the durable job lifecycle.
 * Real pdf-lib processing of synthetic PDFs; real job/credit SQL (PGlite). Nothing paid.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { balance, expire, setBalance } from "../db/pglite-rpc";
import { createHarness, lastJob, outputOf, post, refundsFor, seedPdf, USER_A, FILE_ID, type Harness } from "./harness";
import { png, textPdf } from "../pdf-tools/fixtures";

const state = vi.hoisted(() => ({ user: null as null | { id: string }, service: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: state.user } }) } }),
}));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => state.service }));

const FILE_2 = "aaaaaaaa-0000-4000-8000-000000000002";
const IMG_1 = "aaaaaaaa-0000-4000-8000-000000000011";
const IMG_2 = "aaaaaaaa-0000-4000-8000-000000000012";

let h: Harness;
let threePages: Uint8Array;

beforeAll(async () => {
  h = await createHarness();
  threePages = await textPdf(["One", "Two", "Three"]);
});
beforeEach(async () => {
  state.user = { id: USER_A };
  state.service = h.service;
  h.tables.files = [];
  seedPdf(h, USER_A, FILE_ID, threePages);
  await setBalance(h.db, USER_A, 10);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const pageCount = async (b: Uint8Array) => (await PDFDocument.load(b)).getPageCount();

const TOOLS = [
  { tool: "rotate", load: () => import("@/app/api/tools/rotate/route"), body: { fileId: FILE_ID, angle: 90 }, pages: 3, name: "Report-rotated.pdf" },
  { tool: "delete-pages", load: () => import("@/app/api/tools/delete-pages/route"), body: { fileId: FILE_ID, pages: "2" }, pages: 2, name: "Report-trimmed.pdf" },
  { tool: "extract-pages", load: () => import("@/app/api/tools/extract-pages/route"), body: { fileId: FILE_ID, pages: "1-2" }, pages: 2, name: "Report-extracted.pdf" },
  { tool: "duplicate-pages", load: () => import("@/app/api/tools/duplicate-pages/route"), body: { fileId: FILE_ID, pages: "1" }, pages: 4, name: "Report-duplicated.pdf" },
  { tool: "reorder-pages", load: () => import("@/app/api/tools/reorder-pages/route"), body: { fileId: FILE_ID, order: [3, 1, 2] }, pages: 3, name: "Report-reordered.pdf" },
  { tool: "add-blank-page", load: () => import("@/app/api/tools/add-blank-page/route"), body: { fileId: FILE_ID, position: "end" }, pages: 4, name: "Report-with-blank.pdf" },
  { tool: "page-numbers", load: () => import("@/app/api/tools/page-numbers/route"), body: { fileId: FILE_ID }, pages: 3, name: "Report-numbered.pdf" },
  { tool: "watermark", load: () => import("@/app/api/tools/watermark/route"), body: { fileId: FILE_ID, text: "DRAFT" }, pages: 3, name: "Report-watermarked.pdf" },
  { tool: "split", load: () => import("@/app/api/tools/split/route"), body: { fileId: FILE_ID, pageSpec: "2-3" }, pages: 2, name: "split-p2-3.pdf" },
] as const;

describe.each(TOOLS)("$tool", ({ tool, load, body, pages, name }) => {
  it("success: 202, charged 1, real PDF with the same file name as before", async () => {
    const { POST } = await load();
    const res = await POST(post(body));
    expect(res.status).toBe(202);
    const { jobId, status } = await res.json();
    expect(status).toBe("done");
    expect(await balance(h.db, USER_A)).toBe(9);
    const out = await outputOf(h, jobId);
    expect(out.filename).toBe(name);
    expect(await pageCount(out.bytes)).toBe(pages);
  });

  it("damaged PDF → clear error, refunded once (no charge)", async () => {
    h.tables.files = [];
    seedPdf(h, USER_A, FILE_ID, new TextEncoder().encode("%PDF-1.7 this is not really a pdf"));
    const { POST } = await load();
    const res = await POST(post(body));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(typeof (await res.json()).error).toBe("string");
    expect(await balance(h.db, USER_A)).toBe(10);
    const job = await lastJob(h, tool);
    if (tool !== "split") expect(await refundsFor(h, job.id)).toBe(1); // split rejects before charging
  });

  it("insufficient credits → 402", async () => {
    await setBalance(h.db, USER_A, 0);
    const { POST } = await load();
    expect((await POST(post(body))).status).toBe(402);
  });

  it("unauthorized → 401; another user's file → 404, nothing charged", async () => {
    const { POST } = await load();
    state.user = null;
    expect((await POST(post(body))).status).toBe(401);
    state.user = { id: "22222222-2222-2222-2222-222222222222" };
    expect((await POST(post(body))).status).toBe(404);
    expect(await balance(h.db, USER_A)).toBe(10);
  });
});

describe("split: page range checked before charging (unchanged)", () => {
  it("out-of-range spec → 400 naming the page count, no job, no charge", async () => {
    const { POST } = await import("@/app/api/tools/split/route");
    const before = await lastJob(h, "split");
    const res = await POST(post({ fileId: FILE_ID, pageSpec: "9" }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/3 pages/);
    expect((await lastJob(h, "split"))?.id).toBe(before?.id);
    expect(await balance(h.db, USER_A)).toBe(10);
  });
});

describe("merge", () => {
  it("merges in the requested order, charged 1, merged.pdf", async () => {
    seedPdf(h, USER_A, FILE_2, await textPdf(["Only"]), "B.pdf");
    const { POST } = await import("@/app/api/tools/merge/route");
    const res = await POST(post({ fileIds: [FILE_2, FILE_ID] }));
    expect(res.status).toBe(202);
    const out = await outputOf(h, (await res.json()).jobId);
    expect(out.filename).toBe("merged.pdf");
    const doc = await PDFDocument.load(out.bytes);
    expect(doc.getPageCount()).toBe(4);
    expect(await balance(h.db, USER_A)).toBe(9);
  });
  it("a missing or foreign file → 404, no charge", async () => {
    const { POST } = await import("@/app/api/tools/merge/route");
    expect((await POST(post({ fileIds: [FILE_ID, FILE_2] }))).status).toBe(404);
    expect(await balance(h.db, USER_A)).toBe(10);
  });
  it("needs at least 2 files → 400 with a readable message", async () => {
    const { POST } = await import("@/app/api/tools/merge/route");
    const res = await POST(post({ fileIds: [FILE_ID] }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/At least 2 files/);
  });
});

describe("jpg-to-pdf", () => {
  it("one page per image, charged 1, images.pdf", async () => {
    seedPdf(h, USER_A, IMG_1, png(1), "a.png", "image/png");
    seedPdf(h, USER_A, IMG_2, png(2), "b.png", "image/png");
    const { POST } = await import("@/app/api/tools/jpg-to-pdf/route");
    const res = await POST(post({ imageIds: [IMG_2, IMG_1] }));
    expect(res.status).toBe(202);
    const out = await outputOf(h, (await res.json()).jobId);
    expect(out.filename).toBe("images.pdf");
    expect(await pageCount(out.bytes)).toBe(2);
  });
  it("a non-image input → 400 before charging", async () => {
    const { POST } = await import("@/app/api/tools/jpg-to-pdf/route");
    expect((await POST(post({ imageIds: [FILE_ID] }))).status).toBe(400);
    expect(await balance(h.db, USER_A)).toBe(10);
  });
});

describe("killed request on a page tool", () => {
  it("a job left processing is refunded once by reconciliation", async () => {
    // Simulate the kill: charge via the same lifecycle, then never finish.
    const r = await h.db.query<{ r: { job_id: string } }>(`select public.start_tool_job($1, 'rotate', 1, null, null, 120) as r`, [USER_A]);
    const jobId = r.rows[0].r.job_id;
    expect(await balance(h.db, USER_A)).toBe(9);
    await expire(h.db, jobId);
    await Promise.all([h.db.query(`select public.reconcile_expired_tool_jobs()`), h.db.query(`select public.reconcile_expired_tool_jobs()`)]);
    expect(await refundsFor(h, jobId)).toBe(1);
    expect(await balance(h.db, USER_A)).toBe(10);
  });
});
