-- ============================================================================
-- MIGRATION: 2026-12-09 AKUN USERNAME TUNGGAL BENDAHARA DAERAH (TANPA EMAIL)
-- PPG MAGETAN TIMUR CENTER (ppgmagtim-354)
-- Strictly additive & idempotent. Tanpa email fiktif, tanpa password default.
-- ============================================================================

-- 1. Izinkan metode aktivasi USERNAME_PASSWORD pada public.app_user_accounts
DO $$
DECLARE
  v_constraint TEXT;
BEGIN
  SELECT con.conname INTO v_constraint
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
  WHERE nsp.nspname = 'public'
    AND rel.relname = 'app_user_accounts'
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) ILIKE '%activation_method%'
  LIMIT 1;

  IF v_constraint IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.app_user_accounts DROP CONSTRAINT %I', v_constraint);
  END IF;

  ALTER TABLE public.app_user_accounts
    ADD CONSTRAINT app_user_accounts_activation_method_check
    CHECK (activation_method IN ('SUPABASE_INVITE', 'RECOVERY_LINK', 'USERNAME_PASSWORD'));
END $$;

-- 2. Tabel kredensial terproteksi (hanya service_role, tidak pernah bisa dibaca klien)
CREATE TABLE IF NOT EXISTS public.app_user_credentials (
  account_id UUID PRIMARY KEY REFERENCES public.app_user_accounts(id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.app_user_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_user_credentials FROM anon;
REVOKE ALL ON public.app_user_credentials FROM authenticated;
GRANT ALL ON public.app_user_credentials TO service_role;

-- 3. Daftarkan tepat 1 akun khusus `bendaharadaerah` jika belum ada akun bendahara_daerah aktif/pending
INSERT INTO public.app_user_accounts (
  username,
  full_name,
  email,
  phone,
  role_code,
  level,
  scope,
  status,
  activation_method,
  activated_at,
  created_by,
  updated_by
)
SELECT
  'bendaharadaerah',
  'Bendahara Daerah PPG Magetan Timur',
  NULL,
  NULL,
  'bendahara_daerah',
  'daerah',
  'Daerah Magetan Timur',
  'ACTIVE',
  'USERNAME_PASSWORD',
  timezone('utc'::text, now()),
  'system_migration',
  'system_migration'
WHERE NOT EXISTS (
  SELECT 1 FROM public.app_user_accounts
  WHERE role_code = 'bendahara_daerah' AND status <> 'SUSPENDED'
);
