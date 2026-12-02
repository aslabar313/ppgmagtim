-- Rollback plan for 20261204_jamaah_import_perf_and_rls.sql
DROP INDEX IF EXISTS public.idx_generus_nis_lower;
DROP INDEX IF EXISTS public.idx_generus_kelompok_nama;
DROP INDEX IF EXISTS public.idx_import_batches_idemp;

DROP POLICY IF EXISTS "generus_scoped_insert" ON public.generus;
DROP POLICY IF EXISTS "generus_scoped_update" ON public.generus;
DROP POLICY IF EXISTS "mutation_history_scoped_read" ON public.jamaah_mutation_history;
DROP POLICY IF EXISTS "audit_logs_admin_read" ON public.audit_logs;
