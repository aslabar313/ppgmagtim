-- ============================================================================
-- MIGRATION: 2026-12-07 INTEGRASI DATABASE JAMAAH, SIAR-SIAR & KAS PPG
-- PPG MAGETAN TIMUR CENTER (ppgmagtim-354)
-- Strictly additive & idempotent (zero destructive drops on existing modules).
-- ============================================================================

-- 1. PERIODE PENGUMPULAN MINGGUAN SIAR-SIAR (RUTIN HARI SABTU)
CREATE TABLE IF NOT EXISTS public.siar_periods (
  id TEXT PRIMARY KEY,
  kode_periode TEXT NOT NULL UNIQUE,
  nama_periode TEXT NOT NULL,
  tanggal_sabtu DATE NOT NULL,
  bulan INT NOT NULL CHECK (bulan BETWEEN 1 AND 12),
  tahun INT NOT NULL CHECK (tahun >= 2024 AND tahun <= 2100),
  minggu_ke INT NOT NULL CHECK (minggu_ke BETWEEN 1 AND 5),
  is_closed BOOLEAN NOT NULL DEFAULT false,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_siar_periods_lookup
  ON public.siar_periods (tahun DESC, bulan DESC, tanggal_sabtu DESC);

-- 2. STATUS KUNJUNGAN LAPANGAN MT (TERPISAH DARI TRANSAKSI UANG)
CREATE TABLE IF NOT EXISTS public.siar_kunjungan_status (
  id TEXT PRIMARY KEY,
  periode_id TEXT NOT NULL REFERENCES public.siar_periods(id) ON DELETE RESTRICT,
  generus_id TEXT NOT NULL REFERENCES public.generus(id) ON DELETE RESTRICT,
  kelompok_id TEXT NOT NULL REFERENCES public.tpq_kelompok(id) ON DELETE RESTRICT,
  desa_id TEXT NOT NULL REFERENCES public.desa_internal(id) ON DELETE RESTRICT,
  mt_username TEXT NOT NULL,
  status_kunjungan TEXT NOT NULL CHECK (
    status_kunjungan IN (
      'BELUM_DIKUNJUNGI',
      'DIKUNJUNGI_MEMBERI',
      'DIKUNJUNGI_TIDAK_MEMBERI',
      'TIDAK_DI_RUMAH',
      'DITUNDA'
    )
  ),
  tanggal_kunjungan DATE NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Jakarta')::date,
  catatan TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (generus_id, periode_id)
);

CREATE INDEX IF NOT EXISTS idx_siar_kunjungan_klp_per
  ON public.siar_kunjungan_status (kelompok_id, periode_id);
CREATE INDEX IF NOT EXISTS idx_siar_kunjungan_desa_per
  ON public.siar_kunjungan_status (desa_id, periode_id);

-- 3. PENGAJUAN PENYETORAN DANA MT KE BENDAHARA KELOMPOK
CREATE TABLE IF NOT EXISTS public.siar_setoran (
  id TEXT PRIMARY KEY,
  kode_setoran TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  kelompok_id TEXT NOT NULL REFERENCES public.tpq_kelompok(id) ON DELETE RESTRICT,
  desa_id TEXT NOT NULL REFERENCES public.desa_internal(id) ON DELETE RESTRICT,
  periode_id TEXT REFERENCES public.siar_periods(id) ON DELETE SET NULL,
  mt_username TEXT NOT NULL,
  tanggal_pengajuan DATE NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Jakarta')::date,
  jumlah_transaksi INT NOT NULL CHECK (jumlah_transaksi > 0),
  nominal_sistem BIGINT NOT NULL CHECK (nominal_sistem > 0),
  nominal_fisik BIGINT CHECK (nominal_fisik >= 0),
  selisih_nominal BIGINT NOT NULL DEFAULT 0,
  alasan_selisih TEXT NOT NULL DEFAULT '',
  catatan_mt TEXT NOT NULL DEFAULT '',
  catatan_bendahara TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'DIAJUKAN' CHECK (
    status IN ('DIAJUKAN', 'DIVERIFIKASI', 'DITOLAK', 'DIBATALKAN')
  ),
  submitted_by TEXT NOT NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  verified_by TEXT,
  verified_by_role TEXT,
  verified_at TIMESTAMPTZ,
  kas_transaction_id TEXT,
  cancelled_by TEXT,
  cancelled_at TIMESTAMPTZ,
  cancel_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT chk_siar_setoran_diff_reason CHECK (
    selisih_nominal = 0 OR length(btrim(alasan_selisih)) >= 3
  )
);

CREATE INDEX IF NOT EXISTS idx_siar_setoran_scope_status
  ON public.siar_setoran (kelompok_id, status, tanggal_pengajuan DESC);
CREATE INDEX IF NOT EXISTS idx_siar_setoran_desa_status
  ON public.siar_setoran (desa_id, status, tanggal_pengajuan DESC);
CREATE INDEX IF NOT EXISTS idx_siar_setoran_mt
  ON public.siar_setoran (mt_username, status, created_at DESC);

-- 4. TRANSAKSI SIAR-SIAR PER JAMA'AH (FK -> generus.id SINGLE SOURCE OF TRUTH)
CREATE TABLE IF NOT EXISTS public.siar_transactions (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  generus_id TEXT NOT NULL REFERENCES public.generus(id) ON DELETE RESTRICT,
  kelompok_id TEXT NOT NULL REFERENCES public.tpq_kelompok(id) ON DELETE RESTRICT,
  desa_id TEXT NOT NULL REFERENCES public.desa_internal(id) ON DELETE RESTRICT,
  periode_id TEXT NOT NULL REFERENCES public.siar_periods(id) ON DELETE RESTRICT,
  mt_username TEXT NOT NULL,
  mt_display_name TEXT NOT NULL DEFAULT '',
  nominal BIGINT NOT NULL CHECK (nominal > 0),
  tanggal_transaksi DATE NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Jakarta')::date,
  waktu_transaksi TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  is_susulan BOOLEAN NOT NULL DEFAULT false,
  alasan_susulan TEXT NOT NULL DEFAULT '',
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
  reversal_of_id TEXT REFERENCES public.siar_transactions(id) ON DELETE RESTRICT,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT chk_siar_tx_susulan_reason CHECK (
    NOT is_susulan OR length(btrim(alasan_susulan)) >= 3
  )
);

-- Mencegah pencatatan ganda pada periode Sabtu reguler yang sama untuk jamaah yang sama
CREATE UNIQUE INDEX IF NOT EXISTS uq_siar_tx_active_regular_period
  ON public.siar_transactions (generus_id, periode_id)
  WHERE status_record = 'ACTIVE' AND is_susulan = false;

CREATE INDEX IF NOT EXISTS idx_siar_tx_klp_per_status
  ON public.siar_transactions (kelompok_id, periode_id, deposit_status, status_record);
CREATE INDEX IF NOT EXISTS idx_siar_tx_desa_per
  ON public.siar_transactions (desa_id, periode_id, status_record);
CREATE INDEX IF NOT EXISTS idx_siar_tx_mt_deposit
  ON public.siar_transactions (mt_username, deposit_status, status_record);
CREATE INDEX IF NOT EXISTS idx_siar_tx_generus_history
  ON public.siar_transactions (generus_id, waktu_transaksi DESC);
CREATE INDEX IF NOT EXISTS idx_siar_tx_setoran
  ON public.siar_transactions (setoran_id) WHERE setoran_id IS NOT NULL;

-- 5. BUKU BESAR KAS PPG RESMI (TERVERIFIKASI SAJA; DANA MT BELUM DISETOR TIDAK MASUK SINI)
CREATE TABLE IF NOT EXISTS public.kas_ppg_transactions (
  id TEXT PRIMARY KEY,
  kode_transaksi TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  kelompok_id TEXT NOT NULL REFERENCES public.tpq_kelompok(id) ON DELETE RESTRICT,
  desa_id TEXT NOT NULL REFERENCES public.desa_internal(id) ON DELETE RESTRICT,
  tipe TEXT NOT NULL CHECK (tipe IN ('PEMASUKAN', 'PENGELUARAN')),
  kategori TEXT NOT NULL CHECK (
    kategori IN (
      'Pemasukan Siar-Siar',
      'Pemasukan lainnya',
      'Pengeluaran kelompok',
      'Koreksi / Reversal Kas'
    )
  ),
  nominal BIGINT NOT NULL CHECK (nominal > 0),
  tanggal_transaksi DATE NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Jakarta')::date,
  periode_id TEXT REFERENCES public.siar_periods(id) ON DELETE SET NULL,
  setoran_id TEXT UNIQUE REFERENCES public.siar_setoran(id) ON DELETE RESTRICT,
  sumber_modul TEXT NOT NULL DEFAULT 'KAS_MANUAL' CHECK (
    sumber_modul IN ('SIAR_SIAR', 'KAS_MANUAL', 'REVERSAL')
  ),
  mt_username TEXT,
  bendahara_username TEXT NOT NULL,
  uraian TEXT NOT NULL,
  metode TEXT NOT NULL DEFAULT 'Tunai',
  status TEXT NOT NULL DEFAULT 'TERVERIFIKASI' CHECK (
    status IN ('TERVERIFIKASI', 'REVERSED')
  ),
  reversal_of_id TEXT REFERENCES public.kas_ppg_transactions(id) ON DELETE RESTRICT,
  reversed_by TEXT,
  reversed_at TIMESTAMPTZ,
  reversal_reason TEXT,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_kas_ppg_klp_status_tgl
  ON public.kas_ppg_transactions (kelompok_id, status, tanggal_transaksi DESC);
CREATE INDEX IF NOT EXISTS idx_kas_ppg_desa_status_tgl
  ON public.kas_ppg_transactions (desa_id, status, tanggal_transaksi DESC);
CREATE INDEX IF NOT EXISTS idx_kas_ppg_kategori
  ON public.kas_ppg_transactions (kategori, status, tanggal_transaksi DESC);

-- 6. REKAP DANA PPG BULANAN PERSISTEN (KOMPATIBILITAS FITUR LAMA TAB 1 DANA PPG)
CREATE TABLE IF NOT EXISTS public.dana_ppg_records (
  id TEXT PRIMARY KEY,
  kelompok_id TEXT NOT NULL REFERENCES public.tpq_kelompok(id) ON DELETE RESTRICT,
  desa_id TEXT NOT NULL REFERENCES public.desa_internal(id) ON DELETE RESTRICT,
  tahun INT NOT NULL DEFAULT 2026,
  bulanan JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (kelompok_id, tahun)
);

-- 7. AUDIT TRAIL KHUSUS KEUANGAN (APPEND-ONLY)
CREATE TABLE IF NOT EXISTS public.siar_kas_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type TEXT NOT NULL CHECK (
    entity_type IN ('SIAR_TX', 'SIAR_KUNJUNGAN', 'SIAR_SETORAN', 'KAS_PPG', 'DANA_PPG')
  ),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  actor_username TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  kelompok_id TEXT,
  desa_id TEXT,
  reason TEXT NOT NULL DEFAULT '',
  before_snapshot JSONB,
  after_snapshot JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_siar_kas_audit_entity
  ON public.siar_kas_audit_logs (entity_type, entity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_siar_kas_audit_scope
  ON public.siar_kas_audit_logs (kelompok_id, desa_id, created_at DESC);

-- 8. ATOMIC DATABASE FUNCTIONS / RPCS (PREVENT RACE CONDITIONS & DOUBLE POSTING)
CREATE OR REPLACE FUNCTION public.rpc_create_siar_setoran(
  p_setoran_id TEXT,
  p_kode_setoran TEXT,
  p_idempotency_key TEXT,
  p_kelompok_id TEXT,
  p_desa_id TEXT,
  p_periode_id TEXT,
  p_mt_username TEXT,
  p_tanggal_pengajuan DATE,
  p_tx_ids TEXT[],
  p_catatan_mt TEXT,
  p_submitted_by TEXT,
  p_actor_role TEXT
)
RETURNS public.siar_setoran
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing public.siar_setoran;
  v_tx_count INT;
  v_sum_nominal BIGINT;
  v_created public.siar_setoran;
BEGIN
  -- Idempotency return if already created
  SELECT * INTO v_existing
  FROM public.siar_setoran
  WHERE idempotency_key = p_idempotency_key;
  IF FOUND THEN
    RETURN v_existing;
  END IF;

  IF p_tx_ids IS NULL OR array_length(p_tx_ids, 1) IS NULL OR array_length(p_tx_ids, 1) = 0 THEN
    RAISE EXCEPTION 'TX_IDS_EMPTY: Pilih minimal satu transaksi Siar-Siar untuk disetorkan.';
  END IF;

  -- Lock eligible transactions FOR UPDATE to prevent double deposit submission
  PERFORM 1
  FROM public.siar_transactions
  WHERE id = ANY(p_tx_ids)
  FOR UPDATE;

  SELECT COUNT(*)::INT, COALESCE(SUM(nominal), 0)::BIGINT
  INTO v_tx_count, v_sum_nominal
  FROM public.siar_transactions
  WHERE id = ANY(p_tx_ids)
    AND kelompok_id = p_kelompok_id
    AND status_record = 'ACTIVE'
    AND deposit_status = 'TERKUMPUL_MT';

  IF v_tx_count <> array_length(p_tx_ids, 1) OR v_sum_nominal <= 0 THEN
    RAISE EXCEPTION 'INVALID_DEPOSIT_TRANSACTIONS: Sebagian transaksi sudah diajukan/diverifikasi, bukan milik kelompok ini, atau sudah dibatalkan.';
  END IF;

  INSERT INTO public.siar_setoran (
    id, kode_setoran, idempotency_key, kelompok_id, desa_id, periode_id,
    mt_username, tanggal_pengajuan, jumlah_transaksi, nominal_sistem,
    catatan_mt, status, submitted_by
  ) VALUES (
    p_setoran_id, p_kode_setoran, p_idempotency_key, p_kelompok_id, p_desa_id, p_periode_id,
    p_mt_username, COALESCE(p_tanggal_pengajuan, (now() AT TIME ZONE 'Asia/Jakarta')::date),
    v_tx_count, v_sum_nominal, COALESCE(p_catatan_mt, ''), 'DIAJUKAN', p_submitted_by
  )
  RETURNING * INTO v_created;

  UPDATE public.siar_transactions
  SET deposit_status = 'DIAJUKAN_SETORAN',
      setoran_id = v_created.id,
      updated_by = p_submitted_by,
      updated_at = timezone('utc'::text, now())
  WHERE id = ANY(p_tx_ids)
    AND deposit_status = 'TERKUMPUL_MT'
    AND status_record = 'ACTIVE';

  INSERT INTO public.siar_kas_audit_logs (
    entity_type, entity_id, action, actor_username, actor_role, kelompok_id, desa_id,
    reason, after_snapshot
  ) VALUES (
    'SIAR_SETORAN', v_created.id, 'SUBMIT_SETORAN', p_submitted_by, p_actor_role,
    p_kelompok_id, p_desa_id, COALESCE(p_catatan_mt, ''), to_jsonb(v_created)
  );

  RETURN v_created;
END;
$$;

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
BEGIN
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
    'Pemasukan Siar-Siar',
    v_fisik,
    (now() AT TIME ZONE 'Asia/Jakarta')::date,
    v_setoran.periode_id,
    v_setoran.id,
    'SIAR_SIAR',
    v_setoran.mt_username,
    p_bendahara_username,
    'Penyetoran Siar-Siar ' || v_setoran.kode_setoran || ' (MT: ' || v_setoran.mt_username || ')',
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

  INSERT INTO public.siar_kas_audit_logs (
    entity_type, entity_id, action, actor_username, actor_role,
    kelompok_id, desa_id, reason, before_snapshot, after_snapshot
  ) VALUES (
    'SIAR_SETORAN', v_updated_setoran.id, 'VERIFY_SETORAN_TO_KAS',
    p_bendahara_username, p_bendahara_role,
    v_setoran.kelompok_id, v_setoran.desa_id,
    COALESCE(p_alasan_selisih, p_catatan_bendahara, ''),
    to_jsonb(v_setoran),
    jsonb_build_object('setoran', to_jsonb(v_updated_setoran), 'kas', to_jsonb(v_kas_row))
  );

  RETURN jsonb_build_object(
    'setoran', to_jsonb(v_updated_setoran),
    'kas', to_jsonb(v_kas_row)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_reject_siar_setoran(
  p_setoran_id TEXT,
  p_reason TEXT,
  p_actor_username TEXT,
  p_actor_role TEXT
)
RETURNS public.siar_setoran
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_setoran public.siar_setoran;
  v_updated public.siar_setoran;
BEGIN
  IF length(btrim(COALESCE(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'REJECT_REASON_REQUIRED: Alasan penolakan atau pembatalan setoran wajib diisi.';
  END IF;

  SELECT * INTO v_setoran
  FROM public.siar_setoran
  WHERE id = p_setoran_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SETORAN_NOT_FOUND';
  END IF;

  IF v_setoran.status <> 'DIAJUKAN' THEN
    RAISE EXCEPTION 'SETORAN_CANNOT_REJECT: Hanya setoran berstatus DIAJUKAN yang dapat ditolak/dibatalkan.';
  END IF;

  UPDATE public.siar_setoran
  SET status = 'DITOLAK',
      catatan_bendahara = p_reason,
      cancelled_by = p_actor_username,
      cancelled_at = timezone('utc'::text, now()),
      cancel_reason = p_reason,
      updated_at = timezone('utc'::text, now())
  WHERE id = v_setoran.id
  RETURNING * INTO v_updated;

  UPDATE public.siar_transactions
  SET deposit_status = 'TERKUMPUL_MT',
      setoran_id = NULL,
      updated_by = p_actor_username,
      updated_at = timezone('utc'::text, now())
  WHERE setoran_id = v_setoran.id
    AND status_record = 'ACTIVE';

  INSERT INTO public.siar_kas_audit_logs (
    entity_type, entity_id, action, actor_username, actor_role,
    kelompok_id, desa_id, reason, before_snapshot, after_snapshot
  ) VALUES (
    'SIAR_SETORAN', v_updated.id, 'REJECT_SETORAN',
    p_actor_username, p_actor_role,
    v_setoran.kelompok_id, v_setoran.desa_id, p_reason,
    to_jsonb(v_setoran), to_jsonb(v_updated)
  );

  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_reverse_kas_transaction(
  p_kas_id TEXT,
  p_reason TEXT,
  p_actor_username TEXT,
  p_actor_role TEXT
)
RETURNS public.kas_ppg_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_kas public.kas_ppg_transactions;
  v_updated public.kas_ppg_transactions;
  v_ts TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF length(btrim(COALESCE(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'REVERSAL_REASON_REQUIRED: Alasan reversal wajib diisi minimal 3 karakter.';
  END IF;

  SELECT * INTO v_kas
  FROM public.kas_ppg_transactions
  WHERE id = p_kas_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'KAS_NOT_FOUND: Transaksi Kas PPG tidak ditemukan.';
  END IF;

  IF v_kas.status = 'REVERSED' THEN
    RAISE EXCEPTION 'KAS_ALREADY_REVERSED: Transaksi Kas sudah berstatus REVERSED.';
  END IF;

  UPDATE public.kas_ppg_transactions
  SET status = 'REVERSED',
      reversed_by = p_actor_username,
      reversed_at = v_ts,
      reversal_reason = p_reason,
      updated_by = p_actor_username,
      updated_at = v_ts
  WHERE id = v_kas.id
  RETURNING * INTO v_updated;

  IF v_kas.setoran_id IS NOT NULL THEN
    UPDATE public.siar_setoran
    SET status = 'DIBATALKAN',
        cancelled_by = p_actor_username,
        cancelled_at = v_ts,
        cancel_reason = 'Reversal Kas (' || v_kas.kode_transaksi || '): ' || p_reason,
        updated_at = v_ts
    WHERE id = v_kas.setoran_id;

    UPDATE public.siar_transactions
    SET deposit_status = 'TERKUMPUL_MT',
        setoran_id = NULL,
        updated_by = p_actor_username,
        updated_at = v_ts
    WHERE setoran_id = v_kas.setoran_id
      AND status_record = 'ACTIVE';
  END IF;

  INSERT INTO public.siar_kas_audit_logs (
    entity_type, entity_id, action, actor_username, actor_role,
    kelompok_id, desa_id, reason, before_snapshot, after_snapshot
  ) VALUES (
    'KAS_PPG', v_updated.id, 'REVERSE_KAS_TRANSACTION',
    p_actor_username, p_actor_role,
    v_kas.kelompok_id, v_kas.desa_id, p_reason,
    to_jsonb(v_kas), to_jsonb(v_updated)
  );

  RETURN v_updated;
END;
$$;

-- 9. ROW LEVEL SECURITY (RLS) & GRANTS
ALTER TABLE public.siar_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.siar_kunjungan_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.siar_setoran ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.siar_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kas_ppg_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dana_ppg_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.siar_kas_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.siar_periods, public.siar_kunjungan_status, public.siar_setoran,
  public.siar_transactions, public.kas_ppg_transactions, public.dana_ppg_records,
  public.siar_kas_audit_logs FROM anon;

GRANT ALL ON public.siar_periods, public.siar_kunjungan_status, public.siar_setoran,
  public.siar_transactions, public.kas_ppg_transactions, public.dana_ppg_records,
  public.siar_kas_audit_logs TO service_role;

DO $$
BEGIN
  -- siar_periods: readable by authenticated non-anonymous users
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'siar_periods_auth_read' AND tablename = 'siar_periods') THEN
    CREATE POLICY "siar_periods_auth_read" ON public.siar_periods
      FOR SELECT TO authenticated USING (true);
  END IF;

  -- Scoped read helper replicated consistently across financial tables
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'siar_kunjungan_scoped_read' AND tablename = 'siar_kunjungan_status') THEN
    CREATE POLICY "siar_kunjungan_scoped_read" ON public.siar_kunjungan_status
      FOR SELECT TO authenticated USING (
        (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
        OR (
          (auth.jwt() ->> 'role') IN ('Admin Desa', 'Pengurus Desa')
          AND desa_id = (auth.jwt() ->> 'desa_id')
        )
        OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'siar_kunjungan_scoped_write' AND tablename = 'siar_kunjungan_status') THEN
    CREATE POLICY "siar_kunjungan_scoped_write" ON public.siar_kunjungan_status
      FOR ALL TO authenticated USING (
        (auth.jwt() ->> 'role') <> 'Viewer'
        AND (
          (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin')
          OR (
            (auth.jwt() ->> 'role') IN ('Admin Kelompok', 'Pengajar')
            AND kelompok_id = (auth.jwt() ->> 'kelompok_id')
          )
        )
      ) WITH CHECK (
        (auth.jwt() ->> 'role') <> 'Viewer'
        AND (
          (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin')
          OR (
            (auth.jwt() ->> 'role') IN ('Admin Kelompok', 'Pengajar')
            AND kelompok_id = (auth.jwt() ->> 'kelompok_id')
          )
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'siar_tx_scoped_read' AND tablename = 'siar_transactions') THEN
    CREATE POLICY "siar_tx_scoped_read" ON public.siar_transactions
      FOR SELECT TO authenticated USING (
        (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
        OR (
          (auth.jwt() ->> 'role') IN ('Admin Desa', 'Pengurus Desa')
          AND desa_id = (auth.jwt() ->> 'desa_id')
        )
        OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'siar_tx_scoped_insert' AND tablename = 'siar_transactions') THEN
    CREATE POLICY "siar_tx_scoped_insert" ON public.siar_transactions
      FOR INSERT TO authenticated WITH CHECK (
        (auth.jwt() ->> 'role') <> 'Viewer'
        AND (
          (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin')
          OR (
            (auth.jwt() ->> 'role') IN ('Admin Kelompok', 'Pengajar')
            AND kelompok_id = (auth.jwt() ->> 'kelompok_id')
          )
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'siar_setoran_scoped_read' AND tablename = 'siar_setoran') THEN
    CREATE POLICY "siar_setoran_scoped_read" ON public.siar_setoran
      FOR SELECT TO authenticated USING (
        (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
        OR (
          (auth.jwt() ->> 'role') IN ('Admin Desa', 'Pengurus Desa')
          AND desa_id = (auth.jwt() ->> 'desa_id')
        )
        OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'kas_ppg_scoped_read' AND tablename = 'kas_ppg_transactions') THEN
    CREATE POLICY "kas_ppg_scoped_read" ON public.kas_ppg_transactions
      FOR SELECT TO authenticated USING (
        (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
        OR (
          (auth.jwt() ->> 'role') IN ('Admin Desa', 'Pengurus Desa')
          AND desa_id = (auth.jwt() ->> 'desa_id')
        )
        OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'kas_ppg_bendahara_insert' AND tablename = 'kas_ppg_transactions') THEN
    CREATE POLICY "kas_ppg_bendahara_insert" ON public.kas_ppg_transactions
      FOR INSERT TO authenticated WITH CHECK (
        (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin')
        OR (
          (auth.jwt() ->> 'role') = 'Admin Kelompok'
          AND kelompok_id = (auth.jwt() ->> 'kelompok_id')
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'dana_ppg_scoped_read' AND tablename = 'dana_ppg_records') THEN
    CREATE POLICY "dana_ppg_scoped_read" ON public.dana_ppg_records
      FOR SELECT TO authenticated USING (
        (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah', 'Viewer')
        OR (
          (auth.jwt() ->> 'role') IN ('Admin Desa', 'Pengurus Desa')
          AND desa_id = (auth.jwt() ->> 'desa_id')
        )
        OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'siar_kas_audit_scoped_read' AND tablename = 'siar_kas_audit_logs') THEN
    CREATE POLICY "siar_kas_audit_scoped_read" ON public.siar_kas_audit_logs
      FOR SELECT TO authenticated USING (
        (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
        OR (
          (auth.jwt() ->> 'role') IN ('Admin Desa', 'Pengurus Desa')
          AND desa_id = (auth.jwt() ->> 'desa_id')
        )
        OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
        OR actor_username = (auth.jwt() ->> 'username')
      );
  END IF;
END $$;
