import "server-only";
import { rgb, grayscale, type PDFFont, type PDFPage, type Color } from "pdf-lib";
import { generateInvoicePdf } from "@/lib/tools/invoice";
import { generateChequePdf } from "@/lib/tools/cheque";
import { openai } from "@/lib/openai";
import {
  createDocument, saveDocument, drawFooters, Flow, DocumentInputError,
  normalizeText, assertPrintable, fitFontSize, wrapLines,
  formatMoney, formatDateLoose, dateOrderFor, MAX_FIELD_CHARS, type DocumentFonts,
} from "@/lib/pdf/engine";
import type { TemplateDefinition, TemplateField } from "./registry";

export type TemplateValues = Record<string, unknown>;

// ── Helpers ──────────────────────────────────────────────────────
function hexToRgb(hex: string) {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  return rgb(r, g, b);
}

/** Normalised, trimmed text for a template value ("" for empty). */
function str(value: unknown): string {
  return normalizeText(value).trim();
}

/** Array field as a list of records (anything else → []). */
function rows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((v) => v && typeof v === "object") as Record<string, unknown>[] : [];
}

/** Money amount from a free-form number field, in cents. */
function cents(value: unknown, label: string): number {
  const n = typeof value === "number" ? value : Number(String(value ?? "").replace(/,/g, "").trim() || "0");
  if (!Number.isFinite(n)) throw new DocumentInputError(`${label} must be a number`);
  return Math.round(n * 100);
}

/** Draw lines top-down starting at `y` (baseline of first line = y - size). Returns height used. */
function drawLines(page: PDFPage, lines: string[], x: number, y: number, size: number, lh: number, font: PDFFont, color: Color): number {
  lines.forEach((l, i) => {
    if (l) page.drawText(l, { x, y: y - size - i * lh, size, font, color });
  });
  return lines.length * lh;
}

/** Check + wrap a value for a fixed-width cell. */
function cell(font: PDFFont, value: string, size: number, width: number, label: string): string[] {
  if (!value) return [];
  if (value.length > MAX_FIELD_CHARS) throw new DocumentInputError(`${label} is too long — please shorten it`);
  assertPrintable(font, value, label);
  return wrapLines(font, value, size, width);
}

/** Header title in a coloured bar: shrink to fit, then wrap to two lines. */
function barTitle(page: PDFPage, font: PDFFont, text: string, x: number, yBaseline: number, maxW: number, max: number, min: number, color: Color, label: string) {
  assertPrintable(font, text, label);
  const size = fitFontSize(font, text, maxW, max, min);
  if (size) {
    page.drawText(text, { x, y: yBaseline, size, font, color });
    return;
  }
  const lines = wrapLines(font, text, min, maxW);
  if (lines.length > 2) throw new DocumentInputError(`${label} is too long to fit — please shorten it`);
  lines.forEach((l, i) => page.drawText(l, { x, y: yBaseline + min * 0.6 - i * min * 1.2, size: min, font, color }));
}

interface Layout {
  W: number; H: number; M: number; TEXT_W: number;
  reg: PDFFont; bold: PDFFont;
  accent: Color; INK: Color; MUTED: Color; LINE_COL: Color; WHITE: Color;
}

const PAGE: [number, number] = [612, 792]; // US Letter
const FOOTER_TOP = 56;

function layout(template: TemplateDefinition, fonts: DocumentFonts): Layout {
  const [W, H] = PAGE;
  const M = 50;
  return {
    W, H, M, TEXT_W: W - M * 2, reg: fonts.regular, bold: fonts.bold,
    accent: hexToRgb(template.accentColor), INK: rgb(0.05, 0.05, 0.1), MUTED: grayscale(0.5),
    LINE_COL: grayscale(0.82), WHITE: rgb(1, 1, 1),
  };
}

// ── AI enhancement ───────────────────────────────────────────────
async function enhanceWithAI(
  template: TemplateDefinition,
  values: TemplateValues
): Promise<TemplateValues> {
  // Collect fields with "AI will..." hints
  const aiFields = template.fields.filter(
    (f) => f.hint && f.hint.toLowerCase().includes("ai will")
  );

  // Also collect subfield hints (e.g. resume experience description)
  const aiSubFields: Array<{ parentKey: string; field: TemplateField }> = [];
  for (const f of template.fields) {
    if (f.type === "array" && f.subFields) {
      for (const sf of f.subFields) {
        if (sf.hint && sf.hint.toLowerCase().includes("ai will")) {
          aiSubFields.push({ parentKey: f.key, field: sf });
        }
      }
    }
  }

  if (aiFields.length === 0 && aiSubFields.length === 0) return values;

  // Build relevant current values
  const relevant: Record<string, unknown> = {};
  for (const f of aiFields) {
    relevant[f.key] = values[f.key];
  }

  // For array sub-fields, include a summary
  for (const { parentKey, field } of aiSubFields) {
    const arr = values[parentKey];
    if (Array.isArray(arr)) {
      relevant[`${parentKey}_${field.key}_items`] = arr.map((item, i) => ({
        index: i,
        value: (item as Record<string, unknown>)[field.key],
      }));
    }
  }

  const fieldDescriptions = [
    ...aiFields.map((f) => `"${f.key}" (${f.hint})`),
    ...aiSubFields.map(({ parentKey, field }) => `"${parentKey}.${field.key}" (${field.hint})`),
  ].join(", ");

  const prompt = `You are a professional document writer. Enhance the following ${template.name} content.
Return a JSON object with ONLY these fields that need enhancement: ${fieldDescriptions}.
Make the language professional, concise, and impactful.
Keep facts and numbers unchanged. Only improve wording and structure.
For array item fields, return an array of enhanced strings in the same order.

Current values:
${JSON.stringify(relevant, null, 2)}`;

  try {
    const completion = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: "You are a professional document writer. Return valid JSON only." },
        { role: "user", content: prompt },
      ],
      response_format: { type: "json_object" },
    });

    const raw = completion.choices[0]?.message?.content ?? "{}";
    const enhanced = JSON.parse(raw) as Record<string, unknown>;

    // Merge top-level fields
    const merged = { ...values };
    for (const f of aiFields) {
      if (enhanced[f.key] !== undefined) {
        merged[f.key] = enhanced[f.key];
      }
    }

    // Merge array sub-fields
    for (const { parentKey, field } of aiSubFields) {
      const enhancedArr = enhanced[`${parentKey}_${field.key}_items`];
      if (Array.isArray(enhancedArr)) {
        const origArr = Array.isArray(merged[parentKey]) ? (merged[parentKey] as Record<string, unknown>[]) : [];
        merged[parentKey] = origArr.map((item, i) => {
          const enhancedItem = enhancedArr[i];
          if (enhancedItem !== undefined) {
            return { ...item, [field.key]: typeof enhancedItem === "object" && enhancedItem !== null ? (enhancedItem as Record<string, unknown>).value : enhancedItem };
          }
          return item;
        });
      }
    }

    return merged;
  } catch {
    // On AI failure, return original values
    return values;
  }
}

// ── Shared pieces ────────────────────────────────────────────────

function newFlow(doc: Flow["doc"], page: PDFPage, startY: number, L: Layout): Flow {
  return new Flow(doc, { size: PAGE, top: L.H - L.M, bottom: FOOTER_TOP }, page, startY);
}

/** Accent rule + section title; keeps the title with at least one line of content. */
function sectionHeader(flow: Flow, L: Layout, title: string) {
  flow.ensure(28 + 16);
  flow.page.drawRectangle({ x: L.M, y: flow.y - 2, width: L.TEXT_W, height: 1, color: L.accent });
  flow.page.drawText(title.toUpperCase(), { x: L.M, y: flow.y - 16, size: 9, font: L.bold, color: L.accent });
  flow.gap(26);
}

/** Small bold label followed by a wrapped paragraph (textarea fields). */
function labelledParagraph(flow: Flow, L: Layout, label: string, text: string, opts: { labelColor?: Color; upper?: boolean } = {}) {
  if (!text) return;
  flow.ensure(14 + 13);
  flow.page.drawText(opts.upper ? label.toUpperCase() : label, {
    x: L.M, y: flow.y - 8, size: opts.upper ? 9 : 8, font: L.bold, color: opts.labelColor ?? L.MUTED,
  });
  flow.gap(opts.upper ? 16 : 14);
  flow.paragraph(text, { font: L.reg, size: 9, color: L.INK, x: L.M, width: L.TEXT_W, lineHeight: 13, label });
}

/** Table header bar with white labels; columns: [label, x, align, rightEdge?]. */
function tableHeader(flow: Flow, L: Layout, x: number, width: number, cols: Array<{ label: string; x: number; right?: number }>, height = 22) {
  flow.page.drawRectangle({ x, y: flow.y - height, width, height, color: L.accent });
  for (const c of cols) {
    const cx = c.right !== undefined ? c.right - L.bold.widthOfTextAtSize(c.label, 8) : c.x;
    flow.page.drawText(c.label, { x: cx, y: flow.y - 14, size: 8, font: L.bold, color: L.WHITE });
  }
}

// ── Generic layout (contract, proposal, business plan, job description, AI templates) ──
async function buildGenericPdf(template: TemplateDefinition, values: TemplateValues): Promise<ArrayBuffer> {
  const { doc, fonts } = await createDocument(template.name);
  const L = layout(template, fonts);
  const { W, H, M, TEXT_W, reg, bold, INK, MUTED } = L;

  const page = doc.addPage(PAGE);
  page.drawRectangle({ x: 0, y: H - 60, width: W, height: 60, color: L.accent });
  barTitle(page, bold, template.name, M, H - 38, TEXT_W - 130, 20, 12, L.WHITE, "Title");
  const genBy = "Generated by UpdatePDF";
  page.drawText(genBy, { x: W - M - reg.widthOfTextAtSize(genBy, 8), y: H - 20, size: 8, font: reg, color: rgb(0.9, 0.9, 0.9) });

  const flow = newFlow(doc, page, H - 80, L);

  for (const field of template.fields) {
    const val = values[field.key];

    if (field.type === "array") {
      const items = rows(val);
      if (items.length === 0) continue;
      sectionHeader(flow, L, field.label);
      for (const item of items) {
        let first = true;
        for (const sf of field.subFields ?? []) {
          const text = str(item[sf.key]);
          if (!text) continue;
          const label = `${first ? "•" : "  "} ${sf.label}: `;
          first = false;
          const labelW = bold.widthOfTextAtSize(label, 8);
          const lines = cell(reg, text, 9, TEXT_W - labelW - 16, `${field.label}: ${sf.label}`);
          lines.forEach((l, i) => {
            flow.ensure(13);
            if (i === 0) flow.page.drawText(label, { x: M + 8, y: flow.y - 9, size: 8, font: bold, color: MUTED });
            if (l) flow.page.drawText(l, { x: M + 8 + labelW, y: flow.y - 9, size: 9, font: reg, color: INK });
            flow.gap(13);
          });
        }
        flow.gap(6);
      }
      flow.gap(6);
      continue;
    }

    let text = str(val);
    if (!text) continue;
    if (field.type === "date") text = formatDateLoose(text);

    if (field.type === "textarea" || text.length > 80 || text.includes("\n")) {
      labelledParagraph(flow, L, field.label, text);
      flow.gap(8);
    } else {
      const labelText = `${field.label}: `;
      const labelW = bold.widthOfTextAtSize(labelText, 9);
      const lines = cell(reg, text, 9, TEXT_W - labelW, field.label);
      lines.forEach((l, i) => {
        flow.ensure(14);
        if (i === 0) flow.page.drawText(labelText, { x: M, y: flow.y - 9, size: 9, font: bold, color: MUTED });
        flow.page.drawText(l, { x: M + labelW, y: flow.y - 9, size: 9, font: reg, color: INK });
        flow.gap(i === lines.length - 1 ? 16 : 13);
      });
    }
  }

  drawFooters(doc, reg, { margin: M });
  return saveDocument(doc);
}

/**
 * Bold title on the left, muted note (dates) right-aligned; both wrap, the right column is
 * capped at 40% of the width, and lines are laid out one by one so the block can page-break.
 */
function titleWithNote(flow: Flow, L: Layout, title: string, note: string, size: number, lh: number, labels: [string, string]) {
  const noteW = note ? Math.min(L.reg.widthOfTextAtSize(note, 9), L.TEXT_W * 0.4) : 0;
  const noteLines = cell(L.reg, note, 9, Math.max(noteW, 1), labels[1]);
  const titleLines = cell(L.bold, title, size, L.TEXT_W - noteW - 12, labels[0]);
  const n = Math.max(titleLines.length, noteLines.length, 1);
  for (let i = 0; i < n; i++) {
    flow.ensure(lh);
    if (titleLines[i]) flow.page.drawText(titleLines[i], { x: L.M, y: flow.y - size, size, font: L.bold, color: L.INK });
    const nl = noteLines[i];
    if (nl) flow.page.drawText(nl, { x: L.W - L.M - L.reg.widthOfTextAtSize(nl, 9), y: flow.y - size, size: 9, font: L.reg, color: L.MUTED });
    flow.gap(lh);
  }
}

// ── Resume layout ────────────────────────────────────────────────
async function buildResumePdf(template: TemplateDefinition, values: TemplateValues): Promise<ArrayBuffer> {
  const { doc, fonts } = await createDocument(`Resume — ${str(values.fullName)}`);
  const L = layout(template, fonts);
  const { W, H, M, TEXT_W, reg, bold, INK, MUTED, accent } = L;

  const page = doc.addPage(PAGE);
  const contact = [values.email, values.phone, values.location, values.linkedIn].map(str).filter(Boolean).join("  |  ");
  const contactLines = cell(reg, contact, 8, TEXT_W, "Contact details");
  if (contactLines.length > 6) throw new DocumentInputError("Contact details are too long to fit — please shorten them");
  const headerH = Math.max(80, 64 + contactLines.length * 10); // bar grows with long contact details
  page.drawRectangle({ x: 0, y: H - headerH, width: W, height: headerH, color: accent });
  barTitle(page, bold, str(values.fullName) || "Your Name", M, H - 42, TEXT_W, 24, 13, L.WHITE, "Full name");
  drawLines(page, contactLines, M, H - 56, 8, 10, reg, rgb(0.92, 0.92, 0.92));

  const flow = newFlow(doc, page, H - headerH - 20, L);

  if (str(values.summary)) {
    sectionHeader(flow, L, "Professional Summary");
    flow.paragraph(str(values.summary), { font: reg, size: 9, color: INK, x: M, width: TEXT_W, lineHeight: 13, label: "Professional summary" });
    flow.gap(8);
  }

  const experience = rows(values.experience);
  if (experience.length > 0) {
    sectionHeader(flow, L, "Work Experience");
    experience.forEach((exp, i) => {
      flow.ensure(14 + 13); // keep the title with the company line
      titleWithNote(flow, L, str(exp.title), str(exp.duration), 11, 14, [`Experience ${i + 1} job title`, `Experience ${i + 1} duration`]);
      flow.paragraph(str(exp.company), { font: reg, size: 9, color: accent, x: M, width: TEXT_W, lineHeight: 13, label: `Experience ${i + 1} company` });
      flow.gap(2);
      flow.paragraph(str(exp.description), { font: reg, size: 9, color: INK, x: M + 10, width: TEXT_W - 10, lineHeight: 12.5, label: `Experience ${i + 1} responsibilities` });
      flow.gap(8);
    });
  }

  const education = rows(values.education);
  if (education.length > 0) {
    sectionHeader(flow, L, "Education");
    education.forEach((edu, i) => {
      flow.ensure(13 + 13);
      titleWithNote(flow, L, str(edu.degree), str(edu.year), 10, 13, [`Education ${i + 1} degree`, `Education ${i + 1} year`]);
      flow.paragraph(str(edu.institution), { font: reg, size: 9, color: MUTED, x: M, width: TEXT_W, lineHeight: 13, label: `Education ${i + 1} institution` });
      flow.gap(6);
    });
  }

  if (str(values.skills)) {
    sectionHeader(flow, L, "Skills");
    flow.paragraph(str(values.skills), { font: reg, size: 9, color: INK, x: M, width: TEXT_W, lineHeight: 13, label: "Skills" });
  }

  drawFooters(doc, reg, { margin: M });
  return saveDocument(doc);
}

// ── Salary slip layout ───────────────────────────────────────────
async function buildSalarySlipPdf(template: TemplateDefinition, values: TemplateValues): Promise<ArrayBuffer> {
  const { doc, fonts } = await createDocument(`Salary slip — ${str(values.employeeName)}`);
  const L = layout(template, fonts);
  const { W, H, M, TEXT_W, reg, bold, INK, MUTED, accent, LINE_COL, WHITE } = L;
  const currency = str(values.currency) || "USD";
  const money = (c: number) => formatMoney(c, currency);

  const page = doc.addPage(PAGE);

  // Header: company name, "SALARY SLIP", wrapped address (bar grows with the address)
  const addr = str(values.companyAddress).replace(/\s*\n+\s*/g, ", ");
  const addrLines = cell(reg, addr, 8, TEXT_W, "Company address");
  if (addrLines.length > 25) throw new DocumentInputError("Company address is too long — please shorten it");
  const headerH = Math.max(70, 52 + addrLines.length * 10);
  page.drawRectangle({ x: 0, y: H - headerH, width: W, height: headerH, color: accent });
  const slipW = bold.widthOfTextAtSize("SALARY SLIP", 14);
  page.drawText("SALARY SLIP", { x: W - M - slipW, y: H - 35, size: 14, font: bold, color: WHITE });
  barTitle(page, bold, (str(values.companyName) || "Company").toUpperCase(), M, H - 35, TEXT_W - slipW - 20, 16, 9, WHITE, "Company name");
  drawLines(page, addrLines, M, H - 46, 8, 10, reg, rgb(0.92, 0.92, 0.92));

  // Employee info box (height follows the content)
  const boxTop = H - headerH - 10;
  const half = TEXT_W / 2;
  const left = ([
    ["Employee Name", str(values.employeeName)], ["Employee ID", str(values.employeeId)],
    ["Designation", str(values.designation)], ["Department", str(values.department)],
  ] as const).map(([label, v]) => ({ label, lines: cell(reg, v, 8, half - 90 - 16, label) })).filter((f) => f.lines.length);
  const right = ([
    ["Pay Period", str(values.payPeriod)],
    ["Pay Date", formatDateLoose(str(values.payDate), dateOrderFor(currency))],
  ] as const).map(([label, v]) => ({ label, lines: cell(reg, v, 8, half - 76 - 16, label) })).filter((f) => f.lines.length);
  const rowH = (f: { lines: string[] }) => Math.max(16, f.lines.length * 10 + 6);
  const colH = (fs: { lines: string[] }[]) => fs.reduce((h, f) => h + rowH(f), 0);
  const boxH = Math.max(100, 22 + Math.max(colH(left), colH(right)));
  if (boxTop - boxH < FOOTER_TOP + 60) throw new DocumentInputError("Employee details are too long to fit — please shorten them");
  page.drawRectangle({ x: M, y: boxTop - boxH, width: TEXT_W, height: boxH, color: rgb(0.97, 0.97, 0.99), borderColor: LINE_COL, borderWidth: 0.5 });
  for (const [fields, x, valueX] of [[left, M + 12, M + 102], [right, M + half + 10, M + half + 86]] as const) {
    let y = boxTop - 12;
    for (const f of fields) {
      page.drawText(`${f.label}:`, { x, y: y - 8, size: 8, font: bold, color: MUTED });
      drawLines(page, f.lines, valueX, y, 8, 10, reg, INK);
      y -= rowH(f);
    }
  }

  // Earnings & deductions side by side; rows grow with wrapped descriptions; header repeats on new pages
  const flow = newFlow(doc, page, boxTop - boxH - 20, L);
  const earnings = rows(values.earnings);
  const deductions = rows(values.deductions);
  const COL_W = (TEXT_W - 10) / 2;
  const sides = [M, M + COL_W + 10];
  const header = () => {
    tableHeader(flow, L, sides[0], COL_W, [{ label: "EARNINGS", x: sides[0] + 8 }, { label: "AMOUNT", x: 0, right: sides[0] + COL_W - 8 }]);
    tableHeader(flow, L, sides[1], COL_W, [{ label: "DEDUCTIONS", x: sides[1] + 8 }, { label: "AMOUNT", x: 0, right: sides[1] + COL_W - 8 }]);
    flow.gap(22);
  };
  flow.ensure(22 + 18);
  header();
  flow.opts.onNewPage = header;

  const prep = (item: Record<string, unknown> | undefined, i: number, kind: string) => {
    if (!item) return null;
    const amt = cents(item.amount, `${kind} line ${i + 1} amount`);
    const amtStr = money(amt);
    const amtW = reg.widthOfTextAtSize(amtStr, 8);
    return { amt, amtStr, amtW, desc: cell(reg, str(item.description), 8, COL_W - 24 - amtW, `${kind} line ${i + 1}`) };
  };
  let totalEarnings = 0;
  let totalDeductions = 0;
  const count = Math.max(earnings.length, deductions.length);
  for (let i = 0; i < count; i++) {
    const cellsRow = [prep(earnings[i], i, "Earnings"), prep(deductions[i], i, "Deductions")];
    totalEarnings += cellsRow[0]?.amt ?? 0;
    totalDeductions += cellsRow[1]?.amt ?? 0;
    const h = Math.max(18, 8 + Math.max(cellsRow[0]?.desc.length ?? 0, cellsRow[1]?.desc.length ?? 0) * 10);
    flow.ensure(h);
    cellsRow.forEach((c, side) => {
      const x = sides[side];
      flow.page.drawRectangle({ x, y: flow.y - h, width: COL_W, height: h, color: i % 2 === 0 ? WHITE : rgb(0.97, 0.97, 0.97) });
      if (!c) return;
      drawLines(flow.page, c.desc, x + 8, flow.y - 4, 8, 10, reg, INK);
      flow.page.drawText(c.amtStr, { x: x + COL_W - 8 - c.amtW, y: flow.y - 12, size: 8, font: reg, color: INK });
    });
    flow.gap(h);
  }
  flow.opts.onNewPage = undefined;

  // Totals + net pay (kept together)
  flow.ensure(28 + 50);
  const totals: Array<[number, string, number, Color]> = [
    [sides[0], "Total Earnings", totalEarnings, rgb(0.94, 0.96, 0.99)],
    [sides[1], "Total Deductions", totalDeductions, rgb(0.99, 0.94, 0.94)],
  ];
  for (const [x, label, amount, bg] of totals) {
    flow.page.drawRectangle({ x, y: flow.y - 20, width: COL_W, height: 20, color: bg });
    flow.page.drawText(label, { x: x + 8, y: flow.y - 13, size: 8, font: bold, color: INK });
    const s = money(amount);
    const size = fitFontSize(bold, s, COL_W - 100, 9, 6) ?? 6;
    flow.page.drawText(s, { x: x + COL_W - 8 - bold.widthOfTextAtSize(s, size), y: flow.y - 13, size, font: bold, color: INK });
  }
  flow.gap(28);
  flow.page.drawRectangle({ x: M, y: flow.y - 32, width: TEXT_W, height: 32, color: accent });
  flow.page.drawText("NET PAY", { x: M + 16, y: flow.y - 20, size: 14, font: bold, color: WHITE });
  const netStr = money(totalEarnings - totalDeductions);
  const netSize = fitFontSize(bold, netStr, TEXT_W - 140, 16, 8) ?? 8;
  flow.page.drawText(netStr, { x: M + TEXT_W - 16 - bold.widthOfTextAtSize(netStr, netSize), y: flow.y - 22, size: netSize, font: bold, color: WHITE });
  flow.gap(50);

  labelledParagraph(flow, L, "Notes:", str(values.notes));

  drawFooters(doc, reg, { margin: M });
  return saveDocument(doc);
}

// ── Content calendar layout ──────────────────────────────────────
async function buildContentCalendarPdf(template: TemplateDefinition, values: TemplateValues): Promise<ArrayBuffer> {
  const { doc, fonts } = await createDocument("Content Calendar");
  const L = layout(template, fonts);
  const { W, H, M, TEXT_W, reg, bold, INK, MUTED, LINE_COL, WHITE } = L;

  const page = doc.addPage(PAGE);
  page.drawRectangle({ x: 0, y: H - 60, width: W, height: 60, color: L.accent });
  page.drawText("Content Calendar", { x: M, y: H - 38, size: 20, font: bold, color: WHITE });
  const week = str(values.weekOf);
  if (week) {
    const weekStr = `Week of ${formatDateLoose(week)}`;
    assertPrintable(reg, weekStr, "Week of");
    const size = fitFontSize(reg, weekStr, 200, 10, 7) ?? 7;
    page.drawText(weekStr, { x: W - M - reg.widthOfTextAtSize(weekStr, size), y: H - 38, size, font: reg, color: rgb(0.92, 0.92, 0.92) });
  }

  const flow = newFlow(doc, page, H - 72, L);
  const meta = [["Brand", str(values.brand)], ["Goal", str(values.goal)]].filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("  |  ");
  if (meta) {
    flow.paragraph(meta, { font: reg, size: 9, color: MUTED, x: M, width: TEXT_W, lineHeight: 13, label: "Brand / goal" });
    flow.gap(8);
  }

  const cols = [
    { label: "Day", key: "day", x: M, w: 66 },
    { label: "Platform", key: "platform", x: M + 66, w: 78 },
    { label: "Topic / Caption", key: "topic", x: M + 144, w: 218 },
    { label: "Format", key: "format", x: M + 362, w: 70 },
    { label: "Status", key: "status", x: M + 432, w: TEXT_W - 432 },
  ];
  const header = () => {
    tableHeader(flow, L, M, TEXT_W, cols.map((c) => ({ label: c.label, x: c.x + 4 })));
    flow.gap(22);
  };
  flow.ensure(22 + 18);
  header();
  flow.opts.onNewPage = header;

  rows(values.content).forEach((item, i) => {
    const cellLines = cols.map((c) => cell(reg, str(item[c.key]), 8, c.w - 8, `Content item ${i + 1} ${c.label.toLowerCase()}`));
    const h = Math.max(18, 8 + Math.max(...cellLines.map((l) => l.length)) * 10);
    flow.ensure(h);
    flow.page.drawRectangle({ x: M, y: flow.y - h, width: TEXT_W, height: h, color: i % 2 === 0 ? WHITE : rgb(0.97, 0.98, 0.97) });
    cols.forEach((c, ci) => {
      drawLines(flow.page, cellLines[ci], c.x + 4, flow.y - 4, 8, 10, reg, INK);
      if (ci > 0) flow.page.drawLine({ start: { x: c.x, y: flow.y }, end: { x: c.x, y: flow.y - h }, thickness: 0.3, color: LINE_COL });
    });
    flow.page.drawLine({ start: { x: M, y: flow.y - h }, end: { x: M + TEXT_W, y: flow.y - h }, thickness: 0.3, color: LINE_COL });
    flow.gap(h);
  });
  flow.opts.onNewPage = undefined;
  flow.gap(12);

  labelledParagraph(flow, L, "Notes:", str(values.notes));

  drawFooters(doc, reg, { margin: M });
  return saveDocument(doc);
}

// ── Daily planner layout ─────────────────────────────────────────
async function buildDailyPlannerPdf(template: TemplateDefinition, values: TemplateValues): Promise<ArrayBuffer> {
  const { doc, fonts } = await createDocument("Daily Planner");
  const L = layout(template, fonts);
  const { W, H, M, TEXT_W, reg, bold, INK, MUTED, accent, LINE_COL, WHITE } = L;

  const page = doc.addPage(PAGE);
  page.drawRectangle({ x: 0, y: H - 70, width: W, height: 70, color: accent });
  page.drawText("DAILY PLANNER", { x: M, y: H - 30, size: 12, font: bold, color: rgb(0.92, 0.92, 0.92) });
  barTitle(page, bold, formatDateLoose(str(values.plannerDate)) || "Daily Planner", M, H - 56, TEXT_W, 24, 12, WHITE, "Date");

  const flow = newFlow(doc, page, H - 86, L);

  // Top priorities box (height follows wrapped text)
  const priorities = rows(values.topPriorities).map((p) => str(p.priority)).filter(Boolean);
  if (priorities.length > 0) {
    const pLines = priorities.map((p, i) => cell(reg, p, 10, TEXT_W - 44, `Priority ${i + 1}`));
    const pRowH = (lines: string[]) => Math.max(20, lines.length * 13 + 7);
    const boxH = 24 + pLines.reduce((h, l) => h + pRowH(l), 0);
    flow.ensure(boxH);
    flow.page.drawRectangle({ x: M, y: flow.y - boxH, width: TEXT_W, height: boxH, color: rgb(0.97, 0.98, 0.97), borderColor: accent, borderWidth: 1.5 });
    flow.page.drawText("TOP PRIORITIES", { x: M + 10, y: flow.y - 14, size: 9, font: bold, color: accent });
    let rowTop = flow.y - 22;
    pLines.forEach((lines, i) => {
      flow.page.drawText(`${i + 1}.`, { x: M + 14, y: rowTop - 12, size: 10, font: bold, color: accent });
      drawLines(flow.page, lines, M + 30, rowTop - 2, 10, 13, reg, INK);
      rowTop -= pRowH(lines);
    });
    flow.gap(boxH + 14);
  }

  // Schedule table
  const schedule = rows(values.schedule).filter((s) => str(s.time) || str(s.task));
  if (schedule.length > 0) {
    const timeColW = 90;
    const header = () => {
      tableHeader(flow, L, M, TEXT_W, [{ label: "TIME", x: M + 4 }, { label: "TASK", x: M + timeColW + 4 }]);
      flow.gap(22);
    };
    flow.ensure(22 + 20);
    header();
    flow.opts.onNewPage = header;
    schedule.forEach((s, i) => {
      const time = cell(bold, str(s.time), 9, timeColW - 8, `Time block ${i + 1} time`);
      const task = cell(reg, str(s.task), 9, TEXT_W - timeColW - 8, `Time block ${i + 1} task`);
      const h = Math.max(20, 8 + Math.max(time.length, task.length) * 12);
      flow.ensure(h);
      flow.page.drawRectangle({ x: M, y: flow.y - h, width: TEXT_W, height: h, color: i % 2 === 0 ? WHITE : rgb(0.97, 0.98, 0.97) });
      drawLines(flow.page, time, M + 4, flow.y - 4, 9, 12, bold, MUTED);
      drawLines(flow.page, task, M + timeColW + 4, flow.y - 4, 9, 12, reg, INK);
      flow.page.drawLine({ start: { x: M + timeColW, y: flow.y }, end: { x: M + timeColW, y: flow.y - h }, thickness: 0.3, color: LINE_COL });
      flow.page.drawLine({ start: { x: M, y: flow.y - h }, end: { x: M + TEXT_W, y: flow.y - h }, thickness: 0.3, color: LINE_COL });
      flow.gap(h);
    });
    flow.opts.onNewPage = undefined;
    flow.gap(14);
  }

  labelledParagraph(flow, L, "Notes / Brain Dump", str(values.notes), { labelColor: accent, upper: true });
  flow.gap(8);
  labelledParagraph(flow, L, "Gratitude / Wins", str(values.gratitude), { labelColor: accent, upper: true });

  drawFooters(doc, reg, { margin: M });
  return saveDocument(doc);
}

// ── Main entry point ─────────────────────────────────────────────
export async function renderTemplate(
  template: TemplateDefinition,
  values: TemplateValues
): Promise<ArrayBuffer> {
  // Reuse existing invoice renderer
  if (template.slug === "invoice") {
    const items = rows(values.lineItems);
    return generateInvoicePdf({
      invoiceNumber: String(values.invoiceNumber ?? "INV-001"),
      invoiceDate: String(values.invoiceDate ?? ""),
      dueDate: values.dueDate ? String(values.dueDate) : undefined,
      fromName: String(values.fromName ?? ""),
      fromAddress: values.fromAddress ? String(values.fromAddress) : undefined,
      fromEmail: values.fromEmail ? String(values.fromEmail) : undefined,
      toName: String(values.toName ?? ""),
      toAddress: values.toAddress ? String(values.toAddress) : undefined,
      toEmail: values.toEmail ? String(values.toEmail) : undefined,
      currency: String(values.currency ?? "USD"),
      taxRateBps: Math.round((Number(values.taxRate) || 0) * 100),
      notes: values.notes ? String(values.notes) : undefined,
      lineItems: items.map((item, i) => ({
        description: String(item.description ?? ""),
        quantity: Number(item.quantity ?? 1),
        unitPriceCents: cents(item.unitPrice, `Line ${i + 1} unit price`),
      })),
    });
  }

  // Reuse existing cheque renderer
  if (template.slug === "cheque") {
    return generateChequePdf({
      payee: String(values.payee ?? ""),
      amountCents: cents(values.amountNumeric, "Amount"),
      date: String(values.date ?? ""),
      memo: values.memo ? String(values.memo) : undefined,
      bankName: values.bankName ? String(values.bankName) : undefined,
      routingNumber: values.routingNumber ? String(values.routingNumber) : undefined,
      accountNumber: values.accountNumber ? String(values.accountNumber) : undefined,
    });
  }

  // AI-assisted templates get their wording improved first (falls back to the original on failure)
  const finalValues = template.isAiAssisted ? await enhanceWithAI(template, values) : values;

  switch (template.slug) {
    case "resume": return buildResumePdf(template, finalValues);
    case "salary-slip": return buildSalarySlipPdf(template, finalValues);
    case "content-calendar": return buildContentCalendarPdf(template, finalValues);
    case "daily-planner": return buildDailyPlannerPdf(template, finalValues);
    default: return buildGenericPdf(template, finalValues);
  }
}
