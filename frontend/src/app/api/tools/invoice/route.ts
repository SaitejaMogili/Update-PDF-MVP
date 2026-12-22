import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { runJob, signOutput, storeOutput, invalidMessage } from "@/lib/jobs/run-file-tool";
import { generateInvoicePdf } from "@/lib/tools/invoice";

export const runtime = "nodejs";
// Local PDF rendering (seconds). Sets the job expiry (maxDuration + grace).
export const maxDuration = 60;

const CREDIT_COST = 1;

const lineItemSchema = z.object({
  description: z.string().min(1).max(200),
  quantity: z.number().positive().max(99_999),
  unitPriceCents: z.number().int().min(0).max(999_999_999),
});

const bodySchema = z.object({
  invoiceNumber: z.string().min(1).max(50),
  invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  fromName: z.string().min(1).max(120),
  fromAddress: z.string().max(200).optional(),
  fromEmail: z.string().max(120).optional(),
  fromPhone: z.string().max(30).optional(),
  toName: z.string().min(1).max(120),
  toAddress: z.string().max(200).optional(),
  toEmail: z.string().max(120).optional(),
  lineItems: z.array(lineItemSchema).min(1).max(50),
  taxRateBps: z.number().int().min(0).max(10_000),
  notes: z.string().max(500).optional(),
  currency: z.string().length(3).default("USD"),
  logoBase64: z.string().max(500_000).optional(),
  logoMimeType: z.enum(["image/png", "image/jpeg"]).optional(),
  // If generating from an existing draft, pass the draft ID to update it
  invoiceId: z.string().uuid().optional(),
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

  const subtotalCents = params.lineItems.reduce(
    (s, i) => s + Math.round(i.quantity * i.unitPriceCents), 0
  );
  const taxCents = Math.round(subtotalCents * params.taxRateBps / 10_000);
  const totalCents = subtotalCents + taxCents;

  const filename = `invoice-${params.invoiceNumber}-${params.invoiceDate}.pdf`;

  return runJob({
    service, userId: user.id, tool: "invoice", cost: CREDIT_COST, inputFileIds: [],
    maxDurationSeconds: maxDuration,
    failureMessage: "Invoice generation failed",
    work: async (jobId) => {
      const pdfBuffer = await generateInvoicePdf(params);
      const stored = await storeOutput(service, user.id, jobId,
        { bytes: new Uint8Array(pdfBuffer), filename, mimeType: "application/pdf", extension: "pdf" }, "Invoice generation failed");
      return {
        outputFileId: stored.fileId,
        discard: stored.discard,
        respond: async () => {
          // Upsert into invoices table for history tracking (only once the charge is final)
          const invoiceRow = {
            user_id: user.id,
            status: "generated",
            invoice_number: params.invoiceNumber,
            invoice_date: params.invoiceDate,
            due_date: params.dueDate ?? null,
            from_name: params.fromName,
            from_address: params.fromAddress ?? null,
            from_email: params.fromEmail ?? null,
            from_phone: params.fromPhone ?? null,
            to_name: params.toName,
            to_address: params.toAddress ?? null,
            to_email: params.toEmail ?? null,
            line_items: params.lineItems,
            tax_rate_bps: params.taxRateBps,
            notes: params.notes ?? null,
            currency: params.currency,
            logo_base64: params.logoBase64 ?? null,
            logo_mime_type: params.logoMimeType ?? null,
            subtotal_cents: subtotalCents,
            tax_cents: taxCents,
            total_cents: totalCents,
            output_file_id: stored.fileId,
            updated_at: new Date().toISOString(),
          };
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const invoicesTable = service.from("invoices" as never) as any;
          if (params.invoiceId) {
            await invoicesTable.update(invoiceRow).eq("id", params.invoiceId).eq("user_id", user.id);
          } else {
            await invoicesTable.insert(invoiceRow);
          }
          return NextResponse.json({ status: "done", downloadUrl: await signOutput(service, stored.path), filename });
        },
      };
    },
  });
}
