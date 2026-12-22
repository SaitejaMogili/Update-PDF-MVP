import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { loadUserPdf, parseJsonBody, runFileTool, signUpload } from "@/lib/jobs/run-file-tool";
import { PDFCO_MAX_INPUT_BYTES } from "@/lib/pdf-co";
import { downloadUpload, publicError } from "@/lib/jobs/run-file-tool";
import { checkFieldNames, fillPdfForm, listFormFields } from "@/lib/tools/fill-form";

// PDF.co jobs can take up to ~3 minutes; the client gives up after 240 s.
export const maxDuration = 300;
export const runtime = "nodejs";

const TOOL = "fill-form";
const CREDIT_COST = 1;
/** The PDF is also read on our server to check field names, so keep to the upload limit. */
const MAX_BYTES = 50 * 1024 * 1024;

const bodySchema = z.object({
  fileId: z.string().uuid(),
  fields: z.record(z.string().min(1).max(200), z.string().max(5000))
    .refine((r) => Object.keys(r).length > 0, "At least one field is required")
    .refine((r) => Object.keys(r).length <= 500, "At most 500 fields"),
}).strict();

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await parseJsonBody(request, bodySchema);
  if (body instanceof NextResponse) return body;

  const service = createServiceClient();
  const file = await loadUserPdf(service, user.id, body.fileId, Math.min(MAX_BYTES, PDFCO_MAX_INPUT_BYTES));
  if (file instanceof NextResponse) return file;

  // Free local check before charging: is it a readable, unlocked PDF with these field names?
  let available;
  try {
    available = await listFormFields(await downloadUpload(service, file.storage_path));
    checkFieldNames(available, body.fields);
  } catch (err) {
    const pub = publicError(err, "We couldn't read this PDF's form fields.");
    return NextResponse.json({ error: pub.message }, { status: pub.status });
  }

  return runFileTool({
    maxDurationSeconds: maxDuration,
    service, userId: user.id, tool: TOOL, cost: CREDIT_COST, inputFileIds: [file.id],
    failureMessage: "Filling the form failed. You have not been charged.",
    process: async () => fillPdfForm(await signUpload(service, file.storage_path), file.filename, body.fields, available),
  });
}
