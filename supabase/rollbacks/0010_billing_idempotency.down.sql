-- ============================================================
-- ROLLBACK for 0010_billing_idempotency.sql
--
-- ⚠ Only roll this back together with the matching app code. The new webhook
-- (frontend/src/lib/billing/webhook.ts) calls apply_billing_event(); with this
-- rolled back every Stripe event will fail with 500 (Stripe keeps retrying for
-- up to 3 days, so no event is lost while you redeploy the old code).
--
-- billing_events is NOT dropped by default — it is the audit trail of which
-- Stripe events granted credits. Uncomment the drop only if you are sure.
-- Run by hand in the SQL Editor. Roll back 0010 BEFORE 0009.
-- ============================================================

begin;

drop function if exists public.apply_billing_event(text, text, uuid, text, text, jsonb, timestamptz, text);

drop index if exists public.subscriptions_stripe_subscription_id_key;
drop index if exists public.subscriptions_user_id_key;

-- drop table if exists public.billing_events;

commit;
