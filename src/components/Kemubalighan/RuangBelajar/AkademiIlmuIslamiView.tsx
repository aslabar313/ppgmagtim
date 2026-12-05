import React, { useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { BookMarked, CheckCircle2, ShieldAlert, ShieldCheck, Sparkles } from "lucide-react";
import type {
  LearningAgeGroup,
  LearningContentRecord,
  LearningDifficulty,
  RuangBelajarActor,
  RuangBelajarStore,
} from "@/lib/ruangBelajar/types";

interface AkademiIlmuIslamiViewProps {
  store: RuangBelajarStore;
  actor: RuangBelajarActor;
  initialContentId?: string;
  onMarkRead: (contentId: string) => void;
  onOpenQuiz: (quizId?: string) => void;
}

export function AkademiIlmuIslamiView({
  store,
  initialContentId,
  onMarkRead,
  onOpenQuiz,
}: AkademiIlmuIslamiViewProps) {
  const modules = useMemo(
    () => store.contents.filter((c) => c.pillar === "ilmu_islami" && c.status === "Published"),
    [store.contents],
  );

  const [ageFilter, setAgeFilter] = useState<"ALL" | LearningAgeGroup>("ALL");
  const [diffFilter, setDiffFilter] = useState<"ALL" | LearningDifficulty>("ALL");
  const [selectedId, setSelectedId] = useState<string>(initialContentId || modules[0]?.id || "");

  const filtered = useMemo(
    () =>
      modules.filter(
        (m) =>
          (ageFilter === "ALL" || m.ageGroup === ageFilter || m.ageGroup === "semua") &&
          (diffFilter === "ALL" || m.difficulty === diffFilter),
      ),
    [modules, ageFilter, diffFilter],
  );

  const activeModule: LearningContentRecord | undefined =
    filtered.find((m) => m.id === selectedId) || filtered[0] || modules[0];

  return (
    <div className="space-y-4">
      <Card className="rounded-2xl border-emerald-200 bg-gradient-to-r from-emerald-950 via-emerald-900 to-teal-900 text-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <Badge className="bg-emerald-400 text-slate-950 font-black text-[10px]">
              AKADEMI ILMU ISLAMI — TERVALIDASI & TERSTRUKTUR
            </Badge>
            <h3 className="text-lg font-black">
              Perpustakaan Pengetahuan Islam PPG Magtim (14 Topik Inti)
            </h3>
            <p className="text-xs text-emerald-100/85 max-w-2xl">
              Setiap materi agama mencantumkan referensi Surah/Ayat Al-Qur'an, Hadis dan
              kualitasnya, serta melewati proses review berwenang sebelum terbit.
            </p>
          </div>
          <Button
            size="sm"
            onClick={() => onOpenQuiz("quiz-islami-dasar")}
            className="bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs rounded-xl"
          >
            <Sparkles className="w-4 h-4 mr-1.5" /> Uji Pemahaman (Kuis)
          </Button>
        </div>
      </Card>

      {/* Filter Bar */}
      <div className="flex flex-wrap gap-2 bg-white p-3 rounded-2xl border border-slate-200 text-xs">
        <select
          value={ageFilter}
          onChange={(e) => setAgeFilter(e.target.value as "ALL" | LearningAgeGroup)}
          className="rounded-xl border border-slate-200 px-3 py-1.5 bg-white"
        >
          <option value="ALL">Semua Sasaran Usia</option>
          <option value="caberawit">Caberawit</option>
          <option value="pra_remaja">Pra Remaja</option>
          <option value="muda_mudi">Muda-mudi</option>
          <option value="semua">Umum / Semua</option>
        </select>
        <select
          value={diffFilter}
          onChange={(e) => setDiffFilter(e.target.value as "ALL" | LearningDifficulty)}
          className="rounded-xl border border-slate-200 px-3 py-1.5 bg-white"
        >
          <option value="ALL">Semua Tingkat Kesulitan</option>
          <option value="pemula">Pemula</option>
          <option value="menengah">Menengah</option>
          <option value="lanjut">Lanjut</option>
        </select>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <Card className="lg:col-span-4 rounded-2xl border-slate-200 p-3 space-y-1.5">
          <div className="text-xs font-black text-slate-900 px-1 py-1">
            Daftar Materi Published ({filtered.length})
          </div>
          {filtered.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setSelectedId(m.id)}
              className={`w-full text-left p-3 rounded-xl border text-xs transition cursor-pointer ${
                activeModule?.id === m.id
                  ? "border-emerald-500 bg-emerald-50 font-bold"
                  : "border-slate-100 hover:bg-slate-50"
              }`}
            >
              <div className="text-slate-900">{m.title}</div>
              <div className="text-[10px] text-slate-500 mt-1 flex items-center gap-2">
                <span>{m.difficulty}</span>•<span>{m.durationMinutes} mnt</span>
              </div>
            </button>
          ))}
        </Card>

        {activeModule && (
          <Card className="lg:col-span-8 rounded-2xl border-slate-200 p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap gap-1.5">
                  <Badge className="bg-emerald-100 text-emerald-900 text-[10px]">
                    <BookMarked className="w-3 h-3 mr-1" /> {activeModule.difficulty}
                  </Badge>
                  <Badge
                    className={
                      activeModule.religiousVerificationLevel === "sumber_kuat"
                        ? "bg-sky-100 text-sky-900 text-[10px]"
                        : "bg-amber-100 text-amber-900 text-[10px]"
                    }
                  >
                    {activeModule.religiousVerificationLevel === "sumber_kuat" ? (
                      <ShieldCheck className="w-3 h-3 mr-1" />
                    ) : (
                      <ShieldAlert className="w-3 h-3 mr-1" />
                    )}
                    Status Sumber: {activeModule.religiousVerificationLevel}
                  </Badge>
                </div>
                <h4 className="text-lg font-black text-slate-900">{activeModule.title}</h4>
                <p className="text-xs text-slate-600">{activeModule.description}</p>
              </div>
              <Button
                size="sm"
                onClick={() => {
                  onMarkRead(activeModule.id);
                  toast.success("Materi ditandai selesai dipelajari!");
                }}
                className="bg-emerald-600 hover:bg-emerald-700 text-xs font-bold rounded-xl"
              >
                <CheckCircle2 className="w-4 h-4 mr-1" /> Selesai Membaca
              </Button>
            </div>

            {activeModule.learningObjectives.length > 0 && (
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
                <div className="font-black text-slate-900">Tujuan Pembelajaran</div>
                <ul className="list-disc pl-4 space-y-0.5 text-slate-700">
                  {activeModule.learningObjectives.map((obj, idx) => (
                    <li key={idx}>{obj}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="text-sm text-slate-800 leading-relaxed whitespace-pre-line">
              {activeModule.bodyMarkdown}
            </div>

            {activeModule.moralMessage && (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950">
                <strong>Intisari Akhlak:</strong> {activeModule.moralMessage}
              </div>
            )}

            {/* Verifiable Religious References */}
            <div className="p-4 rounded-xl bg-emerald-50/70 border border-emerald-200 text-xs space-y-1.5">
              <div className="font-black text-emerald-950 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-700" />
                Referensi & Validasi Sumber Agama
              </div>
              {activeModule.sources.length === 0 ? (
                <div className="text-amber-800">Referensi belum dicantumkan.</div>
              ) : (
                activeModule.sources.map((src) => (
                  <div
                    key={src.id}
                    className="p-2.5 rounded-lg bg-white border border-emerald-100 space-y-0.5"
                  >
                    <div className="font-bold text-slate-900">{src.citationTitle}</div>
                    {src.quranSurahAyat && (
                      <div className="text-emerald-800">Al-Qur'an: {src.quranSurahAyat}</div>
                    )}
                    {src.hadisNarratorAndQuality && (
                      <div className="text-sky-800">Hadis: {src.hadisNarratorAndQuality}</div>
                    )}
                    {src.reliabilityNote && (
                      <div className="text-[11px] text-slate-500">{src.reliabilityNote}</div>
                    )}
                  </div>
                ))
              )}
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}
