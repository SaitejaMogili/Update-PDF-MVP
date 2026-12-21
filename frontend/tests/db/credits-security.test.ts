/**
 * Security regression tests for migration 0009 (BUG-001, BUG-012, BUG-015).
 * Runs every migration on an in-memory Supabase-like Postgres. No secrets.
 */
import { describe, it, expect, beforeAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import {
  createTestDb, seedUsers, tryAs, profile,
  asUser, asAnon, asService, USER_A, USER_B,
} from "./supabase-shim";

const ATTACKS: Array<[string, (db: PGlite) => Promise<{ allowed: boolean }>]> = [
  ["user sets own credits", (db) => tryAs(db, asUser(USER_A), `update public.profiles set credits_balance = 999999 where id = '${USER_A}';`)],
  ["user sets own plan", (db) => tryAs(db, asUser(USER_A), `update public.profiles set plan = 'business' where id = '${USER_A}';`)],
  ["user calls refund_credits for self", (db) => tryAs(db, asUser(USER_A), `select public.refund_credits('${USER_A}', 5000, 'hack');`)],
  ["user calls refund_credits for another user", (db) => tryAs(db, asUser(USER_A), `select public.refund_credits('${USER_B}', 5000, 'hack');`)],
  ["anon calls refund_credits", (db) => tryAs(db, asAnon, `select public.refund_credits('${USER_B}', 5000, 'hack');`)],
  ["user calls debit_credits on another user", (db) => tryAs(db, asUser(USER_A), `select public.debit_credits('${USER_B}', 50, 'grief');`)],
  ["user inserts a fake ledger row", (db) => tryAs(db, asUser(USER_A), `insert into public.credit_ledger (user_id, delta, reason, balance_after) values ('${USER_A}', 1000, 'fake', 1100);`)],
  ["user inserts a profile row", (db) => tryAs(db, asUser(USER_A), `insert into public.profiles (id, email) values ('${USER_A}', 'x@test.local') on conflict do nothing;`)],
];

const LEGIT: Array<[string, (db: PGlite) => Promise<{ allowed: boolean }>]> = [
  ["user updates own full_name", (db) => tryAs(db, asUser(USER_A), `update public.profiles set full_name = 'Test Name', updated_at = now() where id = '${USER_A}';`)],
  ["user reads own profile", (db) => tryAs(db, asUser(USER_A), `select * from public.profiles where id = '${USER_A}';`)],
  ["user reads own ledger", (db) => tryAs(db, asUser(USER_A), `select * from public.credit_ledger where user_id = '${USER_A}';`)],
  ["service sets plan + refresh date", (db) => tryAs(db, asService, `update public.profiles set plan = 'pro', credits_refresh_at = now() where id = '${USER_B}';`)],
  ["service sets credits", (db) => tryAs(db, asService, `update public.profiles set credits_balance = 2000 where id = '${USER_B}';`)],
  ["service debits credits", (db) => tryAs(db, asService, `select public.debit_credits('${USER_B}', 5, 'merge');`)],
  ["service refunds credits", (db) => tryAs(db, asService, `select public.refund_credits('${USER_B}', 5, 'merge_failed');`)],
];

describe("before 0009 — proves the tests detect the holes", () => {
  let db: PGlite;
  beforeAll(async () => {
    db = await createTestDb({ before: "0009" });
    await seedUsers(db);
  });
  for (const [name, run] of ATTACKS) {
    it(`VULNERABLE: ${name}`, async () => {
      expect((await run(db)).allowed).toBe(true);
    });
  }
});

describe("after 0009 — attacks blocked, app flows still work", () => {
  let db: PGlite;
  beforeAll(async () => {
    db = await createTestDb({ before: "0010" });
    await seedUsers(db);
  });

  for (const [name, run] of ATTACKS) {
    it(`blocked: ${name}`, async () => {
      expect((await run(db)).allowed).toBe(false);
    });
  }
  for (const [name, run] of LEGIT) {
    it(`allowed: ${name}`, async () => {
      expect((await run(db)).allowed).toBe(true);
    });
  }

  it("debit of a negative amount is refused (cannot mint credits)", async () => {
    const before = (await profile(db, USER_B)).credits_balance;
    await db.exec(asService);
    const r = await db.query<{ r: { ok: boolean; error: string } }>(`select public.debit_credits('${USER_B}', -500, 'x') as r`);
    await db.exec("reset role;");
    expect(r.rows[0].r.ok).toBe(false);
    expect(r.rows[0].r.error).toBe("invalid_amount");
    expect((await profile(db, USER_B)).credits_balance).toBe(before);
  });

  it("refund of 0 is rejected", async () => {
    expect((await tryAs(db, asService, `select public.refund_credits('${USER_B}', 0, 'x');`)).allowed).toBe(false);
  });

  it("signup trigger still creates a profile with 100 credits on the free plan", async () => {
    const id = "33333333-3333-3333-3333-333333333333";
    await db.exec(`insert into auth.users (id, email) values ('${id}', 'c@test.local');`);
    expect(await profile(db, id)).toEqual({ credits_balance: 100, plan: "free" });
  });

  it("backup trigger blocks billing-field changes even if a column grant is re-opened by mistake", async () => {
    await db.exec(`grant update (credits_balance, plan) on public.profiles to authenticated;`);
    try {
      const credits = await tryAs(db, asUser(USER_A), `update public.profiles set credits_balance = 999999 where id = '${USER_A}';`);
      const plan = await tryAs(db, asUser(USER_A), `update public.profiles set plan = 'business' where id = '${USER_A}';`);
      expect(credits.allowed).toBe(false);
      expect(credits.error).toMatch(/billing fields/);
      expect(plan.allowed).toBe(false);
    } finally {
      await db.exec(`revoke update (credits_balance, plan) on public.profiles from authenticated;`);
    }
  });

  it("users cannot read another user's profile or ledger (RLS)", async () => {
    await db.exec(asUser(USER_A));
    const p = await db.query(`select id from public.profiles where id = '${USER_B}'`);
    const l = await db.query(`select id from public.credit_ledger where user_id = '${USER_B}'`);
    await db.exec(`reset role; select set_config('request.jwt.claims', '', false);`);
    expect(p.rows).toHaveLength(0);
    expect(l.rows).toHaveLength(0);
  });
});

describe("rollback script", () => {
  it("restores the pre-0009 behaviour (and so must only be used in emergencies)", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const db = await createTestDb({ before: "0010" });
    await seedUsers(db);
    await db.exec(readFileSync(fileURLToPath(new URL("../../../supabase/rollbacks/0009_lock_credits_and_plan.down.sql", import.meta.url)), "utf8"));
    // legit flows still work after rollback
    expect((await tryAs(db, asUser(USER_A), `update public.profiles set full_name = 'X' where id = '${USER_A}';`)).allowed).toBe(true);
    expect((await tryAs(db, asService, `select public.debit_credits('${USER_B}', 5, 'merge');`)).allowed).toBe(true);
    // and the old hole is back — confirms the rollback is complete
    expect((await tryAs(db, asUser(USER_A), `update public.profiles set credits_balance = 5 where id = '${USER_A}';`)).allowed).toBe(true);
  });
});
