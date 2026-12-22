/**
 * BUG-010 — automatic file deletion, end to end against the real 0015 SQL:
 * cleanupFiles() + PGlite (as service_role) + a simulated Storage API that
 * can fail. Plus retention config bounds and the cron route's auth.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createTestDb, seedUsers, USER_A, USER_B } from "../db/supabase-shim";
import { cleanupFiles, type CleanupClient } from "@/lib/files/cleanup";
import { fileExpiresAt, isFileExpired, retention, signedUrlSeconds } from "@/lib/config/retention";

let db: PGlite;

/** Service client: rpc runs set-returning functions as service_role; Storage removes rows from storage.objects. */
function client(opts: { failRemove?: number; failRpc?: string } = {}) {
  let failRemove = opts.failRemove ?? 0;
  const removed: string[] = [];
  const c: CleanupClient & { removed: string[] } = {
    removed,
    async rpc(fn, args) {
      if (opts.failRpc === fn) return { data: null, error: { message: "simulated outage" } };
      const keys = Object.keys(args);
      await db.exec("set role service_role");
      try {
        const res = await db.query(`select * from public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")})`, keys.map((k) => args[k]));
        // Like supabase-js: a scalar function returns its value; a table function returns rows.
        const rows = res.rows as Record<string, unknown>[];
        if (rows.length === 1 && Object.keys(rows[0]).length === 1 && fn in rows[0]) return { data: rows[0][fn], error: null };
        return { data: rows, error: null };
      } catch (e) {
        return { data: null, error: { message: (e as Error).message } };
      } finally {
        await db.exec("reset role");
      }
    },
    storage: {
      from: (bucket) => ({
        async remove(paths) {
          if (failRemove > 0) { failRemove--; return { error: { message: "simulated storage failure" } }; }
          await db.query(`delete from storage.objects where bucket_id = $1 and name = any($2)`, [bucket, paths]);
          removed.push(...paths.map((p) => `${bucket}/${p}`));
          return { error: null };
        },
      }),
    },
  };
  return c;
}

async function file(user = USER_A, opts: { expiredAgo?: string; bucket?: string } = {}) {
  const id = (await db.query<{ id: string }>(`select gen_random_uuid() as id`)).rows[0].id;
  const path = `${user}/${id}.pdf`;
  await db.query(`insert into public.files (id, user_id, storage_path, filename, expires_at) values ($1, $2, $3, 'synthetic.pdf', now() - ${opts.expiredAgo ?? "interval '1 hour'"})`, [id, user, path]);
  await db.query(`insert into storage.objects (bucket_id, name, created_at) values ($1, $2, now() - interval '3 hours')`, [opts.bucket ?? "uploads", path]);
  return { id, path };
}
const objects = async () => (await db.query<{ k: string }>(`select bucket_id || '/' || name as k from storage.objects order by 1`)).rows.map((r) => r.k);
const rows = async () => (await db.query(`select id from public.files`)).rows.length;

beforeEach(async () => {
  db = await createTestDb();
  await seedUsers(db);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("cleanupFiles", () => {
  it("deletes expired uploads and outputs (rows + objects), keeps live files", async () => {
    const up = await file(USER_A);
    const out = await file(USER_B, { bucket: "outputs" });
    const live = await file(USER_A, { expiredAgo: "interval '-1 hour'" });
    const s = await cleanupFiles(client());
    expect(s).toMatchObject({ ok: true, rowsDeleted: 2, objectsRemoved: 2, storageErrors: 0, more: false });
    expect(await objects()).toEqual([`uploads/${live.path}`]);
    expect(await rows()).toBe(1);
    void up; void out;
  });

  it("a running job's files survive cleanup", async () => {
    const input = await file();
    await db.query(`insert into public.tool_jobs (user_id, tool_slug, status, credits_charged, input_file_ids) values ($1, 'merge', 'processing', 1, $2)`, [USER_A, [input.id]]);
    const s = await cleanupFiles(client());
    expect(s.rowsDeleted).toBe(0);
    expect(await objects()).toEqual([`uploads/${input.path}`]);
  });

  it("Storage failure: counted, not thrown, and retried by the orphan sweep on the next run", async () => {
    const f = await file();
    const first = await cleanupFiles(client({ failRemove: 10 }));
    expect(first).toMatchObject({ ok: true, rowsDeleted: 1, objectsRemoved: 0 });
    expect(first.storageErrors).toBeGreaterThan(0);
    expect(await objects()).toEqual([`uploads/${f.path}`]); // still there…
    const second = await cleanupFiles(client());
    expect(second).toMatchObject({ ok: true, rowsDeleted: 0, orphansRemoved: 1, storageErrors: 0 });
    expect(await objects()).toEqual([]); // …and gone on retry
  });

  it("database outage → ok:false, nothing removed, no throw", async () => {
    await file();
    const s = await cleanupFiles(client({ failRpc: "claim_file_cleanup" }));
    expect(s).toMatchObject({ ok: false, rowsDeleted: 0, objectsRemoved: 0 });
    expect(await objects()).toHaveLength(1);
  });

  it("processes in batches and reports when the cap is hit", async () => {
    for (let i = 0; i < 5; i++) await file();
    const s = await cleanupFiles(client(), { batchSize: 2, maxBatches: 2 });
    expect(s).toMatchObject({ rowsDeleted: 4, more: true });
    expect((await cleanupFiles(client(), { batchSize: 2 })).rowsDeleted).toBe(1);
  });

  it("removes interrupted outputs (object with no row) once old enough, never young ones", async () => {
    await db.query(`insert into storage.objects (bucket_id, name, created_at) values
      ('outputs', '${USER_A}/killed-job.pdf', now() - interval '3 hours'),
      ('outputs', '${USER_A}/in-progress.pdf', now() - interval '1 minute')`);
    const s = await cleanupFiles(client());
    expect(s.orphansRemoved).toBe(1);
    expect(await objects()).toEqual([`outputs/${USER_A}/in-progress.pdf`]);
  });

  it("chat file: raw PDF removed at expiry, index kept while the session lives", async () => {
    const f = await file();
    await db.query(`insert into public.chat_sessions (user_id, file_ids) values ($1, $2)`, [USER_A, [f.id]]);
    await db.query(`insert into public.chat_embeddings (file_id, chunk_index, content) values ($1, 0, 'synthetic')`, [f.id]);
    const s = await cleanupFiles(client());
    expect(s).toMatchObject({ objectsPurged: 1, rowsDeleted: 0, objectsRemoved: 1, orphansRemoved: 0 });
    expect(await objects()).toEqual([]);
    expect((await db.query(`select 1 from public.chat_embeddings`)).rows).toHaveLength(1);
  });
});

describe("cleanupFiles — chat retention (0016)", () => {
  it("one run: expired chat conversation deleted, then its file, object and search index", async () => {
    const f = await file();
    await db.query(`insert into public.chat_sessions (user_id, file_ids, expires_at) values ($1, $2, now() - interval '1 minute')`, [USER_A, [f.id]]);
    await db.query(`insert into public.chat_embeddings (file_id, chunk_index, content) values ($1, 0, 'synthetic')`, [f.id]);
    const s = await cleanupFiles(client());
    expect(s).toMatchObject({ ok: true, chatSessionsDeleted: 1, rowsDeleted: 1, objectsRemoved: 1 });
    expect((await db.query(`select 1 from public.chat_embeddings`)).rows).toHaveLength(0);
    expect(await objects()).toEqual([]);
  });

  it("chat purge failure is reported but file cleanup still runs", async () => {
    await file();
    const s = await cleanupFiles(client({ failRpc: "purge_expired_chat_sessions" }));
    expect(s).toMatchObject({ ok: false, chatSessionsDeleted: 0, rowsDeleted: 1, objectsRemoved: 1 });
  });
});

describe("retention config", () => {
  it("defaults", () => {
    expect(retention({})).toEqual({ fileMinutes: 60, brainFileDays: 30, cleanupGraceSeconds: 900, orphanMinAgeSeconds: 7200 });
  });
  it("clamps bad values (no forever, no instant deletion)", () => {
    expect(retention({ FILE_RETENTION_MINUTES: "0" }).fileMinutes).toBe(5);
    expect(retention({ FILE_RETENTION_MINUTES: "999999" }).fileMinutes).toBe(1440);
    expect(retention({ FILE_RETENTION_MINUTES: "abc" }).fileMinutes).toBe(60);
    expect(retention({ CLEANUP_GRACE_SECONDS: "1" }).cleanupGraceSeconds).toBe(60);
    expect(retention({ ORPHAN_MIN_AGE_SECONDS: "60" }).orphanMinAgeSeconds).toBe(3600);
    expect(retention({ FILE_RETENTION_MINUTES: "120" }).fileMinutes).toBe(120);
  });
  it("expiry helpers", () => {
    const now = Date.parse("2026-12-22T00:00:00Z");
    expect(fileExpiresAt(now, { FILE_RETENTION_MINUTES: "30" })).toBe("2026-12-22T00:30:00.000Z");
    expect(isFileExpired({ expires_at: "2026-12-21T23:59:59Z" }, now)).toBe(true);
    expect(isFileExpired({ expires_at: "2026-12-22T00:00:01Z" }, now)).toBe(false);
    expect(isFileExpired({}, now)).toBe(false);
    // signed links never outlive the file (min 60 s, max 1 h)
    expect(signedUrlSeconds({ expires_at: "2026-12-22T00:10:00Z" }, now)).toBe(600);
    expect(signedUrlSeconds({ expires_at: "2026-12-22T05:00:00Z" }, now)).toBe(3600);
    expect(signedUrlSeconds({ expires_at: "2026-12-22T00:00:10Z" }, now)).toBe(60);
  });
});

describe("/api/internal/cleanup-files auth", () => {
  const SECRET = "x".repeat(40);
  afterEach(() => vi.unstubAllEnvs());
  it("401 without the secret, 503 when CRON_SECRET is unset", async () => {
    vi.doMock("@/lib/supabase/service", () => ({ createServiceClient: () => { throw new Error("must not be reached"); } }));
    const { GET } = await import("@/app/api/internal/cleanup-files/route");
    vi.stubEnv("CRON_SECRET", "");
    expect((await GET(new Request("http://x/api/internal/cleanup-files"))).status).toBe(503);
    vi.stubEnv("CRON_SECRET", SECRET);
    expect((await GET(new Request("http://x/api/internal/cleanup-files", { headers: { authorization: "Bearer wrong" } }))).status).toBe(401);
    expect((await GET(new Request("http://x/api/internal/cleanup-files"))).status).toBe(401);
  });
});
