// ============================================================================
// ISLAMIC LEARNING GAMES ENGINE — RUANG BELAJAR MUBALIGH PPG MAGTIM
// Mendukung 10 jenis permainan, 4 mode permainan, pengacakan soal & opsi,
// pencegahan jawaban ganda (anti double-submit), penilaian mengutamakan akurasi,
// serta pencatatan hasil terverifikasi di backend.
// ============================================================================

import type {
  GameMode,
  GameType,
  LearningAnswerRecord,
  LearningGameResultRecord,
  LearningGameSessionRecord,
  LearningQuestionRecord,
  LearningQuizRecord,
} from "./types";

export const GAME_TYPE_LABELS: Record<
  GameType,
  { label: string; description: string; badge: string }
> = {
  cerdas_cermat: {
    label: "Cerdas Cermat Islami",
    description: "Uji ketepatan & ketangkasan pengetahuan Islam secara bertahap.",
    badge: "Kompetisi & Latihan",
  },
  tebak_tokoh: {
    label: "Tebak Tokoh",
    description: "Kenali Nabi, Rasul, dan Sahabat dari petunjuk kisahnya.",
    badge: "Sirah & Kisah",
  },
  susun_kisah: {
    label: "Susun Kisah",
    description: "Urutkan rangkaian peristiwa sejarah Islam & teladan Nabi.",
    badge: "Alur Peristiwa",
  },
  tebak_gambar: {
    label: "Tebak Gambar",
    description: "Identifikasi simbol, benda ibadah, atau adab melalui petunjuk visual.",
    badge: "Visual Anak",
  },
  benar_salah: {
    label: "Benar atau Salah",
    description: "Verifikasi cepat pernyataan seputar akidah, ibadah, dan akhlak.",
    badge: "Cepat Tepat",
  },
  puzzle_hijaiyah: {
    label: "Puzzle Hijaiyah",
    description: "Cocokkan huruf Hijaiyah, harakat, dan pengucapan dasar.",
    badge: "Al-Qur'an Dasar",
  },
  memory_match: {
    label: "Memory Match",
    description: "Pasangkan konsep Islami yang berpasangan secara tepat.",
    badge: "Daya Ingat",
  },
  roda_ilmu: {
    label: "Roda Ilmu",
    description: "Putar topik acak (Akidah, Ibadah, Adab, Sirah) dan jawab tantangannya.",
    badge: "Acak Topik",
  },
  battle_quiz: {
    label: "Battle Quiz",
    description: "Tantangan duel skor antar kelompok atau peserta dengan akurasi utama.",
    badge: "Tim / Individu",
  },
  pilihan_ganda: {
    label: "Kuis Pilihan Ganda",
    description: "Evaluasi pemahaman terstruktur dilengkapi pembahasan jawaban.",
    badge: "Evaluasi",
  },
};

export const GAME_MODE_LABELS: Record<GameMode, string> = {
  latihan_mandiri: "Mode Latihan Mandiri",
  kelas_bersama: "Mode Kelas Bersama",
  kompetisi_kelompok: "Mode Kompetisi Kelompok",
  tantangan: "Mode Tantangan",
};

export function shuffleArray<T>(items: readonly T[], seedNum = Date.now()): T[] {
  const arr = [...items];
  let s = Math.abs(Math.floor(seedNum)) || 13579;
  for (let i = arr.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) % 4294967296;
    const j = s % (i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export function createGameSessionRecord(params: {
  quiz?: LearningQuizRecord | null;
  questions: LearningQuestionRecord[];
  gameType: GameType;
  mode: GameMode;
  title: string;
  participantType: "individu" | "tim";
  teamName?: string;
  kelompokId?: string | null;
  username?: string | null;
  durationSeconds?: number;
  maxQuestions?: number;
}): LearningGameSessionRecord {
  const limit = Math.max(1, Math.min(params.maxQuestions || 10, params.questions.length));
  const seed = Date.now() + Math.floor(Math.random() * 10000);
  const shuffledQuestions = shuffleArray(params.questions, seed).slice(0, limit);

  const optionOrders: Record<string, string[]> = {};
  for (let i = 0; i < shuffledQuestions.length; i++) {
    const q = shuffledQuestions[i];
    optionOrders[q.id] = shuffleArray(q.options, seed + i * 31);
  }

  return {
    id: `gs-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    quizId: params.quiz?.id ?? null,
    gameType: params.gameType,
    mode: params.mode,
    title: params.title,
    participantType: params.participantType,
    teamName: (params.teamName || "").trim(),
    kelompokId: params.kelompokId ?? null,
    username: params.username ?? null,
    isAnonymous: !params.username,
    durationSeconds: Math.max(
      30,
      Math.min(1800, params.durationSeconds || params.quiz?.timeLimitSeconds || 180),
    ),
    questionOrder: shuffledQuestions.map((q) => q.id),
    optionOrders,
    totalQuestions: shuffledQuestions.length,
    status: "ACTIVE",
    startedAt: new Date().toISOString(),
    endedAt: null,
  };
}

export function recordVerifiedGameAnswer(params: {
  session: LearningGameSessionRecord;
  existingAnswers: LearningAnswerRecord[];
  question: LearningQuestionRecord;
  selectedAnswer: string;
}): LearningAnswerRecord {
  if (params.session.status === "COMPLETED") {
    throw new Error("SESSION_COMPLETED: Sesi permainan sudah selesai.");
  }
  if (!params.session.questionOrder.includes(params.question.id)) {
    throw new Error("INVALID_QUESTION: Soal tidak termasuk dalam sesi ini.");
  }
  // Anti double-submit guard
  const already = params.existingAnswers.find(
    (a) => a.sessionId === params.session.id && a.questionId === params.question.id,
  );
  if (already) {
    throw new Error("DUPLICATE_ANSWER: Jawaban untuk soal ini sudah dikirim sebelumnya.");
  }

  const normalizedSelected = params.selectedAnswer.trim().toLowerCase();
  const normalizedCorrect = params.question.correctAnswer.trim().toLowerCase();
  const isCorrect = normalizedSelected === normalizedCorrect;

  return {
    sessionId: params.session.id,
    questionId: params.question.id,
    selectedAnswer: params.selectedAnswer.trim(),
    isCorrect,
    pointsAwarded: isCorrect ? params.question.points : 0,
    answeredAt: new Date().toISOString(),
  };
}

/**
 * Computes consistent server-authoritative game score prioritizing ACCURACY first,
 * with a bounded efficiency bonus only when accuracy > 0.
 */
export function finalizeVerifiedGameResult(params: {
  session: LearningGameSessionRecord;
  answers: LearningAnswerRecord[];
  durationUsedSeconds?: number;
}): LearningGameResultRecord {
  const sessionAnswers = params.answers.filter((a) => a.sessionId === params.session.id);
  const totalQuestions = Math.max(1, params.session.totalQuestions);
  const correctCount = sessionAnswers.filter((a) => a.isCorrect).length;
  const accuracyPct = Math.round((correctCount / totalQuestions) * 10000) / 100;
  const rawScore = sessionAnswers.reduce((sum, a) => sum + a.pointsAwarded, 0);

  const startedMs = Date.parse(params.session.startedAt) || Date.now();
  const elapsedServer = Math.max(1, Math.round((Date.now() - startedMs) / 1000));
  const usedSeconds = Math.min(
    params.session.durationSeconds,
    Math.max(
      1,
      params.durationUsedSeconds ? Math.round(params.durationUsedSeconds) : elapsedServer,
    ),
  );

  // Accuracy-first scoring:
  // Primary weight = accuracyPct * 10 (up to 1000 pts) + rawScore,
  // Speed tiebreaker capped at +25 ONLY proportional to accuracy (never beats higher accuracy!).
  const accuracyWeight = Math.round(accuracyPct * 10);
  const timeRatioLeft = Math.max(
    0,
    (params.session.durationSeconds - usedSeconds) / Math.max(1, params.session.durationSeconds),
  );
  const boundedSpeedTiebreaker =
    correctCount > 0 ? Math.round(timeRatioLeft * 25 * (accuracyPct / 100)) : 0;
  const finalScore = accuracyWeight + rawScore + boundedSpeedTiebreaker;

  params.session.status = "COMPLETED";
  params.session.endedAt = new Date().toISOString();

  return {
    id: `gr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    sessionId: params.session.id,
    username: params.session.username ?? null,
    isAnonymous: params.session.isAnonymous,
    teamName: params.session.teamName,
    kelompokId: params.session.kelompokId ?? null,
    gameType: params.session.gameType,
    mode: params.session.mode,
    correctCount,
    totalQuestions,
    accuracyPct,
    rawScore,
    finalScore,
    durationUsedSeconds: usedSeconds,
    verifiedServerSide: true,
    createdAt: new Date().toISOString(),
  };
}
