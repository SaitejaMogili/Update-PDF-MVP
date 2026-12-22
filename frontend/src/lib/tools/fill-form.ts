import { PDFDocument, PDFCheckBox, PDFDropdown, PDFRadioGroup, PDFTextField, PDFOptionList } from "pdf-lib";
import { pdfCoEditAdd } from "@/lib/pdf-co";
import { MIME_TYPES } from "@/lib/file-output";
import { ToolError } from "@/lib/tools/errors";
import { baseNameOf, type ToolOutput } from "@/lib/tools/output";

export interface FormFieldInfo {
  name: string;
  type: "text" | "checkbox" | "radio" | "dropdown" | "list" | "other";
  /** 0-based index of the first page the field appears on, when known. */
  page?: number;
}

/**
 * Read a PDF's form fields locally with pdf-lib (free, no API call). Used to check the
 * request before any credits are charged.
 */
export async function listFormFields(pdfBytes: Uint8Array): Promise<FormFieldInfo[]> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(pdfBytes, { updateMetadata: false });
  } catch (err) {
    // pdf-lib's EncryptedPDFError doesn't survive `instanceof` (ES5 build), so match its message.
    if (/encrypted/i.test(String((err as Error)?.message))) {
      throw new ToolError("password_protected", "This PDF is password-protected. Remove the password and try again.", 400);
    }
    throw new ToolError("damaged_file", "This file looks damaged or isn't a valid PDF.", 400);
  }
  try {
    return readFields(doc);
  } catch {
    // pdf-lib parses broken files leniently; a broken page tree or form shows up here.
    throw new ToolError("damaged_file", "This file looks damaged or isn't a valid PDF.", 400);
  }
}

function readFields(doc: PDFDocument): FormFieldInfo[] {
  const pageRefs = doc.getPages().map((p) => p.ref);
  return doc.getForm().getFields().map((f) => {
    const type: FormFieldInfo["type"] =
      f instanceof PDFTextField ? "text"
      : f instanceof PDFCheckBox ? "checkbox"
      : f instanceof PDFRadioGroup ? "radio"
      : f instanceof PDFDropdown ? "dropdown"
      : f instanceof PDFOptionList ? "list"
      : "other";
    const widgetPage = f.acroField.getWidgets()[0]?.P();
    const page = widgetPage ? pageRefs.findIndex((r) => r === widgetPage) : -1;
    return { name: f.getName(), type, ...(page >= 0 ? { page } : {}) };
  });
}

/** Check requested field names against the PDF's fields. Throws a user-facing 400 if any don't match. */
export function checkFieldNames(available: FormFieldInfo[], requested: Record<string, string>): void {
  if (available.length === 0) {
    throw new ToolError("no_form_fields", "This PDF has no fillable form fields.", 400);
  }
  const names = new Set(available.map((f) => f.name));
  const unknown = Object.keys(requested).filter((n) => !names.has(n));
  if (unknown.length) {
    const sample = available.slice(0, 15).map((f) => f.name).join(", ");
    const more = available.length > 15 ? `, … (${available.length} in total)` : "";
    throw new ToolError(
      "unknown_form_fields",
      `These fields aren't in the PDF: ${unknown.slice(0, 5).join(", ")}${unknown.length > 5 ? ", …" : ""}. Fields in this PDF: ${sample}${more}.`,
      400,
    );
  }
}

/**
 * Fill form fields via PDF.co POST /v1/pdf/edit/add `fields` (the old code called
 * /pdf/form/fill, which doesn't exist). Checkboxes: "true"/"false"; radio/dropdown: the option value.
 */
export async function fillPdfForm(fileUrl: string, filename: string, fields: Record<string, string>, available: FormFieldInfo[]): Promise<ToolOutput> {
  const pageOf = new Map(available.map((f) => [f.name, f.page]));
  const { bytes } = await pdfCoEditAdd(fileUrl, {
    fields: Object.entries(fields).map(([fieldName, text]) => {
      const page = pageOf.get(fieldName);
      return { fieldName, text, ...(page !== undefined ? { pages: String(page) } : {}) };
    }),
  });
  return { bytes, filename: `${baseNameOf(filename)}-filled.pdf`, mimeType: MIME_TYPES.pdf, extension: "pdf" };
}
