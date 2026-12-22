import "server-only";
import type Stripe from "stripe";
import { PLANS, type PlanKey } from "@/lib/config/pricing";

/**
 * Stripe webhook business logic.
 *
 * Every credit or plan change goes through the database function
 * `apply_billing_event` (migration 0010), which is atomic and idempotent:
 * the same Stripe event, or a second event for the same invoice, can never
 * grant credits twice — even if Stripe retries or delivers events concurrently.
 *
 * Any database error is thrown, so the route returns 500 and Stripe retries.
 * Retries are safe because of the idempotency above.
 *
 * Billing policy: see docs/BILLING_POLICY.md.
 */

export type BillingAction = "subscription_start" | "renewal" | "plan_change" | "cancel" | "sync";

export interface ApplyBillingArgs {
  p_event_id: string;
  p_event_type: string;
  p_user_id: string;
  p_action: BillingAction;
  p_plan: PlanKey | null;
  p_allowances: Record<PlanKey, number>;
  p_period_end: string | null;
  p_grant_key: string | null;
}

export interface SubscriptionRow {
  user_id: string;
  stripe_customer_id: string | null;
  stripe_subscription_id: string;
  plan: PlanKey;
  status: string;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  seats: number;
}

type DbResult = { error: { message: string } | null };

/** Everything the handlers need from the outside world — injectable for tests. */
export interface BillingDeps {
  applyBillingEvent(args: ApplyBillingArgs): Promise<DbResult & { data: unknown }>;
  upsertSubscription(row: SubscriptionRow): Promise<DbResult>;
  updateSubscription(stripeSubscriptionId: string, patch: Partial<SubscriptionRow>): Promise<DbResult>;
  findUserIdBySubscription(stripeSubscriptionId: string | null, customerId: string | null): Promise<string | null>;
  retrieveSubscription(id: string): Promise<Stripe.Subscription>;
}

export type HandleResult =
  | { handled: true; action: BillingAction; result: unknown }
  | { handled: false; reason: string };

// ── helpers ──────────────────────────────────────────────────────────────────

export function planAllowances(): Record<PlanKey, number> {
  return {
    free: PLANS.free.credits,
    pro: PLANS.pro.credits,
    business: PLANS.business.credits,
  };
}

/** Plan comes from the subscription's price (so portal upgrades/downgrades are seen); metadata is a fallback. */
export function planFromSubscription(sub: Stripe.Subscription): PlanKey | null {
  const priceId = sub.items?.data?.[0]?.price?.id;
  if (priceId) {
    if (PLANS.pro.priceId && priceId === PLANS.pro.priceId) return "pro";
    if (PLANS.business.priceId && priceId === PLANS.business.priceId) return "business";
  }
  const meta = sub.metadata?.plan;
  if (meta === "pro" || meta === "business") return meta;
  return null;
}

function periodEndOf(sub: Stripe.Subscription): string | null {
  const raw = sub.items?.data?.[0]?.current_period_end;
  return raw ? new Date(raw * 1000).toISOString() : null;
}

function idOf(x: string | { id: string } | null | undefined): string | null {
  if (!x) return null;
  return typeof x === "string" ? x : x.id;
}

function subscriptionIdFromInvoice(invoice: Stripe.Invoice): string | null {
  return idOf(invoice.parent?.subscription_details?.subscription as string | { id: string } | null | undefined);
}

async function apply(deps: BillingDeps, args: ApplyBillingArgs): Promise<unknown> {
  const { data, error } = await deps.applyBillingEvent(args);
  if (error) throw new Error(`apply_billing_event failed: ${error.message}`);
  const result = data as { ok?: boolean; error?: string } | null;
  if (result && result.ok === false) throw new Error(`apply_billing_event rejected: ${result.error}`);
  return data;
}

async function check(p: Promise<DbResult>, what: string) {
  const { error } = await p;
  if (error) throw new Error(`${what} failed: ${error.message}`);
}

// ── main entry ───────────────────────────────────────────────────────────────

export async function handleStripeEvent(event: Stripe.Event, deps: BillingDeps): Promise<HandleResult> {
  switch (event.type) {
    case "checkout.session.completed":
      return onCheckoutCompleted(event, event.data.object as Stripe.Checkout.Session, deps);
    case "invoice.paid":
    case "invoice.payment_succeeded":
      return onInvoicePaid(event, event.data.object as Stripe.Invoice, deps);
    case "invoice.payment_failed":
      // Policy: a failed payment never grants credits. Stripe's retry/dunning
      // settings decide when the subscription is cancelled (→ subscription.deleted).
      return { handled: false, reason: "payment_failed_no_credits" };
    case "customer.subscription.updated":
      return onSubscriptionUpdated(event, event.data.object as Stripe.Subscription, deps);
    case "customer.subscription.deleted":
      return onSubscriptionDeleted(event, event.data.object as Stripe.Subscription, deps);
    default:
      return { handled: false, reason: "ignored_event_type" };
  }
}

// ── handlers ─────────────────────────────────────────────────────────────────

async function onCheckoutCompleted(
  event: Stripe.Event,
  session: Stripe.Checkout.Session,
  deps: BillingDeps
): Promise<HandleResult> {
  if (session.mode !== "subscription") return { handled: false, reason: "not_subscription_checkout" };

  const userId = session.client_reference_id ?? session.metadata?.user_id ?? null;
  const subscriptionId = idOf(session.subscription as string | { id: string } | null);
  if (!userId || !subscriptionId) return { handled: false, reason: "missing_user_or_subscription" };

  const sub = await deps.retrieveSubscription(subscriptionId);
  const plan = planFromSubscription(sub) ?? (session.metadata?.plan as PlanKey | undefined) ?? null;
  if (!plan || plan === "free") return { handled: false, reason: "unknown_plan" };

  const periodEnd = periodEndOf(sub);

  await check(
    deps.upsertSubscription({
      user_id: userId,
      stripe_customer_id: idOf(session.customer as string | { id: string } | null),
      stripe_subscription_id: subscriptionId,
      plan,
      status: sub.status,
      current_period_end: periodEnd,
      cancel_at_period_end: sub.cancel_at_period_end,
      seats: 1,
    }),
    "upsert subscription"
  );

  // Policy: no credits unless Stripe says the checkout was paid.
  if (session.payment_status !== "paid") {
    return { handled: false, reason: "checkout_not_paid" };
  }

  // Same grant key as the first invoice's invoice.paid event → only one grant.
  const invoiceId = idOf(session.invoice as string | { id: string } | null);
  const result = await apply(deps, {
    p_event_id: event.id,
    p_event_type: event.type,
    p_user_id: userId,
    p_action: "subscription_start",
    p_plan: plan,
    p_allowances: planAllowances(),
    p_period_end: periodEnd,
    p_grant_key: invoiceId ? `invoice:${invoiceId}` : `sub_start:${subscriptionId}`,
  });
  return { handled: true, action: "subscription_start", result };
}

async function onInvoicePaid(event: Stripe.Event, invoice: Stripe.Invoice, deps: BillingDeps): Promise<HandleResult> {
  const reason = invoice.billing_reason;
  let action: BillingAction;
  if (reason === "subscription_create") action = "subscription_start";
  else if (reason === "subscription_cycle") action = "renewal";
  else return { handled: false, reason: `ignored_billing_reason_${reason ?? "none"}` };

  if (invoice.status && invoice.status !== "paid") return { handled: false, reason: "invoice_not_paid" };

  const subscriptionId = subscriptionIdFromInvoice(invoice);
  if (!subscriptionId) return { handled: false, reason: "no_subscription_on_invoice" };

  const sub = await deps.retrieveSubscription(subscriptionId);
  const plan = planFromSubscription(sub);
  if (!plan) return { handled: false, reason: "unknown_plan" };

  const userId =
    invoice.parent?.subscription_details?.metadata?.user_id ??
    sub.metadata?.user_id ??
    (await deps.findUserIdBySubscription(subscriptionId, idOf(invoice.customer as string | { id: string } | null)));
  if (!userId) throw new Error(`No user for subscription ${subscriptionId}`); // 500 → Stripe retries later

  const result = await apply(deps, {
    p_event_id: event.id,
    p_event_type: event.type,
    p_user_id: userId,
    p_action: action,
    p_plan: plan,
    p_allowances: planAllowances(),
    p_period_end: periodEndOf(sub),
    p_grant_key: `invoice:${invoice.id}`,
  });
  return { handled: true, action, result };
}

async function onSubscriptionUpdated(
  event: Stripe.Event,
  sub: Stripe.Subscription,
  deps: BillingDeps
): Promise<HandleResult> {
  const userId = sub.metadata?.user_id ?? (await deps.findUserIdBySubscription(sub.id, idOf(sub.customer as string | { id: string } | null)));
  if (!userId) return { handled: false, reason: "unknown_user" };

  const plan = planFromSubscription(sub);
  const periodEnd = periodEndOf(sub);

  await check(
    deps.updateSubscription(sub.id, {
      ...(plan ? { plan } : {}),
      status: sub.status,
      current_period_end: periodEnd,
      cancel_at_period_end: sub.cancel_at_period_end,
    }),
    "update subscription"
  );

  let action: BillingAction;
  let grantKey: string | null = null;
  switch (sub.status) {
    case "active":
    case "trialing":
      if (!plan) return { handled: false, reason: "unknown_plan" };
      action = "plan_change";
      // Upgrade credits at most once per plan per billing period.
      grantKey = `upgrade:${sub.id}:${periodEnd ?? "none"}:${plan}`;
      break;
    case "past_due":
      // Policy: keep the current plan during Stripe's retry window; no new credits.
      action = "sync";
      break;
    case "unpaid":
    case "canceled":
    case "incomplete_expired":
      action = "cancel";
      break;
    default:
      return { handled: false, reason: `ignored_status_${sub.status}` };
  }

  const result = await apply(deps, {
    p_event_id: event.id,
    p_event_type: event.type,
    p_user_id: userId,
    p_action: action,
    p_plan: action === "plan_change" ? plan : null,
    p_allowances: planAllowances(),
    // Only a renewal moves the credit refresh date; plan changes keep it.
    p_period_end: null,
    p_grant_key: grantKey,
  });
  return { handled: true, action, result };
}

async function onSubscriptionDeleted(
  event: Stripe.Event,
  sub: Stripe.Subscription,
  deps: BillingDeps
): Promise<HandleResult> {
  await check(
    deps.updateSubscription(sub.id, { status: "canceled", cancel_at_period_end: false }),
    "update subscription"
  );

  const userId = sub.metadata?.user_id ?? (await deps.findUserIdBySubscription(sub.id, idOf(sub.customer as string | { id: string } | null)));
  if (!userId) return { handled: false, reason: "unknown_user" };

  const result = await apply(deps, {
    p_event_id: event.id,
    p_event_type: event.type,
    p_user_id: userId,
    p_action: "cancel",
    p_plan: null,
    p_allowances: planAllowances(),
    p_period_end: null,
    p_grant_key: null,
  });
  return { handled: true, action: "cancel", result };
}
