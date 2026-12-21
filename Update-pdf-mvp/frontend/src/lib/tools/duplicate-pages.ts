import "server-only";
import { PDFDocument } from "pdf-lib";

function parsePageSpec(spec: string, total: number): number[] {
  const set = new Set<number>();
  for (const part of spec.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.includes("-")) {
      const [a, b] = trimmed.split("-").map((s) => parseInt(s.trim(), 10));
      if (Number.isFinite(a) && Number.isFinite(b)) {
        const lo = Math.max(1, Math.min(a, b));
        const hi = Math.min(total, Math.max(a, b));
        for (let i = lo; i <= hi; i++) set.add(i - 1);
      }
    } else {
      const n = parseInt(trimmed, 10);
      if (Number.isFinite(n) && n >= 1 && n <= total) set.add(n - 1);
    }
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * Duplicate selected pages. The duplicates are inserted immediately after
 * each source page, preserving the original document order.
 *
 * Example: doc has [A, B, C, D]; duplicating "2,4" → [A, B, B, C, D, D].
 */
export async function duplicatePages(
  buffer: ArrayBuffer,
  pages: string
): Promise<ArrayBuffer> {
  const src = await PDFDocument.load(buffer);
  const total = src.getPageCount();
  const toDup = new Set(parsePageSpec(pages, total));

  if (toDup.size === 0) {
    throw new Error("No valid pages selected for duplication");
  }

  // Build the new page order: for each original page, emit it once,
  // then emit it again if it was selected for duplication.
  const order: number[] = [];
  for (let i = 0; i < total; i++) {
    order.push(i);
    if (toDup.has(i)) order.push(i);
  }

  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, order);
  for (const p of copied) out.addPage(p);

  const bytes = await out.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
