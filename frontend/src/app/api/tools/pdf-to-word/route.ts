import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { parseJsonBody, publicError } from "@/lib/jobs/run-file-tool";
import { assertPdfToWordAvailable } from "@/lib/tools/pdf-to-word";

const bodySchema = z.object({ fileId: z.string().uuid() }).strict();

/**
 * PDF.co has no PDF→Word endpoint, so this tool is switched off until a provider is chosen
 * (see BUG-005 in docs/BUG_TRACKER.md). It answers 503 before any credits are charged.
 */
export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await parseJsonBody(request, bodySchema);
  if (body instanceof NextResponse) return body;

  try {
    assertPdfToWordAvailable();
  } catch (err) {
    const pub = publicError(err, "PDF to Word is unavailable.");
    return NextResponse.json({ error: pub.message }, { status: pub.status });
  }
  return NextResponse.json({ error: "PDF to Word is unavailable." }, { status: 503 });
}
