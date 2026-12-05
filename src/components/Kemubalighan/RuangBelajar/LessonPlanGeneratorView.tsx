import React, { useState } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { CalendarClock, Printer, Save, Sparkles } from "lucide-react";
import { generateStructuredLessonPlan } from "@/lib/ruangBelajar/lessonPlanEngine";
import { ruangBelajarClient } from "@/lib/ruangBelajar/ruangBelajarClient";
import type {
  LearningAgeGroup,
  LearningLessonPlanRecord,
  RuangBelajarActor,
  RuangBelajarStore,
} from "@/lib/ruangBelajar/types";

interface LessonPlanGeneratorViewProps {
  store: RuangBelajarStore;
  actor: RuangBelajarActor;
  onStoreUpdated: (next: RuangBelajarStore) => void;
}

export function LessonPlanGeneratorView({
  store,
  actor,
  onStoreUpdated,
}: LessonPlanGeneratorViewProps) {
  const [theme, setTheme] = useState("Kisah Nabi Nuh AS & Kesabaran");
  const [bcmCategory, setBcmCategory] = useState("Bermain-Cerita-Menyanyi");
  const [ageGroup, setAgeGroup] = useState<LearningAgeGroup>("caberawit");
  const [participantCount, setParticipantCount] = useState(18);
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [objective, setObjective] = useState(
    "Peserta memahami keteladanan sabar dan taat kepada Allah seperti Nabi Nuh AS.",
  );
  const [aiAssisted, setAiAssisted] = useState(false);

  const [draftPlan, setDraftPlan] = useState<LearningLessonPlanRecord>(() =>
    generateStructuredLessonPlan({
      theme: "Kisah Nabi Nuh AS & Kesabaran",
      bcmCategory: "Bermain-Cerita-Menyanyi",
      ageGroup: "caberawit",
      participantCount: 18,
      durationMinutes: 30,
      learningObjective:
        "Peserta memahami keteladanan sabar dan taat kepada Allah seperti Nabi Nuh AS.",
      ownerUsername: actor.username,
    }),
  );

  const handleGenerate = (e: React.FormEvent) => {
    e.preventDefault();
    const next = generateStructuredLessonPlan({
      theme,
      bcmCategory,
      ageGroup,
      participantCount,
      durationMinutes,
      learningObjective: objective,
      ownerUsername: actor.username,
      aiAssisted,
    });
    setDraftPlan(next);
    toast.success("Rancangan pembelajaran berhasil disusun! Silakan edit sesuai kebutuhan.");
  };

  const handleSavePlan = async () => {
    if (!actor.isAuthenticated) {
      toast.error("Login sebagai MT/MS/Pengurus untuk menyimpan rencana ke database.");
      return;
    }
    const res = await ruangBelajarClient.saveLessonPlan(draftPlan);
    if (!res.ok) {
      toast.error(res.error || "Gagal menyimpan lesson plan.");
      return;
    }
    if (res.store) onStoreUpdated(res.store);
    toast.success("Lesson plan disimpan sebagai Draft di akun Anda!");
  };

  return (
    <div className="space-y-4">
      <Card className="rounded-2xl border-emerald-200 bg-gradient-to-r from-emerald-950 via-teal-900 to-slate-900 text-white p-5">
        <div className="space-y-1">
          <Badge className="bg-amber-400 text-slate-950 font-black text-[10px]">
            LESSON PLAN GENERATOR — KHUSUS MT, MS & PEMBINA
          </Badge>
          <h3 className="text-lg font-black">Penyusun Rencana Kegiatan Belajar & BCM Otomatis</h3>
          <p className="text-xs text-emerald-100/85 max-w-2xl">
            Susun alokasi waktu kegiatan pembukaan, bercerita, menyanyi, kuis, hingga doa penutup
            yang dapat diedit bebas. Rancangan berbantuan AI selalu berstatus Draft dan wajib
            diverifikasi pembina.
          </p>
        </div>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <Card className="lg:col-span-5 rounded-2xl border-slate-200 p-4 space-y-3 print:hidden">
          <div className="text-xs font-black text-slate-900 flex items-center gap-1.5">
            <CalendarClock className="w-4 h-4 text-emerald-600" /> Parameter Rencana Kegiatan
          </div>
          <form onSubmit={handleGenerate} className="space-y-2.5 text-xs">
            <div>
              <label className="block font-bold mb-1">Tema Pembelajaran *</label>
              <input
                required
                value={theme}
                onChange={(e) => setTheme(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2"
              />
            </div>
            <div>
              <label className="block font-bold mb-1">Kategori BCM / Pendekatan</label>
              <select
                value={bcmCategory}
                onChange={(e) => setBcmCategory(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 bg-white"
              >
                <option value="Bermain-Cerita-Menyanyi">
                  Paket Lengkap BCM (Bermain-Cerita-Menyanyi)
                </option>
                <option value="Fokus Bercerita & Kuis">Fokus Bercerita & Kuis</option>
                <option value="Permainan Edukatif & Adab">Permainan Edukatif & Adab</option>
                <option value="Upgrade Skill Remaja">Upgrade Skill & Diskusi Remaja</option>
              </select>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block font-bold mb-1">Usia</label>
                <select
                  value={ageGroup}
                  onChange={(e) => setAgeGroup(e.target.value as LearningAgeGroup)}
                  className="w-full rounded-xl border border-slate-300 px-2 py-2 bg-white"
                >
                  <option value="caberawit">Caberawit</option>
                  <option value="pra_remaja">Pra Remaja</option>
                  <option value="muda_mudi">Muda-mudi</option>
                </select>
              </div>
              <div>
                <label className="block font-bold mb-1">Peserta</label>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={participantCount}
                  onChange={(e) => setParticipantCount(Number(e.target.value))}
                  className="w-full rounded-xl border border-slate-300 px-2 py-2"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">Durasi (mnt)</label>
                <input
                  type="number"
                  min={15}
                  max={180}
                  value={durationMinutes}
                  onChange={(e) => setDurationMinutes(Number(e.target.value))}
                  className="w-full rounded-xl border border-slate-300 px-2 py-2"
                />
              </div>
            </div>
            <div>
              <label className="block font-bold mb-1">Tujuan Pembelajaran</label>
              <textarea
                rows={2}
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2"
              />
            </div>
            <label className="flex items-center gap-2 text-[11px] font-bold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={aiAssisted}
                onChange={(e) => setAiAssisted(e.target.checked)}
              />
              Tandai sebagai Draft Berbantuan AI (wajib review manual sebelum dipakai)
            </label>
            <Button
              type="submit"
              className="w-full bg-emerald-600 hover:bg-emerald-700 font-black text-xs rounded-xl"
            >
              <Sparkles className="w-4 h-4 mr-1.5" /> Hasilkan Rencana Kegiatan
            </Button>
          </form>
        </Card>

        <Card className="lg:col-span-7 rounded-2xl border-slate-200 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex gap-1.5 mb-1">
                <Badge variant="outline" className="text-[10px]">
                  Status: {draftPlan.status}
                </Badge>
                {draftPlan.isAiDraft && (
                  <Badge className="bg-amber-100 text-amber-950 text-[10px]">
                    Draft AI — Perlu Verifikasi Pembina
                  </Badge>
                )}
              </div>
              <input
                value={draftPlan.title}
                onChange={(e) => setDraftPlan({ ...draftPlan, title: e.target.value })}
                className="text-base font-black text-slate-900 border-b border-dashed border-slate-300 focus:outline-none w-full"
              />
            </div>
            <div className="flex gap-2 print:hidden">
              <Button
                size="sm"
                variant="outline"
                onClick={() => window.print()}
                className="text-xs"
              >
                <Printer className="w-3.5 h-3.5 mr-1" /> Cetak
              </Button>
              {actor.canUseLessonPlanGenerator && (
                <Button
                  size="sm"
                  onClick={handleSavePlan}
                  className="bg-slate-900 hover:bg-slate-800 text-xs"
                >
                  <Save className="w-3.5 h-3.5 mr-1" /> Simpan Draft
                </Button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
              <div className="font-black text-slate-900">Tujuan & Alat Bahan</div>
              <div className="text-slate-700">{draftPlan.learningObjectives.join(" • ")}</div>
              <div className="text-slate-500 pt-1">
                Alat: {draftPlan.materialsNeeded.join(", ")}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 space-y-1">
              <div className="font-black text-emerald-950">Evaluasi & Pesan Penutup</div>
              <div className="text-emerald-900">{draftPlan.evaluationMethod}</div>
              <div className="text-emerald-800 italic pt-1">{draftPlan.closingMessage}</div>
            </div>
          </div>

          <div className="space-y-2 text-xs">
            <div className="font-black text-slate-900">
              Langkah & Alokasi Waktu (Total {draftPlan.durationMinutes} Menit — Dapat Diedit)
            </div>
            {draftPlan.timelineSteps.map((step, idx) => (
              <div
                key={step.id}
                className="p-3 rounded-xl border border-slate-200 bg-white space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-black text-emerald-800">
                    {idx + 1}. {step.phase} ({step.durationMinutes} menit)
                  </span>
                  <Badge variant="outline" className="text-[10px]">
                    {step.method}
                  </Badge>
                </div>
                <textarea
                  rows={2}
                  value={step.activity}
                  onChange={(e) => {
                    const updatedSteps = draftPlan.timelineSteps.map((s) =>
                      s.id === step.id ? { ...s, activity: e.target.value } : s,
                    );
                    setDraftPlan({ ...draftPlan, timelineSteps: updatedSteps });
                  }}
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-slate-800"
                />
              </div>
            ))}
          </div>

          {store.lessonPlans.length > 0 && (
            <div className="pt-2 border-t border-slate-100 text-xs">
              <div className="font-bold text-slate-900 mb-1">
                Rencana Tersimpan ({store.lessonPlans.length})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {store.lessonPlans.slice(0, 6).map((lp) => (
                  <button
                    key={lp.id}
                    type="button"
                    onClick={() => setDraftPlan(lp)}
                    className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 font-bold cursor-pointer"
                  >
                    {lp.title}
                  </button>
                ))}
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
