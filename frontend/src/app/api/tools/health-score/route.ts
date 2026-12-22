import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { downloadUpload, runJob } from "@/lib/jobs/run-file-tool";
import { EXPIRED_FILE_MESSAGE, isFileExpired } from "@/lib/config/retention";
import { healthScorePdf } from "@/lib/tools/health-score";

export const runtime = "nodejs";
// OpenAI calls time out at 240 s; the job expires at maxDuration + grace.
export const maxDuration = 300;

const CREDIT_COST = 5;
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB

const bodySchema = z.object({
  fileId: z.string().uuid(),
});

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const { fileId } = parsed.data;
  const service = createServiceClient();

  const { data: file, error: fileError } = await service
    .from("files")
    .select("id, storage_path, filename, size_bytes, expires_at")
    .eq("id", fileId)
    .eq("user_id", user.id)
    .single();

  if (fileError || !file) {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }
  if (isFileExpired(file)) return NextResponse.json({ error: EXPIRED_FILE_MESSAGE }, { status: 410 });

  if ((file.size_bytes ?? 0) > MAX_FILE_SIZE) {
    return NextResponse.json(
      { error: "File too large (max 10 MB for Document Health Score)" },
      { status: 413 }
    );
  }

  return runJob({
    service, userId: user.id, tool: "health-score", cost: CREDIT_COST, inputFileIds: [fileId],
    maxDurationSeconds: maxDuration,
    failureMessage: "Health score analysis failed",
    work: async (jobId) => {
      const pdfBytes = await downloadUpload(service, file.storage_path);
      const result = await healthScorePdf(pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength) as ArrayBuffer);
      return {
        outputFileId: null, // the result is returned in the response, not stored as a file
        respond: () => NextResponse.json({ jobId, status: "done", result }, { status: 200 }),
      };
    },
  });
}
