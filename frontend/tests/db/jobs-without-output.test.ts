/**
 * Migration 0013 (BUG-041): jobs without an output file. Real SQL on isolated PGlite.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { applyMigration, createTestDb, seedUsers, tryAs, asUser, USER_A, USER_B } from "./supabase-shim";
import { insertFile, job } from "./pglite-rpc";

const ROLLBACK = fileURLToPath(new URL("../../../supabase/rollbacks/0013_jobs_without_output.down.sql", import.meta.url));

async function start(db: Awaited<ReturnType<typeof createTestDb>>) {
  const r = await db.query<{ r: { job_id: string } }>(`select public.start_tool_job($1, 'summarize', 3) as r`, [USER_A]);
  return r.rows[0].r.job_id;
}

describe("0013 jobs without output", () => {
  it("before 0013 a null output is refused; after, it completes", async () => {
    const db = await createTestDb({ upTo: "0012" });
    await seedUsers(db);
    const a = await start(db);
    const before = await db.query<{ r: { ok: boolean } }>(`select public.complete_tool_job($1, null) as r`, [a]);
    expect(before.rows[0].r.ok).toBe(false);

    await applyMigration(db, "0013");
    const after = await db.query<{ r: { ok: boolean } }>(`select public.complete_tool_job($1, null) as r`, [a]);
    expect(after.rows[0].r.ok).toBe(true);
    expect((await job(db, a)).status).toBe("done");
  });

  it("a non-null output must still belong to the job's user; expiry and refund rules unchanged", async () => {
    const db = await createTestDb();
    await seedUsers(db);
    const a = await start(db);
    const foreign = await insertFile(db, USER_B);
    const r = await db.query<{ r: { ok: boolean; error: string } }>(`select public.complete_tool_job($1, $2) as r`, [a, foreign]);
    expect(r.rows[0].r).toMatchObject({ ok: false, error: "invalid_output" });

    const b = await start(db);
    await db.query(`update public.tool_jobs set expires_at = now() - interval '1 second' where id = $1`, [b]);
    const late = await db.query<{ r: { ok: boolean; error: string } }>(`select public.complete_tool_job($1, null) as r`, [b]);
    expect(late.rows[0].r).toMatchObject({ ok: false, error: "expired" });

    const c = await start(db);
    await db.query(`select public.fail_tool_job($1, 'x')`, [c]);
    const afterRefund = await db.query<{ r: { ok: boolean } }>(`select public.complete_tool_job($1, null) as r`, [c]);
    expect(afterRefund.rows[0].r.ok).toBe(false);
  });

  it("users still can't call it", async () => {
    const db = await createTestDb();
    await seedUsers(db);
    const a = await start(db);
    expect((await tryAs(db, asUser(USER_A), `select public.complete_tool_job('${a}', null);`)).allowed).toBe(false);
  });

  it("rollback restores the output-required version; 0013 re-applies", async () => {
    const db = await createTestDb();
    await seedUsers(db);
    await db.exec(readFileSync(ROLLBACK, "utf8"));
    const a = await start(db);
    expect((await db.query<{ r: { ok: boolean } }>(`select public.complete_tool_job($1, null) as r`, [a])).rows[0].r.ok).toBe(false);
    await applyMigration(db, "0013");
    expect((await db.query<{ r: { ok: boolean } }>(`select public.complete_tool_job($1, null) as r`, [a])).rows[0].r.ok).toBe(true);
  });
});
