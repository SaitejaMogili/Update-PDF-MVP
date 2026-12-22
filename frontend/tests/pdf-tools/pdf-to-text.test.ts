/**
 * REAL local tests (no mocks, no network): PDF to Text runs pdf.js on our own server.
 */
import { describe, expect, it } from "vitest";
import { pdfToText } from "@/lib/tools/pdf-to-text";
import { extractPdfPages } from "@/lib/pdf-text";
import { createDocument, saveDocument } from "@/lib/pdf/engine";
import { encryptedPdf, imageOnlyPdf, textPdf } from "./fixtures";

const decode = (b: Uint8Array) => {
  expect([...b.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // UTF-8 BOM
  return new TextDecoder().decode(b.subarray(3));
};

describe("PDF to Text (real pdf.js, local)", () => {
  it("BUG-009: pdf.js starts on the server (no worker path needed)", async () => {
    const pages = await extractPdfPages(await textPdf(["Hello"]));
    expect(pages).toEqual([{ text: "Hello", pageNumber: 1 }]);
  });

  it("single page keeps line breaks", async () => {
    const r = await pdfToText(await textPdf(["Invoice 1042\nTotal due: 99.00\nThank you"]), "inv.pdf", "plain");
    expect(r).toMatchObject({ filename: "inv.txt", mimeType: "text/plain; charset=utf-8", extension: "txt", pagesWithText: 1 });
    expect(decode(r.bytes)).toBe("Invoice 1042\nTotal due: 99.00\nThank you\n");
  });

  it("multi-page plain and paged formats", async () => {
    const pdf = await textPdf(["Alpha page", "Beta page", "Gamma page"]);
    expect(decode((await pdfToText(pdf, "a.pdf", "plain")).bytes)).toBe("Alpha page\n\nBeta page\n\nGamma page\n");
    expect(decode((await pdfToText(pdf, "a.pdf", "paged")).bytes))
      .toBe("--- Page 1 ---\n\nAlpha page\n\n--- Page 2 ---\n\nBeta page\n\n--- Page 3 ---\n\nGamma page\n");
  });

  it("skips blank pages but keeps true page numbers", async () => {
    const r = await pdfToText(await textPdf(["First", "", "Third"]), "a.pdf", "paged");
    expect(decode(r.bytes)).toContain("--- Page 3 ---\n\nThird");
    expect(r.pagesWithText).toBe(2);
  });

  it("Unicode text (₹, accents, Cyrillic) survives", async () => {
    const { doc, fonts } = await createDocument("t");
    doc.addPage([612, 792]).drawText("Total ₹1,234.50 — café Ødegaard Привет", { x: 72, y: 700, size: 12, font: fonts.regular });
    const r = await pdfToText(new Uint8Array(await saveDocument(doc)), "u.pdf", "plain");
    expect(decode(r.bytes).trim()).toBe("Total ₹1,234.50 — café Ødegaard Привет");
  });

  it("a scanned/image-only PDF → 422 telling the user to run OCR", async () => {
    await expect(pdfToText(await imageOnlyPdf(), "scan.pdf", "plain")).rejects.toMatchObject({ code: "no_text_layer", httpStatus: 422 });
  });

  it("a corrupted file → 400", async () => {
    await expect(pdfToText(new TextEncoder().encode("not a pdf at all"), "x.pdf", "plain")).rejects.toMatchObject({ code: "damaged_file", httpStatus: 400 });
  });

  it("an encrypted file → 400 password message", async () => {
    await expect(pdfToText(await encryptedPdf(), "x.pdf", "plain")).rejects.toMatchObject({ code: "password_protected", httpStatus: 400 });
  });
});
