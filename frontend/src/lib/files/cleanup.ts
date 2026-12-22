import "server-only";
import { retention } from "@/lib/config/retention";

/**
 * Deletes expired files (BUG-010). The database decides what is due and enforces
 * every safety rule (claim_file_cleanup, migration 0015): running jobs, live chat
 * sessions / Brain workspaces, brand-kit logos, owner-folder check. This code only
 * removes the Storage objects it is handed, then sweeps orphaned objects.
 *
 * Failure model: a row is deleted (or marked purged) before its object is removed.
 * If the Storage call fails, the object has no live row any more, so the orphan
 * sweep returns it on a later run — every failure is retried, nothing is lost track of.
 * Never throws. Logs counts only (no paths, user ids or file names).
 */

type RpcResult<T> = { data: T | null; error: { message: string } | null };
export interface CleanupClient {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<RpcResult<unknown>>;
  storage: { from(bucket: string): { remove(paths: string[]): PromiseLike<{ error: { message: string } | null }> } };
}

export interface CleanupSummary {
  ok: boolean;
  /** Expired chat conversations deleted (messages included) — migration 0016. */
  chatSessionsDeleted: number;
  rowsDeleted: number;
  objectsPurged: number;
  objectsRemoved: number;
  orphansRemoved: number;
  storageErrors: number;
  /** True if the batch cap was hit and more may remain. */
  more: boolean;
}

type Claimed = { file_id: string; storage_path: string; buckets: string[] | null; action: "delete_row" | "purge_object" };
type Orphan = { bucket: string; name: string };

const BUCKETS = new Set(["uploads", "outputs"]);
const REMOVE_CHUNK = 100;

/** Remove paths per bucket, in chunks. Returns [removed, failed] counts. */
async function removeAll(client: CleanupClient, byBucket: Map<string, string[]>): Promise<[number, number]> {
  let removed = 0;
  let failed = 0;
  for (const [bucket, paths] of byBucket) {
    if (!BUCKETS.has(bucket)) continue; // defence in depth: never other buckets
    for (let i = 0; i < paths.length; i += REMOVE_CHUNK) {
      const chunk = paths.slice(i, i + REMOVE_CHUNK);
      try {
        const { error } = await client.storage.from(bucket).remove(chunk);
        if (error) failed += chunk.length;
        else removed += chunk.length;
      } catch {
        failed += chunk.length;
      }
    }
  }
  return [removed, failed];
}

function add(map: Map<string, string[]>, bucket: string, path: string) {
  if (!path) return;
  const list = map.get(bucket) ?? [];
  list.push(path);
  map.set(bucket, list);
}

export async function cleanupFiles(
  client: CleanupClient,
  opts: { batchSize?: number; maxBatches?: number; env?: Record<string, string | undefined> } = {},
): Promise<CleanupSummary> {
  const cfg = retention(opts.env);
  const batchSize = opts.batchSize ?? 200;
  const maxBatches = opts.maxBatches ?? 10;
  const s: CleanupSummary = { ok: true, chatSessionsDeleted: 0, rowsDeleted: 0, objectsPurged: 0, objectsRemoved: 0, orphansRemoved: 0, storageErrors: 0, more: false };

  // 0. Expired chat conversations first, so their files become unreferenced and are
  //    deleted (with their search index) in this same run. Non-fatal: before
  //    migration 0016 exists this just reports ok: false and file cleanup still runs.
  let chatOk = true;
  try {
    const res = await client.rpc("purge_expired_chat_sessions", { p_limit: 5000 });
    if (res.error) chatOk = false;
    else s.chatSessionsDeleted = Number(res.data ?? 0);
  } catch {
    chatOk = false;
  }

  // 1. Expired files, in batches.
  for (let i = 1; ; i++) {
    let res: RpcResult<unknown>;
    try {
      res = await client.rpc("claim_file_cleanup", { p_limit: batchSize, p_grace_seconds: cfg.cleanupGraceSeconds });
    } catch {
      return { ...s, ok: false, more: true };
    }
    if (res.error) return { ...s, ok: false, more: true };
    const rows = (res.data ?? []) as Claimed[];
    const byBucket = new Map<string, string[]>();
    for (const r of rows) {
      if (r.action === "delete_row") s.rowsDeleted++;
      else s.objectsPurged++;
      for (const b of r.buckets ?? []) add(byBucket, b, r.storage_path);
    }
    const [removed, failed] = await removeAll(client, byBucket);
    s.objectsRemoved += removed;
    s.storageErrors += failed;
    if (rows.length < batchSize) break;
    if (i >= maxBatches) { s.more = true; break; }
  }

  // 2. Orphaned objects (interrupted uploads/outputs, earlier failed removals).
  try {
    const res = await client.rpc("list_orphan_storage_objects", { p_limit: 1000, p_min_age_seconds: cfg.orphanMinAgeSeconds });
    if (res.error) return { ...s, ok: false };
    const orphans = (res.data ?? []) as Orphan[];
    const byBucket = new Map<string, string[]>();
    for (const o of orphans) add(byBucket, o.bucket, o.name);
    const [removed, failed] = await removeAll(client, byBucket);
    s.orphansRemoved += removed;
    s.storageErrors += failed;
    if (orphans.length >= 1000) s.more = true;
  } catch {
    return { ...s, ok: false };
  }

  return chatOk ? s : { ...s, ok: false };
}
