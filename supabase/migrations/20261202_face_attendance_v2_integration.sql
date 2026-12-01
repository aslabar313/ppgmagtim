-- ============================================================================
-- MIGRATION: 2026-12-02 Face Attendance V2 Integration & Relational Hardening
-- PPG MAGETAN TIMUR CENTER (ppgmagtim-354)
-- Strictly additive & idempotent. Preserves all existing tables & records.
-- ============================================================================

-- 1. Tabel utama profil biometrik terhubung FK langsung ke public.generus(id)
CREATE TABLE IF NOT EXISTS public.face_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  generus_id TEXT NOT NULL UNIQUE REFERENCES public.generus(id) ON DELETE CASCADE,
  face_template JSONB NOT NULL,
  model_version TEXT NOT NULL DEFAULT 'face-api-facenet-128d-v2',
  registration_status TEXT NOT NULL DEFAULT 'BELUM_TERDAFTAR' CHECK (
    registration_status IN (
      'BELUM_TERDAFTAR',
      'PROSES_REGISTRASI',
      'BERHASIL_TERDAFTAR',
      'GAGAL',
      'PERLU_REGISTRASI_ULANG'
    )
  ),
  quality_score DOUBLE PRECISION NOT NULL DEFAULT 0,
  liveness_verified BOOLEAN NOT NULL DEFAULT false,
  consent_given BOOLEAN NOT NULL DEFAULT true,
  registered_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_face_profiles_status
  ON public.face_profiles (registration_status, updated_at DESC);

ALTER TABLE public.face_profiles ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.face_profiles FROM anon;
GRANT ALL ON TABLE public.face_profiles TO service_role;

DROP POLICY IF EXISTS "face_profiles_admin_read" ON public.face_profiles;
CREATE POLICY "face_profiles_admin_read" ON public.face_profiles
  FOR SELECT TO authenticated
  USING (
    (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
  );

-- 2. Penguatan relasi & anti-duplikasi pada face_enrollments (additive, aman untuk data existing)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'uq_face_enrollments_generus'
      AND conrelid = 'public.face_enrollments'::regclass
  ) THEN
    -- Hanya tambahkan constraint jika belum ada duplikat generus_id
    IF NOT EXISTS (
      SELECT generus_id FROM public.face_enrollments GROUP BY generus_id HAVING COUNT(*) > 1
    ) THEN
      ALTER TABLE public.face_enrollments
        ADD CONSTRAINT uq_face_enrollments_generus UNIQUE (generus_id);
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fk_face_enrollments_generus'
      AND conrelid = 'public.face_enrollments'::regclass
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.face_enrollments fe
      LEFT JOIN public.generus g ON g.id = fe.generus_id
      WHERE g.id IS NULL
    ) THEN
      ALTER TABLE public.face_enrollments
        ADD CONSTRAINT fk_face_enrollments_generus
        FOREIGN KEY (generus_id) REFERENCES public.generus(id) ON DELETE CASCADE;
    END IF;
  END IF;
END $$;

-- 3. Perluasan audit log scan wajah agar mencatat kegiatan_id, skor liveness, & alasan gagal
ALTER TABLE public.face_scan_events
  ADD COLUMN IF NOT EXISTS kegiatan_id TEXT REFERENCES public.kegiatan(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS liveness_score DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS failure_reason TEXT;

DO $$
DECLARE
  c_name TEXT;
BEGIN
  SELECT con.conname INTO c_name
  FROM pg_constraint con
  WHERE con.conrelid = 'public.face_scan_events'::regclass
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) LIKE '%status_result%';

  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.face_scan_events DROP CONSTRAINT %I', c_name);
  END IF;

  ALTER TABLE public.face_scan_events
    ADD CONSTRAINT face_scan_events_status_result_check CHECK (
      status_result IN (
        'success',
        'already_present',
        'duplicate_rejected',
        'unrecognized',
        'poor_quality',
        'multi_face',
        'liveness_failed',
        'verification_failed',
        'manual_fallback'
      )
    );
END $$;

-- 4. Penguatan tabel utama presensi: dukung status lengkap & anti-duplikasi per (generus_id, kegiatan_id)
DO $$
DECLARE
  c_name TEXT;
BEGIN
  SELECT con.conname INTO c_name
  FROM pg_constraint con
  WHERE con.conrelid = 'public.presensi'::regclass
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) LIKE '%status_kehadiran%';

  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.presensi DROP CONSTRAINT %I', c_name);
  END IF;

  ALTER TABLE public.presensi
    ADD CONSTRAINT presensi_status_kehadiran_check CHECK (
      status_kehadiran IN (
        'Hadir',
        'Terlambat',
        'Izin',
        'Sakit',
        'Alfa',
        'Belum Ada Keterangan'
      )
    );
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_presensi_generus_kegiatan
  ON public.presensi (generus_id, kegiatan_id)
  WHERE kegiatan_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_presensi_kegiatan_metode
  ON public.presensi (kegiatan_id, sumber_presensi, tanggal DESC);

-- 5. Pastikan generus.tanggal_lahir tetap mendukung NULL (opsional pada form & impor)
ALTER TABLE public.generus
  ALTER COLUMN tanggal_lahir DROP NOT NULL;
