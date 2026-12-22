/**
 * Migration 0012 rollback + re-apply on an isolated PGlite database. No secrets.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { applyMigration, createTestDb, seedUsers, tryAs, asUser, USER_A } from "./supabase-shim";

const ROLLBACK = fileURLToPath(new URL("../../../supabase/rollbacks/0012_job_credit_reconciliation.down.sql", import.meta.url));

describe("0012 rollback", () => {
  it("restores the pre-0012 schema, keeps the ledger, and 0012 can be re-applied", async () => {
    const db = await createTestDb();
    await seedUsers(db);
    await db.query(`select public.start_tool_job($1, 'compress', 1)`, [USER_A]);

    await db.exec(readFileSync(ROLLBACK, "utf8"));
    const fn = await db.query(`select 1 from pg_proc where proname in ('start_tool_job','fail_tool_job','complete_tool_job','reconcile_expired_tool_jobs')`);
    expect(fn.rows).toHaveLength(0);
    const cols = await db.query(`select 1 from information_schema.columns where table_name='tool_jobs' and column_name in ('expires_at','refunded_at')`);
    expect(cols.rows).toHaveLength(0);
    expect((await db.query(`select 1 from public.credit_ledger where reason = 'job_charge:compress'`)).rows).toHaveLength(1);
    // Pre-0012 behaviour is back: users may insert their own jobs (as 0002 allowed).
    expect((await tryAs(db, asUser(USER_A), `insert into public.tool_jobs (user_id, tool_slug, status) values ('${USER_A}', 'merge', 'processing');`)).allowed).toBe(true);

    await applyMigration(db, "0012");
    const r = await db.query<{ r: { ok: boolean } }>(`select public.start_tool_job($1, 'compress', 1) as r`, [USER_A]);
    expect(r.rows[0].r.ok).toBe(true);
  });
});
