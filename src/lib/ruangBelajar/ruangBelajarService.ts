// ============================================================================
// RUANG BELAJAR MUBALIGH — CORE SERVICE ENGINE
// * Open Access untuk konten Published tanpa login
// * Curated Content Workflow (Draft -> Review -> Approved -> Published -> Archived)
// * Validasi materi agama, versi konten immutable, kompetensi multi-kriteria,
//   klaim progres anonim saat login, dan audit trail aktivitas.
// ============================================================================

import { getRawCacheItem, loadData, saveData } from "../mockDataHelper";
import { getUserDetails } from "../mockData";
import { getJamaahStore, normalizeDesaNameStr, normalizeGroupName } from "../jamaah/jamaahService";
import { formatDesaDisplayName, formatKelompokDisplayName } from "../jamaah/displayFormat";
import { createInitialRuangBelajarStore } from "./seedData";
import type {
  CmsAssignedRole,
  CompetencyLevel,
  ContentWorkflowStatus,
  LearningActivityLogRecord,
  LearningAssessmentRecord,
  LearningCertificateRecord,
  LearningChallengeSubmissionRecord,
  LearningContentRecord,
  LearningLessonPlanRecord,
  LearningPathRecord,
  LearningProgressRecord,
  LearningQuizRecord,
  LearningSubmissionRecord,
  RuangBelajarActor,
  RuangBelajarStore,
} from "./types";

const RUANG_BELAJAR_STORAGE_KEY = "sim_tpq_ruang_belajar_v1";
const ANON_PROGRESS_STORAGE_KEY = "sim_tpq_rb_anon_progress_v1";

function nowIso(): string {
  return new Date().toISOString();
}

function makeUid(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function sanitizePlainText(input: string, maxLen = 10000): string {
  return String(input || "")
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
    .replace(/<[^>]+>/g, "")
    .trim()
    .slice(0, maxLen);
}

export function sanitizeSafeMediaUrl(url: string): string {
  const trimmed = String(url || "").trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("javascript:") || lower.startsWith("data:text/html")) {
    return "";
  }
  if (lower.startsWith("https://") || lower.startsWith("http://") || lower.startsWith("/")) {
    return trimmed;
  }
  return "";
}

// ============================================================================
// STORE PERSISTENCE & MERGE
// ============================================================================

let cachedRaw: string | null = null;
let cachedStore: RuangBelajarStore | null = null;

function ensureStoreNormalized(
  raw: Partial<RuangBelajarStore> | null | undefined,
): RuangBelajarStore {
  const seed = createInitialRuangBelajarStore();
  if (!raw || typeof raw !== "object") return seed;

  const mergeSeededList = <T extends { id: string }>(seedArr: T[], storedArr?: T[]): T[] => {
    const map = new Map<string, T>();
    for (const s of seedArr) map.set(s.id, s);
    for (const item of Array.isArray(storedArr) ? storedArr : []) {
      if (item?.id) map.set(item.id, item);
    }
    return Array.from(map.values());
  };

  return {
    version: typeof raw.version === "number" ? raw.version : seed.version,
    categories: mergeSeededList(seed.categories, raw.categories),
    contents: mergeSeededList(seed.contents, raw.contents),
    contentVersions:
      Array.isArray(raw.contentVersions) && raw.contentVersions.length > 0
        ? raw.contentVersions
        : seed.contentVersions,
    quizzes: mergeSeededList(seed.quizzes, raw.quizzes),
    gameSessions: Array.isArray(raw.gameSessions) ? raw.gameSessions : [],
    gameAnswers: Array.isArray(raw.gameAnswers) ? raw.gameAnswers : [],
    gameResults: Array.isArray(raw.gameResults) ? raw.gameResults : [],
    paths: mergeSeededList(seed.paths, raw.paths),
    progress: Array.isArray(raw.progress) ? raw.progress : [],
    assignments: mergeSeededList(seed.assignments, raw.assignments),
    submissions: Array.isArray(raw.submissions) ? raw.submissions : [],
    assessments: Array.isArray(raw.assessments) ? raw.assessments : [],
    certificates: Array.isArray(raw.certificates) ? raw.certificates : [],
    challenges: mergeSeededList(seed.challenges, raw.challenges),
    challengeSubmissions: Array.isArray(raw.challengeSubmissions) ? raw.challengeSubmissions : [],
    lessonPlans: Array.isArray(raw.lessonPlans) ? raw.lessonPlans : [],
    businessSimulations: Array.isArray(raw.businessSimulations) ? raw.businessSimulations : [],
    cmsRoles:
      raw.cmsRoles && typeof raw.cmsRoles === "object"
        ? { ...seed.cmsRoles, ...raw.cmsRoles }
        : seed.cmsRoles,
    reviews: Array.isArray(raw.reviews) ? raw.reviews : [],
    activityLogs: Array.isArray(raw.activityLogs) ? raw.activityLogs : [],
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : nowIso(),
  };
}

export function getRuangBelajarStore(): RuangBelajarStore {
  if (typeof window !== "undefined") {
    const rawStr = getRawCacheItem(RUANG_BELAJAR_STORAGE_KEY);
    if (rawStr && rawStr === cachedRaw && cachedStore) return cachedStore;
    const loaded = ensureStoreNormalized(
      loadData<Partial<RuangBelajarStore>>(
        RUANG_BELAJAR_STORAGE_KEY,
        createInitialRuangBelajarStore(),
      ),
    );
    if (rawStr) {
      cachedRaw = rawStr;
      cachedStore = loaded;
    }
    return loaded;
  }
  return ensureStoreNormalized(
    loadData<Partial<RuangBelajarStore>>(
      RUANG_BELAJAR_STORAGE_KEY,
      createInitialRuangBelajarStore(),
    ),
  );
}

export function saveRuangBelajarStore(store: RuangBelajarStore): RuangBelajarStore {
  const normalized = ensureStoreNormalized({ ...store, updatedAt: nowIso() });
  cachedRaw = null;
  cachedStore = normalized;
  saveData(RUANG_BELAJAR_STORAGE_KEY, normalized);
  return normalized;
}

export function mergeRemoteRuangBelajarStore(
  remote: Partial<RuangBelajarStore>,
): RuangBelajarStore {
  const local = getRuangBelajarStore();
  const mergeById = <T extends { id: string }>(a: T[], b?: T[]): T[] => {
    const map = new Map<string, T>();
    for (const item of a) if (item?.id) map.set(item.id, item);
    for (const item of Array.isArray(b) ? b : []) if (item?.id) map.set(item.id, item);
    return Array.from(map.values());
  };

  return saveRuangBelajarStore({
    ...local,
    categories: mergeById(local.categories, remote.categories),
    contents: mergeById(local.contents, remote.contents),
    contentVersions: mergeById(local.contentVersions, remote.contentVersions),
    quizzes: mergeById(local.quizzes, remote.quizzes),
    gameSessions: mergeById(local.gameSessions, remote.gameSessions).slice(-400),
    gameResults: mergeById(local.gameResults, remote.gameResults).slice(-400),
    paths: mergeById(local.paths, remote.paths),
    progress: Array.isArray(remote.progress) ? remote.progress : local.progress,
    assignments: mergeById(local.assignments, remote.assignments),
    submissions: Array.isArray(remote.submissions) ? remote.submissions : local.submissions,
    assessments: Array.isArray(remote.assessments) ? remote.assessments : local.assessments,
    certificates: Array.isArray(remote.certificates) ? remote.certificates : local.certificates,
    challenges: mergeById(local.challenges, remote.challenges),
    challengeSubmissions: Array.isArray(remote.challengeSubmissions)
      ? remote.challengeSubmissions
      : local.challengeSubmissions,
    lessonPlans: Array.isArray(remote.lessonPlans) ? remote.lessonPlans : local.lessonPlans,
    businessSimulations: mergeById(local.businessSimulations, remote.businessSimulations).slice(
      -200,
    ),
    cmsRoles: remote.cmsRoles ? { ...local.cmsRoles, ...remote.cmsRoles } : local.cmsRoles,
    reviews: mergeById(local.reviews, remote.reviews).slice(-300),
    activityLogs: mergeById(local.activityLogs, remote.activityLogs).slice(-300),
    updatedAt: remote.updatedAt || nowIso(),
  });
}

// ============================================================================
// ANONYMOUS LOCAL PROGRESS (TIDAK DISIMPAN SEBAGAI IDENTITAS PERSONAL)
// ============================================================================

export interface AnonymousLocalProgress {
  completedContentIds: string[];
  recentGameScores: Array<{
    quizTitle: string;
    accuracyPct: number;
    score: number;
    playedAt: string;
  }>;
}

export function getAnonymousLocalProgress(): AnonymousLocalProgress {
  if (typeof window === "undefined") {
    return { completedContentIds: [], recentGameScores: [] };
  }
  try {
    const raw = window.localStorage.getItem(ANON_PROGRESS_STORAGE_KEY);
    if (!raw) return { completedContentIds: [], recentGameScores: [] };
    const parsed = JSON.parse(raw) as Partial<AnonymousLocalProgress>;
    return {
      completedContentIds: Array.isArray(parsed.completedContentIds)
        ? parsed.completedContentIds
        : [],
      recentGameScores: Array.isArray(parsed.recentGameScores) ? parsed.recentGameScores : [],
    };
  } catch {
    return { completedContentIds: [], recentGameScores: [] };
  }
}

export function recordAnonymousLocalContentRead(contentId: string): AnonymousLocalProgress {
  const current = getAnonymousLocalProgress();
  if (!current.completedContentIds.includes(contentId)) {
    current.completedContentIds = [...current.completedContentIds, contentId].slice(-50);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(ANON_PROGRESS_STORAGE_KEY, JSON.stringify(current));
      } catch {
        // ignore quota issues
      }
    }
  }
  return current;
}

export function clearAnonymousLocalProgress(): void {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(ANON_PROGRESS_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
}

// ============================================================================
// RBAC & CURATED CONTENT ACCESS RESOLUTION
// ============================================================================

export function resolveRuangBelajarActor(params: {
  username?: string | null;
  roleOverride?: string | null;
  scopeOverride?: string | null;
  cmsRoles?: Record<string, CmsAssignedRole>;
}): RuangBelajarActor {
  const rawUser = (params.username || "").trim();
  const isAuthenticated = Boolean(rawUser && rawUser.toLowerCase() !== "anonymous");
  if (!isAuthenticated) {
    return {
      isAuthenticated: false,
      username: "anonymous",
      role: "Pengunjung Umum",
      scope: "Publik",
      isSuperAdmin: false,
      isAdminDaerah: false,
      isAdminDesa: false,
      isAdminKelompok: false,
      isMubaligh: false,
      isViewer: true,
      assignedCmsRole: null,
      canCreateDraft: false,
      canReviewContent: false,
      canPublishContent: false,
      canAssignCmsRoles: false,
      canAssessMentorTasks: false,
      canUseLessonPlanGenerator: false,
    };
  }

  const details = getUserDetails(rawUser);
  const username = details?.username || rawUser;
  const role = (details?.role || params.roleOverride || "Viewer").trim();
  const roleLower = role.toLowerCase();
  const scope = (details?.scope || params.scopeOverride || "Semua").trim();

  const isSuperAdmin = roleLower === "super admin" || roleLower === "superadmin";
  const isAdminDaerah = roleLower === "admin daerah" || roleLower === "pengurus daerah";
  const isAdminDesa = roleLower === "admin desa" || roleLower === "pengurus desa";
  const isAdminKelompok = roleLower === "admin kelompok" || roleLower === "pengurus kelompok";
  const isMubaligh = roleLower === "pengajar";
  const isViewer =
    !isSuperAdmin && !isAdminDaerah && !isAdminDesa && !isAdminKelompok && !isMubaligh;

  let desaId: string | undefined;
  let kelompokId: string | undefined;
  const jStore = getJamaahStore();
  if (isAdminDesa) {
    const t = normalizeDesaNameStr(scope).toLowerCase();
    desaId = jStore.desas.find(
      (d) =>
        normalizeDesaNameStr(d.nama).toLowerCase() === t ||
        formatDesaDisplayName(d.nama).toLowerCase() === formatDesaDisplayName(t).toLowerCase(),
    )?.id;
  } else if (isAdminKelompok || isMubaligh) {
    const t = normalizeGroupName(scope).toLowerCase();
    const klp = jStore.kelompoks.find(
      (k) =>
        normalizeGroupName(k.namaKelompok).toLowerCase() === t ||
        formatKelompokDisplayName(k.namaKelompok).toLowerCase() ===
          formatKelompokDisplayName(t).toLowerCase(),
    );
    kelompokId = klp?.id;
    desaId = klp?.desaId;
  }

  const assignedCmsRole = params.cmsRoles?.[username] || null;
  const canPublishContent = isSuperAdmin || isAdminDaerah || assignedCmsRole === "publisher";
  const canReviewContent = canPublishContent || assignedCmsRole === "reviewer";
  const canCreateDraft = canReviewContent || assignedCmsRole === "editor";

  return {
    isAuthenticated: true,
    username,
    role,
    scope,
    kelompokId,
    desaId,
    isSuperAdmin,
    isAdminDaerah,
    isAdminDesa,
    isAdminKelompok,
    isMubaligh,
    isViewer,
    assignedCmsRole,
    canCreateDraft,
    canReviewContent,
    canPublishContent,
    canAssignCmsRoles: isSuperAdmin || isAdminDaerah,
    canAssessMentorTasks:
      isSuperAdmin || isAdminDaerah || isMubaligh || assignedCmsRole === "reviewer",
    canUseLessonPlanGenerator:
      isSuperAdmin || isAdminDaerah || isAdminDesa || isAdminKelompok || isMubaligh,
  };
}

/**
 * Strictly enforces Open Access & Privacy boundaries:
 * - Anonymous: ONLY Published contents, public quizzes, active challenges, paths, and anonymized game leaderboard.
 *   ZERO personal progress, ZERO submissions, ZERO certificates, ZERO Draft/Review/Archived.
 * - Authenticated non-CMS: ONLY Published contents + their OWN progress/submissions/certificates/lesson plans.
 * - Mentor / Admin Daerah / Superadmin: Can also see submissions they are authorized to assess, and CMS users see CMS queue.
 */
export function scopeRuangBelajarStoreForActor(
  store: RuangBelajarStore,
  actor: RuangBelajarActor,
): RuangBelajarStore {
  const canSeeUnpublished =
    actor.canCreateDraft || actor.canReviewContent || actor.canPublishContent;
  const visibleContents = canSeeUnpublished
    ? store.contents
    : store.contents.filter((c) => c.status === "Published");

  const visibleQuizzes: LearningQuizRecord[] = (
    canSeeUnpublished
      ? store.quizzes
      : store.quizzes.filter((q) => q.status === "Published" && q.isPublic)
  ).map((q) => ({
    ...q,
    // Hide raw answers on public un-authenticated catalog view; answers are validated server-side
    questions: actor.canCreateDraft
      ? q.questions
      : q.questions.map((ques) => ({
          ...ques,
          correctAnswer:
            actor.isAuthenticated && actor.canAssessMentorTasks ? ques.correctAnswer : "",
        })),
  }));

  const visibleChallenges = canSeeUnpublished
    ? store.challenges
    : store.challenges.filter((ch) => ch.status === "ACTIVE");

  // Public leaderboard only exposes verified entries (never personal info of children)
  const publicResults = store.gameResults.filter((r) => r.verifiedServerSide);

  if (!actor.isAuthenticated) {
    return {
      ...store,
      contents: visibleContents,
      contentVersions: [],
      quizzes: visibleQuizzes,
      gameSessions: [],
      gameAnswers: [],
      gameResults: publicResults.map((r) => ({
        ...r,
        username: r.isAnonymous
          ? "Peserta Publik"
          : r.username
            ? `Peserta ${r.username.slice(0, 3)}***`
            : "Peserta",
      })),
      progress: [],
      submissions: [],
      assessments: [],
      certificates: [],
      challengeSubmissions: [],
      lessonPlans: [],
      businessSimulations: [],
      cmsRoles: {},
      reviews: [],
      activityLogs: [],
    };
  }

  const canSeeAllSubmissions = actor.canAssessMentorTasks;
  return {
    ...store,
    contents: visibleContents,
    contentVersions: canSeeUnpublished ? store.contentVersions : [],
    quizzes: visibleQuizzes,
    gameSessions:
      actor.isSuperAdmin || actor.isAdminDaerah
        ? store.gameSessions
        : store.gameSessions.filter((s) => s.username === actor.username),
    gameAnswers: [],
    gameResults: publicResults,
    progress: store.progress.filter((p) => p.username === actor.username),
    submissions: canSeeAllSubmissions
      ? store.submissions
      : store.submissions.filter((s) => s.username === actor.username),
    assessments: canSeeAllSubmissions
      ? store.assessments
      : store.assessments.filter((a) =>
          store.submissions.some((s) => s.id === a.submissionId && s.username === actor.username),
        ),
    certificates:
      actor.isSuperAdmin || actor.isAdminDaerah
        ? store.certificates
        : store.certificates.filter((c) => c.username === actor.username),
    challengeSubmissions:
      actor.isSuperAdmin || actor.isAdminDaerah || actor.canAssessMentorTasks
        ? store.challengeSubmissions
        : store.challengeSubmissions.filter((cs) => cs.username === actor.username),
    lessonPlans:
      actor.isSuperAdmin || actor.isAdminDaerah
        ? store.lessonPlans
        : store.lessonPlans.filter((lp) => lp.ownerUsername === actor.username),
    businessSimulations: store.businessSimulations.filter((b) => b.username === actor.username),
    cmsRoles: actor.canAssignCmsRoles ? store.cmsRoles : {},
    reviews: canSeeUnpublished ? store.reviews : [],
    activityLogs: actor.isSuperAdmin || actor.isAdminDaerah ? store.activityLogs : [],
  };
}

function appendActivityLog(
  store: RuangBelajarStore,
  actor: RuangBelajarActor,
  actionType: string,
  entityType: string,
  entityId: string,
  metadata?: Record<string, unknown>,
): void {
  const entry: LearningActivityLogRecord = {
    id: makeUid("rblog"),
    actorUsername: actor.username,
    actorRole: actor.role,
    actionType,
    entityType,
    entityId,
    metadata,
    createdAt: nowIso(),
  };
  store.activityLogs = [entry, ...store.activityLogs].slice(0, 500);
}

// ============================================================================
// CMS CURATED CONTENT WORKFLOW (Draft -> Review -> Approved -> Published -> Archived)
// ============================================================================

export function upsertContentDraftInStore(
  store: RuangBelajarStore,
  actor: RuangBelajarActor,
  payload: {
    id?: string;
    title: string;
    description: string;
    pillar: LearningContentRecord["pillar"];
    categoryId: string;
    subType: LearningContentRecord["subType"];
    targetUsers: string[];
    ageGroup: LearningContentRecord["ageGroup"];
    difficulty: LearningContentRecord["difficulty"];
    bodyMarkdown: string;
    learningObjectives: string[];
    moralMessage?: string;
    facilitatorGuide?: string;
    movementGuide?: string;
    rightsInfo?: string;
    durationMinutes: number;
    isReligiousContent: boolean;
    religiousVerificationLevel: LearningContentRecord["religiousVerificationLevel"];
    aiAssistedDraft?: boolean;
    practicePrompt?: string;
    sources?: LearningContentRecord["sources"];
    media?: LearningContentRecord["media"];
    changeSummary?: string;
  },
): LearningContentRecord {
  if (!actor.canCreateDraft) {
    throw new Error(
      "FORBIDDEN: Hanya Admin Daerah, Superadmin, atau Editor/Reviewer yang ditunjuk yang dapat membuat atau mengubah draft materi.",
    );
  }

  const now = nowIso();
  const title = sanitizePlainText(payload.title, 200);
  if (title.length < 3) throw new Error("Judul materi minimal 3 karakter.");

  const existingIdx = payload.id ? store.contents.findIndex((c) => c.id === payload.id) : -1;
  const existing = existingIdx >= 0 ? store.contents[existingIdx] : null;

  const slugBase = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  const id = existing?.id || makeUid("cnt");
  const slug = existing?.slug || `${slugBase}-${id.slice(-4)}`;

  const nextVersion = existing
    ? existing.status === "Published"
      ? existing.currentVersion + 1
      : existing.currentVersion
    : 1;

  // Editing an already-Published item moves a working update back to Draft OR creates explicit new version!
  // We never silently mutate Published content without logging a new version entry.
  const nextStatus: ContentWorkflowStatus =
    existing && existing.status === "Published"
      ? "Review"
      : existing?.status === "Archived"
        ? "Draft"
        : existing?.status || "Draft";

  const record: LearningContentRecord = {
    id,
    slug,
    title,
    description: sanitizePlainText(payload.description, 500),
    pillar: payload.pillar,
    categoryId: payload.categoryId,
    subType: payload.subType,
    targetUsers: payload.targetUsers.length > 0 ? payload.targetUsers : ["Generus", "MT", "MS"],
    ageGroup: payload.ageGroup,
    difficulty: payload.difficulty,
    bodyMarkdown: sanitizePlainText(payload.bodyMarkdown, 12000),
    learningObjectives: payload.learningObjectives
      .map((o) => sanitizePlainText(o, 300))
      .filter(Boolean),
    moralMessage: sanitizePlainText(payload.moralMessage || "", 600),
    facilitatorGuide: sanitizePlainText(payload.facilitatorGuide || "", 1500),
    movementGuide: sanitizePlainText(payload.movementGuide || "", 1000),
    rightsInfo: sanitizePlainText(payload.rightsInfo || "", 500),
    durationMinutes: Math.max(1, Math.min(180, Math.round(payload.durationMinutes || 10))),
    isReligiousContent: Boolean(payload.isReligiousContent),
    religiousVerificationLevel: payload.religiousVerificationLevel || "none",
    aiAssistedDraft: Boolean(payload.aiAssistedDraft),
    status: nextStatus,
    currentVersion: nextVersion,
    authorUsername: existing?.authorUsername || actor.username,
    reviewerUsername: nextStatus === "Draft" ? null : (existing?.reviewerUsername ?? null),
    approverUsername: nextStatus === "Draft" ? null : (existing?.approverUsername ?? null),
    reviewNotes: existing?.reviewNotes || "",
    publishedAt: existing?.publishedAt ?? null,
    archivedAt: null,
    viewCount: existing?.viewCount || 0,
    practicePrompt: sanitizePlainText(payload.practicePrompt || "", 1000),
    sources: (payload.sources || existing?.sources || []).map((s, idx) => ({
      ...s,
      id: s.id || `src-${id}-${idx + 1}`,
      contentId: id,
      citationTitle: sanitizePlainText(s.citationTitle, 300),
      quranSurahAyat: sanitizePlainText(s.quranSurahAyat || "", 200),
      hadisNarratorAndQuality: sanitizePlainText(s.hadisNarratorAndQuality || "", 240),
      reliabilityNote: sanitizePlainText(s.reliabilityNote || "", 300),
      url: sanitizeSafeMediaUrl(s.url || ""),
    })),
    media: (payload.media || existing?.media || []).map((m, idx) => ({
      ...m,
      id: m.id || `med-${id}-${idx + 1}`,
      contentId: id,
      title: sanitizePlainText(m.title, 200),
      url: sanitizeSafeMediaUrl(m.url),
      altText: sanitizePlainText(m.altText || "", 250),
      transcript: sanitizePlainText(m.transcript || "", 3000),
      rightsLicense: sanitizePlainText(m.rightsLicense || "", 300),
      isVerifiedPlayable: Boolean(sanitizeSafeMediaUrl(m.url) && m.isVerifiedPlayable),
    })),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };

  if (existingIdx >= 0) {
    store.contents[existingIdx] = record;
  } else {
    store.contents = [record, ...store.contents];
  }

  store.contentVersions = [
    {
      id: makeUid("ver"),
      contentId: record.id,
      versionNumber: record.currentVersion,
      snapshot: record,
      changeSummary: sanitizePlainText(
        payload.changeSummary ||
          (existing ? "Pembaruan versi materi" : "Pembuatan draft materi baru"),
        300,
      ),
      changedBy: actor.username,
      createdAt: now,
    },
    ...store.contentVersions,
  ];

  appendActivityLog(
    store,
    actor,
    existing ? "CMS_UPDATE_CONTENT" : "CMS_CREATE_DRAFT",
    "learning_contents",
    record.id,
    {
      version: record.currentVersion,
      status: record.status,
    },
  );

  return record;
}

export function transitionContentWorkflowInStore(
  store: RuangBelajarStore,
  actor: RuangBelajarActor,
  params: {
    contentId: string;
    targetStatus: ContentWorkflowStatus;
    decisionNote: string;
    religiousCheckPassed?: boolean;
  },
): LearningContentRecord {
  const idx = store.contents.findIndex((c) => c.id === params.contentId);
  if (idx < 0) throw new Error("NOT_FOUND: Konten tidak ditemukan.");

  const content = store.contents[idx];
  const fromStatus = content.status;
  const toStatus = params.targetStatus;
  const note = sanitizePlainText(params.decisionNote, 600);

  if (toStatus === "Review") {
    if (!actor.canCreateDraft) {
      throw new Error("FORBIDDEN: Anda tidak memiliki izin mengajukan review materi.");
    }
  } else if (toStatus === "Approved" || (fromStatus === "Review" && toStatus === "Draft")) {
    if (!actor.canReviewContent) {
      throw new Error(
        "FORBIDDEN: Hanya Reviewer berwenang atau Admin Daerah yang dapat meninjau materi.",
      );
    }
  } else if (toStatus === "Published" || toStatus === "Archived") {
    if (!actor.canPublishContent) {
      throw new Error(
        "FORBIDDEN: Hanya Admin Daerah atau Superadmin yang berwenang menerbitkan atau mengarsipkan konten.",
      );
    }
  }

  // Mandatory Religious Validation before Approved / Published
  if ((toStatus === "Approved" || toStatus === "Published") && content.isReligiousContent) {
    const hasVerifiableSource =
      content.sources.length > 0 &&
      content.sources.some(
        (s) => s.citationTitle.trim().length > 0 || s.quranSurahAyat.trim().length > 0,
      );
    if (!hasVerifiableSource) {
      throw new Error(
        "RELIGIOUS_SOURCE_REQUIRED: Materi agama wajib mencantumkan sumber yang dapat diperiksa (Ayat Al-Qur'an / Hadis / Referensi) sebelum disetujui atau diterbitkan.",
      );
    }
    if (params.religiousCheckPassed === false) {
      throw new Error(
        "RELIGIOUS_CHECK_FAILED: Materi agama belum lulus pemeriksaan validasi keagamaan.",
      );
    }
    if (content.aiAssistedDraft && !content.reviewerUsername && !actor.canReviewContent) {
      throw new Error(
        "AI_REVIEW_REQUIRED: Draft berbantuan AI tidak boleh diterbitkan tanpa pemeriksaan reviewer.",
      );
    }
  }

  if (
    toStatus === "Published" &&
    fromStatus !== "Approved" &&
    !actor.isAdminDaerah &&
    !actor.isSuperAdmin
  ) {
    throw new Error("WORKFLOW_ORDER: Materi harus berstatus Approved sebelum diterbitkan.");
  }

  const now = nowIso();
  const updated: LearningContentRecord = {
    ...content,
    status: toStatus,
    reviewerUsername:
      toStatus === "Approved" || toStatus === "Review"
        ? content.reviewerUsername || actor.username
        : content.reviewerUsername,
    approverUsername:
      toStatus === "Approved" || toStatus === "Published"
        ? actor.username
        : content.approverUsername,
    reviewNotes: note || content.reviewNotes,
    publishedAt: toStatus === "Published" ? now : content.publishedAt,
    archivedAt:
      toStatus === "Archived" ? now : toStatus === "Published" ? null : content.archivedAt,
    updatedAt: now,
  };

  store.contents[idx] = updated;
  store.reviews = [
    {
      id: makeUid("rev"),
      contentId: updated.id,
      reviewerUsername: actor.username,
      fromStatus,
      toStatus,
      decisionNote: note,
      religiousCheckPassed: Boolean(params.religiousCheckPassed ?? true),
      createdAt: now,
    },
    ...store.reviews,
  ];
  appendActivityLog(
    store,
    actor,
    `CMS_TRANSITION_${toStatus.toUpperCase()}`,
    "learning_contents",
    updated.id,
    {
      fromStatus,
      toStatus,
      note,
    },
  );

  return updated;
}

// ============================================================================
// PROGRESS, COMPETENCY MULTI-CRITERIA, SUBMISSIONS & CERTIFICATES
// ============================================================================

export function recordUserProgressInStore(
  store: RuangBelajarStore,
  actor: RuangBelajarActor,
  params: {
    contentId: string;
    progressPct?: number;
    quizScore?: number;
    practiceCompleted?: boolean;
  },
): LearningProgressRecord {
  if (!actor.isAuthenticated) {
    throw new Error("UNAUTHORIZED: Progres personal hanya disimpan bagi pengguna login.");
  }
  const content = store.contents.find((c) => c.id === params.contentId && c.status === "Published");
  if (!content) {
    throw new Error("NOT_FOUND: Materi tidak ditemukan atau belum diterbitkan.");
  }

  const pct = Math.max(0, Math.min(100, Math.round(params.progressPct ?? 100)));
  const existingIdx = store.progress.findIndex(
    (p) => p.username === actor.username && p.contentId === params.contentId,
  );
  const existing = existingIdx >= 0 ? store.progress[existingIdx] : null;
  const mergedPct = Math.max(existing?.progressPct || 0, pct);
  const mergedQuiz = Math.max(existing?.quizBestScore || 0, params.quizScore ?? 0);
  const mergedPractice = Boolean(existing?.practiceCompleted || params.practiceCompleted);
  const status: "in_progress" | "completed" = mergedPct >= 100 ? "completed" : "in_progress";
  const now = nowIso();

  const rec: LearningProgressRecord = {
    id: existing?.id || makeUid("prog"),
    username: actor.username,
    contentId: params.contentId,
    status,
    progressPct: mergedPct,
    lastPositionSec: existing?.lastPositionSec || 0,
    quizBestScore: mergedQuiz,
    practiceCompleted: mergedPractice,
    completedAt: status === "completed" ? existing?.completedAt || now : null,
    updatedAt: now,
  };

  if (existingIdx >= 0) store.progress[existingIdx] = rec;
  else store.progress = [rec, ...store.progress];

  return rec;
}

export function claimAnonymousProgressInStore(
  store: RuangBelajarStore,
  actor: RuangBelajarActor,
  completedContentIds: string[],
): number {
  if (!actor.isAuthenticated) {
    throw new Error("UNAUTHORIZED: Harus login untuk mengklaim progres belajar.");
  }
  let count = 0;
  for (const cid of completedContentIds.slice(0, 50)) {
    const existsPublished = store.contents.some((c) => c.id === cid && c.status === "Published");
    if (!existsPublished) continue;
    recordUserProgressInStore(store, actor, { contentId: cid, progressPct: 100 });
    count += 1;
  }
  if (count > 0) {
    appendActivityLog(store, actor, "CLAIM_ANON_PROGRESS", "learning_progress", actor.username, {
      count,
    });
  }
  return count;
}

export function submitPracticeAssignmentInStore(
  store: RuangBelajarStore,
  actor: RuangBelajarActor,
  payload: {
    assignmentId: string;
    title: string;
    textResponse: string;
    mediaStoragePath?: string;
    mediaFileName?: string;
    mediaMimeType?: string;
    mediaSizeBytes?: number;
  },
): LearningSubmissionRecord {
  if (!actor.isAuthenticated) {
    throw new Error("UNAUTHORIZED: Pengumpulan tugas praktik memerlukan akun login.");
  }
  const assignment = store.assignments.find((a) => a.id === payload.assignmentId);
  if (!assignment) throw new Error("NOT_FOUND: Tugas praktik tidak ditemukan.");

  const title = sanitizePlainText(payload.title, 200);
  const textResponse = sanitizePlainText(payload.textResponse, 5000);
  if (title.length < 3 || textResponse.length < 10) {
    throw new Error(
      "Judul (min 3 karakter) dan isi jawaban praktik (min 10 karakter) wajib diisi.",
    );
  }

  // Validate optional media size/type cleanly without making child photo/video mandatory
  const maxBytes = (assignment.maxFileMb || 15) * 1024 * 1024;
  if (payload.mediaSizeBytes && payload.mediaSizeBytes > maxBytes) {
    throw new Error(`FILE_TOO_LARGE: Ukuran lampiran melebihi batas ${assignment.maxFileMb} MB.`);
  }

  const prevCount = store.submissions.filter(
    (s) => s.assignmentId === payload.assignmentId && s.username === actor.username,
  ).length;
  const now = nowIso();

  const sub: LearningSubmissionRecord = {
    id: makeUid("sub"),
    assignmentId: payload.assignmentId,
    username: actor.username,
    ownerRole: actor.role,
    kelompokId: actor.kelompokId ?? null,
    title,
    textResponse,
    mediaStoragePath: sanitizePlainText(payload.mediaStoragePath || "", 400),
    mediaFileName: sanitizePlainText(payload.mediaFileName || "", 200),
    mediaMimeType: sanitizePlainText(payload.mediaMimeType || "", 100),
    mediaSizeBytes: payload.mediaSizeBytes || 0,
    revisionNumber: prevCount + 1,
    status: "SUBMITTED",
    submittedAt: now,
    updatedAt: now,
  };

  store.submissions = [sub, ...store.submissions];
  if (assignment.moduleContentId) {
    const existsPublished = store.contents.some(
      (c) => c.id === assignment.moduleContentId && c.status === "Published",
    );
    if (existsPublished) {
      recordUserProgressInStore(store, actor, {
        contentId: assignment.moduleContentId,
        progressPct: 100,
        practiceCompleted: true,
      });
    }
  }
  appendActivityLog(store, actor, "SUBMIT_PRACTICE", "learning_submissions", sub.id, {
    assignmentId: assignment.id,
    revision: sub.revisionNumber,
  });

  return sub;
}

export function assessPracticeSubmissionInStore(
  store: RuangBelajarStore,
  actor: RuangBelajarActor,
  payload: {
    submissionId: string;
    score: number;
    competencyLevel: CompetencyLevel;
    feedbackNotes: string;
    isApproved: boolean;
  },
): LearningAssessmentRecord {
  if (!actor.canAssessMentorTasks) {
    throw new Error(
      "FORBIDDEN: Hanya Mentor / MT / Admin Daerah / Superadmin yang berwenang menilai tugas praktik.",
    );
  }
  const subIdx = store.submissions.findIndex((s) => s.id === payload.submissionId);
  if (subIdx < 0) throw new Error("NOT_FOUND: Pengumpulan tugas tidak ditemukan.");

  const score = Math.max(0, Math.min(100, Math.round(payload.score)));
  const now = nowIso();
  const assessment: LearningAssessmentRecord = {
    id: makeUid("asm"),
    submissionId: payload.submissionId,
    mentorUsername: actor.username,
    mentorRole: actor.role,
    score,
    competencyLevel: payload.competencyLevel,
    feedbackNotes: sanitizePlainText(payload.feedbackNotes, 1500),
    isApproved: Boolean(payload.isApproved),
    assessedAt: now,
  };

  store.assessments = [assessment, ...store.assessments];
  store.submissions[subIdx] = {
    ...store.submissions[subIdx],
    status: payload.isApproved ? "APPROVED" : "REVISION_REQUESTED",
    updatedAt: now,
  };
  appendActivityLog(store, actor, "ASSESS_PRACTICE", "learning_assessments", assessment.id, {
    submissionId: payload.submissionId,
    score,
    isApproved: assessment.isApproved,
  });

  return assessment;
}

export interface PathEvaluationResult {
  path: LearningPathRecord;
  completedContentCount: number;
  requiredContentCount: number;
  quizAvg: number;
  hasApprovedPractice: boolean;
  hasMentorValidation: boolean;
  practiceAvgScore: number;
  eligible: boolean;
  missingReasons: string[];
}

export function evaluatePathEligibility(
  store: RuangBelajarStore,
  username: string,
  path: LearningPathRecord,
): PathEvaluationResult {
  const userProg = store.progress.filter((p) => p.username === username);
  const completedIds = new Set(
    userProg.filter((p) => p.status === "completed").map((p) => p.contentId),
  );
  const completedContentCount = path.requiredContentIds.filter((cid) =>
    completedIds.has(cid),
  ).length;
  const requiredContentCount = path.requiredContentIds.length;

  const userResults = store.gameResults.filter(
    (r) => r.username === username && r.verifiedServerSide,
  );
  const quizAvg =
    userResults.length > 0
      ? Math.round((userResults.reduce((s, r) => s + r.accuracyPct, 0) / userResults.length) * 10) /
        10
      : 0;

  const userSubs = store.submissions.filter((s) => s.username === username);
  const approvedAssessments = store.assessments.filter(
    (a) => a.isApproved && userSubs.some((s) => s.id === a.submissionId),
  );
  const hasApprovedPractice = userSubs.length > 0;
  const hasMentorValidation = approvedAssessments.length > 0;
  const practiceAvgScore =
    approvedAssessments.length > 0
      ? Math.round(
          approvedAssessments.reduce((s, a) => s + a.score, 0) / approvedAssessments.length,
        )
      : 0;

  const missingReasons: string[] = [];
  if (completedContentCount < requiredContentCount) {
    missingReasons.push(
      `Selesaikan ${requiredContentCount - completedContentCount} materi wajib lagi.`,
    );
  }
  if (quizAvg < path.requiredMinQuizScore) {
    missingReasons.push(
      `Rata-rata akurasi kuis minimal ${path.requiredMinQuizScore}% (saat ini ${quizAvg}%).`,
    );
  }
  if (path.requiresPractice && !hasApprovedPractice) {
    missingReasons.push("Kumpulkan minimal 1 tugas praktik.");
  }
  if (path.requiresMentorValidation && !hasMentorValidation) {
    missingReasons.push("Memerlukan penilaian & persetujuan mentor yang berwenang.");
  }

  return {
    path,
    completedContentCount,
    requiredContentCount,
    quizAvg,
    hasApprovedPractice,
    hasMentorValidation,
    practiceAvgScore,
    eligible: missingReasons.length === 0,
    missingReasons,
  };
}

export function issueCertificateIfEligibleInStore(
  store: RuangBelajarStore,
  actor: RuangBelajarActor,
  params: {
    targetUsername: string;
    fullName: string;
    pathId: string;
  },
): LearningCertificateRecord {
  if (!actor.isAuthenticated) {
    throw new Error("UNAUTHORIZED: Harus login untuk menerbitkan sertifikat.");
  }
  const targetUser = params.targetUsername.trim();
  if (targetUser !== actor.username && !actor.canAssessMentorTasks) {
    throw new Error("FORBIDDEN: Tidak dapat menerbitkan sertifikat untuk pengguna lain.");
  }

  const path = store.paths.find((p) => p.id === params.pathId);
  if (!path) throw new Error("NOT_FOUND: Jalur kompetensi tidak ditemukan.");

  const evaluation = evaluatePathEligibility(store, targetUser, path);
  if (!evaluation.eligible) {
    throw new Error(
      `NOT_ELIGIBLE: Syarat kelulusan belum terpenuhi (${evaluation.missingReasons.join(" ")})`,
    );
  }

  const existing = store.certificates.find(
    (c) => c.username === targetUser && c.pathId === path.id,
  );
  if (existing) return existing;

  const cert: LearningCertificateRecord = {
    id: makeUid("cert"),
    certificateNumber: `PPG-RB-${new Date().getFullYear()}-${String(store.certificates.length + 1).padStart(4, "0")}`,
    username: targetUser,
    fullName: sanitizePlainText(params.fullName || targetUser, 140),
    pathId: path.id,
    competencyLevel: path.targetLevel,
    certificateTitle: "Sertifikat Penyelesaian Pembelajaran Internal PPG Magtim",
    quizAvg: evaluation.quizAvg,
    practiceScore: evaluation.practiceAvgScore,
    validatedBy: actor.username,
    issuedAt: nowIso(),
  };

  store.certificates = [cert, ...store.certificates];
  appendActivityLog(store, actor, "ISSUE_CERTIFICATE", "learning_certificates", cert.id, {
    targetUser,
    level: cert.competencyLevel,
  });

  return cert;
}

export function submitChallengeEntryInStore(
  store: RuangBelajarStore,
  actor: RuangBelajarActor,
  params: { challengeId: string; submissionNotes: string },
): LearningChallengeSubmissionRecord {
  if (!actor.isAuthenticated) {
    throw new Error("UNAUTHORIZED: Login diperlukan untuk mengirim hasil tantangan.");
  }
  const challenge = store.challenges.find(
    (c) => c.id === params.challengeId && c.status === "ACTIVE",
  );
  if (!challenge) throw new Error("NOT_FOUND: Tantangan tidak ditemukan atau sudah ditutup.");

  const notes = sanitizePlainText(params.submissionNotes, 3000);
  if (notes.length < 10) throw new Error("Catatan hasil tantangan minimal 10 karakter.");

  const existingIdx = store.challengeSubmissions.findIndex(
    (s) => s.challengeId === challenge.id && s.username === actor.username,
  );
  const rec: LearningChallengeSubmissionRecord = {
    id: existingIdx >= 0 ? store.challengeSubmissions[existingIdx].id : makeUid("csub"),
    challengeId: challenge.id,
    username: actor.username,
    kelompokId: actor.kelompokId ?? null,
    submissionNotes: notes,
    score: existingIdx >= 0 ? store.challengeSubmissions[existingIdx].score : 0,
    status: "SUBMITTED",
    evaluatedBy: null,
    submittedAt: nowIso(),
  };
  if (existingIdx >= 0) store.challengeSubmissions[existingIdx] = rec;
  else store.challengeSubmissions = [rec, ...store.challengeSubmissions];
  return rec;
}

export function saveLessonPlanInStore(
  store: RuangBelajarStore,
  actor: RuangBelajarActor,
  plan: LearningLessonPlanRecord,
): LearningLessonPlanRecord {
  if (!actor.canUseLessonPlanGenerator) {
    throw new Error("FORBIDDEN: Fitur Lesson Plan hanya untuk MT, MS, Pengajar, atau Pengurus.");
  }
  const clean: LearningLessonPlanRecord = {
    ...plan,
    title: sanitizePlainText(plan.title, 200),
    theme: sanitizePlainText(plan.theme, 200),
    bcmCategory: sanitizePlainText(plan.bcmCategory, 120),
    evaluationMethod: sanitizePlainText(plan.evaluationMethod, 600),
    closingMessage: sanitizePlainText(plan.closingMessage, 600),
    ownerUsername: actor.username,
    // AI-assisted drafts MUST stay Draft
    status: plan.isAiDraft ? "Draft" : plan.status,
    updatedAt: nowIso(),
  };
  const idx = store.lessonPlans.findIndex((l) => l.id === clean.id);
  if (idx >= 0) store.lessonPlans[idx] = clean;
  else store.lessonPlans = [clean, ...store.lessonPlans];
  return clean;
}
