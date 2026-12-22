/**
 * Route-test harness (BUG-041). Real job/credit SQL on PGlite (migrations 0001–0013)
 * behind service.rpc, plus in-memory tables and storage for everything else.
 * Synthetic data only; no network, no paid APIs, no secrets.
 */
import type { PGlite } from "@electric-sql/pglite";
import { createTestDb, seedUsers, USER_A } from "../db/supabase-shim";
import { insertFile, pgliteRpc } from "../db/pglite-rpc";

export { USER_A };
export const FILE_ID = "aaaaaaaa-0000-4000-8000-000000000001";

type Row = Record<string, unknown>;

export interface Harness {
  db: PGlite;
  tables: Record<string, Row[]>;
  storage: Record<string, Uint8Array>;
  /** Make the next insert into this table fail. */
  failInsert: Set<string>;
  service: unknown;
}

let idCounter = 0;
const newId = () => `bbbbbbbb-0000-4000-8000-${String(++idCounter).padStart(12, "0")}`;

export async function createHarness(): Promise<Harness> {
  const db = await createTestDb();
  await seedUsers(db);
  const h: Harness = { db, tables: {}, storage: {}, failInsert: new Set(), service: null };
  const rpc = pgliteRpc(db);

  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let op: "select" | "insert" | "update" | "delete" = "select";
    let payload: Row | null = null;
    let wantsRow = false;
    const rows = () => (h.tables[table] ??= []);
    const matching = () => rows().filter((r) => filters.every((f) => f(r)));

    const run = async (): Promise<{ data: unknown; error: unknown }> => {
      if (op === "insert") {
        if (h.failInsert.has(table)) {
          h.failInsert.delete(table);
          return { data: null, error: { message: "insert failed" } };
        }
        const row: Row = { ...payload };
        // Output files must exist in PGlite too, because complete_tool_job checks ownership.
        row.id = table === "files" ? await insertFile(db, String(row.user_id)) : (row.id ?? newId());
        rows().push(row);
        return { data: wantsRow ? row : null, error: null };
      }
      if (op === "update") {
        matching().forEach((r) => Object.assign(r, payload));
        return { data: null, error: null };
      }
      if (op === "delete") {
        h.tables[table] = rows().filter((r) => !matching().includes(r));
        return { data: null, error: null };
      }
      const found = matching();
      if (wantsRow) return found[0] ? { data: found[0], error: null } : { data: null, error: { message: "not found" } };
      return { data: found, error: null };
    };

    const q = {
      select: () => { if (op === "insert") wantsRow = true; return q; },
      insert: (r: Row) => { op = "insert"; payload = r; return q; },
      update: (r: Row) => { op = "update"; payload = r; return q; },
      delete: () => { op = "delete"; return q; },
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return q; },
      in: (k: string, vals: unknown[]) => { filters.push((r) => vals.includes(r[k])); return q; },
      not: () => q,
      order: () => q,
      limit: () => q,
      single: () => { wantsRow = true; return run(); },
      then: (resolve: (v: unknown) => void, reject: (e: unknown) => void) => run().then(resolve, reject),
    };
    return q;
  };

  h.service = {
    rpc: rpc.rpc,
    from,
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string, bytes: Uint8Array) => { h.storage[`${bucket}/${path}`] = bytes; return { error: null }; },
        download: async (path: string) => {
          const b = h.storage[`${bucket}/${path}`];
          return b ? { data: new Blob([Buffer.from(b)]), error: null } : { data: null, error: { message: "missing" } };
        },
        remove: async (paths: string[]) => { paths.forEach((p) => delete h.storage[`${bucket}/${p}`]); return { error: null }; },
        createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://storage.example/${bucket}/${path}?token=t` }, error: null }),
      }),
    },
  };
  return h;
}

/** A user's PDF upload, present in the files table and in storage. */
export function seedPdf(h: Harness, userId = USER_A, id = FILE_ID, bytes: Uint8Array = new TextEncoder().encode("%PDF-1.7 synthetic"),
  filename = "Report.pdf", mime = "application/pdf") {
  const path = `${userId}/${id}`;
  (h.tables.files ??= []).push({ id, user_id: userId, storage_path: path, filename, size_bytes: bytes.length, mime_type: mime });
  h.storage[`uploads/${path}`] = bytes;
}

/** The stored output of a finished job. */
export async function outputOf(h: Harness, jobId: string): Promise<{ bytes: Uint8Array; filename: string }> {
  const r = await h.db.query<{ output_file_id: string }>(`select output_file_id from public.tool_jobs where id = $1`, [jobId]);
  const row = (h.tables.files ?? []).find((f) => f.id === r.rows[0].output_file_id)!;
  return { bytes: h.storage[`outputs/${row.storage_path}`], filename: String(row.filename) };
}

export async function lastJob(h: Harness, tool: string) {
  const r = await h.db.query<{ id: string; status: string; refunded_at: string | null; failure_code: string | null; credits_charged: number; params: unknown }>(
    `select id, status, refunded_at, failure_code, credits_charged, params from public.tool_jobs where tool_slug = $1 order by created_at desc limit 1`, [tool]);
  return r.rows[0];
}

export async function refundsFor(h: Harness, jobId: string) {
  const r = await h.db.query(`select 1 from public.credit_ledger where reference_id = $1 and delta > 0`, [jobId]);
  return r.rows.length;
}

/** Parse an SSE body into its data lines. */
export async function readSse(res: Response): Promise<string[]> {
  const text = await res.text();
  return text.split("\n\n").filter(Boolean).map((l) => l.replace(/^data: /, ""));
}

export const post = (body: unknown, signal?: AbortSignal) =>
  new Request("http://x/api", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" }, signal });
