import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { runJob, signOutput, storeOutput, invalidMessage } from "@/lib/jobs/run-file-tool";
import { generateChequePdf, CHEQUE_CURRENCIES, type ChequeCurrency } from "@/lib/tools/cheque";

export const runtime = "nodejs";
// Local PDF rendering (seconds). Sets the job expiry (maxDuration + grace).
export const maxDuration = 60;

const CREDIT_COST = 1;

const bodySchema = z.object({
  payee: z.string().min(1).max(120),
  amountCents: z.number().int().min(1).max(99_999_999),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  chequeNumber: z.string().max(20).optional(),
  memo: z.string().max(80).optional(),
  bankName: z.string().max(80).optional(),
  bankAddress: z.string().max(120).optional(),
  routingNumber: z.string().max(20).optional(),
  accountNumber: z.string().max(20).optional(),
  signatureBase64: z.string().max(500_000).optional(), // ~375KB decoded
  signatureMimeType: z.enum(["image/png", "image/jpeg"]).optional(),
  currency: z.enum(Object.keys(CHEQUE_CURRENCIES) as [ChequeCurrency, ...ChequeCurrency[]]).optional(),
});

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: invalidMessage(parsed.error) }, { status: 400 });
  }

  const params = parsed.data;
  const service = createServiceClient();

  const payeeSlug = params.payee.toLowerCase().replace(/\s+/g, "-").slice(0, 30);
  const filename = `cheque-${payeeSlug}-${params.date}.pdf`;

  // No job params: cheque details (account/routing numbers) are never stored on the job.
  return runJob({
    service, userId: user.id, tool: "cheque", cost: CREDIT_COST, inputFileIds: [],
    maxDurationSeconds: maxDuration,
    failureMessage: "Cheque generation failed",
    work: async (jobId) => {
      const pdfBuffer = await generateChequePdf(params);
      const stored = await storeOutput(service, user.id, jobId,
        { bytes: new Uint8Array(pdfBuffer), filename, mimeType: "application/pdf", extension: "pdf" }, "Cheque generation failed");
      return {
        outputFileId: stored.fileId,
        discard: stored.discard,
        respond: async () => {
          // Record in cheques table (only once the charge is final)
          await service.from("cheques").insert({
            user_id: user.id,
            cheque_number: params.chequeNumber ?? null,
            payee: params.payee,
            amount_cents: params.amountCents,
            currency: params.currency ?? "USD",
            memo: params.memo ?? null,
            bank_template: params.bankName ?? null,
            output_file_id: stored.fileId,
          });
          return NextResponse.json({ status: "done", downloadUrl: await signOutput(service, stored.path), filename });
        },
      };
    },
  });
}
