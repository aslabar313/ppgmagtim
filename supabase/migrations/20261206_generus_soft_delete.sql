-- =====================================================================
-- ADDITIVE MIGRATION: GENERUS SOFT DELETE & AUDIT MUTATION EXTENSION
-- Safety guarantees:
--   * Strictly additive / non-destructive on public.generus and FKs.
--   * Preserves presensi, face_templates, face_enrollments, and history.
-- =====================================================================

ALTER TABLE public.generus
  ADD COLUMN IF NOT EXISTS is_deleted BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by TEXT,
  ADD COLUMN IF NOT EXISTS delete_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_generus_active_not_deleted
  ON public.generus (is_deleted, is_merged, kelompok_id);

-- Extend jamaah_mutation_history mutation_type check constraint to allow 'DELETE'
DO $$
DECLARE
  v_constraint_name TEXT;
BEGIN
  SELECT con.conname INTO v_constraint_name
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
  WHERE nsp.nspname = 'public'
    AND rel.relname = 'jamaah_mutation_history'
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) ILIKE '%mutation_type%'
  LIMIT 1;

  IF v_constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.jamaah_mutation_history DROP CONSTRAINT %I', v_constraint_name);
  END IF;

  ALTER TABLE public.jamaah_mutation_history
    ADD CONSTRAINT jamaah_mutation_history_mutation_type_check
    CHECK (
      mutation_type IN (
        'CREATE',
        'BIODATA_UPDATE',
        'STATUS_CHANGE',
        'GROUP_TRANSFER',
        'VILLAGE_TRANSFER',
        'MERGE',
        'DELETE'
      )
    );
END $$;
