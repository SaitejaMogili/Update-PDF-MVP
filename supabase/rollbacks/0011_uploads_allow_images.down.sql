-- ============================================================
-- ROLLBACK for 0011_uploads_allow_images.sql
-- Restores PDF-only uploads. Edit PDF image uploads will fail again.
-- ============================================================

update storage.buckets
set allowed_mime_types = array['application/pdf']
where id = 'uploads';
