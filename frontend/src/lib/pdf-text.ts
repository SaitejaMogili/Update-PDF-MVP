import "server-only";
import { ToolError } from "@/lib/tools/errors";

export interface PageText {
  text: string;
  pageNumber: number;
}

interface TextItem {
  str?: string;
  hasEOL?: boolean;
}

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

let pdfjsPromise: Promise<PdfJs> | null = null;

/**
 * Load pdf.js for server use. Importing the worker module first registers it on
 * globalThis.pdfjsWorker, so pdf.js runs in-process without a worker file path —
 * the old `workerSrc = ""` made pdf.js refuse to start (BUG-009).
 */
function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= (async () => {
    await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
    return import("pdfjs-dist/legacy/build/pdf.mjs");
  })();
  return pdfjsPromise;
}

/** Extract text page by page, keeping pdf.js line breaks. Pages without text are skipped. */
export async function extractPdfPages(buffer: ArrayBuffer | Uint8Array): Promise<PageText[]> {
  const pdfjs = await loadPdfJs();
  const data = buffer instanceof Uint8Array ? buffer.slice() : new Uint8Array(buffer.slice(0));

  // Destroy through the loading task: works on pdf.js 5 and 6 (6 removed PDFDocumentProxy.destroy()).
  const task = pdfjs.getDocument({ data, verbosity: 0 });
  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    const name = (err as { name?: string })?.name;
    void task.destroy();
    if (name === "PasswordException") {
      throw new ToolError("password_protected", "This PDF is password-protected. Remove the password and try again.", 400);
    }
    throw new ToolError("damaged_file", "This file looks damaged or isn't a valid PDF.", 400);
  }

  try {
    const pages: PageText[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      let text = "";
      for (const item of content.items as TextItem[]) {
        if (typeof item.str !== "string") continue;
        text += item.str;
        text += item.hasEOL ? "\n" : item.str && !item.str.endsWith(" ") ? " " : "";
      }
      text = text.replace(/[ \t]+\n/g, "\n").replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
      if (text) pages.push({ text, pageNumber: i });
      page.cleanup();
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

export function pagesToText(pages: PageText[]): string {
  return pages.map((p) => p.text).join("\n\n");
}
