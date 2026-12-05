import React, { useEffect, useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  BookOpen,
  Briefcase,
  CalendarClock,
  FileCog,
  Gamepad2,
  GraduationCap,
  LayoutDashboard,
  RefreshCw,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import {
  clearAnonymousLocalProgress,
  getAnonymousLocalProgress,
  getRuangBelajarStore,
  recordAnonymousLocalContentRead,
} from "@/lib/ruangBelajar/ruangBelajarService";
import {
  fetchRuangBelajarSnapshot,
  getBrowserRuangBelajarActor,
  ruangBelajarClient,
} from "@/lib/ruangBelajar/ruangBelajarClient";
import type { RuangBelajarStore } from "@/lib/ruangBelajar/types";
import { RuangBelajarDashboard, type RuangBelajarSectionId } from "./RuangBelajarDashboard";
import { AkademiBcmView } from "./AkademiBcmView";
import { AkademiIlmuIslamiView } from "./AkademiIlmuIslamiView";
import { IslamicLearningGamesView } from "./IslamicLearningGamesView";
import { UpgradeSkillView } from "./UpgradeSkillView";
import { AkademiWirausahaView } from "./AkademiWirausahaView";
import { ProgressSertifikasiView } from "./ProgressSertifikasiView";
import { LessonPlanGeneratorView } from "./LessonPlanGeneratorView";
import { RuangBelajarCmsView } from "./RuangBelajarCmsView";

interface RuangBelajarContainerProps {
  userRole?: string;
  isPublicPortal?: boolean;
  onRequestLogin?: () => void;
}

export function RuangBelajarContainer({ userRole, onRequestLogin }: RuangBelajarContainerProps) {
  const [store, setStore] = useState<RuangBelajarStore>(() => getRuangBelajarStore());
  const [section, setSection] = useState<RuangBelajarSectionId>("dashboard");
  const [selectedContentId, setSelectedContentId] = useState<string | undefined>(undefined);
  const [selectedQuizId, setSelectedQuizId] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [anonReadCount, setAnonReadCount] = useState<number>(
    () => getAnonymousLocalProgress().completedContentIds.length,
  );

  const actor = useMemo(() => getBrowserRuangBelajarActor(store, userRole), [store, userRole]);

  const refresh = async () => {
    setLoading(true);
    const res = await fetchRuangBelajarSnapshot();
    setLoading(false);
    if (res.store) setStore(res.store);
  };

  useEffect(() => {
    void refresh();
  }, [userRole]);

  const handleMarkRead = async (contentId: string) => {
    if (!actor.isAuthenticated) {
      const nextAnon = recordAnonymousLocalContentRead(contentId);
      setAnonReadCount(nextAnon.completedContentIds.length);
      return;
    }
    const res = await ruangBelajarClient.recordProgress({
      contentId,
      progressPct: 100,
    });
    if (res.ok && res.store) {
      setStore(res.store);
    }
  };

  const handleClaimAnonymousReads = async () => {
    const anon = getAnonymousLocalProgress();
    if (anon.completedContentIds.length === 0) return;
    const res = await ruangBelajarClient.claimAnonymousProgress(anon.completedContentIds);
    if (res.ok) {
      clearAnonymousLocalProgress();
      setAnonReadCount(0);
      if (res.store) setStore(res.store);
      toast.success("Progres bacaan sebelumnya berhasil disimpan ke akun Anda!");
    } else {
      toast.error(res.error || "Gagal menyimpan progres sebelumnya.");
    }
  };

  const NAV_ITEMS: Array<{
    id: RuangBelajarSectionId;
    label: string;
    icon: React.ReactNode;
    visible: boolean;
  }> = [
    {
      id: "dashboard",
      label: "Beranda Belajar",
      icon: <LayoutDashboard className="w-3.5 h-3.5" />,
      visible: true,
    },
    { id: "bcm", label: "Akademi BCM", icon: <Sparkles className="w-3.5 h-3.5" />, visible: true },
    {
      id: "ilmu_islami",
      label: "Akademi Ilmu Islami",
      icon: <BookOpen className="w-3.5 h-3.5" />,
      visible: true,
    },
    {
      id: "games",
      label: "Islamic Games",
      icon: <Gamepad2 className="w-3.5 h-3.5" />,
      visible: true,
    },
    {
      id: "upgrade_skill",
      label: "Upgrade Skill",
      icon: <TrendingUp className="w-3.5 h-3.5" />,
      visible: true,
    },
    {
      id: "wirausaha",
      label: "Akademi Wirausaha",
      icon: <Briefcase className="w-3.5 h-3.5" />,
      visible: true,
    },
    {
      id: "progress",
      label: "Progress & Sertifikasi",
      icon: <GraduationCap className="w-3.5 h-3.5" />,
      visible: true,
    },
    {
      id: "lesson_plan",
      label: "Lesson Plan MT/MS",
      icon: <CalendarClock className="w-3.5 h-3.5" />,
      visible: !actor.isAuthenticated || actor.canUseLessonPlanGenerator,
    },
    {
      id: "cms",
      label: "CMS Konten Kurasi",
      icon: <FileCog className="w-3.5 h-3.5" />,
      visible: actor.canCreateDraft || actor.canReviewContent || actor.canPublishContent,
    },
  ];

  return (
    <div className="space-y-4">
      {/* Header Submodul */}
      <div className="rounded-3xl bg-gradient-to-r from-slate-950 via-emerald-950 to-teal-950 text-white p-5 shadow-md">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge className="bg-emerald-400 text-slate-950 font-black text-[10px]">
                SUBMODUL KEMUBALIGHAN PPG MAGTIM
              </Badge>
              <Badge variant="outline" className="border-white/25 text-emerald-200 text-[10px]">
                {actor.isAuthenticated
                  ? `${actor.username} (${actor.role})`
                  : "Open Access — Publik"}
              </Badge>
            </div>
            <h2 className="text-xl font-black tracking-tight">RUANG BELAJAR MUBALIGH</h2>
            <p className="text-xs text-emerald-100/85 max-w-2xl">
              Pusat pembelajaran terbuka, panduan BCM, ilmu Islami tervalidasi, game edukatif,
              pengembangan diri MT/MS & Generus, kewirausahaan, serta sertifikasi kompetensi
              internal PPG Magtim.
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void refresh()}
            className="border-white/20 bg-white/10 hover:bg-white/20 text-white text-xs rounded-xl"
          >
            <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loading ? "animate-spin" : ""}`} />
            Segarkan
          </Button>
        </div>
      </div>

      {/* Claim Anonymous Progress Banner (if user logged in after browsing publicly) */}
      {actor.isAuthenticated && anonReadCount > 0 && (
        <Card className="rounded-2xl border-emerald-300 bg-emerald-50 p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-emerald-950 font-bold">
            Ditemukan {anonReadCount} materi yang Anda baca sebelum login. Simpan ke progres akun{" "}
            {actor.username}?
          </span>
          <Button
            size="sm"
            onClick={handleClaimAnonymousReads}
            className="bg-emerald-600 hover:bg-emerald-700 text-xs"
          >
            Simpan ke Akun Saya
          </Button>
        </Card>
      )}

      {/* Navigation Pills */}
      <div className="flex flex-wrap gap-1.5 bg-white p-2 rounded-2xl border border-slate-200 shadow-2xs">
        {NAV_ITEMS.filter((i) => i.visible).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setSection(item.id)}
            className={`px-3 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 transition cursor-pointer ${
              section === item.id
                ? "bg-emerald-600 text-white shadow-sm"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            {item.icon}
            {item.label}
          </button>
        ))}
      </div>

      {/* Active Section */}
      {section === "dashboard" && (
        <RuangBelajarDashboard
          store={store}
          actor={actor}
          onNavigate={(target, contentId) => {
            setSelectedContentId(contentId);
            setSection(target);
          }}
          onRequestLogin={onRequestLogin}
        />
      )}

      {section === "bcm" && (
        <AkademiBcmView
          store={store}
          actor={actor}
          initialContentId={selectedContentId}
          onMarkRead={handleMarkRead}
        />
      )}

      {section === "ilmu_islami" && (
        <AkademiIlmuIslamiView
          store={store}
          actor={actor}
          initialContentId={selectedContentId}
          onMarkRead={handleMarkRead}
          onOpenQuiz={(qid) => {
            setSelectedQuizId(qid);
            setSection("games");
          }}
        />
      )}

      {section === "games" && (
        <IslamicLearningGamesView
          store={store}
          actor={actor}
          initialQuizId={selectedQuizId}
          onStoreUpdated={setStore}
        />
      )}

      {section === "upgrade_skill" && (
        <UpgradeSkillView
          store={store}
          actor={actor}
          initialContentId={selectedContentId}
          onMarkRead={handleMarkRead}
          onStoreUpdated={setStore}
          onRequestLogin={onRequestLogin}
        />
      )}

      {section === "wirausaha" && (
        <AkademiWirausahaView
          store={store}
          actor={actor}
          initialContentId={selectedContentId}
          onMarkRead={handleMarkRead}
          onStoreUpdated={setStore}
        />
      )}

      {section === "progress" && (
        <ProgressSertifikasiView
          store={store}
          actor={actor}
          onStoreUpdated={setStore}
          onRequestLogin={onRequestLogin}
        />
      )}

      {section === "lesson_plan" && (
        <LessonPlanGeneratorView store={store} actor={actor} onStoreUpdated={setStore} />
      )}

      {section === "cms" &&
        (actor.canCreateDraft || actor.canReviewContent || actor.canPublishContent) && (
          <RuangBelajarCmsView store={store} actor={actor} onStoreUpdated={setStore} />
        )}
    </div>
  );
}
