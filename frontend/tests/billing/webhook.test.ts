/**
 * Webhook regression tests with synthetic Stripe events (no network, no real keys).
 * - Handler tests: event → correct billing action, with fake dependencies.
 * - Route tests: real Stripe signature verification using a synthetic secret.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import Stripe from "stripe";
import type { BillingDeps, ApplyBillingArgs } from "@/lib/billing/webhook";

// ── fake Stripe API + Supabase for the route tests ───────────────────────────
const retrieveMock = vi.fn();
vi.mock("@/lib/stripe", async () => {
  const real = new Stripe("sk_test_synthetic_not_a_real_key");
  return {
    stripe: {
      webhooks: real.webhooks,
      subscriptions: { retrieve: (...a: unknown[]) => retrieveMock(...a) },
    },
  };
});

const rpcMock = vi.fn();
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    rpc: (...a: unknown[]) => rpcMock(...a),
    from: () => ({
      upsert: async () => ({ error: null }),
      update: () => ({ eq: async () => ({ error: null }) }),
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }),
    }),
  }),
}));

const { handleStripeEvent } = await import("@/lib/billing/webhook");
const { POST } = await import("@/app/api/webhooks/stripe/route");

// ── synthetic fixtures ───────────────────────────────────────────────────────
const USER = "11111111-1111-1111-1111-111111111111";
const PERIOD_END = 1801440000; // fixed unix time

function sub(over: Partial<Record<string, unknown>> = {}, price = "price_test_pro"): Stripe.Subscription {
  return {
    id: "sub_test_1",
    object: "subscription",
    customer: "cus_test_1",
    status: "active",
    cancel_at_period_end: false,
    metadata: { user_id: USER, plan: "pro" },
    items: { data: [{ price: { id: price }, current_period_end: PERIOD_END }] },
    ...over,
  } as unknown as Stripe.Subscription;
}

function event(type: string, object: unknown, id = `evt_${Math.random().toString(36).slice(2)}`): Stripe.Event {
  return { id, type, object: "event", data: { object } } as unknown as Stripe.Event;
}

function invoice(billing_reason: string, over: Record<string, unknown> = {}) {
  return {
    id: "in_test_1",
    object: "invoice",
    status: "paid",
    billing_reason,
    customer: "cus_test_1",
    parent: { subscription_details: { subscription: "sub_test_1", metadata: { user_id: USER } } },
    ...over,
  };
}

function fakeDeps(subscription = sub()) {
  const calls: ApplyBillingArgs[] = [];
  const deps: BillingDeps = {
    applyBillingEvent: vi.fn(async (args) => { calls.push(args); return { data: { ok: true }, error: null }; }),
    upsertSubscription: vi.fn(async () => ({ error: null })),
    updateSubscription: vi.fn(async () => ({ error: null })),
    findUserIdBySubscription: vi.fn(async () => USER),
    retrieveSubscription: vi.fn(async () => subscription),
  };
  return { deps, calls };
}

// ── handler tests ────────────────────────────────────────────────────────────
describe("handleStripeEvent", () => {
  it("renewal invoice → one 'renewal' with the pro allowance and an invoice grant key", async () => {
    const { deps, calls } = fakeDeps();
    const r = await handleStripeEvent(event("invoice.payment_succeeded", invoice("subscription_cycle"), "evt_r1"), deps);
    expect(r).toMatchObject({ handled: true, action: "renewal" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      p_event_id: "evt_r1", p_action: "renewal", p_plan: "pro", p_user_id: USER,
      p_grant_key: "invoice:in_test_1", p_allowances: { free: 100, pro: 2000, business: 10000 },
    });
    expect(calls[0].p_period_end).toBe(new Date(PERIOD_END * 1000).toISOString());
  });

  it("invoice.paid is handled the same way (deduped by grant key in the database)", async () => {
    const { deps, calls } = fakeDeps();
    await handleStripeEvent(event("invoice.paid", invoice("subscription_cycle")), deps);
    expect(calls[0]).toMatchObject({ p_action: "renewal", p_grant_key: "invoice:in_test_1" });
  });

  it("first invoice → subscription_start with the same grant key checkout uses", async () => {
    const { deps, calls } = fakeDeps();
    await handleStripeEvent(event("invoice.payment_succeeded", invoice("subscription_create")), deps);
    expect(calls[0]).toMatchObject({ p_action: "subscription_start", p_grant_key: "invoice:in_test_1" });
  });

  it("failed payment grants nothing", async () => {
    const { deps, calls } = fakeDeps();
    const r = await handleStripeEvent(event("invoice.payment_failed", invoice("subscription_cycle", { status: "open" })), deps);
    expect(r).toMatchObject({ handled: false, reason: "payment_failed_no_credits" });
    expect(calls).toHaveLength(0);
  });

  it("an unpaid renewal invoice grants nothing", async () => {
    const { deps, calls } = fakeDeps();
    await handleStripeEvent(event("invoice.payment_succeeded", invoice("subscription_cycle", { status: "open" })), deps);
    expect(calls).toHaveLength(0);
  });

  it("proration invoices (subscription_update) grant nothing — upgrades go through subscription.updated", async () => {
    const { deps, calls } = fakeDeps();
    await handleStripeEvent(event("invoice.payment_succeeded", invoice("subscription_update")), deps);
    expect(calls).toHaveLength(0);
  });

  it("plan is read from the price, so a portal upgrade to business is seen even if metadata says pro", async () => {
    const { deps, calls } = fakeDeps(sub({}, "price_test_business"));
    await handleStripeEvent(event("customer.subscription.updated", sub({}, "price_test_business")), deps);
    expect(calls[0]).toMatchObject({ p_action: "plan_change", p_plan: "business" });
    expect(calls[0].p_grant_key).toBe(`upgrade:sub_test_1:${new Date(PERIOD_END * 1000).toISOString()}:business`);
  });

  it("past_due keeps the plan (sync), unpaid/canceled → cancel", async () => {
    for (const [status, action] of [["past_due", "sync"], ["unpaid", "cancel"], ["canceled", "cancel"]] as const) {
      const { deps, calls } = fakeDeps();
      await handleStripeEvent(event("customer.subscription.updated", sub({ status })), deps);
      expect(calls[0].p_action).toBe(action);
    }
  });

  it("subscription.deleted → cancel", async () => {
    const { deps, calls } = fakeDeps();
    await handleStripeEvent(event("customer.subscription.deleted", sub({ status: "canceled" })), deps);
    expect(calls[0]).toMatchObject({ p_action: "cancel", p_plan: null });
  });

  it("checkout paid → stores the subscription and grants subscription_start once", async () => {
    const { deps, calls } = fakeDeps();
    const session = {
      object: "checkout.session", mode: "subscription", payment_status: "paid",
      client_reference_id: USER, customer: "cus_test_1", subscription: "sub_test_1",
      invoice: "in_test_1", metadata: { user_id: USER, plan: "pro" },
    };
    await handleStripeEvent(event("checkout.session.completed", session), deps);
    expect(deps.upsertSubscription).toHaveBeenCalledWith(expect.objectContaining({ user_id: USER, plan: "pro", stripe_subscription_id: "sub_test_1" }));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ p_action: "subscription_start", p_grant_key: "invoice:in_test_1" });
  });

  it("checkout not paid → subscription stored, no credits", async () => {
    const { deps, calls } = fakeDeps();
    const session = {
      object: "checkout.session", mode: "subscription", payment_status: "unpaid",
      client_reference_id: USER, customer: "cus_test_1", subscription: "sub_test_1", invoice: "in_test_1", metadata: {},
    };
    const r = await handleStripeEvent(event("checkout.session.completed", session), deps);
    expect(r).toMatchObject({ handled: false, reason: "checkout_not_paid" });
    expect(calls).toHaveLength(0);
  });

  it("a database error is thrown (so Stripe retries) instead of being silently ignored", async () => {
    const { deps } = fakeDeps();
    deps.applyBillingEvent = vi.fn(async () => ({ data: null, error: { message: "db down" } }));
    await expect(handleStripeEvent(event("invoice.payment_succeeded", invoice("subscription_cycle")), deps)).rejects.toThrow(/db down/);
  });

  it("an unknown user on a renewal is thrown (retry later) rather than dropped", async () => {
    const { deps } = fakeDeps(sub({ metadata: {} }));
    deps.findUserIdBySubscription = vi.fn(async () => null);
    const inv = invoice("subscription_cycle", { parent: { subscription_details: { subscription: "sub_test_1", metadata: {} } } });
    await expect(handleStripeEvent(event("invoice.payment_succeeded", inv), deps)).rejects.toThrow(/No user/);
  });
});

// ── route tests (real signature verification) ────────────────────────────────
describe("POST /api/webhooks/stripe", () => {
  const stripeReal = new Stripe("sk_test_synthetic_not_a_real_key");
  const SECRET = "whsec_test_synthetic";

  function signedRequest(payload: object, secret = SECRET) {
    const body = JSON.stringify(payload);
    const header = stripeReal.webhooks.generateTestHeaderString({ payload: body, secret });
    return new Request("http://localhost/api/webhooks/stripe", {
      method: "POST", body, headers: { "stripe-signature": header, "content-type": "application/json" },
    });
  }

  beforeEach(() => {
    rpcMock.mockReset();
    retrieveMock.mockReset();
    retrieveMock.mockResolvedValue(sub());
  });

  it("rejects a request with no signature (400)", async () => {
    const res = await POST(new Request("http://localhost/x", { method: "POST", body: "{}" }));
    expect(res.status).toBe(400);
  });

  it("rejects a forged signature (400) and touches nothing", async () => {
    const res = await POST(signedRequest({ id: "evt_f", type: "invoice.payment_succeeded", data: { object: invoice("subscription_cycle") } }, "whsec_wrong"));
    expect(res.status).toBe(400);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("valid signed renewal → 200 and exactly one apply_billing_event call", async () => {
    rpcMock.mockResolvedValue({ data: { ok: true }, error: null });
    const res = await POST(signedRequest({ id: "evt_ok", object: "event", type: "invoice.payment_succeeded", data: { object: invoice("subscription_cycle") } }));
    expect(res.status).toBe(200);
    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(rpcMock.mock.calls[0][0]).toBe("apply_billing_event");
    expect(rpcMock.mock.calls[0][1]).toMatchObject({ p_action: "renewal", p_event_id: "evt_ok" });
  });

  it("database failure → 500 so Stripe retries", async () => {
    rpcMock.mockResolvedValue({ data: null, error: { message: "db down" } });
    const res = await POST(signedRequest({ id: "evt_fail", object: "event", type: "invoice.payment_succeeded", data: { object: invoice("subscription_cycle") } }));
    expect(res.status).toBe(500);
  });

  it("ignored event types → 200 with no database calls", async () => {
    const res = await POST(signedRequest({ id: "evt_ign", object: "event", type: "customer.created", data: { object: {} } }));
    expect(res.status).toBe(200);
    expect(rpcMock).not.toHaveBeenCalled();
  });
});
