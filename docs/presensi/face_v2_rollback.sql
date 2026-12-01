-- ============================================================================
-- ROLLBACK SCRIPT: 20261202_face_attendance_v2_integration.sql
-- Hanya dijalankan secara manual jika ingin mengembalikan perubahan aditif V2.
-- ============================================================================

DROP INDEX IF EXISTS public.idx_presensi_kegiatan_metode;
DROP INDEX IF EXISTS public.uq_presensi_generus_kegiatan;

ALTER TABLE public.face_scan_events
  DROP COLUMN IF EXISTS failure_reason,
  DROP COLUMN IF EXISTS liveness_score,
  DROP COLUMN IF EXISTS kegiatan_id;

ALTER TABLE public.face_enrollments
  DROP CONSTRAINT IF EXISTS fk_face_enrollments_generus,
  DROP CONSTRAINT IF EXISTS uq_face_enrollments_generus;

DROP TABLE IF EXISTS public.face_profiles;
