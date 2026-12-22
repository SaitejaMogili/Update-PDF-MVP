-- ============================================================
-- 0011 — Let the uploads bucket accept the images Edit PDF uploads (BUG-036)
--
-- 0005 created the private `uploads` bucket with allowed_mime_types = {application/pdf}.
-- /api/upload-image signs uploads of PNG/JPEG/WebP into that same bucket, so Storage
-- rejects every image and Edit PDF can never add an image.
--
-- Safe to re-run. Does not change privacy (bucket stays private) or the 50 MB limit.
-- NOT APPLIED to the live database — apply only with founder approval.
-- ============================================================

update storage.buckets
set allowed_mime_types = array['application/pdf', 'image/png', 'image/jpeg', 'image/webp']
where id = 'uploads';
