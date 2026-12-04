-- ============================================================================
-- MIGRATION: 2026-12-10 SISTEM PENDANAAN TERINTEGRASI BERBASIS KK
-- Database KK + Siar-Siar (Receipt/Allocation) + Dana PPG Bulanan + Kas PPG
-- + Role `admin_dana_ppg` + Hardened RLS via `current_trusted_role()`
-- Strictly additive & idempotent (safe on live production Supabase).
-- ============================================================================

-- 1. ROLE BARU `admin_dana_ppg` PADA KATALOG ROLE TERLINDUNGI
INSERT INTO public.app_roles (kode, nama, tingkat, is_singleton, permissions)
VALUES (
  'admin_dana_ppg',
  'Admin Dana PPG',
  'DAERAH',
  false,
  jsonb_build_object(
    'canManagePeriods', true,
    'canViewDanaPpg', true,
    'canViewSiarSetoran', false,
    'canViewKasPpg', true,
    'canVerifySetoran', false,
    'canRejectSetoran', false,
    'canMutateKas', false,
    'canRecordSiar', false,
    'canRecordDanaPpg', false,
    'canDeleteTransactions', false,
    'canMutateJamaahOrKK', false,
    'canManageRoles', false,
    'canExportReports', true
  )
)
ON CONFLICT (kode) DO UPDATE SET
  nama = EXCLUDED.nama,
  tingkat = EXCLUDED.tingkat,
  permissions = EXCLUDED.permissions,
  updated_at = timezone('utc'::text, now());

-- 2. DATABASE KARTU KELUARGA (KK) — SATUAN UTAMA PENDANAAN
CREATE TABLE IF NOT EXISTS public.households (
  id TEXT PRIMARY KEY,
  kode_kk TEXT NOT NULL UNIQUE,
  kelompok_id TEXT NOT NULL REFERENCES public.tpq_kelompok(id) ON DELETE RESTRICT,
  desa_id TEXT NOT NULL REFERENCES public.desa_internal(id) ON DELETE RESTRICT,
  kepala_keluarga_id TEXT REFERENCES public.generus(id) ON DELETE RESTRICT,
  nama_kepala_display TEXT NOT NULL DEFAULT '',
  alamat TEXT NOT NULL DEFAULT '',
  catatan TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'AKTIF' CHECK (status IN ('AKTIF', 'NONAKTIF')),
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_households_scope
  ON public.households (kelompok_id, status, nama_kepala_display);
CREATE INDEX IF NOT EXISTS idx_households_desa
  ON public.households (desa_id, status);

CREATE TABLE IF NOT EXISTS public.household_members (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES public.households(id) ON DELETE RESTRICT,
  generus_id TEXT NOT NULL REFERENCES public.generus(id) ON DELETE RESTRICT,
  hubungan TEXT NOT NULL DEFAULT 'Anggota' CHECK (
    hubungan IN ('Kepala Keluarga', 'Istri', 'Anak', 'Orang Tua', 'Saudara', 'Anggota')
  ),
  is_active BOOLEAN NOT NULL DEFAULT true,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  left_at TIMESTAMPTZ,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Penegakan DB-level: satu individu TIDAK BISA aktif di dua KK sekaligus
CREATE UNIQUE INDEX IF NOT EXISTS uq_household_member_active_single_kk
  ON public.household_members (generus_id)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_household_members_hh
  ON public.household_members (household_id, is_active);

CREATE TABLE IF NOT EXISTS public.household_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id TEXT NOT NULL REFERENCES public.households(id) ON DELETE RESTRICT,
  action_type TEXT NOT NULL CHECK (
    action_type IN (
      'CREATE_KK',
      'ADD_MEMBER',
      'REMOVE_MEMBER',
      'MOVE_MEMBER',
      'CHANGE_HEAD',
      'UPDATE_KK',
      'MIGRATE_LEGACY'
    )
  ),
  generus_id TEXT REFERENCES public.generus(id) ON DELETE SET NULL,
  previous_head_id TEXT,
  new_head_id TEXT,
  previous_household_id TEXT,
  new_household_id TEXT,
  reason TEXT NOT NULL DEFAULT '',
  actor_username TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_household_history_hh
  ON public.household_history (household_id, created_at DESC);

-- 3. EVOLUSI MODUL SIAR-SIAR: BERBASIS KK + PEMISAHAN RECEIPT & ALLOCATION
ALTER TABLE public.siar_kunjungan_status
  ADD COLUMN IF NOT EXISTS household_id TEXT REFERENCES public.households(id) ON DELETE RESTRICT;

ALTER TABLE public.siar_kunjungan_status
  ALTER COLUMN generus_id DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_siar_kunjungan_kk_periode
  ON public.siar_kunjungan_status (household_id, periode_id)
  WHERE household_id IS NOT NULL;

ALTER TABLE public.siar_transactions
  ADD COLUMN IF NOT EXISTS household_id TEXT REFERENCES public.households(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS is_kk_migrated BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS migration_needs_review BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.siar_transactions
  ALTER COLUMN generus_id DROP NOT NULL;

-- Hapus pembatasan tunggal per periode agar fleksibel (beberapa kali dalam 1 minggu & multi-minggu)
DROP INDEX IF EXISTS public.uq_siar_tx_active_regular_period;

CREATE INDEX IF NOT EXISTS idx_siar_tx_household_history
  ON public.siar_transactions (household_id, waktu_transaksi DESC)
  WHERE household_id IS NOT NULL;

-- Entitas Allocation terpisah dari Receipt (`siar_transactions`)
CREATE TABLE IF NOT EXISTS public.siar_allocations (
  id TEXT PRIMARY KEY,
  receipt_id TEXT NOT NULL REFERENCES public.siar_transactions(id) ON DELETE RESTRICT,
  household_id TEXT REFERENCES public.households(id) ON DELETE RESTRICT,
  kelompok_id TEXT NOT NULL REFERENCES public.tpq_kelompok(id) ON DELETE RESTRICT,
  desa_id TEXT NOT NULL REFERENCES public.desa_internal(id) ON DELETE RESTRICT,
  periode_id TEXT NOT NULL REFERENCES public.siar_periods(id) ON DELETE RESTRICT,
  nominal_alokasi BIGINT NOT NULL CHECK (nominal_alokasi > 0),
  catatan TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_siar_alloc_receipt
  ON public.siar_allocations (receipt_id);
CREATE INDEX IF NOT EXISTS idx_siar_alloc_periode_klp
  ON public.siar_allocations (periode_id, kelompok_id);
CREATE INDEX IF NOT EXISTS idx_siar_alloc_household
  ON public.siar_allocations (household_id, periode_id)
  WHERE household_id IS NOT NULL;

-- Backfill alokasi 1:1 untuk transaksi legacy yang belum memiliki record di `siar_allocations`
INSERT INTO public.siar_allocations (
  id, receipt_id, household_id, kelompok_id, desa_id, periode_id,
  nominal_alokasi, catatan, created_by, created_at
)
SELECT
  'alloc-mig-' || t.id,
  t.id,
  t.household_id,
  t.kelompok_id,
  t.desa_id,
  t.periode_id,
  t.nominal,
  COALESCE(NULLIF(t.keterangan, ''), 'Migrasi alokasi transaksi Siar-Siar'),
  t.created_by,
  t.created_at
FROM public.siar_transactions t
WHERE t.periode_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.siar_allocations a WHERE a.receipt_id = t.id
  )
ON CONFLICT (id) DO NOTHING;

-- 4. MODUL DANA PPG BULANAN SUKARELA BERBASIS KK & PERIODE/DEADLINE
CREATE TABLE IF NOT EXISTS public.dana_ppg_periods (
  id TEXT PRIMARY KEY,
  kode_periode TEXT NOT NULL UNIQUE,
  nama_periode TEXT NOT NULL,
  bulan INT NOT NULL CHECK (bulan BETWEEN 1 AND 12),
  tahun INT NOT NULL CHECK (tahun BETWEEN 2024 AND 2100),
  tanggal_mulai DATE NOT NULL,
  deadline DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'AKTIF' CHECK (status IN ('AKTIF', 'DITUTUP')),
  keterangan TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT 'system',
  updated_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_dana_ppg_periods_lookup
  ON public.dana_ppg_periods (tahun DESC, bulan DESC, status);

CREATE TABLE IF NOT EXISTS public.dana_ppg_kunjungan (
  id TEXT PRIMARY KEY,
  dana_periode_id TEXT NOT NULL REFERENCES public.dana_ppg_periods(id) ON DELETE RESTRICT,
  household_id TEXT NOT NULL REFERENCES public.households(id) ON DELETE RESTRICT,
  kelompok_id TEXT NOT NULL REFERENCES public.tpq_kelompok(id) ON DELETE RESTRICT,
  desa_id TEXT NOT NULL REFERENCES public.desa_internal(id) ON DELETE RESTRICT,
  mt_username TEXT NOT NULL,
  status_kunjungan TEXT NOT NULL CHECK (
    status_kunjungan IN (
      'BELUM_DIKUNJUNGI',
      'DIKUNJUNGI_MEMBERI',
      'DIKUNJUNGI_TIDAK_MEMBERI',
      'DITUNDA'
    )
  ),
  tanggal_kunjungan DATE NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Jakarta')::date,
  catatan TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (dana_periode_id, household_id)
);

CREATE INDEX IF NOT EXISTS idx_dana_ppg_kunjungan_klp
  ON public.dana_ppg_kunjungan (kelompok_id, dana_periode_id);

CREATE TABLE IF NOT EXISTS public.dana_ppg_transactions (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  dana_periode_id TEXT NOT NULL REFERENCES public.dana_ppg_periods(id) ON DELETE RESTRICT,
  household_id TEXT NOT NULL REFERENCES public.households(id) ON DELETE RESTRICT,
  kelompok_id TEXT NOT NULL REFERENCES public.tpq_kelompok(id) ON DELETE RESTRICT,
  desa_id TEXT NOT NULL REFERENCES public.desa_internal(id) ON DELETE RESTRICT,
  mt_username TEXT NOT NULL,
  mt_display_name TEXT NOT NULL DEFAULT '',
  nominal BIGINT NOT NULL CHECK (nominal > 0),
  tanggal_transaksi DATE NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Jakarta')::date,
  waktu_transaksi TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  keterangan TEXT NOT NULL DEFAULT '',
  deposit_status TEXT NOT NULL DEFAULT 'TERKUMPUL_MT' CHECK (
    deposit_status IN ('TERKUMPUL_MT', 'DIAJUKAN_SETORAN', 'DITERIMA_KAS', 'DIBATALKAN')
  ),
  setoran_id TEXT REFERENCES public.siar_setoran(id) ON DELETE SET NULL,
  status_record TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (
    status_record IN ('ACTIVE', 'REVERSED')
  ),
  reversed_by TEXT,
  reversed_at TIMESTAMPTZ,
  reversal_reason TEXT,
  reversal_of_id TEXT REFERENCES public.dana_ppg_transactions(id) ON DELETE RESTRICT,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_dana_ppg_tx_scope
  ON public.dana_ppg_transactions (kelompok_id, dana_periode_id, deposit_status, status_record);
CREATE INDEX IF NOT EXISTS idx_dana_ppg_tx_hh
  ON public.dana_ppg_transactions (household_id, dana_periode_id, status_record);
CREATE INDEX IF NOT EXISTS idx_dana_ppg_tx_setoran
  ON public.dana_ppg_transactions (setoran_id) WHERE setoran_id IS NOT NULL;

-- 5. PERLUASAN SETORAN, KAS PPG & AUDIT TRAIL UNTUK SIAR-SIAR + DANA PPG
ALTER TABLE public.siar_setoran
  ADD COLUMN IF NOT EXISTS jenis_pendanaan TEXT NOT NULL DEFAULT 'SIAR_SIAR',
  ADD COLUMN IF NOT EXISTS dana_periode_id TEXT REFERENCES public.dana_ppg_periods(id) ON DELETE SET NULL;

ALTER TABLE public.siar_setoran DROP CONSTRAINT IF EXISTS siar_setoran_jenis_pendanaan_check;
ALTER TABLE public.siar_setoran
  ADD CONSTRAINT siar_setoran_jenis_pendanaan_check
  CHECK (jenis_pendanaan IN ('SIAR_SIAR', 'DANA_PPG', 'CAMPURAN'));

ALTER TABLE public.siar_setoran DROP CONSTRAINT IF EXISTS siar_setoran_status_check;
ALTER TABLE public.siar_setoran
  ADD CONSTRAINT siar_setoran_status_check
  CHECK (status IN ('DIAJUKAN', 'DIVERIFIKASI', 'DITOLAK', 'PERLU_KOREKSI', 'DIBATALKAN'));

ALTER TABLE public.kas_ppg_transactions DROP CONSTRAINT IF EXISTS kas_ppg_transactions_kategori_check;
ALTER TABLE public.kas_ppg_transactions
  ADD CONSTRAINT kas_ppg_transactions_kategori_check
  CHECK (
    kategori IN (
      'Pemasukan Siar-Siar',
      'Pemasukan Dana PPG',
      'Pemasukan lainnya',
      'Pengeluaran kelompok',
      'Koreksi / Reversal Kas'
    )
  );

ALTER TABLE public.kas_ppg_transactions DROP CONSTRAINT IF EXISTS kas_ppg_transactions_sumber_modul_check;
ALTER TABLE public.kas_ppg_transactions
  ADD CONSTRAINT kas_ppg_transactions_sumber_modul_check
  CHECK (sumber_modul IN ('SIAR_SIAR', 'DANA_PPG', 'KAS_MANUAL', 'REVERSAL'));

ALTER TABLE public.siar_kas_audit_logs DROP CONSTRAINT IF EXISTS siar_kas_audit_logs_entity_type_check;
ALTER TABLE public.siar_kas_audit_logs
  ADD CONSTRAINT siar_kas_audit_logs_entity_type_check
  CHECK (
    entity_type IN (
      'HOUSEHOLD',
      'SIAR_TX',
      'SIAR_ALLOCATION',
      'SIAR_KUNJUNGAN',
      'SIAR_SETORAN',
      'KAS_PPG',
      'DANA_PPG',
      'DANA_PPG_PERIOD',
      'DANA_PPG_KUNJUNGAN',
      'DANA_PPG_TX'
    )
  );

-- 6. ATOMIC RPCS: SIAR RECEIPT + ALLOCATIONS, UNIFIED SETORAN & KAS VERIFICATION
CREATE OR REPLACE FUNCTION public.rpc_create_siar_receipt_with_allocations(
  p_receipt_id TEXT,
  p_idempotency_key TEXT,
  p_household_id TEXT,
  p_generus_id TEXT,
  p_kelompok_id TEXT,
  p_desa_id TEXT,
  p_primary_periode_id TEXT,
  p_mt_username TEXT,
  p_mt_display_name TEXT,
  p_nominal BIGINT,
  p_tanggal_transaksi DATE,
  p_is_susulan BOOLEAN,
  p_alasan_susulan TEXT,
  p_keterangan TEXT,
  p_allocations JSONB,
  p_actor_role TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing public.siar_transactions;
  v_alloc_sum BIGINT;
  v_alloc_count INT;
  v_created public.siar_transactions;
  v_item JSONB;
BEGIN
  SELECT * INTO v_existing
  FROM public.siar_transactions
  WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'deduplicated', true,
      'receipt', to_jsonb(v_existing)
    );
  END IF;

  IF p_nominal IS NULL OR p_nominal <= 0 THEN
    RAISE EXCEPTION 'INVALID_NOMINAL: Nominal penerimaan harus lebih dari 0.';
  END IF;

  IF p_allocations IS NULL OR jsonb_typeof(p_allocations) <> 'array' OR jsonb_array_length(p_allocations) = 0 THEN
    RAISE EXCEPTION 'ALLOCATIONS_REQUIRED: Minimal satu alokasi periode harus disertakan.';
  END IF;

  SELECT COALESCE(SUM((elem ->> 'nominal_alokasi')::BIGINT), 0), COUNT(*)::INT
  INTO v_alloc_sum, v_alloc_count
  FROM jsonb_array_elements(p_allocations) AS elem;

  IF v_alloc_count = 0 OR v_alloc_sum <> p_nominal THEN
    RAISE EXCEPTION 'ALLOCATION_MISMATCH: Total alokasi (%) harus sama persis dengan total penerimaan (%).', v_alloc_sum, p_nominal;
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_allocations) AS elem
    WHERE COALESCE((elem ->> 'nominal_alokasi')::BIGINT, 0) <= 0
  ) THEN
    RAISE EXCEPTION 'INVALID_ALLOCATION_NOMINAL: Setiap nominal alokasi harus lebih dari 0.';
  END IF;

  INSERT INTO public.siar_transactions (
    id, idempotency_key, household_id, generus_id, kelompok_id, desa_id, periode_id,
    mt_username, mt_display_name, nominal, tanggal_transaksi, is_susulan, alasan_susulan,
    keterangan, deposit_status, status_record, created_by, updated_by
  ) VALUES (
    p_receipt_id,
    p_idempotency_key,
    p_household_id,
    p_generus_id,
    p_kelompok_id,
    p_desa_id,
    p_primary_periode_id,
    p_mt_username,
    COALESCE(p_mt_display_name, p_mt_username),
    p_nominal,
    COALESCE(p_tanggal_transaksi, (now() AT TIME ZONE 'Asia/Jakarta')::date),
    COALESCE(p_is_susulan, false),
    COALESCE(p_alasan_susulan, ''),
    COALESCE(p_keterangan, ''),
    'TERKUMPUL_MT',
    'ACTIVE',
    p_mt_username,
    p_mt_username
  )
  RETURNING * INTO v_created;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_allocations) LOOP
    INSERT INTO public.siar_allocations (
      id, receipt_id, household_id, kelompok_id, desa_id, periode_id,
      nominal_alokasi, catatan, created_by
    ) VALUES (
      v_item ->> 'id',
      v_created.id,
      p_household_id,
      p_kelompok_id,
      p_desa_id,
      v_item ->> 'periode_id',
      (v_item ->> 'nominal_alokasi')::BIGINT,
      COALESCE(v_item ->> 'catatan', ''),
      p_mt_username
    );
  END LOOP;

  INSERT INTO public.siar_kas_audit_logs (
    entity_type, entity_id, action, actor_username, actor_role,
    kelompok_id, desa_id, reason, after_snapshot
  ) VALUES (
    'SIAR_TX', v_created.id, 'CREATE_SIAR_RECEIPT_ALLOCATIONS',
    p_mt_username, COALESCE(p_actor_role, 'Pengajar'),
    p_kelompok_id, p_desa_id,
    COALESCE(NULLIF(p_keterangan, ''), 'Penerimaan Siar-Siar beserta alokasi'),
    jsonb_build_object('receipt', to_jsonb(v_created), 'allocations', p_allocations)
  );

  RETURN jsonb_build_object(
    'deduplicated', false,
    'receipt', to_jsonb(v_created)
  );
END;
$$;

-- Upgrade `rpc_verify_siar_setoran` untuk mendukung baik SIAR_SIAR maupun DANA_PPG
CREATE OR REPLACE FUNCTION public.rpc_verify_siar_setoran(
  p_setoran_id TEXT,
  p_kas_id TEXT,
  p_kode_kas TEXT,
  p_nominal_fisik BIGINT,
  p_alasan_selisih TEXT,
  p_catatan_bendahara TEXT,
  p_bendahara_username TEXT,
  p_bendahara_role TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_setoran public.siar_setoran;
  v_fisik BIGINT;
  v_selisih BIGINT;
  v_kas_row public.kas_ppg_transactions;
  v_updated_setoran public.siar_setoran;
  v_kategori TEXT;
  v_sumber TEXT;
BEGIN
  IF COALESCE(p_bendahara_role, '') NOT IN ('bendahara_daerah', 'Bendahara Daerah', 'Admin Kelompok', 'Super Admin', 'Superadmin') THEN
    RAISE EXCEPTION 'FORBIDDEN_ROLE: Peran % tidak diizinkan memverifikasi penyetoran ke Kas PPG.', p_bendahara_role;
  END IF;

  SELECT * INTO v_setoran
  FROM public.siar_setoran
  WHERE id = p_setoran_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SETORAN_NOT_FOUND: Data pengajuan penyetoran tidak ditemukan.';
  END IF;

  IF v_setoran.status <> 'DIAJUKAN' THEN
    RAISE EXCEPTION 'SETORAN_ALREADY_PROCESSED: Penyetoran % berstatus % dan tidak dapat diverifikasi ulang.', v_setoran.kode_setoran, v_setoran.status;
  END IF;

  v_fisik := COALESCE(p_nominal_fisik, v_setoran.nominal_sistem);
  IF v_fisik <= 0 THEN
    RAISE EXCEPTION 'INVALID_PHYSICAL_NOMINAL: Nominal fisik yang diterima bendahara harus lebih dari 0.';
  END IF;

  v_selisih := v_fisik - v_setoran.nominal_sistem;
  IF v_selisih <> 0 AND length(btrim(COALESCE(p_alasan_selisih, ''))) < 3 THEN
    RAISE EXCEPTION 'DIFF_REASON_REQUIRED: Nominal fisik berbeda dengan catatan aplikasi; wajib mengisi alasan selisih.';
  END IF;

  IF COALESCE(v_setoran.jenis_pendanaan, 'SIAR_SIAR') = 'DANA_PPG' THEN
    v_kategori := 'Pemasukan Dana PPG';
    v_sumber := 'DANA_PPG';
  ELSE
    v_kategori := 'Pemasukan Siar-Siar';
    v_sumber := 'SIAR_SIAR';
  END IF;

  INSERT INTO public.kas_ppg_transactions (
    id, kode_transaksi, idempotency_key, kelompok_id, desa_id,
    tipe, kategori, nominal, tanggal_transaksi, periode_id, setoran_id,
    sumber_modul, mt_username, bendahara_username, uraian, metode, status,
    created_by, updated_by
  ) VALUES (
    p_kas_id,
    p_kode_kas,
    'kas-from-setoran:' || v_setoran.id,
    v_setoran.kelompok_id,
    v_setoran.desa_id,
    'PEMASUKAN',
    v_kategori,
    v_fisik,
    (now() AT TIME ZONE 'Asia/Jakarta')::date,
    v_setoran.periode_id,
    v_setoran.id,
    v_sumber,
    v_setoran.mt_username,
    p_bendahara_username,
    'Penyetoran ' || COALESCE(v_setoran.jenis_pendanaan, 'SIAR_SIAR') || ' ' || v_setoran.kode_setoran || ' (MT: ' || v_setoran.mt_username || ')',
    'Tunai',
    'TERVERIFIKASI',
    p_bendahara_username,
    p_bendahara_username
  )
  RETURNING * INTO v_kas_row;

  UPDATE public.siar_setoran
  SET status = 'DIVERIFIKASI',
      nominal_fisik = v_fisik,
      selisih_nominal = v_selisih,
      alasan_selisih = COALESCE(p_alasan_selisih, ''),
      catatan_bendahara = COALESCE(p_catatan_bendahara, ''),
      verified_by = p_bendahara_username,
      verified_by_role = p_bendahara_role,
      verified_at = timezone('utc'::text, now()),
      kas_transaction_id = v_kas_row.id,
      updated_at = timezone('utc'::text, now())
  WHERE id = v_setoran.id
  RETURNING * INTO v_updated_setoran;

  UPDATE public.siar_transactions
  SET deposit_status = 'DITERIMA_KAS',
      updated_by = p_bendahara_username,
      updated_at = timezone('utc'::text, now())
  WHERE setoran_id = v_setoran.id
    AND status_record = 'ACTIVE';

  UPDATE public.dana_ppg_transactions
  SET deposit_status = 'DITERIMA_KAS',
      updated_by = p_bendahara_username,
      updated_at = timezone('utc'::text, now())
  WHERE setoran_id = v_setoran.id
    AND status_record = 'ACTIVE';

  INSERT INTO public.siar_kas_audit_logs (
    entity_type, entity_id, action, actor_username, actor_role,
    kelompok_id, desa_id, reason, before_snapshot, after_snapshot
  ) VALUES (
    'SIAR_SETORAN', v_updated_setoran.id, 'VERIFY_SETORAN_TO_KAS',
    p_bendahara_username, p_bendahara_role,
    v_setoran.kelompok_id, v_setoran.desa_id,
    COALESCE(NULLIF(p_alasan_selisih, ''), NULLIF(p_catatan_bendahara, ''), 'Verifikasi resmi Bendahara'),
    to_jsonb(v_setoran),
    jsonb_build_object('setoran', to_jsonb(v_updated_setoran), 'kas', to_jsonb(v_kas_row))
  );

  RETURN jsonb_build_object(
    'setoran', to_jsonb(v_updated_setoran),
    'kas', to_jsonb(v_kas_row)
  );
END;
$$;

-- 7. HARDENED RLS (GUNAKAN `current_trusted_role()` YANG HANYA MEMBACA `app_metadata` / `app_user_accounts`)
ALTER TABLE public.households ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.household_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.household_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.siar_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dana_ppg_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dana_ppg_kunjungan ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dana_ppg_transactions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.households, public.household_members, public.household_history,
  public.siar_allocations, public.dana_ppg_periods, public.dana_ppg_kunjungan,
  public.dana_ppg_transactions FROM anon;

GRANT ALL ON public.households, public.household_members, public.household_history,
  public.siar_allocations, public.dana_ppg_periods, public.dana_ppg_kunjungan,
  public.dana_ppg_transactions TO service_role;

DO $$
BEGIN
  -- Households: read scoped; write ONLY Admin Kelompok in own kelompok (blocking Desa/Daerah/Dana PPG/Bendahara)
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'households_scoped_read' AND tablename = 'households') THEN
    CREATE POLICY "households_scoped_read" ON public.households
      FOR SELECT TO authenticated USING (
        public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah', 'bendahara_daerah', 'admin_dana_ppg')
        OR (public.current_trusted_role() IN ('Admin Desa', 'Pengurus Desa') AND desa_id = (auth.jwt() ->> 'desa_id'))
        OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'households_kelompok_write' AND tablename = 'households') THEN
    CREATE POLICY "households_kelompok_write" ON public.households
      FOR ALL TO authenticated USING (
        (public.current_trusted_role() IN ('Admin Kelompok', 'Pengurus Kelompok') AND kelompok_id = (auth.jwt() ->> 'kelompok_id'))
      ) WITH CHECK (
        (public.current_trusted_role() IN ('Admin Kelompok', 'Pengurus Kelompok') AND kelompok_id = (auth.jwt() ->> 'kelompok_id'))
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'household_members_scoped_read' AND tablename = 'household_members') THEN
    CREATE POLICY "household_members_scoped_read" ON public.household_members
      FOR SELECT TO authenticated USING (
        EXISTS (SELECT 1 FROM public.households h WHERE h.id = household_id)
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'household_members_kelompok_write' AND tablename = 'household_members') THEN
    CREATE POLICY "household_members_kelompok_write" ON public.household_members
      FOR ALL TO authenticated USING (
        public.current_trusted_role() IN ('Admin Kelompok', 'Pengurus Kelompok')
        AND EXISTS (
          SELECT 1 FROM public.households h
          WHERE h.id = household_id AND h.kelompok_id = (auth.jwt() ->> 'kelompok_id')
        )
      ) WITH CHECK (
        public.current_trusted_role() IN ('Admin Kelompok', 'Pengurus Kelompok')
        AND EXISTS (
          SELECT 1 FROM public.households h
          WHERE h.id = household_id AND h.kelompok_id = (auth.jwt() ->> 'kelompok_id')
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'household_history_scoped_read' AND tablename = 'household_history') THEN
    CREATE POLICY "household_history_scoped_read" ON public.household_history
      FOR SELECT TO authenticated USING (
        EXISTS (SELECT 1 FROM public.households h WHERE h.id = household_id)
      );
  END IF;

  -- Siar Allocations: read scoped; write ONLY Admin Kelompok / Pengajar / Super Admin
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'siar_allocations_scoped_read' AND tablename = 'siar_allocations') THEN
    CREATE POLICY "siar_allocations_scoped_read" ON public.siar_allocations
      FOR SELECT TO authenticated USING (
        public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah', 'bendahara_daerah')
        OR (public.current_trusted_role() IN ('Admin Desa', 'Pengurus Desa') AND desa_id = (auth.jwt() ->> 'desa_id'))
        OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
      );
  END IF;

  -- Dana PPG Periods: readable by authenticated; write ONLY Super Admin or `admin_dana_ppg`
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'dana_ppg_periods_auth_read' AND tablename = 'dana_ppg_periods') THEN
    CREATE POLICY "dana_ppg_periods_auth_read" ON public.dana_ppg_periods
      FOR SELECT TO authenticated USING (true);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'dana_ppg_periods_admin_write' AND tablename = 'dana_ppg_periods') THEN
    CREATE POLICY "dana_ppg_periods_admin_write" ON public.dana_ppg_periods
      FOR ALL TO authenticated USING (
        public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'admin_dana_ppg')
      ) WITH CHECK (
        public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'admin_dana_ppg')
      );
  END IF;

  -- Dana PPG Kunjungan & Transaksi: read scoped (includes bendahara_daerah & admin_dana_ppg); write ONLY MT/Kelompok/SuperAdmin
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'dana_ppg_kunjungan_scoped_read' AND tablename = 'dana_ppg_kunjungan') THEN
    CREATE POLICY "dana_ppg_kunjungan_scoped_read" ON public.dana_ppg_kunjungan
      FOR SELECT TO authenticated USING (
        public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah', 'bendahara_daerah', 'admin_dana_ppg')
        OR (public.current_trusted_role() IN ('Admin Desa', 'Pengurus Desa') AND desa_id = (auth.jwt() ->> 'desa_id'))
        OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'dana_ppg_tx_scoped_read' AND tablename = 'dana_ppg_transactions') THEN
    CREATE POLICY "dana_ppg_tx_scoped_read" ON public.dana_ppg_transactions
      FOR SELECT TO authenticated USING (
        public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah', 'bendahara_daerah', 'admin_dana_ppg')
        OR (public.current_trusted_role() IN ('Admin Desa', 'Pengurus Desa') AND desa_id = (auth.jwt() ->> 'desa_id'))
        OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
      );
  END IF;
END $$;
