import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { downloadUpload, loadUserFiles, parseJsonBody, runFileTool } from "@/lib/jobs/run-file-tool";
import { mergePdfs } from "@/lib/tools/merge";

export const runtime = "nodejs";
// Local pdf-lib work (seconds). Sets the job expiry (maxDuration + grace).
export const maxDuration = 60;

const CREDIT_COST = 1;

const bodySchema = z.object({
  fileIds: z
    .array(z.string().uuid())
    .min(2, "At least 2 files required")
    .max(20, "Maximum 20 files"),
});

const toArrayBuffer = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await parseJsonBody(request, bodySchema);
  if (body instanceof NextResponse) return body;

  const service = createServiceClient();
  // Order follows the request (it previously followed the database's order).
  const files = await loadUserFiles(service, user.id, body.fileIds);
  if (files instanceof NextResponse) return files;

  return runFileTool({
    service, userId: user.id, tool: "merge", cost: CREDIT_COST, inputFileIds: body.fileIds,
    maxDurationSeconds: maxDuration,
    failureMessage: "Merge failed. You have not been charged.",
    process: async () => {
      const buffers: ArrayBuffer[] = [];
      for (const file of files) buffers.push(toArrayBuffer(await downloadUpload(service, file.storage_path)));
      return { bytes: new Uint8Array(await mergePdfs(buffers)), filename: "merged.pdf", mimeType: "application/pdf", extension: "pdf" };
    },
  });
}
