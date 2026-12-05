-- ============================================================================
-- MIGRATION: 2026-12-11 MODUL KEMUBALIGHAN PPG MAGTIM
-- Dashboard, Database Mubaligh (MT 18 Bulan & MS Terhubung Generus),
-- Manajemen Permohonan MT (Kelompok <-> Daerah Magtim), Penempatan & Purna,
-- MONEV Kemubalighan (MT & MS), Riwayat Penugasan, Notifikasi & RLS Ketat.
-- Strictly additive & idempotent (zero destructive drops on existing data).
-- ============================================================================

-- 1. KONFIGURASI SISTEM KEMUBALIGHAN (DURASI TETAP 18 BULAN)
CREATE TABLE IF NOT EXISTS public.kemubalighan_config (
  key TEXT PRIMARY KEY,
  mt_duration_months INT NOT NULL DEFAULT 18 CHECK (mt_duration_months > 0),
  request_window_before_months INT NOT NULL DEFAULT 3 CHECK (request_window_before_months >= 1),
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

INSERT INTO public.kemubalighan_config (key, mt_duration_months, request_window_before_months, updated_by)
VALUES ('default', 18, 3, 'system')
ON CONFLICT (key) DO NOTHING;

-- 2. PROFIL IDENTITAS UNIK MUBALIGH (TERPISAH DARI DATA PENUGASAN & TERHUBUNG GENERUS)
CREATE TABLE IF NOT EXISTS public.mubaligh_profiles (
  id TEXT PRIMARY KEY,
  kode_mubaligh TEXT NOT NULL UNIQUE,
  generus_id TEXT UNIQUE REFERENCES public.generus(id) ON DELETE RESTRICT,
  nama_lengkap TEXT NOT NULL,
  jenis_kelamin TEXT NOT NULL DEFAULT 'Laki-laki' CHECK (jenis_kelamin IN ('Laki-laki', 'Perempuan')),
  asal_daerah TEXT NOT NULL DEFAULT '',
  asal_pondok TEXT NOT NULL DEFAULT '',
  whatsapp TEXT NOT NULL DEFAULT '',
  desa_asal_id TEXT REFERENCES public.desa_internal(id) ON DELETE SET NULL,
  kelompok_asal_id TEXT REFERENCES public.tpq_kelompok(id) ON DELETE SET NULL,
  tahun_selesai_pondok INT,
  catatan TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT true,
  archived_at TIMESTAMPTZ,
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_mubaligh_profiles_nama ON public.mubaligh_profiles (lower(nama_lengkap));
CREATE INDEX IF NOT EXISTS idx_mubaligh_profiles_generus ON public.mubaligh_profiles (generus_id) WHERE generus_id IS NOT NULL;

-- 3. PENUGASAN MUBALIGH TUGASAN (MT — FIXED 18 BULAN + PURNA TERPISAH)
CREATE TABLE IF NOT EXISTS public.mt_assignments (
  id TEXT PRIMARY KEY,
  kode_penugasan TEXT NOT NULL UNIQUE,
  mubaligh_id TEXT NOT NULL REFERENCES public.mubaligh_profiles(id) ON DELETE RESTRICT,
  desa_id TEXT NOT NULL REFERENCES public.desa_internal(id) ON DELETE RESTRICT,
  kelompok_id TEXT NOT NULL REFERENCES public.tpq_kelompok(id) ON DELETE RESTRICT,
  tanggal_mulai DATE NOT NULL,
  bulan_mulai INT NOT NULL CHECK (bulan_mulai BETWEEN 1 AND 12),
  tahun_mulai INT NOT NULL CHECK (tahun_mulai BETWEEN 2000 AND 2100),
  durasi_bulan INT NOT NULL DEFAULT 18 CHECK (durasi_bulan > 0),
  estimasi_purna DATE NOT NULL,
  tanggal_purna_aktual DATE,
  status_penugasan TEXT NOT NULL DEFAULT 'AKTIF' CHECK (
    status_penugasan IN (
      'CALON_PENEMPATAN',
      'AKTIF',
      'MENDEKATI_PURNA',
      'MENUNGGU_PENGGANTI',
      'DALAM_PROSES_PURNA',
      'PURNA',
      'NONAKTIF'
    )
  ),
  is_perpanjangan BOOLEAN NOT NULL DEFAULT false,
  previous_assignment_id TEXT REFERENCES public.mt_assignments(id) ON DELETE SET NULL,
  source_application_id TEXT,
  catatan TEXT NOT NULL DEFAULT '',
  verified_purna_by TEXT,
  verified_purna_at TIMESTAMPTZ,
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Mencegah duplikasi penugasan MT aktif ganda untuk orang yang sama di saat bersamaan
CREATE UNIQUE INDEX IF NOT EXISTS uq_mt_active_assignment_per_person
  ON public.mt_assignments (mubaligh_id)
  WHERE status_penugasan IN ('AKTIF', 'MENDEKATI_PURNA', 'MENUNGGU_PENGGANTI', 'DALAM_PROSES_PURNA');

CREATE INDEX IF NOT EXISTS idx_mt_assignments_scope ON public.mt_assignments (kelompok_id, status_penugasan, estimasi_purna);
CREATE INDEX IF NOT EXISTS idx_mt_assignments_desa ON public.mt_assignments (desa_id, status_penugasan);

-- 4. PENUGASAN MUBALIGH SETEMPAT (MS — TERINTEGRASI GENERUS & BOLEH RANGKAP MT)
CREATE TABLE IF NOT EXISTS public.ms_assignments (
  id TEXT PRIMARY KEY,
  mubaligh_id TEXT NOT NULL REFERENCES public.mubaligh_profiles(id) ON DELETE RESTRICT,
  generus_id TEXT REFERENCES public.generus(id) ON DELETE RESTRICT,
  desa_asal_id TEXT REFERENCES public.desa_internal(id) ON DELETE SET NULL,
  kelompok_asal_id TEXT REFERENCES public.tpq_kelompok(id) ON DELETE SET NULL,
  desa_mengajar_id TEXT NOT NULL REFERENCES public.desa_internal(id) ON DELETE RESTRICT,
  kelompok_mengajar_id TEXT NOT NULL REFERENCES public.tpq_kelompok(id) ON DELETE RESTRICT,
  tahun_selesai_pondok INT,
  tahun_mulai_ms INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'AKTIF' CHECK (status IN ('AKTIF', 'NONAKTIF')),
  catatan TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ms_active_per_person_kelompok
  ON public.ms_assignments (mubaligh_id, kelompok_mengajar_id)
  WHERE status = 'AKTIF';

CREATE INDEX IF NOT EXISTS idx_ms_assignments_scope ON public.ms_assignments (kelompok_mengajar_id, status);

-- 5. PERMOHONAN MT (KELOMPOK -> DAERAH MAGTIM, TANPA PUSAT, DUKUNG MULTIPLE & MULTI-KEBUTUHAN)
CREATE TABLE IF NOT EXISTS public.mt_applications (
  id TEXT PRIMARY KEY,
  nomor_permohonan TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  tanggal_pengajuan DATE NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Jakarta')::date,
  kelompok_id TEXT NOT NULL REFERENCES public.tpq_kelompok(id) ON DELETE RESTRICT,
  desa_id TEXT NOT NULL REFERENCES public.desa_internal(id) ON DELETE RESTRICT,
  referensi_mt_assignment_id TEXT REFERENCES public.mt_assignments(id) ON DELETE SET NULL,
  jumlah_kebutuhan INT NOT NULL CHECK (jumlah_kebutuhan >= 1),
  alasan_permohonan TEXT NOT NULL,
  kriteria_kebutuhan TEXT NOT NULL DEFAULT '',
  catatan_tambahan TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'DIAJUKAN' CHECK (
    status IN (
      'DRAFT',
      'DIAJUKAN',
      'DALAM_PEMERIKSAAN',
      'PERLU_REVISI',
      'DISETUJUI',
      'DITOLAK',
      'MENUNGGU_PENEMPATAN',
      'SEBAGIAN_TERPENUHI',
      'TERPENUHI',
      'DIBATALKAN'
    )
  ),
  catatan_admin_daerah TEXT NOT NULL DEFAULT '',
  riwayat_keputusan JSONB NOT NULL DEFAULT '[]'::jsonb,
  submitted_by TEXT NOT NULL,
  decided_by TEXT,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_mt_applications_scope ON public.mt_applications (kelompok_id, status, tanggal_pengajuan DESC);
CREATE INDEX IF NOT EXISTS idx_mt_applications_desa ON public.mt_applications (desa_id, status);

CREATE TABLE IF NOT EXISTS public.mt_application_needs (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES public.mt_applications(id) ON DELETE CASCADE,
  urutan INT NOT NULL DEFAULT 1,
  kriteria TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'MENUNGGU' CHECK (
    status IN ('MENUNGGU', 'DISETUJUI', 'DITOLAK', 'CALON_DITETAPKAN', 'TERPENUHI', 'DIBATALKAN')
  ),
  calon_mubaligh_id TEXT REFERENCES public.mubaligh_profiles(id) ON DELETE SET NULL,
  assigned_mt_id TEXT REFERENCES public.mt_assignments(id) ON DELETE SET NULL,
  catatan TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_mt_app_needs_app ON public.mt_application_needs (application_id, urutan);

-- 6. MONEV KEMUBALIGHAN (MONEV MT + MONEV MS DALAM SATU PUSAT)
CREATE TABLE IF NOT EXISTS public.kemubalighan_monev_periods (
  id TEXT PRIMARY KEY,
  kode_periode TEXT NOT NULL UNIQUE,
  nama_periode TEXT NOT NULL,
  bulan INT NOT NULL CHECK (bulan BETWEEN 1 AND 12),
  tahun INT NOT NULL CHECK (tahun BETWEEN 2024 AND 2100),
  tanggal_mulai DATE NOT NULL,
  tanggal_selesai DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'AKTIF' CHECK (status IN ('AKTIF', 'DITUTUP')),
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.kemubalighan_evaluations (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  periode_id TEXT NOT NULL REFERENCES public.kemubalighan_monev_periods(id) ON DELETE RESTRICT,
  kategori TEXT NOT NULL CHECK (kategori IN ('MT', 'MS')),
  mubaligh_id TEXT NOT NULL REFERENCES public.mubaligh_profiles(id) ON DELETE RESTRICT,
  assignment_id TEXT NOT NULL,
  desa_id TEXT NOT NULL REFERENCES public.desa_internal(id) ON DELETE RESTRICT,
  kelompok_id TEXT NOT NULL REFERENCES public.tpq_kelompok(id) ON DELETE RESTRICT,
  tanggal_evaluasi DATE NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Jakarta')::date,
  indikator_scores JSONB NOT NULL DEFAULT '{}'::jsonb,
  skor_akhir NUMERIC(5,2) NOT NULL DEFAULT 0,
  kendala TEXT NOT NULL DEFAULT '',
  tindak_lanjut TEXT NOT NULL DEFAULT '',
  perlu_perhatian BOOLEAN NOT NULL DEFAULT false,
  perlu_tindak_lanjut BOOLEAN NOT NULL DEFAULT false,
  status_evaluasi TEXT NOT NULL DEFAULT 'SELESAI' CHECK (
    status_evaluasi IN ('DRAFT', 'SELESAI', 'PERLU_TINDAK_LANJUT', 'SELESAI_TINDAK_LANJUT')
  ),
  lampiran_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
  evaluator_username TEXT NOT NULL,
  evaluator_role TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_kemubalighan_eval_scope ON public.kemubalighan_evaluations (periode_id, kategori, kelompok_id, desa_id);
CREATE INDEX IF NOT EXISTS idx_kemubalighan_eval_mub ON public.kemubalighan_evaluations (mubaligh_id, kategori, tanggal_evaluasi DESC);

-- 7. RIWAYAT PENUGASAN & AUDIT TRAIL IMMUTABLE
CREATE TABLE IF NOT EXISTS public.mubaligh_assignment_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  mubaligh_id TEXT REFERENCES public.mubaligh_profiles(id) ON DELETE SET NULL,
  desa_id TEXT,
  kelompok_id TEXT,
  action_type TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  before_snapshot JSONB,
  after_snapshot JSONB,
  actor_username TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_mubaligh_history_lookup ON public.mubaligh_assignment_history (mubaligh_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mubaligh_history_scope ON public.mubaligh_assignment_history (kelompok_id, desa_id, created_at DESC);

-- 8. NOTIFIKASI KEMUBALIGHAN (IDEMPOTEN ANTI DUPLIKAT)
CREATE TABLE IF NOT EXISTS public.kemubalighan_notifications (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  target_roles TEXT[] NOT NULL DEFAULT '{}'::text[],
  desa_id TEXT,
  kelompok_id TEXT,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  entity_id TEXT,
  read_by_usernames TEXT[] NOT NULL DEFAULT '{}'::text[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_kemubalighan_notif_scope ON public.kemubalighan_notifications (kelompok_id, desa_id, created_at DESC);

-- 9. RLS & KEAMANAN KETAT MENGGUNAKAN `current_trusted_role()`
ALTER TABLE public.kemubalighan_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mubaligh_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mt_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ms_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mt_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mt_application_needs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kemubalighan_monev_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kemubalighan_evaluations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mubaligh_assignment_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kemubalighan_notifications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.kemubalighan_config, public.mubaligh_profiles, public.mt_assignments,
  public.ms_assignments, public.mt_applications, public.mt_application_needs,
  public.kemubalighan_monev_periods, public.kemubalighan_evaluations,
  public.mubaligh_assignment_history, public.kemubalighan_notifications FROM anon;

GRANT ALL ON public.kemubalighan_config, public.mubaligh_profiles, public.mt_assignments,
  public.ms_assignments, public.mt_applications, public.mt_application_needs,
  public.kemubalighan_monev_periods, public.kemubalighan_evaluations,
  public.mubaligh_assignment_history, public.kemubalighan_notifications TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'kemubalighan_config_read' AND tablename = 'kemubalighan_config') THEN
    CREATE POLICY "kemubalighan_config_read" ON public.kemubalighan_config FOR SELECT TO authenticated USING (true);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'kemubalighan_config_super_write' AND tablename = 'kemubalighan_config') THEN
    CREATE POLICY "kemubalighan_config_super_write" ON public.kemubalighan_config
      FOR ALL TO authenticated
      USING (public.current_trusted_role() IN ('Super Admin', 'Superadmin'))
      WITH CHECK (public.current_trusted_role() IN ('Super Admin', 'Superadmin'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'mt_assignments_scoped_read' AND tablename = 'mt_assignments') THEN
    CREATE POLICY "mt_assignments_scoped_read" ON public.mt_assignments
      FOR SELECT TO authenticated USING (
        public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
        OR (public.current_trusted_role() IN ('Admin Desa', 'Pengurus Desa') AND desa_id = (auth.jwt() ->> 'desa_id'))
        OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'mt_applications_scoped_read' AND tablename = 'mt_applications') THEN
    CREATE POLICY "mt_applications_scoped_read" ON public.mt_applications
      FOR SELECT TO authenticated USING (
        public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
        OR (public.current_trusted_role() IN ('Admin Desa', 'Pengurus Desa') AND desa_id = (auth.jwt() ->> 'desa_id'))
        OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'mt_applications_kelompok_insert' AND tablename = 'mt_applications') THEN
    CREATE POLICY "mt_applications_kelompok_insert" ON public.mt_applications
      FOR INSERT TO authenticated WITH CHECK (
        public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah')
        OR (public.current_trusted_role() IN ('Admin Kelompok', 'Pengurus Kelompok') AND kelompok_id = (auth.jwt() ->> 'kelompok_id'))
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'kemubalighan_eval_scoped_read' AND tablename = 'kemubalighan_evaluations') THEN
    CREATE POLICY "kemubalighan_eval_scoped_read" ON public.kemubalighan_evaluations
      FOR SELECT TO authenticated USING (
        public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
        OR (public.current_trusted_role() IN ('Admin Desa', 'Pengurus Desa') AND desa_id = (auth.jwt() ->> 'desa_id'))
        OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
      );
  END IF;
END $$;
