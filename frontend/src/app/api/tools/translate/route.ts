import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { downloadUpload, runJob, signOutput, storeOutput } from "@/lib/jobs/run-file-tool";
import { EXPIRED_FILE_MESSAGE, isFileExpired } from "@/lib/config/retention";
import { translatePdf, LANGUAGES } from "@/lib/tools/translate";

export const runtime = "nodejs";
// OpenAI calls time out at 240 s; the job expires at maxDuration + grace.
export const maxDuration = 300;

const CREDIT_COST = 5;
const MAX_FILE_SIZE = 10 * 1024 * 1024;

const bodySchema = z.object({
  fileId: z.string().uuid(),
  targetLang: z.enum(Object.keys(LANGUAGES) as [string, ...string[]]),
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

  const { fileId, targetLang } = parsed.data;
  const service = createServiceClient();

  const { data: file } = await service
    .from("files")
    .select("id, storage_path, filename, size_bytes, expires_at")
    .eq("id", fileId)
    .eq("user_id", user.id)
    .single();

  if (!file) return NextResponse.json({ error: "File not found" }, { status: 404 });
  if (isFileExpired(file)) return NextResponse.json({ error: EXPIRED_FILE_MESSAGE }, { status: 410 });
  if ((file.size_bytes ?? 0) > MAX_FILE_SIZE) {
    return NextResponse.json({ error: "File too large (max 10 MB)" }, { status: 413 });
  }

  const langSuffix = LANGUAGES[targetLang as keyof typeof LANGUAGES].toLowerCase().replace(/\s+/g, "-");
  const filename = `${file.filename.replace(/\.pdf$/i, "")}-${langSuffix}.pdf`;

  return runJob({
    service, userId: user.id, tool: "translate", cost: CREDIT_COST, inputFileIds: [fileId],
    params: { targetLang },
    maxDurationSeconds: maxDuration,
    failureMessage: "Translation failed",
    work: async (jobId) => {
      const pdfBytes = await downloadUpload(service, file.storage_path);
      const translated = await translatePdf(
        pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength) as ArrayBuffer,
        targetLang as keyof typeof LANGUAGES,
        file.filename
      );
      const stored = await storeOutput(service, user.id, jobId,
        { bytes: new Uint8Array(translated), filename, mimeType: "application/pdf", extension: "pdf" }, "Translation failed");
      return {
        outputFileId: stored.fileId,
        discard: stored.discard,
        respond: async () => NextResponse.json({
          jobId,
          status: "done",
          downloadUrl: await signOutput(service, stored.path),
          filename,
        }),
      };
    },
  });
}
