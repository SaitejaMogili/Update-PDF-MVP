-- ROLLBACK for 0016. Re-opens BUG-046 (account deletion fails for users with jobs)
-- and BUG-047 (chat conversations never deleted). Emergency only.
-- Chat sessions already purged cannot be restored (they had expired).

drop function if exists public.purge_expired_chat_sessions(int);
drop index if exists public.chat_sessions_expires_at_idx;

alter table public.audit_logs drop constraint if exists audit_logs_user_id_fkey;
alter table public.audit_logs add constraint audit_logs_user_id_fkey
  foreign key (user_id) references public.profiles(id);
alter table public.brain_agents drop constraint if exists brain_agents_user_id_fkey;
alter table public.brain_agents add constraint brain_agents_user_id_fkey
  foreign key (user_id) references public.profiles(id);

-- 0012's trigger function, unchanged
create or replace function public.enforce_tool_job_transition()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status is distinct from old.status then
    if not (
         (old.status = 'queued'     and new.status in ('processing', 'failed'))
      or (old.status = 'processing' and new.status in ('done', 'failed'))
    ) then
      raise exception 'invalid tool job transition % -> %', old.status, new.status
        using errcode = '23514';
    end if;
  end if;
  if old.refunded_at is not null and new.refunded_at is distinct from old.refunded_at then
    raise exception 'refunded_at cannot change once set' using errcode = '23514';
  end if;
  if new.credits_charged is distinct from old.credits_charged
     or new.user_id is distinct from old.user_id then
    raise exception 'job owner and charge cannot change' using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
