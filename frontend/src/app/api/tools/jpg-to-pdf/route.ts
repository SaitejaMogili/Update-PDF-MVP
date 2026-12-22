import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { downloadUpload, loadUserFiles, parseJsonBody, runFileTool } from "@/lib/jobs/run-file-tool";
import { imagesToPdf } from "@/lib/tools/image-to-pdf";

export const runtime = "nodejs";
// Local pdf-lib work (seconds). Sets the job expiry (maxDuration + grace).
export const maxDuration = 60;

const CREDIT_COST = 1;
const TOOL = "jpg-to-pdf";

const bodySchema = z.object({
  imageIds: z.array(z.string().uuid()).min(1).max(50),
});

const ALLOWED_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const toArrayBuffer = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await parseJsonBody(request, bodySchema);
  if (body instanceof NextResponse) return body;
  const { imageIds } = body;

  const service = createServiceClient();
  // Preserves the client-supplied order.
  const imgs = await loadUserFiles(service, user.id, imageIds, "One or more images not found");
  if (imgs instanceof NextResponse) return imgs;

  // Verify all are images
  if (imgs.some((i) => !i.mime_type || !ALLOWED_TYPES.has(i.mime_type))) {
    return NextResponse.json({ error: "All inputs must be PNG, JPG, or WebP images" }, { status: 400 });
  }

  return runFileTool({
    service, userId: user.id, tool: TOOL, cost: CREDIT_COST, inputFileIds: imageIds,
    maxDurationSeconds: maxDuration,
    failureMessage: "Image-to-PDF conversion failed. You have not been charged.",
    process: async () => {
      const images: Array<{ buffer: ArrayBuffer; mimeType: string }> = [];
      for (const img of imgs) {
        images.push({ buffer: toArrayBuffer(await downloadUpload(service, img.storage_path)), mimeType: img.mime_type ?? "image/jpeg" });
      }
      return { bytes: new Uint8Array(await imagesToPdf(images)), filename: "images.pdf", mimeType: "application/pdf", extension: "pdf" };
    },
  });
}
