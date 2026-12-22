import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { authorizeCron } from "@/lib/jobs/reconcile";
import { cleanupFiles, type CleanupClient } from "@/lib/files/cleanup";

/**
 * Deletes expired uploads/outputs and orphaned Storage objects (BUG-010).
 * Called by a scheduler (Vercel Cron; see docs/JOB_PROCESSING_PROPOSAL.md).
 * Auth: "Authorization: Bearer <CRON_SECRET>" — no user session. Idempotent;
 * safe if runs overlap (the database skips rows another run holds).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handle(request: Request) {
  const auth = authorizeCron(request.headers.get("authorization"));
  if (!auth.ok) {
    return NextResponse.json({ error: auth.status === 401 ? "Unauthorized" : "Cleanup is not configured" }, { status: auth.status });
  }

  const summary = await cleanupFiles(createServiceClient() as unknown as CleanupClient);
  // Counts only — no paths, file names or user ids in logs.
  if (!summary.ok || summary.storageErrors > 0) console.warn("[cleanup-files]", summary);
  return NextResponse.json(summary, { status: summary.ok ? 200 : 500 });
}

export const GET = handle;
export const POST = handle;
