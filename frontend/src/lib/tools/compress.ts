import { pdfCoCompress } from "@/lib/pdf-co";
import { MIME_TYPES } from "@/lib/file-output";
import { baseNameOf, type ToolOutput } from "@/lib/tools/output";

/**
 * Compress a PDF via PDF.co (POST /v2/pdf/compress, "medium" level).
 * `fileUrl` is a short-lived signed URL PDF.co can fetch.
 */
export async function compressPdf(fileUrl: string, filename: string): Promise<ToolOutput & { pageCount?: number }> {
  const { bytes, result } = await pdfCoCompress(fileUrl, "medium");
  return {
    bytes,
    filename: `${baseNameOf(filename)}-compressed.pdf`,
    mimeType: MIME_TYPES.pdf,
    extension: "pdf",
    pageCount: result.pageCount,
  };
}
