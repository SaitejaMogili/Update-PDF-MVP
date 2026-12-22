import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";

const require_ = createRequire(import.meta.url);
const SAMPLES = process.env.DOC_SAMPLES_DIR;

/** Write a sample PDF to $DOC_SAMPLES_DIR/<group>/<name>.pdf when that variable is set. */
export function writeSample(group: string, name: string, bytes: ArrayBuffer) {
  if (!SAMPLES) return;
  const dir = path.join(SAMPLES, group);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${name}.pdf`), Buffer.from(bytes));
}

/**
 * Re-open a PDF with pdf-lib (structure) and pdf.js (text, as Firefox would read it),
 * and check every ToUnicode map is spec-valid (≤100 entries per bfchar block).
 */
export async function inspectPdf(bytes: ArrayBuffer) {
  const lib = await PDFDocument.load(bytes);
  const { width, height } = lib.getPage(0).getSize();

  let maxBfchar = 0;
  for (const [, obj] of lib.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    let text = "";
    try { text = Buffer.from(decodePDFRawStream(obj).decode()).toString("latin1"); } catch { continue; }
    for (const m of text.matchAll(/(\d+) beginbfchar/g)) maxBfchar = Math.max(maxBfchar, Number(m[1]));
  }

  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(require_.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs")).href;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes.slice(0)), useSystemFonts: false }).promise;
  const pageTexts: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pageTexts.push(content.items.map((it) => ("str" in it ? it.str : "")).join(" "));
  }
  if (maxBfchar > 100) throw new Error(`ToUnicode block has ${maxBfchar} entries (max 100)`);
  return { pages: lib.getPageCount(), width, height, pageTexts, text: pageTexts.join(" "), bytes: bytes.byteLength };
}
