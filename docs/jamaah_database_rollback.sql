-- =====================================================================
-- ROLLBACK PLAN: PHASE 1 DATABASE JAMA'AH
-- Hanya menghapus objek BARU dari 20261129_jamaah_database_system.sql.
-- TIDAK menyentuh tabel lama (profiles, face_*, monev_*, fg_*).
-- =====================================================================

DROP VIEW IF EXISTS public.v_generus_enriched;
DROP FUNCTION IF EXISTS public.kategori_usia_dinamis(DATE, DATE);
DROP FUNCTION IF EXISTS public.hitung_usia_dinamis(DATE, DATE);
DROP FUNCTION IF EXISTS public.next_report_archive_id(DATE);

DROP TABLE IF EXISTS public.jamaah_state_store;
DROP TABLE IF EXISTS public.data_quality_issues;
DROP TABLE IF EXISTS public.app_notifications;
DROP TABLE IF EXISTS public.report_archives;
DROP TABLE IF EXISTS public.report_archive_counters;
DROP TABLE IF EXISTS public.report_templates;
DROP TABLE IF EXISTS public.presensi;
DROP TABLE IF EXISTS public.kegiatan_peserta;
DROP TABLE IF EXISTS public.kegiatan;
DROP TABLE IF EXISTS public.jamaah_id_aliases;
DROP TABLE IF EXISTS public.jamaah_mutation_history;
DROP TABLE IF EXISTS public.generus;
DROP TABLE IF EXISTS public.tpq_kelompok_history;
DROP TABLE IF EXISTS public.tpq_kelompok;
DROP TABLE IF EXISTS public.desa_internal;
DROP TABLE IF EXISTS public.daerah;
DROP TABLE IF EXISTS public.audit_logs;
