# UpdatePDF — Subscription & Credits Policy

Status: **DRAFT — decisions marked 🔒 need founder approval.** Implemented in
`supabase/migrations/0010_billing_idempotency.sql` (`apply_billing_event`) and
`frontend/src/lib/billing/webhook.ts`. Changing a rule = change both + their tests.

## Allowances (from `lib/config/pricing.ts`)

| Plan | Monthly credits |
|---|---|
| Free | 100 (given once at signup) |
| Pro | 2,000 |
| Business | 10,000 |

## Rules as implemented

| # | Situation | What happens to plan | What happens to credits | Stripe trigger |
|---|---|---|---|---|
| 1 | **New subscription** (first invoice paid) | → Pro/Business | **Add** the allowance to any leftover free credits (e.g. 40 → 2,040) | `checkout.session.completed` (paid) or `invoice.paid` / `invoice.payment_succeeded` with `billing_reason = subscription_create` — whichever arrives first; the other is ignored |
| 2 | **Renewal** (renewal invoice paid) | stays / follows the current price | **Reset** to the allowance — unused credits do **not** roll over (1,500 → 2,000; 2,500 → 2,000) | `invoice.paid` / `invoice.payment_succeeded` with `billing_reason = subscription_cycle` |
| 3 | **Failed payment** | unchanged during Stripe's retry window (`past_due`) | **No credits** | `invoice.payment_failed`, `subscription.updated` (past_due) |
| 4 | **Upgrade Pro → Business** | → Business immediately | **Add the difference** (+8,000), **once per billing period** | `customer.subscription.updated` (price changed) |
| 5 | **Downgrade Business → Pro** | → Pro immediately | Unchanged until next renewal, then reset to 2,000 | `customer.subscription.updated` |
| 6 | **Cancel at period end** | unchanged until the period ends | unchanged | `customer.subscription.updated` (`cancel_at_period_end = true`) |
| 7 | **Subscription ends** (cancelled / unpaid) | → Free | **Kept** (remaining balance stays) | `customer.subscription.deleted`, or `subscription.updated` with `unpaid` / `canceled` / `incomplete_expired` |
| 8 | **Checkout completed but not paid** | subscription stored | **No credits** | `checkout.session.completed` with `payment_status ≠ paid` |
| 9 | Proration invoices | — | none (upgrades handled by rule 4) | `billing_reason = subscription_update` |

## Safety guarantees (tested)

- **Exactly-once per event:** every Stripe event id is recorded in `billing_events`; a redelivered event does nothing.
- **Exactly-once per invoice:** grants are keyed `invoice:<id>`; `invoice.paid` + `invoice.payment_succeeded` + `checkout.session.completed` for the same invoice grant once.
- **Concurrency:** the function locks the user's profile row (`FOR UPDATE`) before checking for duplicates, and the event id / grant key are unique — so two simultaneous deliveries cannot both grant. A unique-key race is caught and reported as a duplicate with all changes rolled back.
- **Errors are retried, not swallowed:** any database error returns HTTP 500, so Stripe retries (up to 3 days); retries are safe because of the above.
- **Free → paid via `subscription.updated`** never grants credits (only a paid invoice does), so event ordering can't double the start grant.
- Only the service role can call `apply_billing_event` or read `billing_events`.

## 🔒 Decisions needing your approval

1. **No rollover** of unused monthly credits at renewal (rule 2). Alternative: roll over up to 1 month's allowance.
2. **Leftover free credits are kept** when someone subscribes (rule 1).
3. **Upgrades grant the difference immediately**, at most once per billing period, even though Stripe pro-rates the charge (rule 4). Alternative: pro-rate credits by days remaining.
4. **Downgrades keep the current balance** until renewal (rule 5).
5. **Credits are kept after cancellation** (rule 7). Alternative: cap at the Free allowance (100).
6. **Grace period**: plan stays during `past_due`; how long is set in **Stripe → Billing → Revenue recovery → Retries** (spec says 7 days). Set that in the Stripe dashboard.
7. **Purchased credits:** credit top-ups ($5 / 500 in the spec) are **not built yet**. Today every credit is either the signup gift or a subscription allowance, so a renewal reset can't wipe anything bought. **Before adding top-ups**, they need a separate `purchased_credits` balance that renewals never reset — otherwise rule 2 would erase paid credits.
8. **Refunds / chargebacks** (`charge.refunded`, `charge.dispute.created`) are **not handled**: credits are not clawed back. Decide whether to claw back, downgrade, or handle manually.
9. **Free plan monthly refresh** is not implemented — free users get 100 credits once. The pricing page says "100 credits / month". Decide: implement a monthly free refresh, or change the wording.

## Stripe dashboard setup required (test mode first)

Webhook endpoint `https://<your-domain>/api/webhooks/stripe` subscribed to:
`checkout.session.completed`, `invoice.paid`, `invoice.payment_succeeded`, `invoice.payment_failed`,
`customer.subscription.updated`, `customer.subscription.deleted`.

Env vars: `STRIPE_SECRET_KEY` (sk_test_…), `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRO_PRICE_ID`, `STRIPE_BUSINESS_PRICE_ID`.
Plans are detected from the **price id**, so portal upgrades/downgrades work — the price ids must match these env vars.
