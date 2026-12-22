import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { downloadUpload, loadUserPdf, parseJsonBody, runFileTool } from "@/lib/jobs/run-file-tool";
import { LOCAL_PDF_MAX_BYTES } from "@/lib/tools/limits";
import { baseNameOf } from "@/lib/tools/output";
import { watermarkPdf } from "@/lib/tools/watermark";

export const runtime = "nodejs";
// Local pdf-lib work (seconds). Sets the job expiry (maxDuration + grace).
export const maxDuration = 60;

const CREDIT_COST = 1;
const TOOL = "watermark";

const bodySchema = z.object({
  fileId: z.string().uuid(),
  text: z.string().min(1).max(60),
  opacity: z.number().min(0.05).max(1).default(0.2),
  // 6-char hex without leading '#'
  color: z.string().regex(/^[0-9A-Fa-f]{6}$/).default("9CA3AF"),
});

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await parseJsonBody(request, bodySchema);
  if (body instanceof NextResponse) return body;
  const { fileId, text, opacity, color } = body;

  const service = createServiceClient();
  const file = await loadUserPdf(service, user.id, fileId, LOCAL_PDF_MAX_BYTES);
  if (file instanceof NextResponse) return file;

  return runFileTool({
    service, userId: user.id, tool: TOOL, cost: CREDIT_COST, inputFileIds: [file.id],
    maxDurationSeconds: maxDuration,
    failureMessage: "Watermark failed. You have not been charged.",
    process: async () => {
      const src = await downloadUpload(service, file.storage_path);
      const buf = src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength) as ArrayBuffer;
      return {
        bytes: new Uint8Array(await watermarkPdf(buf, text, opacity, color)),
        filename: `${baseNameOf(file.filename)}-watermarked.pdf`,
        mimeType: "application/pdf",
        extension: "pdf",
      };
    },
  });
}
