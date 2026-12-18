-- ============================================================================
-- ROLLBACK SCRIPT FOR 20261218_festival_generus_v2_draw_and_realtime.sql
-- WARNING: Review carefully before executing on production database.
-- Preserves existing Generus, Registration, Scoring, and Championship tables.
-- ============================================================================

BEGIN;

ALTER TABLE IF EXISTS public.fg_registrations
    DROP COLUMN IF EXISTS draw_session_id,
    DROP COLUMN IF EXISTS round_label;

ALTER TABLE IF EXISTS public.fg_arena_queues
    DROP COLUMN IF EXISTS draw_session_id,
    DROP COLUMN IF EXISTS round_label,
    DROP COLUMN IF EXISTS entry_type;

DROP TABLE IF EXISTS public.fg_draw_entries;
DROP TABLE IF EXISTS public.fg_draw_sessions;

COMMIT;
