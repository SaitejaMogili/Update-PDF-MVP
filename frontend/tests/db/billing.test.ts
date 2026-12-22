/**
 * Regression tests for migration 0010 — apply_billing_event (BUG-020 and related).
 * Synthetic Stripe ids only. No secrets.
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createTestDb, seedUsers, tryAs, profile, asUser, asService, USER_A } from "./supabase-shim";

const ALLOW = { free: 100, pro: 2000, business: 10000 };

let db: PGlite;
let n = 0;
const evt = () => `evt_test_${++n}`;

async function apply(args: {
  event?: string; type?: string; action: string; plan: string | null;
  grantKey?: string | null; periodEnd?: string | null; user?: string;
}) {
  await db.exec(asService);
  try {
    const r = await db.query<{ r: Record<string, unknown> }>(
      `select public.apply_billing_event($1, $2, $3, $4, $5, $6::jsonb, $7::timestamptz, $8) as r`,
      [args.event ?? evt(), args.type ?? "test.event", args.user ?? USER_A, args.action, args.plan,
       JSON.stringify(ALLOW), args.periodEnd ?? null, args.grantKey ?? null]
    );
    return r.rows[0].r;
  } finally {
    await db.exec("reset role;");
  }
}

async function setProfile(credits: number, plan: string) {
  await db.exec(`update public.profiles set credits_balance = ${credits}, plan = '${plan}' where id = '${USER_A}'`);
}

async function ledgerSum() {
  const r = await db.query<{ s: number }>(`select coalesce(sum(delta), 0)::int as s from public.credit_ledger where user_id = '${USER_A}'`);
  return r.rows[0].s;
}

beforeEach(async () => {
  db = await createTestDb();
  await seedUsers(db);
});

describe("renewal (BUG-020)", () => {
  it("resets the balance to exactly the plan allowance — not allowance × 2", async () => {
    await setProfile(1500, "pro");
    const r = await apply({ action: "renewal", plan: "pro", grantKey: "invoice:in_1", periodEnd: "2027-02-01T00:00:00Z" });
    expect(r).toMatchObject({ ok: true, duplicate: false, balance: 2000, delta: 500 });
    expect(await profile(db, USER_A)).toEqual({ credits_balance: 2000, plan: "pro" });
  });

  it("unused credits do not roll over (2500 → 2000) and the ledger records the true delta", async () => {
    await setProfile(2500, "pro");
    const r = await apply({ action: "renewal", plan: "pro", grantKey: "invoice:in_2" });
    expect(r).toMatchObject({ balance: 2000, delta: -500 });
    expect(await ledgerSum()).toBe(-500);
  });

  it("moves the credit refresh date to the new period end", async () => {
    await setProfile(10, "pro");
    await apply({ action: "renewal", plan: "pro", grantKey: "invoice:in_3", periodEnd: "2027-03-01T00:00:00Z" });
    const r = await db.query<{ d: string }>(`select credits_refresh_at::text as d from public.profiles where id = '${USER_A}'`);
    expect(r.rows[0].d).toContain("2027-03-01");
  });
});

describe("duplicate and concurrent events", () => {
  it("the same Stripe event delivered twice grants once", async () => {
    await setProfile(100, "free");
    const first = await apply({ event: "evt_dup", action: "subscription_start", plan: "pro", grantKey: "invoice:in_10" });
    const second = await apply({ event: "evt_dup", action: "subscription_start", plan: "pro", grantKey: "invoice:in_10" });
    expect(first).toMatchObject({ duplicate: false, balance: 2100 });
    expect(second).toMatchObject({ duplicate: true, reason: "event_already_processed" });
    expect((await profile(db, USER_A)).credits_balance).toBe(2100);
  });

  it("invoice.paid + invoice.payment_succeeded for the same invoice renew once", async () => {
    await setProfile(300, "pro");
    await apply({ type: "invoice.paid", action: "renewal", plan: "pro", grantKey: "invoice:in_11" });
    await db.exec(`update public.profiles set credits_balance = 1999 where id = '${USER_A}'`); // user spent 1
    const second = await apply({ type: "invoice.payment_succeeded", action: "renewal", plan: "pro", grantKey: "invoice:in_11" });
    expect(second).toMatchObject({ duplicate: true, reason: "grant_already_applied" });
    expect((await profile(db, USER_A)).credits_balance).toBe(1999); // not reset again
  });

  it("checkout.session.completed + first invoice grant the starting allowance once", async () => {
    await setProfile(100, "free");
    await apply({ type: "checkout.session.completed", action: "subscription_start", plan: "pro", grantKey: "invoice:in_12" });
    await apply({ type: "invoice.payment_succeeded", action: "subscription_start", plan: "pro", grantKey: "invoice:in_12" });
    expect(await profile(db, USER_A)).toEqual({ credits_balance: 2100, plan: "pro" });
  });

  it("concurrent deliveries of the same event (Promise.all) grant once", async () => {
    // PGlite runs one connection, so this checks the logic under interleaved calls;
    // cross-connection safety comes from FOR UPDATE + unique keys (see BILLING_POLICY.md).
    await setProfile(100, "free");
    const results = await Promise.all(
      Array.from({ length: 5 }, () => apply({ event: "evt_race", action: "subscription_start", plan: "pro", grantKey: "invoice:in_13" }))
    );
    expect(results.filter((r) => r.duplicate === false)).toHaveLength(1);
    expect((await profile(db, USER_A)).credits_balance).toBe(2100);
  });

  it("a racing unique-key conflict is reported as a duplicate and changes nothing", async () => {
    await setProfile(100, "free");
    // Simulate another transaction having committed the grant between our checks:
    await db.exec(`insert into public.billing_events (event_id, event_type, action, grant_key) values ('evt_other', 'x', 'renewal', 'invoice:in_14')`);
    const r = await apply({ action: "renewal", plan: "pro", grantKey: "invoice:in_14" });
    expect(r).toMatchObject({ duplicate: true });
    expect((await profile(db, USER_A)).credits_balance).toBe(100);
  });
});

describe("subscription start, upgrades, downgrades, cancellation", () => {
  it("start keeps leftover free credits and adds the paid allowance", async () => {
    await setProfile(40, "free");
    expect(await apply({ action: "subscription_start", plan: "pro", grantKey: "invoice:in_20" })).toMatchObject({ balance: 2040, plan: "pro" });
  });

  it("subscription.updated (active) arriving BEFORE the first payment grants nothing extra", async () => {
    await setProfile(100, "free");
    await apply({ action: "plan_change", plan: "pro", grantKey: "upgrade:sub_1:p1:pro" });
    expect((await profile(db, USER_A)).credits_balance).toBe(100);
    await apply({ action: "subscription_start", plan: "pro", grantKey: "invoice:in_21" });
    expect(await profile(db, USER_A)).toEqual({ credits_balance: 2100, plan: "pro" });
  });

  it("upgrade pro → business adds the difference (8000) once per period", async () => {
    await setProfile(500, "pro");
    expect(await apply({ action: "plan_change", plan: "business", grantKey: "upgrade:sub_2:p1:business" })).toMatchObject({ balance: 8500, plan: "business" });
    // downgrade then upgrade again in the same period: plan follows, no second grant
    await apply({ action: "plan_change", plan: "pro", grantKey: "upgrade:sub_2:p1:pro" });
    const again = await apply({ action: "plan_change", plan: "business", grantKey: "upgrade:sub_2:p1:business" });
    expect(again).toMatchObject({ plan: "business", balance: 8500, delta: 0 });
  });

  it("downgrade business → pro changes the plan but keeps the balance until renewal", async () => {
    await setProfile(7000, "business");
    expect(await apply({ action: "plan_change", plan: "pro", grantKey: "upgrade:sub_3:p1:pro" })).toMatchObject({ plan: "pro", balance: 7000, delta: 0 });
    expect(await apply({ action: "renewal", plan: "pro", grantKey: "invoice:in_30" })).toMatchObject({ balance: 2000 });
  });

  it("a subscription.updated with the same plan (e.g. at renewal) changes nothing", async () => {
    await setProfile(1234, "pro");
    expect(await apply({ action: "plan_change", plan: "pro", grantKey: "upgrade:sub_4:p2:pro" })).toMatchObject({ delta: 0, balance: 1234 });
  });

  it("cancel moves to free and keeps the remaining balance", async () => {
    await setProfile(900, "pro");
    expect(await apply({ action: "cancel", plan: null })).toMatchObject({ plan: "free", balance: 900, delta: 0 });
  });

  it("sync (past_due) changes neither plan nor credits", async () => {
    await setProfile(900, "pro");
    expect(await apply({ action: "sync", plan: null })).toMatchObject({ plan: "pro", balance: 900 });
  });
});

describe("input validation and access control", () => {
  it("rejects unknown actions and plans", async () => {
    await expect(apply({ action: "free_money", plan: "pro" })).rejects.toThrow(/unknown billing action/);
    await expect(apply({ action: "renewal", plan: "platinum" })).rejects.toThrow(/unknown plan/);
    await expect(apply({ action: "renewal", plan: null })).rejects.toThrow(/plan required/);
  });

  it("returns user_not_found for a missing user and records nothing", async () => {
    const r = await apply({ action: "renewal", plan: "pro", user: "99999999-9999-9999-9999-999999999999", grantKey: "invoice:in_40" });
    expect(r).toMatchObject({ ok: false, error: "user_not_found" });
    const c = await db.query<{ c: number }>(`select count(*)::int as c from public.billing_events`);
    expect(c.rows[0].c).toBe(0);
  });

  it("signed-in users cannot call apply_billing_event or read billing_events", async () => {
    const call = await tryAs(db, asUser(USER_A),
      `select public.apply_billing_event('evt_x', 't', '${USER_A}', 'renewal', 'business', '{"business":10000}'::jsonb, null, 'k');`);
    const read = await tryAs(db, asUser(USER_A), `select * from public.billing_events;`);
    expect(call.allowed).toBe(false);
    expect(read.allowed).toBe(false);
  });

  it("subscriptions now enforce one row per user (webhook upsert target)", async () => {
    await db.exec(`insert into public.subscriptions (user_id, plan, status, stripe_subscription_id) values ('${USER_A}', 'pro', 'active', 'sub_a')`);
    await expect(db.exec(`insert into public.subscriptions (user_id, plan, status, stripe_subscription_id) values ('${USER_A}', 'pro', 'active', 'sub_b')`)).rejects.toThrow();
  });
});

describe("rollback script 0010", () => {
  it("removes the billing function and indexes, keeps billing_events, and 0009's rollback still applies after it", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const rb = (f: string) => readFileSync(fileURLToPath(new URL(`../../../supabase/rollbacks/${f}`, import.meta.url)), "utf8");
    await db.exec(rb("0010_billing_idempotency.down.sql"));
    const fn = await db.query<{ f: string | null }>(`select to_regprocedure('public.apply_billing_event(text,text,uuid,text,text,jsonb,timestamptz,text)')::text as f`);
    const tbl = await db.query<{ t: string | null }>(`select to_regclass('public.billing_events')::text as t`);
    expect(fn.rows[0].f).toBeNull();
    expect(tbl.rows[0].t).toBe("billing_events");
    await db.exec(rb("0009_lock_credits_and_plan.down.sql"));
  });
});
