import { extractPdfPages, pagesToText } from "@/lib/pdf-text";
import { ToolError } from "@/lib/tools/errors";
import { baseNameOf, type ToolOutput } from "@/lib/tools/output";

/**
 * Extract the text layer of a PDF locally with pdf.js (no external API, no OCR).
 * "plain": pages separated by a blank line. "paged": each page starts with "--- Page N ---".
 */
export async function pdfToText(pdfBytes: Uint8Array, filename: string, format: "plain" | "paged"): Promise<ToolOutput & { pagesWithText: number }> {
  const pages = await extractPdfPages(pdfBytes);
  if (pages.length === 0) {
    throw new ToolError("no_text_layer", "No selectable text was found — this PDF may be a scan. Run OCR first, then try again.", 422);
  }
  const text = format === "paged"
    ? pages.map((p) => `--- Page ${p.pageNumber} ---\n\n${p.text}`).join("\n\n")
    : pagesToText(pages);
  // UTF-8 BOM so Notepad and Excel detect the encoding of accented text.
  const body = new TextEncoder().encode(text + "\n");
  const bytes = new Uint8Array(body.length + 3);
  bytes.set([0xef, 0xbb, 0xbf]);
  bytes.set(body, 3);
  return { bytes, filename: `${baseNameOf(filename)}.txt`, mimeType: "text/plain; charset=utf-8", extension: "txt", pagesWithText: pages.length };
}
