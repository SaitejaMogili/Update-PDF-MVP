import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { runJob, signOutput, storeOutput } from "@/lib/jobs/run-file-tool";
import { generateInvoicePdf } from "@/lib/tools/invoice";
import type { LineItem } from "@/lib/tools/invoice";

export const runtime = "nodejs";
// Local PDF rendering (seconds). Sets the job expiry (maxDuration + grace).
export const maxDuration = 60;

const CREDIT_COST = 1;

type Params = { params: Promise<{ id: string }> };

export async function POST(_req: Request, { params }: Params) {
  const { id } = await params;

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const service = createServiceClient();

  // Load invoice and verify ownership
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: inv, error: fetchErr } = await (service.from("invoices" as never) as any)
    .select("*")
    .eq("id", id)
    .eq("user_id", user.id)
    .single();

  if (fetchErr || !inv) {
    return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
  }

  // Build InvoiceParams from stored invoice row
  const pdfParams = {
    invoiceNumber: inv.invoice_number as string,
    invoiceDate: inv.invoice_date as string,
    dueDate: inv.due_date as string | undefined,
    fromName: inv.from_name as string,
    fromAddress: inv.from_address as string | undefined,
    fromEmail: inv.from_email as string | undefined,
    fromPhone: inv.from_phone as string | undefined,
    toName: inv.to_name as string,
    toAddress: inv.to_address as string | undefined,
    toEmail: inv.to_email as string | undefined,
    lineItems: inv.line_items as LineItem[],
    taxRateBps: inv.tax_rate_bps as number,
    notes: inv.notes as string | undefined,
    currency: inv.currency as string,
    logoBase64: inv.logo_base64 as string | undefined,
    logoMimeType: inv.logo_mime_type as "image/png" | "image/jpeg" | undefined,
  };
  const filename = `invoice-${inv.invoice_number}-${inv.invoice_date}.pdf`;

  return runJob({
    service, userId: user.id, tool: "invoice", cost: CREDIT_COST, inputFileIds: [],
    params: { invoiceId: id },
    maxDurationSeconds: maxDuration,
    failureMessage: "Invoice generation failed",
    work: async (jobId) => {
      const pdfBuffer = await generateInvoicePdf(pdfParams);
      const stored = await storeOutput(service, user.id, jobId,
        { bytes: new Uint8Array(pdfBuffer), filename, mimeType: "application/pdf", extension: "pdf" }, "Invoice generation failed");
      return {
        outputFileId: stored.fileId,
        discard: stored.discard,
        respond: async () => {
          // Update invoice: status = 'generated', output_file_id (only once the charge is final)
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          await (service.from("invoices" as never) as any)
            .update({ status: "generated", output_file_id: stored.fileId, updated_at: new Date().toISOString() })
            .eq("id", id)
            .eq("user_id", user.id);
          return NextResponse.json({ downloadUrl: await signOutput(service, stored.path), filename });
        },
      };
    },
  });
}
