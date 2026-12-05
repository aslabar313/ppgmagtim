import React, { useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, ClipboardEdit, Lock, Send, TrendingUp } from "lucide-react";
import { ruangBelajarClient } from "@/lib/ruangBelajar/ruangBelajarClient";
import type {
  LearningContentRecord,
  RuangBelajarActor,
  RuangBelajarStore,
} from "@/lib/ruangBelajar/types";

interface UpgradeSkillViewProps {
  store: RuangBelajarStore;
  actor: RuangBelajarActor;
  initialContentId?: string;
  onMarkRead: (contentId: string) => void;
  onStoreUpdated: (next: RuangBelajarStore) => void;
  onRequestLogin?: () => void;
}

export function UpgradeSkillView({
  store,
  actor,
  initialContentId,
  onMarkRead,
  onStoreUpdated,
  onRequestLogin,
}: UpgradeSkillViewProps) {
  const modules = useMemo(
    () => store.contents.filter((c) => c.pillar === "upgrade_skill" && c.status === "Published"),
    [store.contents],
  );

  const [selectedId, setSelectedId] = useState<string>(initialContentId || modules[0]?.id || "");
  const [practiceTitle, setPracticeTitle] = useState("");
  const [practiceResponse, setPracticeResponse] = useState("");

  const activeModule: LearningContentRecord | undefined =
    modules.find((m) => m.id === selectedId) || modules[0];

  const matchingAssignment = useMemo(() => {
    if (!activeModule) return store.assignments[0];
    return (
      store.assignments.find((a) => a.moduleContentId === activeModule.id) ||
      store.assignments.find((a) => a.pillar === "upgrade_skill") ||
      store.assignments[0]
    );
  }, [activeModule, store.assignments]);

  const handleSubmitPractice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actor.isAuthenticated) {
      toast.error("Silakan login untuk mengumpulkan tugas praktik & mendapatkan evaluasi mentor.");
      return;
    }
    if (!matchingAssignment) return;
    const res = await ruangBelajarClient.submitPractice({
      assignmentId: matchingAssignment.id,
      title: practiceTitle.trim() || `Praktik: ${activeModule?.title || "Upgrade Skill"}`,
      textResponse: practiceResponse,
    });
    if (!res.ok) {
      toast.error(res.error || "Gagal mengumpulkan praktik.");
      return;
    }
    if (res.store) onStoreUpdated(res.store);
    toast.success("Latihan praktik berhasil dikumpulkan untuk evaluasi mentor!");
    setPracticeTitle("");
    setPracticeResponse("");
  };

  return (
    <div className="space-y-4">
      {/* Professional Competency Header */}
      <Card className="rounded-2xl border-sky-200 bg-gradient-to-r from-slate-900 via-sky-950 to-slate-900 text-white p-5">
        <div className="space-y-1">
          <Badge className="bg-sky-400 text-slate-950 font-black text-[10px]">
            UPGRADE SKILL — AKADEMI PENGEMBANGAN DIRI & KOMPETENSI PEMBINA
          </Badge>
          <h3 className="text-lg font-black">
            Public Speaking • Manajemen Waktu • Pembinaan Generus • Leadership • Komunikasi •
            Manajemen Kegiatan • Literasi Digital
          </h3>
          <p className="text-xs text-sky-100/85 max-w-3xl">
            Setiap modul dilengkapi latihan praktik terstruktur dan evaluasi mentor untuk
            meningkatkan kualitas Generus, MT, MS, dan Pengurus.
          </p>
        </div>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <Card className="lg:col-span-4 rounded-2xl border-slate-200 p-3 space-y-1.5">
          <div className="text-xs font-black text-slate-900 px-1 py-1">
            Kurikulum Kompetensi ({modules.length} Modul)
          </div>
          {modules.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setSelectedId(m.id)}
              className={`w-full text-left p-3 rounded-xl border text-xs transition cursor-pointer ${
                activeModule?.id === m.id
                  ? "border-sky-500 bg-sky-50 font-bold"
                  : "border-slate-100 hover:bg-slate-50"
              }`}
            >
              <div className="text-slate-900">{m.title}</div>
              <div className="text-[10px] text-slate-500 mt-1">
                {m.difficulty} • {m.durationMinutes} mnt
              </div>
            </button>
          ))}
        </Card>

        {activeModule && (
          <div className="lg:col-span-8 space-y-4">
            <Card className="rounded-2xl border-slate-200 p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <Badge className="bg-sky-100 text-sky-900 text-[10px]">
                    <TrendingUp className="w-3 h-3 mr-1" /> {activeModule.difficulty}
                  </Badge>
                  <h4 className="text-lg font-black text-slate-900 mt-1">{activeModule.title}</h4>
                  <p className="text-xs text-slate-600 mt-0.5">{activeModule.description}</p>
                </div>
                <Button
                  size="sm"
                  onClick={() => {
                    onMarkRead(activeModule.id);
                    toast.success("Modul skill ditandai selesai dipelajari!");
                  }}
                  className="bg-sky-600 hover:bg-sky-700 text-xs font-bold rounded-xl"
                >
                  <CheckCircle2 className="w-4 h-4 mr-1" /> Selesai Modul
                </Button>
              </div>

              {activeModule.slug.includes("psikologi") && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <strong>Batas Kewenangan Pembina:</strong> Modul ini bersifat edukatif untuk
                    komunikasi dan pendampingan belajar Generus. MT/MS{" "}
                    <strong>bukan psikolog</strong> dan dilarang melakukan diagnosis psikologis.
                    Jika ditemukan indikasi masalah berat, rujuk ke orang tua dan tenaga profesional
                    berwenang.
                  </div>
                </div>
              )}

              <div className="text-sm text-slate-800 leading-relaxed whitespace-pre-line">
                {activeModule.bodyMarkdown}
              </div>

              {activeModule.practicePrompt && (
                <div className="p-3.5 rounded-xl bg-sky-50 border border-sky-200 text-xs text-sky-950 space-y-1">
                  <div className="font-black">Instruksi Latihan Praktik:</div>
                  <div>{activeModule.practicePrompt}</div>
                </div>
              )}
            </Card>

            {/* Practice Submission Workbench */}
            <Card className="rounded-2xl border-slate-200 p-5 space-y-3">
              <div className="text-xs font-black text-slate-900 flex items-center gap-1.5">
                <ClipboardEdit className="w-4 h-4 text-sky-600" />
                Kumpulkan Hasil Latihan Praktik (Evaluasi Mentor)
              </div>
              {!actor.isAuthenticated ? (
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-slate-600">
                    Anda dapat berlatih mandiri secara terbuka. Login diperlukan bila ingin
                    menyimpan & mengirim praktik ke mentor.
                  </span>
                  {onRequestLogin && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={onRequestLogin}
                      className="text-xs"
                    >
                      <Lock className="w-3.5 h-3.5 mr-1" /> Login
                    </Button>
                  )}
                </div>
              ) : (
                <form onSubmit={handleSubmitPractice} className="space-y-2.5 text-xs">
                  <input
                    value={practiceTitle}
                    onChange={(e) => setPracticeTitle(e.target.value)}
                    placeholder={`Judul praktik (mis: Latihan ${activeModule.title.slice(0, 30)})`}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2"
                  />
                  <textarea
                    required
                    rows={4}
                    value={practiceResponse}
                    onChange={(e) => setPracticeResponse(e.target.value)}
                    placeholder="Tulis hasil praktik, jadwal, studi kasus, atau kerangka materi Anda di sini (minimal 10 karakter)..."
                    className="w-full rounded-xl border border-slate-300 px-3 py-2"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    className="bg-slate-900 hover:bg-slate-800 font-bold rounded-xl"
                  >
                    <Send className="w-3.5 h-3.5 mr-1.5" /> Kirim ke Portofolio & Mentor
                  </Button>
                </form>
              )}
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}
