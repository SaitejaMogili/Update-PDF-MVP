-- ROLLBACK for 0014 — restores direct user reads of their own outputs (as 0005 had).
-- Re-opens the refunded-output loophole described in 0014; emergency only.
create policy "users read own outputs"
  on storage.objects for select to authenticated
  using (bucket_id = 'outputs' and (storage.foldername(name))[1] = auth.uid()::text);
