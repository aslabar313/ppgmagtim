-- ============================================================================
-- PROPOSED ADDITIVE MIGRATION FOR AI AGENT 1 (DATABASE OWNER)
-- Feature: Integrated Multi-Method PPG Attendance Management System
-- NOTE: Disiapkan oleh AI Agent 2 (Presensi Kehadiran) sebagai proposal
-- koordinasi. JANGAN dijalankan sepihak tanpa review & persetujuan Agent 1 / PO.
-- Seluruh skema merujuk ke tabel master existing: public.daerah,
-- public.desa_internal, public.tpq_kelompok, public.generus, public.kegiatan.
-- ============================================================================

-- 1. MASTER JENIS KEGIATAN (Configurable, menggantikan hardcode)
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

-- 4. KARTU RFID PESERTA (1 kartu aktif = 1 peserta generus)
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

-- 6. PERSETUJUAN BIOMETRIK & KEBIJAKAN RETENSI (UU PDP)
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

-- 7. PERBAIKAN RLS BIOMETRIK (Menggantikan policy USING (true) pada migrasi 20261011)
-- Aktifkan RLS pada tabel baru
ALTER TABLE public.master_jenis_kegiatan ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rfid_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rfid_scan_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.biometric_consents ENABLE ROW LEVEL SECURITY;

-- Catatan untuk Agent 1:
-- Pastikan policy face_enrollments & face_templates diganti dari USING (true)
-- menjadi scoped read/write via server service_role atau klaim wilayah JWT.
