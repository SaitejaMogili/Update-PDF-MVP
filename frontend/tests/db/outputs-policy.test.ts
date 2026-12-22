/**
 * Migration 0014: users can't read output objects directly (signed URLs only).
 * Isolated PGlite with Supabase-style storage stubs. No secrets.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createTestDb, seedUsers, asUser, USER_A } from "./supabase-shim";

const ROLLBACK = fileURLToPath(new URL("../../../supabase/rollbacks/0014_outputs_signed_urls_only.down.sql", import.meta.url));

async function visibleOutputs(db: Awaited<ReturnType<typeof createTestDb>>) {
  await db.exec(asUser(USER_A));
  try {
    return (await db.query(`select name from storage.objects where bucket_id = 'outputs'`)).rows.length;
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claims', '', false);`);
  }
}

async function setup(opts: { before?: string } = {}) {
  const db = await createTestDb(opts);
  await seedUsers(db);
  // Supabase grants table access on storage.objects; RLS decides what's visible.
  await db.exec(`grant select on storage.objects to authenticated;
    insert into storage.objects (bucket_id, name) values ('outputs', '${USER_A}/refunded-job.pdf'), ('uploads', '${USER_A}/mine.pdf');`);
  return db;
}

describe("0014 outputs are signed-URL only", () => {
  it("before 0014 a user could read their output objects directly (the loophole)", async () => {
    expect(await visibleOutputs(await setup({ before: "0014" }))).toBe(1);
  });
  it("after 0014 they can't; uploads policies are unchanged", async () => {
    const db = await setup();
    expect(await visibleOutputs(db)).toBe(0);
    await db.exec(asUser(USER_A));
    const uploads = (await db.query(`select name from storage.objects where bucket_id = 'uploads'`)).rows.length;
    await db.exec(`reset role; select set_config('request.jwt.claims', '', false);`);
    expect(uploads).toBe(1);
  });
  it("rollback restores the old policy", async () => {
    const db = await setup();
    await db.exec(readFileSync(ROLLBACK, "utf8"));
    expect(await visibleOutputs(db)).toBe(1);
  });
});
