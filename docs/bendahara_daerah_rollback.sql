-- ============================================================================
-- ROLLBACK SCRIPT: 2026-12-08 ROLE & AKUN TUNGGAL BENDAHARA DAERAH
-- ============================================================================

DROP POLICY IF EXISTS "app_user_accounts_read_own_or_super" ON public.app_user_accounts;
DROP POLICY IF EXISTS "app_roles_auth_read" ON public.app_roles;

DROP FUNCTION IF EXISTS public.current_trusted_role();
DROP INDEX IF EXISTS public.uq_single_bendahara_daerah_account;
DROP TABLE IF EXISTS public.app_user_accounts;
DROP TABLE IF EXISTS public.app_roles;
