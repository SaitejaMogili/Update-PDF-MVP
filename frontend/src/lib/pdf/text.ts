import type { PDFFont } from "pdf-lib";

/**
 * A problem the user can fix (unsupported characters, text too long, bad date…).
 * API routes turn this into HTTP 400 with `message` and refund the credits.
 */
export class DocumentInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocumentInputError";
  }
}

const charSets = new WeakMap<PDFFont, Set<number>>();
function charSet(font: PDFFont): Set<number> {
  let set = charSets.get(font);
  if (!set) {
    set = new Set(font.getCharacterSet());
    charSets.set(font, set);
  }
  return set;
}

/**
 * Clean user text before drawing: NFC-normalise, unify line breaks, turn tabs into
 * spaces and drop invisible control / zero-width characters. Keeps "\n".
 */
export function normalizeText(value: unknown): string {
  if (value === undefined || value === null) return "";
  return String(value)
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "    ")
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F​-‍⁠﻿]/g, "");
}

/** Characters in `text` the font cannot draw (deduplicated, in order). Ignores spaces/newlines. */
export function unsupportedChars(font: PDFFont, text: string): string[] {
  const supported = charSet(font);
  const missing: string[] = [];
  for (const ch of text) {
    if (ch === " " || ch === "\n") continue;
    if (!supported.has(ch.codePointAt(0)!) && !missing.includes(ch)) missing.push(ch);
  }
  return missing;
}

/** Throw a clear DocumentInputError if the font can't draw `text`. */
export function assertPrintable(font: PDFFont, text: string, label: string): void {
  const missing = unsupportedChars(font, text);
  if (missing.length) {
    const shown = missing.slice(0, 6).join(" ") + (missing.length > 6 ? " …" : "");
    throw new DocumentInputError(
      `${label} contains characters that can't be printed yet: ${shown}. ` +
      "Supported: English and other Latin-script languages, Greek, Cyrillic and common currency symbols."
    );
  }
}

/** Largest size between `max` and `min` (step 0.5) at which `text` fits `maxWidth`, or null. */
export function fitFontSize(font: PDFFont, text: string, maxWidth: number, max: number, min: number): number | null {
  for (let size = max; size >= min; size -= 0.5) {
    if (font.widthOfTextAtSize(text, size) <= maxWidth) return size;
  }
  return null;
}

/**
 * Wrap text to `maxWidth`. Honours "\n" (blank lines are kept as ""), collapses runs of
 * spaces, and breaks words longer than a whole line (URLs, IDs) by character, so nothing
 * is ever cut off or drawn outside its box.
 */
export function wrapLines(font: PDFFont, text: string, size: number, maxWidth: number): string[] {
  const out: string[] = [];
  for (const paragraph of text.split("\n")) {
    const words = paragraph.split(/ +/).filter(Boolean);
    if (words.length === 0) {
      out.push("");
      continue;
    }
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) out.push(line);
      if (font.widthOfTextAtSize(word, size) <= maxWidth) {
        line = word;
        continue;
      }
      // Hard-break an over-long word.
      let chunk = "";
      for (const ch of word) {
        if (chunk && font.widthOfTextAtSize(chunk + ch, size) > maxWidth) {
          out.push(chunk);
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      line = chunk;
    }
    if (line) out.push(line);
  }
  // Drop trailing blank lines.
  while (out.length > 1 && out[out.length - 1] === "") out.pop();
  return out;
}

/** wrapLines, but rejects (instead of truncating) text that needs more than `maxLines`. */
export function wrapWithin(font: PDFFont, text: string, size: number, maxWidth: number, maxLines: number, label: string): string[] {
  const lines = wrapLines(font, text, size, maxWidth);
  if (lines.length > maxLines) throw new DocumentInputError(`${label} is too long to fit — please shorten it`);
  return lines;
}
