-- =====================================================================
-- MIGRATION: 2026-12-16 Biometric Lifecycle Cleanup, Soft-Delete Sync & Atomic NIS Sequence
-- PPG MAGETAN TIMUR CENTER (ppgmagtim-354)
-- Strictly additive & idempotent. Preserves all ~939 existing Generus,
-- NIS histories, attendance (presensi) logs, and audit trails.
-- =====================================================================

-- 1. SEQUENCE MONOTONIK & FUNGSI ATOMIK UNTUK NIS INTERNAL UNIK
CREATE SEQUENCE IF NOT EXISTS public.generus_nis_seq START WITH 1001 INCREMENT BY 1;

DO $$
DECLARE
  v_max_num BIGINT := 1000;
BEGIN
  SELECT COALESCE(
    MAX(
      NULLIF(regexp_replace(nis_internal, '^NIS-\d{4}(\d+)$', '\1'), nis_internal)::BIGINT
    ),
    0
  )
  INTO v_max_num
  FROM public.generus
  WHERE nis_internal ~ '^NIS-\d{4}\d+$';

  IF v_max_num < 1000 THEN
    v_max_num := 1000;
  END IF;

  PERFORM setval('public.generus_nis_seq', v_max_num, true);
END $$;

CREATE OR REPLACE FUNCTION public.next_generus_nis(p_year INT DEFAULT NULL)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_year INT := COALESCE(p_year, EXTRACT(YEAR FROM timezone('Asia/Jakarta', now()))::INT);
  v_seq BIGINT;
  v_candidate TEXT;
BEGIN
  LOOP
    v_seq := nextval('public.generus_nis_seq');
    v_candidate := format('NIS-%s%s', v_year, lpad(v_seq::TEXT, 4, '0'));
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.generus WHERE lower(nis_internal) = lower(v_candidate)
    );
  END LOOP;
  RETURN v_candidate;
END $$;

GRANT EXECUTE ON FUNCTION public.next_generus_nis(INT) TO service_role;

-- 2. PERLUAS CHECK CONSTRAINT RIWAYAT MUTASI AGAR MENDUKUNG 'RESTORE'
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
        'DELETE',
        'RESTORE'
      )
    );
END $$;

-- 3. NONAKTIFKAN DATA BIOMETRIK YATIM (ORPHAN TANPA PEMILIK SAH DI public.generus)
-- Catatan keamanan: tidak menghubungkan template yatim ke orang lain, hanya menonaktifkan agar tidak ikut matching.
UPDATE public.face_templates ft
SET is_active = false
WHERE ft.is_active = true
  AND (
    NOT EXISTS (SELECT 1 FROM public.generus g WHERE g.id = ft.generus_id)
    OR EXISTS (
      SELECT 1 FROM public.generus g
      WHERE g.id = ft.generus_id
        AND (COALESCE(g.is_deleted, false) = true OR COALESCE(g.is_merged, false) = true)
    )
  );

UPDATE public.face_enrollments fe
SET status = 'inactive',
    updated_at = timezone('utc'::text, now())
WHERE fe.status = 'active'
  AND (
    NOT EXISTS (SELECT 1 FROM public.generus g WHERE g.id = fe.generus_id)
    OR EXISTS (
      SELECT 1 FROM public.generus g
      WHERE g.id = fe.generus_id
        AND (COALESCE(g.is_deleted, false) = true OR COALESCE(g.is_merged, false) = true)
    )
  );

UPDATE public.face_profiles fp
SET registration_status = 'BELUM_TERDAFTAR',
    updated_at = timezone('utc'::text, now())
WHERE fp.registration_status <> 'BELUM_TERDAFTAR'
  AND (
    NOT EXISTS (SELECT 1 FROM public.generus g WHERE g.id = fp.generus_id)
    OR EXISTS (
      SELECT 1 FROM public.generus g
      WHERE g.id = fp.generus_id
        AND (COALESCE(g.is_deleted, false) = true OR COALESCE(g.is_merged, false) = true)
    )
  );

-- 4. TRIGGER SINKRONISASI BIOMETRIK SAAT SOFT-DELETE / MERGE / DELETE PADA public.generus
-- Menjaga riwayat presensi historis tetap utuh sambil memastikan template wajah terhapus/nonaktif seketika.
CREATE OR REPLACE FUNCTION public.sync_generus_biometric_on_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF (COALESCE(NEW.is_deleted, false) = true AND COALESCE(OLD.is_deleted, false) = false)
     OR (COALESCE(NEW.is_merged, false) = true AND COALESCE(OLD.is_merged, false) = false) THEN
    UPDATE public.face_templates
      SET is_active = false
      WHERE generus_id = NEW.id AND is_active = true;

    UPDATE public.face_enrollments
      SET status = 'inactive',
          updated_at = timezone('utc'::text, now())
      WHERE generus_id = NEW.id AND status = 'active';

    UPDATE public.face_profiles
      SET registration_status = 'BELUM_TERDAFTAR',
          updated_at = timezone('utc'::text, now())
      WHERE generus_id = NEW.id AND registration_status <> 'BELUM_TERDAFTAR';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_generus_biometric_soft_delete ON public.generus;
CREATE TRIGGER trg_generus_biometric_soft_delete
  AFTER UPDATE OF is_deleted, is_merged ON public.generus
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_generus_biometric_on_delete();

-- 5. VIEW CEPAT UNTUK VERIFIKASI KANDIDAT BIOMETRIK AKTIF (HANYA PEMILIK SAH & AKTIF)
CREATE OR REPLACE VIEW public.v_active_biometric_templates AS
SELECT
  ft.id AS template_id,
  ft.enrollment_id,
  ft.generus_id,
  g.nis_internal,
  g.nama_lengkap,
  g.kelompok_id,
  fp.model_version,
  ft.quality_score,
  ft.created_at
FROM public.face_templates ft
JOIN public.generus g ON g.id = ft.generus_id
LEFT JOIN public.face_profiles fp ON fp.generus_id = g.id
WHERE ft.is_active = true
  AND COALESCE(g.is_deleted, false) = false
  AND COALESCE(g.is_merged, false) = false
  AND COALESCE(fp.registration_status, 'BERHASIL_TERDAFTAR') = 'BERHASIL_TERDAFTAR';

REVOKE ALL ON public.v_active_biometric_templates FROM anon;
GRANT SELECT ON public.v_active_biometric_templates TO service_role;
