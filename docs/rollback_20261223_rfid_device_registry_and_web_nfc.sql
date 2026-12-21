-- ============================================================================
-- ROLLBACK 20261223: Safely deactivate dev-web-nfc-android without deleting
-- historical presensi or rfid_scan_logs rows.
-- ============================================================================

UPDATE public.attendance_devices
SET is_active = false,
    connectivity_status = 'OFFLINE',
    updated_at = timezone('utc'::text, now())
WHERE id = 'dev-web-nfc-android';
