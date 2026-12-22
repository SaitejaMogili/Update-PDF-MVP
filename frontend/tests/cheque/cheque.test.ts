/**
 * Cheque printing regression tests (BUG-002). Synthetic data only.
 *
 * Each PDF is checked three ways:
 *  1. pdf-lib can re-open it and the page is exactly 612 × 264 pt (8.5" × 3.667")
 *  2. pdf.js (the engine behind Firefox's PDF viewer) can open it and extract the text
 *  3. key fields appear in the extracted text
 * Set CHEQUE_SAMPLES_DIR=<folder> to also write every sample PDF for visual inspection.
 */
import { describe, it, expect } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PDFDocument } from "pdf-lib";
import { generateChequePdf, amountToWords, type ChequeParams } from "@/lib/tools/cheque";
import { DocumentInputError } from "@/lib/pdf/engine";
import { TEMPLATES } from "@/lib/templates/registry";
import { renderTemplate } from "@/lib/templates/renderer";

const SAMPLES = process.env.CHEQUE_SAMPLES_DIR;
if (SAMPLES) mkdirSync(SAMPLES, { recursive: true });

const require_ = createRequire(import.meta.url);
async function extractText(bytes: ArrayBuffer): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(require_.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs")).href;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes.slice(0)), useSystemFonts: false }).promise;
  const page = await doc.getPage(1);
  const content = await page.getTextContent();
  return content.items.map((i) => ("str" in i ? i.str : "")).join(" ");
}

const BASE: ChequeParams = {
  payee: "Acme Supplies LLC",
  amountCents: 482_050,
  date: "2026-12-22",
  chequeNumber: "1042",
  memo: "Invoice INV-2026-001",
  bankName: "Sample Test Bank",
  bankAddress: "100 Example Street, Testville",
  routingNumber: "011000015",
  accountNumber: "000123456789",
};

async function render(name: string, params: ChequeParams) {
  const bytes = await generateChequePdf(params);
  if (SAMPLES) writeFileSync(path.join(SAMPLES, `${name}.pdf`), Buffer.from(bytes));
  const doc = await PDFDocument.load(bytes);
  const { width, height } = doc.getPage(0).getSize();
  return { bytes, width, height, pages: doc.getPageCount(), text: await extractText(bytes) };
}

describe("amountToWords (shared by PDF and browser preview)", () => {
  it.each([
    [1, "Zero and 01/100"],
    [100, "One and 00/100"],
    [482_050, "Four Thousand Eight Hundred Twenty and 50/100"],
    [100_000_500, "One Million Five and 00/100"],              // old server copy produced "One Million  Thousand Five"
    [123_456_789, "One Million Two Hundred Thirty Four Thousand Five Hundred Sixty Seven and 89/100"],
    [9_999_999_999, "Ninety Nine Million Nine Hundred Ninety Nine Thousand Nine Hundred Ninety Nine and 99/100"],
  ])("%i cents → %s", (cents, words) => {
    expect(amountToWords(cents)).toBe(words);
  });
});

describe("cheque PDF — BUG-002 regression", () => {
  it("renders the standard US cheque (used to crash on the MICR symbol)", async () => {
    const r = await render("01-us-standard", BASE);
    expect(r.pages).toBe(1);
    expect([r.width, r.height]).toEqual([612, 264]);
    expect(r.text).toContain("Acme Supplies LLC");
    expect(r.text).toContain("$ 4,820.50");
    expect(r.text).toContain("FOUR THOUSAND EIGHT HUNDRED TWENTY AND 50/100 DOLLARS");
    expect(r.text).toContain("12/22/2026");
    expect(r.text).toContain("No. 1042");
    expect(r.text).toContain("011000015");
    expect(r.text).toContain("000123456789");
  });

  it("renders with only the required fields (empty MICR placeholders)", async () => {
    const r = await render("02-minimal", { payee: "Test Payee", amountCents: 1000, date: "2026-01-05" });
    expect(r.text).toContain("Test Payee");
    expect(r.text).toContain("YOUR BANK NAME");
    expect(r.text).toContain("000000000");
  });

  it.each([
    ["USD", "$ 1,234.56", "DOLLARS", "12/22/2026"],
    ["CAD", "$ 1,234.56", "DOLLARS", "12/22/2026"],
    ["AUD", "$ 1,234.56", "DOLLARS", "22/12/2026"],
    ["EUR", "€ 1,234.56", "EUROS", "22/12/2026"],
    ["GBP", "£ 1,234.56", "POUNDS", "22/12/2026"],
    ["INR", "₹ 1,234.56", "RUPEES ONLY", "22/12/2026"],
  ] as const)("currency %s → %s, %s, date %s", async (currency, amount, unit, date) => {
    const r = await render(`03-currency-${currency}`, { ...BASE, currency, amountCents: 123_456 });
    expect(r.text).toContain(amount);
    expect(r.text).toContain(unit);
    expect(r.text).toContain(date);
  });

  it("uses Indian digit grouping for INR (12,34,567.00)", async () => {
    const r = await render("04-inr-grouping", { ...BASE, currency: "INR", amountCents: 123_456_700 });
    expect(r.text).toContain("₹ 12,34,567.00");
  });

  it("prints accented and Cyrillic payee names", async () => {
    const r = await render("05-unicode-payee", { ...BASE, payee: "José Müller-Ødegaard / Владимир Петров" });
    expect(r.text).toContain("José Müller-Ødegaard / Владимир Петров");
  });

  it("shrinks a 120-character payee (the API maximum) to fit instead of overflowing", async () => {
    const payee = "Very Long Company Name Holdings International Private Limited Trading As Something Even Longer Ltd Branch 12";
    expect(payee.length).toBeGreaterThan(100);
    const r = await render("06-long-payee", { ...BASE, payee });
    expect(r.text).toContain(payee);
  });

  it("wraps the largest amount in words onto two lines — never truncates it", async () => {
    const r = await render("07-max-amount", { ...BASE, amountCents: 9_999_999_999 });
    const words = "NINETY NINE MILLION NINE HUNDRED NINETY NINE THOUSAND NINE HUNDRED NINETY NINE AND 99/100 DOLLARS";
    for (const w of words.split(" ")) expect(r.text).toContain(w);
    expect(r.text).toContain("$ 99,999,999.99");
  });

  it("fits long memo, bank name and bank address", async () => {
    const r = await render("08-long-text", {
      ...BASE,
      memo: "Payment for services rendered in November and December 2026 ref 0042",
      bankName: "The Extremely Long Name Of A Regional Cooperative Bank Limited",
      bankAddress: "Unit 42, Seventh Floor, Some Very Long Business Park Road, Industrial Area, Testville 00000",
    });
    expect(r.text).toContain("Payment for services rendered");
    expect(r.text).toContain("THE EXTREMELY LONG NAME");
  });

  it("embeds a PNG signature", async () => {
    // 1×1 black PNG (synthetic)
    const sig = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    const r = await render("09-signature", { ...BASE, signatureBase64: sig, signatureMimeType: "image/png" });
    expect(r.pages).toBe(1);
  });

  it("the cheque template renders through the same generator", async () => {
    const t = TEMPLATES.find((x) => x.slug === "cheque")!;
    const bytes = await renderTemplate(t, { payee: "Template Payee", amountNumeric: "250.75", date: "2026-12-22", accountHolder: "Test Holder" });
    if (SAMPLES) writeFileSync(path.join(SAMPLES, "10-template.pdf"), Buffer.from(bytes));
    const text = await extractText(bytes);
    expect(text).toContain("Template Payee");
    expect(text).toContain("$ 250.75");
  });
});

describe("cheque input errors are clear (route returns 400 and refunds)", () => {
  const bad: Array<[string, Partial<ChequeParams>, RegExp]> = [
    ["Telugu payee", { payee: "రమేష్ కుమార్" }, /Payee contains characters that can't be printed yet/],
    ["Devanagari memo", { memo: "किराया" }, /Memo contains characters/],
    ["multi-line memo", { memo: "line one\nline two" }, /single line/],
    ["empty payee", { payee: "   " }, /Payee is required/],
    ["zero amount", { amountCents: 0 }, /Amount must be/],
    ["fractional cents", { amountCents: 10.5 }, /Amount must be/],
    ["amount too large", { amountCents: 10_000_000_000 }, /Amount must be/],
    ["impossible date", { date: "2026-02-30" }, /valid calendar date/],
    ["wrong date format", { date: "22/12/2026" }, /YYYY-MM-DD/],
    ["letters in routing number", { routingNumber: "01100A015" }, /Routing number may contain only digits/],
    ["payee too long even at minimum size", { payee: "W".repeat(300) }, /Payee is too long/],
    ["corrupt signature", { signatureBase64: "bm90IGFuIGltYWdl", signatureMimeType: "image/png" }, /Signature image could not be read/],
    ["unknown currency", { currency: "JPY" as never }, /Unsupported currency/],
  ];
  it.each(bad)("%s", async (_name, patch, msg) => {
    const err = await generateChequePdf({ ...BASE, ...patch }).then(() => null, (e) => e);
    expect(err).toBeInstanceOf(DocumentInputError); // ChequeInputError or a shared engine error
    expect(err.message).toMatch(msg);
  });
});
