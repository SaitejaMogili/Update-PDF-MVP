/**
 * BUG-041 batch 3 — cheque, invoice, invoice-from-draft and template render on the
 * durable job lifecycle. Real PDF generators (synthetic values); real job/credit SQL.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { balance, setBalance } from "../db/pglite-rpc";
import { createHarness, lastJob, post, refundsFor, USER_A, type Harness } from "./harness";

const state = vi.hoisted(() => ({ user: null as null | { id: string }, service: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: state.user } }) } }),
}));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => state.service }));

const INVOICE_ID = "eeeeeeee-0000-4000-8000-000000000001";
let h: Harness;

const cheque = { payee: "Jane Example", amountCents: 12345, date: "2026-12-22", chequeNumber: "1001", accountNumber: "000123456789", routingNumber: "011000015" };
const invoice = {
  invoiceNumber: "INV-1", invoiceDate: "2026-12-22", fromName: "Acme Synthetic LLC", toName: "Client Co",
  lineItems: [{ description: "Design", quantity: 2, unitPriceCents: 5000 }], taxRateBps: 1000,
};
const planner = {
  plannerDate: "2026-12-22",
  topPriorities: [{ priority: "Ship" }], schedule: [{ time: "9:00 AM", task: "Stand-up" }], notes: "n", gratitude: "g",
};

const ROUTES = [
  { name: "cheque", tool: "cheque", cost: 1, call: async () => (await import("@/app/api/tools/cheque/route")).POST(post(cheque)),
    bad: async () => (await import("@/app/api/tools/cheque/route")).POST(post({ ...cheque, date: "2026-02-30" })),
    history: () => h.tables.cheques ?? [], filename: "cheque-jane-example-2026-12-22.pdf" },
  { name: "invoice", tool: "invoice", cost: 1, call: async () => (await import("@/app/api/tools/invoice/route")).POST(post(invoice)),
    bad: async () => (await import("@/app/api/tools/invoice/route")).POST(post({ ...invoice, invoiceDate: "2026-02-30" })),
    history: () => h.tables.invoices ?? [], filename: "invoice-INV-1-2026-12-22.pdf" },
  { name: "invoice from draft", tool: "invoice",  cost: 1,
    call: async () => (await import("@/app/api/invoices/[id]/generate/route")).POST(post({}), { params: Promise.resolve({ id: INVOICE_ID }) }),
    bad: async () => {
      h.tables.invoices[0].invoice_date = "2026-02-30";
      return (await import("@/app/api/invoices/[id]/generate/route")).POST(post({}), { params: Promise.resolve({ id: INVOICE_ID }) });
    },
    history: () => (h.tables.invoices ?? []).filter((i) => i.status === "generated"), filename: "invoice-INV-7-2026-12-22.pdf" },
  { name: "template render", tool: "template-daily-planner", cost: 1,
    call: async () => (await import("@/app/api/templates/[slug]/render/route")).POST(post({ values: planner }), { params: Promise.resolve({ slug: "daily-planner" }) }),
    bad: async () => (await import("@/app/api/templates/[slug]/render/route")).POST(post({ values: { ...planner, notes: "\u{13000}\u{13001} hieroglyphs" } }), { params: Promise.resolve({ slug: "daily-planner" }) }),
    history: () => [] as unknown[], filename: /^daily-planner-\d+\.pdf$/ },
] as const;

beforeAll(async () => { h = await createHarness(); });
beforeEach(async () => {
  state.user = { id: USER_A };
  state.service = h.service;
  h.tables.files = [];
  h.tables.cheques = [];
  for (const k of Object.keys(h.storage)) if (k.startsWith("outputs/")) delete h.storage[k];
  h.tables.invoices = [{
    id: INVOICE_ID, user_id: USER_A, status: "draft", invoice_number: "INV-7", invoice_date: "2026-12-22",
    from_name: "Acme Synthetic LLC", to_name: "Client Co", line_items: invoice.lineItems, tax_rate_bps: 0, currency: "USD",
  }];
  await setBalance(h.db, USER_A, 10);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe.each(ROUTES)("$name", ({ tool, cost, call, bad, history, filename }) => {
  it("success: charged once, job done, same response (downloadUrl + filename), history recorded", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.downloadUrl).toMatch(/^https:\/\//);
    if (typeof filename === "string") expect(json.filename).toBe(filename);
    else expect(json.filename).toMatch(filename);
    expect(await balance(h.db, USER_A)).toBe(10 - cost);
    const job = await lastJob(h, tool);
    expect(job).toMatchObject({ status: "done", refunded_at: null });
    const out = h.tables.files.find((f) => f.filename === json.filename)!;
    expect((await PDFDocument.load(h.storage[`outputs/${out.storage_path}`])).getPageCount()).toBeGreaterThan(0);
    if (tool !== "template-daily-planner") expect(history().length).toBeGreaterThan(0);
  });

  it("user-fixable input problem → 400 with the engine's message, refunded once, no history row", async () => {
    const before = history().length;
    const res = await bad();
    expect(res.status).toBe(400);
    expect(typeof (await res.json()).error).toBe("string");
    const job = await lastJob(h, tool);
    expect(job.status).toBe("failed");
    expect(await refundsFor(h, job.id)).toBe(1);
    expect(await balance(h.db, USER_A)).toBe(10);
    expect(history().length).toBe(before);
  });

  it("storage failure → 500, refunded, nothing left behind", async () => {
    h.failInsert.add("files");
    const res = await call();
    expect(res.status).toBe(500);
    expect(await balance(h.db, USER_A)).toBe(10);
    expect(Object.keys(h.storage).filter((k) => k.startsWith("outputs/"))).toHaveLength(0);
  });

  it("insufficient credits → 402; unauthorized → 401", async () => {
    await setBalance(h.db, USER_A, 0);
    expect((await call()).status).toBe(402);
    state.user = null;
    expect((await call()).status).toBe(401);
  });
});

describe("privacy", () => {
  it("cheque account/routing numbers are never stored on the job row", async () => {
    await (await import("@/app/api/tools/cheque/route")).POST(post(cheque));
    const r = await h.db.query(`select params::text as p from public.tool_jobs where tool_slug = 'cheque'`);
    expect(JSON.stringify(r.rows)).not.toMatch(/000123456789|011000015/);
  });
});
