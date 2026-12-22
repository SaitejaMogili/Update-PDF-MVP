import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { runJob, signOutput, storeOutput } from "@/lib/jobs/run-file-tool";
import { generateVoiceDoc, DOC_TYPES, type DocTypeKey } from "@/lib/tools/voice-to-doc";

export const runtime = "nodejs";
// OpenAI calls time out at 240 s; the job expires at maxDuration + grace.
export const maxDuration = 300;

const CREDIT_COST = 10;
const MAX_AUDIO_SIZE = 25 * 1024 * 1024; // 25 MB — Whisper limit

export async function POST(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Invalid form data" }, { status: 400 });
  }

  const audio = form.get("audio") as File | null;
  const docType = form.get("docType") as string | null;

  if (!audio || !(audio instanceof File)) {
    return NextResponse.json({ error: "Missing audio file" }, { status: 400 });
  }
  if (!docType || !(docType in DOC_TYPES)) {
    return NextResponse.json({ error: "Invalid document type" }, { status: 400 });
  }
  if (audio.size > MAX_AUDIO_SIZE) {
    return NextResponse.json({ error: "Audio file too large (max 25 MB)" }, { status: 413 });
  }

  const service = createServiceClient();

  const outputFilename = `voice-${docType}-${Date.now()}.pdf`;

  return runJob({
    service, userId: user.id, tool: "voice-to-doc", cost: CREDIT_COST, inputFileIds: [],
    params: { docType },
    maxDurationSeconds: maxDuration,
    failureMessage: "Processing failed. Please try again.",
    work: async (jobId) => {
      const audioBuffer = await audio.arrayBuffer();
      const pdfBuffer = await generateVoiceDoc(
        audioBuffer,
        audio.type || "audio/webm",
        docType as DocTypeKey,
        audio.name || `recording.${audio.type?.split("/")[1] ?? "webm"}`
      );
      // Now recorded in `files` too, so the 1-hour cleanup deletes it (rule 9).
      const stored = await storeOutput(service, user.id, jobId,
        { bytes: new Uint8Array(pdfBuffer), filename: outputFilename, mimeType: "application/pdf", extension: "pdf" },
        "Processing failed. Please try again.");
      return {
        outputFileId: stored.fileId,
        discard: stored.discard,
        respond: async () => NextResponse.json({
          jobId,
          status: "done",
          downloadUrl: await signOutput(service, stored.path),
          filename: outputFilename,
        }),
      };
    },
  });
}
