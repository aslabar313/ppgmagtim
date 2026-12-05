// ============================================================================
// DOMAIN TYPES: RUANG BELAJAR MUBALIGH — PPG MAGTIM
// Submodul resmi di bawah KEMUBALIGHAN PPG Magtim
// Mendukung Open Access + Curated Content Workflow + Competency & Simulation
// ============================================================================

export type LearningPillar = "bcm" | "ilmu_islami" | "games" | "upgrade_skill" | "wirausaha";

export type LearningContentSubType =
  "game_guide" | "story" | "song" | "article" | "skill_module" | "entrepreneur_lesson";

export type LearningAgeGroup =
  "caberawit" | "pra_remaja" | "muda_mudi" | "mt_ms" | "pengurus" | "semua";

export type LearningDifficulty = "pemula" | "menengah" | "lanjut";

export type ContentWorkflowStatus = "Draft" | "Review" | "Approved" | "Published" | "Archived";

export type ReligiousVerificationLevel =
  "none" | "sumber_kuat" | "riwayat_diperselisihkan" | "cerita_populer_belum_verifikasi";

export type GameType =
  | "cerdas_cermat"
  | "tebak_tokoh"
  | "susun_kisah"
  | "tebak_gambar"
  | "benar_salah"
  | "puzzle_hijaiyah"
  | "memory_match"
  | "roda_ilmu"
  | "battle_quiz"
  | "pilihan_ganda";

export type GameMode = "latihan_mandiri" | "kelas_bersama" | "kompetisi_kelompok" | "tantangan";

export type CompetencyLevel =
  "Pemula" | "Berkembang" | "Terampil" | "Fasilitator" | "Mentor/Pelatih";

export type CmsAssignedRole = "editor" | "reviewer" | "publisher";

export interface LearningCategoryRecord {
  id: string;
  slug: string;
  name: string;
  pillar: LearningPillar;
  subGroup: string;
  description: string;
  icon: string;
  sortOrder: number;
  isActive: boolean;
}

export interface LearningSourceRecord {
  id: string;
  contentId: string;
  sourceType: "quran" | "hadis" | "kitab" | "buku" | "modul_kurikulum" | "referensi_umum";
  citationTitle: string;
  quranSurahAyat: string;
  hadisNarratorAndQuality: string;
  reliabilityNote: string;
  url: string;
}

export interface LearningMediaRecord {
  id: string;
  contentId: string;
  mediaType: "image" | "audio" | "video" | "document";
  title: string;
  url: string;
  storagePath: string;
  mimeType: string;
  fileSizeBytes: number;
  altText: string;
  transcript: string;
  rightsLicense: string;
  isVerifiedPlayable: boolean;
}

export interface LearningContentRecord {
  id: string;
  slug: string;
  title: string;
  description: string;
  pillar: LearningPillar;
  categoryId: string;
  subType: LearningContentSubType;
  targetUsers: string[];
  ageGroup: LearningAgeGroup;
  difficulty: LearningDifficulty;
  bodyMarkdown: string;
  learningObjectives: string[];
  moralMessage: string;
  facilitatorGuide: string;
  movementGuide: string;
  rightsInfo: string;
  durationMinutes: number;
  isReligiousContent: boolean;
  religiousVerificationLevel: ReligiousVerificationLevel;
  aiAssistedDraft: boolean;
  status: ContentWorkflowStatus;
  currentVersion: number;
  authorUsername: string;
  reviewerUsername?: string | null;
  approverUsername?: string | null;
  reviewNotes: string;
  publishedAt?: string | null;
  archivedAt?: string | null;
  viewCount: number;
  sources: LearningSourceRecord[];
  media: LearningMediaRecord[];
  /** Interactive practice prompt for Upgrade Skill / Wirausaha / BCM */
  practicePrompt?: string;
  /** Optional interactive illustration keyword */
  illustrationKey?: string;
  createdAt: string;
  updatedAt: string;
}

export interface LearningContentVersionRecord {
  id: string;
  contentId: string;
  versionNumber: number;
  snapshot: LearningContentRecord;
  changeSummary: string;
  changedBy: string;
  createdAt: string;
}

export interface LearningQuestionRecord {
  id: string;
  quizId: string;
  gameType: GameType;
  prompt: string;
  mediaHint: string;
  options: string[];
  correctAnswer: string;
  explanation: string;
  difficulty: LearningDifficulty;
  points: number;
  sortOrder: number;
}

export interface LearningQuizRecord {
  id: string;
  contentId?: string | null;
  title: string;
  categorySlug: string;
  ageGroup: LearningAgeGroup;
  difficulty: LearningDifficulty;
  timeLimitSeconds: number;
  isPublic: boolean;
  status: ContentWorkflowStatus;
  questions: LearningQuestionRecord[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface LearningAnswerRecord {
  sessionId: string;
  questionId: string;
  selectedAnswer: string;
  isCorrect: boolean;
  pointsAwarded: number;
  answeredAt: string;
}

export interface LearningGameSessionRecord {
  id: string;
  quizId?: string | null;
  gameType: GameType;
  mode: GameMode;
  title: string;
  participantType: "individu" | "tim";
  teamName: string;
  kelompokId?: string | null;
  username?: string | null;
  isAnonymous: boolean;
  durationSeconds: number;
  questionOrder: string[];
  optionOrders: Record<string, string[]>;
  totalQuestions: number;
  status: "ACTIVE" | "COMPLETED";
  startedAt: string;
  endedAt?: string | null;
}

export interface LearningGameResultRecord {
  id: string;
  sessionId: string;
  username?: string | null;
  isAnonymous: boolean;
  teamName: string;
  kelompokId?: string | null;
  gameType: GameType;
  mode: GameMode;
  correctCount: number;
  totalQuestions: number;
  accuracyPct: number;
  rawScore: number;
  finalScore: number;
  durationUsedSeconds: number;
  verifiedServerSide: boolean;
  createdAt: string;
}

export interface LearningPathRecord {
  id: string;
  slug: string;
  title: string;
  description: string;
  targetLevel: CompetencyLevel;
  requiredContentIds: string[];
  requiredMinQuizScore: number;
  requiresPractice: boolean;
  requiresMentorValidation: boolean;
  sortOrder: number;
}

export interface LearningProgressRecord {
  id: string;
  username: string;
  contentId: string;
  status: "in_progress" | "completed";
  progressPct: number;
  lastPositionSec: number;
  quizBestScore: number;
  practiceCompleted: boolean;
  completedAt?: string | null;
  updatedAt: string;
}

export interface LearningAssignmentRecord {
  id: string;
  title: string;
  description: string;
  pillar: LearningPillar;
  skillCategory: string;
  moduleContentId?: string | null;
  deadlineAt?: string | null;
  requiresUpload: boolean;
  allowOptionalMedia: boolean;
  maxFileMb: number;
  createdBy: string;
}

export interface LearningSubmissionRecord {
  id: string;
  assignmentId: string;
  username: string;
  ownerRole: string;
  kelompokId?: string | null;
  title: string;
  textResponse: string;
  mediaStoragePath: string;
  mediaFileName?: string;
  mediaMimeType: string;
  mediaSizeBytes?: number;
  revisionNumber: number;
  status: "SUBMITTED" | "REVISION_REQUESTED" | "APPROVED";
  submittedAt: string;
  updatedAt: string;
}

export interface LearningAssessmentRecord {
  id: string;
  submissionId: string;
  mentorUsername: string;
  mentorRole: string;
  score: number;
  competencyLevel: CompetencyLevel;
  feedbackNotes: string;
  isApproved: boolean;
  assessedAt: string;
}

export interface LearningCertificateRecord {
  id: string;
  certificateNumber: string;
  username: string;
  fullName: string;
  pathId: string;
  competencyLevel: CompetencyLevel;
  certificateTitle: string;
  quizAvg: number;
  practiceScore: number;
  validatedBy: string;
  issuedAt: string;
}

export interface LearningChallengeRecord {
  id: string;
  title: string;
  periodLabel: string;
  startDate: string;
  endDate: string;
  pillar: LearningPillar;
  instructions: string;
  maxPoints: number;
  status: "ACTIVE" | "CLOSED";
  createdBy: string;
}

export interface LearningChallengeSubmissionRecord {
  id: string;
  challengeId: string;
  username: string;
  kelompokId?: string | null;
  submissionNotes: string;
  score: number;
  status: "SUBMITTED" | "EVALUATED";
  evaluatedBy?: string | null;
  submittedAt: string;
}

export interface LessonPlanStep {
  id: string;
  durationMinutes: number;
  phase: string;
  activity: string;
  method: string;
  notes: string;
}

export interface LearningLessonPlanRecord {
  id: string;
  title: string;
  theme: string;
  bcmCategory: string;
  ageGroup: LearningAgeGroup;
  participantCount: number;
  durationMinutes: number;
  learningObjectives: string[];
  materialsNeeded: string[];
  timelineSteps: LessonPlanStep[];
  evaluationMethod: string;
  closingMessage: string;
  isAiDraft: boolean;
  status: "Draft" | "Published";
  ownerUsername: string;
  createdAt: string;
  updatedAt: string;
}

export type BusinessTypeKey = "minuman" | "makanan_ringan" | "toko_harian" | "pakaian" | "jasa";

export type BusinessScenarioKey =
  | "pasar_normal"
  | "penjualan_menurun"
  | "harga_bahan_naik"
  | "persaingan_meningkat"
  | "stok_berlebih"
  | "modal_terbatas";

export interface BusinessSimulationDecisions {
  businessType: BusinessTypeKey;
  scenarioKey: BusinessScenarioKey;
  initialCapital: number;
  rawMaterialBudget: number;
  productionUnits: number;
  sellingPricePerUnit: number;
  promoBudget: number;
  serviceQualityLevel: 1 | 2 | 3; // 1=Standar, 2=Baik, 3=Prima
  otherOperatingCost: number;
}

export interface BusinessSimulationResults {
  unitsProduced: number;
  unitsSold: number;
  endingStock: number;
  revenue: number;
  fixedCost: number;
  variableCost: number;
  promoCost: number;
  totalCost: number;
  profitLoss: number;
  cashRemaining: number;
  cashflowStatus: "SURPLUS" | "IMPAS" | "DEFISIT";
  customerSatisfaction: number; // 0..100
  breakEvenUnits: number;
}

export interface BusinessSimulationEvaluation {
  summaryLabel: string;
  decisionsReview: string[];
  impactPoints: string[];
  mistakesDetected: string[];
  improvementOpportunities: string[];
  strategyRecommendations: string[];
}

export interface LearningBusinessSimulationRecord {
  id: string;
  username?: string | null;
  isAnonymous: boolean;
  businessType: BusinessTypeKey;
  scenarioKey: BusinessScenarioKey;
  decisions: BusinessSimulationDecisions;
  results: BusinessSimulationResults;
  evaluationFeedback: BusinessSimulationEvaluation;
  isPracticeOnly: true;
  createdAt: string;
}

export interface LearningReviewRecord {
  id: string;
  contentId: string;
  reviewerUsername: string;
  fromStatus: ContentWorkflowStatus;
  toStatus: ContentWorkflowStatus;
  decisionNote: string;
  religiousCheckPassed: boolean;
  createdAt: string;
}

export interface LearningActivityLogRecord {
  id: string;
  actorUsername: string;
  actorRole: string;
  actionType: string;
  entityType: string;
  entityId: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface RuangBelajarActor {
  isAuthenticated: boolean;
  username: string;
  role: string;
  scope: string;
  kelompokId?: string;
  desaId?: string;
  isSuperAdmin: boolean;
  isAdminDaerah: boolean;
  isAdminDesa: boolean;
  isAdminKelompok: boolean;
  isMubaligh: boolean;
  isViewer: boolean;
  assignedCmsRole?: CmsAssignedRole | null;
  canCreateDraft: boolean;
  canReviewContent: boolean;
  canPublishContent: boolean;
  canAssignCmsRoles: boolean;
  canAssessMentorTasks: boolean;
  canUseLessonPlanGenerator: boolean;
}

export interface RuangBelajarStore {
  version: number;
  categories: LearningCategoryRecord[];
  contents: LearningContentRecord[];
  contentVersions: LearningContentVersionRecord[];
  quizzes: LearningQuizRecord[];
  gameSessions: LearningGameSessionRecord[];
  gameAnswers: LearningAnswerRecord[];
  gameResults: LearningGameResultRecord[];
  paths: LearningPathRecord[];
  progress: LearningProgressRecord[];
  assignments: LearningAssignmentRecord[];
  submissions: LearningSubmissionRecord[];
  assessments: LearningAssessmentRecord[];
  certificates: LearningCertificateRecord[];
  challenges: LearningChallengeRecord[];
  challengeSubmissions: LearningChallengeSubmissionRecord[];
  lessonPlans: LearningLessonPlanRecord[];
  businessSimulations: LearningBusinessSimulationRecord[];
  cmsRoles: Record<string, CmsAssignedRole>;
  reviews: LearningReviewRecord[];
  activityLogs: LearningActivityLogRecord[];
  updatedAt: string;
}
