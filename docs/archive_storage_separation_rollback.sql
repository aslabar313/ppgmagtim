-- =====================================================================
-- ROLLBACK SCRIPT: 20261205_archive_storage_separation.sql
-- Safe rollback: removes additive snapshot table & columns only.
-- Existing data in jamaah_state_store and storage bucket remains intact.
-- =====================================================================

DROP POLICY IF EXISTS "report_archive_snapshots_scoped_read" ON public.report_archive_snapshots;
DROP TABLE IF EXISTS public.report_archive_snapshots;

ALTER TABLE public.report_archives
  DROP COLUMN IF EXISTS has_snapshot,
  DROP COLUMN IF EXISTS summary_snapshot,
  DROP COLUMN IF EXISTS columns_snapshot,
  DROP COLUMN IF EXISTS periode_label,
  DROP COLUMN IF EXISTS mime_type,
  DROP COLUMN IF EXISTS file_name;
