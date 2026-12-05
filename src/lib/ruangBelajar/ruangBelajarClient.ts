// ============================================================================
// BROWSER CLIENT: /api/ruang-belajar-sync
// Mendukung Open Access tanpa login + Authenticated sync + offline fallback
// ============================================================================

import { runBusinessSimulation } from "./businessSimEngine";
import {
  createGameSessionRecord,
  finalizeVerifiedGameResult,
  recordVerifiedGameAnswer,
} from "./gamesEngine";
import {
  assessPracticeSubmissionInStore,
  claimAnonymousProgressInStore,
  getRuangBelajarStore,
  issueCertificateIfEligibleInStore,
  mergeRemoteRuangBelajarStore,
  recordUserProgressInStore,
  resolveRuangBelajarActor,
  saveLessonPlanInStore,
  saveRuangBelajarStore,
  scopeRuangBelajarStoreForActor,
  submitChallengeEntryInStore,
  submitPracticeAssignmentInStore,
  transitionContentWorkflowInStore,
  upsertContentDraftInStore,
} from "./ruangBelajarService";
import type {
  BusinessSimulationDecisions,
  CmsAssignedRole,
  CompetencyLevel,
  ContentWorkflowStatus,
  GameMode,
  GameType,
  LearningAnswerRecord,
  LearningContentRecord,
  LearningGameSessionRecord,
  LearningLessonPlanRecord,
  RuangBelajarActor,
  RuangBelajarStore,
} from "./types";

export interface RuangBelajarSyncResponse<T = unknown> {
  ok: boolean;
  persistedToSupabase?: boolean;
  sqlMigrationRequired?: boolean;
  result?: T;
  store?: RuangBelajarStore;
  error?: string;
}

export function getBrowserRuangBelajarActor(
  store?: RuangBelajarStore,
  roleOverride?: string,
): RuangBelajarActor {
  if (typeof window === "undefined") {
    return resolveRuangBelajarActor({ username: null, cmsRoles: store?.cmsRoles });
  }
  const username = localStorage.getItem("sim_tpq_logged_user") || null;
  const role = roleOverride || localStorage.getItem("sim_tpq_logged_role") || null;
  const scope = localStorage.getItem("sim_tpq_active_scope") || null;
  return resolveRuangBelajarActor({
    username,
    roleOverride: role,
    scopeOverride: scope,
    cmsRoles: store?.cmsRoles,
  });
}

export async function fetchRuangBelajarSnapshot(): Promise<
  RuangBelajarSyncResponse<RuangBelajarStore>
> {
  const local = getRuangBelajarStore();
  const actor = getBrowserRuangBelajarActor(local);
  if (
    typeof window === "undefined" ||
    (typeof navigator !== "undefined" && navigator.onLine === false)
  ) {
    const scoped = scopeRuangBelajarStoreForActor(local, actor);
    return { ok: true, store: scoped, result: scoped, persistedToSupabase: false };
  }

  try {
    const res = await fetch("/api/ruang-belajar-sync", {
      method: "GET",
      credentials: "include",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.store) {
      const scoped = scopeRuangBelajarStoreForActor(local, actor);
      return { ok: false, store: scoped, result: scoped, error: data.error };
    }
    const merged = mergeRemoteRuangBelajarStore(data.store);
    const scoped = scopeRuangBelajarStoreForActor(merged, actor);
    return {
      ok: true,
      persistedToSupabase: Boolean(data.persistedToSupabase),
      sqlMigrationRequired: Boolean(data.sqlMigrationRequired),
      store: scoped,
      result: scoped,
    };
  } catch {
    const scoped = scopeRuangBelajarStoreForActor(local, actor);
    return { ok: true, store: scoped, result: scoped, persistedToSupabase: false };
  }
}

async function postRuangBelajarAction<T>(
  payload: Record<string, unknown>,
  localFallback: (store: RuangBelajarStore, actor: RuangBelajarActor) => T,
): Promise<RuangBelajarSyncResponse<T>> {
  const local = getRuangBelajarStore();
  const actor = getBrowserRuangBelajarActor(local);

  try {
    const res = await fetch("/api/ruang-belajar-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.success) {
      const merged = data.store ? mergeRemoteRuangBelajarStore(data.store) : getRuangBelajarStore();
      return {
        ok: true,
        persistedToSupabase: Boolean(data.persistedToSupabase),
        sqlMigrationRequired: Boolean(data.sqlMigrationRequired),
        result: data.result as T,
        store: scopeRuangBelajarStoreForActor(merged, actor),
      };
    }
    if (
      res.status === 401 ||
      res.status === 403 ||
      res.status === 409 ||
      res.status === 400 ||
      res.status === 429
    ) {
      return { ok: false, error: data.error || "Permintaan ditolak server." };
    }
  } catch {
    // Offline fallback below
  }

  try {
    const result = localFallback(local, actor);
    saveRuangBelajarStore(local);
    return {
      ok: true,
      persistedToSupabase: false,
      result,
      store: scopeRuangBelajarStoreForActor(local, actor),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Aksi gagal." };
  }
}

export const ruangBelajarClient = {
  startGameSession: (params: {
    quizId?: string;
    gameType: GameType;
    mode: GameMode;
    title?: string;
    participantType?: "individu" | "tim";
    teamName?: string;
    durationSeconds?: number;
    maxQuestions?: number;
  }) =>
    postRuangBelajarAction<{
      session: LearningGameSessionRecord;
      questions: Array<{
        id: string;
        gameType: GameType;
        prompt: string;
        mediaHint: string;
        options: string[];
        difficulty: string;
        points: number;
      }>;
    }>({ action: "START_GAME_SESSION", ...params }, (store, actor) => {
      const quiz = params.quizId
        ? store.quizzes.find((q) => q.id === params.quizId && q.status === "Published")
        : store.quizzes.find((q) => q.status === "Published" && q.isPublic);
      const pool = quiz?.questions || store.quizzes.flatMap((q) => q.questions);
      const prioritized = pool.filter((q) => q.gameType === params.gameType);
      const finalQuestions = prioritized.length >= 3 ? prioritized : pool;
      const session = createGameSessionRecord({
        quiz,
        questions: finalQuestions,
        gameType: params.gameType,
        mode: params.mode,
        title: params.title || quiz?.title || "Islamic Learning Game",
        participantType: params.participantType || "individu",
        teamName: params.teamName,
        kelompokId: actor.kelompokId ?? null,
        username: actor.isAuthenticated ? actor.username : null,
        durationSeconds: params.durationSeconds,
        maxQuestions: params.maxQuestions,
      });
      store.gameSessions = [session, ...store.gameSessions].slice(0, 400);
      const questions = session.questionOrder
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
      return { session, questions };
    }),

  submitGameAnswer: (params: { sessionId: string; questionId: string; selectedAnswer: string }) =>
    postRuangBelajarAction<{
      answer: LearningAnswerRecord;
      correctAnswer: string;
      explanation: string;
    }>({ action: "SUBMIT_GAME_ANSWER", ...params }, (store) => {
      const session = store.gameSessions.find((s) => s.id === params.sessionId);
      if (!session) throw new Error("Sesi tidak ditemukan.");
      const question = store.quizzes
        .flatMap((q) => q.questions)
        .find((q) => q.id === params.questionId);
      if (!question) throw new Error("Soal tidak ditemukan.");
      const answer = recordVerifiedGameAnswer({
        session,
        existingAnswers: store.gameAnswers,
        question,
        selectedAnswer: params.selectedAnswer,
      });
      store.gameAnswers = [...store.gameAnswers, answer];
      return { answer, correctAnswer: question.correctAnswer, explanation: question.explanation };
    }),

  finishGameSession: (params: { sessionId: string; durationUsedSeconds?: number }) =>
    postRuangBelajarAction({ action: "FINISH_GAME_SESSION", ...params }, (store, actor) => {
      const session = store.gameSessions.find((s) => s.id === params.sessionId);
      if (!session) throw new Error("Sesi tidak ditemukan.");
      const resRecord = finalizeVerifiedGameResult({
        session,
        answers: store.gameAnswers,
        durationUsedSeconds: params.durationUsedSeconds,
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
      return resRecord;
    }),

  runBusinessSimulation: (decisions: BusinessSimulationDecisions) =>
    postRuangBelajarAction({ action: "RUN_BUSINESS_SIMULATION", ...decisions }, (store, actor) => {
      const { results, evaluation } = runBusinessSimulation(decisions);
      const simRecord = {
        id: `sim-${Date.now()}`,
        username: actor.isAuthenticated ? actor.username : null,
        isAnonymous: !actor.isAuthenticated,
        businessType: decisions.businessType,
        scenarioKey: decisions.scenarioKey,
        decisions,
        results,
        evaluationFeedback: evaluation,
        isPracticeOnly: true as const,
        createdAt: new Date().toISOString(),
      };
      if (actor.isAuthenticated) {
        store.businessSimulations = [simRecord, ...store.businessSimulations].slice(0, 200);
      }
      return simRecord;
    }),

  recordProgress: (params: {
    contentId: string;
    progressPct?: number;
    quizScore?: number;
    practiceCompleted?: boolean;
  }) =>
    postRuangBelajarAction({ action: "RECORD_PROGRESS", ...params }, (store, actor) =>
      recordUserProgressInStore(store, actor, params),
    ),

  claimAnonymousProgress: (completedContentIds: string[]) =>
    postRuangBelajarAction(
      { action: "CLAIM_ANONYMOUS_PROGRESS", completedContentIds },
      (store, actor) => ({
        claimedCount: claimAnonymousProgressInStore(store, actor, completedContentIds),
      }),
    ),

  submitPractice: (params: {
    assignmentId: string;
    title: string;
    textResponse: string;
    mediaStoragePath?: string;
    mediaFileName?: string;
    mediaMimeType?: string;
    mediaSizeBytes?: number;
  }) =>
    postRuangBelajarAction({ action: "SUBMIT_PRACTICE", ...params }, (store, actor) =>
      submitPracticeAssignmentInStore(store, actor, params),
    ),

  assessSubmission: (params: {
    submissionId: string;
    score: number;
    competencyLevel: CompetencyLevel;
    feedbackNotes: string;
    isApproved: boolean;
  }) =>
    postRuangBelajarAction({ action: "ASSESS_SUBMISSION", ...params }, (store, actor) =>
      assessPracticeSubmissionInStore(store, actor, params),
    ),

  issueCertificate: (params: { targetUsername: string; fullName: string; pathId: string }) =>
    postRuangBelajarAction({ action: "ISSUE_CERTIFICATE", ...params }, (store, actor) =>
      issueCertificateIfEligibleInStore(store, actor, params),
    ),

  submitChallenge: (params: { challengeId: string; submissionNotes: string }) =>
    postRuangBelajarAction({ action: "SUBMIT_CHALLENGE", ...params }, (store, actor) =>
      submitChallengeEntryInStore(store, actor, params),
    ),

  saveLessonPlan: (plan: LearningLessonPlanRecord) =>
    postRuangBelajarAction({ action: "SAVE_LESSON_PLAN", plan }, (store, actor) =>
      saveLessonPlanInStore(store, actor, plan),
    ),

  cmsUpsertContent: (
    payload: Partial<LearningContentRecord> & { title: string; changeSummary?: string },
  ) =>
    postRuangBelajarAction(
      {
        action: "CMS_UPSERT_CONTENT",
        id: payload.id,
        title: payload.title,
        description: payload.description || "",
        pillar: payload.pillar || "ilmu_islami",
        categoryId: payload.categoryId || "cat-islam-aqidah",
        subType: payload.subType || "article",
        targetUsers: payload.targetUsers || ["Generus", "MT", "MS"],
        ageGroup: payload.ageGroup || "semua",
        difficulty: payload.difficulty || "pemula",
        bodyMarkdown: payload.bodyMarkdown || "",
        learningObjectives: payload.learningObjectives || [],
        moralMessage: payload.moralMessage || "",
        facilitatorGuide: payload.facilitatorGuide || "",
        movementGuide: payload.movementGuide || "",
        rightsInfo: payload.rightsInfo || "",
        durationMinutes: payload.durationMinutes || 10,
        isReligiousContent: Boolean(payload.isReligiousContent),
        religiousVerificationLevel: payload.religiousVerificationLevel || "none",
        aiAssistedDraft: Boolean(payload.aiAssistedDraft),
        practicePrompt: payload.practicePrompt || "",
        sources: payload.sources || [],
        changeSummary: payload.changeSummary || "",
      },
      (store, actor) =>
        upsertContentDraftInStore(store, actor, {
          id: payload.id,
          title: payload.title,
          description: payload.description || "",
          pillar: payload.pillar || "ilmu_islami",
          categoryId: payload.categoryId || "cat-islam-aqidah",
          subType: payload.subType || "article",
          targetUsers: payload.targetUsers || ["Generus", "MT", "MS"],
          ageGroup: payload.ageGroup || "semua",
          difficulty: payload.difficulty || "pemula",
          bodyMarkdown: payload.bodyMarkdown || "",
          learningObjectives: payload.learningObjectives || [],
          moralMessage: payload.moralMessage || "",
          facilitatorGuide: payload.facilitatorGuide || "",
          movementGuide: payload.movementGuide || "",
          rightsInfo: payload.rightsInfo || "",
          durationMinutes: payload.durationMinutes || 10,
          isReligiousContent: Boolean(payload.isReligiousContent),
          religiousVerificationLevel: payload.religiousVerificationLevel || "none",
          aiAssistedDraft: Boolean(payload.aiAssistedDraft),
          practicePrompt: payload.practicePrompt || "",
          sources: payload.sources || [],
          changeSummary: payload.changeSummary || "",
        }),
    ),

  cmsTransitionStatus: (params: {
    contentId: string;
    targetStatus: ContentWorkflowStatus;
    decisionNote: string;
    religiousCheckPassed?: boolean;
  }) =>
    postRuangBelajarAction({ action: "CMS_TRANSITION_STATUS", ...params }, (store, actor) =>
      transitionContentWorkflowInStore(store, actor, params),
    ),

  cmsAssignRole: (params: { targetUsername: string; cmsRole: CmsAssignedRole | null }) =>
    postRuangBelajarAction({ action: "CMS_ASSIGN_ROLE", ...params }, (store, actor) => {
      if (!actor.canAssignCmsRoles) throw new Error("FORBIDDEN: Tidak berwenang.");
      const u = params.targetUsername.trim().toLowerCase();
      if (!params.cmsRole) delete store.cmsRoles[u];
      else store.cmsRoles[u] = params.cmsRole;
      return store.cmsRoles;
    }),
};
