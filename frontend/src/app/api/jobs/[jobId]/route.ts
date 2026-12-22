import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { rpcLifecycle } from "@/lib/jobs/lifecycle";
import { EXPIRED_OUTPUT_MESSAGE, isFileExpired, signedUrlSeconds } from "@/lib/config/retention";
import { reconcileIfExpired } from "@/lib/jobs/reconcile";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ jobId: string }> }
) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { jobId } = await params;
  const service = createServiceClient();

  const { data: job, error } = await service
    .from("tool_jobs")
    .select("id, status, error_message, expires_at, output_file_id, files(storage_path, size_bytes, filename, mime_type, expires_at)")
    .eq("id", jobId)
    .eq("user_id", user.id)
    .single();

  if (error || !job) {
    return NextResponse.json({ error: "Job not found" }, { status: 404 });
  }

  // Abandoned job (server killed after charging)? Refund it now — BUG-039.
  const current = await reconcileIfExpired(job, rpcLifecycle(service));

  let downloadUrl: string | null = null;
  let outputSizeBytes: number | null = null;
  let filename: string | null = null;
  let mimeType: string | null = null;
  let errorMessage = current.error;

  if (job.status === "done" && job.output_file_id) {
    const outputFile = Array.isArray(job.files) ? job.files[0] : job.files;
    if (outputFile?.storage_path && isFileExpired(outputFile)) {
      errorMessage = EXPIRED_OUTPUT_MESSAGE; // retention over: never sign a link to it
    } else if (outputFile?.storage_path) {
      const { data: signed } = await service.storage
        .from("outputs")
        // download: sets Content-Disposition so the browser saves "report-compressed.pdf", not "<job id>.pdf"
        .createSignedUrl(outputFile.storage_path, signedUrlSeconds(outputFile), { download: outputFile.filename || true });
      downloadUrl = signed?.signedUrl ?? null;
      outputSizeBytes = outputFile.size_bytes ?? null;
      filename = outputFile.filename ?? null;
      mimeType = outputFile.mime_type ?? null;
    }
  }

  return NextResponse.json({
    jobId: job.id,
    status: current.status,
    error: errorMessage,
    downloadUrl,
    outputSizeBytes,
    filename,
    mimeType,
  });
}
