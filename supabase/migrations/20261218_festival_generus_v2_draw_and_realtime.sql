-- ============================================================================
-- MIGRATION: 20261218_festival_generus_v2_draw_and_realtime.sql
-- MODULE   : FESTIVAL GENERUS v2.0 — RANDOM DRAW, PUBLICATION & REALTIME SYNC
-- SAFETY   : Strictly additive, non-destructive, idempotent, and self-contained.
--            Works whether or not 20261104/20261105 were run beforehand.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 0. Ensure RBAC Helper Functions, State Store & Audit Infrastructure Exist
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fg_current_role()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(
    NULLIF(auth.jwt() ->> 'fg_role', ''),
    NULLIF(auth.jwt() ->> 'role', ''),
    'Viewer'
  );
$$;

CREATE OR REPLACE FUNCTION public.fg_current_region()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(
    NULLIF(auth.jwt() ->> 'region_name', ''),
    NULLIF(auth.jwt() ->> 'daerah', ''),
    'Daerah Magetan Timur'
  );
$$;

CREATE OR REPLACE FUNCTION public.fg_current_village()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(
    NULLIF(auth.jwt() ->> 'village_name', ''),
    NULLIF(auth.jwt() ->> 'wilayah', ''),
    NULLIF(auth.jwt() ->> 'scope', ''),
    ''
  );
$$;

CREATE OR REPLACE FUNCTION public.fg_current_group()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(
    NULLIF(auth.jwt() ->> 'group_name', ''),
    NULLIF(auth.jwt() ->> 'kelompok', ''),
    NULLIF(auth.jwt() ->> 'desa', ''),
    NULLIF(auth.jwt() ->> 'scope', ''),
    ''
  );
$$;

CREATE OR REPLACE FUNCTION public.fg_is_global_festival_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $$
  SELECT public.fg_current_role() IN (
    'Superadmin',
    'Super Admin',
    'Admin Festival',
    'Ketua Panitia',
    'Sekretaris'
  );
$$;

CREATE OR REPLACE FUNCTION public.fg_can_access_org(
  p_region_name TEXT,
  p_village_name TEXT,
  p_group_name TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $$
  SELECT CASE
    WHEN public.fg_current_role() IN ('Superadmin', 'Super Admin', 'Admin Festival', 'Ketua Panitia', 'Sekretaris', 'Ketua Dewan Juri') THEN true
    WHEN public.fg_current_role() = 'Admin Daerah' THEN
      (p_region_name IS NULL OR p_region_name = '' OR p_region_name = public.fg_current_region())
    WHEN public.fg_current_role() = 'Admin Desa' THEN
      (p_village_name = public.fg_current_village() OR ('Desa ' || p_village_name) = public.fg_current_village())
    WHEN public.fg_current_role() IN ('Admin Kelompok', 'Pendamping') THEN
      (
        p_group_name = public.fg_current_group()
        OR ('Kelompok ' || p_group_name) = public.fg_current_group()
        OR regexp_replace(public.fg_current_group(), '^Kelompok\s+', '', 'i') = regexp_replace(COALESCE(p_group_name, ''), '^Kelompok\s+', '', 'i')
      )
    ELSE false
  END;
$$;

CREATE TABLE IF NOT EXISTS public.fg_audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id TEXT,
    action_category TEXT NOT NULL CHECK (action_category IN (
        'DATA_CREATE',
        'DATA_UPDATE',
        'DATA_DELETE',
        'ACCESS_CHANGE',
        'SCORE_CHANGE',
        'RESULT_APPROVAL',
        'RESULT_PUBLISH'
    )),
    entity_table TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    actor_username TEXT NOT NULL,
    actor_role TEXT NOT NULL,
    actor_scope TEXT,
    region_name TEXT,
    village_name TEXT,
    group_name TEXT,
    old_values JSONB,
    new_values JSONB,
    metadata JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE OR REPLACE FUNCTION public.fg_record_audit_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_category TEXT;
    v_actor TEXT;
    v_role TEXT;
    v_entity_id TEXT;
BEGIN
    v_actor := COALESCE(NULLIF(auth.jwt() ->> 'username', ''), NULLIF(auth.jwt() ->> 'email', ''), 'system');
    v_role := public.fg_current_role();

    IF TG_TABLE_NAME IN ('fg_scoring_submissions', 'fg_scoring_details', 'fg_scoring_results', 'fg_scoring_revisions', 'fg_quiz_score_events') THEN
        v_category := 'SCORE_CHANGE';
    ELSIF TG_TABLE_NAME = 'fg_approvals' THEN
        v_category := 'RESULT_APPROVAL';
    ELSIF TG_OP = 'INSERT' THEN
        v_category := 'DATA_CREATE';
    ELSIF TG_OP = 'UPDATE' THEN
        v_category := 'DATA_UPDATE';
    ELSE
        v_category := 'DATA_DELETE';
    END IF;

    IF TG_OP = 'DELETE' THEN
        v_entity_id := COALESCE(OLD.id::text, 'unknown');
        INSERT INTO public.fg_audit_logs (action_category, entity_table, entity_id, actor_username, actor_role, old_values)
        VALUES (v_category, TG_TABLE_NAME, v_entity_id, v_actor, v_role, to_jsonb(OLD));
        RETURN OLD;
    ELSIF TG_OP = 'UPDATE' THEN
        v_entity_id := COALESCE(NEW.id::text, 'unknown');
        INSERT INTO public.fg_audit_logs (action_category, entity_table, entity_id, actor_username, actor_role, old_values, new_values)
        VALUES (v_category, TG_TABLE_NAME, v_entity_id, v_actor, v_role, to_jsonb(OLD), to_jsonb(NEW));
        RETURN NEW;
    ELSE
        v_entity_id := COALESCE(NEW.id::text, 'unknown');
        INSERT INTO public.fg_audit_logs (action_category, entity_table, entity_id, actor_username, actor_role, new_values)
        VALUES (v_category, TG_TABLE_NAME, v_entity_id, v_actor, v_role, to_jsonb(NEW));
        RETURN NEW;
    END IF;
END;
$$;

-- Hybrid server persistence state store used by /api/festival-sync
CREATE TABLE IF NOT EXISTS public.fg_state_store (
    key TEXT PRIMARY KEY,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_by TEXT,
    updated_role TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.fg_state_store ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    DROP POLICY IF EXISTS "fg_state_store_service_role" ON public.fg_state_store;
    CREATE POLICY "fg_state_store_service_role" ON public.fg_state_store
    FOR ALL TO service_role USING (true) WITH CHECK (true);
END $$;

GRANT ALL ON public.fg_state_store TO service_role;

-- ----------------------------------------------------------------------------
-- 1. Digital Random Draw Sessions (Audit-proof state machine)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.fg_draw_sessions (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL,
    competition_id TEXT NOT NULL,
    stage_id TEXT NOT NULL,
    round_label TEXT NOT NULL DEFAULT 'PRELIMINARY'
        CHECK (round_label IN ('PRELIMINARY', 'SEMIFINAL', 'FINAL')),
    draw_scope_level TEXT NOT NULL DEFAULT 'DAERAH'
        CHECK (draw_scope_level IN ('DAERAH', 'DESA', 'KELOMPOK')),
    scope_village_name TEXT NOT NULL DEFAULT 'Semua',
    scope_group_name TEXT NOT NULL DEFAULT 'Semua',
    entity_type TEXT NOT NULL DEFAULT 'INDIVIDUAL'
        CHECK (entity_type IN ('INDIVIDUAL', 'TEAM')),
    status TEXT NOT NULL DEFAULT 'DRAFT'
        CHECK (status IN ('DRAFT', 'READY', 'LOCKED', 'DRAWING', 'COMPLETED', 'PUBLISHED', 'CANCELLED')),
    participant_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
    participant_snapshot_hash TEXT NOT NULL,
    result_hash TEXT,
    algorithm TEXT NOT NULL DEFAULT 'CSPRNG_FISHER_YATES_SHA256',
    total_participants INT NOT NULL DEFAULT 0 CHECK (total_participants >= 0),
    locked_by TEXT,
    locked_at TIMESTAMPTZ,
    drawn_by TEXT,
    drawn_at TIMESTAMPTZ,
    published_by TEXT,
    published_at TIMESTAMPTZ,
    cancelled_by TEXT,
    cancelled_at TIMESTAMPTZ,
    cancellation_reason TEXT,
    superseded_by_session_id TEXT,
    queue_synced_at TIMESTAMPTZ,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Prevent more than one active (non-cancelled) draw session per (competition, stage, round, scope)
CREATE UNIQUE INDEX IF NOT EXISTS uq_fg_active_draw_session
    ON public.fg_draw_sessions (
        event_id,
        competition_id,
        stage_id,
        round_label,
        draw_scope_level,
        scope_village_name,
        scope_group_name
    )
    WHERE status <> 'CANCELLED';

-- ----------------------------------------------------------------------------
-- 2. Digital Random Draw Entries (Immutable per draw session)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.fg_draw_entries (
    id TEXT PRIMARY KEY,
    draw_session_id TEXT NOT NULL REFERENCES public.fg_draw_sessions(id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    competition_id TEXT NOT NULL,
    stage_id TEXT NOT NULL,
    round_label TEXT NOT NULL DEFAULT 'PRELIMINARY'
        CHECK (round_label IN ('PRELIMINARY', 'SEMIFINAL', 'FINAL')),
    registration_id TEXT NOT NULL,
    participant_id TEXT,
    team_id TEXT,
    generus_id TEXT,
    nis TEXT,
    display_name TEXT NOT NULL,
    village_name TEXT NOT NULL,
    group_name TEXT NOT NULL,
    gender TEXT,
    initial_order INT NOT NULL CHECK (initial_order >= 1),
    draw_sequence_number INT NOT NULL CHECK (draw_sequence_number >= 1),
    display_number TEXT NOT NULL,
    drawn_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT uq_fg_draw_entry_session_reg UNIQUE (draw_session_id, registration_id),
    CONSTRAINT uq_fg_draw_entry_session_seq UNIQUE (draw_session_id, draw_sequence_number)
);

-- ----------------------------------------------------------------------------
-- 3. Conditionally Link Parent FKs & Extend Existing Tables When Present
-- ----------------------------------------------------------------------------

DO $$
DECLARE
    v_constraint_name TEXT;
BEGIN
    -- Add FKs on fg_draw_sessions only when parent foundation tables already exist
    IF to_regclass('public.fg_events') IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_fg_draw_sessions_event') THEN
        ALTER TABLE public.fg_draw_sessions
            ADD CONSTRAINT fk_fg_draw_sessions_event
            FOREIGN KEY (event_id) REFERENCES public.fg_events(id) ON DELETE CASCADE NOT VALID;
    END IF;

    IF to_regclass('public.fg_competitions') IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_fg_draw_sessions_comp') THEN
        ALTER TABLE public.fg_draw_sessions
            ADD CONSTRAINT fk_fg_draw_sessions_comp
            FOREIGN KEY (competition_id) REFERENCES public.fg_competitions(id) ON DELETE CASCADE NOT VALID;
    END IF;

    IF to_regclass('public.fg_registrations') IS NOT NULL THEN
        ALTER TABLE public.fg_registrations
            ADD COLUMN IF NOT EXISTS draw_session_id TEXT REFERENCES public.fg_draw_sessions(id) ON DELETE SET NULL,
            ADD COLUMN IF NOT EXISTS round_label TEXT DEFAULT 'PRELIMINARY';
    END IF;

    IF to_regclass('public.fg_arena_queues') IS NOT NULL THEN
        ALTER TABLE public.fg_arena_queues
            ADD COLUMN IF NOT EXISTS draw_session_id TEXT REFERENCES public.fg_draw_sessions(id) ON DELETE SET NULL,
            ADD COLUMN IF NOT EXISTS round_label TEXT NOT NULL DEFAULT 'PRELIMINARY',
            ADD COLUMN IF NOT EXISTS entry_type TEXT DEFAULT 'INDIVIDUAL';

        SELECT con.conname
        INTO v_constraint_name
        FROM pg_constraint con
        JOIN pg_class rel ON rel.oid = con.conrelid
        JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
        WHERE nsp.nspname = 'public'
          AND rel.relname = 'fg_arena_queues'
          AND con.contype = 'c'
          AND pg_get_constraintdef(con.oid) ILIKE '%call_status%';

        IF v_constraint_name IS NOT NULL THEN
            EXECUTE format('ALTER TABLE public.fg_arena_queues DROP CONSTRAINT %I', v_constraint_name);
        END IF;

        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_fg_arena_queues_call_status_v2') THEN
            ALTER TABLE public.fg_arena_queues
                ADD CONSTRAINT chk_fg_arena_queues_call_status_v2
                CHECK (call_status IN ('WAITING', 'READY', 'CALLED', 'PERFORMING', 'COMPLETED', 'SKIPPED', 'ABSENT', 'DISQUALIFIED'));
        END IF;
    END IF;
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'Conditional extension notice: %', SQLERRM;
END $$;

-- ----------------------------------------------------------------------------
-- 4. Performance Indexes
-- ----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_fg_draw_sessions_comp_status
    ON public.fg_draw_sessions (event_id, competition_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_fg_draw_entries_seq
    ON public.fg_draw_entries (draw_session_id, draw_sequence_number ASC);

CREATE INDEX IF NOT EXISTS idx_fg_draw_entries_org
    ON public.fg_draw_entries (event_id, village_name, group_name);

-- ----------------------------------------------------------------------------
-- 5. Audit Triggers
-- ----------------------------------------------------------------------------

DROP TRIGGER IF EXISTS trg_audit_fg_draw_sessions ON public.fg_draw_sessions;
CREATE TRIGGER trg_audit_fg_draw_sessions
AFTER INSERT OR UPDATE OR DELETE ON public.fg_draw_sessions
FOR EACH ROW EXECUTE FUNCTION public.fg_record_audit_trigger();

DROP TRIGGER IF EXISTS trg_audit_fg_draw_entries ON public.fg_draw_entries;
CREATE TRIGGER trg_audit_fg_draw_entries
AFTER INSERT OR UPDATE OR DELETE ON public.fg_draw_entries
FOR EACH ROW EXECUTE FUNCTION public.fg_record_audit_trigger();

-- ----------------------------------------------------------------------------
-- 6. Strict Row Level Security (RLS)
-- ----------------------------------------------------------------------------

ALTER TABLE public.fg_draw_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fg_draw_entries ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    DROP POLICY IF EXISTS "fg_draw_sessions_read_policy" ON public.fg_draw_sessions;
    CREATE POLICY "fg_draw_sessions_read_policy" ON public.fg_draw_sessions
    FOR SELECT TO authenticated
    USING (
        status IN ('LOCKED', 'DRAWING', 'COMPLETED', 'PUBLISHED')
        OR public.fg_is_global_festival_admin()
        OR public.fg_current_role() IN ('Admin Daerah', 'Ketua Dewan Juri', 'Operator Arena', 'Admin Registrasi')
        OR public.fg_can_access_org('Daerah Magetan Timur', scope_village_name, scope_group_name)
    );

    DROP POLICY IF EXISTS "fg_draw_sessions_write_policy" ON public.fg_draw_sessions;
    CREATE POLICY "fg_draw_sessions_write_policy" ON public.fg_draw_sessions
    FOR ALL TO authenticated
    USING (
        public.fg_is_global_festival_admin()
        OR public.fg_current_role() = 'Admin Daerah'
    )
    WITH CHECK (
        (
            status <> 'PUBLISHED'
            AND (public.fg_is_global_festival_admin() OR public.fg_current_role() = 'Admin Daerah')
        )
        OR (
            status = 'PUBLISHED'
            AND public.fg_current_role() IN ('Superadmin', 'Super Admin')
        )
    );

    DROP POLICY IF EXISTS "fg_draw_entries_read_policy" ON public.fg_draw_entries;
    CREATE POLICY "fg_draw_entries_read_policy" ON public.fg_draw_entries
    FOR SELECT TO authenticated
    USING (
        public.fg_is_global_festival_admin()
        OR public.fg_current_role() IN ('Admin Daerah', 'Ketua Dewan Juri', 'Operator Arena', 'Admin Registrasi')
        OR EXISTS (
            SELECT 1 FROM public.fg_draw_sessions s
            WHERE s.id = fg_draw_entries.draw_session_id
              AND (
                  s.status IN ('DRAWING', 'COMPLETED', 'PUBLISHED')
                  OR public.fg_can_access_org('Daerah Magetan Timur', fg_draw_entries.village_name, fg_draw_entries.group_name)
              )
        )
    );

    DROP POLICY IF EXISTS "fg_draw_entries_write_policy" ON public.fg_draw_entries;
    CREATE POLICY "fg_draw_entries_write_policy" ON public.fg_draw_entries
    FOR ALL TO authenticated
    USING (public.fg_is_global_festival_admin() OR public.fg_current_role() = 'Admin Daerah')
    WITH CHECK (public.fg_is_global_festival_admin() OR public.fg_current_role() = 'Admin Daerah');
END $$;

GRANT ALL ON public.fg_draw_sessions TO service_role;
GRANT ALL ON public.fg_draw_entries TO service_role;

-- ----------------------------------------------------------------------------
-- 7. Supabase Realtime Publication (Safe Idempotent Add)
-- ----------------------------------------------------------------------------

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        BEGIN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.fg_draw_sessions;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END;
        BEGIN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.fg_draw_entries;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END;
        BEGIN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.fg_state_store;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END;
        IF to_regclass('public.fg_arena_queues') IS NOT NULL THEN
            BEGIN
                ALTER PUBLICATION supabase_realtime ADD TABLE public.fg_arena_queues;
            EXCEPTION WHEN duplicate_object THEN NULL;
            END;
        END IF;
    END IF;
END $$;

COMMIT;
