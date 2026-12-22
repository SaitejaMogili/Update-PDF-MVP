-- ============================================================
-- 0015 — Automatic deletion of uploaded and generated files (BUG-010, BUG-044)
--
-- Until now nothing deleted files: files.expires_at was set but never acted on.
-- This migration adds the database half of the cleanup; the app half
-- (/api/internal/cleanup-files) removes the Storage objects these functions return.
--
-- Rules (claim_file_cleanup):
--   * A file is due when expires_at < now() - grace.
--   * Never touched: files used by a queued/processing job (input or output),
--     and brand-kit logos.
--   * Still referenced by a live chat session or a Brain workspace/document:
--     only the Storage object is removed (object_deleted_at set); the row stays
--     so the search index (chat_embeddings, on delete cascade) keeps working.
--   * Otherwise the row is deleted (history rows keep, with output_file_id = null).
--   * Objects are only returned when they sit in the file owner's own folder
--     (<user_id>/...), so a row can never cause another user's object to be deleted.
--
-- Security (BUG-044): users could INSERT files rows directly (0002 policy) with any
-- storage_path and any expires_at — pointing a row at another user's object, or
-- opting out of deletion. All inserts are server-side (service role), so the user
-- insert right is removed and new rows must use the owner's own folder.
--
-- NOT APPLIED to the live database — founder approval needed. Apply after 0014.
-- Rollback: supabase/rollbacks/0015_file_retention_cleanup.down.sql
-- ============================================================

-- ── users can no longer create files rows themselves ─────────
drop policy if exists "users insert own files" on public.files;
revoke insert, update on table public.files from anon, authenticated;

-- New/changed rows must point inside the owner's folder ('' = upload not created yet).
-- NOT VALID: enforced for new writes without failing on any unusual existing row.
alter table public.files drop constraint if exists files_storage_path_owner;
alter table public.files add constraint files_storage_path_owner
  check (storage_path = '' or user_id is null or storage_path like (user_id::text || '/%')) not valid;

-- When the Storage object was removed while the row is kept for its search index.
alter table public.files add column if not exists object_deleted_at timestamptz;

-- ── history rows survive file deletion ───────────────────────
alter table public.tool_jobs drop constraint if exists tool_jobs_output_file_id_fkey;
alter table public.tool_jobs add constraint tool_jobs_output_file_id_fkey
  foreign key (output_file_id) references public.files(id) on delete set null;
alter table public.cheques drop constraint if exists cheques_output_file_id_fkey;
alter table public.cheques add constraint cheques_output_file_id_fkey
  foreign key (output_file_id) references public.files(id) on delete set null;
alter table public.template_instances drop constraint if exists template_instances_output_file_id_fkey;
alter table public.template_instances add constraint template_instances_output_file_id_fkey
  foreign key (output_file_id) references public.files(id) on delete set null;
alter table public.invoices drop constraint if exists invoices_output_file_id_fkey;
alter table public.invoices add constraint invoices_output_file_id_fkey
  foreign key (output_file_id) references public.files(id) on delete set null;

-- ── claim a batch of due files ───────────────────────────────
create or replace function public.claim_file_cleanup(
  p_limit int default 100,
  p_grace_seconds int default 900
)
returns table (file_id uuid, storage_path text, buckets text[], action text)
language plpgsql
security definer
set search_path = public, storage
as $$
declare
  r record;
  v_referenced boolean;
  v_buckets text[];
begin
  for r in
    select f.id, f.user_id, f.storage_path, f.object_deleted_at
      from public.files f
     where f.expires_at < now() - make_interval(secs => greatest(p_grace_seconds, 0))
       -- in use by a running job
       and not exists (
         select 1 from public.tool_jobs j
          where j.status in ('queued', 'processing')
            and (j.output_file_id = f.id or f.id = any(coalesce(j.input_file_ids, '{}'))))
       and not exists (select 1 from public.brand_kits b where b.logo_file_id = f.id)
       -- referenced rows whose object is already gone need nothing more (until unreferenced)
       and not (f.object_deleted_at is not null and (
            exists (select 1 from public.chat_sessions s where f.id = any(s.file_ids) and s.expires_at > now())
         or exists (select 1 from public.brain_workspaces w where f.id = any(coalesce(w.file_ids, '{}')))
         or exists (select 1 from public.brain_documents d where d.file_id = f.id)))
     order by f.expires_at
     limit greatest(least(p_limit, 1000), 1)
     for update of f skip locked
  loop
    v_referenced :=
         exists (select 1 from public.chat_sessions s where r.id = any(s.file_ids) and s.expires_at > now())
      or exists (select 1 from public.brain_workspaces w where r.id = any(coalesce(w.file_ids, '{}')))
      or exists (select 1 from public.brain_documents d where d.file_id = r.id);

    -- Only objects in the owner's own folder (cross-user protection), only our buckets.
    select coalesce(array_agg(o.bucket_id order by o.bucket_id), '{}') into v_buckets
      from storage.objects o
     where r.object_deleted_at is null
       and r.storage_path <> ''
       and o.name = r.storage_path
       and o.bucket_id in ('uploads', 'outputs')
       and (storage.foldername(o.name))[1] = r.user_id::text;

    if v_referenced then
      update public.files set object_deleted_at = now() where id = r.id;
      file_id := r.id; storage_path := r.storage_path; buckets := v_buckets; action := 'purge_object';
    else
      delete from public.files where id = r.id;
      file_id := r.id; storage_path := r.storage_path; buckets := v_buckets; action := 'delete_row';
    end if;
    return next;
  end loop;
end;
$$;

-- ── Storage objects with no live files row (failed uploads, interrupted outputs) ──
-- Objects whose row was deleted or purged above but whose removal failed are
-- returned here too, so a failed Storage call is retried on the next run.
create or replace function public.list_orphan_storage_objects(
  p_limit int default 500,
  p_min_age_seconds int default 7200
)
returns table (bucket text, name text)
language sql
stable
security definer
set search_path = public, storage
as $$
  select o.bucket_id, o.name
    from storage.objects o
   where o.bucket_id in ('uploads', 'outputs')
     and o.created_at < now() - make_interval(secs => greatest(p_min_age_seconds, 3600))
     and not exists (
       select 1 from public.files f
        where f.storage_path = o.name
          and f.object_deleted_at is null
          and f.user_id::text = (storage.foldername(o.name))[1])
   order by o.created_at
   limit greatest(least(p_limit, 1000), 1)
$$;

revoke all on function public.claim_file_cleanup(int, int) from public, anon, authenticated;
revoke all on function public.list_orphan_storage_objects(int, int) from public, anon, authenticated;
grant execute on function public.claim_file_cleanup(int, int) to service_role;
grant execute on function public.list_orphan_storage_objects(int, int) to service_role;
