import { pdfCoToImages } from "@/lib/pdf-co";
import { createZip, MIME_TYPES } from "@/lib/file-output";
import { baseNameOf, type ToolOutput } from "@/lib/tools/output";

/**
 * Convert every page of a PDF to an image via PDF.co.
 * One page → the image itself. Several pages → a ZIP with page-01.jpg, page-02.jpg, …
 */
export async function convertToImages(fileUrl: string, filename: string, format: "jpg" | "png"): Promise<ToolOutput & { pageCount: number }> {
  const { images } = await pdfCoToImages(fileUrl, format);
  return packImages(images, filename, format);
}

export function packImages(images: Uint8Array[], filename: string, format: "jpg" | "png"): ToolOutput & { pageCount: number } {
  const base = baseNameOf(filename);
  if (images.length === 1) {
    return { bytes: images[0], filename: `${base}.${format}`, mimeType: MIME_TYPES[format], extension: format, pageCount: 1 };
  }
  const width = Math.max(2, String(images.length).length);
  const zip = createZip(images.map((data, i) => ({ name: `${base}-page-${String(i + 1).padStart(width, "0")}.${format}`, data })));
  return { bytes: zip, filename: `${base}-${format}-images.zip`, mimeType: MIME_TYPES.zip, extension: "zip", pageCount: images.length };
}

/** Kept for existing imports. */
export async function convertToJpg(fileUrl: string, filename = "document.pdf") {
  return convertToImages(fileUrl, filename, "jpg");
}
