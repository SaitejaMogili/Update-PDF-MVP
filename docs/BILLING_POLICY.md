# UpdatePDF — Subscription & Credits Policy

Status: **Founder direction received 2026-12-22 (proposed, not final).** The section
"Founder billing direction" below is the target policy. The section "Rules as implemented"
describes what the code does **today**. Gaps between them are tracked as BILL-01…BILL-07.
Implementation: `supabase/migrations/0010_billing_idempotency.sql` (`apply_billing_event`) and
`frontend/src/lib/billing/webhook.ts`. Changing a rule = change both + their tests.

## Founder billing direction (2026-12-22, proposed)

1. **No rollover** of monthly subscription credits.
2. **Purchased credits are never erased** by a subscription renewal.
3. **Three balances** in one wallet: Free (monthly allowance), Subscription (billing-cycle allowance), Purchased (top-ups). Consume the **earliest-expiring credits first**.
4. **Upgrades** grant extra credits **only after confirmed payment**, **prorated**.
5. **Downgrades** take effect at the **next billing cycle**.
6. **Cancellation** keeps paid benefits until the paid period ends.
7. **Failed payment:** proposed **7-day grace period with controlled usage**.
8. **Refunds and chargebacks:** credit **reconciliation** and **abuse prevention**.
9. **Recurring free credits** only after **abuse prevention** is in place — don’t advertise them before.
10. Free credits held when upgrading are **retained until their original expiry**.

**Pricing:** proposal under consideration — Free $0 · Pro $9.99/mo · Business $24.99/mo, later localized
Indian pricing and credit packs. **Not changed in code** (`lib/config/pricing.ts` still says $19 / $49).
Allowances stay as they are until real costs (PDF.co, AI, storage, hosting, payment fees) are measured.

## Gap analysis — target policy vs current code

| # | Target policy | Current implementation | Gap? | Task |
|---|---|---|---|---|
| 1 | No rollover | Renewal resets balance to the allowance | ✅ matches | — |
| 2 | Purchased credits never erased | No top-ups exist; renewal resets the **single** balance | ⚠ safe today only because nothing is purchasable | BILL-01 (must ship before top-ups) |
| 3 | Free / Subscription / Purchased balances, earliest expiry first | One `credits_balance` number, no expiry dates | ❌ | BILL-01 |
| 4 | Upgrade credits only after confirmed payment, prorated | Full difference (+8,000) granted on `subscription.updated` (status active), not tied to the proration invoice, not prorated; once per period | ❌ | BILL-02 |
| 5 | Downgrade at next billing cycle | Plan changes **immediately** when Stripe reports the new price (balance kept until renewal) | ❌ | BILL-03 |
| 6 | Cancellation keeps benefits until period end | `cancel_at_period_end` keeps the plan; switch to Free at `subscription.deleted` (period end). An *immediate* cancel from the Stripe dashboard switches at once | ✅ matches for customer-initiated cancels | — |
| 7 | 7-day grace, controlled usage | Plan kept while `past_due`, **no usage limits**; grace length depends on Stripe retry settings (not configured in code) | ❌ partial | BILL-04 |
| 8 | Refund / chargeback reconciliation + abuse prevention | Not handled — credits never clawed back | ❌ | BILL-05 |
| 9 | Recurring free credits only with abuse controls | No free refresh; **pricing page already says “100 credits / month”** | ❌ (copy is ahead of the product) | BILL-06 |
| 10 | Free credits kept until original expiry when upgrading | Leftover free credits are added to the paid allowance, **but the next renewal resets them away** (no expiry tracking) | ❌ partial | BILL-01 |

## Billing tasks (not started — do not build the whole wallet yet)

| ID | Task | Depends on | Notes |
|---|---|---|---|
| **BILL-01** | Credit wallet: separate free / subscription / purchased balances with expiry; consume earliest-expiring first; renewal resets only the subscription bucket | — | Biggest change: new `credit_grants` table (amount, remaining, source, expires_at), debit walks grants by expiry. **Blocker for selling top-ups.** |
| **BILL-02** | Prorated upgrade credits on confirmed payment | — | Grant on `invoice.paid` with `billing_reason = subscription_update`; credits = (new − old allowance) × remaining-period fraction, or derived from the invoice’s proration lines. Remove the grant from `subscription.updated`. |
| **BILL-03** | Downgrades at next billing cycle | Stripe portal config | Configure Customer Portal to schedule downgrades at period end; in code ignore a lower-tier price until the renewal invoice. |
| **BILL-04** | Grace period with controlled usage | Decision on “controlled” | Set Stripe retries to ~7 days then cancel. During `past_due`: e.g. allow basic tools, block AI / high-cost tools, show a “payment failed” banner. Needs a `billing_status` on profiles. |
| **BILL-05** | Refund & chargeback reconciliation | BILL-01 helps | Handle `charge.refunded` / `charge.dispute.created`: remove unspent credits from that payment, flag account, block repeat abusers. |
| **BILL-06** | Recurring free allowance with abuse controls | Rate limiting (BUG-013), email verification | Monthly free refresh only for verified accounts, device/IP limits. **Until then, change the “/ month” wording on the pricing page** (copy change needs approval). |
| **BILL-07** | Finalize prices & allowances | Cost measurements | Measure cost per tool run (PDF.co credits, AI tokens, storage, Vercel, Stripe ~fees) before setting $9.99 / $24.99 allowances. |

---

## Allowances (from `lib/config/pricing.ts`)

| Plan | Monthly credits |
|---|---|
| Free | 100 (given once at signup) |
| Pro | 2,000 |
| Business | 10,000 |

## Rules as implemented (current code — see gaps above)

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

## Earlier open questions (2026-12-22, superseded by the founder direction above)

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
