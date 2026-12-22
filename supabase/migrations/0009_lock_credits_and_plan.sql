-- ============================================================
-- 0009 — Lock credits, plan and credit functions (BUG-001, BUG-012, BUG-015)
--
-- Before this migration a signed-in user could:
--   * UPDATE their own profiles row, including credits_balance and plan
--   * call debit_credits / refund_credits over the REST API for ANY user
--   * INSERT fake rows into their own credit_ledger
--
-- After it:
--   * users can only change full_name, avatar_url and updated_at on their profile
--   * only the service role (server code) can run the credit functions
--   * the ledger is written only by the credit functions (append-only)
-- The app already does all credit/plan changes with the service role,
-- so no application code changes are needed.
-- ============================================================

-- ── profiles: column-level update rights ────────────────────
revoke insert, update on table public.profiles from anon, authenticated;
grant update (full_name, avatar_url, updated_at) on table public.profiles to authenticated;

-- Profiles are created by the handle_new_user() trigger (security definer),
-- so users never need to insert their own row.
drop policy if exists "users insert own profile" on public.profiles;

-- Belt and braces: even if a future grant re-opens these columns,
-- reject changes to money/plan fields unless the caller is the service role.
-- SECURITY INVOKER on purpose: current_user must be the *caller's* role
-- (authenticated / service_role). Under SECURITY DEFINER it would always be
-- the owner (postgres) and this check would never block anything.
-- Inside debit_credits / refund_credits (SECURITY DEFINER, owned by postgres)
-- current_user is postgres, so those legitimate updates pass.
create or replace function public.protect_profile_billing_fields()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and current_user not in ('postgres', 'supabase_admin', 'service_role') then
    if new.credits_balance    is distinct from old.credits_balance
       or new.plan            is distinct from old.plan
       or new.credits_refresh_at is distinct from old.credits_refresh_at
       or new.email           is distinct from old.email
       or new.id              is distinct from old.id then
      raise exception 'Not allowed to change billing fields'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists protect_profile_billing_fields on public.profiles;
create trigger protect_profile_billing_fields
  before update on public.profiles
  for each row execute function public.protect_profile_billing_fields();

-- ── credit_ledger: no direct inserts by users ───────────────
drop policy if exists "users append to own ledger" on public.credit_ledger;
revoke insert, update, delete on table public.credit_ledger from anon, authenticated;

-- ── credit functions: reject bad amounts, pin search_path ───
create or replace function public.debit_credits(
  p_user_id      uuid,
  p_amount       int,
  p_reason       text,
  p_reference_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_balance     int;
  v_new_balance int;
begin
  if p_amount is null or p_amount <= 0 then
    return jsonb_build_object('ok', false, 'error', 'invalid_amount');
  end if;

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
set search_path = public
as $$
declare
  v_balance     int;
  v_new_balance int;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'refund amount must be positive' using errcode = '22023';
  end if;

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

-- Only server code (service role) may run these.
revoke all on function public.debit_credits(uuid, int, text, uuid)  from public, anon, authenticated;
revoke all on function public.refund_credits(uuid, int, text, uuid) from public, anon, authenticated;
grant execute on function public.debit_credits(uuid, int, text, uuid)  to service_role;
grant execute on function public.refund_credits(uuid, int, text, uuid) to service_role;

revoke all on function public.protect_profile_billing_fields() from public, anon, authenticated;
