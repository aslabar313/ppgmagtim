-- ============================================================================
-- ROLLBACK SCRIPT FOR 20261218_festival_superadmin_registration_override.sql
-- Safe rollback of additive override columns (only drop nullable change if
-- no rows contain NULL snapshot_birth_date or snapshot_age).
-- ============================================================================

BEGIN;

ALTER TABLE IF EXISTS public.fg_teams
    DROP COLUMN IF EXISTS is_cross_group;

ALTER TABLE IF EXISTS public.fg_registrations
    DROP COLUMN IF EXISTS biodata_completeness_status,
    DROP COLUMN IF EXISTS eligibility_verification_status,
    DROP COLUMN IF EXISTS superadmin_override_used,
    DROP COLUMN IF EXISTS override_by;

ALTER TABLE IF EXISTS public.fg_participants
    DROP COLUMN IF EXISTS snapshot_birth_place,
    DROP COLUMN IF EXISTS biodata_completeness_status,
    DROP COLUMN IF EXISTS eligibility_verification_status,
    DROP COLUMN IF EXISTS superadmin_override_used,
    DROP COLUMN IF EXISTS override_by,
    DROP COLUMN IF EXISTS override_reason;

COMMIT;
