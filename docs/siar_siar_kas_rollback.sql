-- ============================================================================
-- ROLLBACK SCRIPT: 2026-12-07 INTEGRASI SIAR-SIAR & KAS PPG
-- Menjaga table public.generus, desa_internal, tpq_kelompok, presensi, dll tetap utuh.
-- ============================================================================

DROP FUNCTION IF EXISTS public.rpc_reverse_kas_transaction(TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.rpc_reject_siar_setoran(TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.rpc_verify_siar_setoran(TEXT, TEXT, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.rpc_create_siar_setoran(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, DATE, TEXT[], TEXT, TEXT, TEXT);

DROP TABLE IF EXISTS public.siar_kas_audit_logs;
DROP TABLE IF EXISTS public.dana_ppg_records;
DROP TABLE IF EXISTS public.kas_ppg_transactions;
DROP TABLE IF EXISTS public.siar_transactions;
DROP TABLE IF EXISTS public.siar_setoran;
DROP TABLE IF EXISTS public.siar_kunjungan_status;
DROP TABLE IF EXISTS public.siar_periods;
