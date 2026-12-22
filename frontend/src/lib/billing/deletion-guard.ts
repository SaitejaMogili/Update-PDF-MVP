/**
 * BUG-050: deleting an account must never leave a Stripe subscription that keeps
 * charging. Account deletion is refused while a subscription can still bill; the user
 * cancels in the billing portal first (no Stripe calls from the delete path).
 *
 * Stripe statuses that can still produce a charge: active, trialing, past_due
 * (retrying), unpaid (can be paid later), incomplete (first payment pending).
 * A subscription set to cancel at period end will not renew, so it no longer blocks.
 * canceled / incomplete_expired / paused never charge.
 */
export type SubscriptionRow = {
  status: string;
  cancel_at_period_end: boolean | null;
};

const BILLABLE = new Set(["active", "trialing", "past_due", "unpaid", "incomplete"]);

export function subscriptionStillBills(row: SubscriptionRow): boolean {
  return BILLABLE.has(row.status) && row.cancel_at_period_end !== true;
}

export const ACTIVE_SUBSCRIPTION_MESSAGE =
  "You have an active subscription. Cancel it under Billing above (Manage → cancel in the billing portal), then delete your account. Deleting the account doesn't stop billing on its own.";

export const SUBSCRIPTION_CHECK_FAILED_MESSAGE =
  "We couldn't check your subscription, so your account was not deleted. Please try again.";
