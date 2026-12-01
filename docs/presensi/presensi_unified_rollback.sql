-- ============================================================================
-- ROLLBACK PLAN: 20261201_presensi_unified_system.sql
-- Jalankan hanya jika fitur Presensi Multi-Metode perlu di-rollback penuh.
-- ============================================================================

DROP TABLE IF EXISTS public.presensi_state_store;
DROP TABLE IF EXISTS public.biometric_consents;
DROP TABLE IF EXISTS public.rfid_scan_logs;
DROP TABLE IF EXISTS public.rfid_cards;
DROP TABLE IF EXISTS public.attendance_devices;
DROP TABLE IF EXISTS public.attendance_corrections;
DROP TABLE IF EXISTS public.face_scan_events;
DROP TABLE IF EXISTS public.face_templates;
DROP TABLE IF EXISTS public.face_enrollments;

ALTER TABLE public.presensi
  DROP COLUMN IF EXISTS device_id,
  DROP COLUMN IF EXISTS idempotency_key,
  DROP COLUMN IF EXISTS sync_status,
  DROP COLUMN IF EXISTS validation_metadata,
  DROP COLUMN IF EXISTS correction_note,
  DROP COLUMN IF EXISTS corrected_by,
  DROP COLUMN IF EXISTS corrected_at;

ALTER TABLE public.kegiatan
  DROP COLUMN IF EXISTS activity_type_id,
  DROP COLUMN IF EXISTS cakupan,
  DROP COLUMN IF EXISTS deskripsi,
  DROP COLUMN IF EXISTS penanggung_jawab,
  DROP COLUMN IF EXISTS petugas_usernames,
  DROP COLUMN IF EXISTS method_preset,
  DROP COLUMN IF EXISTS enabled_methods,
  DROP COLUMN IF EXISTS face_recognition_approved,
  DROP COLUMN IF EXISTS allowed_device_ids,
  DROP COLUMN IF EXISTS updated_by;

DROP TABLE IF EXISTS public.master_jenis_kegiatan;
