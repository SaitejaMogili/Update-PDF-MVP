import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { downloadUpload, loadUserPdf, parseJsonBody, runFileTool } from "@/lib/jobs/run-file-tool";
import { LOCAL_PDF_MAX_BYTES } from "@/lib/tools/limits";
import { baseNameOf } from "@/lib/tools/output";
import { reorderPages } from "@/lib/tools/reorder-pages";

export const runtime = "nodejs";
// Local pdf-lib work (seconds). Sets the job expiry (maxDuration + grace).
export const maxDuration = 60;

const CREDIT_COST = 1;
const TOOL = "reorder-pages";

const bodySchema = z.object({
  fileId: z.string().uuid(),
  // 1-indexed permutation of the source pages
  order: z.array(z.number().int().min(1).max(9999)).min(1).max(1000),
});

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await parseJsonBody(request, bodySchema);
  if (body instanceof NextResponse) return body;
  const { fileId, order } = body;

  const service = createServiceClient();
  const file = await loadUserPdf(service, user.id, fileId, LOCAL_PDF_MAX_BYTES);
  if (file instanceof NextResponse) return file;

  return runFileTool({
    service, userId: user.id, tool: TOOL, cost: CREDIT_COST, inputFileIds: [file.id],
    maxDurationSeconds: maxDuration,
    failureMessage: "Reorder pages failed. You have not been charged.",
    process: async () => {
      const src = await downloadUpload(service, file.storage_path);
      const buf = src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength) as ArrayBuffer;
      return {
        bytes: new Uint8Array(await reorderPages(buf, order)),
        filename: `${baseNameOf(file.filename)}-reordered.pdf`,
        mimeType: "application/pdf",
        extension: "pdf",
      };
    },
  });
}
