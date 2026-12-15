-- =====================================================================
-- ROLLBACK PLAN: 2026-12-16 Biometric Lifecycle & Atomic NIS Sequence
-- =====================================================================
DROP VIEW IF EXISTS public.v_active_biometric_templates;
DROP TRIGGER IF EXISTS trg_generus_biometric_soft_delete ON public.generus;
DROP FUNCTION IF EXISTS public.sync_generus_biometric_on_delete();
DROP FUNCTION IF EXISTS public.next_generus_nis(INT);
DROP SEQUENCE IF EXISTS public.generus_nis_seq;
