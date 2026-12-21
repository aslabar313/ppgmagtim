-- ============================================================================
-- MIGRATION 20261223: Official Web NFC Android Device Registry Entry
-- Purpose:
--   1. Extend public.attendance_devices.jenis_perangkat CHECK constraint to
--      allow 'WEB_NFC' alongside existing hardware kinds.
--   2. Seed official device record 'dev-web-nfc-android' (WEB-NFC-ANDROID) so
--      Android Chrome Web NFC attendance & scan logs satisfy FK constraints
--      presensi_device_id_fk and rfid_scan_logs_device_id_fkey WITHOUT
--      weakening or dropping any foreign key constraint!
-- Strictly additive & idempotent. Safe to run multiple times.
-- ============================================================================

DO $$
DECLARE
  v_conname TEXT;
BEGIN
  FOR v_conname IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'attendance_devices'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%jenis_perangkat%'
  LOOP
    EXECUTE format('ALTER TABLE public.attendance_devices DROP CONSTRAINT %I', v_conname);
  END LOOP;
END $$;

ALTER TABLE public.attendance_devices
  ADD CONSTRAINT attendance_devices_jenis_perangkat_check CHECK (
    jenis_perangkat IN (
      'RFID_USB',
      'RFID_NETWORK',
      'RFID_GATEWAY',
      'WEB_NFC',
      'CAMERA_LOCAL',
      'CAMERA_EXTERNAL',
      'FACE_TERMINAL'
    )
  );

INSERT INTO public.attendance_devices (
  id,
  device_code,
  nama_perangkat,
  jenis_perangkat,
  lokasi,
  cakupan,
  desa_id,
  kelompok_id,
  owner_username,
  is_active,
  connectivity_status,
  created_at,
  updated_at
)
VALUES (
  'dev-web-nfc-android',
  'WEB-NFC-ANDROID',
  'NFC Perangkat Petugas (Android Chrome)',
  'WEB_NFC',
  'Perangkat HP Android Admin/Petugas',
  'DAERAH',
  NULL,
  NULL,
  'admin',
  true,
  'ONLINE',
  timezone('utc'::text, now()),
  timezone('utc'::text, now())
)
ON CONFLICT (id) DO UPDATE SET
  device_code = EXCLUDED.device_code,
  jenis_perangkat = EXCLUDED.jenis_perangkat,
  is_active = true,
  updated_at = timezone('utc'::text, now());
