-- ============================================================================
-- ADDITIVE MIGRATION: ACTIVITY SCHEDULE SETUP, MULTI-SCOPE MASTER & SESSIONS
-- Project: ppgmagtim-354
-- Strictly additive & idempotent (no DROP, no TRUNCATE, preserves old data).
-- Rollback script: docs/presensi/activity_schedule_rollback.sql
-- ============================================================================

-- 1. PERLUASAN ADITIF MASTER KATALOG KEGIATAN (Multi-Cakupan & Kegiatan Lainnya)
ALTER TABLE public.master_jenis_kegiatan
  ADD COLUMN IF NOT EXISTS allowed_scopes JSONB NOT NULL DEFAULT '["KELOMPOK"]'::jsonb,
  ADD COLUMN IF NOT EXISTS is_additional BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_deleted BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by TEXT,
  ADD COLUMN IF NOT EXISTS created_by TEXT,
  ADD COLUMN IF NOT EXISTS updated_by TEXT;

-- Backfill aman untuk baris lama yang belum memiliki allowed_scopes
UPDATE public.master_jenis_kegiatan
SET allowed_scopes = jsonb_build_array(tingkat_organisasi)
WHERE allowed_scopes IS NULL
   OR jsonb_typeof(allowed_scopes) <> 'array'
   OR jsonb_array_length(allowed_scopes) = 0;

-- Tandai item lama yang tidak termasuk daftar utama Bagian 2 sebagai is_additional = true
-- (tetap is_active = true agar seluruh pilihan lama tetap tersedia di bawah "Kegiatan Lainnya"
--  dan riwayat lama tetap utuh)
UPDATE public.master_jenis_kegiatan
SET is_additional = true
WHERE id IN (
  'cat-klp-04', 'cat-klp-05', 'cat-klp-06', 'cat-klp-09', 'cat-klp-10',
  'cat-desa-04', 'cat-desa-05', 'cat-desa-06', 'cat-desa-07',
  'cat-drh-02', 'cat-drh-03', 'cat-drh-04', 'cat-drh-07'
);

-- Seed / selaraskan daftar kegiatan utama Bagian 2 + Pengajian Asrama Bukhori (idempoten)
INSERT INTO public.master_jenis_kegiatan (
  id, kode, nama, tingkat_organisasi, allowed_scopes, kategori, butuh_presensi,
  allowed_methods, default_toleransi_menit, urutan, requires_special_approval,
  is_additional, is_active, is_deleted, deskripsi, created_by, updated_by
) VALUES
  -- KELOMPOK (7 Utama)
  ('cat-klp-01', 'KLP-SAMBUNG-KLP', 'Sambung Kelompok', 'KELOMPOK', '["KELOMPOK"]'::jsonb, 'ORGANISASI', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 1, false, false, true, false, 'Kegiatan sambung rutin tingkat kelompok', 'superadminaldi', 'superadminaldi'),
  ('cat-klp-07', 'KLP-PGJ-CABERAWIT', 'Pengajian Caberawit', 'KELOMPOK', '["KELOMPOK"]'::jsonb, 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 2, false, false, true, false, 'Pengajian rutin caberawit tingkat kelompok', 'superadminaldi', 'superadminaldi'),
  ('cat-klp-08', 'KLP-PGJ-MUDAMUDI', 'Pengajian Muda-Mudi', 'KELOMPOK', '["KELOMPOK"]'::jsonb, 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 3, false, false, true, false, 'Pengajian rutin muda-mudi tingkat kelompok', 'superadminaldi', 'superadminaldi'),
  ('cat-klp-11', 'KLP-SAMBUNG-CABERAWIT', 'Sambung Caberawit', 'KELOMPOK', '["KELOMPOK"]'::jsonb, 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 4, false, false, true, false, 'Sambung caberawit tingkat kelompok', 'superadminaldi', 'superadminaldi'),
  ('cat-klp-12', 'KLP-SAMBUNG-MUDAMUDI', 'Sambung Muda-Mudi', 'KELOMPOK', '["KELOMPOK"]'::jsonb, 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 5, false, false, true, false, 'Sambung muda-mudi tingkat kelompok', 'superadminaldi', 'superadminaldi'),
  ('cat-klp-03', 'KLP-SAMBUNG-TEKS', 'Sambung Teks Kelompok', 'KELOMPOK', '["KELOMPOK"]'::jsonb, 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 6, false, false, true, false, 'Pengajian dan sambung teks kelompok', 'superadminaldi', 'superadminaldi'),
  ('cat-klp-02', 'KLP-MUSY-KLP', 'Musyawarah Kelompok', 'KELOMPOK', '["KELOMPOK"]'::jsonb, 'ORGANISASI', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 7, false, false, true, false, 'Musyawarah pengurus dan jamaah kelompok', 'superadminaldi', 'superadminaldi'),

  -- DESA (3 Utama)
  ('cat-desa-01', 'DSA-PGJ-UMUM', 'Pengajian Umum Desa', 'DESA', '["DESA"]'::jsonb, 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 20, 1, false, false, true, false, 'Pengajian umum rutin tingkat desa', 'superadminaldi', 'superadminaldi'),
  ('cat-desa-03', 'DSA-PGJ-MUDAMUDI', 'Pengajian Muda-Mudi Desa', 'DESA', '["DESA"]'::jsonb, 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 20, 2, false, false, true, false, 'Pengajian muda-mudi tingkat desa', 'superadminaldi', 'superadminaldi'),
  ('cat-desa-02', 'DSA-PGJ-IBU', 'Pengajian Ibu-Ibu Desa', 'DESA', '["DESA"]'::jsonb, 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 20, 3, false, false, true, false, 'Pengajian ibu-ibu tingkat desa', 'superadminaldi', 'superadminaldi'),

  -- DAERAH (5 Utama)
  ('cat-drh-01', 'DRH-PGJ-UMUM', 'Pengajian Umum Daerah', 'DAERAH', '["DAERAH"]'::jsonb, 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 30, 1, false, false, true, false, 'Pengajian umum rutin tingkat daerah', 'superadminaldi', 'superadminaldi'),
  ('cat-drh-06', 'DRH-PGJ-MM', 'Pengajian Muda-Mudi Daerah', 'DAERAH', '["DAERAH"]'::jsonb, 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 30, 2, false, false, true, false, 'Pengajian muda-mudi tingkat daerah', 'superadminaldi', 'superadminaldi'),
  ('cat-drh-05', 'DRH-PGJ-PRAREMAJA', 'Pengajian Pra-Remaja', 'DAERAH', '["DAERAH"]'::jsonb, 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 30, 3, false, false, true, false, 'Pengajian pra-remaja tingkat daerah', 'superadminaldi', 'superadminaldi'),
  ('cat-drh-08', 'DRH-PGJ-REMAJA', 'Pengajian Remaja', 'DAERAH', '["DAERAH"]'::jsonb, 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 30, 4, false, false, true, false, 'Pengajian remaja tingkat daerah', 'superadminaldi', 'superadminaldi'),
  ('cat-drh-09', 'DRH-PGJ-USIANIKAH', 'Pengajian Usia Nikah', 'DAERAH', '["DAERAH"]'::jsonb, 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 30, 5, false, false, true, false, 'Pengajian usia nikah tingkat daerah', 'superadminaldi', 'superadminaldi'),

  -- KEGIATAN TAMBAHAN RESMI (Kegiatan Lainnya)
  ('cat-add-asrama-bukhori', 'ADD-PGJ-ASRAMA-BUKHORI', 'Pengajian Asrama Bukhori', 'KELOMPOK', '["KELOMPOK","DESA","DAERAH"]'::jsonb, 'PENGAJIAN', true, '["MANUAL","RFID","FACE_RECOGNITION"]'::jsonb, 15, 20, false, true, true, false, 'Pengajian khusus Asrama Bukhori (lintas tingkat sesuai cakupan)', 'superadminaldi', 'superadminaldi')
ON CONFLICT (id) DO UPDATE SET
  nama = EXCLUDED.nama,
  allowed_scopes = EXCLUDED.allowed_scopes,
  urutan = EXCLUDED.urutan,
  is_additional = EXCLUDED.is_additional,
  is_active = true,
  is_deleted = false,
  updated_at = timezone('utc'::text, now());

-- 2. PERLUASAN ADITIF JADWAL KEGIATAN (Dukung kegiatan lewat tengah malam)
ALTER TABLE public.kegiatan
  ADD COLUMN IF NOT EXISTS tanggal_selesai DATE,
  ADD COLUMN IF NOT EXISTS is_overnight BOOLEAN NOT NULL DEFAULT false;

-- 3. PERLUASAN ADITIF TABEL SESI PRESENSI (Identitas Master, Snapshot, Jadwal & Status Persiapan)
ALTER TABLE public.attendance_sessions
  ADD COLUMN IF NOT EXISTS activity_type_id TEXT REFERENCES public.master_jenis_kegiatan(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS nama_kegiatan_snapshot TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS tanggal_kegiatan DATE,
  ADD COLUMN IF NOT EXISTS tanggal_selesai DATE,
  ADD COLUMN IF NOT EXISTS jam_mulai TIME,
  ADD COLUMN IF NOT EXISTS jam_selesai TIME,
  ADD COLUMN IF NOT EXISTS is_overnight BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS actual_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS actual_ended_at TIMESTAMPTZ;

DO $$
DECLARE
  c_name TEXT;
BEGIN
  SELECT con.conname INTO c_name
  FROM pg_constraint con
  WHERE con.conrelid = 'public.attendance_sessions'::regclass
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) LIKE '%status%';

  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.attendance_sessions DROP CONSTRAINT %I', c_name);
  END IF;

  ALTER TABLE public.attendance_sessions
    ADD CONSTRAINT attendance_sessions_status_check
    CHECK (status IN ('PREPARATION', 'ACTIVE', 'PAUSED', 'ENDED'));
END $$;

CREATE INDEX IF NOT EXISTS idx_attendance_sessions_resume_lookup
  ON public.attendance_sessions (started_by, tanggal_kegiatan, status, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_master_jenis_kegiatan_active_additional
  ON public.master_jenis_kegiatan (is_active, is_deleted, is_additional, urutan);
