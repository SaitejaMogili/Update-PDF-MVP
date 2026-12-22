import { pdfCoEditAdd, type PdfCoImage, type PdfCoTextAnnotation } from "@/lib/pdf-co";
import { MIME_TYPES } from "@/lib/file-output";
import { baseNameOf, type ToolOutput } from "@/lib/tools/output";

export interface EditTextAnnotation {
  type: "text";
  text: string;
  page: number;       // 1-indexed
  x: number;          // PDF points from the left edge
  y: number;          // PDF points from the top edge
  fontSize: number;
  fontColor: string;  // hex without #
  fontName: string;   // Helvetica | Helvetica-Bold | Helvetica-Oblique | Helvetica-BoldOblique
  rotation: number;
}

export interface EditImageAnnotation {
  type: "image";
  imageUrl: string;   // signed URL for PDF.co to fetch
  page: number;       // 1-indexed
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;   // only 0 is supported by PDF.co's images[]
}

export type EditAnnotation = EditTextAnnotation | EditImageAnnotation;

/**
 * Map the editor's annotations to PDF.co /v1/pdf/edit/add. The editor and PDF.co both use
 * a top-left origin in PDF points. The old code sent `page`/`fontSize`/`fontColor`, which
 * PDF.co does not read (its names are `pages`/`size`/`color`) and put images in the text list.
 */
export function toPdfCoEdits(annotations: EditAnnotation[]): { annotations: PdfCoTextAnnotation[]; images: PdfCoImage[] } {
  const texts: PdfCoTextAnnotation[] = [];
  const images: PdfCoImage[] = [];
  for (const a of annotations) {
    const pages = String(a.page - 1);
    if (a.type === "image") {
      images.push({ url: a.imageUrl, x: a.x, y: a.y, width: a.width, height: a.height, pages, keepAspectRatio: false });
    } else {
      const bold = a.fontName.includes("Bold");
      const italic = a.fontName.includes("Oblique");
      texts.push({
        text: a.text,
        x: a.x,
        y: a.y,
        size: a.fontSize,
        color: a.fontColor.toUpperCase(),
        fontName: "Arial", // PDF.co's default; same metrics as Helvetica
        ...(bold ? { fontBold: true } : {}),
        ...(italic ? { fontItalic: true } : {}),
        pages,
        ...(a.rotation ? { RotationAngle: a.rotation } : {}),
      });
    }
  }
  return { annotations: texts, images };
}

export async function editPdf(fileUrl: string, filename: string, annotations: EditAnnotation[]): Promise<ToolOutput> {
  const { bytes } = await pdfCoEditAdd(fileUrl, toPdfCoEdits(annotations));
  return { bytes, filename: `${baseNameOf(filename)}-edited.pdf`, mimeType: MIME_TYPES.pdf, extension: "pdf" };
}
