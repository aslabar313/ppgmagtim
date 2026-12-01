-- =====================================================================
-- PHASE 2 MIGRATION (ADDITIVE): BULK DATA IMPORT & IMPORT HISTORY SYSTEM
-- Target: DATABASE -> Administrasi Jama'ah -> Tambah Data -> Upload File
-- =====================================================================
-- Safety guarantees:
--   * Strictly additive (CREATE TABLE IF NOT EXISTS, ON CONFLICT DO NOTHING).
--   * Does NOT modify or replace public.generus, desa_internal, or tpq_kelompok.
--   * Reuses public.generus and public.jamaah_mutation_history for persistence.
-- =====================================================================

-- 1. IMPORT BATCHES (Idempotency + Audit + Status Tracking)
CREATE TABLE IF NOT EXISTS public.jamaah_import_batches (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT UNIQUE,
  file_name TEXT NOT NULL,
  file_type TEXT NOT NULL CHECK (file_type IN ('EXCEL', 'CSV', 'PDF', 'IMAGE')),
  file_mime TEXT,
  file_size_bytes BIGINT NOT NULL DEFAULT 0,
  file_checksum_sha256 TEXT,
  storage_bucket TEXT DEFAULT 'jamaah-import-files',
  storage_path TEXT,
  source_info JSONB NOT NULL DEFAULT '{}'::jsonb,
  imported_by TEXT NOT NULL,
  imported_by_role TEXT NOT NULL,
  imported_by_scope TEXT NOT NULL,
  total_rows_read INT NOT NULL DEFAULT 0,
  inserted_count INT NOT NULL DEFAULT 0,
  updated_count INT NOT NULL DEFAULT 0,
  skipped_count INT NOT NULL DEFAULT 0,
  failed_count INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'MENUNGGU' CHECK (
    status IN (
      'MENUNGGU',
      'SEDANG_DIPROSES',
      'MENUNGGU_KONFIRMASI',
      'BERHASIL',
      'BERHASIL_SEBAGIAN',
      'GAGAL'
    )
  ),
  error_summary JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_import_batches_created
  ON public.jamaah_import_batches(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_import_batches_scope
  ON public.jamaah_import_batches(imported_by_scope, imported_by);

-- 2. IMPORT BATCH ITEMS (Per-Row Persistence Trace & Error Reporting)
CREATE TABLE IF NOT EXISTS public.jamaah_import_batch_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id TEXT NOT NULL REFERENCES public.jamaah_import_batches(id) ON DELETE CASCADE,
  row_index INT NOT NULL,
  source_page_or_sheet TEXT,
  action_taken TEXT NOT NULL CHECK (action_taken IN ('INSERTED', 'UPDATED', 'SKIPPED', 'FAILED')),
  generus_id TEXT REFERENCES public.generus(id) ON DELETE SET NULL,
  nama_lengkap TEXT,
  kelompok_id TEXT,
  duplicate_status TEXT,
  error_message TEXT,
  raw_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_import_batch_items_batch
  ON public.jamaah_import_batch_items(batch_id, row_index);

-- 3. PRIVATE STORAGE BUCKET FOR SOURCE IMPORT DOCUMENTS (OPTIONAL RETENTION)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'jamaah-import-files',
  'jamaah-import-files',
  false,
  20971520,
  ARRAY[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-excel',
    'text/csv',
    'image/jpeg',
    'image/png',
    'image/webp'
  ]
)
ON CONFLICT (id) DO NOTHING;

-- 4. ROW LEVEL SECURITY & GRANTS
ALTER TABLE public.jamaah_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.jamaah_import_batch_items ENABLE ROW LEVEL SECURITY;

GRANT ALL ON public.jamaah_import_batches, public.jamaah_import_batch_items TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'import_batches_scoped_read' AND tablename = 'jamaah_import_batches'
  ) THEN
    CREATE POLICY "import_batches_scoped_read" ON public.jamaah_import_batches
      FOR SELECT TO authenticated USING (
        (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
        OR imported_by_scope = (auth.jwt() ->> 'scope')
        OR imported_by = (auth.jwt() ->> 'username')
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'import_batch_items_scoped_read' AND tablename = 'jamaah_import_batch_items'
  ) THEN
    CREATE POLICY "import_batch_items_scoped_read" ON public.jamaah_import_batch_items
      FOR SELECT TO authenticated USING (
        EXISTS (
          SELECT 1 FROM public.jamaah_import_batches b
          WHERE b.id = batch_id AND (
            (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
            OR b.imported_by_scope = (auth.jwt() ->> 'scope')
            OR b.imported_by = (auth.jwt() ->> 'username')
          )
        )
      );
  END IF;
END $$;
