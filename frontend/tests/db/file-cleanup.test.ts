/**
 * Migration 0015 — automatic file deletion (BUG-010) and files insert lockdown (BUG-044).
 * Isolated PGlite with Supabase-style stubs; synthetic rows only.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import { asAnon, asUser, createTestDb, seedUsers, tryAs, USER_A, USER_B } from "./supabase-shim";

const ROLLBACK = fileURLToPath(new URL("../../../supabase/rollbacks/0015_file_retention_cleanup.down.sql", import.meta.url));
const HOUR = "interval '1 hour'";

let db: PGlite;

/** A file row (+ optional Storage object) owned by `user`, expired `ago` (SQL interval) ago. */
async function file(opts: { user?: string; ago?: string; path?: string; bucket?: string | null; objectAge?: string } = {}) {
  const user = opts.user ?? USER_A;
  const id = (await db.query<{ id: string }>(`select gen_random_uuid() as id`)).rows[0].id;
  const path = opts.path ?? `${user}/${id}.pdf`;
  await db.query(
    `insert into public.files (id, user_id, storage_path, filename, expires_at) values ($1, $2, $3, 'f.pdf', now() - ${opts.ago ?? HOUR})`,
    [id, user, path]);
  if (opts.bucket !== null) {
    await db.query(`insert into storage.objects (bucket_id, name, created_at) values ($1, $2, now() - ${opts.objectAge ?? "interval '3 hours'"})`,
      [opts.bucket ?? "uploads", path]);
  }
  return { id, path };
}

async function claim(limit = 100, grace = 900) {
  return (await db.query<{ file_id: string; storage_path: string; buckets: string[]; action: string }>(
    `select * from public.claim_file_cleanup($1, $2)`, [limit, grace])).rows;
}
const exists = async (id: string) => (await db.query(`select 1 from public.files where id = $1`, [id])).rows.length === 1;
async function job(status: "processing" | "done" | "failed", input: string[], output: string | null = null) {
  // Jobs are created by start_tool_job in the app; tests insert directly as the table owner.
  await db.query(
    `insert into public.tool_jobs (user_id, tool_slug, status, credits_charged, input_file_ids, output_file_id) values ($1, 'merge', $2, 1, $3, $4)`,
    [USER_A, status, input, output]);
}

beforeEach(async () => {
  db = await createTestDb();
  await seedUsers(db);
});

describe("claim_file_cleanup", () => {
  it("deletes an expired, unused file and returns its bucket; keeps unexpired and in-grace files", async () => {
    const old = await file();
    const fresh = await file({ ago: "interval '-1 hour'" });       // expires in an hour
    const inGrace = await file({ ago: "interval '5 minutes'" });   // expired 5 min ago, grace 15 min
    const rows = await claim();
    expect(rows).toEqual([{ file_id: old.id, storage_path: old.path, buckets: ["uploads"], action: "delete_row" }]);
    expect(await exists(old.id)).toBe(false);
    expect(await exists(fresh.id)).toBe(true);
    expect(await exists(inGrace.id)).toBe(true);
  });

  it("is idempotent: a second run returns nothing", async () => {
    await file();
    expect(await claim()).toHaveLength(1);
    expect(await claim()).toHaveLength(0);
  });

  it("never touches files used by a running job (input or output); releases them once the job ends", async () => {
    const input = await file();
    const output = await file({ bucket: "outputs" });
    await job("processing", [input.id], output.id);
    expect(await claim()).toHaveLength(0);
    await db.query(`update public.tool_jobs set status = 'failed'`);
    expect((await claim()).map((r) => r.file_id).sort()).toEqual([input.id, output.id].sort());
  });

  it("keeps history rows when their output file is deleted (output_file_id → null)", async () => {
    const out = await file({ bucket: "outputs" });
    await job("done", [], out.id);
    await db.query(`insert into public.cheques (user_id, payee, amount_cents, output_file_id) values ($1, 'P', 1, $2)`, [USER_A, out.id]);
    await db.query(`insert into public.invoices (user_id, invoice_number, invoice_date, from_name, to_name, line_items, output_file_id)
                    values ($1, 'I-1', '2026-12-22', 'A', 'B', '[]', $2)`, [USER_A, out.id]);
    expect(await claim()).toHaveLength(1);
    const left = await db.query(`select (select output_file_id from public.tool_jobs) j, (select output_file_id from public.cheques) c,
                                        (select output_file_id from public.invoices) i, (select status from public.tool_jobs) s`);
    expect(left.rows[0]).toEqual({ j: null, c: null, i: null, s: "done" });
  });

  it("chat file: removes only the object while the session is live (index kept); deletes the row after the session ends", async () => {
    const f = await file();
    await db.query(`insert into public.chat_sessions (user_id, file_ids) values ($1, $2)`, [USER_A, [f.id]]);
    await db.query(`insert into public.chat_embeddings (file_id, chunk_index, content) values ($1, 0, 'synthetic chunk')`, [f.id]);
    expect(await claim()).toEqual([{ file_id: f.id, storage_path: f.path, buckets: ["uploads"], action: "purge_object" }]);
    expect(await exists(f.id)).toBe(true);
    expect((await db.query(`select 1 from public.chat_embeddings`)).rows).toHaveLength(1);
    expect(await claim()).toHaveLength(0); // nothing more to do while referenced
    await db.query(`update public.chat_sessions set expires_at = now() - interval '1 minute'`);
    const rows = await claim();
    expect(rows).toEqual([{ file_id: f.id, storage_path: f.path, buckets: [], action: "delete_row" }]); // object already gone
    expect((await db.query(`select 1 from public.chat_embeddings`)).rows).toHaveLength(0);
  });

  it("Brain document: object removed at expiry, row kept while it is in the workspace", async () => {
    const f = await file();
    await db.query(`insert into public.brain_workspaces (user_id, file_ids) values ($1, $2)`, [USER_A, [f.id]]);
    expect((await claim())[0].action).toBe("purge_object");
    await db.query(`update public.brain_workspaces set file_ids = '{}'`);
    expect((await claim())[0].action).toBe("delete_row");
  });

  it("keeps brand-kit logos", async () => {
    const f = await file();
    await db.query(`insert into public.brand_kits (user_id, name, logo_file_id) values ($1, 'Kit', $2)`, [USER_A, f.id]);
    expect(await claim()).toHaveLength(0);
  });

  it("abandoned upload (no object, empty path) is deleted without Storage work", async () => {
    const f = await file({ path: "", bucket: null });
    expect(await claim()).toEqual([{ file_id: f.id, storage_path: "", buckets: [], action: "delete_row" }]);
  });

  it("cross-user: a row pointing at another user's object never returns that object", async () => {
    const victim = await file({ user: USER_B, ago: "interval '-1 day'" }); // B's live file
    // A legacy row (pre-0015 a user could insert this) owned by A pointing at B's path.
    await db.exec(`alter table public.files drop constraint files_storage_path_owner`);
    const rogue = await file({ user: USER_A, path: victim.path, bucket: null });
    const rows = await claim();
    expect(rows).toEqual([{ file_id: rogue.id, storage_path: victim.path, buckets: [], action: "delete_row" }]);
    expect((await db.query(`select 1 from storage.objects where name = $1`, [victim.path])).rows).toHaveLength(1);
  });

  it("respects the batch limit", async () => {
    for (let i = 0; i < 5; i++) await file();
    expect(await claim(2)).toHaveLength(2);
    expect(await claim(100)).toHaveLength(3);
  });
});

describe("list_orphan_storage_objects", () => {
  it("lists old objects with no live row, in our buckets only; skips young objects and live files", async () => {
    await db.query(`insert into storage.objects (bucket_id, name, created_at) values
      ('outputs', '${USER_A}/interrupted.pdf', now() - interval '3 hours'),
      ('uploads', '${USER_A}/young.pdf', now() - interval '10 minutes'),
      ('signatures', '${USER_A}/other-bucket.png', now() - interval '3 hours')`);
    const live = await file({ ago: "interval '-1 hour'" });
    const rows = (await db.query<{ bucket: string; name: string }>(`select * from public.list_orphan_storage_objects(500, 7200)`)).rows;
    expect(rows).toEqual([{ bucket: "outputs", name: `${USER_A}/interrupted.pdf` }]);
    expect(rows.find((r) => r.name === live.path)).toBeUndefined();
  });

  it("retries objects whose removal failed earlier (row deleted or purged)", async () => {
    const f = await file();
    await claim(); // row deleted; pretend the Storage call failed, object still there
    const rows = (await db.query<{ name: string }>(`select * from public.list_orphan_storage_objects(500, 7200)`)).rows;
    expect(rows.map((r) => r.name)).toEqual([f.path]);
  });

  it("an object kept alive only by another user's row is still an orphan", async () => {
    await db.query(`insert into storage.objects (bucket_id, name, created_at) values ('uploads', '${USER_B}/b.pdf', now() - interval '3 hours')`);
    await db.exec(`alter table public.files drop constraint files_storage_path_owner`);
    await file({ user: USER_A, path: `${USER_B}/b.pdf`, bucket: null, ago: "interval '-1 day'" });
    const rows = (await db.query<{ name: string }>(`select * from public.list_orphan_storage_objects(500, 7200)`)).rows;
    expect(rows.map((r) => r.name)).toEqual([`${USER_B}/b.pdf`]);
  });
});

describe("permissions (BUG-044)", () => {
  it("users and anon cannot run the cleanup functions", async () => {
    for (const role of [asUser(USER_A), asAnon]) {
      expect((await tryAs(db, role, `select * from public.claim_file_cleanup(10, 0)`)).allowed).toBe(false);
      expect((await tryAs(db, role, `select * from public.list_orphan_storage_objects(10, 3600)`)).allowed).toBe(false);
    }
  });

  it("users can no longer insert or update files rows; can still read and delete their own", async () => {
    const own = await file({ ago: "interval '-1 hour'" });
    expect((await tryAs(db, asUser(USER_A), `insert into public.files (user_id, storage_path, filename) values ('${USER_A}', '${USER_B}/x.pdf', 'x')`)).allowed).toBe(false);
    expect((await tryAs(db, asUser(USER_A), `update public.files set expires_at = null where id = '${own.id}'`)).allowed).toBe(false);
    expect((await tryAs(db, asUser(USER_A), `select id from public.files where id = '${own.id}'`)).allowed).toBe(true);
    expect((await tryAs(db, asUser(USER_A), `delete from public.files where id = '${own.id}'`)).allowed).toBe(true);
  });

  it("new rows must use the owner's folder", async () => {
    await expect(db.query(`insert into public.files (user_id, storage_path, filename) values ($1, $2, 'x')`, [USER_A, `${USER_B}/x.pdf`]))
      .rejects.toThrow(/files_storage_path_owner/);
  });
});

describe("before 0015 and rollback", () => {
  it("before 0015 a user could insert a row pointing at another user's path (the hole)", async () => {
    const old = await createTestDb({ before: "0015" });
    await seedUsers(old);
    expect((await tryAs(old, asUser(USER_A), `insert into public.files (user_id, storage_path, filename) values ('${USER_A}', '${USER_B}/x.pdf', 'x')`)).allowed).toBe(true);
  });

  it("rollback removes the functions and restores the old rules; re-applying works", async () => {
    await db.exec(readFileSync(ROLLBACK, "utf8"));
    await expect(db.query(`select * from public.claim_file_cleanup(1, 0)`)).rejects.toThrow();
    expect((await tryAs(db, asUser(USER_A), `insert into public.files (user_id, storage_path, filename) values ('${USER_A}', '${USER_A}/x.pdf', 'x')`)).allowed).toBe(true);
    const sql = readFileSync(fileURLToPath(new URL("../../../supabase/migrations/0015_file_retention_cleanup.sql", import.meta.url)), "utf8");
    await db.exec(sql);
    await file();
    expect(await claim()).toHaveLength(1);
  });
});
