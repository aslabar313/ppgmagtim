-- =====================================================================
-- PHASE 1 MIGRATION: DATABASE JAMA'AH (ADDITIVE & BACKWARD-COMPATIBLE)
-- Administration, Reporting, Monitoring, Archive & Data Quality System
-- =====================================================================
-- Safety guarantees:
--   * Strictly additive (CREATE TABLE IF NOT EXISTS, INSERT ON CONFLICT DO NOTHING).
--   * No DROP, TRUNCATE, or destructive ALTER on existing tables.
--   * Preserves generus.id (TEXT) and tpq_kelompok.id (TEXT) compatibility
--     with face_enrollments, face_templates, fg_participants, and monev_*.
-- =====================================================================

-- 1. STRUKTUR WILAYAH DINAMIS (DAERAH -> DESA INTERNAL -> KELOMPOK)
CREATE TABLE IF NOT EXISTS public.daerah (
  id TEXT PRIMARY KEY,
  nama TEXT NOT NULL,
  kode TEXT NOT NULL UNIQUE,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.desa_internal (
  id TEXT PRIMARY KEY,
  daerah_id TEXT NOT NULL REFERENCES public.daerah(id) ON DELETE RESTRICT,
  nama TEXT NOT NULL,
  kode TEXT NOT NULL UNIQUE,
  urutan INT NOT NULL DEFAULT 1,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.tpq_kelompok (
  id TEXT PRIMARY KEY,
  desa_id TEXT NOT NULL REFERENCES public.desa_internal(id) ON DELETE RESTRICT,
  nama_kelompok TEXT NOT NULL,
  kode TEXT,
  alamat TEXT NOT NULL DEFAULT '',
  koordinat_maps TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT true,
  archived_at TIMESTAMPTZ,
  archived_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.tpq_kelompok_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kelompok_id TEXT NOT NULL REFERENCES public.tpq_kelompok(id) ON DELETE CASCADE,
  action_type TEXT NOT NULL CHECK (action_type IN ('CREATE', 'RENAME', 'MOVE_DESA', 'DEACTIVATE', 'REACTIVATE')),
  previous_name TEXT,
  new_name TEXT,
  previous_desa_id TEXT,
  new_desa_id TEXT,
  reason TEXT,
  changed_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_desa_internal_daerah ON public.desa_internal(daerah_id, urutan);
CREATE INDEX IF NOT EXISTS idx_tpq_kelompok_desa ON public.tpq_kelompok(desa_id, is_active);
CREATE INDEX IF NOT EXISTS idx_tpq_kelompok_history_klp ON public.tpq_kelompok_history(kelompok_id, created_at DESC);

-- Seed Daerah & 4 Desa Internal & 30 Kelompok Resmi (idempoten)
INSERT INTO public.daerah (id, nama, kode, is_active)
VALUES ('daerah-magtim', 'Daerah Magetan Timur', 'MAGTIM', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.desa_internal (id, daerah_id, nama, kode, urutan, is_active) VALUES
  ('desa-selatan', 'daerah-magtim', 'Desa Selatan', 'SELATAN', 1, true),
  ('desa-tengah',  'daerah-magtim', 'Desa Tengah',  'TENGAH',  2, true),
  ('desa-utara',   'daerah-magtim', 'Desa Utara',   'UTARA',   3, true),
  ('desa-timur',   'daerah-magtim', 'Desa Timur',   'TIMUR',   4, true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.tpq_kelompok (id, desa_id, nama_kelompok, kode, is_active) VALUES
  -- Desa Selatan (7)
  ('klp-1',  'desa-selatan', 'Kelompok Karas',        'KRS', true),
  ('klp-2',  'desa-selatan', 'Kelompok Patihan',      'PTH', true),
  ('klp-3',  'desa-selatan', 'Kelompok Malang',       'MLG', true),
  ('klp-4',  'desa-selatan', 'Kelompok Pandeyan',     'PDY', true),
  ('klp-5',  'desa-selatan', 'Kelompok Soco',         'SOC', true),
  ('klp-6',  'desa-selatan', 'Kelompok Setren',       'STR', true),
  ('klp-7',  'desa-selatan', 'Kelompok Bendo',        'BND', true),
  -- Desa Tengah (6)
  ('klp-8',  'desa-tengah',  'Kelompok Candi',        'CND', true),
  ('klp-9',  'desa-tengah',  'Kelompok Gombel',       'GMB', true),
  ('klp-10', 'desa-tengah',  'Kelompok Barat',        'BRT', true),
  ('klp-11', 'desa-tengah',  'Kelompok Ngumpul',      'NGM', true),
  ('klp-12', 'desa-tengah',  'Kelompok Blaran 2',     'BL2', true),
  ('klp-13', 'desa-tengah',  'Kelompok Sumberejo',    'SMB', true),
  -- Desa Utara (10)
  ('klp-14', 'desa-utara',   'Kelompok Blaran 1',     'BL1', true),
  ('klp-15', 'desa-utara',   'Kelompok Tawang',       'TWG', true),
  ('klp-16', 'desa-utara',   'Kelompok Jeruk',        'JRK', true),
  ('klp-17', 'desa-utara',   'Kelompok Singgahan 1',  'SG1', true),
  ('klp-18', 'desa-utara',   'Kelompok Singgahan 2',  'SG2', true),
  ('klp-19', 'desa-utara',   'Kelompok Karasan',      'KRN', true),
  ('klp-20', 'desa-utara',   'Kelompok Klampisan',    'KLM', true),
  ('klp-21', 'desa-utara',   'Kelompok Dinden',       'DND', true),
  ('klp-22', 'desa-utara',   'Kelompok Waruk',        'WRK', true),
  ('klp-23', 'desa-utara',   'Kelompok Guyung',       'GYG', true),
  -- Desa Timur (7)
  ('klp-24', 'desa-timur',   'Kelompok Panggung',     'PNG', true),
  ('klp-25', 'desa-timur',   'Kelompok Klagen Serut', 'KGS', true),
  ('klp-26', 'desa-timur',   'Kelompok Teseh',        'TSH', true),
  ('klp-27', 'desa-timur',   'Kelompok Dingin',       'DNG', true),
  ('klp-28', 'desa-timur',   'Kelompok Klayapan 1',   'KL1', true),
  ('klp-29', 'desa-timur',   'Kelompok Klayapan 2',   'KL2', true),
  ('klp-30', 'desa-timur',   'Kelompok Pencol',       'PCL', true)
ON CONFLICT (id) DO NOTHING;

-- 2. DATA INDUK JAMA'AH, PENDIDIKAN, STATUS & RIWAYAT MUTASI
CREATE TABLE IF NOT EXISTS public.generus (
  id TEXT PRIMARY KEY,
  nis_internal TEXT UNIQUE,
  kelompok_id TEXT NOT NULL REFERENCES public.tpq_kelompok(id) ON DELETE RESTRICT,
  nama_lengkap TEXT NOT NULL,
  jenis_kelamin TEXT NOT NULL CHECK (jenis_kelamin IN ('Laki-laki', 'Perempuan')),
  tanggal_lahir DATE,
  alamat TEXT NOT NULL DEFAULT '',
  nama_orang_tua TEXT NOT NULL DEFAULT '',
  whatsapp_orang_tua TEXT NOT NULL DEFAULT '',
  nama_sekolah TEXT,
  kelas TEXT,
  status_jamaah TEXT NOT NULL DEFAULT 'Aktif' CHECK (
    status_jamaah IN (
      'Aktif',
      'Tidak aktif',
      'Pindah kelompok',
      'Pindah wilayah',
      'Meninggal dunia',
      'Keluar dari organisasi'
    )
  ),
  rfid_uid TEXT,
  catatan TEXT NOT NULL DEFAULT '',
  foto_url TEXT NOT NULL DEFAULT '',
  merged_into_id TEXT REFERENCES public.generus(id) ON DELETE SET NULL,
  is_merged BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  created_by TEXT,
  updated_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_generus_kelompok ON public.generus(kelompok_id, status_jamaah);
CREATE INDEX IF NOT EXISTS idx_generus_dob ON public.generus(tanggal_lahir);
CREATE INDEX IF NOT EXISTS idx_generus_nama ON public.generus(lower(nama_lengkap));
CREATE INDEX IF NOT EXISTS idx_generus_active_merge ON public.generus(is_merged, status_jamaah);

CREATE TABLE IF NOT EXISTS public.jamaah_mutation_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  generus_id TEXT NOT NULL REFERENCES public.generus(id) ON DELETE RESTRICT,
  mutation_type TEXT NOT NULL CHECK (
    mutation_type IN ('CREATE', 'BIODATA_UPDATE', 'STATUS_CHANGE', 'GROUP_TRANSFER', 'VILLAGE_TRANSFER', 'MERGE')
  ),
  previous_kelompok_id TEXT,
  previous_kelompok_name TEXT,
  target_kelompok_id TEXT,
  target_kelompok_name TEXT,
  previous_desa_id TEXT,
  previous_desa_name TEXT,
  target_desa_id TEXT,
  target_desa_name TEXT,
  previous_status TEXT,
  target_status TEXT,
  changed_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  effective_date DATE NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Jakarta')::date,
  reason TEXT,
  changed_by TEXT NOT NULL,
  changed_by_role TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_jamaah_mutation_generus ON public.jamaah_mutation_history(generus_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jamaah_mutation_date ON public.jamaah_mutation_history(effective_date DESC);

CREATE TABLE IF NOT EXISTS public.jamaah_id_aliases (
  old_id TEXT PRIMARY KEY,
  primary_generus_id TEXT NOT NULL REFERENCES public.generus(id) ON DELETE RESTRICT,
  merged_by TEXT NOT NULL,
  merge_reason TEXT,
  snapshot_old_record JSONB,
  merged_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Fungsi Perhitungan Usia & Kategori Usia Dinamis (Asia/Jakarta)
CREATE OR REPLACE FUNCTION public.hitung_usia_dinamis(
  tgl_lahir DATE,
  tgl_acuan DATE DEFAULT (now() AT TIME ZONE 'Asia/Jakarta')::date
)
RETURNS INT
LANGUAGE SQL STABLE
AS $$
  SELECT CASE
    WHEN tgl_lahir IS NULL OR tgl_lahir > tgl_acuan THEN NULL
    ELSE EXTRACT(YEAR FROM age(tgl_acuan, tgl_lahir))::INT
  END;
$$;

CREATE OR REPLACE FUNCTION public.kategori_usia_dinamis(
  tgl_lahir DATE,
  tgl_acuan DATE DEFAULT (now() AT TIME ZONE 'Asia/Jakarta')::date
)
RETURNS TEXT
LANGUAGE SQL STABLE
AS $$
  SELECT CASE
    WHEN tgl_lahir IS NULL OR tgl_lahir > tgl_acuan THEN 'Belum Diisi'
    WHEN EXTRACT(YEAR FROM age(tgl_acuan, tgl_lahir))::INT <= 12 THEN 'Caberawit'
    WHEN EXTRACT(YEAR FROM age(tgl_acuan, tgl_lahir))::INT BETWEEN 13 AND 15 THEN 'Pra Remaja'
    WHEN EXTRACT(YEAR FROM age(tgl_acuan, tgl_lahir))::INT BETWEEN 16 AND 20 THEN 'Muda-mudi'
    WHEN EXTRACT(YEAR FROM age(tgl_acuan, tgl_lahir))::INT BETWEEN 21 AND 30 THEN 'Usia Nikah'
    ELSE 'Jama''ah Dewasa'
  END;
$$;

CREATE OR REPLACE VIEW public.v_generus_enriched AS
SELECT
  g.*,
  k.nama_kelompok,
  k.desa_id,
  k.is_active AS kelompok_is_active,
  d.nama AS nama_desa,
  d.daerah_id,
  public.hitung_usia_dinamis(g.tanggal_lahir) AS usia_dinamis,
  public.kategori_usia_dinamis(g.tanggal_lahir) AS kategori_usia_dinamis
FROM public.generus g
JOIN public.tpq_kelompok k ON k.id = g.kelompok_id
JOIN public.desa_internal d ON d.id = k.desa_id;

-- 3. KEGIATAN & PRESENSI TERINTEGRASI (MENJAGA LOKASI HISTORIS)
CREATE TABLE IF NOT EXISTS public.kegiatan (
  id TEXT PRIMARY KEY,
  nama_kegiatan TEXT NOT NULL,
  jenis_kegiatan TEXT NOT NULL CHECK (
    jenis_kegiatan IN (
      'Pengajian rutin',
      'Pengajian kelompok',
      'Pengajian tingkat desa internal',
      'Pengajian tingkat daerah',
      'Kegiatan khusus atau insidental'
    )
  ),
  tanggal DATE NOT NULL,
  waktu_mulai TIME,
  waktu_selesai TIME,
  toleransi_menit INT NOT NULL DEFAULT 10,
  lokasi TEXT NOT NULL DEFAULT '',
  penyelenggara TEXT NOT NULL DEFAULT '',
  desa_id TEXT REFERENCES public.desa_internal(id) ON DELETE SET NULL,
  kelompok_id TEXT REFERENCES public.tpq_kelompok(id) ON DELETE SET NULL,
  sasaran_kategori JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'Terjadwal' CHECK (status IN ('Terjadwal', 'Berjalan', 'Selesai', 'Batal')),
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.kegiatan_peserta (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kegiatan_id TEXT NOT NULL REFERENCES public.kegiatan(id) ON DELETE CASCADE,
  generus_id TEXT NOT NULL REFERENCES public.generus(id) ON DELETE CASCADE,
  wajib_hadir BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (kegiatan_id, generus_id)
);

CREATE TABLE IF NOT EXISTS public.presensi (
  id TEXT PRIMARY KEY,
  generus_id TEXT NOT NULL REFERENCES public.generus(id) ON DELETE RESTRICT,
  kegiatan_id TEXT REFERENCES public.kegiatan(id) ON DELETE SET NULL,
  kelompok_id_at_time TEXT NOT NULL REFERENCES public.tpq_kelompok(id) ON DELETE RESTRICT,
  desa_id_at_time TEXT NOT NULL REFERENCES public.desa_internal(id) ON DELETE RESTRICT,
  tanggal DATE NOT NULL,
  jenis_pengajian TEXT NOT NULL,
  kategori_kegiatan TEXT NOT NULL DEFAULT 'Pengajian kelompok' CHECK (
    kategori_kegiatan IN (
      'Pengajian rutin',
      'Pengajian kelompok',
      'Pengajian tingkat desa internal',
      'Pengajian tingkat daerah',
      'Kegiatan khusus atau insidental'
    )
  ),
  status_kehadiran TEXT NOT NULL CHECK (status_kehadiran IN ('Hadir', 'Izin', 'Sakit', 'Alfa')),
  is_terlambat BOOLEAN NOT NULL DEFAULT false,
  menit_terlambat INT NOT NULL DEFAULT 0,
  waktu_tap TEXT,
  sumber_presensi TEXT NOT NULL DEFAULT 'manual',
  keterangan TEXT NOT NULL DEFAULT '',
  recorded_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (generus_id, tanggal, jenis_pengajian)
);

CREATE INDEX IF NOT EXISTS idx_kegiatan_tanggal ON public.kegiatan(tanggal DESC, jenis_kegiatan);
CREATE INDEX IF NOT EXISTS idx_presensi_tanggal_klp ON public.presensi(tanggal DESC, kelompok_id_at_time);
CREATE INDEX IF NOT EXISTS idx_presensi_generus ON public.presensi(generus_id, tanggal DESC);
CREATE INDEX IF NOT EXISTS idx_presensi_desa ON public.presensi(desa_id_at_time, tanggal DESC);

-- 4. TEMPLATE LAPORAN, ARSIP PERMANEN (RPT-YYYYMMDD-XXXX) & NOTIFIKASI
CREATE TABLE IF NOT EXISTS public.report_templates (
  id TEXT PRIMARY KEY,
  nama_template TEXT NOT NULL,
  jenis_laporan TEXT NOT NULL,
  is_standard BOOLEAN NOT NULL DEFAULT false,
  selected_columns JSONB NOT NULL DEFAULT '[]'::jsonb,
  display_options JSONB NOT NULL DEFAULT '{}'::jsonb,
  owner_username TEXT NOT NULL,
  owner_role TEXT NOT NULL,
  allowed_scope TEXT NOT NULL DEFAULT 'Semua',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.report_archive_counters (
  seq_date DATE PRIMARY KEY,
  last_seq INT NOT NULL DEFAULT 0
);

CREATE OR REPLACE FUNCTION public.next_report_archive_id(
  p_date DATE DEFAULT (now() AT TIME ZONE 'Asia/Jakarta')::date
)
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
  v_seq INT;
BEGIN
  INSERT INTO public.report_archive_counters (seq_date, last_seq)
  VALUES (p_date, 1)
  ON CONFLICT (seq_date)
  DO UPDATE SET last_seq = public.report_archive_counters.last_seq + 1
  RETURNING last_seq INTO v_seq;

  RETURN 'RPT-' || to_char(p_date, 'YYYYMMDD') || '-' || lpad(v_seq::text, 4, '0');
END;
$$;

CREATE TABLE IF NOT EXISTS public.report_archives (
  id TEXT PRIMARY KEY,
  nama_laporan TEXT NOT NULL,
  jenis_laporan TEXT NOT NULL,
  format_file TEXT NOT NULL CHECK (format_file IN ('PDF', 'XLSX', 'CSV')),
  periode_preset TEXT,
  periode_mulai DATE,
  periode_selesai DATE,
  filter_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  data_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  row_count INT NOT NULL DEFAULT 0,
  storage_bucket TEXT NOT NULL DEFAULT 'report-archives',
  storage_path TEXT,
  file_size_bytes BIGINT NOT NULL DEFAULT 0,
  file_checksum_sha256 TEXT NOT NULL,
  publisher_username TEXT NOT NULL,
  publisher_name TEXT NOT NULL,
  publisher_role TEXT NOT NULL,
  publisher_scope TEXT NOT NULL,
  status_proses TEXT NOT NULL DEFAULT 'ARCHIVED' CHECK (status_proses IN ('PROCESSING', 'ARCHIVED', 'FAILED')),
  error_message TEXT,
  is_deleted BOOLEAN NOT NULL DEFAULT false,
  deleted_by TEXT,
  deleted_at TIMESTAMPTZ,
  delete_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_report_archives_created ON public.report_archives(created_at DESC) WHERE is_deleted = false;
CREATE INDEX IF NOT EXISTS idx_report_archives_scope ON public.report_archives(publisher_scope, jenis_laporan);

CREATE TABLE IF NOT EXISTS public.app_notifications (
  id TEXT PRIMARY KEY,
  target_username TEXT,
  target_role TEXT,
  target_scope TEXT NOT NULL DEFAULT 'Semua',
  category TEXT NOT NULL CHECK (
    category IN ('REPORT_CREATED', 'ARCHIVE_SAVED', 'EXPORT_FAILED', 'ARCHIVE_ERROR', 'STORAGE_QUOTA', 'DATA_QUALITY')
  ),
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'success', 'warning', 'error')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  related_report_id TEXT,
  is_read BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_app_notifications_unread ON public.app_notifications(is_read, created_at DESC);

-- 5. DATA QUALITY CENTER, AUDIT LOGS & STATE STORE
CREATE TABLE IF NOT EXISTS public.data_quality_issues (
  id TEXT PRIMARY KEY,
  issue_type TEXT NOT NULL CHECK (
    issue_type IN ('DUPLICATE_EXACT', 'DUPLICATE_FUZZY', 'INVALID_DOB', 'MISSING_FIELDS', 'INVALID_GROUP', 'INACTIVE_GROUP_MEMBER')
  ),
  primary_generus_id TEXT NOT NULL REFERENCES public.generus(id) ON DELETE CASCADE,
  candidate_generus_id TEXT REFERENCES public.generus(id) ON DELETE CASCADE,
  similarity_score NUMERIC(5,2),
  detection_reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
  review_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (review_status IN ('PENDING', 'CONFIRMED_MERGE', 'DISMISSED', 'RESOLVED')),
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_dq_issues_status ON public.data_quality_issues(review_status, issue_type);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID,
  actor_username TEXT,
  actor_role TEXT,
  entity_type TEXT NOT NULL DEFAULT 'system',
  entity_id TEXT,
  action TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON public.audit_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS public.jamaah_state_store (
  key TEXT PRIMARY KEY,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by TEXT,
  updated_role TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 6. SUPABASE STORAGE BUCKET (ARSIP LAPORAN PERMANEN)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'report-archives',
  'report-archives',
  false,
  52428800,
  ARRAY['application/pdf', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv']
)
ON CONFLICT (id) DO NOTHING;

-- 7. ROW LEVEL SECURITY (RLS) & GRANTS
ALTER TABLE public.daerah ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.desa_internal ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tpq_kelompok ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tpq_kelompok_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.generus ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.jamaah_mutation_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.jamaah_id_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kegiatan ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kegiatan_peserta ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.presensi ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_archive_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_archives ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_quality_issues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.jamaah_state_store ENABLE ROW LEVEL SECURITY;

GRANT ALL ON public.daerah, public.desa_internal, public.tpq_kelompok, public.tpq_kelompok_history,
  public.generus, public.jamaah_mutation_history, public.jamaah_id_aliases,
  public.kegiatan, public.kegiatan_peserta, public.presensi,
  public.report_templates, public.report_archive_counters, public.report_archives,
  public.app_notifications, public.data_quality_issues, public.audit_logs,
  public.jamaah_state_store TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'wilayah_auth_read' AND tablename = 'desa_internal') THEN
    CREATE POLICY "wilayah_auth_read" ON public.desa_internal FOR SELECT TO authenticated USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'daerah_auth_read' AND tablename = 'daerah') THEN
    CREATE POLICY "daerah_auth_read" ON public.daerah FOR SELECT TO authenticated USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'tpq_kelompok_auth_read' AND tablename = 'tpq_kelompok') THEN
    CREATE POLICY "tpq_kelompok_auth_read" ON public.tpq_kelompok FOR SELECT TO authenticated USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'generus_scoped_read' AND tablename = 'generus') THEN
    CREATE POLICY "generus_scoped_read" ON public.generus FOR SELECT TO authenticated USING (
      (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
      OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'report_archives_scoped_read' AND tablename = 'report_archives') THEN
    CREATE POLICY "report_archives_scoped_read" ON public.report_archives FOR SELECT TO authenticated USING (
      is_deleted = false AND (
        (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
        OR publisher_scope = (auth.jwt() ->> 'scope')
      )
    );
  END IF;
END $$;
