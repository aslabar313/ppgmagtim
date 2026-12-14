-- ============================================================================
-- ROLLBACK PLAN: ACTIVITY SCHEDULE SETUP & MULTI-SCOPE MASTER
-- Safe & non-destructive: preserves all attendance transactions & sessions.
-- ============================================================================

-- 1. Nonaktifkan item master baru bila perlu rollback tampilan dropdown
UPDATE public.master_jenis_kegiatan
SET is_active = false,
    updated_at = timezone('utc'::text, now())
WHERE id IN (
  'cat-klp-11',
  'cat-klp-12',
  'cat-klp-13',
  'cat-drh-08',
  'cat-drh-09',
  'cat-add-asrama-bukhori'
);

-- 2. Kembalikan status is_additional=false pada katalog lama
UPDATE public.master_jenis_kegiatan
SET is_additional = false
WHERE id IN (
  'cat-klp-02', 'cat-klp-04', 'cat-klp-05', 'cat-klp-06', 'cat-klp-09', 'cat-klp-10',
  'cat-desa-04', 'cat-desa-05', 'cat-desa-06', 'cat-desa-07',
  'cat-drh-02', 'cat-drh-03', 'cat-drh-04', 'cat-drh-07'
);

-- Kolom tambahan pada attendance_sessions, kegiatan, dan master_jenis_kegiatan
-- bersifat nullable/ber-default aman sehingga dibiarkan tetap ada agar riwayat utuh.
