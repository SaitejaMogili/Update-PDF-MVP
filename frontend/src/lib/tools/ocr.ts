import { pdfCoOcr } from "@/lib/pdf-co";
import { MIME_TYPES } from "@/lib/file-output";
import { baseNameOf, type ToolOutput } from "@/lib/tools/output";

/** OCR languages offered in the UI (Tesseract codes, as PDF.co expects). */
export const OCR_LANGUAGES = ["eng", "fra", "deu", "spa", "por", "ita", "nld", "rus", "chi_sim", "jpn", "kor", "ara"] as const;

/** Make a scanned PDF searchable via PDF.co. `fileUrl` is a short-lived signed URL. */
export async function runOcr(fileUrl: string, filename: string, language = "eng"): Promise<ToolOutput> {
  const { bytes } = await pdfCoOcr(fileUrl, language);
  return { bytes, filename: `${baseNameOf(filename)}-searchable.pdf`, mimeType: MIME_TYPES.pdf, extension: "pdf" };
}
