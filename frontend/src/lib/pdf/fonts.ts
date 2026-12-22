import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import fontkit from "@pdf-lib/fontkit";
import type { PDFDocument, PDFFont } from "pdf-lib";

/**
 * Document fonts: Noto Sans Regular + Bold (SIL OFL 1.1), trimmed with HarfBuzz to
 * Latin, Greek, Cyrillic, punctuation and currency symbols (incl. ₹ € £ ¥ ₩).
 * See src/assets/fonts/README.md and scripts/build-fonts.mjs.
 *
 * pdf-lib's StandardFonts (Helvetica) only encode WinAnsi, which is why "⑆", "₹"
 * and "\n" crashed PDF generation (BUG-002/003/004).
 */

const FONT_DIR = path.join(process.cwd(), "src", "assets", "fonts");

let fontBytes: Promise<{ regular: Uint8Array; bold: Uint8Array }> | null = null;

function loadFontBytes() {
  if (!fontBytes) {
    fontBytes = Promise.all([
      readFile(path.join(FONT_DIR, "NotoSans-Regular-subset.ttf")),
      readFile(path.join(FONT_DIR, "NotoSans-Bold-subset.ttf")),
    ]).then(([regular, bold]) => ({ regular, bold }));
    // Don't cache a failed read forever.
    fontBytes.catch(() => { fontBytes = null; });
  }
  return fontBytes;
}

export interface DocumentFonts {
  regular: PDFFont;
  bold: PDFFont;
}

/** Embed Noto Sans regular + bold. Each PDF only carries the glyphs it uses. */
export async function embedDocumentFonts(doc: PDFDocument): Promise<DocumentFonts> {
  doc.registerFontkit(fontkit);
  const { regular, bold } = await loadFontBytes();
  return {
    regular: await doc.embedFont(regular, { subset: true }),
    bold: await doc.embedFont(bold, { subset: true }),
  };
}
