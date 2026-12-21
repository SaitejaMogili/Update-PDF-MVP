-- ============================================================
-- 0010 — Idempotent, atomic subscription billing (BUG-020 + related)
--
-- Problems fixed:
--   * Renewal set the balance to the allowance AND then added the allowance
--     again (double credits every month).                         [BUG-020]
--   * Duplicate / retried Stripe events could grant credits again.
--   * checkout.session.completed and invoice.payment_succeeded for the same
--     first invoice could both grant the starting allowance.
--   * subscriptions.user_id had no unique constraint, so the webhook's
--     upsert(..., onConflict: 'user_id') failed and no subscription row was
--     ever stored.
--
-- Design: every billing change goes through ONE database function,
-- apply_billing_event(), which runs in a single transaction:
--   1. locks the user's profile row (serialises concurrent events per user)
--   2. skips events it has already processed (billing_events.event_id PK)
--   3. skips credit grants already given for the same invoice/period
--      (billing_events.grant_key UNIQUE)
--   4. updates plan / balance / refresh date and writes the ledger row
-- A unique-violation fallback makes a racing duplicate a no-op.
-- Requires 0009 (service-role-only credit functions).
-- ============================================================

-- ── subscriptions: one row per user, one per Stripe subscription ──
create unique index if not exists subscriptions_user_id_key
  on public.subscriptions (user_id);
create unique index if not exists subscriptions_stripe_subscription_id_key
  on public.subscriptions (stripe_subscription_id)
  where stripe_subscription_id is not null;

-- ── processed-event log ──────────────────────────────────────
create table if not exists public.billing_events (
  event_id      text primary key,            -- Stripe event id (evt_…)
  event_type    text not null,
  user_id       uuid references public.profiles(id) on delete set null,
  action        text not null,
  plan          text,
  grant_key     text unique,                 -- e.g. invoice:in_123 — one grant per key
  credits_delta int  not null default 0,
  balance_after int,
  processed_at  timestamptz not null default now()
);
alter table public.billing_events enable row level security;
-- No policies on purpose: only the service role (which bypasses RLS) may touch it.
revoke all on table public.billing_events from anon, authenticated;

-- ── the single entry point for billing changes ───────────────
-- p_action:
--   subscription_start  first paid invoice: plan = p_plan, balance += allowance
--   renewal             paid renewal invoice: balance = allowance (no rollover)
--   plan_change         paid upgrade (pro→business): balance += (new − old allowance), once per grant_key
--                       downgrade: plan changes, balance unchanged until renewal
--   cancel              plan = free, balance unchanged
--   sync                refresh date / bookkeeping only, no credit change
-- p_allowances: {"free":100,"pro":2000,"business":10000} from lib/config/pricing.ts
create or replace function public.apply_billing_event(
  p_event_id    text,
  p_event_type  text,
  p_user_id     uuid,
  p_action      text,
  p_plan        text,
  p_allowances  jsonb,
  p_period_end  timestamptz default null,
  p_grant_key   text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old_plan    text;
  v_balance     int;
  v_new_balance int;
  v_new_plan    text;
  v_delta       int := 0;
  v_grant_key   text := p_grant_key;
  v_new_allow   int;
  v_old_allow   int;
begin
  if p_event_id is null or length(p_event_id) = 0 then
    raise exception 'event id required' using errcode = '22023';
  end if;
  if p_action not in ('subscription_start', 'renewal', 'plan_change', 'cancel', 'sync') then
    raise exception 'unknown billing action: %', p_action using errcode = '22023';
  end if;
  if p_plan is not null and p_plan not in ('free', 'pro', 'business') then
    raise exception 'unknown plan: %', p_plan using errcode = '22023';
  end if;
  if p_action in ('subscription_start', 'renewal', 'plan_change') and p_plan is null then
    raise exception 'plan required for %', p_action using errcode = '22023';
  end if;

  -- 1. Lock the profile row. Concurrent events for the same user wait here.
  select plan, credits_balance into v_old_plan, v_balance
  from public.profiles
  where id = p_user_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'user_not_found');
  end if;

  -- 2. Already processed this exact event? (checked after the lock, so a
  --    concurrent duplicate sees the first one's committed row)
  if exists (select 1 from public.billing_events where event_id = p_event_id) then
    return jsonb_build_object('ok', true, 'duplicate', true, 'reason', 'event_already_processed');
  end if;

  -- 3. Credit grant already given for this invoice / period?
  if v_grant_key is not null
     and exists (select 1 from public.billing_events where grant_key = v_grant_key) then
    if p_action in ('subscription_start', 'renewal') then
      -- The whole grant already happened (e.g. invoice.paid + invoice.payment_succeeded,
      -- or checkout.session.completed + first invoice). Record and skip.
      insert into public.billing_events (event_id, event_type, user_id, action, plan, grant_key, credits_delta, balance_after)
      values (p_event_id, p_event_type, p_user_id, p_action || '_skipped', p_plan, null, 0, v_balance);
      return jsonb_build_object('ok', true, 'duplicate', true, 'reason', 'grant_already_applied');
    end if;
    -- plan_change: still apply the plan, but never grant the upgrade credits twice
    v_grant_key := null;
  end if;

  v_new_plan    := v_old_plan;
  v_new_balance := v_balance;

  case p_action
    when 'subscription_start' then
      v_new_allow   := coalesce((p_allowances ->> p_plan)::int, 0);
      v_new_plan    := p_plan;
      v_new_balance := v_balance + v_new_allow;

    when 'renewal' then
      v_new_allow   := coalesce((p_allowances ->> p_plan)::int, 0);
      v_new_plan    := p_plan;
      v_new_balance := v_new_allow;               -- reset, no rollover

    when 'plan_change' then
      v_new_plan := p_plan;
      -- Upgrade credits only between PAID plans (pro → business). Free → paid
      -- credits come only from the paid first invoice (subscription_start), so a
      -- subscription.updated arriving before the payment can't grant extra.
      if v_grant_key is not null and p_plan is distinct from v_old_plan and v_old_plan <> 'free' then
        v_new_allow := coalesce((p_allowances ->> p_plan)::int, 0);
        v_old_allow := coalesce((p_allowances ->> v_old_plan)::int, 0);
        if v_new_allow > v_old_allow then          -- upgrade only
          v_new_balance := v_balance + (v_new_allow - v_old_allow);
        end if;
      end if;
      -- if the plan didn't change or no credits were granted, don't burn the grant key
      if v_new_balance = v_balance then
        v_grant_key := null;
      end if;

    when 'cancel' then
      v_new_plan := 'free';

    when 'sync' then
      null;
  end case;

  v_delta := v_new_balance - v_balance;

  update public.profiles
  set plan               = v_new_plan,
      credits_balance    = v_new_balance,
      credits_refresh_at = coalesce(p_period_end, credits_refresh_at),
      updated_at         = now()
  where id = p_user_id;

  if v_delta <> 0 then
    insert into public.credit_ledger (user_id, delta, reason, reference_id, balance_after)
    values (p_user_id, v_delta, 'billing_' || p_action || '_' || coalesce(p_plan, v_new_plan), null, v_new_balance);
  end if;

  insert into public.billing_events (event_id, event_type, user_id, action, plan, grant_key, credits_delta, balance_after)
  values (p_event_id, p_event_type, p_user_id, p_action, v_new_plan, v_grant_key, v_delta, v_new_balance);

  return jsonb_build_object(
    'ok', true, 'duplicate', false, 'action', p_action,
    'plan', v_new_plan, 'delta', v_delta, 'balance', v_new_balance
  );

exception
  when unique_violation then
    -- A racing transaction recorded the same event/grant first. All changes in
    -- this call are rolled back; report it as a duplicate.
    return jsonb_build_object('ok', true, 'duplicate', true, 'reason', 'concurrent_duplicate');
end;
$$;

revoke all on function public.apply_billing_event(text, text, uuid, text, text, jsonb, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.apply_billing_event(text, text, uuid, text, text, jsonb, timestamptz, text)
  to service_role;
