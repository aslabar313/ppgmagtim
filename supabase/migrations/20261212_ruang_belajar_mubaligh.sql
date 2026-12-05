-- ============================================================================
-- MIGRATION: 2026-12-12 RUANG BELAJAR MUBALIGH — PPG MAGTIM
-- Submodul resmi di bawah KEMUBALIGHAN PPG Magtim:
--   * Open Access (konten Published dapat diakses publik tanpa login)
--   * Curated Content Workflow (Draft -> Review -> Approved -> Published -> Archived)
--   * Akademi BCM (Bermain, Cerita, Menyanyi), Akademi Ilmu Islami (Tervalidasi)
--   * Islamic Learning Games (10 jenis permainan, anti double-submit, skor server)
--   * Upgrade Skill (7 kategori + latihan + batas kompetensi pembinaan)
--   * Akademi Wirausaha (7 level + Business Simulation Game terisolasi dari Kas PPG)
--   * Progress, Tugas Praktik, Portofolio, Penilaian Mentor, Sertifikat Internal,
--     Lesson Plan Generator, Tantangan Mingguan, Audit Log & Storage Aman
-- Strictly additive & idempotent (zero destructive drops on existing tables).
-- ============================================================================

-- 1. KATEGORI PEMBELAJARAN
CREATE TABLE IF NOT EXISTS public.learning_categories (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  pillar TEXT NOT NULL CHECK (pillar IN ('bcm', 'ilmu_islami', 'games', 'upgrade_skill', 'wirausaha')),
  sub_group TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT 'BookOpen',
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_learning_categories_pillar ON public.learning_categories (pillar, sort_order);

-- 2. KONTEN PEMBELAJARAN (WORKFLOW KURASI KETAT)
CREATE TABLE IF NOT EXISTS public.learning_contents (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  pillar TEXT NOT NULL CHECK (pillar IN ('bcm', 'ilmu_islami', 'games', 'upgrade_skill', 'wirausaha')),
  category_id TEXT REFERENCES public.learning_categories(id) ON DELETE SET NULL,
  sub_type TEXT NOT NULL DEFAULT 'article' CHECK (
    sub_type IN ('game_guide', 'story', 'song', 'article', 'skill_module', 'entrepreneur_lesson')
  ),
  target_users TEXT[] NOT NULL DEFAULT ARRAY['Generus', 'MT', 'MS', 'Pengurus', 'Umum']::TEXT[],
  age_group TEXT NOT NULL DEFAULT 'semua' CHECK (
    age_group IN ('caberawit', 'pra_remaja', 'muda_mudi', 'mt_ms', 'pengurus', 'semua')
  ),
  difficulty TEXT NOT NULL DEFAULT 'pemula' CHECK (difficulty IN ('pemula', 'menengah', 'lanjut')),
  body_markdown TEXT NOT NULL DEFAULT '',
  learning_objectives TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  moral_message TEXT NOT NULL DEFAULT '',
  facilitator_guide TEXT NOT NULL DEFAULT '',
  movement_guide TEXT NOT NULL DEFAULT '',
  rights_info TEXT NOT NULL DEFAULT '',
  duration_minutes INT NOT NULL DEFAULT 10 CHECK (duration_minutes >= 1),
  is_religious_content BOOLEAN NOT NULL DEFAULT false,
  religious_verification_level TEXT NOT NULL DEFAULT 'none' CHECK (
    religious_verification_level IN ('none', 'sumber_kuat', 'riwayat_diperselisihkan', 'cerita_populer_belum_verifikasi')
  ),
  ai_assisted_draft BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'Draft' CHECK (
    status IN ('Draft', 'Review', 'Approved', 'Published', 'Archived')
  ),
  current_version INT NOT NULL DEFAULT 1,
  author_username TEXT NOT NULL DEFAULT 'system',
  reviewer_username TEXT,
  approver_username TEXT,
  review_notes TEXT NOT NULL DEFAULT '',
  published_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ,
  view_count INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_learning_contents_public ON public.learning_contents (status, pillar, age_group, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_learning_contents_cat ON public.learning_contents (category_id, status);

-- 3. RIWAYAT VERSI KONTEN (IMMUTABLE SNAPSHOT)
CREATE TABLE IF NOT EXISTS public.learning_content_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  content_id TEXT NOT NULL REFERENCES public.learning_contents(id) ON DELETE CASCADE,
  version_number INT NOT NULL,
  snapshot JSONB NOT NULL,
  change_summary TEXT NOT NULL DEFAULT '',
  changed_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (content_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_learning_versions_content ON public.learning_content_versions (content_id, version_number DESC);

-- 4. SUMBER & REFERENSI AGAMA / KURIKULUM
CREATE TABLE IF NOT EXISTS public.learning_sources (
  id TEXT PRIMARY KEY,
  content_id TEXT NOT NULL REFERENCES public.learning_contents(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL CHECK (
    source_type IN ('quran', 'hadis', 'kitab', 'buku', 'modul_kurikulum', 'referensi_umum')
  ),
  citation_title TEXT NOT NULL,
  quran_surah_ayat TEXT NOT NULL DEFAULT '',
  hadis_narrator_and_quality TEXT NOT NULL DEFAULT '',
  reliability_note TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_learning_sources_content ON public.learning_sources (content_id);

-- 5. MEDIA PEMBELAJARAN
CREATE TABLE IF NOT EXISTS public.learning_media (
  id TEXT PRIMARY KEY,
  content_id TEXT NOT NULL REFERENCES public.learning_contents(id) ON DELETE CASCADE,
  media_type TEXT NOT NULL CHECK (media_type IN ('image', 'audio', 'video', 'document')),
  title TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  storage_path TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL DEFAULT '',
  file_size_bytes BIGINT NOT NULL DEFAULT 0,
  alt_text TEXT NOT NULL DEFAULT '',
  transcript TEXT NOT NULL DEFAULT '',
  rights_license TEXT NOT NULL DEFAULT '',
  is_verified_playable BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_learning_media_content ON public.learning_media (content_id);

-- 6. KUIS & BANK SOAL ISLAMIC LEARNING GAMES
CREATE TABLE IF NOT EXISTS public.learning_quizzes (
  id TEXT PRIMARY KEY,
  content_id TEXT REFERENCES public.learning_contents(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  category_slug TEXT NOT NULL DEFAULT 'umum',
  age_group TEXT NOT NULL DEFAULT 'semua',
  difficulty TEXT NOT NULL DEFAULT 'pemula' CHECK (difficulty IN ('pemula', 'menengah', 'lanjut')),
  time_limit_seconds INT NOT NULL DEFAULT 180 CHECK (time_limit_seconds >= 30),
  is_public BOOLEAN NOT NULL DEFAULT true,
  status TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Review', 'Approved', 'Published', 'Archived')),
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.learning_questions (
  id TEXT PRIMARY KEY,
  quiz_id TEXT NOT NULL REFERENCES public.learning_quizzes(id) ON DELETE CASCADE,
  game_type TEXT NOT NULL CHECK (
    game_type IN (
      'cerdas_cermat', 'tebak_tokoh', 'susun_kisah', 'tebak_gambar', 'benar_salah',
      'puzzle_hijaiyah', 'memory_match', 'roda_ilmu', 'battle_quiz', 'pilihan_ganda'
    )
  ),
  prompt TEXT NOT NULL,
  media_hint TEXT NOT NULL DEFAULT '',
  options JSONB NOT NULL DEFAULT '[]'::jsonb,
  correct_answer TEXT NOT NULL,
  explanation TEXT NOT NULL DEFAULT '',
  difficulty TEXT NOT NULL DEFAULT 'pemula' CHECK (difficulty IN ('pemula', 'menengah', 'lanjut')),
  points INT NOT NULL DEFAULT 10 CHECK (points > 0),
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_learning_questions_quiz ON public.learning_questions (quiz_id, game_type, sort_order);

-- 7. SESI PERMAINAN, JAWABAN (ANTI DOUBLE-SUBMIT) & HASIL SERVER-SIDE
CREATE TABLE IF NOT EXISTS public.learning_game_sessions (
  id TEXT PRIMARY KEY,
  quiz_id TEXT REFERENCES public.learning_quizzes(id) ON DELETE SET NULL,
  game_type TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('latihan_mandiri', 'kelas_bersama', 'kompetisi_kelompok', 'tantangan')),
  title TEXT NOT NULL DEFAULT '',
  participant_type TEXT NOT NULL DEFAULT 'individu' CHECK (participant_type IN ('individu', 'tim')),
  team_name TEXT NOT NULL DEFAULT '',
  kelompok_id TEXT,
  username TEXT,
  is_anonymous BOOLEAN NOT NULL DEFAULT true,
  duration_seconds INT NOT NULL DEFAULT 180,
  question_order JSONB NOT NULL DEFAULT '[]'::jsonb,
  total_questions INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'COMPLETED')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  ended_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.learning_answers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id TEXT NOT NULL REFERENCES public.learning_game_sessions(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES public.learning_questions(id) ON DELETE CASCADE,
  selected_answer TEXT NOT NULL,
  is_correct BOOLEAN NOT NULL,
  points_awarded INT NOT NULL DEFAULT 0,
  answered_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (session_id, question_id)
);

CREATE TABLE IF NOT EXISTS public.learning_game_results (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL UNIQUE REFERENCES public.learning_game_sessions(id) ON DELETE CASCADE,
  username TEXT,
  is_anonymous BOOLEAN NOT NULL DEFAULT true,
  team_name TEXT NOT NULL DEFAULT '',
  kelompok_id TEXT,
  correct_count INT NOT NULL DEFAULT 0,
  total_questions INT NOT NULL DEFAULT 0,
  accuracy_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
  raw_score INT NOT NULL DEFAULT 0,
  final_score INT NOT NULL DEFAULT 0,
  duration_used_seconds INT NOT NULL DEFAULT 0,
  verified_server_side BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_learning_game_results_board ON public.learning_game_results (final_score DESC, accuracy_pct DESC, created_at DESC);

-- 8. JALUR PEMBELAJARAN, ENROLLMENT & PROGRES PENGGUNA LOGIN
CREATE TABLE IF NOT EXISTS public.learning_paths (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  target_level TEXT NOT NULL CHECK (
    target_level IN ('Pemula', 'Berkembang', 'Terampil', 'Fasilitator', 'Mentor/Pelatih')
  ),
  required_content_ids TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  required_min_quiz_score NUMERIC(5,2) NOT NULL DEFAULT 70,
  requires_practice BOOLEAN NOT NULL DEFAULT false,
  requires_mentor_validation BOOLEAN NOT NULL DEFAULT false,
  sort_order INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.learning_enrollments (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  path_id TEXT NOT NULL REFERENCES public.learning_paths(id) ON DELETE CASCADE,
  current_level TEXT NOT NULL DEFAULT 'Pemula',
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'COMPLETED')),
  enrolled_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (username, path_id)
);

CREATE TABLE IF NOT EXISTS public.learning_progress (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  content_id TEXT NOT NULL REFERENCES public.learning_contents(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed')),
  progress_pct INT NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100),
  last_position_sec INT NOT NULL DEFAULT 0,
  quiz_best_score NUMERIC(5,2) NOT NULL DEFAULT 0,
  practice_completed BOOLEAN NOT NULL DEFAULT false,
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (username, content_id)
);

CREATE INDEX IF NOT EXISTS idx_learning_progress_user ON public.learning_progress (username, status);

-- 9. TUGAS PRAKTIK, PORTOFOLIO & PENILAIAN MENTOR (PRIVAT / TERBATAS)
CREATE TABLE IF NOT EXISTS public.learning_assignments (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  pillar TEXT NOT NULL,
  skill_category TEXT NOT NULL DEFAULT '',
  module_content_id TEXT REFERENCES public.learning_contents(id) ON DELETE SET NULL,
  deadline_at TIMESTAMPTZ,
  requires_upload BOOLEAN NOT NULL DEFAULT false,
  allow_optional_media BOOLEAN NOT NULL DEFAULT true,
  max_file_mb INT NOT NULL DEFAULT 10,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.learning_submissions (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL REFERENCES public.learning_assignments(id) ON DELETE CASCADE,
  username TEXT NOT NULL,
  owner_role TEXT NOT NULL,
  kelompok_id TEXT,
  title TEXT NOT NULL,
  text_response TEXT NOT NULL DEFAULT '',
  media_storage_path TEXT NOT NULL DEFAULT '',
  media_mime_type TEXT NOT NULL DEFAULT '',
  revision_number INT NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED', 'REVISION_REQUESTED', 'APPROVED')),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_learning_submissions_owner ON public.learning_submissions (username, assignment_id);

CREATE TABLE IF NOT EXISTS public.learning_assessments (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES public.learning_submissions(id) ON DELETE CASCADE,
  mentor_username TEXT NOT NULL,
  mentor_role TEXT NOT NULL,
  score INT NOT NULL CHECK (score BETWEEN 0 AND 100),
  competency_level TEXT NOT NULL DEFAULT 'Berkembang',
  feedback_notes TEXT NOT NULL DEFAULT '',
  is_approved BOOLEAN NOT NULL DEFAULT false,
  assessed_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 10. SERTIFIKAT PENYELESAIAN PEMBELAJARAN INTERNAL PPG MAGTIM
CREATE TABLE IF NOT EXISTS public.learning_certificates (
  id TEXT PRIMARY KEY,
  certificate_number TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL,
  full_name TEXT NOT NULL,
  path_id TEXT NOT NULL REFERENCES public.learning_paths(id) ON DELETE RESTRICT,
  competency_level TEXT NOT NULL,
  certificate_title TEXT NOT NULL DEFAULT 'Sertifikat Penyelesaian Pembelajaran Internal PPG Magtim',
  quiz_avg NUMERIC(5,2) NOT NULL DEFAULT 0,
  practice_score NUMERIC(5,2) NOT NULL DEFAULT 0,
  validated_by TEXT NOT NULL,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (username, path_id)
);

-- 11. TANTANGAN MINGGUAN & PENYERAHAN
CREATE TABLE IF NOT EXISTS public.learning_challenges (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  period_label TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  pillar TEXT NOT NULL,
  instructions TEXT NOT NULL,
  max_points INT NOT NULL DEFAULT 100,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CLOSED')),
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.learning_challenge_submissions (
  id TEXT PRIMARY KEY,
  challenge_id TEXT NOT NULL REFERENCES public.learning_challenges(id) ON DELETE CASCADE,
  username TEXT NOT NULL,
  kelompok_id TEXT,
  submission_notes TEXT NOT NULL,
  score INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED', 'EVALUATED')),
  evaluated_by TEXT,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (challenge_id, username)
);

-- 12. LESSON PLAN GENERATOR (MT/MS)
CREATE TABLE IF NOT EXISTS public.learning_lesson_plans (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  theme TEXT NOT NULL,
  bcm_category TEXT NOT NULL DEFAULT 'Bermain-Cerita-Menyanyi',
  age_group TEXT NOT NULL DEFAULT 'caberawit',
  participant_count INT NOT NULL DEFAULT 15,
  duration_minutes INT NOT NULL DEFAULT 30,
  learning_objectives TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  materials_needed TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  timeline_steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  evaluation_method TEXT NOT NULL DEFAULT '',
  closing_message TEXT NOT NULL DEFAULT '',
  is_ai_draft BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Published')),
  owner_username TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 13. SIMULASI BISNIS AKADEMI WIRAUSAHA (TERISOLASI TOTAL DARI KAS PPG)
CREATE TABLE IF NOT EXISTS public.learning_business_simulations (
  id TEXT PRIMARY KEY,
  username TEXT,
  is_anonymous BOOLEAN NOT NULL DEFAULT true,
  business_type TEXT NOT NULL,
  scenario_key TEXT NOT NULL,
  decisions JSONB NOT NULL,
  results JSONB NOT NULL,
  evaluation_feedback JSONB NOT NULL,
  is_practice_only BOOLEAN NOT NULL DEFAULT true CHECK (is_practice_only = true),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 14. PENUGASAN EDITOR/REVIEWER CMS, RIWAYAT REVIEW & AUDIT LOG
CREATE TABLE IF NOT EXISTS public.learning_cms_roles (
  username TEXT PRIMARY KEY,
  cms_role TEXT NOT NULL CHECK (cms_role IN ('editor', 'reviewer', 'publisher')),
  assigned_by TEXT NOT NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.learning_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  content_id TEXT NOT NULL REFERENCES public.learning_contents(id) ON DELETE CASCADE,
  reviewer_username TEXT NOT NULL,
  from_status TEXT NOT NULL,
  to_status TEXT NOT NULL,
  decision_note TEXT NOT NULL DEFAULT '',
  religious_check_passed BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.learning_activity_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_username TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action_type TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_learning_activity_logs_time ON public.learning_activity_logs (created_at DESC);

-- 15. STORAGE BUCKETS (MEDIA PUBLIK TERVERIFIKASI & TUGAS PRIVAT)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  (
    'ruang-belajar-media',
    'ruang-belajar-media',
    true,
    15728640,
    ARRAY['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml', 'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav', 'video/mp4', 'application/pdf']
  ),
  (
    'ruang-belajar-submissions',
    'ruang-belajar-submissions',
    false,
    15728640,
    ARRAY['image/png', 'image/jpeg', 'image/webp', 'audio/mpeg', 'audio/mp4', 'video/mp4', 'application/pdf']
  )
ON CONFLICT (id) DO NOTHING;

-- 16. RLS KETAT (OPEN ACCESS HANYA UNTUK PUBLISHED; ZERO ANON WRITE)
ALTER TABLE public.learning_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_contents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_content_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_quizzes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_game_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_game_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_paths ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_assessments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_certificates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_challenge_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_lesson_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_business_simulations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_cms_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_activity_logs ENABLE ROW LEVEL SECURITY;

-- Revoke writes from anon across all tables
REVOKE INSERT, UPDATE, DELETE ON
  public.learning_categories, public.learning_contents, public.learning_content_versions,
  public.learning_sources, public.learning_media, public.learning_quizzes,
  public.learning_questions, public.learning_game_sessions, public.learning_answers,
  public.learning_game_results, public.learning_paths, public.learning_enrollments,
  public.learning_progress, public.learning_assignments, public.learning_submissions,
  public.learning_assessments, public.learning_certificates, public.learning_challenges,
  public.learning_challenge_submissions, public.learning_lesson_plans,
  public.learning_business_simulations, public.learning_cms_roles,
  public.learning_reviews, public.learning_activity_logs
FROM anon;

-- Grant full control to service_role (server API route)
GRANT ALL ON
  public.learning_categories, public.learning_contents, public.learning_content_versions,
  public.learning_sources, public.learning_media, public.learning_quizzes,
  public.learning_questions, public.learning_game_sessions, public.learning_answers,
  public.learning_game_results, public.learning_paths, public.learning_enrollments,
  public.learning_progress, public.learning_assignments, public.learning_submissions,
  public.learning_assessments, public.learning_certificates, public.learning_challenges,
  public.learning_challenge_submissions, public.learning_lesson_plans,
  public.learning_business_simulations, public.learning_cms_roles,
  public.learning_reviews, public.learning_activity_logs
TO service_role;

DO $$
BEGIN
  -- Public read ONLY on Published contents & related public entities
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'rb_categories_public_read' AND tablename = 'learning_categories') THEN
    CREATE POLICY "rb_categories_public_read" ON public.learning_categories FOR SELECT TO anon, authenticated USING (is_active = true);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'rb_contents_published_read' AND tablename = 'learning_contents') THEN
    CREATE POLICY "rb_contents_published_read" ON public.learning_contents
      FOR SELECT TO anon, authenticated
      USING (
        status = 'Published'
        OR public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'rb_sources_published_read' AND tablename = 'learning_sources') THEN
    CREATE POLICY "rb_sources_published_read" ON public.learning_sources
      FOR SELECT TO anon, authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.learning_contents c
          WHERE c.id = content_id AND (
            c.status = 'Published'
            OR public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
          )
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'rb_media_published_read' AND tablename = 'learning_media') THEN
    CREATE POLICY "rb_media_published_read" ON public.learning_media
      FOR SELECT TO anon, authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.learning_contents c
          WHERE c.id = content_id AND (
            c.status = 'Published'
            OR public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
          )
        )
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'rb_quizzes_published_read' AND tablename = 'learning_quizzes') THEN
    CREATE POLICY "rb_quizzes_published_read" ON public.learning_quizzes
      FOR SELECT TO anon, authenticated
      USING (
        (status = 'Published' AND is_public = true)
        OR public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'rb_paths_public_read' AND tablename = 'learning_paths') THEN
    CREATE POLICY "rb_paths_public_read" ON public.learning_paths FOR SELECT TO anon, authenticated USING (true);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'rb_challenges_public_read' AND tablename = 'learning_challenges') THEN
    CREATE POLICY "rb_challenges_public_read" ON public.learning_challenges
      FOR SELECT TO anon, authenticated
      USING (
        status = 'ACTIVE'
        OR public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah')
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'rb_submissions_owner_or_mentor' AND tablename = 'learning_submissions') THEN
    CREATE POLICY "rb_submissions_owner_or_mentor" ON public.learning_submissions
      FOR SELECT TO authenticated
      USING (
        username = (auth.jwt() ->> 'username')
        OR public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah', 'Pengajar')
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'rb_cms_daerah_write' AND tablename = 'learning_contents') THEN
    CREATE POLICY "rb_cms_daerah_write" ON public.learning_contents
      FOR ALL TO authenticated
      USING (public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah'))
      WITH CHECK (public.current_trusted_role() IN ('Super Admin', 'Superadmin', 'Admin Daerah', 'Pengurus Daerah'));
  END IF;
END $$;
