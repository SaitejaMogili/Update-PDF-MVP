/**
 * MOCKED tool tests — PDF.co is faked, but every output file is opened and checked:
 * PDFs are re-loaded with pdf-lib, ZIPs are unpacked and CRC-checked, images are sniffed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { pdfCoSettings } from "@/lib/pdf-co";
import { compressPdf } from "@/lib/tools/compress";
import { convertToImages, packImages } from "@/lib/tools/pdf-to-jpg";
import { editPdf, toPdfCoEdits } from "@/lib/tools/edit";
import { checkFieldNames, fillPdfForm, listFormFields } from "@/lib/tools/fill-form";
import { assertPdfToWordAvailable } from "@/lib/tools/pdf-to-word";
import { ToolError, ToolUnavailableError } from "@/lib/tools/errors";
import { detectKind } from "@/lib/file-output";
import { bytes, json, mockFetch, RESULT } from "./mock-pdfco";
import { encryptedPdf, formPdf, jpg, png, readZip, textPdf } from "./fixtures";

const saved = { ...pdfCoSettings };
const IN = "https://storage.example/u/file.pdf?token=SECRET";

beforeEach(() => {
  process.env.PDF_CO_API_KEY = "synthetic-test-key";
  Object.assign(pdfCoSettings, { pollDelaysMs: [1], startRetryDelaysMs: [1, 1], deadlineMs: 2000 });
});
afterEach(() => {
  Object.assign(pdfCoSettings, saved);
  vi.unstubAllGlobals();
});

describe("Compress (mocked PDF.co)", () => {
  it("BUG-006: uses POST /v2/pdf/compress (not the deprecated /pdf/optimize) and returns a real PDF", async () => {
    const out = await textPdf(["Page one", "Page two", "Page three"]);
    const m = mockFetch({
      "/v2/pdf/compress": json({ jobId: "c1" }),
      "/v1/job/check": json({ status: "success", url: `${RESULT}/c.pdf`, pageCount: 3 }),
      [`${RESULT}/c.pdf`]: bytes(out, "application/pdf"),
    });
    const r = await compressPdf(IN, "Annual Report.pdf");
    expect(r.filename).toBe("Annual Report-compressed.pdf");
    expect(r.mimeType).toBe("application/pdf");
    expect(r.extension).toBe("pdf");
    expect((await PDFDocument.load(r.bytes)).getPageCount()).toBe(3);
    expect(m.starts("/v2/pdf/compress")[0].body).toMatchObject({ url: IN, compressionLevel: "medium", async: true });
    expect(m.calls.some((c) => c.url.includes("/pdf/optimize"))).toBe(false);
  });

  it("single-page document", async () => {
    const out = await textPdf(["Only page"]);
    mockFetch({ "/v2/pdf/compress": json({ url: `${RESULT}/c.pdf` }), [`${RESULT}/c.pdf`]: bytes(out) });
    const r = await compressPdf(IN, "one.pdf");
    expect((await PDFDocument.load(r.bytes)).getPageCount()).toBe(1);
  });
});

describe("PDF to JPG / PNG (mocked PDF.co)", () => {
  it("BUG-007: multi-page JPG → a ZIP of real page images in order (from PDF.co's JSON list)", async () => {
    const m = mockFetch({
      "/v1/pdf/convert/to/jpg": json({ jobId: "i1" }),
      "/v1/job/check": json({ status: "success", url: `${RESULT}/list.json`, pageCount: 3 }),
      [`${RESULT}/list.json`]: json([`${RESULT}/1.jpg`, `${RESULT}/2.jpg`, `${RESULT}/3.jpg`]),
      [`${RESULT}/1.jpg`]: bytes(jpg(1)),
      [`${RESULT}/2.jpg`]: bytes(jpg(2)),
      [`${RESULT}/3.jpg`]: bytes(jpg(3)),
    });
    const r = await convertToImages(IN, "Slides.pdf", "jpg");
    expect(r.mimeType).toBe("application/zip");
    expect(r.extension).toBe("zip");
    expect(r.filename).toBe("Slides-jpg-images.zip");
    const entries = readZip(r.bytes);
    expect(entries.map((e) => e.name)).toEqual(["Slides-page-01.jpg", "Slides-page-02.jpg", "Slides-page-03.jpg"]);
    expect(entries.map((e) => detectKind(e.data))).toEqual(["jpg", "jpg", "jpg"]);
    expect(entries.map((e) => e.data[12])).toEqual([1, 2, 3]);
    const start = m.starts("/v1/pdf/convert/to/jpg")[0].body!;
    expect(start.pages).toBe("0-");
    expect(typeof start.profiles).toBe("string"); // this endpoint takes profiles as a JSON string
    expect(JSON.parse(start.profiles as string)).toMatchObject({ RenderingResolution: 150, JPEGQuality: 85 });
  });

  it("single-page PNG → the .png itself, not a ZIP (from the urls array)", async () => {
    const img = png(7);
    mockFetch({
      "/v1/pdf/convert/to/png": json({ urls: [`${RESULT}/1.png`], pageCount: 1 }),
      [`${RESULT}/1.png`]: bytes(img, "image/png"),
    });
    const r = await convertToImages(IN, "Chart.pdf", "png");
    expect(r).toMatchObject({ filename: "Chart.png", mimeType: "image/png", extension: "png", pageCount: 1 });
    expect(Buffer.from(r.bytes).equals(Buffer.from(img))).toBe(true);
  });

  it("multi-page PNG → ZIP of PNGs", async () => {
    mockFetch({
      "/v1/pdf/convert/to/png": json({ urls: [`${RESULT}/1.png`, `${RESULT}/2.png`] }),
      [`${RESULT}/1.png`]: bytes(png(1)),
      [`${RESULT}/2.png`]: bytes(png(2)),
    });
    const r = await convertToImages(IN, "x.pdf", "png");
    expect(readZip(r.bytes).map((e) => detectKind(e.data))).toEqual(["png", "png"]);
  });

  it("rejects a JSON wrapper saved as an image (the old bug) instead of storing it", async () => {
    mockFetch({
      "/v1/pdf/convert/to/png": json({ url: `${RESULT}/list.json` }),
      [`${RESULT}/list.json`]: json([`${RESULT}/1.png`]),
      [`${RESULT}/1.png`]: json({ not: "an image" }),
    });
    await expect(convertToImages(IN, "x.pdf", "png")).rejects.toMatchObject({ code: "pdfco_bad_response" });
  });

  it("pads page numbers so 100+ pages sort correctly", () => {
    const r = packImages(Array.from({ length: 120 }, (_, i) => jpg(i)), "big.pdf", "jpg");
    const names = readZip(r.bytes).map((e) => e.name);
    expect(names[0]).toBe("big-page-001.jpg");
    expect(names[119]).toBe("big-page-120.jpg");
  });
});

describe("Edit PDF (mocked PDF.co)", () => {
  it("BUG-008: maps to PDF.co's field names and keeps the real edited PDF", async () => {
    const out = await textPdf(["edited"]);
    const m = mockFetch({
      "/v1/pdf/edit/add": json({ jobId: "e1" }),
      "/v1/job/check": json({ status: "success", url: `${RESULT}/e.json` }),
      [`${RESULT}/e.json`]: json({ url: `${RESULT}/e.pdf` }),
      [`${RESULT}/e.pdf`]: bytes(out),
    });
    const r = await editPdf(IN, "Contract.pdf", [
      { type: "text", text: "Approved", page: 2, x: 100, y: 50, fontSize: 14, fontColor: "dc2626", fontName: "Helvetica-BoldOblique", rotation: 90 },
      { type: "image", imageUrl: "https://storage.example/sig.png", page: 1, x: 10, y: 20, width: 120, height: 40, rotation: 0 },
    ]);
    expect(r.filename).toBe("Contract-edited.pdf");
    expect(detectKind(r.bytes)).toBe("pdf");
    const body = m.starts("/v1/pdf/edit/add")[0].body!;
    expect(body.annotations).toEqual([
      { text: "Approved", x: 100, y: 50, size: 14, color: "DC2626", fontName: "Arial", fontBold: true, fontItalic: true, pages: "1", RotationAngle: 90 },
    ]);
    expect(body.images).toEqual([{ url: "https://storage.example/sig.png", x: 10, y: 20, width: 120, height: 40, pages: "0", keepAspectRatio: false }]);
  });

  it("text-only edits send no images list", () => {
    const e = toPdfCoEdits([{ type: "text", text: "a", page: 1, x: 0, y: 0, fontSize: 12, fontColor: "000000", fontName: "Helvetica", rotation: 0 }]);
    expect(e.images).toEqual([]);
    expect(e.annotations[0]).not.toHaveProperty("fontBold");
    expect(e.annotations[0]).not.toHaveProperty("RotationAngle");
  });

  it("a page outside the document comes back as a clear 400", async () => {
    mockFetch({ "/v1/pdf/edit/add": json({ error: true, status: 449, message: "Page index is out of range" }) });
    await expect(editPdf(IN, "a.pdf", [{ type: "text", text: "a", page: 9, x: 0, y: 0, fontSize: 12, fontColor: "000000", fontName: "Helvetica", rotation: 0 }]))
      .rejects.toMatchObject({ httpStatus: 400, publicMessage: "A page number is outside this document." });
  });
});

describe("Fill PDF form", () => {
  it("lists fields locally (free) with type and page", async () => {
    const fields = await listFormFields(await formPdf());
    expect(fields).toEqual([
      { name: "full_name", type: "text", page: 0 },
      { name: "agree", type: "checkbox", page: 0 },
      { name: "city", type: "text", page: 1 },
    ]);
  });

  it("unknown field names → 400 that lists the real names", async () => {
    const fields = await listFormFields(await formPdf());
    let err: ToolError | undefined;
    try { checkFieldNames(fields, { fullname: "Ada" }); } catch (e) { err = e as ToolError; }
    expect(err?.httpStatus).toBe(400);
    expect(err?.publicMessage).toContain("fullname");
    expect(err?.publicMessage).toContain("full_name, agree, city");
  });

  it("a PDF with no form → 400 before any charge", async () => {
    const fields = await listFormFields(await textPdf(["no form here"]));
    expect(() => checkFieldNames(fields, { a: "b" })).toThrow(/no fillable form fields/);
  });

  it("an encrypted PDF → 400 password message", async () => {
    await expect(listFormFields(await encryptedPdf())).rejects.toMatchObject({ code: "password_protected", httpStatus: 400 });
  });

  it("a corrupted file → 400", async () => {
    await expect(listFormFields(new TextEncoder().encode("%PDF-1.7 garbage"))).rejects.toMatchObject({ code: "damaged_file", httpStatus: 400 });
  });

  it("BUG-005: fills via POST /v1/pdf/edit/add `fields` (not /pdf/form/fill) with page numbers", async () => {
    const out = await formPdf();
    const m = mockFetch({ "/v1/pdf/edit/add": json({ url: `${RESULT}/f.pdf` }), [`${RESULT}/f.pdf`]: bytes(out) });
    const available = await listFormFields(out);
    const r = await fillPdfForm(IN, "Application.pdf", { full_name: "Ada Lovelace", agree: "true", city: "London" }, available);
    expect(r.filename).toBe("Application-filled.pdf");
    expect((await PDFDocument.load(r.bytes)).getPageCount()).toBe(2);
    expect(m.calls.some((c) => c.url.includes("/pdf/form/fill"))).toBe(false);
    expect(m.starts("/v1/pdf/edit/add")[0].body!.fields).toEqual([
      { fieldName: "full_name", text: "Ada Lovelace", pages: "0" },
      { fieldName: "agree", text: "true", pages: "0" },
      { fieldName: "city", text: "London", pages: "1" },
    ]);
  });
});

describe("PDF to Word", () => {
  it("BUG-005: is switched off with a 503 before charging (PDF.co has no PDF→Word endpoint)", () => {
    let err: unknown;
    try { assertPdfToWordAvailable(); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(ToolUnavailableError);
    expect((err as ToolError).httpStatus).toBe(503);
    expect((err as ToolError).publicMessage).toMatch(/not been charged/);
  });
});
