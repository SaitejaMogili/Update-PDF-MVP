/**
 * Invoice regression tests (BUG-003 and related). Synthetic data only.
 * Set DOC_SAMPLES_DIR=<folder> to write every sample PDF for visual inspection.
 */
import { describe, it, expect } from "vitest";
import { generateInvoicePdf, invoiceTotals, type InvoiceParams } from "@/lib/tools/invoice";
import { DocumentInputError } from "@/lib/pdf/engine";
import { inspectPdf, writeSample } from "./helpers";

const BASE: InvoiceParams = {
  invoiceNumber: "INV-2026-0042",
  invoiceDate: "2026-12-22",
  dueDate: "2027-01-21",
  fromName: "Northwind Design Studio",
  fromAddress: "42 Example Avenue\nSuite 300\nTestville, TS 00000",
  fromEmail: "billing@example.com",
  fromPhone: "+1 555 0100",
  toName: "Contoso Holdings Ltd",
  toAddress: "7 Sample Road\nDemo City 12345",
  toEmail: "accounts@example.org",
  lineItems: [
    { description: "Brand identity design", quantity: 1, unitPriceCents: 250_000 },
    { description: "Website landing page (responsive)", quantity: 2, unitPriceCents: 120_050 },
    { description: "Hourly consulting", quantity: 7.5, unitPriceCents: 9_999 },
  ],
  taxRateBps: 1800,
  notes: "Payment due within 30 days.\nBank transfer details on request.",
  currency: "USD",
};

async function render(name: string, params: InvoiceParams) {
  const bytes = await generateInvoicePdf(params);
  writeSample("invoices", name, bytes);
  return inspectPdf(bytes);
}

describe("invoice totals", () => {
  it("rounds each line then tax (cents)", () => {
    // 250000 + 240100 + round(7.5*9999=74992.5 → 74993) = 565093; tax 18% = 101716.74 → 101717
    expect(invoiceTotals(BASE.lineItems, 1800)).toEqual({ subtotalCents: 565_093, taxCents: 101_717, totalCents: 666_810 });
  });
  it("handles zero tax and zero-price lines", () => {
    expect(invoiceTotals([{ description: "Free", quantity: 3, unitPriceCents: 0 }], 0)).toEqual({ subtotalCents: 0, taxCents: 0, totalCents: 0 });
  });
});

describe("invoice PDF — currencies (BUG-003)", () => {
  it.each([
    ["USD", "$5,650.93", "$1,017.17", "$6,668.10", "12/22/2026"],
    ["EUR", "€5,650.93", "€1,017.17", "€6,668.10", "22/12/2026"],
    ["GBP", "£5,650.93", "£1,017.17", "£6,668.10", "22/12/2026"],
    ["INR", "₹5,650.93", "₹1,017.17", "₹6,668.10", "22/12/2026"],
    ["CAD", "CA$5,650.93", "CA$1,017.17", "CA$6,668.10", "12/22/2026"],
    ["AUD", "A$5,650.93", "A$1,017.17", "A$6,668.10", "22/12/2026"],
  ])("%s invoice renders symbol, totals and date", async (currency, subtotal, tax, total, date) => {
    const r = await render(`invoice-${currency}`, { ...BASE, currency });
    expect(r.pages).toBe(1);
    expect([r.width, r.height]).toEqual([595, 842]);
    for (const s of [subtotal, tax, total, date, "Tax (18%)", "Contoso Holdings Ltd", "INV-2026-0042"]) expect(r.text).toContain(s);
  });

  it("INR uses Indian digit grouping for large amounts (lakh / crore)", async () => {
    const r = await render("invoice-INR-large", {
      ...BASE, currency: "INR", taxRateBps: 1800,
      lineItems: [{ description: "Annual enterprise licence", quantity: 3, unitPriceCents: 4_99_99_999_99 }],
    });
    // 3 × 4,99,99,999.99 = 14,99,99,999.97; tax 18% = 2,69,99,999.99 (rounded); total 17,69,99,999.96
    expect(r.text).toContain("₹4,99,99,999.99");
    expect(r.text).toContain("₹14,99,99,999.97");
    expect(r.text).toContain("₹2,69,99,999.99");
    expect(r.text).toContain("₹17,69,99,999.96");
  });

  it("unknown currency code falls back to the code", async () => {
    const r = await render("invoice-JPY-code", { ...BASE, currency: "JPY" });
    expect(r.text).toContain("JPY 5,650.93");
  });

  it("fractional tax rate is shown exactly (7.25%)", async () => {
    const r = await render("invoice-tax-725", { ...BASE, taxRateBps: 725 });
    expect(r.text).toContain("Tax (7.25%)");
  });
});

describe("invoice PDF — long text and pagination", () => {
  it("wraps long names, addresses and descriptions instead of truncating", async () => {
    const longDesc = "Discovery workshop, stakeholder interviews, competitive analysis, information architecture and two rounds of revisions for the customer portal";
    const r = await render("invoice-long-text", {
      ...BASE,
      fromName: "The Very Long Name Creative Consultancy and Digital Transformation Partners International LLP",
      toName: "Müller & Søn Internationale Handelsgesellschaft mit beschränkter Haftung — Zweigniederlassung Nord",
      toAddress: "Building 7, Floor 12, Some Extremely Long Industrial Estate Road Name, Near The Big Landmark, District Example, State 000000, Country",
      lineItems: [{ description: longDesc, quantity: 1, unitPriceCents: 1_000_000 }],
    });
    for (const word of ["portal", "Zweigniederlassung", "Country"]) expect(r.text).toContain(word);
    expect(r.text).not.toContain("…");
  });

  it("50 line items flow onto extra pages with the table header repeated and page numbers", async () => {
    const lineItems = Array.from({ length: 50 }, (_, i) => ({ description: `Item number ${i + 1}`, quantity: i + 1, unitPriceCents: 1_234 }));
    const r = await render("invoice-50-items", { ...BASE, lineItems, notes: "Line one\n\nLine three after a blank line" });
    expect(r.pages).toBeGreaterThan(1);
    expect(r.text).toContain("Item number 50");
    expect(r.text).toContain(`Page ${r.pages} of ${r.pages}`);
    expect(r.pageTexts[1]).toContain("DESCRIPTION"); // header repeated on the continuation page
    expect(r.pageTexts[1]).toContain("Item number 25");
    // Σ(1..50) × 12.34 = 1275 × 12.34 = 15,733.50; tax 18% = 2,832.03; total 18,565.53
    expect(r.text).toContain("$18,565.53");
  });

  it("prints the full 500-character notes (old code cut at 300)", async () => {
    const notes = "Note sentence. ".repeat(33) + "THE-END";
    const r = await render("invoice-long-notes", { ...BASE, notes });
    expect(r.text).toContain("THE-END");
  });

  it("special characters: quotes, dashes, accents, symbols", async () => {
    const r = await render("invoice-special-chars", {
      ...BASE,
      lineItems: [{ description: "“Café” design — 50% off & <tags> © ™ № naïve façade", quantity: 1, unitPriceCents: 100 }],
    });
    expect(r.text).toContain("“Café” design — 50% off & <tags> © ™ № naïve façade");
  });
});

describe("invoice input errors (route returns 400 + refund)", () => {
  it.each([
    ["Hindi client name", { toName: "राम कुमार" }, /Client name contains characters that can't be printed yet/],
    ["Telugu notes", { notes: "ధన్యవాదాలు" }, /Notes contains characters/],
    ["no line items", { lineItems: [] }, /at least one line item/],
    ["zero quantity", { lineItems: [{ description: "x", quantity: 0, unitPriceCents: 1 }] }, /quantity must be greater than 0/],
    ["bad date", { invoiceDate: "2026-13-01" }, /Invoice date is not a valid calendar date/],
    ["bad currency", { currency: "rupees" }, /3-letter code/],
    ["corrupt logo", { logoBase64: "bm90IGFuIGltYWdl", logoMimeType: "image/png" as const }, /Logo image could not be read/],
  ])("%s", async (_n, patch, msg) => {
    const err = await generateInvoicePdf({ ...BASE, ...patch } as InvoiceParams).then(() => null, (e) => e);
    expect(err).toBeInstanceOf(DocumentInputError);
    expect(err.message).toMatch(msg);
  });
});
