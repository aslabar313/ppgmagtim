-- =====================================================================
-- ROLLBACK SCRIPT FOR 20261206_generus_soft_delete.sql
-- Non-destructive index/column rollback (run only if reverting feature).
-- =====================================================================

DROP INDEX IF EXISTS public.idx_generus_active_not_deleted;

-- Note: Keep historical deleted rows or review before dropping soft-delete columns:
-- ALTER TABLE public.generus
--   DROP COLUMN IF EXISTS delete_reason,
--   DROP COLUMN IF EXISTS deleted_by,
--   DROP COLUMN IF EXISTS deleted_at,
--   DROP COLUMN IF EXISTS is_deleted;
