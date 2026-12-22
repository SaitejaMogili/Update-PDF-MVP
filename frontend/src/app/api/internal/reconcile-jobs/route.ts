import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { rpcLifecycle } from "@/lib/jobs/lifecycle";
import { authorizeCron, reconcileAll } from "@/lib/jobs/reconcile";

/**
 * Refunds tool jobs that were abandoned (server killed after charging) — BUG-039.
 * Called by a scheduler (Vercel Cron daily on Hobby; see docs/JOB_PROCESSING_PROPOSAL.md).
 * Auth: "Authorization: Bearer <CRON_SECRET>" — no user session. Idempotent.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handle(request: Request) {
  const auth = authorizeCron(request.headers.get("authorization"));
  if (!auth.ok) {
    return NextResponse.json({ error: auth.status === 401 ? "Unauthorized" : "Reconciliation is not configured" }, { status: auth.status });
  }

  const summary = await reconcileAll(rpcLifecycle(createServiceClient()));
  // Counts only — no user ids or job ids in logs.
  if (summary.refunded > 0 || !summary.ok) console.warn("[reconcile-jobs]", summary);
  return NextResponse.json(summary, { status: summary.ok ? 200 : 500 });
}

export const GET = handle;
export const POST = handle;
