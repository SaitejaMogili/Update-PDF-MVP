import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { stripe } from "@/lib/stripe";
import { createServiceClient } from "@/lib/supabase/service";
import { handleStripeEvent, type BillingDeps } from "@/lib/billing/webhook";

export const dynamic = "force-dynamic";

// Raw body needed for Stripe signature verification — do NOT call request.json()
export async function POST(request: Request) {
  const body = await request.text();
  const sig = request.headers.get("stripe-signature");

  if (!sig) return NextResponse.json({ error: "Missing signature" }, { status: 400 });

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, sig, process.env.STRIPE_WEBHOOK_SECRET!);
  } catch {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  try {
    await handleStripeEvent(event, createBillingDeps());
  } catch (err) {
    // 500 makes Stripe retry; retries are safe because billing is idempotent.
    console.error("[stripe-webhook]", event.type, event.id, err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Webhook handler failed" }, { status: 500 });
  }

  return NextResponse.json({ received: true });
}

function createBillingDeps(): BillingDeps {
  const service = createServiceClient();
  // apply_billing_event and billing_events are newer than the generated types.
  const db = service as unknown as {
    rpc: (fn: string, args: object) => Promise<{ data: unknown; error: { message: string } | null }>;
  };

  return {
    applyBillingEvent: (args) => db.rpc("apply_billing_event", args),

    upsertSubscription: async (row) => {
      const { error } = await service.from("subscriptions").upsert(row, { onConflict: "user_id" });
      return { error };
    },

    updateSubscription: async (stripeSubscriptionId, patch) => {
      const { error } = await service
        .from("subscriptions")
        .update(patch)
        .eq("stripe_subscription_id", stripeSubscriptionId);
      return { error };
    },

    findUserIdBySubscription: async (stripeSubscriptionId, customerId) => {
      if (stripeSubscriptionId) {
        const { data } = await service
          .from("subscriptions")
          .select("user_id")
          .eq("stripe_subscription_id", stripeSubscriptionId)
          .maybeSingle();
        if (data?.user_id) return data.user_id;
      }
      if (customerId) {
        const { data } = await service
          .from("subscriptions")
          .select("user_id")
          .eq("stripe_customer_id", customerId)
          .maybeSingle();
        if (data?.user_id) return data.user_id;
      }
      return null;
    },

    retrieveSubscription: (id) => stripe.subscriptions.retrieve(id),
  };
}
