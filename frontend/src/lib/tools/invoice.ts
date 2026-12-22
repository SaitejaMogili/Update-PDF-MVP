import "server-only";
import { rgb, grayscale, type PDFFont, type PDFPage, type Color } from "pdf-lib";
import {
  createDocument, saveDocument, drawFooters, Flow, DocumentInputError,
  normalizeText, assertPrintable, fitFontSize, wrapLines,
  formatMoney, formatDate, dateOrderFor,
} from "@/lib/pdf/engine";

export interface LineItem {
  description: string;
  quantity: number;
  unitPriceCents: number;
}

export interface InvoiceParams {
  invoiceNumber: string;
  invoiceDate: string; // YYYY-MM-DD
  dueDate?: string;
  fromName: string;
  fromAddress?: string;
  fromEmail?: string;
  fromPhone?: string;
  toName: string;
  toAddress?: string;
  toEmail?: string;
  lineItems: LineItem[];
  taxRateBps: number; // basis points: 1000 = 10%
  notes?: string;
  currency: string;
  logoBase64?: string;
  logoMimeType?: "image/png" | "image/jpeg";
}

/** Totals in cents, rounded per line then per invoice (same rule the app always used). */
export function invoiceTotals(items: LineItem[], taxRateBps: number) {
  const subtotalCents = items.reduce((s, i) => s + Math.round(i.quantity * i.unitPriceCents), 0);
  const taxCents = Math.round(subtotalCents * taxRateBps / 10_000);
  return { subtotalCents, taxCents, totalCents: subtotalCents + taxCents };
}

function formatQty(q: number): string {
  return Number.isInteger(q) ? q.toLocaleString("en-US") : q.toLocaleString("en-US", { maximumFractionDigits: 3 });
}

function formatRate(bps: number): string {
  return `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
}

function validate(p: InvoiceParams) {
  if (!normalizeText(p.fromName).trim()) throw new DocumentInputError("Your name / company is required");
  if (!normalizeText(p.toName).trim()) throw new DocumentInputError("Client name is required");
  if (!/^[A-Z]{3}$/.test(p.currency ?? "")) throw new DocumentInputError("Currency must be a 3-letter code such as USD or INR");
  if (!Array.isArray(p.lineItems) || p.lineItems.length === 0) throw new DocumentInputError("Add at least one line item");
  if (p.lineItems.length > 100) throw new DocumentInputError("An invoice can have at most 100 line items");
  p.lineItems.forEach((item, i) => {
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) throw new DocumentInputError(`Line ${i + 1}: quantity must be greater than 0`);
    if (!Number.isInteger(item.unitPriceCents) || item.unitPriceCents < 0) throw new DocumentInputError(`Line ${i + 1}: unit price must be 0 or more`);
  });
  if (!Number.isInteger(p.taxRateBps) || p.taxRateBps < 0 || p.taxRateBps > 10_000) {
    throw new DocumentInputError("Tax rate must be between 0% and 100%");
  }
}

export async function generateInvoicePdf(p: InvoiceParams): Promise<ArrayBuffer> {
  validate(p);
  const { subtotalCents, taxCents, totalCents } = invoiceTotals(p.lineItems, p.taxRateBps);
  const money = (c: number) => formatMoney(c, p.currency);
  const order = dateOrderFor(p.currency);

  const { doc, fonts } = await createDocument(`Invoice ${normalizeText(p.invoiceNumber)}`);
  const { regular: reg, bold } = fonts;

  // Check every text field up front so the user gets one clear error.
  const text = (value: string | undefined, label: string) => {
    const t = normalizeText(value).trim();
    if (t) assertPrintable(bold, t, label);
    return t;
  };
  const fromName = text(p.fromName, "Your name / company");
  const fromAddress = text(p.fromAddress, "Your address");
  const fromEmail = text(p.fromEmail, "Your email");
  const fromPhone = text(p.fromPhone, "Your phone");
  const toName = text(p.toName, "Client name");
  const toAddress = text(p.toAddress, "Client address");
  const toEmail = text(p.toEmail, "Client email");
  const invoiceNumber = text(p.invoiceNumber, "Invoice number");
  const notes = text(p.notes, "Notes");
  const items = p.lineItems.map((item, i) => ({ ...item, description: text(item.description, `Line ${i + 1} description`) }));
  const invoiceDate = formatDate(p.invoiceDate, order, "Invoice date");
  const dueDate = p.dueDate ? formatDate(p.dueDate, order, "Due date") : "";

  const W = 595; // A4
  const H = 842;
  const M = 45;
  const FOOTER_TOP = 60;
  const RED = rgb(0.86, 0.15, 0.15);
  const INK = rgb(0.04, 0.04, 0.10);
  const MUTED = grayscale(0.50);
  const LINE = grayscale(0.82);
  const WHITE = rgb(1, 1, 1);

  const page = doc.addPage([W, H]);
  const hasLogo = Boolean(p.logoBase64 && p.logoMimeType);

  /** Bold name in the accent bar: shrink to fit, then wrap to 2 lines. */
  const drawBarName = (pg: PDFPage, x: number, yMid: number, maxW: number, max: number) => {
    const upper = fromName.toUpperCase();
    const size = fitFontSize(bold, upper, maxW, max, 8);
    if (size) {
      pg.drawText(upper, { x, y: yMid - size * 0.35, size, font: bold, color: WHITE });
      return;
    }
    const lines = wrapLines(bold, upper, 7.5, maxW);
    if (lines.length > 2) throw new DocumentInputError("Your name / company is too long to fit — please shorten it");
    lines.forEach((l, i) => pg.drawText(l, { x, y: yMid + (lines.length === 2 ? 2 : -3) - i * 9.5, size: 7.5, font: bold, color: WHITE }));
  };

  // ── Header (logo or plain accent bar) ────────────────────────
  let headerH: number;
  if (hasLogo) {
    const WHITE_H = 80;
    const BAR_H = 30;
    let logoImage;
    try {
      const logoBytes = Buffer.from(p.logoBase64!, "base64");
      logoImage = p.logoMimeType === "image/png" ? await doc.embedPng(logoBytes) : await doc.embedJpg(logoBytes);
    } catch {
      throw new DocumentInputError("Logo image could not be read — upload a PNG or JPEG");
    }
    const scale = Math.min(200 / logoImage.width, 60 / logoImage.height, 1);
    const lW = logoImage.width * scale;
    const lH = logoImage.height * scale;
    page.drawImage(logoImage, { x: M, y: H - WHITE_H + (WHITE_H - lH) / 2, width: lW, height: lH });
    page.drawText("INVOICE", {
      x: W - M - bold.widthOfTextAtSize("INVOICE", 22), y: H - WHITE_H + (WHITE_H - 22) / 2 + 4,
      size: 22, font: bold, color: RED,
    });
    page.drawRectangle({ x: 0, y: H - WHITE_H - BAR_H, width: W, height: BAR_H, color: RED });
    drawBarName(page, M, H - WHITE_H - BAR_H / 2, W - M * 2, 10);
    headerH = WHITE_H + BAR_H;
  } else {
    page.drawRectangle({ x: 0, y: H - 56, width: W, height: 56, color: RED });
    const invW = bold.widthOfTextAtSize("INVOICE", 20);
    page.drawText("INVOICE", { x: W - M - invW, y: H - 38, size: 20, font: bold, color: WHITE });
    drawBarName(page, M, H - 30, W - M * 2 - invW - 20, 14);
    headerH = 56;
  }

  // ── From details (left) and invoice meta (right) ─────────────
  const metaX = W - M - 170;
  const fromW = metaX - M - 20;
  let fromY = H - headerH - 20;
  for (const block of [fromAddress, fromEmail, fromPhone]) {
    if (!block) continue;
    for (const line of wrapLines(reg, block, 8, fromW)) {
      if (line) page.drawText(line, { x: M, y: fromY, size: 8, font: reg, color: MUTED });
      fromY -= 11;
    }
  }

  let metaY = H - headerH - 20;
  const metaRows: [string, string][] = [["Invoice No.", invoiceNumber], ["Date", invoiceDate]];
  if (dueDate) metaRows.push(["Due Date", dueDate]);
  for (const [label, value] of metaRows) {
    page.drawText(label, { x: metaX, y: metaY, size: 8, font: reg, color: MUTED });
    const lines = wrapLines(bold, value, 8, 100);
    lines.forEach((l, i) => page.drawText(l, { x: metaX + 70, y: metaY - i * 10, size: 8, font: bold, color: INK }));
    metaY -= 4 + lines.length * 10;
  }

  const divY = Math.min(fromY, metaY) - 8;
  if (divY < FOOTER_TOP + 150) throw new DocumentInputError("Your address and contact details are too long to fit — please shorten them");
  page.drawLine({ start: { x: M, y: divY }, end: { x: W - M, y: divY }, thickness: 0.5, color: LINE });

  // ── Billed To ────────────────────────────────────────────────
  const flow = new Flow(doc, { size: [W, H], top: H - M, bottom: FOOTER_TOP }, page, divY - 12);
  flow.page.drawText("BILLED TO", { x: M, y: flow.y - 7, size: 7, font: bold, color: MUTED });
  flow.gap(13);
  flow.paragraph(toName, { font: bold, size: 10, color: INK, x: M, width: W * 0.6, lineHeight: 13, label: "Client name" });
  for (const [block, label] of [[toAddress, "Client address"], [toEmail, "Client email"]] as const) {
    flow.paragraph(block, { font: reg, size: 8, color: MUTED, x: M, width: W * 0.6, lineHeight: 11, label });
  }

  // ── Line items table ─────────────────────────────────────────
  const COL = {
    num: M + 6,
    desc: M + 28,
    descW: 250,
    qtyR: M + 330,   // right edges for numeric columns
    priceR: M + 420,
    amountR: W - M - 6,
  };
  const drawTableHeader = () => {
    flow.page.drawRectangle({ x: M, y: flow.y - 22, width: W - M * 2, height: 22, color: rgb(0.97, 0.97, 0.97) });
    const hy = flow.y - 14;
    flow.page.drawText("#", { x: COL.num, y: hy, size: 7, font: bold, color: MUTED });
    flow.page.drawText("DESCRIPTION", { x: COL.desc, y: hy, size: 7, font: bold, color: MUTED });
    for (const [label, right] of [["QTY", COL.qtyR], ["UNIT PRICE", COL.priceR], ["AMOUNT", COL.amountR]] as const) {
      flow.page.drawText(label, { x: right - bold.widthOfTextAtSize(label, 7), y: hy, size: 7, font: bold, color: MUTED });
    }
    flow.gap(22);
  };
  const drawRight = (pg: PDFPage, t: string, right: number, width: number, y: number, font: PDFFont, color: Color) => {
    const size = fitFontSize(font, t, width, 8, 5) ?? 5;
    pg.drawText(t, { x: right - font.widthOfTextAtSize(t, size), y, size, font, color });
  };

  flow.gap(14);
  flow.ensure(22 + 24);
  drawTableHeader();
  flow.opts.onNewPage = () => drawTableHeader();

  items.forEach((item, i) => {
    const rowTotal = Math.round(item.quantity * item.unitPriceCents);
    const descLines = wrapLines(reg, item.description, 8, COL.descW);
    const rowH = Math.max(22, 11 + descLines.length * 10.5);
    flow.ensure(rowH);
    const top = flow.y;
    if (i % 2 === 1) flow.page.drawRectangle({ x: M, y: top - rowH, width: W - M * 2, height: rowH, color: rgb(0.985, 0.985, 0.985) });
    const textY = top - 13;
    flow.page.drawText(String(i + 1), { x: COL.num, y: textY, size: 8, font: reg, color: MUTED });
    descLines.forEach((l, li) => {
      if (l) flow.page.drawText(l, { x: COL.desc, y: textY - li * 10.5, size: 8, font: reg, color: INK });
    });
    drawRight(flow.page, formatQty(item.quantity), COL.qtyR, 40, textY, reg, INK);
    drawRight(flow.page, money(item.unitPriceCents), COL.priceR, 82, textY, reg, INK);
    drawRight(flow.page, money(rowTotal), COL.amountR, 96, textY, bold, INK);
    flow.page.drawLine({ start: { x: M, y: top - rowH }, end: { x: W - M, y: top - rowH }, thickness: 0.3, color: LINE });
    flow.gap(rowH);
  });
  flow.opts.onNewPage = undefined;

  // ── Totals (kept together on one page) ───────────────────────
  flow.gap(16);
  flow.ensure(24 * 3);
  const totalsX = W - M - 170;
  const totRows: [string, string, boolean][] = [
    ["Subtotal", money(subtotalCents), false],
    [`Tax (${formatRate(p.taxRateBps)})`, money(taxCents), false],
    ["TOTAL", money(totalCents), true],
  ];
  for (const [label, value, isTotal] of totRows) {
    const y = flow.y;
    if (isTotal) {
      flow.page.drawRectangle({ x: totalsX - 8, y: y - 19, width: W - M - totalsX + 8, height: 24, color: RED });
      flow.page.drawText(label, { x: totalsX, y: y - 10, size: 9, font: bold, color: WHITE });
      const size = fitFontSize(bold, value, W - M - totalsX - 50, 11, 6) ?? 6;
      flow.page.drawText(value, { x: W - M - 6 - bold.widthOfTextAtSize(value, size), y: y - 11, size, font: bold, color: WHITE });
    } else {
      flow.page.drawText(label, { x: totalsX, y: y - 10, size: 8, font: reg, color: MUTED });
      drawRight(flow.page, value, W - M - 6, W - M - totalsX - 70, y - 10, reg, INK);
    }
    flow.gap(24);
  }

  // ── Notes (full text, wrapped, continues onto new pages) ─────
  if (notes) {
    flow.gap(12);
    flow.ensure(40);
    flow.page.drawLine({ start: { x: M, y: flow.y }, end: { x: W - M, y: flow.y }, thickness: 0.5, color: LINE });
    flow.gap(14);
    flow.page.drawText("NOTES", { x: M, y: flow.y - 7, size: 7, font: bold, color: MUTED });
    flow.gap(14);
    flow.paragraph(notes, { font: reg, size: 8, color: INK, x: M, width: W - M * 2, lineHeight: 11.5, label: "Notes" });
  }

  drawFooters(doc, reg, { margin: M, y: 26, left: "Thank you for your business." });
  return saveDocument(doc);
}
