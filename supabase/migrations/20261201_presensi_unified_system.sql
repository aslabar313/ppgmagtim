-- ============================================================================
-- UNIFIED ADDITIVE MIGRATION: MULTI-METHOD ATTENDANCE & BIOMETRIC PRIVACY
-- Project: ppgmagtim-354 (Supabase bpzlklbgwvssdkebyahb)
-- Strictly additive & idempotent (no DROP, no TRUNCATE, no destructive ALTER).
-- Tightens RLS: service_role full access; scoped authenticated read; no anon.
-- ============================================================================

-- 1. MASTER JENIS KEGIATAN
CREATE TABLE IF NOT EXISTS public.master_jenis_kegiatan (
  id TEXT PRIMARY KEY,
  kode TEXT NOT NULL UNIQUE,
  nama TEXT NOT NULL,
  kategori TEXT NOT NULL CHECK (kategori IN ('PENGAJIAN', 'ORGANISASI', 'KEGIATAN_LAINNYA')),
  butuh_presensi BOOLEAN NOT NULL DEFAULT true,
  allowed_methods JSONB NOT NULL DEFAULT '["MANUAL", "RFID"]'::jsonb,
  default_toleransi_menit INT NOT NULL DEFAULT 10,
  is_active BOOLEAN NOT NULL DEFAULT true,
  deskripsi TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 2. PERLUASAN TABEL public.kegiatan (Additive columns)
ALTER TABLE public.kegiatan
  ADD COLUMN IF NOT EXISTS activity_type_id TEXT REFERENCES public.master_jenis_kegiatan(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cakupan TEXT NOT NULL DEFAULT 'KELOMPOK' CHECK (cakupan IN ('DAERAH', 'DESA', 'KELOMPOK')),
  ADD COLUMN IF NOT EXISTS deskripsi TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS penanggung_jawab TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS petugas_usernames JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS method_preset TEXT NOT NULL DEFAULT 'MANUAL_RFID',
  ADD COLUMN IF NOT EXISTS enabled_methods JSONB NOT NULL DEFAULT '["MANUAL", "RFID"]'::jsonb,
  ADD COLUMN IF NOT EXISTS face_recognition_approved BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS allowed_device_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS updated_by TEXT;

-- 3. PERANGKAT INTEGRASI PRESENSI (Abstraksi Hardware)
CREATE TABLE IF NOT EXISTS public.attendance_devices (
  id TEXT PRIMARY KEY,
  device_code TEXT NOT NULL UNIQUE,
  nama_perangkat TEXT NOT NULL,
  jenis_perangkat TEXT NOT NULL CHECK (
    jenis_perangkat IN ('RFID_USB', 'RFID_NETWORK', 'RFID_GATEWAY', 'CAMERA_LOCAL', 'CAMERA_EXTERNAL', 'FACE_TERMINAL')
  ),
  lokasi TEXT NOT NULL DEFAULT '',
  cakupan TEXT NOT NULL DEFAULT 'KELOMPOK' CHECK (cakupan IN ('DAERAH', 'DESA', 'KELOMPOK')),
  desa_id TEXT REFERENCES public.desa_internal(id) ON DELETE SET NULL,
  kelompok_id TEXT REFERENCES public.tpq_kelompok(id) ON DELETE SET NULL,
  owner_username TEXT NOT NULL,
  secret_hash TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  last_seen_at TIMESTAMPTZ,
  connectivity_status TEXT NOT NULL DEFAULT 'IDLE' CHECK (connectivity_status IN ('ONLINE', 'OFFLINE', 'IDLE')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 4. KARTU RFID PESERTA & LOG SCAN
CREATE TABLE IF NOT EXISTS public.rfid_cards (
  id TEXT PRIMARY KEY,
  card_uid TEXT NOT NULL,
  generus_id TEXT NOT NULL REFERENCES public.generus(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'LOST', 'REPLACED', 'REVOKED')),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  revoked_at TIMESTAMPTZ,
  replaced_by_card_id TEXT,
  registered_by TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT ''
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_rfid_cards_active_uid
  ON public.rfid_cards (card_uid) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX IF NOT EXISTS uq_rfid_cards_active_generus
  ON public.rfid_cards (generus_id) WHERE status = 'ACTIVE';

CREATE TABLE IF NOT EXISTS public.rfid_scan_logs (
  id TEXT PRIMARY KEY,
  card_uid TEXT NOT NULL,
  generus_id TEXT REFERENCES public.generus(id) ON DELETE SET NULL,
  kegiatan_id TEXT REFERENCES public.kegiatan(id) ON DELETE SET NULL,
  device_id TEXT REFERENCES public.attendance_devices(id) ON DELETE SET NULL,
  result_status TEXT NOT NULL,
  message TEXT NOT NULL,
  scanned_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 5. PERLUASAN TABEL public.presensi (Additive columns)
ALTER TABLE public.presensi
  ADD COLUMN IF NOT EXISTS device_id TEXT REFERENCES public.attendance_devices(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS sync_status TEXT NOT NULL DEFAULT 'SYNCED',
  ADD COLUMN IF NOT EXISTS validation_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS correction_note TEXT,
  ADD COLUMN IF NOT EXISTS corrected_by TEXT,
  ADD COLUMN IF NOT EXISTS corrected_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS uq_presensi_idempotency
  ON public.presensi (idempotency_key) WHERE idempotency_key IS NOT NULL;

-- 6. FACE RECOGNITION & KOREKSI (Tanpa USING (true))
CREATE TABLE IF NOT EXISTS public.face_enrollments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  generus_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'revoked')),
  model_version TEXT NOT NULL DEFAULT 'facenet-mobile-v1',
  enrolled_by TEXT,
  consent_acknowledged BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.face_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  enrollment_id UUID REFERENCES public.face_enrollments(id) ON DELETE CASCADE,
  generus_id TEXT NOT NULL,
  embedding JSONB NOT NULL,
  quality_score FLOAT NOT NULL DEFAULT 0.85,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.face_scan_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_name TEXT NOT NULL,
  kelompok TEXT NOT NULL,
  tanggal DATE NOT NULL,
  matched_generus_id TEXT,
  confidence_score FLOAT,
  status_result TEXT NOT NULL CHECK (status_result IN ('success', 'already_present', 'unrecognized', 'poor_quality', 'manual_fallback')),
  scanned_by TEXT,
  device_info TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.attendance_corrections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  presensi_id TEXT NOT NULL,
  generus_id TEXT NOT NULL,
  old_status TEXT NOT NULL,
  new_status TEXT NOT NULL,
  reason TEXT NOT NULL,
  corrected_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_face_enrollments_generus ON public.face_enrollments(generus_id);
CREATE INDEX IF NOT EXISTS idx_face_templates_generus ON public.face_templates(generus_id);
CREATE INDEX IF NOT EXISTS idx_face_scan_events_session ON public.face_scan_events(session_name, tanggal, kelompok);
CREATE INDEX IF NOT EXISTS idx_attendance_corrections_presensi ON public.attendance_corrections(presensi_id, created_at DESC);

-- 7. PERSETUJUAN BIOMETRIK & KEBIJAKAN RETENSI (UU PDP)
CREATE TABLE IF NOT EXISTS public.biometric_consents (
  generus_id TEXT PRIMARY KEY REFERENCES public.generus(id) ON DELETE CASCADE,
  consent_given BOOLEAN NOT NULL DEFAULT false,
  consent_purpose TEXT NOT NULL,
  consented_by TEXT NOT NULL,
  recorded_by TEXT NOT NULL,
  consented_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  retention_until DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVOKED', 'EXPIRED')),
  revoked_at TIMESTAMPTZ,
  revoked_reason TEXT
);

-- 8. STATE STORE PRESENSI TERPADU (Cross-device snapshot sync via server API)
CREATE TABLE IF NOT EXISTS public.presensi_state_store (
  key TEXT PRIMARY KEY,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by TEXT,
  updated_role TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 9. ROW LEVEL SECURITY & GRANTS (Strict: No anon, no USING (true) writes)
ALTER TABLE public.master_jenis_kegiatan ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rfid_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rfid_scan_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.face_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.face_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.face_scan_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.biometric_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.presensi_state_store ENABLE ROW LEVEL SECURITY;

GRANT ALL ON public.master_jenis_kegiatan,
  public.attendance_devices,
  public.rfid_cards,
  public.rfid_scan_logs,
  public.face_enrollments,
  public.face_templates,
  public.face_scan_events,
  public.attendance_corrections,
  public.biometric_consents,
  public.presensi_state_store TO service_role;

-- Drop insecure legacy policies if they ever existed on biometric/correction tables
DROP POLICY IF EXISTS "Allow access to face_enrollments for authenticated" ON public.face_enrollments;
DROP POLICY IF EXISTS "Allow access to face_templates for authenticated" ON public.face_templates;
DROP POLICY IF EXISTS "Allow access to face_scan_events for authenticated" ON public.face_scan_events;
DROP POLICY IF EXISTS "Allow access to attendance_corrections for authenticated" ON public.attendance_corrections;

-- Strict scoped read policies for authenticated JWT sessions (writes go via service_role API)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'master_jenis_kegiatan_auth_read' AND tablename = 'master_jenis_kegiatan') THEN
    CREATE POLICY "master_jenis_kegiatan_auth_read" ON public.master_jenis_kegiatan
      FOR SELECT TO authenticated USING (true);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'kegiatan_scoped_read' AND tablename = 'kegiatan') THEN
    CREATE POLICY "kegiatan_scoped_read" ON public.kegiatan
      FOR SELECT TO authenticated USING (
        (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
        OR desa_id = (auth.jwt() ->> 'desa_id')
        OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'presensi_scoped_read' AND tablename = 'presensi') THEN
    CREATE POLICY "presensi_scoped_read" ON public.presensi
      FOR SELECT TO authenticated USING (
        (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
        OR desa_id_at_time = (auth.jwt() ->> 'desa_id')
        OR kelompok_id_at_time = (auth.jwt() ->> 'kelompok_id')
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'rfid_cards_scoped_read' AND tablename = 'rfid_cards') THEN
    CREATE POLICY "rfid_cards_scoped_read" ON public.rfid_cards
      FOR SELECT TO authenticated USING (
        (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
        OR EXISTS (
          SELECT 1 FROM public.generus g
          WHERE g.id = rfid_cards.generus_id
            AND g.kelompok_id = (auth.jwt() ->> 'kelompok_id')
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'biometric_consents_scoped_read' AND tablename = 'biometric_consents') THEN
    CREATE POLICY "biometric_consents_scoped_read" ON public.biometric_consents
      FOR SELECT TO authenticated USING (
        (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
        OR EXISTS (
          SELECT 1 FROM public.generus g
          WHERE g.id = biometric_consents.generus_id
            AND g.kelompok_id = (auth.jwt() ->> 'kelompok_id')
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'face_enrollments_scoped_read' AND tablename = 'face_enrollments') THEN
    CREATE POLICY "face_enrollments_scoped_read" ON public.face_enrollments
      FOR SELECT TO authenticated USING (
        (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
        OR EXISTS (
          SELECT 1 FROM public.generus g
          WHERE g.id = face_enrollments.generus_id
            AND g.kelompok_id = (auth.jwt() ->> 'kelompok_id')
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'face_templates_admin_read' AND tablename = 'face_templates') THEN
    CREATE POLICY "face_templates_admin_read" ON public.face_templates
      FOR SELECT TO authenticated USING (
        (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'attendance_corrections_scoped_read' AND tablename = 'attendance_corrections') THEN
    CREATE POLICY "attendance_corrections_scoped_read" ON public.attendance_corrections
      FOR SELECT TO authenticated USING (
        (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
        OR EXISTS (
          SELECT 1 FROM public.generus g
          WHERE g.id = attendance_corrections.generus_id
            AND g.kelompok_id = (auth.jwt() ->> 'kelompok_id')
        )
      );
  END IF;
END $$;
