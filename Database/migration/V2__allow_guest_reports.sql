-- #36: Admins can identify unlinked guest reports with reporter_id IS NULL.
-- Keep the foreign key and ON DELETE RESTRICT for signed-in reporters.
ALTER TABLE public.reports ALTER COLUMN reporter_id DROP NOT NULL;
