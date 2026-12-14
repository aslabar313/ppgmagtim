-- ============================================================================
-- ADDITIVE MIGRATION: MULTI-ADMIN RELATIONAL CONCURRENCY, SESSIONS & TTS ALIAS
-- Project: ppgmagtim-354
-- Strictly additive & idempotent (no DROP, no TRUNCATE, no destructive ALTER).
-- Eliminates single-row JSONB blob contention for 30 concurrent kelompok admins.
-- ============================================================================

-- 1. TABEL SESI PERANGKAT PRESENSI UNIK (Mode Kiosk / Perangkat Lapangan)
CREATE TABLE IF NOT EXISTS public.attendance_sessions (
  id TEXT PRIMARY KEY,
  kegiatan_id TEXT NOT NULL REFERENCES public.kegiatan(id) ON DELETE CASCADE,
  cakupan TEXT NOT NULL DEFAULT 'KELOMPOK' CHECK (cakupan IN ('DAERAH', 'DESA', 'KELOMPOK')),
  desa_id TEXT REFERENCES public.desa_internal(id) ON DELETE SET NULL,
  kelompok_id TEXT REFERENCES public.tpq_kelompok(id) ON DELETE SET NULL,
  method TEXT NOT NULL DEFAULT 'FACE_RECOGNITION' CHECK (method IN ('MANUAL', 'RFID', 'FACE_RECOGNITION')),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAUSED', 'ENDED')),
  device_id TEXT,
  device_label TEXT NOT NULL DEFAULT '',
  started_by TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  paused_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  ended_by TEXT,
  unrecognized_count INT NOT NULL DEFAULT 0,
  last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_attendance_sessions_kegiatan_status
  ON public.attendance_sessions (kegiatan_id, status, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_attendance_sessions_kelompok_status
  ON public.attendance_sessions (kelompok_id, status, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_attendance_sessions_desa_status
  ON public.attendance_sessions (desa_id, status, started_at DESC);

ALTER TABLE public.attendance_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.attendance_sessions FROM anon;
GRANT ALL ON TABLE public.attendance_sessions TO service_role;

DROP POLICY IF EXISTS "attendance_sessions_scoped_read" ON public.attendance_sessions;
CREATE POLICY "attendance_sessions_scoped_read" ON public.attendance_sessions
  FOR SELECT TO authenticated USING (
    (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
    OR desa_id = (auth.jwt() ->> 'desa_id')
    OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
    OR started_by = (auth.jwt() ->> 'username')
  );

-- 2. PERLUASAN ADITIF TABEL public.presensi & INDEKS PERFORMA RELASIONAL
ALTER TABLE public.presensi
  ADD COLUMN IF NOT EXISTS session_id TEXT REFERENCES public.attendance_sessions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS device_info TEXT;

CREATE INDEX IF NOT EXISTS idx_presensi_kegiatan_tanggal
  ON public.presensi (kegiatan_id, tanggal DESC);

CREATE INDEX IF NOT EXISTS idx_presensi_kelompok_tanggal
  ON public.presensi (kelompok_id_at_time, tanggal DESC);

CREATE INDEX IF NOT EXISTS idx_presensi_desa_tanggal
  ON public.presensi (desa_id_at_time, tanggal DESC);

CREATE INDEX IF NOT EXISTS idx_presensi_session_id
  ON public.presensi (session_id)
  WHERE session_id IS NOT NULL;

-- Pastikan constraint anti-duplikasi unik selalu ada
CREATE UNIQUE INDEX IF NOT EXISTS uq_presensi_generus_kegiatan
  ON public.presensi (generus_id, kegiatan_id)
  WHERE kegiatan_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_presensi_idempotency
  ON public.presensi (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- 3. INDEKS PERFORMA TABEL public.kegiatan UNTUK QUERY TERFILTER WILAYAH
CREATE INDEX IF NOT EXISTS idx_kegiatan_scope_tanggal
  ON public.kegiatan (cakupan, kelompok_id, desa_id, tanggal DESC);

-- 4. ALIAS PELAFALAN SUARA TTS PADA public.generus (Tanpa Mengubah Nama Resmi)
ALTER TABLE public.generus
  ADD COLUMN IF NOT EXISTS pronunciation_alias TEXT;
