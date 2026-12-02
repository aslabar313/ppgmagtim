-- ============================================================================
-- MIGRATION: 2026-12-03 Master Katalog Kegiatan, Permohonan Khusus & Security
-- PPG MAGETAN TIMUR CENTER (ppgmagtim-354)
-- Strictly additive & idempotent (non-destructive, preserves existing data).
-- ============================================================================

-- 1. PERLUASAN MASTER KATALOG KEGIATAN (Tingkat Organisasi, Urutan, Approval)
ALTER TABLE public.master_jenis_kegiatan
  ADD COLUMN IF NOT EXISTS tingkat_organisasi TEXT NOT NULL DEFAULT 'KELOMPOK'
    CHECK (tingkat_organisasi IN ('KELOMPOK', 'DESA', 'DAERAH')),
  ADD COLUMN IF NOT EXISTS urutan INT NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS requires_special_approval BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_master_kegiatan_tingkat_urutan
  ON public.master_jenis_kegiatan (tingkat_organisasi, is_active, urutan);

-- Seed 24 item Master Katalog Kegiatan Resmi (10 Kelompok, 7 Desa, 7 Daerah)
INSERT INTO public.master_jenis_kegiatan (
  id, kode, nama, tingkat_organisasi, kategori, butuh_presensi,
  allowed_methods, default_toleransi_menit, urutan, requires_special_approval, is_active, deskripsi
) VALUES
  -- KELOMPOK (10)
  ('cat-klp-01', 'KLP-SAMBUNG-KLP', 'Sambung Kelompok', 'KELOMPOK', 'ORGANISASI', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 1, false, true, 'Kegiatan sambung rutin tingkat kelompok'),
  ('cat-klp-02', 'KLP-MUSY-KLP', 'Musyawarah Kelompok', 'KELOMPOK', 'ORGANISASI', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 2, false, true, 'Musyawarah pengurus dan jamaah kelompok'),
  ('cat-klp-03', 'KLP-SAMBUNG-TEKS', 'Sambung Teks', 'KELOMPOK', 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 3, false, true, 'Pengajian dan sambung teks kelompok'),
  ('cat-klp-04', 'KLP-MUSY-MTMS', 'Musyawarah MTMS', 'KELOMPOK', 'ORGANISASI', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 4, false, true, 'Musyawarah MTMS tingkat kelompok'),
  ('cat-klp-05', 'KLP-MUSY-5UNSUR', 'Musyawarah Lima Unsur', 'KELOMPOK', 'ORGANISASI', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 5, false, true, 'Musyawarah Lima Unsur kelompok'),
  ('cat-klp-06', 'KLP-MUSY-GURU', 'Musyawarah dengan Guru', 'KELOMPOK', 'ORGANISASI', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 6, false, true, 'Musyawarah koordinasi bersama dewan guru kelompok'),
  ('cat-klp-07', 'KLP-PGJ-CABERAWIT', 'Pengajian Caberawit', 'KELOMPOK', 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 7, false, true, 'Pengajian rutin anak-anak / caberawit kelompok'),
  ('cat-klp-08', 'KLP-PGJ-MUDAMUDI', 'Pengajian Muda Mudi', 'KELOMPOK', 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 8, false, true, 'Pengajian rutin muda-mudi kelompok'),
  ('cat-klp-09', 'KLP-PGJ-KEMANDIRIAN', 'Pengajian Kemandirian', 'KELOMPOK', 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 9, false, true, 'Pembinaan dan pengajian kemandirian kelompok'),
  ('cat-klp-10', 'KLP-PGJ-IBU', 'Pengajian Ibu-Ibu', 'KELOMPOK', 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 10, false, true, 'Pengajian rutin ibu-ibu kelompok'),
  -- DESA (7)
  ('cat-desa-01', 'DSA-PGJ-UMUM', 'Pengajian Umum Desa', 'DESA', 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 20, 1, false, true, 'Pengajian umum rutin tingkat desa'),
  ('cat-desa-02', 'DSA-PGJ-IBU', 'Pengajian Ibu-Ibu Desa', 'DESA', 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 20, 2, false, true, 'Pengajian ibu-ibu tingkat desa'),
  ('cat-desa-03', 'DSA-PGJ-MUDAMUDI', 'Pengajian Muda Mudi Desa', 'DESA', 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 20, 3, false, true, 'Pengajian muda-mudi tingkat desa'),
  ('cat-desa-04', 'DSA-PGJ-4S', 'Pengajian 4S Desa', 'DESA', 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 20, 4, false, true, 'Pengajian 4S tingkat desa'),
  ('cat-desa-05', 'DSA-MUSY-PPG', 'Musyawarah PPG', 'DESA', 'ORGANISASI', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 5, false, true, 'Musyawarah Penggerak Pembina Generus tingkat desa'),
  ('cat-desa-06', 'DSA-MUSY-DESA', 'Musyawarah Desa', 'DESA', 'ORGANISASI', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 6, false, true, 'Musyawarah koordinasi tingkat desa'),
  ('cat-desa-07', 'DSA-PGJ-MPS', 'Pengajian MPS Desa', 'DESA', 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 20, 7, false, true, 'Pengajian MPS tingkat desa'),
  -- DAERAH (7)
  ('cat-drh-01', 'DRH-PGJ-UMUM', 'Pengajian Umum Daerah', 'DAERAH', 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 30, 1, false, true, 'Pengajian umum rutin tingkat daerah'),
  ('cat-drh-02', 'DRH-PGJ-4S', 'Pengajian 4S Daerah', 'DAERAH', 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 30, 2, false, true, 'Pengajian 4S tingkat daerah'),
  ('cat-drh-03', 'DRH-PGJ-IBU', 'Pengajian Ibu-Ibu Daerah', 'DAERAH', 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 30, 3, false, true, 'Pengajian ibu-ibu tingkat daerah'),
  ('cat-drh-04', 'DRH-PGJ-MTMS', 'Pengajian MTMS Daerah', 'DAERAH', 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 30, 4, false, true, 'Pengajian MTMS tingkat daerah'),
  ('cat-drh-05', 'DRH-PGJ-PRAREMAJA', 'Pengajian Pra Remaja Daerah', 'DAERAH', 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 30, 5, false, true, 'Pengajian pra remaja tingkat daerah'),
  ('cat-drh-06', 'DRH-PGJ-MM', 'Pengajian MM Daerah', 'DAERAH', 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 30, 6, false, true, 'Pengajian muda-mudi (MM) tingkat daerah'),
  ('cat-drh-07', 'DRH-PGJ-KMM', 'Pengajian KMM Daerah', 'DAERAH', 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 30, 7, false, true, 'Pengajian KMM tingkat daerah')
ON CONFLICT (id) DO UPDATE SET
  tingkat_organisasi = EXCLUDED.tingkat_organisasi,
  urutan = EXCLUDED.urutan,
  nama = EXCLUDED.nama,
  allowed_methods = EXCLUDED.allowed_methods,
  updated_at = timezone('utc'::text, now());

-- 2. PERLUASAN TABEL KEGIATAN (Snapshot nama katalog & status approval/aktivasi)
ALTER TABLE public.kegiatan
  ADD COLUMN IF NOT EXISTS catalog_snapshot_nama TEXT,
  ADD COLUMN IF NOT EXISTS requires_approval BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'NOT_REQUIRED'
    CHECK (approval_status IN ('NOT_REQUIRED', 'PENDING', 'APPROVED', 'REJECTED')),
  ADD COLUMN IF NOT EXISTS activated_by TEXT,
  ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS completed_by TEXT,
  ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;

-- 3. TABEL PERMOHONAN KEGIATAN KHUSUS / LINTAS WILAYAH
CREATE TABLE IF NOT EXISTS public.kegiatan_permohonan (
  id TEXT PRIMARY KEY,
  kegiatan_id TEXT REFERENCES public.kegiatan(id) ON DELETE SET NULL,
  activity_type_id TEXT REFERENCES public.master_jenis_kegiatan(id) ON DELETE SET NULL,
  nama_kegiatan TEXT NOT NULL,
  tingkat_organisasi TEXT NOT NULL CHECK (tingkat_organisasi IN ('KELOMPOK', 'DESA', 'DAERAH')),
  desa_id TEXT REFERENCES public.desa_internal(id) ON DELETE SET NULL,
  desa_name TEXT,
  kelompok_id TEXT REFERENCES public.tpq_kelompok(id) ON DELETE SET NULL,
  kelompok_name TEXT,
  tanggal_kegiatan DATE NOT NULL,
  admin_pengaju TEXT NOT NULL,
  role_pengaju TEXT NOT NULL,
  alasan_permohonan TEXT NOT NULL,
  jenis_akses TEXT NOT NULL DEFAULT 'KEGIATAN_KHUSUS',
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  catatan_admin TEXT NOT NULL DEFAULT '',
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_kegiatan_permohonan_status
  ON public.kegiatan_permohonan (status, created_at DESC);

ALTER TABLE public.kegiatan_permohonan ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kegiatan_permohonan FROM anon;
GRANT ALL ON TABLE public.kegiatan_permohonan TO service_role;

DROP POLICY IF EXISTS "kegiatan_permohonan_scoped_read" ON public.kegiatan_permohonan;
CREATE POLICY "kegiatan_permohonan_scoped_read" ON public.kegiatan_permohonan
  FOR SELECT TO authenticated USING (
    (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
    OR desa_id = (auth.jwt() ->> 'desa_id')
    OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
    OR admin_pengaju = (auth.jwt() ->> 'username')
  );

-- 4. PENGUATAN RLS POLICY AUDIT & LOGS (Aman & Idempoten untuk tabel yang tersedia)
DO $$
BEGIN
  IF to_regclass('public.monev_audit_logs') IS NOT NULL THEN
    EXECUTE 'DROP POLICY IF EXISTS "Allow insert monev_audit_logs for auth" ON public.monev_audit_logs';
  END IF;

  IF to_regclass('public.fg_audit_logs') IS NOT NULL THEN
    EXECUTE 'DROP POLICY IF EXISTS "fg_audit_logs_insert" ON public.fg_audit_logs';
  END IF;

  IF to_regclass('public.audit_logs') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'audit_logs_admin_read' AND tablename = 'audit_logs') THEN
    EXECUTE $p$
      CREATE POLICY "audit_logs_admin_read" ON public.audit_logs
        FOR SELECT TO authenticated USING (
          (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah')
        )
    $p$;
  END IF;

  IF to_regclass('public.face_scan_events') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'face_scan_events_scoped_read' AND tablename = 'face_scan_events') THEN
    EXECUTE $p$
      CREATE POLICY "face_scan_events_scoped_read" ON public.face_scan_events
        FOR SELECT TO authenticated USING (
          (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
          OR EXISTS (
            SELECT 1 FROM public.generus g
            WHERE g.id = face_scan_events.matched_generus_id
              AND g.kelompok_id = (auth.jwt() ->> 'kelompok_id')
          )
        )
    $p$;
  END IF;

  IF to_regclass('public.rfid_scan_logs') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'rfid_scan_logs_scoped_read' AND tablename = 'rfid_scan_logs') THEN
    EXECUTE $p$
      CREATE POLICY "rfid_scan_logs_scoped_read" ON public.rfid_scan_logs
        FOR SELECT TO authenticated USING (
          (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
          OR EXISTS (
            SELECT 1 FROM public.generus g
            WHERE g.id = rfid_scan_logs.generus_id
              AND g.kelompok_id = (auth.jwt() ->> 'kelompok_id')
          )
        )
    $p$;
  END IF;
END $$;
