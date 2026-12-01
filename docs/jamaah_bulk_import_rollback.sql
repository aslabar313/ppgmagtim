-- =====================================================================
-- ROLLBACK PLAN: PHASE 2 BULK DATA IMPORT SYSTEM
-- Hanya menghapus tabel baru yang ditambahkan oleh
-- 20261130_jamaah_bulk_import_system.sql.
-- TIDAK menyentuh tabel public.generus atau data jama'ah yang sudah ada.
-- =====================================================================

DROP POLICY IF EXISTS "import_batch_items_scoped_read" ON public.jamaah_import_batch_items;
DROP POLICY IF EXISTS "import_batches_scoped_read" ON public.jamaah_import_batches;

DROP TABLE IF EXISTS public.jamaah_import_batch_items;
DROP TABLE IF EXISTS public.jamaah_import_batches;
