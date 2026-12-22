import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { loadUserPdf, parseJsonBody, runFileTool, signUpload } from "@/lib/jobs/run-file-tool";
import { PDFCO_MAX_INPUT_BYTES } from "@/lib/pdf-co";
import { protectPdf } from "@/lib/tools/protect";

// PDF.co jobs can take up to ~3 minutes; the client gives up after 240 s.
export const maxDuration = 300;
export const runtime = "nodejs";

const TOOL = "protect";
const CREDIT_COST = 1;
const bodySchema = z.object({
  fileId: z.string().uuid(),
  password: z.string().min(4, "Password must be at least 4 characters").max(64),
}).strict();

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await parseJsonBody(request, bodySchema);
  if (body instanceof NextResponse) return body;

  const service = createServiceClient();
  const file = await loadUserPdf(service, user.id, body.fileId, PDFCO_MAX_INPUT_BYTES);
  if (file instanceof NextResponse) return file;

  return runFileTool({
    maxDurationSeconds: maxDuration,
    service, userId: user.id, tool: TOOL, cost: CREDIT_COST, inputFileIds: [file.id],
    // No params: the password must never be stored on the job row.
    failureMessage: "Protecting the PDF failed. You have not been charged.",
    process: async () => protectPdf(await signUpload(service, file.storage_path), file.filename, body.password),
  });
}
