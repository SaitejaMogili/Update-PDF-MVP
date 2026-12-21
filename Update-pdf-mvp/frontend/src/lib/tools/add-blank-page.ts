import "server-only";
import { PDFDocument } from "pdf-lib";

export interface AddBlankPageOpts {
  /** 1-indexed position. 0 or "end" means append to the end. */
  position: number | "end";
  /** Optional size override; defaults to matching the previous page (or US Letter). */
  size?: "letter" | "a4" | "match";
}

const SIZES: Record<"letter" | "a4", [number, number]> = {
  letter: [612, 792],
  a4: [595.28, 841.89],
};

/**
 * Insert a blank page at the given 1-indexed position.
 * `position: "end"` or 0 appends after the last page.
 * Size defaults to "match" — copies the dimensions of the neighbouring page.
 */
export async function addBlankPage(
  buffer: ArrayBuffer,
  opts: AddBlankPageOpts
): Promise<ArrayBuffer> {
  const pdfDoc = await PDFDocument.load(buffer);
  const total = pdfDoc.getPageCount();
  const size = opts.size ?? "match";

  // Resolve insertion index (0..total)
  let insertIndex: number;
  if (opts.position === "end" || opts.position === 0) {
    insertIndex = total;
  } else {
    insertIndex = Math.max(0, Math.min(total, opts.position - 1));
  }

  // Resolve page dimensions
  let dims: [number, number];
  if (size === "letter" || size === "a4") {
    dims = SIZES[size];
  } else if (total === 0) {
    dims = SIZES.letter;
  } else {
    // Match the dimensions of the page we're inserting before, or the last page when appending
    const refIndex = insertIndex < total ? insertIndex : total - 1;
    const ref = pdfDoc.getPage(refIndex);
    const { width, height } = ref.getSize();
    dims = [width, height];
  }

  pdfDoc.insertPage(insertIndex, dims);

  const bytes = await pdfDoc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
