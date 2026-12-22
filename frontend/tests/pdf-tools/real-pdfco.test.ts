/**
 * REAL PDF.co API tests — cost PDF.co credits, so they are SKIPPED unless PDFCO_REAL=1.
 *
 *   PDFCO_REAL=1 npx vitest run tests/pdf-tools/real-pdfco.test.ts
 *
 * Plan (approved 2026-12-22): 14 processing calls on synthetic PDFs, ≈ 250 credits.
 * Inputs are sent to PDF.co's own temporary storage (free upload). The API key is read
 * from frontend/.env.local and never printed. Results go to $PDFCO_REPORT (JSON) and
 * output files to $PDFCO_SAMPLES_DIR when set.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { deflateSync, crc32 } from "node:zlib";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { pdfCoCompress, pdfCoEditAdd, pdfCoToImages, pdfCoSettings, PdfCoError, type PdfCoResult } from "@/lib/pdf-co";
import { packImages } from "@/lib/tools/pdf-to-jpg";
import { toPdfCoEdits } from "@/lib/tools/edit";
import { listFormFields } from "@/lib/tools/fill-form";
import { extractPdfPages } from "@/lib/pdf-text";
import { detectKind } from "@/lib/file-output";
import { encryptedPdf, formPdf, readZip } from "./fixtures";

const RUN = process.env.PDFCO_REAL === "1";
const SAMPLES = process.env.PDFCO_SAMPLES_DIR;
const REPORT = process.env.PDFCO_REPORT;

interface Row { test: string; ok: boolean; credits?: number; remaining?: number; ms: number; pages?: number; inBytes?: number; outBytes?: number; outFiles?: number; note?: string }
const rows: Row[] = [];
let balanceBefore: number | undefined;
let key = "";

function loadKey(): string {
  const env = readFileSync(path.join(process.cwd(), ".env.local"), "utf8");
  const line = env.split(/\r?\n/).find((l) => l.startsWith("PDF_CO_API_KEY="));
  return (line ?? "").slice("PDF_CO_API_KEY=".length).trim().replace(/^["']|["']$/g, "");
}

async function balance(): Promise<number | undefined> {
  const res = await fetch("https://api.pdf.co/v1/account/credit/balance", { headers: { "x-api-key": key } });
  if (!res.ok) return undefined;
  const j = (await res.json()) as { remainingCredits?: number };
  return j.remainingCredits;
}

/** Upload to PDF.co's temporary storage (free) and return a URL PDF.co can read. */
async function upload(bytes: Uint8Array, name: string, type: string): Promise<string> {
  const q = new URLSearchParams({ name, contenttype: type });
  const res = await fetch(`https://api.pdf.co/v1/file/upload/get-presigned-url?${q}`, { headers: { "x-api-key": key } });
  const j = (await res.json()) as { presignedUrl?: string; url?: string; error?: boolean };
  if (!res.ok || j.error || !j.presignedUrl || !j.url) throw new Error(`upload url failed (${res.status})`);
  const put = await fetch(j.presignedUrl, { method: "PUT", headers: { "content-type": type }, body: Buffer.from(bytes) });
  if (!put.ok) throw new Error(`upload PUT failed (${put.status})`);
  return j.url;
}

function save(name: string, bytes: Uint8Array) {
  if (!SAMPLES) return;
  mkdirSync(SAMPLES, { recursive: true });
  writeFileSync(path.join(SAMPLES, name), Buffer.from(bytes));
}

/** A photo-like PNG (gradient + noise) so compression has something to do. */
function photoPng(w: number, h: number, seed: number): Uint8Array {
  const chunk = (t: string, d: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(d.length);
    const td = Buffer.concat([Buffer.from(t), d]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  let s = seed * 9301 + 49297;
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      s = (s * 9301 + 49297) % 233280;
      const n = (s / 233280) * 40;
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = Math.min(255, (x / w) * 200 + n); raw[o + 1] = Math.min(255, (y / h) * 200 + n); raw[o + 2] = Math.min(255, 120 + n);
    }
  }
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 1 })), chunk("IEND", Buffer.alloc(0))]));
}

/** Synthetic report: a heading, body text and a large photo per page. */
async function reportPdf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  for (let i = 1; i <= pages; i++) {
    const page = doc.addPage([612, 792]);
    page.drawText(`Synthetic Report — Page ${i}`, { x: 72, y: 720, size: 20, font: bold });
    page.drawText(`Quarterly figures for test company ${i}. Revenue 1,234,567.`, { x: 72, y: 690, size: 12, font });
    const img = await doc.embedPng(photoPng(500, 500, i));
    page.drawImage(img, { x: 106, y: 150, width: 400, height: 400 });
    page.drawRectangle({ x: 72, y: 100, width: 468, height: 20, color: rgb(0.15, 0.39, 0.92) });
  }
  return doc.save();
}

async function measure(test: string, inBytes: number, fn: () => Promise<{ result: PdfCoResult; outBytes?: number; outFiles?: number; note?: string }>) {
  const t = Date.now();
  try {
    const r = await fn();
    rows.push({ test, ok: true, credits: r.result.credits, remaining: r.result.remainingCredits, ms: Date.now() - t, pages: r.result.pageCount, inBytes, outBytes: r.outBytes, outFiles: r.outFiles, note: r.note });
  } catch (err) {
    rows.push({ test, ok: false, ms: Date.now() - t, inBytes, note: err instanceof PdfCoError ? err.code : String((err as Error)?.message).slice(0, 120) });
    throw err;
  }
}

describe.skipIf(!RUN)("REAL PDF.co API (costs credits)", () => {
  const inputs: Record<string, { url: string; bytes: Uint8Array }> = {};

  beforeAll(async () => {
    key = loadKey();
    if (!key) throw new Error("PDF_CO_API_KEY missing in .env.local");
    process.env.PDF_CO_API_KEY = key;
    pdfCoSettings.deadlineMs = 240_000;
    balanceBefore = await balance();
    const files: [string, Uint8Array, string][] = [
      ["one", await reportPdf(1), "application/pdf"],
      ["three", await reportPdf(3), "application/pdf"],
      ["form", await formPdf(), "application/pdf"],
      ["encrypted", await encryptedPdf(), "application/pdf"],
      ["damaged", new TextEncoder().encode("%PDF-1.7\nthis is not really a pdf\n%%EOF"), "application/pdf"],
      ["logo", photoPng(200, 80, 7), "image/png"],
    ];
    for (const [name, bytes, type] of files) inputs[name] = { url: await upload(bytes, `${name}.${type === "image/png" ? "png" : "pdf"}`, type), bytes };
  }, 120_000);

  afterAll(async () => {
    const after = RUN ? await balance() : undefined;
    const summary = { date: new Date().toISOString(), balanceBefore, balanceAfter: after, used: balanceBefore !== undefined && after !== undefined ? balanceBefore - after : undefined, rows };
    if (REPORT) writeFileSync(REPORT, JSON.stringify(summary, null, 2));
  });

  for (const [label, name, pages] of [["1-page", "one", 1], ["3-page", "three", 3]] as const) {
    it(`Compress ${label}`, async () => {
      await measure(`compress ${label}`, inputs[name].bytes.length, async () => {
        const { bytes, result } = await pdfCoCompress(inputs[name].url, "medium");
        const doc = await PDFDocument.load(bytes);
        expect(doc.getPageCount()).toBe(pages);
        const text = (await extractPdfPages(bytes)).map((p) => p.text).join(" ");
        expect(text).toContain("Synthetic Report");
        save(`compress-${label}.pdf`, bytes);
        return { result, outBytes: bytes.length, note: `${Math.round((1 - bytes.length / inputs[name].bytes.length) * 100)}% smaller` };
      });
    }, 300_000);

    for (const fmt of ["jpg", "png"] as const) {
      it(`PDF→${fmt.toUpperCase()} ${label}`, async () => {
        await measure(`pdf-to-${fmt} ${label}`, inputs[name].bytes.length, async () => {
          const { images, result } = await pdfCoToImages(inputs[name].url, fmt);
          expect(images).toHaveLength(pages);
          expect(images.every((b) => detectKind(b) === fmt)).toBe(true);
          const out = packImages(images, `${name}.pdf`, fmt);
          if (pages > 1) expect(readZip(out.bytes).map((e) => e.name)).toEqual([1, 2, 3].map((n) => `${name}-page-0${n}.${fmt}`));
          save(out.filename, out.bytes);
          return { result, outBytes: out.bytes.length, outFiles: images.length };
        });
      }, 300_000);
    }
  }

  it("Edit: text only (bold, colour, page 2)", async () => {
    await measure("edit text-only", inputs.three.bytes.length, async () => {
      const edits = toPdfCoEdits([
        { type: "text", text: "APPROVED", page: 2, x: 72, y: 40, fontSize: 28, fontColor: "DC2626", fontName: "Helvetica-Bold", rotation: 0 },
        { type: "text", text: "Reviewed by QA", page: 1, x: 72, y: 760, fontSize: 10, fontColor: "000000", fontName: "Helvetica", rotation: 0 },
      ]);
      const { bytes, result } = await pdfCoEditAdd(inputs.three.url, edits);
      const pages = await extractPdfPages(bytes);
      expect(pages.find((p) => p.pageNumber === 2)?.text).toContain("APPROVED");
      expect(pages.find((p) => p.pageNumber === 1)?.text).toContain("Reviewed by QA");
      save("edit-text-only.pdf", bytes);
      return { result, outBytes: bytes.length };
    });
  }, 300_000);

  it("Edit: text (italic) + image", async () => {
    await measure("edit text+image", inputs.one.bytes.length, async () => {
      const edits = toPdfCoEdits([
        { type: "text", text: "Signed copy", page: 1, x: 72, y: 600, fontSize: 14, fontColor: "2563EB", fontName: "Helvetica-Oblique", rotation: 0 },
        { type: "image", imageUrl: inputs.logo.url, page: 1, x: 380, y: 40, width: 160, height: 64, rotation: 0 },
      ]);
      const { bytes, result } = await pdfCoEditAdd(inputs.one.url, edits);
      const doc = await PDFDocument.load(bytes);
      expect(doc.getPageCount()).toBe(1);
      expect((await extractPdfPages(bytes))[0].text).toContain("Signed copy");
      expect(bytes.length).toBeGreaterThan(inputs.one.bytes.length); // image added
      save("edit-text-image.pdf", bytes);
      return { result, outBytes: bytes.length };
    });
  }, 300_000);

  it("Fill form: text fields on two pages", async () => {
    await measure("fill-form text", inputs.form.bytes.length, async () => {
      const available = await listFormFields(inputs.form.bytes);
      const { bytes, result } = await pdfCoEditAdd(inputs.form.url, {
        fields: [{ fieldName: "full_name", text: "Ada Lovelace", pages: "0" }, { fieldName: "city", text: "London", pages: "1" }],
      });
      const after = await listFormFields(bytes).catch(() => available);
      const doc = await PDFDocument.load(bytes);
      const form = doc.getForm();
      const values = after.length ? { name: form.getTextField("full_name").getText(), city: form.getTextField("city").getText() } : null;
      const text = (await extractPdfPages(bytes)).map((p) => p.text).join(" ");
      expect(values?.name === "Ada Lovelace" || text.includes("Ada Lovelace")).toBe(true);
      expect(values?.city === "London" || text.includes("London")).toBe(true);
      save("fill-form-text.pdf", bytes);
      return { result, outBytes: bytes.length, note: values ? "fields kept and filled" : "fields flattened into text" };
    });
  }, 300_000);

  it("Fill form: checkbox + text", async () => {
    await measure("fill-form checkbox", inputs.form.bytes.length, async () => {
      const { bytes, result } = await pdfCoEditAdd(inputs.form.url, {
        fields: [{ fieldName: "agree", text: "true", pages: "0" }, { fieldName: "full_name", text: "Grace Hopper", pages: "0" }],
      });
      const form = (await PDFDocument.load(bytes)).getForm();
      let checked: boolean | null = null;
      try { checked = form.getCheckBox("agree").isChecked(); } catch { checked = null; }
      const text = (await extractPdfPages(bytes)).map((p) => p.text).join(" ");
      let name: string | undefined;
      try { name = form.getTextField("full_name").getText(); } catch { /* flattened */ }
      expect(name === "Grace Hopper" || text.includes("Grace Hopper")).toBe(true);
      if (checked !== null) expect(checked).toBe(true);
      save("fill-form-checkbox.pdf", bytes);
      return { result, outBytes: bytes.length, note: `checkbox ${checked === null ? "flattened" : checked ? "checked" : "NOT checked"}` };
    });
  }, 300_000);

  for (const [bad, expected] of [["encrypted", ["pdfco_password_protected", "pdfco_damaged_file", "pdfco_job_failed", "pdfco_rejected"]], ["damaged", ["pdfco_damaged_file", "pdfco_job_failed", "pdfco_rejected"]]] as const) {
    for (const tool of ["compress", "edit"] as const) {
      it(`Error: ${bad} file → ${tool} fails with a clear code`, async () => {
        const t = Date.now();
        const err = await (tool === "compress"
          ? pdfCoCompress(inputs[bad].url)
          : pdfCoEditAdd(inputs[bad].url, toPdfCoEdits([{ type: "text", text: "x", page: 1, x: 10, y: 10, fontSize: 12, fontColor: "000000", fontName: "Helvetica", rotation: 0 }]))
        ).then(() => null, (e) => e);
        rows.push({ test: `error ${bad} ${tool}`, ok: err instanceof PdfCoError, ms: Date.now() - t, note: err instanceof PdfCoError ? `${err.code} (PDF.co ${err.providerStatus ?? "?"}) → HTTP ${err.httpStatus}` : `no error: ${String(err)}` });
        expect(err).toBeInstanceOf(PdfCoError);
        expect(expected as readonly string[]).toContain(err.code);
        expect(err.httpStatus).toBeLessThan(500);
      }, 300_000);
    }
  }
});
