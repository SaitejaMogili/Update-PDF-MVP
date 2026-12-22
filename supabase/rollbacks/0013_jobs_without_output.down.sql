-- ROLLBACK for 0013 — restores the 0012 complete_tool_job (output file required).
-- Before running: deploy app code from before BUG-041 batch 1, or summarize,
-- health-score and chat jobs can't complete (they would be failed and refunded).

create or replace function public.complete_tool_job(
  p_job_id         uuid,
  p_output_file_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id     uuid;
  v_status text;
  v_exp    timestamptz;
begin
  update public.tool_jobs j
  set status = 'done',
      output_file_id = p_output_file_id,
      completed_at = now(),
      heartbeat_at = now()
  where j.id = p_job_id
    and j.status = 'processing'
    and j.refunded_at is null
    and (j.expires_at is null or j.expires_at >= now())   -- past its deadline = abandoned; only a refund is allowed
    and exists (select 1 from public.files f where f.id = p_output_file_id and f.user_id = j.user_id)
  returning j.id into v_id;

  if v_id is null then
    select status, expires_at into v_status, v_exp from public.tool_jobs where id = p_job_id;
    return jsonb_build_object('ok', false, 'status', v_status, 'error',
      case when v_status is null then 'not_found'
           when v_status in ('queued', 'processing') and v_exp < now() then 'expired'
           when v_status in ('queued', 'processing') then 'invalid_output'
           else 'not_processing' end);
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.complete_tool_job(uuid, uuid) from public, anon, authenticated;
grant execute on function public.complete_tool_job(uuid, uuid) to service_role;
