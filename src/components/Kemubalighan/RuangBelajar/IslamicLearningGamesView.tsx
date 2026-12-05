import React, { useEffect, useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { CheckCircle2, Clock, Gamepad2, Play, RotateCcw, Trophy, Users } from "lucide-react";
import { GAME_MODE_LABELS, GAME_TYPE_LABELS } from "@/lib/ruangBelajar/gamesEngine";
import { ruangBelajarClient } from "@/lib/ruangBelajar/ruangBelajarClient";
import type {
  GameMode,
  GameType,
  LearningGameResultRecord,
  LearningGameSessionRecord,
  RuangBelajarActor,
  RuangBelajarStore,
} from "@/lib/ruangBelajar/types";

interface IslamicLearningGamesViewProps {
  store: RuangBelajarStore;
  actor: RuangBelajarActor;
  initialQuizId?: string;
  onStoreUpdated: (next: RuangBelajarStore) => void;
}

interface ActiveQuestionItem {
  id: string;
  gameType: GameType;
  prompt: string;
  mediaHint: string;
  options: string[];
  difficulty: string;
  points: number;
}

export function IslamicLearningGamesView({
  store,
  actor,
  initialQuizId,
  onStoreUpdated,
}: IslamicLearningGamesViewProps) {
  const [selectedGameType, setSelectedGameType] = useState<GameType>("cerdas_cermat");
  const [selectedMode, setSelectedMode] = useState<GameMode>("latihan_mandiri");
  const [participantType, setParticipantType] = useState<"individu" | "tim">("individu");
  const [teamName, setTeamName] = useState("");
  const [durationSeconds, setDurationSeconds] = useState(180);
  const [maxQuestions, setMaxQuestions] = useState(5);

  // Active Session State
  const [activeSession, setActiveSession] = useState<LearningGameSessionRecord | null>(null);
  const [questions, setQuestions] = useState<ActiveQuestionItem[]>([]);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [secondsLeft, setSecondsLeft] = useState(180);
  const [lockedAnswers, setLockedAnswers] = useState<
    Record<
      string,
      { selected: string; isCorrect: boolean; correctAnswer: string; explanation: string }
    >
  >({});
  const [submitting, setSubmitting] = useState(false);
  const [finalResult, setFinalResult] = useState<LearningGameResultRecord | null>(null);

  useEffect(() => {
    if (!activeSession || finalResult) return;
    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(timer);
          void handleFinishGame(true);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSession?.id, finalResult]);

  const handleStartGame = async () => {
    if (participantType === "tim" && teamName.trim().length < 2) {
      toast.error("Masukkan nama tim atau kelompok untuk mode tim/kompetisi.");
      return;
    }
    const res = await ruangBelajarClient.startGameSession({
      quizId: initialQuizId || "quiz-islami-dasar",
      gameType: selectedGameType,
      mode: selectedMode,
      title: `${GAME_TYPE_LABELS[selectedGameType].label} (${GAME_MODE_LABELS[selectedMode]})`,
      participantType,
      teamName: teamName.trim(),
      durationSeconds,
      maxQuestions,
    });
    if (!res.ok || !res.result) {
      toast.error(res.error || "Gagal memulai sesi permainan.");
      return;
    }
    if (res.store) onStoreUpdated(res.store);
    setActiveSession(res.result.session);
    setQuestions(res.result.questions);
    setCurrentIdx(0);
    setSecondsLeft(res.result.session.durationSeconds);
    setLockedAnswers({});
    setFinalResult(null);
  };

  const handleAnswer = async (questionId: string, selectedAnswer: string) => {
    if (!activeSession || lockedAnswers[questionId] || submitting) return;
    setSubmitting(true);
    const res = await ruangBelajarClient.submitGameAnswer({
      sessionId: activeSession.id,
      questionId,
      selectedAnswer,
    });
    setSubmitting(false);
    if (!res.ok || !res.result) {
      toast.error(res.error || "Gagal mengirim jawaban.");
      return;
    }
    if (res.store) onStoreUpdated(res.store);
    setLockedAnswers((prev) => ({
      ...prev,
      [questionId]: {
        selected: selectedAnswer,
        isCorrect: res.result!.answer.isCorrect,
        correctAnswer: res.result!.correctAnswer,
        explanation: res.result!.explanation,
      },
    }));
  };

  const handleFinishGame = async (autoTimeout = false) => {
    if (!activeSession || finalResult) return;
    const usedSeconds = Math.max(1, activeSession.durationSeconds - secondsLeft);
    const res = await ruangBelajarClient.finishGameSession({
      sessionId: activeSession.id,
      durationUsedSeconds: usedSeconds,
    });
    if (!res.ok || !res.result) {
      toast.error(res.error || "Gagal menghitung hasil permainan.");
      return;
    }
    if (res.store) onStoreUpdated(res.store);
    setFinalResult(res.result as LearningGameResultRecord);
    if (autoTimeout) {
      toast.info("Waktu habis! Hasil akhir dihitung oleh server.");
    } else {
      toast.success("Permainan selesai! Skor diverifikasi server.");
    }
  };

  const leaderboard = useMemo(
    () =>
      [...store.gameResults]
        .filter((r) => r.verifiedServerSide)
        .sort((a, b) => b.accuracyPct - a.accuracyPct || b.finalScore - a.finalScore)
        .slice(0, 10),
    [store.gameResults],
  );

  const currentQuestion = questions[currentIdx];
  const currentFeedback = currentQuestion ? lockedAnswers[currentQuestion.id] : undefined;

  return (
    <div className="space-y-4">
      <Card className="rounded-2xl border-indigo-200 bg-gradient-to-r from-indigo-950 via-slate-900 to-purple-950 text-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <Badge className="bg-amber-400 text-slate-950 font-black text-[10px]">
              ISLAMIC LEARNING GAMES — SERVER-VERIFIED SCORING
            </Badge>
            <h3 className="text-lg font-black">
              10 Permainan & Kuis Edukasi Islami (Terbuka Tanpa Login)
            </h3>
            <p className="text-xs text-indigo-100/85 max-w-2xl">
              Mendukung soal & opsi acak, timer otomatis, pencegahan jawaban ganda, prioritas
              akurasi jawaban, dan papan peringkat terverifikasi backend.
            </p>
          </div>
          {activeSession && !finalResult && (
            <div className="px-4 py-2 rounded-2xl bg-white/10 border border-white/20 flex items-center gap-2 text-sm font-black">
              <Clock className="w-4 h-4 text-amber-300" />
              {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, "0")}
            </div>
          )}
        </div>
      </Card>

      {/* Setup / Active Arena */}
      {!activeSession ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <Card className="lg:col-span-8 rounded-2xl border-slate-200 p-4 space-y-4">
            <div>
              <div className="text-xs font-black text-slate-900 mb-2">
                1. Pilih Jenis Permainan (10 Mode Tersedia)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {(Object.keys(GAME_TYPE_LABELS) as GameType[]).map((gt) => {
                  const meta = GAME_TYPE_LABELS[gt];
                  return (
                    <button
                      key={gt}
                      type="button"
                      onClick={() => setSelectedGameType(gt)}
                      className={`p-3 rounded-xl border text-left text-xs transition cursor-pointer ${
                        selectedGameType === gt
                          ? "border-indigo-500 bg-indigo-50"
                          : "border-slate-200 hover:bg-slate-50"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-black text-slate-900">{meta.label}</span>
                        <Badge variant="outline" className="text-[10px]">
                          {meta.badge}
                        </Badge>
                      </div>
                      <div className="text-[11px] text-slate-600 mt-1">{meta.description}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs pt-2 border-t border-slate-100">
              <div>
                <label className="block font-bold mb-1">Mode Permainan</label>
                <select
                  value={selectedMode}
                  onChange={(e) => {
                    const m = e.target.value as GameMode;
                    setSelectedMode(m);
                    if (m === "kompetisi_kelompok") setParticipantType("tim");
                  }}
                  className="w-full rounded-xl border border-slate-300 px-2.5 py-2 bg-white"
                >
                  {(Object.keys(GAME_MODE_LABELS) as GameMode[]).map((m) => (
                    <option key={m} value={m}>
                      {GAME_MODE_LABELS[m]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold mb-1">Peserta</label>
                <select
                  value={participantType}
                  onChange={(e) => setParticipantType(e.target.value as "individu" | "tim")}
                  className="w-full rounded-xl border border-slate-300 px-2.5 py-2 bg-white"
                >
                  <option value="individu">Individu</option>
                  <option value="tim">Tim / Kelompok</option>
                </select>
              </div>
              <div>
                <label className="block font-bold mb-1">Durasi Timer (detik)</label>
                <input
                  type="number"
                  min={30}
                  max={900}
                  value={durationSeconds}
                  onChange={(e) => setDurationSeconds(Number(e.target.value))}
                  className="w-full rounded-xl border border-slate-300 px-2.5 py-2"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">Jumlah Soal</label>
                <input
                  type="number"
                  min={3}
                  max={10}
                  value={maxQuestions}
                  onChange={(e) => setMaxQuestions(Number(e.target.value))}
                  className="w-full rounded-xl border border-slate-300 px-2.5 py-2"
                />
              </div>
            </div>

            {participantType === "tim" && (
              <div className="text-xs">
                <label className="block font-bold mb-1">Nama Tim / Identitas Kelompok *</label>
                <input
                  value={teamName}
                  onChange={(e) => setTeamName(e.target.value)}
                  placeholder="Misal: Tim Karas A / Regu Abu Bakar"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2"
                />
              </div>
            )}

            <Button
              onClick={handleStartGame}
              className="w-full sm:w-auto bg-indigo-600 hover:bg-indigo-700 font-black text-xs rounded-xl px-6 py-2.5"
            >
              <Play className="w-4 h-4 mr-1.5" /> Mulai Permainan Sekarang
            </Button>
          </Card>

          <Card className="lg:col-span-4 rounded-2xl border-slate-200 p-4 space-y-3">
            <div className="text-xs font-black text-slate-900 flex items-center gap-1.5">
              <Trophy className="w-4 h-4 text-amber-500" /> Papan Peringkat Terverifikasi
            </div>
            {leaderboard.length === 0 ? (
              <div className="text-xs text-slate-500 py-4 text-center">
                Belum ada skor tercatat di sesi ini. Jadilah peserta pertama yang bermain!
              </div>
            ) : (
              <div className="space-y-1.5">
                {leaderboard.map((row, idx) => (
                  <div
                    key={row.id}
                    className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs flex items-center justify-between"
                  >
                    <div>
                      <div className="font-bold text-slate-900">
                        #{idx + 1}{" "}
                        {row.teamName || (row.isAnonymous ? "Peserta Publik" : row.username)}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        Akurasi {row.accuracyPct}% ({row.correctCount}/{row.totalQuestions})
                      </div>
                    </div>
                    <Badge className="bg-indigo-100 text-indigo-900 font-black">
                      {row.finalScore} pts
                    </Badge>
                  </div>
                ))}
              </div>
            )}
            {actor.isAuthenticated && (
              <div className="text-[11px] text-emerald-700 bg-emerald-50 p-2.5 rounded-xl border border-emerald-200">
                Login aktif ({actor.username}): hasil kuis otomatis tercatat ke riwayat & syarat
                kompetensi Anda.
              </div>
            )}
          </Card>
        </div>
      ) : finalResult ? (
        /* Game Result Card */
        <Card className="rounded-2xl border-emerald-200 bg-white p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <Badge className="bg-emerald-600 text-white text-[10px]">
                HASIL TERVERIFIKASI SERVER
              </Badge>
              <h4 className="text-xl font-black text-slate-900 mt-1">{activeSession.title}</h4>
              <div className="text-xs text-slate-600">
                {finalResult.teamName
                  ? `Tim: ${finalResult.teamName}`
                  : actor.isAuthenticated
                    ? `Peserta: ${actor.username}`
                    : "Peserta Publik (Anonim)"}
              </div>
            </div>
            <Button
              variant="outline"
              onClick={() => {
                setActiveSession(null);
                setFinalResult(null);
              }}
              className="rounded-xl text-xs font-bold"
            >
              <RotateCcw className="w-4 h-4 mr-1.5" /> Main Lagi / Ganti Mode
            </Button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
            <div className="p-3 rounded-2xl bg-emerald-50 border border-emerald-200">
              <div className="text-[11px] text-emerald-800 font-bold">Akurasi</div>
              <div className="text-2xl font-black text-emerald-900">{finalResult.accuracyPct}%</div>
            </div>
            <div className="p-3 rounded-2xl bg-indigo-50 border border-indigo-200">
              <div className="text-[11px] text-indigo-800 font-bold">Skor Akhir</div>
              <div className="text-2xl font-black text-indigo-900">{finalResult.finalScore}</div>
            </div>
            <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200">
              <div className="text-[11px] text-amber-800 font-bold">Jawaban Benar</div>
              <div className="text-2xl font-black text-amber-900">
                {finalResult.correctCount}/{finalResult.totalQuestions}
              </div>
            </div>
            <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
              <div className="text-[11px] text-slate-600 font-bold">Durasi Pakai</div>
              <div className="text-2xl font-black text-slate-900">
                {finalResult.durationUsedSeconds} dtk
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-black text-slate-900">Pembahasan Soal:</div>
            {questions.map((q, i) => {
              const fb = lockedAnswers[q.id];
              return (
                <div
                  key={q.id}
                  className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1"
                >
                  <div className="font-bold text-slate-900">
                    {i + 1}. {q.prompt}
                  </div>
                  {fb ? (
                    <>
                      <div
                        className={
                          fb.isCorrect ? "text-emerald-700 font-bold" : "text-rose-700 font-bold"
                        }
                      >
                        Jawaban Anda: {fb.selected} (
                        {fb.isCorrect ? "Benar" : `Salah • Kunci: ${fb.correctAnswer}`})
                      </div>
                      <div className="text-slate-600">{fb.explanation}</div>
                    </>
                  ) : (
                    <div className="text-slate-500">Belum dijawab.</div>
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      ) : (
        /* Active Question Arena */
        currentQuestion && (
          <Card className="rounded-2xl border-indigo-200 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <Badge className="bg-indigo-100 text-indigo-900">
                  Soal {currentIdx + 1} / {questions.length}
                </Badge>
                <Badge variant="outline">
                  <Users className="w-3 h-3 mr-1" />
                  {activeSession.teamName || GAME_MODE_LABELS[activeSession.mode]}
                </Badge>
              </div>
              <span className="font-bold text-slate-500">
                Terjawab: {Object.keys(lockedAnswers).length}/{questions.length}
              </span>
            </div>

            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
              {currentQuestion.mediaHint && (
                <div className="text-2xl" aria-hidden="true">
                  {currentQuestion.mediaHint}
                </div>
              )}
              <div className="text-base font-black text-slate-900">{currentQuestion.prompt}</div>
            </div>

            <div className="grid grid-cols-1 gap-2">
              {currentQuestion.options.map((opt) => {
                const isSelected = currentFeedback?.selected === opt;
                const isCorrect = currentFeedback?.correctAnswer === opt;
                return (
                  <button
                    key={opt}
                    type="button"
                    disabled={Boolean(currentFeedback) || submitting}
                    onClick={() => handleAnswer(currentQuestion.id, opt)}
                    className={`p-3.5 rounded-xl border text-left text-sm font-bold transition cursor-pointer ${
                      !currentFeedback
                        ? "border-slate-200 hover:border-indigo-400 hover:bg-indigo-50"
                        : isCorrect
                          ? "border-emerald-500 bg-emerald-50 text-emerald-950"
                          : isSelected
                            ? "border-rose-400 bg-rose-50 text-rose-900"
                            : "border-slate-200 opacity-60"
                    }`}
                  >
                    {opt}
                  </button>
                );
              })}
            </div>

            {currentFeedback && (
              <div
                className={`p-3.5 rounded-xl border text-xs space-y-1 ${
                  currentFeedback.isCorrect
                    ? "bg-emerald-50 border-emerald-200 text-emerald-950"
                    : "bg-amber-50 border-amber-200 text-amber-950"
                }`}
              >
                <div className="font-black">
                  {currentFeedback.isCorrect
                    ? "Benar! Jawaban tercatat."
                    : `Belum tepat — Jawaban benar: ${currentFeedback.correctAnswer}`}
                </div>
                <div>{currentFeedback.explanation}</div>
              </div>
            )}

            <div className="flex items-center justify-between pt-2">
              <Button
                variant="outline"
                size="sm"
                disabled={currentIdx === 0}
                onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
              >
                ← Sebelumnya
              </Button>
              {currentIdx < questions.length - 1 ? (
                <Button
                  size="sm"
                  onClick={() => setCurrentIdx((i) => Math.min(questions.length - 1, i + 1))}
                  className="bg-indigo-600 hover:bg-indigo-700"
                >
                  Soal Berikutnya →
                </Button>
              ) : (
                <Button
                  size="sm"
                  onClick={() => handleFinishGame(false)}
                  className="bg-emerald-600 hover:bg-emerald-700 font-black"
                >
                  <CheckCircle2 className="w-4 h-4 mr-1.5" /> Selesaikan & Hitung Skor
                </Button>
              )}
            </div>
          </Card>
        )
      )}
    </div>
  );
}
