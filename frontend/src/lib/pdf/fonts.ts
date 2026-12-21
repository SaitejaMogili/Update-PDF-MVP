import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import fontkit from "@pdf-lib/fontkit";
import type { PDFDocument, PDFFont } from "pdf-lib";

/**
 * Unicode-capable fonts for pdf-lib.
 *
 * pdf-lib's built-in StandardFonts only support WinAnsi (basic Latin-1), which is
 * why characters like "⑆", "₹" or "\n" crashed PDF generation (BUG-002/003/004).
 * Liberation Sans (SIL OFL 1.1, see src/assets/fonts/README.md) covers Latin,
 * Greek, Cyrillic and $ € £ ¥ — but not ₹ or Indic scripts.
 */

const FONT_DIR = path.join(process.cwd(), "src", "assets", "fonts");

let fontBytes: Promise<{ regular: Uint8Array; bold: Uint8Array }> | null = null;

function loadFontBytes() {
  if (!fontBytes) {
    fontBytes = Promise.all([
      readFile(path.join(FONT_DIR, "LiberationSans-Regular.ttf")),
      readFile(path.join(FONT_DIR, "LiberationSans-Bold.ttf")),
    ]).then(([regular, bold]) => ({ regular, bold }));
    // Don't cache a failed read forever.
    fontBytes.catch(() => { fontBytes = null; });
  }
  return fontBytes;
}

export interface UnicodeFonts {
  regular: PDFFont;
  bold: PDFFont;
}

/** Embed Liberation Sans (regular + bold), subset to the glyphs actually used. */
export async function embedUnicodeFonts(doc: PDFDocument): Promise<UnicodeFonts> {
  doc.registerFontkit(fontkit);
  const { regular, bold } = await loadFontBytes();
  return {
    regular: await doc.embedFont(regular, { subset: true }),
    bold: await doc.embedFont(bold, { subset: true }),
  };
}

/** Characters in `text` that `font` has no glyph for (deduplicated, in order). */
export function unsupportedChars(font: PDFFont, text: string): string[] {
  const supported = new Set(font.getCharacterSet());
  const missing: string[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0x20) continue;
    if (!supported.has(cp) && !missing.includes(ch)) missing.push(ch);
  }
  return missing;
}

/** Largest font size between `max` and `min` (step 0.5) at which `text` fits `maxWidth`, or null. */
export function fitFontSize(font: PDFFont, text: string, maxWidth: number, max: number, min: number): number | null {
  for (let size = max; size >= min; size -= 0.5) {
    if (font.widthOfTextAtSize(text, size) <= maxWidth) return size;
  }
  return null;
}

/** Greedy word wrap into at most `maxLines` lines of `maxWidth`; null if it doesn't fit. */
export function wrapText(font: PDFFont, text: string, size: number, maxWidth: number, maxLines: number): string[] | null {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) <= maxWidth) {
      line = next;
    } else {
      if (!line) return null; // a single word wider than the line
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines.length <= maxLines ? lines : null;
}
