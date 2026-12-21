import "server-only";
import { PDFDocument, StandardFonts, rgb, grayscale, type PDFPage, type PDFFont, type Color } from "pdf-lib";
import { amountToWords } from "@/lib/tools/cheque-shared";
import { embedUnicodeFonts, unsupportedChars, fitFontSize, wrapText } from "@/lib/pdf/fonts";

// Single source of truth for amount-in-words (also used by the browser preview).
export { amountToWords };

export const CHEQUE_CURRENCIES = {
  USD: { symbol: "$", unit: "Dollars", dateOrder: "MDY" },
  CAD: { symbol: "$", unit: "Dollars", dateOrder: "MDY" },
  AUD: { symbol: "$", unit: "Dollars", dateOrder: "DMY" },
  EUR: { symbol: "€", unit: "Euros", dateOrder: "DMY" },
  GBP: { symbol: "£", unit: "Pounds", dateOrder: "DMY" },
  INR: { symbol: "₹", unit: "Rupees", dateOrder: "DMY" },
} as const;
export type ChequeCurrency = keyof typeof CHEQUE_CURRENCIES;

export interface ChequeParams {
  payee: string;
  amountCents: number;
  date: string; // YYYY-MM-DD
  currency?: ChequeCurrency; // default USD
  chequeNumber?: string;
  memo?: string;
  bankName?: string;
  bankAddress?: string;
  routingNumber?: string;
  accountNumber?: string;
  signatureBase64?: string; // raw base64, no data URL prefix
  signatureMimeType?: "image/png" | "image/jpeg";
}

/** Bad user input — the route turns this into a 400 with the message (and refunds credits). */
export class ChequeInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChequeInputError";
  }
}

export const MAX_CHEQUE_AMOUNT_CENTS = 9_999_999_999; // 99,999,999.99

// ── PDF generation ─────────────────────────────────────────────
//
// Layout: US-style business cheque, 8.5" × 3.667" (612 × 264 pt), printed at 100% scale.
// The MICR-style line is for layout only: it is NOT printed in E-13B magnetic ink and
// has not been validated against any bank's requirements.

export async function generateChequePdf(params: ChequeParams): Promise<ArrayBuffer> {
  const currency = params.currency ?? "USD";
  const cur = CHEQUE_CURRENCIES[currency];
  if (!cur) throw new ChequeInputError(`Unsupported currency: ${String(currency)}`);

  const payee = (params.payee ?? "").trim();
  if (!payee) throw new ChequeInputError("Payee is required");
  if (!Number.isInteger(params.amountCents) || params.amountCents < 1 || params.amountCents > MAX_CHEQUE_AMOUNT_CENTS) {
    throw new ChequeInputError("Amount must be between 0.01 and 99,999,999.99");
  }
  const dateValue = formatDate(params.date, cur.dateOrder);

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`Cheque — ${payee}`);
  pdfDoc.setProducer("UpdatePDF");
  pdfDoc.setCreator("UpdatePDF");

  const W = 612;
  const H = 264;
  const page = pdfDoc.addPage([W, H]);

  const { regular, bold } = await embedUnicodeFonts(pdfDoc);
  const mono = await pdfDoc.embedFont(StandardFonts.Courier); // digits only

  // Reject text the font can't draw, with a message the user can act on.
  const fields: Array<[string, string | undefined]> = [
    ["Payee", payee], ["Memo", params.memo], ["Bank name", params.bankName],
    ["Bank address", params.bankAddress], ["Cheque number", params.chequeNumber],
  ];
  for (const [label, value] of fields) {
    if (!value) continue;
    if (/[\r\n\t]/.test(value)) throw new ChequeInputError(`${label} must be a single line`);
    const missing = unsupportedChars(bold, value);
    if (missing.length) {
      throw new ChequeInputError(`${label} contains characters that can't be printed yet: ${missing.join(" ")}`);
    }
  }
  for (const [label, value] of [["Routing number", params.routingNumber], ["Account number", params.accountNumber]] as const) {
    if (value && !/^[0-9 -]*$/.test(value)) throw new ChequeInputError(`${label} may contain only digits, spaces and dashes`);
  }

  // Currency symbol: use the glyph if the font has it, otherwise the ISO code (e.g. "INR").
  const symbol = unsupportedChars(bold, cur.symbol).length ? currency : cur.symbol;

  const MARGIN = 18;
  const INK = rgb(0.04, 0.04, 0.12);
  const LIGHT = grayscale(0.55);
  const BLUE = rgb(0.09, 0.35, 0.92);
  const WHITE = rgb(1, 1, 1);

  // ── Border + accent bar ────────────────────────────────────
  page.drawRectangle({ x: 2, y: 2, width: W - 4, height: H - 4, borderColor: grayscale(0.75), borderWidth: 0.75 });
  page.drawRectangle({ x: 2, y: H - 22, width: W - 4, height: 20, color: BLUE });

  // ── Cheque number (top-right) ──────────────────────────────
  let chequeNumWidth = 0;
  if (params.chequeNumber) {
    const label = `No. ${params.chequeNumber}`;
    const size = fitFontSize(bold, label, 120, 8, 6) ?? 6;
    chequeNumWidth = bold.widthOfTextAtSize(label, size);
    page.drawText(label, { x: W - MARGIN - chequeNumWidth, y: H - 15, size, font: bold, color: WHITE });
  }

  // ── Bank name in accent bar (shrinks so it never runs into the cheque number) ──
  const bankLabel = (params.bankName || "YOUR BANK NAME").toUpperCase();
  drawFitted(page, bankLabel, bold, MARGIN, H - 16, W - MARGIN * 2 - chequeNumWidth - 12, 9, 6, WHITE, "Bank name");

  // ── Bank address ───────────────────────────────────────────
  if (params.bankAddress) {
    drawFitted(page, params.bankAddress, regular, MARGIN, H - 35, W - 150 - MARGIN, 7, 5, LIGHT, "Bank address");
  }

  // ── Date ──────────────────────────────────────────────────
  page.drawText("DATE", { x: W - 130, y: H - 34, size: 7, font: regular, color: LIGHT });
  page.drawText(dateValue, { x: W - 100, y: H - 34, size: 9, font: bold, color: INK });
  page.drawLine({ start: { x: W - 105, y: H - 37 }, end: { x: W - MARGIN, y: H - 37 }, thickness: 0.5, color: LIGHT });

  // ── Pay to the order of ────────────────────────────────────
  const PAY_Y = H - 65;
  page.drawText("PAY TO THE ORDER OF", { x: MARGIN, y: PAY_Y + 2, size: 7, font: regular, color: LIGHT });
  drawFitted(page, payee, bold, MARGIN, PAY_Y - 12, W - 110 - MARGIN - 8, 11, 6, INK, "Payee");
  page.drawLine({ start: { x: MARGIN, y: PAY_Y - 16 }, end: { x: W - 110, y: PAY_Y - 16 }, thickness: 0.5, color: LIGHT });

  // ── Amount box ────────────────────────────────────────────
  const amountNumber = (params.amountCents / 100).toLocaleString(currency === "INR" ? "en-IN" : "en-US", {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  });
  const amountStr = `${symbol} ${amountNumber}`;
  page.drawRectangle({ x: W - 105, y: PAY_Y - 20, width: 87, height: 22, borderColor: BLUE, borderWidth: 1 });
  drawFitted(page, amountStr, bold, W - 101, PAY_Y - 13, 79, 11, 6, INK, "Amount");

  // ── Amount in words — never truncated: shrink, then wrap to 2 lines, else reject ──
  const WORDS_Y = PAY_Y - 34;
  const WORDS_W = W - MARGIN * 2;
  // "…ONLY" is the Indian convention; US/other wording is unchanged.
  const amountWords = `${amountToWords(params.amountCents)} ${cur.unit}${currency === "INR" ? " only" : ""}`.toUpperCase();
  const oneLine = fitFontSize(bold, amountWords, WORDS_W, 9, 7.5);
  if (oneLine) {
    page.drawText(amountWords, { x: MARGIN, y: WORDS_Y, size: oneLine, font: bold, color: INK });
    page.drawLine({ start: { x: MARGIN, y: WORDS_Y - 4 }, end: { x: W - MARGIN, y: WORDS_Y - 4 }, thickness: 0.5, color: LIGHT });
  } else {
    const lines = wrapText(bold, amountWords, 8, WORDS_W, 2);
    if (!lines) throw new ChequeInputError("Amount in words is too long to print");
    lines.forEach((line, i) => {
      const y = WORDS_Y + 4 - i * 12;
      page.drawText(line, { x: MARGIN, y, size: 8, font: bold, color: INK });
      page.drawLine({ start: { x: MARGIN, y: y - 3 }, end: { x: W - MARGIN, y: y - 3 }, thickness: 0.5, color: LIGHT });
    });
  }

  // ── Signature area ────────────────────────────────────────
  const SIG_Y = 60;
  page.drawLine({ start: { x: W - 165, y: SIG_Y }, end: { x: W - MARGIN, y: SIG_Y }, thickness: 0.75, color: INK });
  page.drawText("AUTHORIZED SIGNATURE", {
    x: W - 165 + (148 - regular.widthOfTextAtSize("AUTHORIZED SIGNATURE", 6)) / 2,
    y: SIG_Y - 9, size: 6, font: regular, color: LIGHT,
  });

  if (params.signatureBase64) {
    try {
      const sigBytes = Buffer.from(params.signatureBase64, "base64");
      const sigImage = params.signatureMimeType === "image/png"
        ? await pdfDoc.embedPng(sigBytes)
        : await pdfDoc.embedJpg(sigBytes);
      const dims = sigImage.scale(1);
      const scale = Math.min(140 / dims.width, 36 / dims.height, 1);
      page.drawImage(sigImage, {
        x: W - MARGIN - dims.width * scale, y: SIG_Y + 2,
        width: dims.width * scale, height: dims.height * scale,
      });
    } catch {
      throw new ChequeInputError("Signature image could not be read — upload a PNG or JPEG");
    }
  }

  // ── Memo ──────────────────────────────────────────────────
  page.drawText("FOR", { x: MARGIN, y: SIG_Y + 4, size: 7, font: regular, color: LIGHT });
  if (params.memo) {
    drawFitted(page, params.memo, regular, MARGIN + 22, SIG_Y + 4, W - 185 - MARGIN - 26, 9, 6, INK, "Memo");
  }
  page.drawLine({ start: { x: MARGIN + 18, y: SIG_Y }, end: { x: W - 185, y: SIG_Y }, thickness: 0.5, color: LIGHT });

  // ── MICR-style line (layout only — not E-13B, not magnetic ink) ──
  const MICR_Y = 20;
  page.drawRectangle({ x: 2, y: MICR_Y - 4, width: W - 4, height: 22, color: grayscale(0.97) });
  const digits = (s: string | undefined, fallback: string) => (s ?? "").replace(/[^0-9]/g, "") || fallback;
  drawMicrLine(page, mono, MARGIN, MICR_Y + 2, 10, grayscale(0.25), [
    { sym: "transit" },
    { text: digits(params.routingNumber, "000000000") },
    { sym: "transit" },
    { gap: 1 },
    { text: digits(params.accountNumber, "0000000000") },
    { sym: "onus" },
    { gap: 1 },
    { text: digits(params.chequeNumber, "1").padStart(4, "0") },
  ]);

  const bytes = await pdfDoc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

// ── helpers ────────────────────────────────────────────────────

function drawFitted(
  page: PDFPage, text: string, font: PDFFont, x: number, y: number,
  maxWidth: number, max: number, min: number, color: Color, label: string
) {
  const size = fitFontSize(font, text, maxWidth, max, min);
  if (size === null) throw new ChequeInputError(`${label} is too long to fit on the cheque`);
  page.drawText(text, { x, y, size, font, color });
}

type MicrPart = { text: string } | { sym: "transit" | "onus" } | { gap: number };

/** Digits in Courier; transit/on-us symbols drawn as simple vector marks. */
function drawMicrLine(page: PDFPage, font: PDFFont, x: number, y: number, size: number, color: Color, parts: MicrPart[]) {
  const em = size;
  let cx = x;
  for (const part of parts) {
    if ("text" in part) {
      page.drawText(part.text, { x: cx, y, size, font, color });
      cx += font.widthOfTextAtSize(part.text, size);
    } else if ("gap" in part) {
      cx += em * part.gap;
    } else if (part.sym === "transit") {
      // tall bar + two small squares
      page.drawRectangle({ x: cx + em * 0.1, y, width: em * 0.14, height: em * 0.72, color });
      page.drawRectangle({ x: cx + em * 0.34, y: y + em * 0.46, width: em * 0.24, height: em * 0.24, color });
      page.drawRectangle({ x: cx + em * 0.34, y, width: em * 0.24, height: em * 0.24, color });
      cx += em * 0.7;
    } else {
      // on-us: two bars + small square
      page.drawRectangle({ x: cx + em * 0.08, y: y + em * 0.22, width: em * 0.14, height: em * 0.5, color });
      page.drawRectangle({ x: cx + em * 0.3, y: y + em * 0.22, width: em * 0.14, height: em * 0.5, color });
      page.drawRectangle({ x: cx + em * 0.08, y, width: em * 0.36, height: em * 0.14, color });
      cx += em * 0.6;
    }
  }
}

function formatDate(isoDate: string, order: "MDY" | "DMY"): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate ?? "");
  if (!m) throw new ChequeInputError("Date must be in YYYY-MM-DD format");
  const [, y, mo, d] = m;
  const dt = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  if (dt.getUTCFullYear() !== Number(y) || dt.getUTCMonth() !== Number(mo) - 1 || dt.getUTCDate() !== Number(d)) {
    throw new ChequeInputError("Date is not a valid calendar date");
  }
  return order === "MDY" ? `${mo}/${d}/${y}` : `${d}/${mo}/${y}`;
}
