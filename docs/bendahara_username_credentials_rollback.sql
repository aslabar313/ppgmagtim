-- ============================================================================
-- ROLLBACK SCRIPT: 2026-12-09 AKUN USERNAME TUNGGAL BENDAHARA DAERAH
-- ============================================================================

DROP TABLE IF EXISTS public.app_user_credentials;
DELETE FROM public.app_user_accounts
WHERE username = 'bendaharadaerah'
  AND role_code = 'bendahara_daerah'
  AND activation_method = 'USERNAME_PASSWORD';
