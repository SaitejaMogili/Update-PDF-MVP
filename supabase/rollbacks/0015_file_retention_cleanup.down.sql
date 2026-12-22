-- ROLLBACK for 0015. Deploy app code without the cleanup route first (or unset its cron).
-- Re-opens BUG-044 (users inserting their own files rows). Emergency only.
-- Files already deleted by cleanup cannot be restored (they were meant to expire).

drop function if exists public.claim_file_cleanup(int, int);
drop function if exists public.list_orphan_storage_objects(int, int);

alter table public.tool_jobs drop constraint if exists tool_jobs_output_file_id_fkey;
alter table public.tool_jobs add constraint tool_jobs_output_file_id_fkey
  foreign key (output_file_id) references public.files(id);
alter table public.cheques drop constraint if exists cheques_output_file_id_fkey;
alter table public.cheques add constraint cheques_output_file_id_fkey
  foreign key (output_file_id) references public.files(id);
alter table public.template_instances drop constraint if exists template_instances_output_file_id_fkey;
alter table public.template_instances add constraint template_instances_output_file_id_fkey
  foreign key (output_file_id) references public.files(id);
alter table public.invoices drop constraint if exists invoices_output_file_id_fkey;
alter table public.invoices add constraint invoices_output_file_id_fkey
  foreign key (output_file_id) references public.files(id);

alter table public.files drop column if exists object_deleted_at;
alter table public.files drop constraint if exists files_storage_path_owner;

grant insert, update on table public.files to anon, authenticated;
create policy "users insert own files"
  on public.files for insert
  with check (auth.uid() = user_id);
