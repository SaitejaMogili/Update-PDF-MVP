import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { downloadUpload, loadUserPdf, parseJsonBody, runFileTool } from "@/lib/jobs/run-file-tool";
import { pdfToText } from "@/lib/tools/pdf-to-text";

export const maxDuration = 120;
export const runtime = "nodejs";

const TOOL = "pdf-to-text";
const CREDIT_COST = 1;
/** Processed in memory on our server, so the limit is the upload limit (50 MB). */
const MAX_BYTES = 50 * 1024 * 1024;

const bodySchema = z.object({
  fileId: z.string().uuid(),
  /** "plain" outputs a single .txt; "paged" prefixes each page with --- Page N --- */
  format: z.enum(["plain", "paged"]).default("plain"),
}).strict();

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await parseJsonBody(request, bodySchema);
  if (body instanceof NextResponse) return body;

  const service = createServiceClient();
  const file = await loadUserPdf(service, user.id, body.fileId, MAX_BYTES);
  if (file instanceof NextResponse) return file;

  return runFileTool({
    maxDurationSeconds: maxDuration,
    service, userId: user.id, tool: TOOL, cost: CREDIT_COST, inputFileIds: [file.id], params: { format: body.format },
    failureMessage: "Text extraction failed. You have not been charged.",
    process: async () => pdfToText(await downloadUpload(service, file.storage_path), file.filename, body.format),
  });
}
