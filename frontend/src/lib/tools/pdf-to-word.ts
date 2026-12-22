import { ToolUnavailableError } from "@/lib/tools/errors";

/**
 * PDF.co has no PDF → Word/DOCX endpoint (checked against developer.pdf.co, 2026-12-22;
 * the old code called /pdf/convert/to/docx, which returns 404). Until a provider is
 * chosen, the tool refuses up front so nobody is charged for a conversion that can't run.
 */
export const PDF_TO_WORD_AVAILABLE = false;

export function assertPdfToWordAvailable(): void {
  if (!PDF_TO_WORD_AVAILABLE) {
    throw new ToolUnavailableError("PDF to Word is temporarily unavailable while we move it to a new conversion service. You have not been charged.");
  }
}
