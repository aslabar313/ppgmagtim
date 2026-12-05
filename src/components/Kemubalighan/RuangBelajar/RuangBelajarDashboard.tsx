import React, { useMemo } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Award,
  BookOpen,
  Briefcase,
  Flame,
  Gamepad2,
  GraduationCap,
  Lock,
  Sparkles,
  TrendingUp,
  Trophy,
} from "lucide-react";
import { evaluatePathEligibility } from "@/lib/ruangBelajar/ruangBelajarService";
import type {
  LearningContentRecord,
  RuangBelajarActor,
  RuangBelajarStore,
} from "@/lib/ruangBelajar/types";

export type RuangBelajarSectionId =
  | "dashboard"
  | "bcm"
  | "ilmu_islami"
  | "games"
  | "upgrade_skill"
  | "wirausaha"
  | "progress"
  | "lesson_plan"
  | "cms";

interface RuangBelajarDashboardProps {
  store: RuangBelajarStore;
  actor: RuangBelajarActor;
  onNavigate: (section: RuangBelajarSectionId, contentId?: string) => void;
  onRequestLogin?: () => void;
}

export function RuangBelajarDashboard({
  store,
  actor,
  onNavigate,
  onRequestLogin,
}: RuangBelajarDashboardProps) {
  const published = useMemo(
    () => store.contents.filter((c) => c.status === "Published"),
    [store.contents],
  );

  const latestContents = useMemo(
    () =>
      [...published]
        .sort((a, b) => (b.publishedAt || b.createdAt).localeCompare(a.publishedAt || a.createdAt))
        .slice(0, 4),
    [published],
  );

  const popularContents = useMemo(
    () => [...published].sort((a, b) => b.viewCount - a.viewCount).slice(0, 4),
    [published],
  );

  const recommendedContents = useMemo(() => {
    const targetKey = actor.isMubaligh
      ? "MT"
      : actor.isAdminKelompok || actor.isAdminDesa || actor.isAdminDaerah
        ? "Pengurus"
        : "Generus";
    return published.filter((c) => c.targetUsers.includes(targetKey)).slice(0, 4);
  }, [published, actor]);

  const inProgressItems = useMemo(() => {
    if (!actor.isAuthenticated) return [];
    return store.progress
      .filter((p) => p.username === actor.username)
      .map((p) => ({
        progress: p,
        content: published.find((c) => c.id === p.contentId),
      }))
      .filter((x): x is { progress: typeof x.progress; content: LearningContentRecord } =>
        Boolean(x.content),
      )
      .slice(0, 4);
  }, [actor, store.progress, published]);

  const activeChallenges = useMemo(
    () => store.challenges.filter((c) => c.status === "ACTIVE").slice(0, 3),
    [store.challenges],
  );

  const levelSummary = useMemo(() => {
    if (!actor.isAuthenticated || store.paths.length === 0) return null;
    const evaluations = store.paths.map((p) => evaluatePathEligibility(store, actor.username, p));
    const achieved = evaluations.filter((e) => e.eligible);
    const current = achieved.length > 0 ? achieved[achieved.length - 1].path.targetLevel : "Pemula";
    const completedCount = store.progress.filter(
      (p) => p.username === actor.username && p.status === "completed",
    ).length;
    return {
      currentLevel: current,
      completedCount,
      certificatesCount: store.certificates.filter((c) => c.username === actor.username).length,
    };
  }, [actor, store]);

  const PILLAR_CARDS: Array<{
    id: RuangBelajarSectionId;
    title: string;
    subtitle: string;
    count: number;
    icon: React.ReactNode;
    style: string;
  }> = [
    {
      id: "bcm",
      title: "1. Akademi BCM",
      subtitle: "Bermain, Cerita & Menyanyi ramah anak",
      count: published.filter((c) => c.pillar === "bcm").length,
      icon: <Sparkles className="w-5 h-5 text-amber-600" />,
      style: "border-amber-200 bg-amber-50/60 hover:border-amber-400",
    },
    {
      id: "ilmu_islami",
      title: "2. Akademi Ilmu Islami",
      subtitle: "14 topik tervalidasi Al-Qur'an & Hadis",
      count: published.filter((c) => c.pillar === "ilmu_islami").length,
      icon: <BookOpen className="w-5 h-5 text-emerald-600" />,
      style: "border-emerald-200 bg-emerald-50/60 hover:border-emerald-400",
    },
    {
      id: "games",
      title: "3. Islamic Learning Games",
      subtitle: "10 jenis permainan & kuis interaktif",
      count: store.quizzes.filter((q) => q.status === "Published").length,
      icon: <Gamepad2 className="w-5 h-5 text-indigo-600" />,
      style: "border-indigo-200 bg-indigo-50/60 hover:border-indigo-400",
    },
    {
      id: "upgrade_skill",
      title: "4. Upgrade Skill",
      subtitle: "Public Speaking, Manajemen, Psikologi & Digital",
      count: published.filter((c) => c.pillar === "upgrade_skill").length,
      icon: <TrendingUp className="w-5 h-5 text-sky-600" />,
      style: "border-sky-200 bg-sky-50/60 hover:border-sky-400",
    },
    {
      id: "wirausaha",
      title: "5. Akademi Wirausaha",
      subtitle: "7 level bisnis & Business Simulation Game",
      count: published.filter((c) => c.pillar === "wirausaha").length,
      icon: <Briefcase className="w-5 h-5 text-teal-600" />,
      style: "border-teal-200 bg-teal-50/60 hover:border-teal-400",
    },
    {
      id: "progress",
      title: "6. Progress & Sertifikasi",
      subtitle: "Portofolio, praktik, tantangan & sertifikat",
      count: store.paths.length,
      icon: <GraduationCap className="w-5 h-5 text-purple-600" />,
      style: "border-purple-200 bg-purple-50/60 hover:border-purple-400",
    },
  ];

  const openContent = (c: LearningContentRecord) => {
    const target: RuangBelajarSectionId =
      c.pillar === "bcm"
        ? "bcm"
        : c.pillar === "ilmu_islami"
          ? "ilmu_islami"
          : c.pillar === "upgrade_skill"
            ? "upgrade_skill"
            : c.pillar === "wirausaha"
              ? "wirausaha"
              : "games";
    onNavigate(target, c.id);
  };

  return (
    <div className="space-y-5">
      {/* Personal Progress Section — ONLY rendered when user is logged in */}
      {actor.isAuthenticated && levelSummary ? (
        <Card className="rounded-2xl border-emerald-200 bg-gradient-to-r from-emerald-50 via-white to-teal-50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Badge className="bg-emerald-600 text-white text-[10px]">PROGRES PRIBADI</Badge>
                <span className="text-xs font-bold text-slate-600">
                  Akun: <strong>{actor.username}</strong> ({actor.role})
                </span>
              </div>
              <div className="text-sm font-black text-slate-900">
                Kompetensi Saat Ini:{" "}
                <span className="text-emerald-700">{levelSummary.currentLevel}</span> •{" "}
                {levelSummary.completedCount} Materi Selesai • {levelSummary.certificatesCount}{" "}
                Sertifikat Internal
              </div>
            </div>
            <Button
              size="sm"
              onClick={() => onNavigate("progress")}
              className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl"
            >
              <Award className="w-4 h-4 mr-1.5" /> Lihat Portofolio & Sertifikat
            </Button>
          </div>
          {inProgressItems.length > 0 && (
            <div className="mt-3 pt-3 border-t border-emerald-200/70 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {inProgressItems.map(({ progress, content }) => (
                <button
                  key={progress.id}
                  type="button"
                  onClick={() => openContent(content)}
                  className="text-left p-2.5 rounded-xl bg-white border border-emerald-200 hover:border-emerald-400 transition cursor-pointer"
                >
                  <div className="text-[10px] font-bold text-emerald-700 uppercase">
                    {progress.status === "completed"
                      ? "Selesai"
                      : `Progres ${progress.progressPct}%`}
                  </div>
                  <div className="text-xs font-bold text-slate-900 line-clamp-1 mt-0.5">
                    {content.title}
                  </div>
                </button>
              ))}
            </div>
          )}
        </Card>
      ) : (
        /* Open Access Notice for Anonymous Visitors — NO personal progress shown */
        <Card className="rounded-2xl border-sky-200 bg-sky-50/70 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-xs font-black text-sky-950 flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-sky-600" />
              Mode Akses Terbuka (Open Access) — Seluruh Materi, Cerita & Game Publik Dapat Diakses
              Gratis Tanpa Login
            </div>
            <p className="text-xs text-sky-800">
              Progres belajar pribadi tidak disimpan sebagai identitas personal selama Anda belum
              masuk. Login opsional hanya jika ingin menyimpan progres, portofolio, dan sertifikat.
            </p>
          </div>
          {onRequestLogin && (
            <Button
              size="sm"
              variant="outline"
              onClick={onRequestLogin}
              className="border-sky-300 bg-white text-sky-900 hover:bg-sky-100 text-xs font-bold rounded-xl shrink-0"
            >
              <Lock className="w-3.5 h-3.5 mr-1.5" /> Login Opsional
            </Button>
          )}
        </Card>
      )}

      {/* 6 Kategori Pembelajaran Utama */}
      <div>
        <h3 className="text-xs font-black uppercase tracking-wider text-slate-500 mb-2.5">
          6 Pilar Pembelajaran Ruang Belajar Mubaligh
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {PILLAR_CARDS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => onNavigate(p.id)}
              className={`text-left p-4 rounded-2xl border transition shadow-xs cursor-pointer ${p.style}`}
            >
              <div className="flex items-center justify-between">
                <div className="h-9 w-9 rounded-xl bg-white border border-slate-200/80 flex items-center justify-center shadow-2xs">
                  {p.icon}
                </div>
                <Badge variant="outline" className="bg-white text-[10px] font-bold">
                  {p.count} modul
                </Badge>
              </div>
              <div className="text-sm font-black text-slate-900 mt-3">{p.title}</div>
              <div className="text-xs text-slate-600 mt-0.5">{p.subtitle}</div>
            </button>
          ))}
        </div>
      </div>

      {/* Game Edukasi & Tantangan Mingguan */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="rounded-2xl border-indigo-200 bg-gradient-to-br from-indigo-950 via-slate-900 to-indigo-900 text-white p-5 flex flex-col justify-between gap-4">
          <div className="space-y-1.5">
            <Badge className="bg-amber-400 text-slate-950 text-[10px] font-black">
              ARENA GAME & SIMULASI
            </Badge>
            <h4 className="text-base font-black">Islamic Learning Games & Business Simulation</h4>
            <p className="text-xs text-indigo-100/85 leading-relaxed">
              Mainkan 10 mode permainan Islami (Cerdas Cermat, Tebak Tokoh, Puzzle Hijaiyah, Battle
              Quiz) atau uji ketangkasan bisnis di Business Simulation Game tanpa perlu login.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={() => onNavigate("games")}
              className="bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs rounded-xl"
            >
              <Gamepad2 className="w-4 h-4 mr-1.5" /> Mainkan Learning Games
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => onNavigate("wirausaha")}
              className="border-indigo-400/40 bg-white/10 hover:bg-white/20 text-white font-bold text-xs rounded-xl"
            >
              <Briefcase className="w-4 h-4 mr-1.5" /> Simulasi Usaha
            </Button>
          </div>
        </Card>

        <Card className="rounded-2xl border-amber-200 bg-white p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="text-xs font-black text-slate-900 flex items-center gap-1.5">
              <Flame className="w-4 h-4 text-amber-500" /> Tantangan Mingguan Aktif
            </div>
            <button
              type="button"
              onClick={() => onNavigate("progress")}
              className="text-[11px] font-bold text-emerald-700 hover:underline cursor-pointer"
            >
              Lihat Semua →
            </button>
          </div>
          <div className="space-y-2">
            {activeChallenges.map((ch) => (
              <div
                key={ch.id}
                className="p-2.5 rounded-xl bg-amber-50/70 border border-amber-200/80 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900">{ch.title}</span>
                  <Badge className="bg-amber-200 text-amber-950 text-[10px] shrink-0">
                    {ch.maxPoints} poin
                  </Badge>
                </div>
                <p className="text-[11px] text-slate-600 mt-1 line-clamp-2">{ch.instructions}</p>
              </div>
            ))}
          </div>
        </Card>
      </div>

      {/* Materi Terbaru, Populer & Rekomendasi */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="rounded-2xl border-slate-200 p-4 space-y-2.5">
          <div className="text-xs font-black text-slate-900 flex items-center gap-1.5">
            <Sparkles className="w-4 h-4 text-emerald-600" /> Materi Terbaru
          </div>
          <div className="space-y-2">
            {latestContents.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => openContent(c)}
                className="w-full text-left p-2.5 rounded-xl border border-slate-100 hover:border-emerald-300 hover:bg-emerald-50/40 transition cursor-pointer"
              >
                <div className="text-xs font-bold text-slate-900 line-clamp-1">{c.title}</div>
                <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-2">
                  <span>{c.ageGroup}</span>•<span>{c.durationMinutes} mnt</span>
                </div>
              </button>
            ))}
          </div>
        </Card>

        <Card className="rounded-2xl border-slate-200 p-4 space-y-2.5">
          <div className="text-xs font-black text-slate-900 flex items-center gap-1.5">
            <Trophy className="w-4 h-4 text-amber-500" /> Materi Populer
          </div>
          <div className="space-y-2">
            {popularContents.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => openContent(c)}
                className="w-full text-left p-2.5 rounded-xl border border-slate-100 hover:border-amber-300 hover:bg-amber-50/40 transition cursor-pointer"
              >
                <div className="text-xs font-bold text-slate-900 line-clamp-1">{c.title}</div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  {c.pillar.toUpperCase()} • {c.difficulty}
                </div>
              </button>
            ))}
          </div>
        </Card>

        <Card className="rounded-2xl border-slate-200 p-4 space-y-2.5">
          <div className="text-xs font-black text-slate-900 flex items-center gap-1.5">
            <TrendingUp className="w-4 h-4 text-indigo-600" /> Rekomendasi Pembelajaran
          </div>
          <div className="space-y-2">
            {recommendedContents.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => openContent(c)}
                className="w-full text-left p-2.5 rounded-xl border border-slate-100 hover:border-indigo-300 hover:bg-indigo-50/40 transition cursor-pointer"
              >
                <div className="text-xs font-bold text-slate-900 line-clamp-1">{c.title}</div>
                <div className="text-[11px] text-slate-500 mt-0.5 line-clamp-1">
                  {c.description}
                </div>
              </button>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
