import React, { useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  Award,
  CheckCircle2,
  ClipboardCheck,
  Flame,
  GraduationCap,
  Lock,
  Send,
  ShieldCheck,
} from "lucide-react";
import { evaluatePathEligibility } from "@/lib/ruangBelajar/ruangBelajarService";
import { ruangBelajarClient } from "@/lib/ruangBelajar/ruangBelajarClient";
import type {
  CompetencyLevel,
  RuangBelajarActor,
  RuangBelajarStore,
} from "@/lib/ruangBelajar/types";

interface ProgressSertifikasiViewProps {
  store: RuangBelajarStore;
  actor: RuangBelajarActor;
  onStoreUpdated: (next: RuangBelajarStore) => void;
  onRequestLogin?: () => void;
}

export function ProgressSertifikasiView({
  store,
  actor,
  onStoreUpdated,
  onRequestLogin,
}: ProgressSertifikasiViewProps) {
  const [certFullName, setCertFullName] = useState(actor.username || "");
  const [selectedAssignmentId, setSelectedAssignmentId] = useState(store.assignments[0]?.id || "");
  const [subTitle, setSubTitle] = useState("");
  const [subText, setSubText] = useState("");
  const [optionalMediaName, setOptionalMediaName] = useState("");
  const [optionalMediaMime, setOptionalMediaMime] = useState("");
  const [optionalMediaSize, setOptionalMediaSize] = useState(0);

  // Mentor evaluation form state
  const [assessTargetId, setAssessTargetId] = useState("");
  const [assessScore, setAssessScore] = useState(85);
  const [assessLevel, setAssessLevel] = useState<CompetencyLevel>("Terampil");
  const [assessNotes, setAssessNotes] = useState("");
  const [assessApproved, setAssessApproved] = useState(true);

  // Weekly challenge submission state
  const [challengeNotesById, setChallengeNotesById] = useState<Record<string, string>>({});

  const pathEvaluations = useMemo(() => {
    if (!actor.isAuthenticated) return [];
    return store.paths.map((p) => evaluatePathEligibility(store, actor.username, p));
  }, [actor, store]);

  const myProgress = useMemo(
    () =>
      actor.isAuthenticated ? store.progress.filter((p) => p.username === actor.username) : [],
    [actor, store.progress],
  );

  const mySubmissions = useMemo(
    () =>
      actor.isAuthenticated ? store.submissions.filter((s) => s.username === actor.username) : [],
    [actor, store.submissions],
  );

  const myCertificates = useMemo(
    () =>
      actor.isAuthenticated ? store.certificates.filter((c) => c.username === actor.username) : [],
    [actor, store.certificates],
  );

  const handleSubmitPractice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAssignmentId) return;
    const res = await ruangBelajarClient.submitPractice({
      assignmentId: selectedAssignmentId,
      title: subTitle,
      textResponse: subText,
      mediaFileName: optionalMediaName || undefined,
      mediaMimeType: optionalMediaMime || undefined,
      mediaSizeBytes: optionalMediaSize || undefined,
    });
    if (!res.ok) {
      toast.error(res.error || "Gagal mengumpulkan tugas praktik.");
      return;
    }
    if (res.store) onStoreUpdated(res.store);
    toast.success("Tugas praktik tersimpan ke portofolio!");
    setSubTitle("");
    setSubText("");
    setOptionalMediaName("");
  };

  const handleMentorAssess = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assessTargetId) return;
    const res = await ruangBelajarClient.assessSubmission({
      submissionId: assessTargetId,
      score: assessScore,
      competencyLevel: assessLevel,
      feedbackNotes: assessNotes,
      isApproved: assessApproved,
    });
    if (!res.ok) {
      toast.error(res.error || "Gagal menyimpan penilaian mentor.");
      return;
    }
    if (res.store) onStoreUpdated(res.store);
    toast.success("Penilaian mentor berhasil dicatat!");
    setAssessTargetId("");
    setAssessNotes("");
  };

  const handleIssueCertificate = async (pathId: string) => {
    const res = await ruangBelajarClient.issueCertificate({
      targetUsername: actor.username,
      fullName: certFullName.trim() || actor.username,
      pathId,
    });
    if (!res.ok) {
      toast.error(res.error || "Syarat sertifikat belum terpenuhi.");
      return;
    }
    if (res.store) onStoreUpdated(res.store);
    toast.success("Sertifikat Penyelesaian Pembelajaran Internal PPG Magtim diterbitkan!");
  };

  const handleSubmitChallenge = async (challengeId: string) => {
    const notes = challengeNotesById[challengeId] || "";
    const res = await ruangBelajarClient.submitChallenge({
      challengeId,
      submissionNotes: notes,
    });
    if (!res.ok) {
      toast.error(res.error || "Gagal mengirim tantangan.");
      return;
    }
    if (res.store) onStoreUpdated(res.store);
    toast.success("Hasil tantangan mingguan terkirim!");
  };

  return (
    <div className="space-y-4">
      <Card className="rounded-2xl border-purple-200 bg-gradient-to-r from-purple-950 via-indigo-950 to-slate-900 text-white p-5">
        <div className="space-y-1">
          <Badge className="bg-purple-400 text-slate-950 font-black text-[10px]">
            PROGRESS BELAJAR, PORTOFOLIO, TANTANGAN & SERTIFIKASI INTERNAL
          </Badge>
          <h3 className="text-lg font-black">
            Pengukuran Kompetensi Nyata (Pemula → Mentor / Pelatih)
          </h3>
          <p className="text-xs text-purple-100/85 max-w-3xl">
            Level kompetensi dan sertifikat penyelesaian pembelajaran internal PPG Magtim hanya
            diterbitkan berdasarkan penyelesaian materi, skor kuis terverifikasi, tugas praktik, dan
            validasi mentor.
          </p>
        </div>
      </Card>

      {!actor.isAuthenticated ? (
        <Card className="rounded-2xl border-sky-200 bg-sky-50 p-6 text-center space-y-3">
          <Lock className="w-8 h-8 text-sky-600 mx-auto" />
          <div className="text-sm font-black text-slate-900">
            Login Diperlukan Untuk Progres Pribadi, Portofolio & Sertifikat
          </div>
          <p className="text-xs text-slate-600 max-w-lg mx-auto">
            Sesuai kebijakan Open Access & Privasi Anak PPG Magtim, pengunjung anonim tidak memiliki
            profil pribadi atau portofolio tersimpan. Silakan login jika ingin mencatat hasil
            belajar dan mengunduh sertifikat internal.
          </p>
          {onRequestLogin && (
            <Button
              onClick={onRequestLogin}
              className="bg-emerald-600 hover:bg-emerald-700 text-xs font-bold"
            >
              Masuk ke Akun Sekarang
            </Button>
          )}
        </Card>
      ) : (
        <>
          {/* 5 Level Competency Ladder & Certificate Rules */}
          <Card className="rounded-2xl border-slate-200 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-black text-slate-900 flex items-center gap-1.5">
                <GraduationCap className="w-4 h-4 text-purple-600" />
                Jalur Kompetensi & Syarat Kelulusan Sertifikat Internal
              </div>
              <input
                value={certFullName}
                onChange={(e) => setCertFullName(e.target.value)}
                placeholder="Nama lengkap untuk sertifikat..."
                className="rounded-xl border border-slate-300 px-3 py-1.5 text-xs"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {pathEvaluations.map((ev) => {
                const issued = myCertificates.find((c) => c.pathId === ev.path.id);
                return (
                  <div
                    key={ev.path.id}
                    className={`p-3.5 rounded-2xl border text-xs space-y-2 ${
                      ev.eligible
                        ? "border-emerald-300 bg-emerald-50/50"
                        : "border-slate-200 bg-white"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <Badge className="bg-purple-100 text-purple-900 text-[10px]">
                        {ev.path.targetLevel}
                      </Badge>
                      <span className="font-bold text-slate-500">
                        {ev.completedContentCount}/{ev.requiredContentCount} materi
                      </span>
                    </div>
                    <div className="font-black text-slate-900">{ev.path.title}</div>
                    <div className="text-[11px] text-slate-600">
                      Kuis: <strong>{ev.quizAvg}%</strong> (min {ev.path.requiredMinQuizScore}%) •{" "}
                      Praktik: {ev.hasApprovedPractice ? "Ada" : "Belum"} • Validasi Mentor:{" "}
                      {ev.hasMentorValidation
                        ? "Disetujui"
                        : ev.path.requiresMentorValidation
                          ? "Belum"
                          : "Tidak wajib"}
                    </div>
                    {!ev.eligible ? (
                      <div className="text-[11px] text-amber-800 bg-amber-50 p-2 rounded-xl border border-amber-200">
                        {ev.missingReasons.join(" ")}
                      </div>
                    ) : issued ? (
                      <div className="p-2.5 rounded-xl bg-emerald-100 text-emerald-950 space-y-0.5">
                        <div className="font-black flex items-center gap-1">
                          <Award className="w-3.5 h-3.5" /> {issued.certificateTitle}
                        </div>
                        <div className="font-mono text-[10px]">No: {issued.certificateNumber}</div>
                      </div>
                    ) : (
                      <Button
                        size="sm"
                        onClick={() => handleIssueCertificate(ev.path.id)}
                        className="w-full bg-emerald-600 hover:bg-emerald-700 text-xs font-bold rounded-xl"
                      >
                        <Award className="w-3.5 h-3.5 mr-1" /> Terbitkan Sertifikat Internal
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          </Card>

          {/* Practice Assignment Upload & Portfolio */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card className="rounded-2xl border-slate-200 p-4 space-y-3">
              <div className="text-xs font-black text-slate-900">
                Pengumpulan Tugas Praktik & Portofolio ({mySubmissions.length} kiriman)
              </div>
              <form onSubmit={handleSubmitPractice} className="space-y-2.5 text-xs">
                <select
                  value={selectedAssignmentId}
                  onChange={(e) => setSelectedAssignmentId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 bg-white"
                >
                  {store.assignments.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.title} ({a.skillCategory})
                    </option>
                  ))}
                </select>
                <input
                  required
                  value={subTitle}
                  onChange={(e) => setSubTitle(e.target.value)}
                  placeholder="Judul karya / portofolio praktik..."
                  className="w-full rounded-xl border border-slate-300 px-3 py-2"
                />
                <textarea
                  required
                  rows={3}
                  value={subText}
                  onChange={(e) => setSubText(e.target.value)}
                  placeholder="Uraian praktik, refleksi, atau rencana kegiatan..."
                  className="w-full rounded-xl border border-slate-300 px-3 py-2"
                />
                <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                  <label className="block font-bold text-slate-700">
                    Lampiran Media Opsional (PDF/Audio/Video/Gambar maks 15 MB — TIDAK wajib untuk
                    anak)
                  </label>
                  <input
                    type="file"
                    accept="application/pdf,audio/*,video/*,image/*"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      if (f.size > 15 * 1024 * 1024) {
                        toast.error("Ukuran file melebihi batas 15 MB.");
                        return;
                      }
                      setOptionalMediaName(f.name);
                      setOptionalMediaMime(f.type);
                      setOptionalMediaSize(f.size);
                    }}
                    className="text-[11px]"
                  />
                </div>
                <Button
                  type="submit"
                  size="sm"
                  className="bg-slate-900 hover:bg-slate-800 font-bold rounded-xl"
                >
                  <Send className="w-3.5 h-3.5 mr-1.5" /> Kirim Tugas Praktik
                </Button>
              </form>

              <div className="divide-y divide-slate-100 pt-2">
                {mySubmissions.map((s) => {
                  const asm = store.assessments.find((a) => a.submissionId === s.id);
                  return (
                    <div key={s.id} className="py-2 text-xs space-y-0.5">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-slate-900">
                          {s.title} (Rev #{s.revisionNumber})
                        </span>
                        <Badge variant="outline" className="text-[10px]">
                          {s.status}
                        </Badge>
                      </div>
                      {asm && (
                        <div className="text-emerald-800 bg-emerald-50 p-2 rounded-lg mt-1">
                          Nilai Mentor: <strong>{asm.score}</strong> ({asm.competencyLevel}) —{" "}
                          {asm.feedbackNotes}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </Card>

            {/* Weekly Challenges & Learning History */}
            <Card className="rounded-2xl border-slate-200 p-4 space-y-3">
              <div className="text-xs font-black text-slate-900 flex items-center gap-1.5">
                <Flame className="w-4 h-4 text-amber-500" /> Tantangan Mingguan & Riwayat Belajar
              </div>
              <div className="space-y-2.5">
                {store.challenges.map((ch) => {
                  const existing = store.challengeSubmissions.find(
                    (cs) => cs.challengeId === ch.id && cs.username === actor.username,
                  );
                  return (
                    <div
                      key={ch.id}
                      className="p-3 rounded-xl bg-amber-50/50 border border-amber-200 text-xs space-y-2"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-black text-slate-900">{ch.title}</span>
                        <Badge className="bg-amber-200 text-amber-950 text-[10px]">
                          {ch.periodLabel}
                        </Badge>
                      </div>
                      <p className="text-slate-600">{ch.instructions}</p>
                      {existing ? (
                        <div className="text-emerald-800 font-bold flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5" /> Terkirim:{" "}
                          {existing.submissionNotes.slice(0, 80)}
                        </div>
                      ) : (
                        <div className="flex gap-2">
                          <input
                            value={challengeNotesById[ch.id] || ""}
                            onChange={(e) =>
                              setChallengeNotesById((prev) => ({
                                ...prev,
                                [ch.id]: e.target.value,
                              }))
                            }
                            placeholder="Ringkasan hasil tantangan Anda..."
                            className="flex-1 rounded-xl border border-amber-300 px-2.5 py-1.5 bg-white"
                          />
                          <Button
                            size="sm"
                            onClick={() => handleSubmitChallenge(ch.id)}
                            className="bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold"
                          >
                            Kirim
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="pt-2 border-t border-slate-100 text-xs">
                <div className="font-bold text-slate-900 mb-1">
                  Ringkasan Riwayat ({myProgress.length} materi tercatat)
                </div>
                <div className="text-[11px] text-slate-600">
                  Selesai:{" "}
                  <strong>{myProgress.filter((p) => p.status === "completed").length}</strong> •
                  Sertifikat Internal: <strong>{myCertificates.length}</strong>
                </div>
              </div>
            </Card>
          </div>

          {/* Mentor Assessment Queue (ONLY for Mentor / MT / Admin Daerah / Superadmin) */}
          {actor.canAssessMentorTasks && (
            <Card className="rounded-2xl border-emerald-200 p-4 space-y-3">
              <div className="text-xs font-black text-slate-900 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                Panel Penilaian Mentor ({store.submissions.length} kiriman peserta)
              </div>
              {store.submissions.length === 0 ? (
                <div className="text-xs text-slate-500">
                  Belum ada tugas praktik peserta untuk dinilai.
                </div>
              ) : (
                <form
                  onSubmit={handleMentorAssess}
                  className="grid grid-cols-1 md:grid-cols-5 gap-2.5 text-xs items-end"
                >
                  <div className="md:col-span-2">
                    <label className="block font-bold mb-1">Pilih Kiriman Peserta</label>
                    <select
                      required
                      value={assessTargetId}
                      onChange={(e) => setAssessTargetId(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 px-2.5 py-2 bg-white"
                    >
                      <option value="">-- Pilih Tugas --</option>
                      {store.submissions.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.username} — {s.title} ({s.status})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-bold mb-1">Nilai (0–100)</label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={assessScore}
                      onChange={(e) => setAssessScore(Number(e.target.value))}
                      className="w-full rounded-xl border border-slate-300 px-2.5 py-2"
                    />
                  </div>
                  <div>
                    <label className="block font-bold mb-1">Level Kompetensi</label>
                    <select
                      value={assessLevel}
                      onChange={(e) => setAssessLevel(e.target.value as CompetencyLevel)}
                      className="w-full rounded-xl border border-slate-300 px-2.5 py-2 bg-white"
                    >
                      <option value="Pemula">Pemula</option>
                      <option value="Berkembang">Berkembang</option>
                      <option value="Terampil">Terampil</option>
                      <option value="Fasilitator">Fasilitator</option>
                      <option value="Mentor/Pelatih">Mentor/Pelatih</option>
                    </select>
                  </div>
                  <label className="flex items-center gap-1.5 font-bold pb-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={assessApproved}
                      onChange={(e) => setAssessApproved(e.target.checked)}
                    />
                    Lulus / Setujui
                  </label>
                  <div className="md:col-span-4">
                    <input
                      required
                      value={assessNotes}
                      onChange={(e) => setAssessNotes(e.target.value)}
                      placeholder="Catatan evaluasi & saran perbaikan mentor..."
                      className="w-full rounded-xl border border-slate-300 px-3 py-2"
                    />
                  </div>
                  <Button type="submit" className="bg-emerald-600 hover:bg-emerald-700 font-bold">
                    <ClipboardCheck className="w-4 h-4 mr-1" /> Simpan Nilai
                  </Button>
                </form>
              )}
            </Card>
          )}
        </>
      )}
    </div>
  );
}
