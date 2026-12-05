-- ============================================================================
-- ROLLBACK PLAN: 2026-12-11 MODUL KEMUBALIGHAN PPG MAGTIM
-- Hanya jalankan secara manual jika migrasi Kemubalighan perlu dibatalkan.
-- Tidak menyentuh tabel generus, monev_*, maupun siar/kas existing.
-- ============================================================================

DROP TABLE IF EXISTS public.kemubalighan_notifications CASCADE;
DROP TABLE IF EXISTS public.mubaligh_assignment_history CASCADE;
DROP TABLE IF EXISTS public.kemubalighan_evaluations CASCADE;
DROP TABLE IF EXISTS public.kemubalighan_monev_periods CASCADE;
DROP TABLE IF EXISTS public.mt_application_needs CASCADE;
DROP TABLE IF EXISTS public.mt_applications CASCADE;
DROP TABLE IF EXISTS public.ms_assignments CASCADE;
DROP TABLE IF EXISTS public.mt_assignments CASCADE;
DROP TABLE IF EXISTS public.mubaligh_profiles CASCADE;
DROP TABLE IF EXISTS public.kemubalighan_config CASCADE;
