-- ============================================================================
-- MIGRATION: 20261218_festival_superadmin_registration_override.sql
-- MODULE   : FESTIVAL GENERUS — SUPERADMIN REGISTRATION OVERRIDE & NULLABLE DOB
-- SAFETY   : Non-destructive, idempotent, preserves all existing Master Generus
--            records, historical registrations, draws, and scores.
--            Does NOT touch global public.generus constraints outside Festival.
-- ============================================================================

BEGIN;

DO $$
DECLARE
    v_age_chk_name TEXT;
BEGIN
    -- 1. Extend fg_participants to safely allow NULL snapshot_birth_date & snapshot_age
    --    for Superadmin overrides without injecting fake birth dates.
    IF to_regclass('public.fg_participants') IS NOT NULL THEN
        ALTER TABLE public.fg_participants
            ALTER COLUMN snapshot_birth_date DROP NOT NULL,
            ALTER COLUMN snapshot_age DROP NOT NULL;

        -- Drop legacy strict NOT-NULL-assuming age check constraint if present
        SELECT con.conname
        INTO v_age_chk_name
        FROM pg_constraint con
        JOIN pg_class rel ON rel.oid = con.conrelid
        JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
        WHERE nsp.nspname = 'public'
          AND rel.relname = 'fg_participants'
          AND con.contype = 'c'
          AND pg_get_constraintdef(con.oid) ILIKE '%snapshot_age%';

        IF v_age_chk_name IS NOT NULL THEN
            EXECUTE format('ALTER TABLE public.fg_participants DROP CONSTRAINT %I', v_age_chk_name);
        END IF;

        IF NOT EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = 'chk_fg_participants_snapshot_age_nullable'
        ) THEN
            ALTER TABLE public.fg_participants
                ADD CONSTRAINT chk_fg_participants_snapshot_age_nullable
                CHECK (snapshot_age IS NULL OR (snapshot_age >= 3 AND snapshot_age <= 25));
        END IF;

        ALTER TABLE public.fg_participants
            ADD COLUMN IF NOT EXISTS snapshot_birth_place TEXT,
            ADD COLUMN IF NOT EXISTS biodata_completeness_status TEXT NOT NULL DEFAULT 'LENGKAP'
                CHECK (biodata_completeness_status IN ('LENGKAP', 'BELUM_LENGKAP', 'MENUNGGU_VERIFIKASI_USIA')),
            ADD COLUMN IF NOT EXISTS eligibility_verification_status TEXT NOT NULL DEFAULT 'ELIGIBLE'
                CHECK (eligibility_verification_status IN ('ELIGIBLE', 'PENDING_AGE_VERIFICATION', 'PENDING_REQUIREMENT_VERIFICATION', 'NOT_ELIGIBLE')),
            ADD COLUMN IF NOT EXISTS superadmin_override_used BOOLEAN NOT NULL DEFAULT false,
            ADD COLUMN IF NOT EXISTS override_by TEXT,
            ADD COLUMN IF NOT EXISTS override_reason TEXT;
    END IF;

    -- 2. Extend fg_registrations with separate category requirement verification status
    IF to_regclass('public.fg_registrations') IS NOT NULL THEN
        ALTER TABLE public.fg_registrations
            ADD COLUMN IF NOT EXISTS biodata_completeness_status TEXT NOT NULL DEFAULT 'LENGKAP'
                CHECK (biodata_completeness_status IN ('LENGKAP', 'BELUM_LENGKAP', 'MENUNGGU_VERIFIKASI_USIA')),
            ADD COLUMN IF NOT EXISTS eligibility_verification_status TEXT NOT NULL DEFAULT 'ELIGIBLE'
                CHECK (eligibility_verification_status IN ('ELIGIBLE', 'PENDING_AGE_VERIFICATION', 'PENDING_REQUIREMENT_VERIFICATION', 'NOT_ELIGIBLE')),
            ADD COLUMN IF NOT EXISTS superadmin_override_used BOOLEAN NOT NULL DEFAULT false,
            ADD COLUMN IF NOT EXISTS override_by TEXT;
    END IF;

    -- 3. Extend fg_teams to record cross-group Superadmin teams explicitly
    IF to_regclass('public.fg_teams') IS NOT NULL THEN
        ALTER TABLE public.fg_teams
            ADD COLUMN IF NOT EXISTS is_cross_group BOOLEAN NOT NULL DEFAULT false;
    END IF;
END $$;

-- Helpful indexes for filtering incomplete biodata & pending age verification
DO $$
BEGIN
    IF to_regclass('public.fg_participants') IS NOT NULL THEN
        CREATE INDEX IF NOT EXISTS idx_fg_participants_biodata_status
            ON public.fg_participants (event_id, biodata_completeness_status, eligibility_verification_status);
    END IF;

    IF to_regclass('public.fg_registrations') IS NOT NULL THEN
        CREATE INDEX IF NOT EXISTS idx_fg_registrations_eligibility_status
            ON public.fg_registrations (competition_id, eligibility_verification_status, status);
    END IF;
END $$;

COMMIT;
