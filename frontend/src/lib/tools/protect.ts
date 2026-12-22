import { pdfCoProtect } from "@/lib/pdf-co";
import { MIME_TYPES } from "@/lib/file-output";
import { baseNameOf, type ToolOutput } from "@/lib/tools/output";

/** Password-protect a PDF via PDF.co. The password is sent to PDF.co only — never stored or logged. */
export async function protectPdf(fileUrl: string, filename: string, password: string): Promise<ToolOutput> {
  const { bytes } = await pdfCoProtect(fileUrl, password);
  return { bytes, filename: `${baseNameOf(filename)}-protected.pdf`, mimeType: MIME_TYPES.pdf, extension: "pdf" };
}
