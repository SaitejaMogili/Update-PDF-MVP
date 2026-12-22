-- ============================================================
-- ROLLBACK for 0009_lock_credits_and_plan.sql
--
-- ⚠ EMERGENCY USE ONLY. This restores the pre-0009 state, which RE-OPENS
-- the security holes BUG-001 / BUG-012 / BUG-015 (users could change their
-- own credits and plan, and call the credit functions for any user).
-- Use only if 0009 breaks the live app, then fix forward as soon as possible.
--
-- This file lives outside supabase/migrations on purpose, so the Supabase CLI
-- never runs it automatically. Run it by hand in the SQL Editor.
-- If 0010 is applied, roll back 0010 FIRST (it depends on these functions' grants).
-- ============================================================

begin;

-- 1. Remove the billing-field guard trigger
drop trigger if exists protect_profile_billing_fields on public.profiles;
drop function if exists public.protect_profile_billing_fields();

-- 2. Restore table-level rights on profiles (Supabase default grants)
revoke update (full_name, avatar_url, updated_at) on table public.profiles from authenticated;
grant insert, update on table public.profiles to anon, authenticated;

drop policy if exists "users insert own profile" on public.profiles;
create policy "users insert own profile"
  on public.profiles for insert
  with check (auth.uid() = id);

-- 3. Restore ledger insert rights and policy
grant insert, update, delete on table public.credit_ledger to anon, authenticated;
drop policy if exists "users append to own ledger" on public.credit_ledger;
create policy "users append to own ledger"
  on public.credit_ledger for insert
  with check (auth.uid() = user_id);

-- 4. Restore the original credit functions (from 0005) and their default grants
create or replace function public.debit_credits(
  p_user_id      uuid,
  p_amount       int,
  p_reason       text,
  p_reference_id uuid default null
)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_balance     int;
  v_new_balance int;
begin
  select credits_balance into v_balance
  from public.profiles
  where id = p_user_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'user_not_found');
  end if;

  if v_balance < p_amount then
    return jsonb_build_object('ok', false, 'error', 'insufficient_credits', 'balance', v_balance);
  end if;

  v_new_balance := v_balance - p_amount;

  update public.profiles
  set credits_balance = v_new_balance
  where id = p_user_id;

  insert into public.credit_ledger (user_id, delta, reason, reference_id, balance_after)
  values (p_user_id, -p_amount, p_reason, p_reference_id, v_new_balance);

  return jsonb_build_object('ok', true, 'balance', v_new_balance);
end;
$$;

create or replace function public.refund_credits(
  p_user_id      uuid,
  p_amount       int,
  p_reason       text,
  p_reference_id uuid default null
)
returns void
language plpgsql
security definer
as $$
declare
  v_balance     int;
  v_new_balance int;
begin
  select credits_balance into v_balance
  from public.profiles
  where id = p_user_id
  for update;

  if not found then return; end if;

  v_new_balance := v_balance + p_amount;

  update public.profiles
  set credits_balance = v_new_balance
  where id = p_user_id;

  insert into public.credit_ledger (user_id, delta, reason, reference_id, balance_after)
  values (p_user_id, p_amount, p_reason, p_reference_id, v_new_balance);
end;
$$;

alter function public.debit_credits(uuid, int, text, uuid)  reset search_path;
alter function public.refund_credits(uuid, int, text, uuid) reset search_path;

grant execute on function public.debit_credits(uuid, int, text, uuid)  to public, anon, authenticated, service_role;
grant execute on function public.refund_credits(uuid, int, text, uuid) to public, anon, authenticated, service_role;

commit;
