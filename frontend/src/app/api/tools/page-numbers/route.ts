import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { downloadUpload, loadUserPdf, parseJsonBody, runFileTool } from "@/lib/jobs/run-file-tool";
import { LOCAL_PDF_MAX_BYTES } from "@/lib/tools/limits";
import { baseNameOf } from "@/lib/tools/output";
import { addPageNumbers } from "@/lib/tools/page-numbers";

export const runtime = "nodejs";
// Local pdf-lib work (seconds). Sets the job expiry (maxDuration + grace).
export const maxDuration = 60;

const CREDIT_COST = 1;
const TOOL = "page-numbers";

const bodySchema = z.object({
  fileId: z.string().uuid(),
  position: z.enum(["header", "footer"]).default("footer"),
  alignment: z.enum(["left", "center", "right"]).default("center"),
  startAt: z.number().int().min(1).max(9999).default(1),
  fontSize: z.number().int().min(6).max(48).default(10),
  prefix: z.string().max(20).default(""),
});

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await parseJsonBody(request, bodySchema);
  if (body instanceof NextResponse) return body;
  const { fileId, ...opts } = body;

  const service = createServiceClient();
  const file = await loadUserPdf(service, user.id, fileId, LOCAL_PDF_MAX_BYTES);
  if (file instanceof NextResponse) return file;

  return runFileTool({
    service, userId: user.id, tool: TOOL, cost: CREDIT_COST, inputFileIds: [file.id],
    maxDurationSeconds: maxDuration,
    failureMessage: "Page numbering failed. You have not been charged.",
    process: async () => {
      const src = await downloadUpload(service, file.storage_path);
      const buf = src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength) as ArrayBuffer;
      return {
        bytes: new Uint8Array(await addPageNumbers(buf, opts)),
        filename: `${baseNameOf(file.filename)}-numbered.pdf`,
        mimeType: "application/pdf",
        extension: "pdf",
      };
    },
  });
}
