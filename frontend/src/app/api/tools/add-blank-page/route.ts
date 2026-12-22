import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { downloadUpload, loadUserPdf, parseJsonBody, runFileTool } from "@/lib/jobs/run-file-tool";
import { LOCAL_PDF_MAX_BYTES } from "@/lib/tools/limits";
import { baseNameOf } from "@/lib/tools/output";
import { addBlankPage } from "@/lib/tools/add-blank-page";

export const runtime = "nodejs";
// Local pdf-lib work (seconds). Sets the job expiry (maxDuration + grace).
export const maxDuration = 60;

const CREDIT_COST = 1;
const TOOL = "add-blank-page";

const bodySchema = z.object({
  fileId: z.string().uuid(),
  // 1-indexed page number, or 0 / "end" to append
  position: z.union([z.number().int().min(0).max(9999), z.literal("end")]),
  size: z.enum(["letter", "a4", "match"]).default("match"),
});

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await parseJsonBody(request, bodySchema);
  if (body instanceof NextResponse) return body;
  const { fileId, position, size } = body;

  const service = createServiceClient();
  const file = await loadUserPdf(service, user.id, fileId, LOCAL_PDF_MAX_BYTES);
  if (file instanceof NextResponse) return file;

  return runFileTool({
    service, userId: user.id, tool: TOOL, cost: CREDIT_COST, inputFileIds: [file.id],
    maxDurationSeconds: maxDuration,
    failureMessage: "Add blank page failed. You have not been charged.",
    process: async () => {
      const src = await downloadUpload(service, file.storage_path);
      const buf = src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength) as ArrayBuffer;
      return {
        bytes: new Uint8Array(await addBlankPage(buf, { position, size })),
        filename: `${baseNameOf(file.filename)}-with-blank.pdf`,
        mimeType: "application/pdf",
        extension: "pdf",
      };
    },
  });
}
