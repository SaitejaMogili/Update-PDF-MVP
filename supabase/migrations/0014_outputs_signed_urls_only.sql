-- ============================================================
-- 0014 — Outputs are downloadable only through signed URLs (BUG-041 review)
--
-- 0005 let signed-in users read any object in outputs/<their uid>/ directly
-- (Storage API / supabase-js with their own session). The app never uses that:
-- every download is a signed URL created by server code (service role), and
-- only for jobs that finished and were charged.
--
-- The direct policy was a loophole: if a job was refunded (expired, killed,
-- late result) but its output object had not been removed yet, the user could
-- still list and download it. Dropping the policy closes that; the cleanup job
-- (0015, BUG-010) removes the leftover object. CLAUDE.md rule 4: signed URLs only.
--
-- NOT APPLIED to the live database — founder approval needed.
-- Rollback: supabase/rollbacks/0014_outputs_signed_urls_only.down.sql
-- ============================================================

drop policy if exists "users read own outputs" on storage.objects;
