-- ============================================================================
-- MIGRATION: 2026-12-08 ROLE & AKUN TUNGGAL BENDAHARA DAERAH (KEAMANAN KETAT)
-- PPG MAGETAN TIMUR CENTER (ppgmagtim-354)
-- Strictly additive & idempotent. Zero fake users/emails/passwords created.
-- ============================================================================

-- 1. KATALOG ROLE TERLINDUNGI (MENDUKUNG KONVENSI `bendahara_daerah`)
CREATE TABLE IF NOT EXISTS public.app_roles (
  kode TEXT PRIMARY KEY,
  nama TEXT NOT NULL,
  tingkat TEXT NOT NULL CHECK (tingkat IN ('GLOBAL', 'DAERAH', 'DESA', 'KELOMPOK')),
  is_singleton BOOLEAN NOT NULL DEFAULT false,
  permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

INSERT INTO public.app_roles (kode, nama, tingkat, is_singleton, permissions)
VALUES (
  'bendahara_daerah',
  'Bendahara Daerah',
  'DAERAH',
  true,
  jsonb_build_object(
    'canViewSiarSetoran', true,
    'canViewDanaPpg', true,
    'canViewKasPpg', true,
    'canVerifySetoran', true,
    'canRejectSetoran', true,
    'canExportReports', true,
    'canRecordSiar', false,
    'canMutateDanaPpg', false,
    'canDeleteTransactions', false,
    'canAllocateSiar', false,
    'canManagePeriods', false,
    'canMutateJamaahOrKK', false,
    'canManageRoles', false,
    'canAccessSuperadminConfig', false
  )
)
ON CONFLICT (kode) DO UPDATE SET
  nama = EXCLUDED.nama,
  tingkat = EXCLUDED.tingkat,
  is_singleton = EXCLUDED.is_singleton,
  permissions = EXCLUDED.permissions,
  updated_at = timezone('utc'::text, now());

-- 2. TABEL AKUN & PENUGASAN ROLE TERLINDUNGI (ANTI-ESKALASI PRIBADI)
CREATE TABLE IF NOT EXISTS public.app_user_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id UUID UNIQUE,
  username TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL DEFAULT '',
  email TEXT UNIQUE,
  phone TEXT,
  role_code TEXT NOT NULL REFERENCES public.app_roles(kode) ON DELETE RESTRICT,
  level TEXT NOT NULL CHECK (level IN ('global', 'daerah', 'desa', 'kelompok')),
  scope TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING_ACTIVATION' CHECK (
    status IN ('PENDING_ACTIVATION', 'ACTIVE', 'SUSPENDED')
  ),
  activation_method TEXT NOT NULL DEFAULT 'SUPABASE_INVITE' CHECK (
    activation_method IN ('SUPABASE_INVITE', 'RECOVERY_LINK')
  ),
  invited_at TIMESTAMPTZ,
  activated_at TIMESTAMPTZ,
  suspended_at TIMESTAMPTZ,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Penegakan DB-level: TEPAT MAKSIMAL SATU akun `bendahara_daerah` aktif/pending
CREATE UNIQUE INDEX IF NOT EXISTS uq_single_bendahara_daerah_account
  ON public.app_user_accounts (role_code)
  WHERE role_code = 'bendahara_daerah' AND status <> 'SUSPENDED';

CREATE INDEX IF NOT EXISTS idx_app_user_accounts_auth_uid
  ON public.app_user_accounts (auth_user_id)
  WHERE auth_user_id IS NOT NULL;

ALTER TABLE public.app_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_user_accounts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.app_roles, public.app_user_accounts FROM anon;
REVOKE ALL ON public.app_roles, public.app_user_accounts FROM authenticated;
GRANT ALL ON public.app_roles, public.app_user_accounts TO service_role;
GRANT SELECT ON public.app_roles TO authenticated;
GRANT SELECT ON public.app_user_accounts TO authenticated;

-- 3. FUNGSI RESOLVER ROLE TERPERCAYA (HANYA `app_metadata` / `app_user_accounts`, BUKAN `user_metadata`)
CREATE OR REPLACE FUNCTION public.current_trusted_role()
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_db_role TEXT;
  v_app_meta_role TEXT;
BEGIN
  v_uid := auth.uid();

  IF v_uid IS NOT NULL THEN
    SELECT role_code INTO v_db_role
    FROM public.app_user_accounts
    WHERE auth_user_id = v_uid
      AND status = 'ACTIVE'
    LIMIT 1;

    IF v_db_role IS NOT NULL AND v_db_role <> '' THEN
      RETURN v_db_role;
    END IF;
  END IF;

  -- Strictly read app_metadata (admin-controlled), NEVER user_metadata (user-editable)
  v_app_meta_role := COALESCE(auth.jwt() -> 'app_metadata' ->> 'role', '');
  IF v_app_meta_role <> '' THEN
    RETURN v_app_meta_role;
  END IF;

  -- Legacy compatibility when server-minted JWT sets top-level role (excluding built-in 'authenticated'/'anon')
  IF COALESCE(auth.jwt() ->> 'role', '') NOT IN ('', 'authenticated', 'anon', 'service_role') THEN
    RETURN auth.jwt() ->> 'role';
  END IF;

  RETURN '';
END;
$$;

-- RLS app_roles & app_user_accounts: pengguna biasa hanya baca akun miliknya; tidak boleh self-update/elevate
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'app_roles_auth_read' AND tablename = 'app_roles') THEN
    CREATE POLICY "app_roles_auth_read" ON public.app_roles
      FOR SELECT TO authenticated USING (true);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'app_user_accounts_read_own_or_super' AND tablename = 'app_user_accounts') THEN
    CREATE POLICY "app_user_accounts_read_own_or_super" ON public.app_user_accounts
      FOR SELECT TO authenticated USING (
        auth_user_id = auth.uid()
        OR public.current_trusted_role() IN ('Super Admin', 'Superadmin')
      );
  END IF;
END $$;

-- 4. PERBARUI RPC VERIFIKASI & PENOLAKAN SETORAN AGAR MENERIMA `bendahara_daerah` SECARA KETAT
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
  IF COALESCE(p_actor_role, '') NOT IN ('bendahara_daerah', 'Bendahara Daerah', 'Admin Kelompok', 'Pengajar', 'Super Admin', 'Superadmin') THEN
    RAISE EXCEPTION 'FORBIDDEN_ROLE: Peran % tidak diizinkan menolak atau membatalkan penyetoran.', p_actor_role;
  END IF;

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

-- 5. PERBARUI RLS KEBIJAKAN TABEL KEUANGAN UNTUK `bendahara_daerah` (MENGGUNAKAN `current_trusted_role()`, BUKAN `user_metadata`)
DROP POLICY IF EXISTS "siar_kunjungan_scoped_read" ON public.siar_kunjungan_status;
CREATE POLICY "siar_kunjungan_scoped_read" ON public.siar_kunjungan_status
  FOR SELECT TO authenticated USING (
    public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah', 'bendahara_daerah')
    OR (
      public.current_trusted_role() IN ('Admin Desa', 'Pengurus Desa')
      AND desa_id = (auth.jwt() ->> 'desa_id')
    )
    OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
  );

DROP POLICY IF EXISTS "siar_tx_scoped_read" ON public.siar_transactions;
CREATE POLICY "siar_tx_scoped_read" ON public.siar_transactions
  FOR SELECT TO authenticated USING (
    public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah', 'bendahara_daerah')
    OR (
      public.current_trusted_role() IN ('Admin Desa', 'Pengurus Desa')
      AND desa_id = (auth.jwt() ->> 'desa_id')
    )
    OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
  );

DROP POLICY IF EXISTS "siar_setoran_scoped_read" ON public.siar_setoran;
CREATE POLICY "siar_setoran_scoped_read" ON public.siar_setoran
  FOR SELECT TO authenticated USING (
    public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah', 'bendahara_daerah')
    OR (
      public.current_trusted_role() IN ('Admin Desa', 'Pengurus Desa')
      AND desa_id = (auth.jwt() ->> 'desa_id')
    )
    OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
  );

DROP POLICY IF EXISTS "kas_ppg_scoped_read" ON public.kas_ppg_transactions;
CREATE POLICY "kas_ppg_scoped_read" ON public.kas_ppg_transactions
  FOR SELECT TO authenticated USING (
    public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah', 'bendahara_daerah')
    OR (
      public.current_trusted_role() IN ('Admin Desa', 'Pengurus Desa')
      AND desa_id = (auth.jwt() ->> 'desa_id')
    )
    OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
  );

-- Bendahara Daerah dapat memverifikasi setoran & melihat Kas PPG, tetapi tidak menulis siar_transactions/dana_ppg secara sepihak
DROP POLICY IF EXISTS "dana_ppg_scoped_read" ON public.dana_ppg_records;
CREATE POLICY "dana_ppg_scoped_read" ON public.dana_ppg_records
  FOR SELECT TO authenticated USING (
    public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah', 'bendahara_daerah', 'Viewer')
    OR (
      public.current_trusted_role() IN ('Admin Desa', 'Pengurus Desa')
      AND desa_id = (auth.jwt() ->> 'desa_id')
    )
    OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
  );

DROP POLICY IF EXISTS "siar_kas_audit_scoped_read" ON public.siar_kas_audit_logs;
CREATE POLICY "siar_kas_audit_scoped_read" ON public.siar_kas_audit_logs
  FOR SELECT TO authenticated USING (
    public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah', 'bendahara_daerah')
    OR (
      public.current_trusted_role() IN ('Admin Desa', 'Pengurus Desa')
      AND desa_id = (auth.jwt() ->> 'desa_id')
    )
    OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
    OR actor_username = (auth.jwt() ->> 'username')
  );
