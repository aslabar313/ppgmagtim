-- ============================================================================
-- ROLLBACK PLAN: 2026-12-10 SISTEM PENDANAAN TERINTEGRASI BERBASIS KK
-- Hanya jalankan secara manual jika migrasi baru perlu dibatalkan sebelum
-- data produksi KK/Dana PPG baru mulai dicatat.
-- ============================================================================

DROP FUNCTION IF EXISTS public.rpc_create_siar_receipt_with_allocations(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, DATE, BOOLEAN, TEXT, TEXT, JSONB, TEXT);

DROP TABLE IF EXISTS public.dana_ppg_transactions CASCADE;
DROP TABLE IF EXISTS public.dana_ppg_kunjungan CASCADE;
DROP TABLE IF EXISTS public.dana_ppg_periods CASCADE;
DROP TABLE IF EXISTS public.siar_allocations CASCADE;
DROP TABLE IF EXISTS public.household_history CASCADE;
DROP TABLE IF EXISTS public.household_members CASCADE;
DROP TABLE IF EXISTS public.households CASCADE;

DELETE FROM public.app_roles WHERE kode = 'admin_dana_ppg';
