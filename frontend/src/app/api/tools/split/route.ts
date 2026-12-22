import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { downloadUpload, loadUserPdf, parseJsonBody, runFileTool } from "@/lib/jobs/run-file-tool";
import { LOCAL_PDF_MAX_BYTES } from "@/lib/tools/limits";
import { PDFDocument } from "pdf-lib";
import { splitPdf, parsePageSpec } from "@/lib/tools/split";

export const runtime = "nodejs";
// Local pdf-lib work (seconds). Sets the job expiry (maxDuration + grace).
export const maxDuration = 60;

const CREDIT_COST = 1;

const bodySchema = z.object({
  fileId: z.string().uuid(),
  pageSpec: z.string().min(1).max(200),
});

const toArrayBuffer = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await parseJsonBody(request, bodySchema);
  if (body instanceof NextResponse) return body;
  const { fileId, pageSpec } = body;

  const service = createServiceClient();
  const file = await loadUserPdf(service, user.id, fileId, LOCAL_PDF_MAX_BYTES);
  if (file instanceof NextResponse) return file;

  // Validate the page range against the real page count BEFORE charging (unchanged).
  let pdfBytes: ArrayBuffer;
  let pages: number[] | null;
  let totalPages: number;
  try {
    pdfBytes = toArrayBuffer(await downloadUpload(service, file.storage_path));
    const doc = await PDFDocument.load(pdfBytes);
    totalPages = doc.getPageCount();
    pages = parsePageSpec(pageSpec, totalPages);
  } catch {
    return NextResponse.json({ error: "We couldn't read this PDF. It may be damaged or password-protected." }, { status: 400 });
  }
  if (!pages || pages.length === 0) {
    return NextResponse.json(
      { error: `Invalid page range. File has ${totalPages} page${totalPages !== 1 ? "s" : ""}.` },
      { status: 400 }
    );
  }
  const selected = pages;

  return runFileTool({
    service, userId: user.id, tool: "split", cost: CREDIT_COST, inputFileIds: [fileId],
    maxDurationSeconds: maxDuration,
    failureMessage: "Split failed. You have not been charged.",
    process: async () => {
      const safeSpec = pageSpec.replace(/[^0-9,\-]/g, "").slice(0, 30);
      return { bytes: new Uint8Array(await splitPdf(pdfBytes, selected)), filename: `split-p${safeSpec}.pdf`, mimeType: "application/pdf", extension: "pdf" };
    },
  });
}
