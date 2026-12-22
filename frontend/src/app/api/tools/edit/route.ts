import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { loadUserPdf, parseJsonBody, runFileTool, signUpload } from "@/lib/jobs/run-file-tool";
import { PDFCO_MAX_INPUT_BYTES } from "@/lib/pdf-co";
import { isFileExpired } from "@/lib/config/retention";
import { editPdf, type EditAnnotation } from "@/lib/tools/edit";

// PDF.co jobs can take up to ~3 minutes; the client gives up after 240 s.
export const maxDuration = 300;
export const runtime = "nodejs";

const TOOL = "edit";
const CREDIT_COST = 1;
const VALID_FONTS = ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"];
const VALID_ROTATIONS = [0, 90, 180, 270];
const IMAGE_TYPES = ["image/png", "image/jpeg"];

const textAnnotationSchema = z.object({
  type: z.literal("text"),
  text: z.string().min(1).max(2000),
  page: z.number().int().min(1).max(10_000),
  x: z.number().min(0).max(20_000),
  y: z.number().min(0).max(20_000),
  fontSize: z.number().int().min(6).max(144),
  fontColor: z.string().regex(/^[0-9A-Fa-f]{6}$/),
  fontName: z.string().refine((v) => VALID_FONTS.includes(v), "Invalid font name").default("Helvetica"),
  rotation: z.number().int().refine((v) => VALID_ROTATIONS.includes(v), "Rotation must be 0, 90, 180, or 270").default(0),
}).strict();

const imageAnnotationSchema = z.object({
  type: z.literal("image"),
  imageId: z.string().uuid(),
  page: z.number().int().min(1).max(10_000),
  x: z.number().min(0).max(20_000),
  y: z.number().min(0).max(20_000),
  width: z.number().positive().max(2000),
  height: z.number().positive().max(2000),
  // PDF.co's images[] has no rotation option — refuse rather than silently ignore it.
  rotation: z.number().int().refine((v) => v === 0, "Rotating images isn't supported yet — set rotation to 0").default(0),
}).strict();

const bodySchema = z.object({
  fileId: z.string().uuid(),
  annotations: z.array(z.discriminatedUnion("type", [textAnnotationSchema, imageAnnotationSchema])).min(1).max(200),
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

  // Images must belong to this user and be PNG/JPEG. Checked before charging.
  const imageIds = [...new Set(body.annotations.flatMap((a) => (a.type === "image" ? [a.imageId] : [])))];
  const imagePaths = new Map<string, string>();
  for (const imageId of imageIds) {
    const { data: img, error } = await service
      .from("files").select("id, storage_path, mime_type, expires_at")
      .eq("id", imageId).eq("user_id", user.id).single();
    if (error || !img?.storage_path || isFileExpired(img)) return NextResponse.json({ error: "An image you added could not be found. Please add it again." }, { status: 404 });
    if (!IMAGE_TYPES.includes(String(img.mime_type))) return NextResponse.json({ error: "Images must be PNG or JPEG." }, { status: 415 });
    imagePaths.set(imageId, img.storage_path);
  }

  return runFileTool({
    maxDurationSeconds: maxDuration,
    service, userId: user.id, tool: TOOL, cost: CREDIT_COST, inputFileIds: [file.id],
    failureMessage: "Editing the PDF failed. You have not been charged.",
    process: async () => {
      const imageUrls = new Map<string, string>();
      for (const [id, path] of imagePaths) imageUrls.set(id, await signUpload(service, path));
      const annotations: EditAnnotation[] = body.annotations.map((a) =>
        a.type === "image"
          ? { type: "image", imageUrl: imageUrls.get(a.imageId)!, page: a.page, x: a.x, y: a.y, width: a.width, height: a.height, rotation: 0 }
          : { type: "text", text: a.text, page: a.page, x: a.x, y: a.y, fontSize: a.fontSize, fontColor: a.fontColor, fontName: a.fontName, rotation: a.rotation },
      );
      return editPdf(await signUpload(service, file.storage_path), file.filename, annotations);
    },
  });
}
