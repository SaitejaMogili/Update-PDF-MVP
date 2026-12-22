import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { runJob, signOutput, storeOutput, invalidMessage } from "@/lib/jobs/run-file-tool";
import { getTemplate } from "@/lib/templates/registry";
import { renderTemplate } from "@/lib/templates/renderer";

export const runtime = "nodejs";
// Local PDF rendering (seconds). Sets the job expiry (maxDuration + grace).
export const maxDuration = 60;

const bodySchema = z.object({
  values: z.record(z.string(), z.unknown()),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ slug: string }> }
) {
  // 1. Auth check
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // 2. Resolve template
  const { slug } = await params;
  const template = getTemplate(slug);
  if (!template) {
    return NextResponse.json({ error: "Template not found" }, { status: 404 });
  }

  // 3. Parse body
  const body = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: invalidMessage(parsed.error) }, { status: 400 });
  }

  const { values } = parsed.data;

  // 4. Basic required field validation
  const missingFields: string[] = [];
  for (const field of template.fields) {
    if (!field.required) continue;
    const val = values[field.key];
    if (field.type === "array") {
      if (!Array.isArray(val) || val.length === 0) {
        missingFields.push(field.label);
      }
    } else if (val === undefined || val === null || val === "") {
      missingFields.push(field.label);
    }
  }
  if (missingFields.length > 0) {
    return NextResponse.json(
      { error: `Missing required fields: ${missingFields.join(", ")}` },
      { status: 400 }
    );
  }

  // 5. Charge (job + credits, atomic) → render → store
  const service = createServiceClient();
  const filename = `${template.name.toLowerCase().replace(/\s+/g, "-")}-${Date.now()}.pdf`;

  return runJob({
    service, userId: user.id, tool: `template-${slug}`, cost: template.credits, inputFileIds: [],
    maxDurationSeconds: maxDuration,
    failureMessage: "Template generation failed",
    work: async (jobId) => {
      const pdfBuffer = await renderTemplate(template, values);
      const stored = await storeOutput(service, user.id, jobId,
        { bytes: new Uint8Array(pdfBuffer), filename, mimeType: "application/pdf", extension: "pdf" }, "Template generation failed");
      return {
        outputFileId: stored.fileId,
        discard: stored.discard,
        respond: async () => NextResponse.json({ downloadUrl: await signOutput(service, stored.path), filename }),
      };
    },
  });
}
