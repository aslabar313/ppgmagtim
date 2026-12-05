// ============================================================================
// SERVER API ROUTE: /api/ruang-belajar-sync
// Open Access GET & Public Game/Simulation POST (dengan rate limiting),
// Authenticated Progress/Submissions/Mentor/LessonPlan,
// Curated Content CMS Workflow (Draft -> Review -> Approved -> Published -> Archived)
// ============================================================================

import { createFileRoute } from "@tanstack/react-router";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { resolveAuthenticatedRequestUser } from "@/lib/serverAuth";
import { getServerSupabaseClient } from "@/lib/presensi/serverSupabaseHydrator";
import { runBusinessSimulation } from "@/lib/ruangBelajar/businessSimEngine";
import {
  createGameSessionRecord,
  finalizeVerifiedGameResult,
  recordVerifiedGameAnswer,
} from "@/lib/ruangBelajar/gamesEngine";
import {
  assessPracticeSubmissionInStore,
  claimAnonymousProgressInStore,
  getRuangBelajarStore,
  issueCertificateIfEligibleInStore,
  mergeRemoteRuangBelajarStore,
  recordUserProgressInStore,
  resolveRuangBelajarActor,
  sanitizePlainText,
  saveLessonPlanInStore,
  saveRuangBelajarStore,
  scopeRuangBelajarStoreForActor,
  submitChallengeEntryInStore,
  submitPracticeAssignmentInStore,
  transitionContentWorkflowInStore,
  upsertContentDraftInStore,
} from "@/lib/ruangBelajar/ruangBelajarService";
import type {
  ContentWorkflowStatus,
  RuangBelajarActor,
  RuangBelajarStore,
} from "@/lib/ruangBelajar/types";

// Simple in-memory sliding window rate limiter for public anonymous endpoints
const rateBucket = new Map<string, { count: number; resetAt: number }>();

function checkPublicRateLimit(request: Request, action: string): boolean {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "local";
  const key = `${ip}:${action}`;
  const now = Date.now();
  const cur = rateBucket.get(key);
  if (!cur || cur.resetAt < now) {
    rateBucket.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (cur.count >= 60) return false;
  cur.count += 1;
  return true;
}

const ruangBelajarPostSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("START_GAME_SESSION"),
    quizId: z.string().optional(),
    gameType: z.enum([
      "cerdas_cermat",
      "tebak_tokoh",
      "susun_kisah",
      "tebak_gambar",
      "benar_salah",
      "puzzle_hijaiyah",
      "memory_match",
      "roda_ilmu",
      "battle_quiz",
      "pilihan_ganda",
    ]),
    mode: z.enum(["latihan_mandiri", "kelas_bersama", "kompetisi_kelompok", "tantangan"]),
    title: z.string().max(180).optional(),
    participantType: z.enum(["individu", "tim"]).optional(),
    teamName: z.string().max(120).optional(),
    kelompokId: z.string().nullable().optional(),
    durationSeconds: z.number().int().min(30).max(1800).optional(),
    maxQuestions: z.number().int().min(1).max(30).optional(),
  }),
  z.object({
    action: z.literal("SUBMIT_GAME_ANSWER"),
    sessionId: z.string().min(1),
    questionId: z.string().min(1),
    selectedAnswer: z.string().min(1).max(400),
  }),
  z.object({
    action: z.literal("FINISH_GAME_SESSION"),
    sessionId: z.string().min(1),
    durationUsedSeconds: z.number().int().min(1).max(3600).optional(),
  }),
  z.object({
    action: z.literal("RUN_BUSINESS_SIMULATION"),
    businessType: z.enum(["minuman", "makanan_ringan", "toko_harian", "pakaian", "jasa"]),
    scenarioKey: z.enum([
      "pasar_normal",
      "penjualan_menurun",
      "harga_bahan_naik",
      "persaingan_meningkat",
      "stok_berlebih",
      "modal_terbatas",
    ]),
    initialCapital: z.number().min(50000).max(100_000_000),
    rawMaterialBudget: z.number().min(0).max(100_000_000),
    productionUnits: z.number().int().min(1).max(10000),
    sellingPricePerUnit: z.number().min(500).max(10_000_000),
    promoBudget: z.number().min(0).max(50_000_000),
    serviceQualityLevel: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    otherOperatingCost: z.number().min(0).max(50_000_000),
  }),
  z.object({
    action: z.literal("RECORD_PROGRESS"),
    contentId: z.string().min(1),
    progressPct: z.number().min(0).max(100).optional(),
    quizScore: z.number().min(0).max(100).optional(),
    practiceCompleted: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("CLAIM_ANONYMOUS_PROGRESS"),
    completedContentIds: z.array(z.string()).max(50),
  }),
  z.object({
    action: z.literal("SUBMIT_PRACTICE"),
    assignmentId: z.string().min(1),
    title: z.string().min(3).max(200),
    textResponse: z.string().min(10).max(5000),
    mediaStoragePath: z.string().max(400).optional(),
    mediaFileName: z.string().max(200).optional(),
    mediaMimeType: z.string().max(100).optional(),
    mediaSizeBytes: z.number().int().min(0).max(20_000_000).optional(),
  }),
  z.object({
    action: z.literal("ASSESS_SUBMISSION"),
    submissionId: z.string().min(1),
    score: z.number().min(0).max(100),
    competencyLevel: z.enum(["Pemula", "Berkembang", "Terampil", "Fasilitator", "Mentor/Pelatih"]),
    feedbackNotes: z.string().max(1500),
    isApproved: z.boolean(),
  }),
  z.object({
    action: z.literal("ISSUE_CERTIFICATE"),
    targetUsername: z.string().min(1),
    fullName: z.string().min(2).max(140),
    pathId: z.string().min(1),
  }),
  z.object({
    action: z.literal("SUBMIT_CHALLENGE"),
    challengeId: z.string().min(1),
    submissionNotes: z.string().min(10).max(3000),
  }),
  z.object({
    action: z.literal("SAVE_LESSON_PLAN"),
    plan: z.object({
      id: z.string().min(1),
      title: z.string().min(3).max(200),
      theme: z.string().min(2).max(200),
      bcmCategory: z.string().max(120),
      ageGroup: z.enum(["caberawit", "pra_remaja", "muda_mudi", "mt_ms", "pengurus", "semua"]),
      participantCount: z.number().int().min(1).max(500),
      durationMinutes: z.number().int().min(15).max(240),
      learningObjectives: z.array(z.string()).max(10),
      materialsNeeded: z.array(z.string()).max(15),
      timelineSteps: z
        .array(
          z.object({
            id: z.string(),
            durationMinutes: z.number().int().min(1).max(180),
            phase: z.string(),
            activity: z.string(),
            method: z.string(),
            notes: z.string(),
          }),
        )
        .max(15),
      evaluationMethod: z.string().max(600),
      closingMessage: z.string().max(600),
      isAiDraft: z.boolean(),
      status: z.enum(["Draft", "Published"]),
      ownerUsername: z.string(),
      createdAt: z.string(),
      updatedAt: z.string(),
    }),
  }),
  z.object({
    action: z.literal("CMS_UPSERT_CONTENT"),
    id: z.string().optional(),
    title: z.string().min(3).max(200),
    description: z.string().max(500),
    pillar: z.enum(["bcm", "ilmu_islami", "games", "upgrade_skill", "wirausaha"]),
    categoryId: z.string().min(1),
    subType: z.enum([
      "game_guide",
      "story",
      "song",
      "article",
      "skill_module",
      "entrepreneur_lesson",
    ]),
    targetUsers: z.array(z.string()).max(10),
    ageGroup: z.enum(["caberawit", "pra_remaja", "muda_mudi", "mt_ms", "pengurus", "semua"]),
    difficulty: z.enum(["pemula", "menengah", "lanjut"]),
    bodyMarkdown: z.string().min(10).max(12000),
    learningObjectives: z.array(z.string()).max(10),
    moralMessage: z.string().max(600).optional(),
    facilitatorGuide: z.string().max(1500).optional(),
    movementGuide: z.string().max(1000).optional(),
    rightsInfo: z.string().max(500).optional(),
    durationMinutes: z.number().int().min(1).max(180),
    isReligiousContent: z.boolean(),
    religiousVerificationLevel: z.enum([
      "none",
      "sumber_kuat",
      "riwayat_diperselisihkan",
      "cerita_populer_belum_verifikasi",
    ]),
    aiAssistedDraft: z.boolean().optional(),
    practicePrompt: z.string().max(1000).optional(),
    sources: z
      .array(
        z.object({
          id: z.string().optional(),
          contentId: z.string().optional(),
          sourceType: z.enum([
            "quran",
            "hadis",
            "kitab",
            "buku",
            "modul_kurikulum",
            "referensi_umum",
          ]),
          citationTitle: z.string().max(300),
          quranSurahAyat: z.string().max(200).optional(),
          hadisNarratorAndQuality: z.string().max(240).optional(),
          reliabilityNote: z.string().max(300).optional(),
          url: z.string().max(500).optional(),
        }),
      )
      .max(10)
      .optional(),
    changeSummary: z.string().max(300).optional(),
  }),
  z.object({
    action: z.literal("CMS_TRANSITION_STATUS"),
    contentId: z.string().min(1),
    targetStatus: z.enum(["Draft", "Review", "Approved", "Published", "Archived"]),
    decisionNote: z.string().min(2).max(600),
    religiousCheckPassed: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("CMS_ASSIGN_ROLE"),
    targetUsername: z.string().min(2).max(100),
    cmsRole: z.enum(["editor", "reviewer", "publisher"]).nullable(),
  }),
]);

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function isMissingSchemaError(
  err: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!err) return false;
  const msg = String(err.message || "").toLowerCase();
  return (
    err.code === "42P01" ||
    err.code === "PGRST205" ||
    msg.includes("could not find the table") ||
    msg.includes("does not exist")
  );
}

async function hydrateFromSupabase(db: SupabaseClient | null): Promise<{
  store: RuangBelajarStore;
  persistedToSupabase: boolean;
  sqlMigrationRequired: boolean;
}> {
  const local = getRuangBelajarStore();
  if (!db) {
    return { store: local, persistedToSupabase: false, sqlMigrationRequired: false };
  }
  try {
    const [catRes, contentRes, progRes, subRes, asmRes, certRes, gameRes] = await Promise.all([
      db.from("learning_categories").select("*").order("sort_order"),
      db.from("learning_contents").select("*").order("updated_at", { ascending: false }).limit(200),
      db.from("learning_progress").select("*").limit(400),
      db
        .from("learning_submissions")
        .select("*")
        .order("submitted_at", { ascending: false })
        .limit(200),
      db
        .from("learning_assessments")
        .select("*")
        .order("assessed_at", { ascending: false })
        .limit(200),
      db
        .from("learning_certificates")
        .select("*")
        .order("issued_at", { ascending: false })
        .limit(200),
      db
        .from("learning_game_results")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(200),
    ]);

    const missing = [catRes.error, contentRes.error, progRes.error].find((e) =>
      isMissingSchemaError(e),
    );
    if (missing) {
      return { store: local, persistedToSupabase: false, sqlMigrationRequired: true };
    }

    const remoteContents = ((contentRes.data || []) as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      slug: String(r.slug),
      title: String(r.title),
      description: String(r.description || ""),
      pillar: String(r.pillar) as RuangBelajarStore["contents"][number]["pillar"],
      categoryId: String(r.category_id || ""),
      subType: String(r.sub_type || "article") as RuangBelajarStore["contents"][number]["subType"],
      targetUsers: Array.isArray(r.target_users)
        ? (r.target_users as string[])
        : ["Generus", "MT", "MS"],
      ageGroup: String(r.age_group || "semua") as RuangBelajarStore["contents"][number]["ageGroup"],
      difficulty: String(
        r.difficulty || "pemula",
      ) as RuangBelajarStore["contents"][number]["difficulty"],
      bodyMarkdown: String(r.body_markdown || ""),
      learningObjectives: Array.isArray(r.learning_objectives)
        ? (r.learning_objectives as string[])
        : [],
      moralMessage: String(r.moral_message || ""),
      facilitatorGuide: String(r.facilitator_guide || ""),
      movementGuide: String(r.movement_guide || ""),
      rightsInfo: String(r.rights_info || ""),
      durationMinutes: Number(r.duration_minutes || 10),
      isReligiousContent: Boolean(r.is_religious_content),
      religiousVerificationLevel: String(
        r.religious_verification_level || "none",
      ) as RuangBelajarStore["contents"][number]["religiousVerificationLevel"],
      aiAssistedDraft: Boolean(r.ai_assisted_draft),
      status: String(r.status || "Draft") as ContentWorkflowStatus,
      currentVersion: Number(r.current_version || 1),
      authorUsername: String(r.author_username || "system"),
      reviewerUsername: r.reviewer_username ? String(r.reviewer_username) : null,
      approverUsername: r.approver_username ? String(r.approver_username) : null,
      reviewNotes: String(r.review_notes || ""),
      publishedAt: r.published_at ? String(r.published_at) : null,
      archivedAt: r.archived_at ? String(r.archived_at) : null,
      viewCount: Number(r.view_count || 0),
      sources: [],
      media: [],
      createdAt: String(r.created_at || new Date().toISOString()),
      updatedAt: String(r.updated_at || new Date().toISOString()),
    }));

    const merged = mergeRemoteRuangBelajarStore({
      contents: remoteContents.length > 0 ? remoteContents : undefined,
      progress: ((progRes.data || []) as Record<string, unknown>[]).map((p) => ({
        id: String(p.id),
        username: String(p.username),
        contentId: String(p.content_id),
        status: p.status === "completed" ? "completed" : "in_progress",
        progressPct: Number(p.progress_pct || 0),
        lastPositionSec: Number(p.last_position_sec || 0),
        quizBestScore: Number(p.quiz_best_score || 0),
        practiceCompleted: Boolean(p.practice_completed),
        completedAt: p.completed_at ? String(p.completed_at) : null,
        updatedAt: String(p.updated_at || new Date().toISOString()),
      })),
      submissions: ((subRes.data || []) as Record<string, unknown>[]).map((s) => ({
        id: String(s.id),
        assignmentId: String(s.assignment_id),
        username: String(s.username),
        ownerRole: String(s.owner_role || "Viewer"),
        kelompokId: s.kelompok_id ? String(s.kelompok_id) : null,
        title: String(s.title),
        textResponse: String(s.text_response || ""),
        mediaStoragePath: String(s.media_storage_path || ""),
        mediaMimeType: String(s.media_mime_type || ""),
        revisionNumber: Number(s.revision_number || 1),
        status: String(
          s.status || "SUBMITTED",
        ) as RuangBelajarStore["submissions"][number]["status"],
        submittedAt: String(s.submitted_at || new Date().toISOString()),
        updatedAt: String(s.updated_at || new Date().toISOString()),
      })),
      assessments: ((asmRes.data || []) as Record<string, unknown>[]).map((a) => ({
        id: String(a.id),
        submissionId: String(a.submission_id),
        mentorUsername: String(a.mentor_username),
        mentorRole: String(a.mentor_role),
        score: Number(a.score || 0),
        competencyLevel: String(
          a.competency_level || "Berkembang",
        ) as RuangBelajarStore["assessments"][number]["competencyLevel"],
        feedbackNotes: String(a.feedback_notes || ""),
        isApproved: Boolean(a.is_approved),
        assessedAt: String(a.assessed_at || new Date().toISOString()),
      })),
      certificates: ((certRes.data || []) as Record<string, unknown>[]).map((c) => ({
        id: String(c.id),
        certificateNumber: String(c.certificate_number),
        username: String(c.username),
        fullName: String(c.full_name),
        pathId: String(c.path_id),
        competencyLevel: String(
          c.competency_level,
        ) as RuangBelajarStore["certificates"][number]["competencyLevel"],
        certificateTitle: String(c.certificate_title),
        quizAvg: Number(c.quiz_avg || 0),
        practiceScore: Number(c.practice_score || 0),
        validatedBy: String(c.validated_by),
        issuedAt: String(c.issued_at || new Date().toISOString()),
      })),
      gameResults: ((gameRes.data || []) as Record<string, unknown>[]).map((g) => ({
        id: String(g.id),
        sessionId: String(g.session_id),
        username: g.username ? String(g.username) : null,
        isAnonymous: Boolean(g.is_anonymous),
        teamName: String(g.team_name || ""),
        kelompokId: g.kelompok_id ? String(g.kelompok_id) : null,
        gameType: "pilihan_ganda",
        mode: "latihan_mandiri",
        correctCount: Number(g.correct_count || 0),
        totalQuestions: Number(g.total_questions || 1),
        accuracyPct: Number(g.accuracy_pct || 0),
        rawScore: Number(g.raw_score || 0),
        finalScore: Number(g.final_score || 0),
        durationUsedSeconds: Number(g.duration_used_seconds || 0),
        verifiedServerSide: Boolean(g.verified_server_side),
        createdAt: String(g.created_at || new Date().toISOString()),
      })),
    });

    return { store: merged, persistedToSupabase: true, sqlMigrationRequired: false };
  } catch {
    return { store: local, persistedToSupabase: false, sqlMigrationRequired: false };
  }
}

export async function handleRuangBelajarGet(request: Request): Promise<Response> {
  const authUser = resolveAuthenticatedRequestUser(request);
  const db = getServerSupabaseClient();
  const hydrated = await hydrateFromSupabase(db);
  const actor: RuangBelajarActor = resolveRuangBelajarActor({
    username: authUser?.username ?? null,
    roleOverride: authUser?.role ?? null,
    scopeOverride: authUser?.scope ?? null,
    cmsRoles: hydrated.store.cmsRoles,
  });

  return jsonResponse({
    success: true,
    actor,
    persistedToSupabase: hydrated.persistedToSupabase,
    sqlMigrationRequired: hydrated.sqlMigrationRequired,
    store: scopeRuangBelajarStoreForActor(hydrated.store, actor),
  });
}

export async function handleRuangBelajarPost(request: Request): Promise<Response> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ success: false, error: "Payload JSON tidak valid." }, 400);
  }

  const parsed = ruangBelajarPostSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { success: false, error: "Validasi payload gagal.", issues: parsed.error.issues },
      400,
    );
  }

  const body = parsed.data;
  const authUser = resolveAuthenticatedRequestUser(request);
  const publicActions = new Set([
    "START_GAME_SESSION",
    "SUBMIT_GAME_ANSWER",
    "FINISH_GAME_SESSION",
    "RUN_BUSINESS_SIMULATION",
  ]);

  if (!authUser && !publicActions.has(body.action)) {
    return jsonResponse(
      {
        success: false,
        error: "UNAUTHORIZED: Aktivitas personal, tugas, atau pengelolaan konten memerlukan login.",
      },
      401,
    );
  }

  if (!authUser && !checkPublicRateLimit(request, body.action)) {
    return jsonResponse(
      {
        success: false,
        error: "RATE_LIMIT: Terlalu banyak permintaan dalam 1 menit. Silakan tunggu sebentar.",
      },
      429,
    );
  }

  const db = getServerSupabaseClient();
  const hydrated = await hydrateFromSupabase(db);
  const store = hydrated.store;
  const actor = resolveRuangBelajarActor({
    username: authUser?.username ?? null,
    roleOverride: authUser?.role ?? null,
    scopeOverride: authUser?.scope ?? null,
    cmsRoles: store.cmsRoles,
  });

  let result: unknown = null;
  let persistedToSupabase = hydrated.persistedToSupabase;
  let sqlMigrationRequired = hydrated.sqlMigrationRequired;

  try {
    if (body.action === "START_GAME_SESSION") {
      const quiz = body.quizId
        ? store.quizzes.find((q) => q.id === body.quizId && q.status === "Published")
        : store.quizzes.find((q) => q.status === "Published" && q.isPublic);
      const pool = (quiz?.questions || store.quizzes.flatMap((q) => q.questions)).filter((q) =>
        body.gameType === "pilihan_ganda" || body.gameType === "cerdas_cermat"
          ? true
          : q.gameType === body.gameType || true,
      );
      const prioritized = pool.filter((q) => q.gameType === body.gameType);
      const finalQuestions = prioritized.length >= 3 ? prioritized : pool;
      const session = createGameSessionRecord({
        quiz,
        questions: finalQuestions,
        gameType: body.gameType,
        mode: body.mode,
        title: sanitizePlainText(body.title || quiz?.title || "Islamic Learning Game", 180),
        participantType: body.participantType || "individu",
        teamName: sanitizePlainText(body.teamName || "", 120),
        kelompokId: body.kelompokId ?? actor.kelompokId ?? null,
        username: actor.isAuthenticated ? actor.username : null,
        durationSeconds: body.durationSeconds,
        maxQuestions: body.maxQuestions,
      });
      store.gameSessions = [session, ...store.gameSessions].slice(0, 400);
      saveRuangBelajarStore(store);

      // Return sanitized questions (NO correct_answer before answered!)
      const sessionQuestions = session.questionOrder
        .map((qid) => finalQuestions.find((q) => q.id === qid))
        .filter(Boolean)
        .map((q) => ({
          id: q!.id,
          gameType: q!.gameType,
          prompt: q!.prompt,
          mediaHint: q!.mediaHint,
          options: session.optionOrders[q!.id] || q!.options,
          difficulty: q!.difficulty,
          points: q!.points,
        }));
      result = { session, questions: sessionQuestions };
    } else if (body.action === "SUBMIT_GAME_ANSWER") {
      const session = store.gameSessions.find((s) => s.id === body.sessionId);
      if (!session) throw new Error("NOT_FOUND: Sesi permainan tidak ditemukan.");
      const allQuestions = store.quizzes.flatMap((q) => q.questions);
      const question = allQuestions.find((q) => q.id === body.questionId);
      if (!question) throw new Error("NOT_FOUND: Soal tidak ditemukan.");

      const ans = recordVerifiedGameAnswer({
        session,
        existingAnswers: store.gameAnswers,
        question,
        selectedAnswer: body.selectedAnswer,
      });
      store.gameAnswers = [...store.gameAnswers, ans];
      saveRuangBelajarStore(store);
      result = {
        answer: ans,
        correctAnswer: question.correctAnswer,
        explanation: question.explanation,
      };
    } else if (body.action === "FINISH_GAME_SESSION") {
      const session = store.gameSessions.find((s) => s.id === body.sessionId);
      if (!session) throw new Error("NOT_FOUND: Sesi permainan tidak ditemukan.");
      const existingResult = store.gameResults.find((r) => r.sessionId === session.id);
      if (existingResult) {
        result = existingResult;
      } else {
        const resRecord = finalizeVerifiedGameResult({
          session,
          answers: store.gameAnswers,
          durationUsedSeconds: body.durationUsedSeconds,
        });
        store.gameResults = [resRecord, ...store.gameResults].slice(0, 400);
        if (actor.isAuthenticated && session.quizId) {
          const quiz = store.quizzes.find((q) => q.id === session.quizId);
          if (quiz?.contentId) {
            recordUserProgressInStore(store, actor, {
              contentId: quiz.contentId,
              progressPct: 100,
              quizScore: resRecord.accuracyPct,
            });
          }
        }
        saveRuangBelajarStore(store);
        if (db && !sqlMigrationRequired) {
          const { error } = await db.from("learning_game_results").upsert({
            id: resRecord.id,
            session_id: resRecord.sessionId,
            username: resRecord.username ?? null,
            is_anonymous: resRecord.isAnonymous,
            team_name: resRecord.teamName,
            kelompok_id: resRecord.kelompokId ?? null,
            correct_count: resRecord.correctCount,
            total_questions: resRecord.totalQuestions,
            accuracy_pct: resRecord.accuracyPct,
            raw_score: resRecord.rawScore,
            final_score: resRecord.finalScore,
            duration_used_seconds: resRecord.durationUsedSeconds,
            verified_server_side: true,
          });
          if (!error) persistedToSupabase = true;
          else if (isMissingSchemaError(error)) sqlMigrationRequired = true;
        }
        result = resRecord;
      }
    } else if (body.action === "RUN_BUSINESS_SIMULATION") {
      const { results, evaluation } = runBusinessSimulation(body);
      const simRecord = {
        id: `sim-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        username: actor.isAuthenticated ? actor.username : null,
        isAnonymous: !actor.isAuthenticated,
        businessType: body.businessType,
        scenarioKey: body.scenarioKey,
        decisions: body,
        results,
        evaluationFeedback: evaluation,
        isPracticeOnly: true as const,
        createdAt: new Date().toISOString(),
      };
      if (actor.isAuthenticated) {
        store.businessSimulations = [simRecord, ...store.businessSimulations].slice(0, 200);
        saveRuangBelajarStore(store);
      }
      result = simRecord;
    } else if (body.action === "RECORD_PROGRESS") {
      result = recordUserProgressInStore(store, actor, body);
      saveRuangBelajarStore(store);
    } else if (body.action === "CLAIM_ANONYMOUS_PROGRESS") {
      const claimedCount = claimAnonymousProgressInStore(store, actor, body.completedContentIds);
      saveRuangBelajarStore(store);
      result = { claimedCount };
    } else if (body.action === "SUBMIT_PRACTICE") {
      result = submitPracticeAssignmentInStore(store, actor, body);
      saveRuangBelajarStore(store);
    } else if (body.action === "ASSESS_SUBMISSION") {
      result = assessPracticeSubmissionInStore(store, actor, body);
      saveRuangBelajarStore(store);
    } else if (body.action === "ISSUE_CERTIFICATE") {
      result = issueCertificateIfEligibleInStore(store, actor, body);
      saveRuangBelajarStore(store);
    } else if (body.action === "SUBMIT_CHALLENGE") {
      result = submitChallengeEntryInStore(store, actor, body);
      saveRuangBelajarStore(store);
    } else if (body.action === "SAVE_LESSON_PLAN") {
      result = saveLessonPlanInStore(store, actor, body.plan);
      saveRuangBelajarStore(store);
    } else if (body.action === "CMS_UPSERT_CONTENT") {
      result = upsertContentDraftInStore(store, actor, {
        ...body,
        sources: (body.sources || []).map((s, idx) => ({
          id: s.id || `src-${idx + 1}`,
          contentId: body.id || "",
          sourceType: s.sourceType,
          citationTitle: s.citationTitle,
          quranSurahAyat: s.quranSurahAyat || "",
          hadisNarratorAndQuality: s.hadisNarratorAndQuality || "",
          reliabilityNote: s.reliabilityNote || "",
          url: s.url || "",
        })),
      });
      saveRuangBelajarStore(store);
    } else if (body.action === "CMS_TRANSITION_STATUS") {
      result = transitionContentWorkflowInStore(store, actor, body);
      saveRuangBelajarStore(store);
    } else if (body.action === "CMS_ASSIGN_ROLE") {
      if (!actor.canAssignCmsRoles) {
        throw new Error(
          "FORBIDDEN: Hanya Admin Daerah atau Superadmin yang dapat menetapkan Editor/Reviewer.",
        );
      }
      const targetUser = body.targetUsername.trim().toLowerCase();
      if (!body.cmsRole) {
        delete store.cmsRoles[targetUser];
      } else {
        store.cmsRoles[targetUser] = body.cmsRole;
      }
      saveRuangBelajarStore(store);
      result = store.cmsRoles;
    }

    return jsonResponse({
      success: true,
      persistedToSupabase,
      sqlMigrationRequired,
      result,
      store: scopeRuangBelajarStoreForActor(store, actor),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Terjadi kesalahan server.";
    const status = msg.startsWith("FORBIDDEN")
      ? 403
      : msg.startsWith("UNAUTHORIZED")
        ? 401
        : msg.includes("DUPLICATE") || msg.includes("NOT_ELIGIBLE") || msg.includes("RELIGIOUS")
          ? 409
          : 400;
    return jsonResponse({ success: false, error: msg }, status);
  }
}

export const Route = createFileRoute("/api/ruang-belajar-sync")({
  server: {
    handlers: {
      GET: ({ request }) => handleRuangBelajarGet(request),
      POST: ({ request }) => handleRuangBelajarPost(request),
    },
  },
});
