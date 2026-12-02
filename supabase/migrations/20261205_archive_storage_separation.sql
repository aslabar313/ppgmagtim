-- =====================================================================
-- PHASE 3 MIGRATION (ADDITIVE): ARCHIVE STORAGE & SNAPSHOT SEPARATION
-- Target: Separate large PDF/XLSX/CSV payloads & dataSnapshot out of
--         jamaah_state_store into Supabase Storage + relational tables.
-- =====================================================================
-- Safety guarantees:
--   * Strictly additive (CREATE TABLE IF NOT EXISTS, ADD COLUMN IF NOT EXISTS).
--   * Does NOT delete or alter existing rows in jamaah_state_store or report_archives.
-- =====================================================================

-- 1. Ensure report_archives metadata columns are complete
ALTER TABLE public.report_archives
  ADD COLUMN IF NOT EXISTS file_name TEXT,
  ADD COLUMN IF NOT EXISTS mime_type TEXT,
  ADD COLUMN IF NOT EXISTS periode_label TEXT,
  ADD COLUMN IF NOT EXISTS columns_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS summary_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS has_snapshot BOOLEAN NOT NULL DEFAULT true;

-- 2. Dedicated relational table for historical report snapshots (fetched on-demand only)
CREATE TABLE IF NOT EXISTS public.report_archive_snapshots (
  archive_id TEXT PRIMARY KEY REFERENCES public.report_archives(id) ON DELETE CASCADE,
  columns_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  data_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  summary_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  filter_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 3. Ensure private storage bucket 'report-archives' exists
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'report-archives',
  'report-archives',
  false,
  52428800,
  ARRAY[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/csv'
  ]
)
ON CONFLICT (id) DO NOTHING;

-- 4. RLS & Grants for report_archive_snapshots (preserving scope isolation)
ALTER TABLE public.report_archive_snapshots ENABLE ROW LEVEL SECURITY;

GRANT ALL ON public.report_archive_snapshots TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'report_archive_snapshots_scoped_read'
      AND tablename = 'report_archive_snapshots'
  ) THEN
    CREATE POLICY "report_archive_snapshots_scoped_read"
      ON public.report_archive_snapshots
      FOR SELECT TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.report_archives ra
          WHERE ra.id = archive_id
            AND ra.is_deleted = false
            AND (
              (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
              OR ra.publisher_scope = (auth.jwt() ->> 'scope')
              OR ra.publisher_username = (auth.jwt() ->> 'username')
            )
        )
      );
  END IF;
END $$;
