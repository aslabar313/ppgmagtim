-- =====================================================================
-- ADDITIVE MIGRATION: GENERUS IMPORT PERFORMANCE INDEXES & SCOPED RLS
-- Safety guarantees:
--   * Strictly additive / non-destructive (no DROP TABLE, no TRUNCATE, no column drops).
--   * Preserves all existing public.generus, desa_internal, tpq_kelompok rows and FKs.
--   * Hardens RLS for Admin Kelompok, Admin Desa, Admin Daerah & Superadmin.
-- =====================================================================

-- 1. PERFORMANCE INDEXES FOR FAST DUPLICATE CHECK & BULK UPSERT
CREATE INDEX IF NOT EXISTS idx_generus_nis_lower
  ON public.generus (lower(nis_internal))
  WHERE nis_internal IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_generus_kelompok_nama
  ON public.generus (kelompok_id, lower(nama_lengkap))
  WHERE is_merged = false;

CREATE INDEX IF NOT EXISTS idx_import_batches_idemp
  ON public.jamaah_import_batches (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- 2. HARDENED SCOPED RLS POLICIES ON public.generus (DESA + KELOMPOK + DAERAH + SUPERADMIN)
ALTER TABLE public.generus ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "generus_scoped_read" ON public.generus;
CREATE POLICY "generus_scoped_read" ON public.generus
  FOR SELECT TO authenticated USING (
    (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
    OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
    OR EXISTS (
      SELECT 1 FROM public.tpq_kelompok k
      JOIN public.desa_internal d ON d.id = k.desa_id
      WHERE k.id = generus.kelompok_id
        AND (
          lower(k.nama_kelompok) = lower(coalesce(auth.jwt() ->> 'scope', ''))
          OR (
            (auth.jwt() ->> 'role') IN ('Admin Desa', 'Pengurus Desa')
            AND (
              d.id = (auth.jwt() ->> 'desa_id')
              OR lower(d.nama) = lower(coalesce(auth.jwt() ->> 'scope', ''))
            )
          )
        )
    )
  );

DROP POLICY IF EXISTS "generus_scoped_insert" ON public.generus;
CREATE POLICY "generus_scoped_insert" ON public.generus
  FOR INSERT TO authenticated WITH CHECK (
    (auth.jwt() ->> 'role') <> 'Viewer'
    AND (
      (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
      OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
      OR EXISTS (
        SELECT 1 FROM public.tpq_kelompok k
        JOIN public.desa_internal d ON d.id = k.desa_id
        WHERE k.id = generus.kelompok_id
          AND (
            lower(k.nama_kelompok) = lower(coalesce(auth.jwt() ->> 'scope', ''))
            OR (
              (auth.jwt() ->> 'role') IN ('Admin Desa', 'Pengurus Desa')
              AND (
                d.id = (auth.jwt() ->> 'desa_id')
                OR lower(d.nama) = lower(coalesce(auth.jwt() ->> 'scope', ''))
              )
            )
          )
      )
    )
  );

DROP POLICY IF EXISTS "generus_scoped_update" ON public.generus;
CREATE POLICY "generus_scoped_update" ON public.generus
  FOR UPDATE TO authenticated USING (
    (auth.jwt() ->> 'role') <> 'Viewer'
    AND (
      (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
      OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
      OR EXISTS (
        SELECT 1 FROM public.tpq_kelompok k
        JOIN public.desa_internal d ON d.id = k.desa_id
        WHERE k.id = generus.kelompok_id
          AND (
            lower(k.nama_kelompok) = lower(coalesce(auth.jwt() ->> 'scope', ''))
            OR (
              (auth.jwt() ->> 'role') IN ('Admin Desa', 'Pengurus Desa')
              AND (
                d.id = (auth.jwt() ->> 'desa_id')
                OR lower(d.nama) = lower(coalesce(auth.jwt() ->> 'scope', ''))
              )
            )
          )
      )
    )
  ) WITH CHECK (
    (auth.jwt() ->> 'role') <> 'Viewer'
    AND (
      (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
      OR kelompok_id = (auth.jwt() ->> 'kelompok_id')
      OR EXISTS (
        SELECT 1 FROM public.tpq_kelompok k
        JOIN public.desa_internal d ON d.id = k.desa_id
        WHERE k.id = generus.kelompok_id
          AND (
            lower(k.nama_kelompok) = lower(coalesce(auth.jwt() ->> 'scope', ''))
            OR (
              (auth.jwt() ->> 'role') IN ('Admin Desa', 'Pengurus Desa')
              AND (
                d.id = (auth.jwt() ->> 'desa_id')
                OR lower(d.nama) = lower(coalesce(auth.jwt() ->> 'scope', ''))
              )
            )
          )
      )
    )
  );

-- 3. SCOPED READ POLICIES FOR MUTATION HISTORY & AUDIT LOGS
ALTER TABLE public.jamaah_mutation_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "mutation_history_scoped_read" ON public.jamaah_mutation_history;
CREATE POLICY "mutation_history_scoped_read" ON public.jamaah_mutation_history
  FOR SELECT TO authenticated USING (
    (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
    OR changed_by = (auth.jwt() ->> 'username')
    OR EXISTS (
      SELECT 1 FROM public.tpq_kelompok k
      JOIN public.desa_internal d ON d.id = k.desa_id
      WHERE k.id IN (jamaah_mutation_history.previous_kelompok_id, jamaah_mutation_history.target_kelompok_id)
        AND (
          lower(k.nama_kelompok) = lower(coalesce(auth.jwt() ->> 'scope', ''))
          OR (
            (auth.jwt() ->> 'role') IN ('Admin Desa', 'Pengurus Desa')
            AND lower(d.nama) = lower(coalesce(auth.jwt() ->> 'scope', ''))
          )
        )
    )
  );

DROP POLICY IF EXISTS "audit_logs_admin_read" ON public.audit_logs;
CREATE POLICY "audit_logs_admin_read" ON public.audit_logs
  FOR SELECT TO authenticated USING (
    (auth.jwt() ->> 'role') IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
    OR actor_username = (auth.jwt() ->> 'username')
  );
