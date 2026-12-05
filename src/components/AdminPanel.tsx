import React, { Suspense, lazy, useState, useEffect } from "react";
import { 
  getGenerus, getMubalighSetempat, getMubalighTugasan, getKelompok, getPresensi, getRaport, getSarpras,
  getUserDetails, getRoleFromUsername, ROLE_HIERARCHY
} from "@/lib/mockData";
import { getJakartaTodayIso } from "@/lib/jamaah/ageAndPeriod";
import { fetchJamaahSnapshotFromServer } from "@/lib/jamaah/actorClient";
import { getJamaahStore } from "@/lib/jamaah/jamaahService";
import { fetchPresensiSnapshotFromServer } from "@/lib/presensi/presensiClient";
import { getPresensiStore } from "@/lib/presensi/presensiService";
import { getBrowserPresensiActor } from "@/lib/presensi/rbac";
import type { DatabaseSubTab } from "./Jamaah/DatabaseHubContainer";
import { NotificationCenterBell } from "./Jamaah/NotificationCenterBell";
import { PanelErrorBoundary } from "@/components/ui/PanelErrorBoundary";

const SiswaPanel = lazy(() => import("./SiswaPanel").then((m) => ({ default: m.SiswaPanel })));
const GuruPanel = lazy(() => import("./GuruPanel").then((m) => ({ default: m.GuruPanel })));
const PresensiPanel = lazy(() => import("./PresensiPanel").then((m) => ({ default: m.PresensiPanel })));
const RaportPanel = lazy(() => import("./RaportPanel").then((m) => ({ default: m.RaportPanel })));
const KurikulumPanel = lazy(() => import("./KurikulumPanel").then((m) => ({ default: m.KurikulumPanel })));
const SarprasPanel = lazy(() => import("./SarprasPanel").then((m) => ({ default: m.SarprasPanel })));
const InventarisPanel = lazy(() => import("./InventarisPanel").then((m) => ({ default: m.InventarisPanel })));
const WhatsAppPanel = lazy(() => import("./WhatsAppPanel").then((m) => ({ default: m.WhatsAppPanel })));
const AnalitikPanel = lazy(() => import("./AnalitikPanel").then((m) => ({ default: m.AnalitikPanel })));
const MapPanel = lazy(() => import("./MapPanel").then((m) => ({ default: m.MapPanel })));
const AuditPanel = lazy(() => import("./AuditPanel").then((m) => ({ default: m.AuditPanel })));
const BackupPanel = lazy(() => import("./BackupPanel").then((m) => ({ default: m.BackupPanel })));
const GaleriPanel = lazy(() => import("./GaleriPanel").then((m) => ({ default: m.GaleriPanel })));
const PengumumanPanel = lazy(() => import("./PengumumanPanel").then((m) => ({ default: m.PengumumanPanel })));
const RankingPanel = lazy(() => import("./RankingPanel").then((m) => ({ default: m.RankingPanel })));
const EnterpriseModuleLoader = lazy(() =>
  import("./EnterpriseModuleLoader").then((m) => ({ default: m.EnterpriseModuleLoader }))
);
const APIDocsPanel = lazy(() => import("./APIDocsPanel").then((m) => ({ default: m.APIDocsPanel })));
const LaporanPerubahanPanel = lazy(() =>
  import("./LaporanPerubahanPanel").then((m) => ({ default: m.LaporanPerubahanPanel }))
);
const MonevPPGContainer = lazy(() =>
  import("./MonevPPGContainer").then((m) => ({ default: m.MonevPPGContainer }))
);
const PendanaanPanel = lazy(() => import("./PendanaanPanel").then((m) => ({ default: m.PendanaanPanel })));
const FestivalGenerusContainer = lazy(() =>
  import("./FestivalGenerus/FestivalGenerusContainer").then((m) => ({ default: m.FestivalGenerusContainer }))
);
const KemubalighanContainer = lazy(() =>
  import("./Kemubalighan/KemubalighanContainer").then((m) => ({ default: m.KemubalighanContainer }))
);
const KegiatanPanel = lazy(() => import("./KegiatanPanel").then((m) => ({ default: m.KegiatanPanel })));
const DatabaseHubContainer = lazy(() =>
  import("./Jamaah/DatabaseHubContainer").then((m) => ({ default: m.DatabaseHubContainer }))
);
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { 
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip as ChartTooltip, 
  ResponsiveContainer, AreaChart, Area
} from "recharts";
import { 
  LayoutDashboard, Users, UserCheck, Calendar, MapPin, LogOut, 
  TrendingUp, BookOpen, MessageSquare, Wrench, FileText, ChevronRight, ChevronDown,
  Shield, Download, Eye, Award, Settings, Layers, Wifi, Bell, History, ClipboardList,
  AlertCircle, BarChart3, Star, Map, CheckCircle2, GraduationCap, Clock, Database, CreditCard, Wallet, Coins,
  Trophy, Menu, ArrowLeft, Archive, ShieldCheck, CalendarCheck2
} from "lucide-react";
import { toast } from "sonner";
import { QuickAccessMenu } from "./QuickAccessMenu";
import {
  buildTabUrlPath,
  canRoleAccessTab,
  getAccessibleQuickAccessItems,
  resolveDatabaseSubFromSearch,
  resolveTabFromSearch,
} from "@/lib/quickAccess";

interface AdminPanelProps {
  initialRole: string;
  onLogout: () => void;
}

export function AdminPanel({ initialRole, onLogout }: AdminPanelProps) {
  const [loggedUser] = useState<string | null>(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("sim_tpq_logged_user");
    }
    return null;
  });

  const actualMaxRole =
    initialRole === "bendahara_daerah"
      ? "bendahara_daerah"
      : loggedUser
      ? getRoleFromUsername(loggedUser)
      : initialRole || "Viewer";

  const [role, setRole] = useState(() => {
    if (typeof window !== "undefined") {
      const storedRole = localStorage.getItem("sim_tpq_logged_role") || initialRole;
      if (actualMaxRole !== "Super Admin") {
        return actualMaxRole;
      }
      const allowedRoles = ROLE_HIERARCHY[actualMaxRole] || ["Viewer"];
      if (allowedRoles.includes(storedRole)) {
        return storedRole;
      }
      return actualMaxRole;
    }
    return initialRole;
  });

  const isAldi = loggedUser === "superadminaldi";

  const hasAccessTo = (tabName: string): boolean =>
    canRoleAccessTab({ role, actualMaxRole, tabName, isAldi });

  const canAccessDatabaseQuality = (() => {
    const r = role.toLowerCase();
    return r !== "viewer" && r !== "pengajar";
  })();

  const canAccessDatabaseAdmin = hasAccessTo("siswa") || hasAccessTo("guru");

  const [initialUrlResolution] = useState(() => {
    if (typeof window === "undefined") {
      return { tab: "dashboard", denied: false, requestedTab: null };
    }
    return resolveTabFromSearch(window.location.search, (tabName) =>
      canRoleAccessTab({ role, actualMaxRole, tabName, isAldi })
    );
  });

  const [initialDbSubResolution] = useState(() => {
    if (typeof window === "undefined") {
      return {
        isLegacyRedirect: false,
        subTab: (canAccessDatabaseAdmin ? "administrasi" : "monitoring") as DatabaseSubTab,
        adminSubView: undefined,
      };
    }
    return resolveDatabaseSubFromSearch(
      window.location.search,
      canAccessDatabaseQuality,
      canAccessDatabaseAdmin
    );
  });

  const [activeTab, setActiveTab] = useState<string>(() =>
    initialUrlResolution.requestedTab
      ? initialUrlResolution.tab
      : role === "bendahara_daerah" || role === "admin_dana_ppg"
      ? "pendanaan"
      : initialUrlResolution.tab
  );
  const [databaseSubTab, setDatabaseSubTab] = useState<DatabaseSubTab>(initialDbSubResolution.subTab);
  const [databaseAdminView, setDatabaseAdminView] = useState<"jamaah" | "wilayah" | "mubaligh" | undefined>(
    initialDbSubResolution.adminSubView
  );
  const [databaseMenuOpen, setDatabaseMenuOpen] = useState<boolean>(true);
  const [mobileNavOpen, setMobileNavOpen] = useState<boolean>(false);
  const [logoFailed, setLogoFailed] = useState<boolean>(false);
  const [notifTick, setNotifTick] = useState<number>(0);
  const [dashboardSyncTick, setDashboardSyncTick] = useState<number>(0);

  useEffect(() => {
    let active = true;
    const presensiActor = getBrowserPresensiActor(role);
    void Promise.all([
      fetchJamaahSnapshotFromServer(),
      fetchPresensiSnapshotFromServer(presensiActor),
    ]).then(() => {
      if (active) setDashboardSyncTick((t) => t + 1);
    });
    return () => {
      active = false;
    };
  }, [role]);

  const navigateToTab = (
    nextTab: string,
    nextDbSub?: DatabaseSubTab,
    nextAdminView?: "jamaah" | "wilayah" | "mubaligh"
  ) => {
    if (nextTab !== "dashboard" && !hasAccessTo(nextTab)) {
      toast.error("Akses ditolak: Anda tidak memiliki izin untuk membuka halaman tersebut.");
      setActiveTab("dashboard");
      if (typeof window !== "undefined") {
        const cleanUrl = buildTabUrlPath("dashboard", window.location.pathname, window.location.search);
        window.history.replaceState(null, "", cleanUrl);
      }
      return;
    }

    let resolvedSub = nextDbSub;
    if (nextTab === "database") {
      const candidate = resolvedSub || databaseSubTab || (canAccessDatabaseAdmin ? "administrasi" : "monitoring");
      if (candidate === "quality" && !canAccessDatabaseQuality) {
        resolvedSub = "monitoring";
      } else if (candidate === "administrasi" && !canAccessDatabaseAdmin) {
        resolvedSub = "monitoring";
      } else {
        resolvedSub = candidate;
      }
      setDatabaseSubTab(resolvedSub);
      setDatabaseAdminView(nextAdminView);
      setDatabaseMenuOpen(true);
    }

    setActiveTab(nextTab);
    if (typeof window !== "undefined") {
      const targetUrl = buildTabUrlPath(
        nextTab,
        window.location.pathname,
        window.location.search,
        nextTab === "database" ? resolvedSub : undefined
      );
      const currentUrl = `${window.location.pathname}${window.location.search}`;
      if (targetUrl !== currentUrl) {
        window.history.pushState(null, "", targetUrl);
      }
    }
  };

  useEffect(() => {
    if (initialUrlResolution.denied && typeof window !== "undefined") {
      const cleanUrl = buildTabUrlPath("dashboard", window.location.pathname, window.location.search);
      window.history.replaceState(null, "", cleanUrl);
      toast.error("Akses ditolak: Anda tidak memiliki izin untuk membuka URL tersebut.");
    } else if (initialDbSubResolution.isLegacyRedirect && typeof window !== "undefined") {
      const canonicalUrl = buildTabUrlPath(
        "database",
        window.location.pathname,
        window.location.search,
        initialDbSubResolution.subTab
      );
      window.history.replaceState(null, "", canonicalUrl);
    }
  }, [initialUrlResolution.denied, initialDbSubResolution.isLegacyRedirect, initialDbSubResolution.subTab]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handlePopState = () => {
      const resolution = resolveTabFromSearch(window.location.search, (tabName) =>
        canRoleAccessTab({ role, actualMaxRole, tabName, isAldi })
      );
      if (resolution.denied) {
        const cleanUrl = buildTabUrlPath("dashboard", window.location.pathname, window.location.search);
        window.history.replaceState(null, "", cleanUrl);
        setActiveTab("dashboard");
        toast.error("Akses ditolak: Anda tidak memiliki izin untuk membuka URL tersebut.");
        return;
      }
      if (resolution.tab === "database") {
        const rLower = role.toLowerCase();
        const allowQual = rLower !== "viewer" && rLower !== "pengajar";
        const allowAdmin =
          canRoleAccessTab({ role, actualMaxRole, tabName: "siswa", isAldi }) ||
          canRoleAccessTab({ role, actualMaxRole, tabName: "guru", isAldi });
        const subRes = resolveDatabaseSubFromSearch(window.location.search, allowQual, allowAdmin);
        setDatabaseSubTab(subRes.subTab);
        setDatabaseAdminView(subRes.adminSubView);
      }
      setActiveTab(resolution.tab);
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [role, actualMaxRole, isAldi]);

  useEffect(() => {
    if (activeTab !== "dashboard" && !canRoleAccessTab({ role, actualMaxRole, tabName: activeTab, isAldi })) {
      setActiveTab("dashboard");
      if (typeof window !== "undefined") {
        const cleanUrl = buildTabUrlPath("dashboard", window.location.pathname, window.location.search);
        window.history.replaceState(null, "", cleanUrl);
      }
      toast.error("Akses disesuaikan: Peran aktif tidak memiliki izin untuk halaman sebelumnya.");
    }
  }, [activeTab, role, actualMaxRole, isAldi]);

  useEffect(() => {
    if (loggedUser) {
      const details = getUserDetails(loggedUser);
      if (details) {
        if (details.role !== "Super Admin") {
          if (role !== details.role) {
            setRole(details.role);
            localStorage.setItem("sim_tpq_logged_role", details.role);
            toast.error("Akses ditolak: Peran Anda dikunci pada tingkat " + details.role);
          }
          if (localStorage.getItem("sim_tpq_active_scope") !== details.scope) {
            localStorage.setItem("sim_tpq_active_scope", details.scope);
          }
        } else {
          const allowedRoles = ROLE_HIERARCHY[details.role] || ["Viewer"];
          if (!allowedRoles.includes(role)) {
            setRole(details.role);
            localStorage.setItem("sim_tpq_logged_role", details.role);
            localStorage.setItem("sim_tpq_active_scope", details.scope);
            toast.error("Deteksi akses tidak sah: Peran disesuaikan kembali sesuai kredensial Anda.");
          }
        }
      }
    }
  }, [loggedUser, role]);

  // PWA Install prompt listener
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);

  useEffect(() => {
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    };
  }, []);

  const handleInstallPwa = () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      deferredPrompt.userChoice.then((choiceResult: any) => {
        if (choiceResult.outcome === "accepted") {
          toast.success("Aplikasi PPG MAGETAN TIMUR CENTER berhasil terpasang di perangkat Anda!");
        } else {
          toast.info("Pemasangan aplikasi dibatalkan.");
        }
        setDeferredPrompt(null);
      });
    } else {
      toast.info("Untuk memasang PPG MAGETAN TIMUR CENTER di iPhone/iPad (iOS): ketuk tombol 'Bagikan' (Share) di Safari, lalu pilih 'Tambahkan ke Layar Utama' (Add to Home Screen).");
    }
  };

  // Local datasets
  const generusList = getGenerus();
  const totalGenerus = generusList.length;
  const totalGuru = getMubalighSetempat().length + getMubalighTugasan().length;
  const totalKelompok = getKelompok().length;
  const totalPresensi = getPresensi().length;
  const raports = getRaport();
  const totalRaportIsi = raports.length;
  const sarpras = getSarpras();
  const totalSarprasLayak = sarpras.filter(s => s.statusLayak).length;

  // Determine active hierarchy level
  const getHierarchyLevel = () => {
    if (role === "Super Admin" || role === "Admin Daerah") return "daerah";
    if (role === "Admin Desa") return "desa";
    return "kelompok";
  };

  const level = getHierarchyLevel();

  const handleRoleChange = (newRole: string) => {
    if (actualMaxRole !== "Super Admin") {
      toast.error("Akses Ditolak: Hanya Super Admin yang diizinkan beralih peran!");
      return;
    }
    const allowedRoles = ROLE_HIERARCHY[actualMaxRole] || ["Viewer"];
    if (!allowedRoles.includes(newRole)) {
      toast.error("Akses Ditolak: Anda tidak memiliki otoritas untuk peran ini!");
      return;
    }
    setRole(newRole);
    localStorage.setItem("sim_tpq_logged_role", newRole);
    if (newRole === "Super Admin" || newRole === "Admin Daerah" || newRole === "Viewer") {
      localStorage.setItem("sim_tpq_active_scope", "Semua");
    } else if (newRole === "Admin Desa") {
      const currentScope = localStorage.getItem("sim_tpq_active_scope") || "";
      if (!currentScope.startsWith("Desa ")) {
        localStorage.setItem("sim_tpq_active_scope", "Desa Selatan");
      }
    } else if (newRole === "Admin Kelompok" || newRole === "Pengajar") {
      const currentScope = localStorage.getItem("sim_tpq_active_scope") || "";
      if (!currentScope.startsWith("Kelompok ")) {
        localStorage.setItem("sim_tpq_active_scope", "Kelompok Karas");
      }
    }
    toast.info(`Peran beralih ke: ${newRole}. Hierarki dashboard disesuaikan.`);
  };

  const quickAccessItems = getAccessibleQuickAccessItems(hasAccessTo);

  const renderContent = () => {
    if (!hasAccessTo(activeTab)) {
      return renderDashboardBertingkat();
    }
    switch (activeTab) {
      case "kegiatan":
        return <KegiatanPanel />;
      case "database":
        return (
          <DatabasePanelView
            role={role}
            canAccessSiswa={hasAccessTo("siswa")}
            canAccessGuru={hasAccessTo("guru")}
            initialSubTab={databaseSubTab}
            initialAdminSubView={databaseAdminView}
            onSubTabChange={(sub) => navigateToTab("database", sub)}
            onReportPublished={() => setNotifTick((t) => t + 1)}
          />
        );
      case "siswa":
        return <SiswaPanel userRole={role} />;
      case "guru":
        return <GuruPanel userRole={role} />;
      case "monitoring_mubaligh":
        return <MonevPPGContainer userRole={role} />;
      case "festival_generus":
        return <FestivalGenerusContainer userRole={role} />;
      case "kemubalighan":
        return <KemubalighanContainer userRole={role} />;
      case "pendanaan":
        return <PendanaanPanel userRole={role} />;
      case "presensi":
        return <PresensiPanel userRole={role} initialMode="input" />;
      case "raport":
        return <RaportPanel userRole={role} />;
      case "kurikulum":
        return <KurikulumPanel userRole={role} />;
      case "map":
        return <MapPanel userRole={role} />;
      case "sarpras":
        return <SarprasInventarisView role={role} />;
      case "galeri":
        return <GaleriPanel userRole={role} />;
      case "pengumuman":
        return <PengumumanPanel userRole={role} />;
      case "ranking":
        return <RankingPanel />;

      case "whatsapp":
        return <WhatsAppPanel userRole={role} />;
      case "analitik":
        return <AnalitikPanel role={role} level={level} />;
      case "safety":
        return <SafetyView role={role} />;
      case "laporan_perubahan":
        return <LaporanPerubahanPanel />;
      default:
        if (["inventaris", "sertifikat", "feedback", "ai_assistant"].includes(activeTab)) {
          return <EnterpriseModuleLoader activeTab={activeTab} role={role} />;
        }
        return renderDashboardBertingkat();
    }
  };

  const renderDashboardBertingkat = () => {
    const activeScope = typeof window !== "undefined" ? (localStorage.getItem("sim_tpq_active_scope") || "Kelompok Karas") : "Kelompok Karas";
    const jamaahStore = getJamaahStore();
    const presensiStore = getPresensiStore();
    const activeJamaahAll = jamaahStore.jamaah.filter((j) => !j.isMerged && j.statusJamaah === "Aktif");
    const klpById = new globalThis.Map(jamaahStore.kelompoks.map((k) => [k.id, k]));
    const desaById = new globalThis.Map(jamaahStore.desas.map((d) => [d.id, d]));

    const studentList = activeJamaahAll.filter((j) => {
      const klp = klpById.get(j.kelompokId);
      return klp?.namaKelompok === activeScope;
    });

    // Live Jakarta Gregorian & Hijri dates (Asia/Jakarta)
    const todayIso = getJakartaTodayIso();
    const nowDateObj = new Date();
    const formattedTodayId = new Intl.DateTimeFormat("id-ID", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "Asia/Jakarta",
    }).format(nowDateObj);
    let formattedHijriId = todayIso;
    try {
      formattedHijriId = new Intl.DateTimeFormat("id-ID-u-ca-islamic", {
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "Asia/Jakarta",
      }).format(nowDateObj);
    } catch {
      formattedHijriId = todayIso;
    }

    // Unified attendance statistics (includes MANUAL, RFID, FACE_RECOGNITION)
    const allUnifiedTx = presensiStore.transactions.filter(
      (t) => t.statusKehadiran !== "BELUM_ADA_KETERANGAN",
    );
    const isPresentStatus = (s: string) => s === "HADIR" || s === "TERLAMBAT";

    const presensiHariIni = allUnifiedTx.filter(
      (t) => t.namaKelompokAtTime === activeScope && t.tanggal === todayIso,
    );
    const totalHadir = presensiHariIni.filter((t) => isPresentStatus(t.statusKehadiran)).length;
    const attendancePercentage =
      presensiHariIni.length > 0 ? Math.round((totalHadir / presensiHariIni.length) * 100) : 0;

    // Last 7 days real trend for Kelompok
    const [ty, tm, td] = todayIso.split("-").map(Number);
    const baseUtc = Date.UTC(ty, tm - 1, td);
    const weeklyTrendData = Array.from({ length: 7 }, (_, i) => {
      const dt = new Date(baseUtc - (6 - i) * 86400000);
      const iso = dt.toISOString().slice(0, 10);
      const label = new Intl.DateTimeFormat("id-ID", {
        weekday: "short",
        timeZone: "Asia/Jakarta",
      }).format(dt);
      const dayTx = allUnifiedTx.filter(
        (t) => t.namaKelompokAtTime === activeScope && t.tanggal === iso,
      );
      const hadirCount = dayTx.filter((t) => isPresentStatus(t.statusKehadiran)).length;
      return { name: label, Presensi: hadirCount };
    });

    // Last 3 months real trend helper
    const buildMonthlyTrend = (txPool: typeof allUnifiedTx) => {
      return Array.from({ length: 3 }, (_, i) => {
        const refMonth = new Date(Date.UTC(ty, tm - 1 - (2 - i), 1));
        const ym = refMonth.toISOString().slice(0, 7);
        const label = new Intl.DateTimeFormat("id-ID", {
          month: "short",
          timeZone: "UTC",
        }).format(refMonth);
        const monthTx = txPool.filter((t) => t.tanggal.startsWith(ym));
        const hadirCount = monthTx.filter((t) => isPresentStatus(t.statusKehadiran)).length;
        const pct = monthTx.length > 0 ? Math.round((hadirCount / monthTx.length) * 100) : 0;
        return { name: label, Persentase: pct };
      });
    };
    const daerahMonthlyTrend = buildMonthlyTrend(allUnifiedTx);

    // Student Categories (from Generus fallback/mockData usia or dynamic)
    const caberawitCount = studentList.filter((j) => {
      const legacy = generusList.find((g) => g.id === j.id);
      return legacy ? legacy.usia < 13 : false;
    }).length;
    const mudamudiCount = Math.max(0, studentList.length - caberawitCount);
    const totalGenerusKelompok = studentList.length;

    const getGreetingName = () => {
      if (loggedUser === "superadminaldi") return "Ust. Aldi";
      if (loggedUser === "superadminharjito") return "Ust. Harjito";
      if (loggedUser?.startsWith("pengajar")) return "Ust. Ahmad";
      return "Ustadz";
    };
    const greetingName = getGreetingName();
    const teachersKelompok =
      getMubalighSetempat().filter((m) => m.kelompok === activeScope).length +
      getMubalighTugasan().filter((m) => m.kelompok === activeScope).length;
    const activeKelompokEventsCount = presensiStore.events.filter(
      (e) =>
        (e.kelompokName === activeScope || e.cakupan === "DAERAH") &&
        (e.status === "ACTIVE" || e.status === "READY" || e.status === "OPEN" || e.status === "IN_PROGRESS"),
    ).length;
    const newMonthStr = todayIso.slice(0, 7);
    const kelompokNewThisMonth = studentList.filter((j) =>
      (j.createdAt || "").startsWith(newMonthStr),
    ).length;
    const kelompokRaports = raports.filter((r) => r.namaKelompok === activeScope);
    const kelompokRaportProgressPct =
      totalGenerusKelompok > 0
        ? Math.min(100, Math.round((kelompokRaports.length / totalGenerusKelompok) * 100))
        : 0;

    // Super Admin / Daerah statistics
    const totalCaberawitDaerah = generusList.filter((g) => g.usia < 13).length;
    const totalMudamudiDaerah = generusList.filter((g) => g.usia >= 13 && g.usia <= 22).length;
    const totalGuruDaerah = totalGuru;
    const totalPresensiHariIniDaerah = allUnifiedTx.filter((t) => t.tanggal === todayIso);
    const totalHadirDaerah = totalPresensiHariIniDaerah.filter((t) =>
      isPresentStatus(t.statusKehadiran),
    ).length;
    const attendancePercentageDaerah =
      totalPresensiHariIniDaerah.length > 0
        ? Math.round((totalHadirDaerah / totalPresensiHariIniDaerah.length) * 100)
        : 0;

    // Desa statistics (based on activeScope e.g. "Desa Selatan")
    const kelompoksDesa = getKelompok().filter((k) => k.desa === activeScope);
    const totalKelompoksDesa = kelompoksDesa.length;
    const kelompoksNamesDesa = kelompoksDesa.map((k) => k.namaKelompok);
    const studentListDesa = activeJamaahAll.filter((j) => {
      const klp = klpById.get(j.kelompokId);
      const desa = klp ? desaById.get(klp.desaId) : undefined;
      return desa?.nama === activeScope || (klp && kelompoksNamesDesa.includes(klp.namaKelompok));
    });
    const totalGenerusDesa = studentListDesa.length;
    const caberawitDesaCount = generusList.filter(
      (g) => kelompoksNamesDesa.includes(g.namaKelompok) && g.usia < 13,
    ).length;
    const mudamudiDesaCount = Math.max(0, totalGenerusDesa - caberawitDesaCount);
    const totalGuruDesa = kelompoksDesa.reduce((acc, k) => acc + k.jumlahPengajar, 0);

    const desaTxPool = allUnifiedTx.filter(
      (t) => t.namaDesaAtTime === activeScope || kelompoksNamesDesa.includes(t.namaKelompokAtTime),
    );
    const desaMonthlyTrend = buildMonthlyTrend(desaTxPool);
    const presensiHariIniDesa = desaTxPool.filter((t) => t.tanggal === todayIso);
    const totalHadirDesa = presensiHariIniDesa.filter((t) =>
      isPresentStatus(t.statusKehadiran),
    ).length;
    const attendancePercentageDesa =
      presensiHariIniDesa.length > 0
        ? Math.round((totalHadirDesa / presensiHariIniDesa.length) * 100)
        : 0;

    const totalRaportIsiDesa = raports.filter((r) => kelompoksNamesDesa.includes(r.namaKelompok)).length;
    const totalSarprasLayakDesa = sarpras.filter((s) => kelompoksNamesDesa.includes(s.namaKelompok) && s.statusLayak).length;
    void dashboardSyncTick;

    if (level === "daerah") {
      return (
        <div className="space-y-8 text-left animate-pop-in">
          {/* 1. Hero Dashboard */}
          <div className="relative overflow-hidden rounded-2xl bg-white border border-slate-100 p-5 sm:p-7 shadow-sm hover:shadow-md transition-shadow">
            {/* Subtle Geometric Islamic pattern in background */}
            <div className="absolute right-0 top-0 h-full w-1/3 opacity-[0.04] text-emerald-800 pointer-events-none hidden lg:block">
              <svg viewBox="0 0 100 100" className="h-full w-full" fill="currentColor">
                <circle cx="50" cy="50" r="40" stroke="currentColor" strokeWidth="1" fill="none" />
                <rect x="25" y="25" width="50" height="50" stroke="currentColor" strokeWidth="1" fill="none" transform="rotate(45 50 50)" />
                <rect x="25" y="25" width="50" height="50" stroke="currentColor" strokeWidth="1" fill="none" />
                <polygon points="50,10 90,50 50,90 10,50" stroke="currentColor" strokeWidth="1" fill="none" />
                <polygon points="50,10 90,50 50,90 10,50" stroke="currentColor" strokeWidth="1" fill="none" transform="rotate(30 50 50)" />
                <polygon points="50,10 90,50 50,90 10,50" stroke="currentColor" strokeWidth="1" fill="none" transform="rotate(60 50 50)" />
              </svg>
            </div>

            <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
              <div className="space-y-3.5 min-w-0">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="text-xl sm:text-2xl lg:text-3xl font-display font-bold tracking-tight text-slate-900">
                      Assalamu'alaikum, {greetingName} 👋
                    </h1>
                    <Badge className="bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 px-3 py-1 font-semibold rounded-full text-xs">
                      Akses Tingkat Daerah
                    </Badge>
                  </div>
                  <p className="text-slate-600 font-medium text-sm">
                    Selamat datang di Command Center Daerah (Magetan Timur Center)
                  </p>
                </div>

                {/* Today's Date */}
                <div className="flex flex-wrap items-center gap-2.5 text-xs font-semibold text-slate-500">
                  <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200/70 rounded-lg px-2.5 py-1 text-slate-600">
                    <Calendar className="h-3.5 w-3.5 text-slate-500" />
                    {formattedTodayId}
                  </div>
                  <div className="flex items-center gap-1.5 bg-emerald-50/70 border border-emerald-200/60 rounded-lg px-2.5 py-1 text-emerald-800">
                    <Star className="h-3.5 w-3.5 text-emerald-600" />
                    {formattedHijriId}
                  </div>
                </div>

                {/* Ringkasan Hari Ini */}
                <div className="pt-1">
                  <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider block mb-2">Ringkasan Operasional Daerah</span>
                  <div className="flex flex-wrap gap-2">
                    <span className="inline-flex items-center gap-1.5 bg-emerald-50 text-emerald-700 border border-emerald-200/60 px-3 py-1.5 rounded-full text-xs font-semibold shadow-sm">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      4 Wilayah Desa
                    </span>
                    <span className="inline-flex items-center gap-1.5 bg-blue-50 text-blue-700 border border-blue-200/60 px-3 py-1.5 rounded-full text-xs font-semibold shadow-sm">
                      <span className="h-1.5 w-1.5 rounded-full bg-blue-500" />
                      {totalKelompok} Kelompok TPQ Binaan
                    </span>
                    <span className="inline-flex items-center gap-1.5 bg-amber-50 text-amber-800 border border-amber-200/60 px-3 py-1.5 rounded-full text-xs font-semibold shadow-sm">
                      <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                      {totalGuruDaerah} Mubaligh & Pengajar Aktif
                    </span>
                    <span className="inline-flex items-center gap-1.5 bg-purple-50 text-purple-700 border border-purple-200/60 px-3 py-1.5 rounded-full text-xs font-semibold shadow-sm">
                      <span className="h-1.5 w-1.5 rounded-full bg-purple-500 animate-pulse" />
                      {attendancePercentageDaerah}% Presensi Hari Ini
                    </span>
                  </div>
                </div>
              </div>

              {/* Quick actions on right */}
              {role === "Super Admin" && (
                <div className="shrink-0">
                  <Button 
                    onClick={() => {
                      localStorage.setItem("sim_tpq_active_scope", "Desa Selatan");
                      setRole("Admin Desa");
                      toast.info("Beralih ke monitoring tingkat Desa.");
                    }} 
                    className="bg-slate-900 hover:bg-slate-800 text-white rounded-xl px-4 py-2.5 min-h-10 text-xs sm:text-sm font-semibold transition-all flex items-center gap-2 border-none shadow-sm w-full sm:w-auto"
                  >
                    <Map className="h-4 w-4 text-emerald-400 shrink-0" /> Beralih ke Tingkat Desa
                  </Button>
                </div>
              )}
            </div>
          </div>

          {/* 2. Quick Actions */}
          <QuickAccessMenu items={quickAccessItems} onSelect={navigateToTab} />

          {/* 3. KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 sm:gap-5 animate-pop-in">
            {/* Card 1: Total Wilayah */}
            <div className="group rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all duration-300">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide block">Wilayah Terpantau</span>
                <div className="h-9 w-9 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shadow-inner group-hover:scale-105 transition-transform shrink-0">
                  <MapPin className="h-4.5 w-4.5" />
                </div>
              </div>
              <div className="mt-3">
                <span className="font-display text-2xl sm:text-3xl font-bold text-slate-900 leading-none">4</span>
                <span className="text-xs text-slate-500 font-semibold ml-1.5">Desa Internal</span>
              </div>
              <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs font-medium">
                <span className="text-slate-500">Total Kecamatan:</span>
                <span className="text-emerald-700 font-bold">1 Daerah</span>
              </div>
            </div>

            {/* Card 2: Jumlah Kelompok */}
            <div className="group rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all duration-300">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide block">Jumlah Kelompok</span>
                <div className="h-9 w-9 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shadow-inner group-hover:scale-105 transition-transform shrink-0">
                  <Layers className="h-4.5 w-4.5" />
                </div>
              </div>
              <div className="mt-3">
                <span className="font-display text-2xl sm:text-3xl font-bold text-slate-900 leading-none">{totalKelompok}</span>
                <span className="text-xs text-slate-500 font-semibold ml-1.5">Unit TPQ</span>
              </div>
              <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs font-medium">
                <span className="text-slate-500">Status Operasional:</span>
                <span className="text-emerald-700 font-bold">100% Aktif</span>
              </div>
            </div>

            {/* Card 3: Total Generus */}
            <div className="group rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all duration-300">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide block">Total Generus</span>
                <div className="h-9 w-9 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shadow-inner group-hover:scale-105 transition-transform shrink-0">
                  <Users className="h-4.5 w-4.5" />
                </div>
              </div>
              <div className="mt-3">
                <span className="font-display text-2xl sm:text-3xl font-bold text-slate-900 leading-none">{totalGenerus}</span>
                <span className="text-xs text-slate-500 font-semibold ml-1.5">Santri</span>
              </div>
              <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs font-medium">
                <span className="text-slate-500">Rasio Santri/Kelompok:</span>
                <span className="text-emerald-700 font-bold">{Math.round(totalGenerus / (totalKelompok || 1))} Santri</span>
              </div>
            </div>

            {/* Card 4: Rata-rata Kehadiran */}
            <div className="group rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all duration-300">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide block">Rata Presensi Daerah</span>
                <div className="h-9 w-9 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shadow-inner group-hover:scale-105 transition-transform shrink-0">
                  <CheckCircle2 className="h-4.5 w-4.5" />
                </div>
              </div>
              <div className="mt-3">
                <span className="font-display text-2xl sm:text-3xl font-bold text-slate-900 leading-none">{attendancePercentageDaerah}%</span>
                <span className="text-xs text-slate-500 font-semibold ml-1.5">Hadir</span>
              </div>
              <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs font-medium">
                <span className="text-slate-500">Target Kehadiran:</span>
                <span className="text-indigo-700 font-bold">&gt;90%</span>
              </div>
            </div>
          </div>

          {/* 4. Standalone Target / Progress Card */}
          <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm animate-pop-in">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-1.5 flex-1 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm font-semibold">
                  <span className="text-slate-800 flex items-center gap-1.5 font-display">
                    <Star className="h-4 w-4 text-emerald-500 fill-emerald-500 shrink-0" />
                    Progress Pengisian Raport & Sarpras Layak Operasi Daerah
                  </span>
                  <span className="text-emerald-700 font-bold">
                    {Math.round((totalRaportIsi / (totalGenerus || 1)) * 100)}% Evaluasi Selesai
                  </span>
                </div>
                <div className="h-3 w-full bg-slate-100 border border-slate-200/70 rounded-full overflow-hidden mt-2">
                  <div 
                    className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-500 transition-all duration-1000 ease-out shadow-sm"
                    style={{ width: `${Math.round((totalRaportIsi / (totalGenerus || 1)) * 100)}%` }}
                  />
                </div>
              </div>
              <div className="text-xs bg-slate-50 border border-slate-200/70 rounded-xl p-3 shrink-0 flex items-center justify-center gap-3">
                <div className="text-center font-semibold">
                  <span className="block text-[11px] text-slate-500 uppercase tracking-wider leading-tight">Sarpras Layak</span>
                  <span className="text-indigo-700 text-sm font-bold block mt-0.5">
                    {totalSarprasLayak} / {totalKelompok} Kelompok ({Math.round((totalSarprasLayak / (totalKelompok || 1)) * 100)}%)
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* 5. Dashboard Analytics */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 sm:gap-6 animate-pop-in">
            {/* Card 1: Tren Presensi Bulanan Daerah */}
            <Card className="bg-white border border-slate-200/80 shadow-sm rounded-2xl p-5 hover:shadow-md transition-shadow">
              <CardHeader className="p-0 pb-4">
                <CardTitle className="font-display text-base font-semibold text-slate-800 flex items-center gap-2">
                  <TrendingUp className="h-4.5 w-4.5 text-emerald-500" /> Tren Presensi Bulanan Daerah
                </CardTitle>
                <CardDescription className="text-slate-500 text-xs font-medium">Tingkat kehadiran kumulatif seluruh kelompok</CardDescription>
              </CardHeader>
              <div className="h-[200px] mt-2">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={daerahMonthlyTrend} margin={{ top: 10, right: 10, left: -25, bottom: 0 }}>
                    <defs>
                      <linearGradient id="colorDaerahLine" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#10b981" stopOpacity={0.25}/>
                        <stop offset="95%" stopColor="#10b981" stopOpacity={0.0}/>
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f8fafc" />
                    <XAxis dataKey="name" stroke="#94a3b8" fontSize={11} tickLine={false} />
                    <YAxis stroke="#94a3b8" fontSize={11} tickLine={false} domain={[70, 100]} />
                    <ChartTooltip 
                      contentStyle={{ backgroundColor: '#0f172a', border: 'none', borderRadius: '12px', color: '#fff', fontSize: '11px' }}
                    />
                    <Area type="monotone" name="Kehadiran" dataKey="Persentase" stroke="#10b981" strokeWidth={3} fillOpacity={1} fill="url(#colorDaerahLine)" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </Card>

            {/* Card 2: Sebaran Kategori Santri Daerah */}
            <Card className="bg-white border border-slate-100 shadow-sm rounded-3xl p-6 hover:shadow-md transition-shadow">
              <CardHeader className="p-0 pb-4">
                <CardTitle className="font-display text-sm font-bold text-slate-800 flex items-center gap-2">
                  <BarChart3 className="h-4.5 w-4.5 text-emerald-500" /> Kategori Santri Daerah
                </CardTitle>
                <CardDescription className="text-slate-400 text-[10px] font-semibold">Distribusi santri berdasarkan jenjang usia</CardDescription>
              </CardHeader>
              <div className="h-[200px] mt-2">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={[
                    { name: "Caberawit (<13 th)", Jumlah: totalCaberawitDaerah },
                    { name: "Muda-Mudi (13-22 th)", Jumlah: totalMudamudiDaerah },
                    { name: "Total Santri", Jumlah: totalGenerus }
                  ]} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                    <XAxis dataKey="name" stroke="#94a3b8" fontSize={11} tickLine={false} />
                    <YAxis stroke="#94a3b8" fontSize={11} tickLine={false} />
                    <ChartTooltip 
                      contentStyle={{ backgroundColor: '#0f172a', border: 'none', borderRadius: '12px', color: '#fff', fontSize: '11px' }}
                    />
                    <Bar dataKey="Jumlah" fill="#3b82f6" radius={[4, 4, 0, 0]} barSize={40} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>
          </div>
        </div>
      );
    }

    if (level === "desa") {
      return (
        <div className="space-y-6 text-left animate-pop-in">
          {/* 1. Hero Dashboard */}
          <div className="relative overflow-hidden rounded-2xl bg-white border border-slate-200/80 p-5 sm:p-7 shadow-sm hover:shadow-md transition-shadow">
            {/* Subtle Geometric Islamic pattern in background */}
            <div className="absolute right-0 top-0 h-full w-1/3 opacity-[0.04] text-emerald-800 pointer-events-none hidden lg:block">
              <svg viewBox="0 0 100 100" className="h-full w-full" fill="currentColor">
                <circle cx="50" cy="50" r="40" stroke="currentColor" strokeWidth="1" fill="none" />
                <rect x="25" y="25" width="50" height="50" stroke="currentColor" strokeWidth="1" fill="none" transform="rotate(45 50 50)" />
                <rect x="25" y="25" width="50" height="50" stroke="currentColor" strokeWidth="1" fill="none" />
                <polygon points="50,10 90,50 50,90 10,50" stroke="currentColor" strokeWidth="1" fill="none" />
                <polygon points="50,10 90,50 50,90 10,50" stroke="currentColor" strokeWidth="1" fill="none" transform="rotate(30 50 50)" />
                <polygon points="50,10 90,50 50,90 10,50" stroke="currentColor" strokeWidth="1" fill="none" transform="rotate(60 50 50)" />
              </svg>
            </div>

            <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
              <div className="space-y-3.5 min-w-0">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="text-xl sm:text-2xl lg:text-3xl font-display font-bold tracking-tight text-slate-900">
                      Assalamu'alaikum, {greetingName} 👋
                    </h1>
                    <Badge className="bg-blue-500/10 border border-blue-500/20 text-blue-700 px-3 py-1 font-semibold rounded-full text-xs">
                      Akses Tingkat Desa
                    </Badge>
                  </div>
                  <p className="text-slate-600 font-medium text-sm">
                    Selamat datang di Dashboard Monitoring {activeScope}
                  </p>
                </div>

                {/* Today's Date */}
                <div className="flex flex-wrap items-center gap-2.5 text-xs font-semibold text-slate-500">
                  <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200/70 rounded-lg px-2.5 py-1 text-slate-600">
                    <Calendar className="h-3.5 w-3.5 text-slate-500" />
                    {formattedTodayId}
                  </div>
                  <div className="flex items-center gap-1.5 bg-emerald-50/70 border border-emerald-200/60 rounded-lg px-2.5 py-1 text-emerald-800">
                    <Star className="h-3.5 w-3.5 text-emerald-600" />
                    {formattedHijriId}
                  </div>
                </div>

                {/* Ringkasan Hari Ini */}
                <div className="pt-1">
                  <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider block mb-2">Ringkasan Operasional Desa</span>
                  <div className="flex flex-wrap gap-2">
                    <span className="inline-flex items-center gap-1.5 bg-emerald-50 text-emerald-700 border border-emerald-200/60 px-3 py-1.5 rounded-full text-xs font-semibold shadow-sm">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      {totalKelompoksDesa} Kelompok
                    </span>
                    <span className="inline-flex items-center gap-1.5 bg-blue-50 text-blue-700 border border-blue-200/60 px-3 py-1.5 rounded-full text-xs font-semibold shadow-sm">
                      <span className="h-1.5 w-1.5 rounded-full bg-blue-500" />
                      {totalGuruDesa} Ustadz/ah Desa
                    </span>
                    <span className="inline-flex items-center gap-1.5 bg-amber-50 text-amber-800 border border-amber-200/60 px-3 py-1.5 rounded-full text-xs font-semibold shadow-sm">
                      <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                      {totalGenerusDesa} Santri Terdaftar
                    </span>
                    <span className="inline-flex items-center gap-1.5 bg-purple-50 text-purple-700 border border-purple-200/60 px-3 py-1.5 rounded-full text-xs font-semibold shadow-sm">
                      <span className="h-1.5 w-1.5 rounded-full bg-purple-500 animate-pulse" />
                      {attendancePercentageDesa}% Kehadiran Desa
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* 2. Quick Actions */}
          <QuickAccessMenu items={quickAccessItems} onSelect={navigateToTab} />

          {/* 3. KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 sm:gap-5 animate-pop-in">
            {/* Card 1: Kelompok di Desa */}
            <div className="group rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all duration-300">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide block">Kelompok di Desa</span>
                <div className="h-9 w-9 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shadow-inner group-hover:scale-105 transition-transform shrink-0">
                  <Layers className="h-4.5 w-4.5" />
                </div>
              </div>
              <div className="mt-3">
                <span className="font-display text-2xl sm:text-3xl font-bold text-slate-900 leading-none">{totalKelompoksDesa}</span>
                <span className="text-xs text-slate-500 font-semibold ml-1.5">TPQ</span>
              </div>
              <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs font-medium gap-2">
                <span className="text-slate-500">Tingkat Wilayah:</span>
                <span className="text-emerald-700 font-bold truncate">{activeScope}</span>
              </div>
            </div>

            {/* Card 2: Total Generus Desa */}
            <div className="group rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all duration-300">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide block">Generus Desa</span>
                <div className="h-9 w-9 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shadow-inner group-hover:scale-105 transition-transform shrink-0">
                  <Users className="h-4.5 w-4.5" />
                </div>
              </div>
              <div className="mt-3">
                <span className="font-display text-2xl sm:text-3xl font-bold text-slate-900 leading-none">{totalGenerusDesa}</span>
                <span className="text-xs text-slate-500 font-semibold ml-1.5">Santri</span>
              </div>
              <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs font-medium">
                <span className="text-slate-500">Kategori Caberawit:</span>
                <span className="text-emerald-700 font-bold">{caberawitDesaCount} Anak</span>
              </div>
            </div>

            {/* Card 3: Progress Raport Desa */}
            <div className="group rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all duration-300">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide block">Raport Terisi</span>
                <div className="h-9 w-9 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shadow-inner group-hover:scale-105 transition-transform shrink-0">
                  <FileText className="h-4.5 w-4.5" />
                </div>
              </div>
              <div className="mt-3">
                <span className="font-display text-2xl sm:text-3xl font-bold text-slate-900 leading-none">{totalRaportIsiDesa}</span>
                <span className="text-xs text-slate-500 font-semibold ml-1.5">Santri</span>
              </div>
              <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs font-medium">
                <span className="text-slate-500">Rasio Terisi:</span>
                <span className="text-emerald-700 font-bold">
                  {totalGenerusDesa > 0 ? Math.round((totalRaportIsiDesa / totalGenerusDesa) * 100) : 100}%
                </span>
              </div>
            </div>

            {/* Card 4: Sarpras Layak Desa */}
            <div className="group rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all duration-300">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide block">Sarpras Layak</span>
                <div className="h-9 w-9 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shadow-inner group-hover:scale-105 transition-transform shrink-0">
                  <CheckCircle2 className="h-4.5 w-4.5" />
                </div>
              </div>
              <div className="mt-3">
                <span className="font-display text-2xl sm:text-3xl font-bold text-slate-900 leading-none">{totalSarprasLayakDesa}</span>
                <span className="text-xs text-slate-500 font-semibold ml-1.5">TPQ</span>
              </div>
              <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs font-medium">
                <span className="text-slate-500">Total Sarpras Layak:</span>
                <span className="text-indigo-700 font-bold">{totalSarprasLayakDesa} / {totalKelompoksDesa}</span>
              </div>
            </div>
          </div>

          {/* 4. Standalone Target / Progress Card */}
          <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm animate-pop-in">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1.5 flex-1 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm font-semibold">
                  <span className="text-slate-800 flex items-center gap-1.5 font-display">
                    <Star className="h-4 w-4 text-emerald-500 fill-emerald-500 shrink-0" />
                    Capaian Administrasi &amp; Raport {activeScope}
                  </span>
                  <span className="text-emerald-700 font-bold">
                    {totalGenerusDesa > 0 ? Math.round((totalRaportIsiDesa / totalGenerusDesa) * 100) : 80}% Capaian
                  </span>
                </div>
                <div className="h-3 w-full bg-slate-100 border border-slate-200/70 rounded-full overflow-hidden mt-2">
                  <div 
                    className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-500 transition-all duration-1000 ease-out shadow-sm"
                    style={{ width: `${totalGenerusDesa > 0 ? Math.round((totalRaportIsiDesa / totalGenerusDesa) * 100) : 80}%` }}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* 5. Dashboard Analytics */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 sm:gap-6 animate-pop-in">
            {/* Card 1: Tren Presensi Bulanan Desa */}
            <Card className="bg-white border border-slate-200/80 shadow-sm rounded-2xl p-5 hover:shadow-md transition-shadow">
              <CardHeader className="p-0 pb-4">
                <CardTitle className="font-display text-base font-semibold text-slate-800 flex items-center gap-2">
                  <TrendingUp className="h-4.5 w-4.5 text-emerald-500" /> Tren Presensi Bulanan Desa
                </CardTitle>
                <CardDescription className="text-slate-500 text-xs font-medium">Statistik kehadiran santri se-wilayah {activeScope}</CardDescription>
              </CardHeader>
              <div className="h-[200px] mt-2">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={desaMonthlyTrend} margin={{ top: 10, right: 10, left: -25, bottom: 0 }}>
                    <defs>
                      <linearGradient id="colorDesaLine" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.25}/>
                        <stop offset="95%" stopColor="#3b82f6" stopOpacity={0.0}/>
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f8fafc" />
                    <XAxis dataKey="name" stroke="#94a3b8" fontSize={11} tickLine={false} />
                    <YAxis stroke="#94a3b8" fontSize={11} tickLine={false} domain={[70, 100]} />
                    <ChartTooltip 
                      contentStyle={{ backgroundColor: '#0f172a', border: 'none', borderRadius: '12px', color: '#fff', fontSize: '11px' }}
                    />
                    <Area type="monotone" name="Kehadiran" dataKey="Persentase" stroke="#3b82f6" strokeWidth={3} fillOpacity={1} fill="url(#colorDesaLine)" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </Card>

            {/* Card 2: Ranking Kelompok Teraktif Desa */}
            <Card className="bg-white border border-slate-100 shadow-sm rounded-3xl p-6 hover:shadow-md transition-shadow">
              <CardHeader className="p-0 pb-4">
                <CardTitle className="font-display text-sm font-bold text-slate-800 flex items-center gap-1.5 font-bold">
                  <Award className="h-4.5 w-4.5 text-amber-500 animate-pulse" /> 
                  Ranking Kelompok Teraktif di {activeScope}
                </CardTitle>
                <CardDescription className="text-slate-400 text-[10px] font-semibold">Berdasarkan keaktifan KBM, presensi, dan kelengkapan administrasi</CardDescription>
              </CardHeader>
              <div className="space-y-3 mt-2">
                {kelompoksDesa
                  .map((k) => {
                    const klpTx = desaTxPool.filter((t) => t.namaKelompokAtTime === k.namaKelompok);
                    const klpHadir = klpTx.filter((t) => isPresentStatus(t.statusKehadiran)).length;
                    const klpAttendPct = klpTx.length > 0 ? Math.round((klpHadir / klpTx.length) * 100) : 0;
                    const klpSarpras = sarpras.find((s) => s.namaKelompok === k.namaKelompok);
                    const sarprasScore = klpSarpras?.statusLayak ? 100 : 60;
                    const score = klpTx.length > 0 ? Math.round(klpAttendPct * 0.7 + sarprasScore * 0.3) : sarprasScore;
                    return { k, score };
                  })
                  .sort((a, b) => b.score - a.score)
                  .slice(0, 3)
                  .map(({ k, score }, idx) => {
                    return (
                    <div key={k.id} className="flex justify-between items-center p-3 bg-slate-50 hover:bg-slate-100/70 border border-slate-100 rounded-xl transition-colors">
                      <div className="flex items-center gap-2.5">
                        <span className={`h-6 w-6 rounded-full flex items-center justify-center font-bold text-xs ${
                          idx === 0 ? 'bg-amber-100 text-amber-800' :
                          idx === 1 ? 'bg-slate-200 text-slate-800' :
                          'bg-orange-100 text-orange-800'
                        }`}>
                          {idx + 1}
                        </span>
                        <span className="font-display font-bold text-xs text-slate-700">{k.namaKelompok}</span>
                      </div>
                      <Badge className="bg-emerald-50 text-emerald-700 border border-emerald-100 font-extrabold">Skor: {score}</Badge>
                    </div>
                  );
                })}
                {kelompoksDesa.length === 0 && (
                  <div className="text-center py-6 text-slate-400 text-xs font-semibold">
                    Tidak ada data kelompok di wilayah desa ini.
                  </div>
                )}
              </div>
            </Card>
          </div>
        </div>
      );
    }

    // Default Kelompok Dashboard
    return (
      <div className="space-y-8 text-left animate-pop-in">
        {/* 1. Hero Dashboard */}
        <div className="relative overflow-hidden rounded-2xl bg-white border border-slate-100 p-8 shadow-sm hover:shadow-md transition-shadow">
          {/* Subtle Geometric Islamic pattern in background */}
          <div className="absolute right-0 top-0 h-full w-1/3 opacity-[0.04] text-emerald-800 pointer-events-none hidden md:block">
            <svg viewBox="0 0 100 100" className="h-full w-full" fill="currentColor">
              <circle cx="50" cy="50" r="40" stroke="currentColor" strokeWidth="1" fill="none" />
              <rect x="25" y="25" width="50" height="50" stroke="currentColor" strokeWidth="1" fill="none" transform="rotate(45 50 50)" />
              <rect x="25" y="25" width="50" height="50" stroke="currentColor" strokeWidth="1" fill="none" />
              <polygon points="50,10 90,50 50,90 10,50" stroke="currentColor" strokeWidth="1" fill="none" />
              <polygon points="50,10 90,50 50,90 10,50" stroke="currentColor" strokeWidth="1" fill="none" transform="rotate(30 50 50)" />
              <polygon points="50,10 90,50 50,90 10,50" stroke="currentColor" strokeWidth="1" fill="none" transform="rotate(60 50 50)" />
            </svg>
          </div>

          <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
            <div className="space-y-3.5 min-w-0">
              <div className="space-y-1.5">
                <h1 className="text-xl sm:text-2xl lg:text-3xl font-display font-bold tracking-tight text-slate-900">
                  Assalamu'alaikum, {greetingName} 👋
                </h1>
                <p className="text-slate-600 font-medium text-sm">
                  Selamat datang di Dashboard Kelompok {activeScope}
                </p>
              </div>

              {/* Today's Date */}
              <div className="flex flex-wrap items-center gap-2.5 text-xs font-semibold text-slate-500">
                <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200/70 rounded-lg px-2.5 py-1 text-slate-600">
                  <Calendar className="h-3.5 w-3.5 text-slate-500" />
                  {formattedTodayId}
                </div>
                <div className="flex items-center gap-1.5 bg-emerald-50/70 border border-emerald-200/60 rounded-lg px-2.5 py-1 text-emerald-800">
                  <Star className="h-3.5 w-3.5 text-emerald-600" />
                  {formattedHijriId}
                </div>
              </div>

              {/* Ringkasan Hari Ini */}
              <div className="pt-1">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider block mb-2">Ringkasan Hari Ini</span>
                <div className="flex flex-wrap gap-2">
                  <span className="inline-flex items-center gap-1.5 bg-emerald-50 text-emerald-700 border border-emerald-200/60 px-3 py-1.5 rounded-full text-xs font-semibold shadow-sm">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                    {totalHadir} Santri Hadir Hari Ini
                  </span>
                  <span className="inline-flex items-center gap-1.5 bg-blue-50 text-blue-700 border border-blue-200/60 px-3 py-1.5 rounded-full text-xs font-semibold shadow-sm">
                    <span className="h-1.5 w-1.5 rounded-full bg-blue-500" />
                    {activeKelompokEventsCount} Kegiatan Aktif/Siap
                  </span>
                  <span className="inline-flex items-center gap-1.5 bg-amber-50 text-amber-800 border border-amber-200/60 px-3 py-1.5 rounded-full text-xs font-semibold shadow-sm">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                    {presensiStore.approvalRequests?.filter((r) => r.status === "PENDING").length || 0} Permohonan Khusus
                  </span>
                  <span className="inline-flex items-center gap-1.5 bg-purple-50 text-purple-700 border border-purple-200/60 px-3 py-1.5 rounded-full text-xs font-semibold shadow-sm">
                    <span className="h-1.5 w-1.5 rounded-full bg-purple-500 animate-pulse" />
                    Progress Raport {kelompokRaportProgressPct}%
                  </span>
                </div>
              </div>
            </div>

            {/* Quick stats badges / actions on right */}
            {role === "Super Admin" && (
              <div className="shrink-0">
                <Button 
                  onClick={() => {
                    localStorage.setItem("sim_tpq_active_scope", "Desa Selatan");
                    setRole("Admin Desa");
                    toast.info("Beralih ke monitoring tingkat Desa.");
                  }} 
                  className="bg-slate-900 hover:bg-slate-800 text-white rounded-xl px-4 py-2.5 min-h-10 text-xs sm:text-sm font-semibold transition-all flex items-center gap-2 border-none shadow-sm w-full sm:w-auto"
                >
                  <Map className="h-4 w-4 text-emerald-400 shrink-0" /> Beralih ke Tingkat Desa
                </Button>
              </div>
            )}
          </div>
        </div>

        {/* 2. Quick Actions */}
        <QuickAccessMenu items={quickAccessItems} onSelect={navigateToTab} />

        {/* 3. KPI Cards (4) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 sm:gap-5 animate-pop-in">
          {/* Card 1: Santri Aktif */}
          <div className="group rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all duration-300">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide block">Santri Aktif</span>
              <div className="h-9 w-9 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shadow-inner group-hover:scale-105 transition-transform shrink-0">
                <Users className="h-4.5 w-4.5" />
              </div>
            </div>
            <div className="mt-3">
              <span className="font-display text-2xl sm:text-3xl font-bold text-slate-900 leading-none">{totalGenerusKelompok}</span>
              <span className="text-xs text-slate-500 font-semibold ml-1.5">Santri</span>
            </div>
            <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center gap-1.5 text-xs font-medium">
              <span className="text-emerald-700 font-bold flex items-center">+{kelompokNewThisMonth}</span>
              <span className="text-slate-500">terdaftar bulan ini</span>
            </div>
          </div>

          {/* Card 2: Hadir Hari Ini */}
          <div className="group rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all duration-300">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide block">Hadir Hari Ini</span>
              <div className="h-9 w-9 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shadow-inner group-hover:scale-105 transition-transform shrink-0">
                <CheckCircle2 className="h-4.5 w-4.5" />
              </div>
            </div>
            <div className="mt-3">
              <span className="font-display text-2xl sm:text-3xl font-bold text-slate-900 leading-none">{totalHadir}</span>
              <span className="text-xs text-slate-500 font-semibold ml-1.5">Santri</span>
            </div>
            <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs font-medium">
              <span className="text-slate-500">Tingkat Kehadiran:</span>
              <span className="text-emerald-700 font-bold">{attendancePercentage}%</span>
            </div>
          </div>

          {/* Card 3: Pengajar Aktif */}
          <div className="group rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all duration-300">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-500 uppercase tracking-wide block">Pengajar Aktif</span>
              <div className="h-9 w-9 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shadow-inner group-hover:scale-105 transition-transform shrink-0">
                <UserCheck className="h-4.5 w-4.5" />
              </div>
            </div>
            <div className="mt-3">
              <span className="font-display text-2xl sm:text-3xl font-bold text-slate-900 leading-none">{teachersKelompok}</span>
              <span className="text-[10px] text-slate-400 font-bold ml-1.5">Ustadz</span>
            </div>
            <div className="mt-2.5 pt-2 border-t border-slate-50 flex items-center justify-between text-[10px] font-bold">
              <span className="text-slate-400">Status Pengajar:</span>
              <span className="text-emerald-600">{teachersKelompok > 0 ? "Terdata Aktif" : "Belum Terdata"}</span>
            </div>
          </div>

          {/* Card 4: Progress Hafalan */}
          <div className="group rounded-2xl border border-slate-100 bg-white p-6 shadow-sm hover:shadow-md hover:-translate-y-1 transition-all duration-300">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Progress Evaluasi</span>
              <div className="h-9 w-9 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shadow-inner group-hover:scale-105 transition-transform">
                <GraduationCap className="h-4.5 w-4.5" />
              </div>
            </div>
            <div className="mt-4">
              <span className="font-display text-3xl font-black text-slate-900 leading-none">{kelompokRaportProgressPct}%</span>
              <span className="text-[10px] text-slate-400 font-bold ml-1.5">Raport Terisi</span>
            </div>
            <div className="mt-2.5 pt-2 border-t border-slate-50 flex items-center justify-between text-[10px] font-bold">
              <span className="text-slate-400">Data Raport:</span>
              <span className="text-indigo-600 font-extrabold">{kelompokRaports.length} / {totalGenerusKelompok} Santri</span>
            </div>
          </div>
        </div>

        {/* 4. Standalone Target Hafalan Progress Card */}
        <div className="rounded-2xl border border-slate-100 bg-white p-6 shadow-sm animate-pop-in">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1 flex-1">
              <div className="flex items-center justify-between text-xs font-bold">
                <span className="text-slate-800 flex items-center gap-1.5 font-display font-bold">
                  <Star className="h-4 w-4 text-emerald-500 fill-emerald-500" />
                  Progress Pengisian Raport Semester Aktif
                </span>
                <span className="text-emerald-600 font-black">{kelompokRaportProgressPct}% Terisi</span>
              </div>
              <div className="h-3 w-full bg-slate-50 border border-slate-100 rounded-full overflow-hidden mt-2">
                <div 
                  className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-500 transition-all duration-1000 ease-out shadow-sm"
                  style={{ width: `${kelompokRaportProgressPct}%` }}
                />
              </div>
            </div>
            <div className="text-xs bg-slate-50 border border-slate-100 rounded-xl p-3 shrink-0 flex items-center justify-center gap-3">
              <div className="text-center font-bold">
                <span className="block text-[8px] text-slate-400 uppercase tracking-wider leading-none">Target Capaian</span>
                <span className="text-indigo-700 text-sm font-extrabold block mt-0.5">Juz 30 (Lancar & Tartil)</span>
              </div>
            </div>
          </div>
        </div>

        {/* 5. Dashboard Analytics */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 animate-pop-in">
          {/* Card 1: Line Chart Presensi 7 Hari Terakhir */}
          <Card className="bg-white border border-slate-100 shadow-sm rounded-3xl p-6 hover:shadow-md transition-shadow">
            <CardHeader className="p-0 pb-4">
              <CardTitle className="font-display text-sm font-bold text-slate-800 flex items-center gap-2">
                <TrendingUp className="h-4.5 w-4.5 text-emerald-500" /> Presensi 7 Hari Terakhir
              </CardTitle>
              <CardDescription className="text-slate-400 text-[10px] font-semibold">Total kehadiran riil siswa per pertemuan</CardDescription>
            </CardHeader>
            <div className="h-[200px] mt-2">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={weeklyTrendData} margin={{ top: 10, right: 10, left: -25, bottom: 0 }}>
                  <defs>
                    <linearGradient id="colorGreenLine" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10b981" stopOpacity={0.25}/>
                      <stop offset="95%" stopColor="#10b981" stopOpacity={0.0}/>
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f8fafc" />
                  <XAxis dataKey="name" stroke="#94a3b8" fontSize={11} tickLine={false} />
                  <YAxis stroke="#94a3b8" fontSize={11} tickLine={false} domain={[15, 25]} />
                  <ChartTooltip 
                    contentStyle={{ backgroundColor: '#0f172a', border: 'none', borderRadius: '12px', color: '#fff', fontSize: '11px' }}
                  />
                  <Area type="monotone" name="Hadir" dataKey="Presensi" stroke="#10b981" strokeWidth={3} fillOpacity={1} fill="url(#colorGreenLine)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </Card>

          {/* Card 2: Bar Chart Progress Hafalan */}
          <Card className="bg-white border border-slate-100 shadow-sm rounded-3xl p-6 hover:shadow-md transition-shadow">
            <CardHeader className="p-0 pb-4">
              <CardTitle className="font-display text-sm font-bold text-slate-800 flex items-center gap-2">
                <BarChart3 className="h-4.5 w-4.5 text-emerald-500" /> Progress Hafalan Kurikulum
              </CardTitle>
              <CardDescription className="text-slate-400 text-[10px] font-semibold">Tingkat persentase pencapaian materi berdasarkan kategori</CardDescription>
            </CardHeader>
            <div className="h-[200px] mt-2">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={[
                  { name: "Al-Qur'an", Progress: 100 },
                  { name: "Hadits", Progress: 65 },
                  { name: "Karakter", Progress: 80 }
                ]} margin={{ top: 10, right: 10, left: -25, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f8fafc" />
                  <XAxis dataKey="name" stroke="#94a3b8" fontSize={11} tickLine={false} />
                  <YAxis stroke="#94a3b8" fontSize={11} tickLine={false} domain={[0, 100]} />
                  <ChartTooltip 
                    contentStyle={{ backgroundColor: '#0f172a', border: 'none', borderRadius: '12px', color: '#fff', fontSize: '11px' }}
                  />
                  <Bar dataKey="Progress" fill="#10b981" radius={[6, 6, 0, 0]} barSize={35} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>
        </div>

        {/* 6. Timeline + 7. Activity Feed */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 animate-pop-in">
          {/* Timeline Jadwal Hari Ini */}
          <Card className="bg-white border border-slate-100 shadow-sm rounded-3xl p-6">
            <CardHeader className="p-0 pb-5">
              <CardTitle className="font-display text-sm font-bold text-slate-800 flex items-center gap-2">
                <Clock className="h-4.5 w-4.5 text-slate-500" /> Jadwal Kelas Pengajian Hari Ini
              </CardTitle>
              <CardDescription className="text-slate-400 text-[10px] font-semibold">Jadwal mengajar dan guru penanggung jawab</CardDescription>
            </CardHeader>
            
            <div className="space-y-6 relative pl-4 border-l border-dashed border-slate-200 mt-2 ml-1 text-xs">
              {/* Item 1 */}
              <div className="relative">
                  {/* Timeline dot */}
                  <div className="absolute -left-[23px] top-1.5 h-3.5 w-3.5 rounded-full border-2 border-slate-200 bg-white flex items-center justify-center">
                    <div className="h-1.5 w-1.5 rounded-full bg-slate-500" />
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center gap-2 text-slate-500 font-semibold">
                      <Clock className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                      15.30 - 17:00 WIB
                    </div>
                    <div className="p-4 bg-slate-50 border border-slate-200/70 rounded-xl flex items-center justify-between gap-4">
                      <div>
                        <span className="font-semibold text-slate-800 block text-xs leading-snug">📖 Iqro &amp; Tahsin</span>
                        <span className="text-xs text-slate-500 font-medium block mt-1">Ustd. Fatmawati</span>
                      </div>
                      <Badge className="bg-amber-50 text-amber-800 border-none font-semibold text-xs">Belum Dimulai</Badge>
                    </div>
                  </div>
                </div>

                {/* Item 2 */}
                <div className="relative">
                  {/* Timeline dot */}
                  <div className="absolute -left-[23px] top-1.5 h-3.5 w-3.5 rounded-full border-2 border-emerald-500 bg-white flex items-center justify-center">
                    <div className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-ping" />
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center gap-2 text-emerald-700 font-semibold">
                      <Clock className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                      19.30 - 21:00 WIB
                    </div>
                    <div className="p-4 bg-emerald-50/30 border border-emerald-200/70 rounded-xl flex items-center justify-between gap-4">
                      <div>
                        <span className="font-semibold text-slate-800 block text-xs leading-snug">📚 Hadits &amp; Karakter</span>
                        <span className="text-xs text-slate-500 font-medium block mt-1">Ust. Heri Susanto</span>
                      </div>
                      <Badge className="bg-indigo-50 text-indigo-700 border-none font-semibold text-xs">Malam</Badge>
                    </div>
                  </div>
              </div>
            </div>
          </Card>

          {/* Activity Feed */}
          <Card className="bg-white border border-slate-100 shadow-sm rounded-3xl p-6">
            <CardHeader className="p-0 pb-5">
              <CardTitle className="font-display text-sm font-bold text-slate-800 flex items-center gap-2">
                <History className="h-4.5 w-4.5 text-slate-500" /> Aktivitas Terbaru Kelompok
              </CardTitle>
              <CardDescription className="text-slate-400 text-[10px] font-semibold">Log riwayat kegiatan harian pengurus & ustadz</CardDescription>
            </CardHeader>

            <div className="space-y-5 mt-2 ml-1 text-xs">
              <div className="flex items-start gap-3">
                <div className="h-6 w-6 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center font-bold text-[10px] shrink-0 border border-emerald-100 shadow-sm">
                  ✓
                </div>
                <div className="flex-1 space-y-0.5">
                  <span className="font-bold text-slate-800 block text-xs leading-none">Presensi Harian diisi</span>
                  <span className="text-[10px] text-slate-400 font-semibold block">10 menit lalu • Ustd. Fatmawati</span>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <div className="h-6 w-6 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center font-bold text-[10px] shrink-0 border border-emerald-100 shadow-sm">
                  ✓
                </div>
                <div className="flex-1 space-y-0.5">
                  <span className="font-bold text-slate-800 block text-xs leading-none">Santri baru ditambahkan</span>
                  <span className="text-[10px] text-slate-400 font-semibold block">30 menit lalu • Ust. Heri Susanto</span>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <div className="h-6 w-6 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center font-bold text-[10px] shrink-0 border border-emerald-100 shadow-sm">
                  ✓
                </div>
                <div className="flex-1 space-y-0.5">
                  <span className="font-bold text-slate-800 block text-xs leading-none">Jadwal Kelas diperbarui</span>
                  <span className="text-[10px] text-slate-400 font-semibold block">1 jam lalu • Sistem PPG</span>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <div className="h-6 w-6 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center font-bold text-[10px] shrink-0 border border-emerald-100 shadow-sm">
                  ✓
                </div>
                <div className="flex-1 space-y-0.5">
                  <span className="font-bold text-slate-800 block text-xs leading-none">Target Kurikulum diperbarui</span>
                  <span className="text-[10px] text-slate-400 font-semibold block">Hari ini • PPG Daerah</span>
                </div>
              </div>
            </div>
          </Card>
        </div>

        {/* 8. Pengumuman + 10. Insight AI */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 animate-pop-in">
          {/* Pengumuman Redesign */}
          <Card className="bg-white border border-slate-100 shadow-sm rounded-3xl p-6">
            <CardHeader className="p-0 pb-4">
              <CardTitle className="font-display text-sm font-bold text-slate-800 flex items-center gap-2">
                <Bell className="h-5 w-5 text-amber-500 animate-swing" /> Pengumuman Resmi Kelompok
              </CardTitle>
            </CardHeader>
            <div className="space-y-4 mt-2">
              <div className="p-4 bg-rose-50/20 border border-rose-100 rounded-2xl text-xs space-y-3">
                <div className="flex justify-between items-center flex-wrap gap-2">
                  <Badge className="bg-rose-100 text-rose-800 border-none text-[9px] font-bold px-2 py-0.5 rounded flex items-center gap-0.5">
                    <AlertCircle className="h-3 w-3" /> Penting
                  </Badge>
                  <span className="text-[10px] text-slate-400 font-bold">15 Juli 2026</span>
                </div>
                <div>
                  <span className="font-semibold text-rose-900 block text-sm leading-snug">Pemberitahuan Ujian Munaqosah Semester</span>
                  <p className="text-slate-700 mt-1 leading-relaxed text-xs font-normal font-sans">
                    Diharapkan seluruh santri kelas pra-remaja mempersiapkan hafalan materi target. Ujian lisan akan dilaksanakan serentak.
                  </p>
                </div>
                <div className="pt-2 border-t border-rose-100/50 flex flex-wrap justify-between items-center gap-2 text-xs font-semibold">
                  <span className="text-amber-800 flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5" /> Deadline: 14 Juli 2026
                  </span>
                  <button 
                    onClick={() => toast.info("Detail ujian dapat dilihat pada menu Kurikulum & Kalender.")} 
                    className="text-rose-700 hover:text-rose-900 transition-colors"
                  >
                    Lihat Selengkapnya
                  </button>
                </div>
              </div>
            </div>
          </Card>

          {/* Insight AI Hari Ini */}
          <Card className="bg-gradient-to-br from-emerald-50/30 to-teal-50/10 border border-emerald-200/70 shadow-sm rounded-2xl p-5 sm:p-6">
            <CardHeader className="p-0 pb-4">
              <CardTitle className="font-display text-base font-semibold text-slate-800 flex items-center gap-2">
                <Star className="h-5 w-5 text-emerald-500 fill-emerald-500 animate-sparkle" /> Insight AI Hari Ini
              </CardTitle>
              <CardDescription className="text-slate-500 text-xs font-medium">Analisis otomatis database santri oleh AI Assistant</CardDescription>
            </CardHeader>
            <div className="space-y-3 mt-2 text-xs">
              <div className="p-3 bg-white border border-slate-200/70 rounded-xl flex items-start gap-2.5 shadow-sm">
                <span className="text-base leading-none font-sans">💡</span>
                <p className="text-slate-700 leading-relaxed font-medium">
                  Kehadiran minggu ini <span className="text-emerald-700 font-bold">meningkat 12%</span> dibandingkan rata-rata kehadiran bulan lalu.
                </p>
              </div>

              <div className="p-3 bg-white border border-slate-200/70 rounded-xl flex items-start gap-2.5 shadow-sm">
                <span className="text-base leading-none font-sans">💡</span>
                <p className="text-slate-700 leading-relaxed font-medium">
                  Target hafalan semester hampir tercapai (<span className="text-indigo-700 font-bold">82% selesai</span>). Kelas Caberawit menunjukkan progress tercepat.
                </p>
              </div>

              <div className="p-3 bg-white border border-slate-200/70 rounded-xl flex items-start gap-2.5 border-l-rose-500 border-l-4 shadow-sm">
                <span className="text-base leading-none font-sans">💡</span>
                <p className="text-rose-950 leading-relaxed font-medium">
                  Ada <span className="text-rose-600 font-bold">2 santri</span> yang tidak hadir selama 3 pertemuan berturut-turut. Disarankan untuk segera mengirim notifikasi WhatsApp ke orang tua.
                </p>
              </div>
            </div>
          </Card>
        </div>

        {/* 9. Ringkasan Performa Kelompok */}
        <Card className="bg-white border border-slate-200/80 shadow-sm rounded-2xl p-5 sm:p-6 animate-pop-in">
          <CardHeader className="p-0 pb-5">
            <CardTitle className="font-display text-base font-semibold text-slate-800 flex items-center gap-2">
              <Award className="h-4.5 w-4.5 text-emerald-500" /> Ringkasan Performa Kelompok
            </CardTitle>
            <CardDescription className="text-slate-500 text-xs font-medium">Matriks evaluasi kinerja operasional dan akademik TPQ daerah</CardDescription>
          </CardHeader>
          
          <div className="flex flex-col lg:flex-row items-center justify-between gap-6 sm:gap-8 mt-2">
            {/* Circular Progress Rings */}
            <div className="flex flex-wrap items-center justify-center gap-6 sm:gap-8 flex-1">
              {/* Ring 1: Kehadiran */}
              <div className="flex flex-col items-center gap-2">
                <div className="relative flex items-center justify-center h-16 w-16">
                  <svg className="w-full h-full transform -rotate-90" viewBox="0 0 36 36">
                    <path className="text-slate-100" strokeWidth="3" stroke="currentColor" fill="none" d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" />
                    <path className="text-emerald-500" strokeDasharray="96, 100" strokeWidth="3" strokeLinecap="round" stroke="currentColor" fill="none" d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" />
                  </svg>
                  <span className="absolute text-xs font-bold text-slate-800 font-display">96%</span>
                </div>
                <span className="text-xs font-semibold text-slate-600 uppercase tracking-wider">Kehadiran</span>
              </div>

              {/* Ring 2: Hafalan */}
              <div className="flex flex-col items-center gap-2">
                <div className="relative flex items-center justify-center h-16 w-16">
                  <svg className="w-full h-full transform -rotate-90" viewBox="0 0 36 36">
                    <path className="text-slate-100" strokeWidth="3" stroke="currentColor" fill="none" d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" />
                    <path className="text-indigo-600" strokeDasharray="82, 100" strokeWidth="3" strokeLinecap="round" stroke="currentColor" fill="none" d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" />
                  </svg>
                  <span className="absolute text-xs font-bold text-slate-800 font-display">82%</span>
                </div>
                <span className="text-xs font-semibold text-slate-600 uppercase tracking-wider">Progress Hafalan</span>
              </div>

              {/* Ring 3: Kurikulum */}
              <div className="flex flex-col items-center gap-2">
                <div className="relative flex items-center justify-center h-16 w-16">
                  <svg className="w-full h-full transform -rotate-90" viewBox="0 0 36 36">
                    <path className="text-slate-100" strokeWidth="3" stroke="currentColor" fill="none" d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" />
                    <path className="text-teal-500" strokeDasharray="75, 100" strokeWidth="3" strokeLinecap="round" stroke="currentColor" fill="none" d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831" />
                  </svg>
                  <span className="absolute text-xs font-bold text-slate-800 font-display">75%</span>
                </div>
                <span className="text-xs font-semibold text-slate-600 uppercase tracking-wider font-sans">Kurikulum</span>
              </div>
            </div>

            {/* Badges metrics on right */}
            <div className="flex flex-row lg:flex-col gap-3 sm:gap-4 text-xs font-semibold shrink-0 w-full lg:w-auto border-t lg:border-t-0 lg:border-l border-slate-100 pt-4 lg:pt-0 lg:pl-8">
              <div className="bg-slate-50 border border-slate-200/70 rounded-2xl p-4 flex-1 lg:w-44 text-center">
                <span className="block text-[11px] text-slate-500 uppercase tracking-wider leading-tight font-semibold">Nilai Audit Sarpras</span>
                <Badge className="bg-emerald-500 text-white border-none font-bold text-base px-3.5 py-1 rounded-lg mt-2 inline-block">
                  A
                </Badge>
              </div>

              <div className="bg-slate-50 border border-slate-200/70 rounded-2xl p-4 flex-1 lg:w-44 text-center">
                <span className="block text-[11px] text-slate-500 uppercase tracking-wider leading-tight font-semibold">Ranking Daerah</span>
                <span className="text-slate-800 text-sm font-bold block mt-2 font-display">
                  #3 <span className="text-xs text-slate-500 font-medium font-sans">/ {totalKelompok} Kelompok</span>
                </span>
              </div>
            </div>
          </div>
        </Card>
      </div>
    );
  };

  const navItems: Array<{
    id: string;
    label: string;
    shortLabel: string;
    visible: boolean;
    icon: React.ReactNode;
    variant?: "default" | "festival" | "face" | "audit";
  }> = [
    { id: "dashboard", label: "Dashboard", shortLabel: "Dashboard", visible: hasAccessTo("dashboard"), icon: <LayoutDashboard className="h-4.5 w-4.5 shrink-0" /> },
    { id: "festival_generus", label: "FESTIVAL GENERUS", shortLabel: "🏆 Festival", visible: hasAccessTo("festival_generus"), icon: <Trophy className="h-4.5 w-4.5 shrink-0" />, variant: "festival" },
    { id: "database", label: "DATABASE", shortLabel: "Database", visible: hasAccessTo("database"), icon: <Database className="h-4.5 w-4.5 shrink-0" /> },
    { id: "kegiatan", label: "Agenda & Kegiatan", shortLabel: "Kegiatan", visible: hasAccessTo("kegiatan"), icon: <Calendar className="h-4.5 w-4.5 shrink-0" /> },
    { id: "pendanaan", label: "Fitur Pendanaan", shortLabel: "Pendanaan", visible: hasAccessTo("pendanaan"), icon: <Wallet className="h-4.5 w-4.5 shrink-0" /> },
    { id: "kemubalighan", label: "KEMUBALIGHAN", shortLabel: "Kemubalighan", visible: hasAccessTo("kemubalighan"), icon: <UserCheck className="h-4.5 w-4.5 shrink-0" /> },
    { id: "monitoring_mubaligh", label: "MONEV PPG", shortLabel: "MONEV PPG", visible: hasAccessTo("monitoring_mubaligh"), icon: <ClipboardList className="h-4.5 w-4.5 shrink-0" /> },
    { id: "presensi", label: "Presensi Kehadiran", shortLabel: "Presensi", visible: hasAccessTo("presensi"), icon: <Calendar className="h-4.5 w-4.5 shrink-0" /> },
    { id: "raport", label: "Raport Kurikulum", shortLabel: "Raport", visible: hasAccessTo("raport"), icon: <FileText className="h-4.5 w-4.5 shrink-0" /> },
    { id: "kurikulum", label: "Kurikulum & Kalender", shortLabel: "Kurikulum", visible: hasAccessTo("kurikulum"), icon: <BookOpen className="h-4.5 w-4.5 shrink-0" /> },
    { id: "map", label: "Peta Sebaran Kelompok", shortLabel: "Peta", visible: hasAccessTo("map"), icon: <MapPin className="h-4.5 w-4.5 shrink-0" /> },
    { id: "sarpras", label: "Sarpras & Inventaris", shortLabel: "Sarpras", visible: hasAccessTo("sarpras"), icon: <Wrench className="h-4.5 w-4.5 shrink-0" /> },
    { id: "galeri", label: "Galeri Dokumentasi", shortLabel: "Galeri", visible: hasAccessTo("galeri"), icon: <Layers className="h-4.5 w-4.5 shrink-0" /> },
    { id: "pengumuman", label: "Pengumuman", shortLabel: "Pengumuman", visible: hasAccessTo("pengumuman"), icon: <Bell className="h-4.5 w-4.5 shrink-0" /> },
    { id: "ranking", label: "Ranking & Lencana", shortLabel: "Ranking", visible: hasAccessTo("ranking"), icon: <Award className="h-4.5 w-4.5 shrink-0" /> },
    { id: "sertifikat", label: "Cetak Sertifikat", shortLabel: "Sertifikat", visible: hasAccessTo("sertifikat"), icon: <Award className="h-4.5 w-4.5 shrink-0" /> },
    { id: "feedback", label: "Helpdesk & Survei", shortLabel: "Helpdesk", visible: hasAccessTo("feedback"), icon: <MessageSquare className="h-4.5 w-4.5 shrink-0" /> },
    { id: "ai_assistant", label: "AI Assistant", shortLabel: "AI Assistant", visible: hasAccessTo("ai_assistant"), icon: <Settings className="h-4.5 w-4.5 shrink-0" /> },
    { id: "whatsapp", label: "WhatsApp Gateway", shortLabel: "WhatsApp", visible: hasAccessTo("whatsapp"), icon: <MessageSquare className="h-4.5 w-4.5 shrink-0" /> },
    { id: "analitik", label: "Analitik Lanjut", shortLabel: "Analitik", visible: hasAccessTo("analitik"), icon: <TrendingUp className="h-4.5 w-4.5 shrink-0" /> },
    { id: "safety", label: "System & Safety", shortLabel: "Safety", visible: hasAccessTo("safety"), icon: <Shield className="h-4.5 w-4.5 shrink-0" /> },
    { id: "laporan_perubahan", label: "Laporan Perubahan", shortLabel: "Log Perubahan", visible: isAldi, icon: <History className="h-4.5 w-4.5 shrink-0" />, variant: "audit" },
  ];

  const getSidebarItemClass = (item: (typeof navItems)[number]) => {
    const isActive = activeTab === item.id;
    if (item.variant === "festival") {
      return isActive
        ? "bg-amber-500 text-slate-950 shadow-md shadow-amber-500/20"
        : "bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border border-amber-500/30";
    }
    if (item.variant === "face" || item.variant === "audit") {
      return isActive
        ? "bg-indigo-600 text-white shadow-md shadow-indigo-600/20"
        : "hover:bg-slate-900 text-indigo-300 hover:text-indigo-100";
    }
    return isActive
      ? "bg-emerald-600 text-white shadow-md"
      : "hover:bg-slate-900 text-slate-300 hover:text-white";
  };

  const databaseSubItems: Array<{
    subId: DatabaseSubTab;
    label: string;
    visible: boolean;
    icon: React.ReactNode;
  }> = [
    { subId: "administrasi", label: "Administrasi Jama'ah", visible: canAccessDatabaseAdmin, icon: <Users className="h-3.5 w-3.5 shrink-0" /> },
    { subId: "monitoring", label: "Monitoring Jama'ah", visible: true, icon: <BarChart3 className="h-3.5 w-3.5 shrink-0" /> },
    { subId: "laporan", label: "Laporan & Ekspor", visible: true, icon: <FileText className="h-3.5 w-3.5 shrink-0" /> },
    { subId: "arsip", label: "Riwayat & Arsip", visible: true, icon: <Archive className="h-3.5 w-3.5 shrink-0" /> },
    { subId: "quality", label: "Validasi Kualitas Data", visible: canAccessDatabaseQuality, icon: <ShieldCheck className="h-3.5 w-3.5 shrink-0" /> },
    { subId: "presensi", label: "Monitoring Presensi", visible: true, icon: <CalendarCheck2 className="h-3.5 w-3.5 shrink-0" /> },
  ];

  const renderSidebarNavList = (onSelect?: () => void) => (
    <nav className="px-3 space-y-1.5" aria-label="Menu navigasi utama">
      {navItems
        .filter((item) => item.visible)
        .map((item) => {
          if (item.id === "database") {
            const isDbActive = activeTab === "database";
            return (
              <div key={item.id} className="space-y-1">
                <div className={`w-full flex items-center justify-between rounded-xl transition-all ${getSidebarItemClass(item)}`}>
                  <button
                    type="button"
                    onClick={() => {
                      navigateToTab("database", databaseSubTab);
                      onSelect?.();
                    }}
                    className="flex-1 flex items-center gap-3 px-3 py-2.5 text-xs font-semibold text-left min-w-0 cursor-pointer"
                  >
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={databaseMenuOpen ? "Tutup submenu DATABASE" : "Buka submenu DATABASE"}
                    aria-expanded={databaseMenuOpen}
                    onClick={(e) => {
                      e.stopPropagation();
                      setDatabaseMenuOpen((prev) => !prev);
                    }}
                    className="px-2.5 py-2.5 text-current opacity-80 hover:opacity-100 cursor-pointer shrink-0"
                  >
                    {databaseMenuOpen ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>

                {databaseMenuOpen && (
                  <div className="ml-3 pl-2.5 border-l border-slate-800 space-y-0.5" role="group" aria-label="Submenu DATABASE">
                    {databaseSubItems
                      .filter((sub) => sub.visible)
                      .map((sub) => {
                        const isSubActive = isDbActive && databaseSubTab === sub.subId;
                        return (
                          <button
                            key={sub.subId}
                            type="button"
                            onClick={() => {
                              navigateToTab("database", sub.subId);
                              onSelect?.();
                            }}
                            className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-[11px] font-semibold transition-all text-left cursor-pointer ${
                              isSubActive
                                ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                                : "text-slate-400 hover:text-white hover:bg-slate-900"
                            }`}
                          >
                            {sub.icon}
                            <span className="truncate">{sub.label}</span>
                          </button>
                        );
                      })}
                  </div>
                )}
              </div>
            );
          }

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                navigateToTab(item.id);
                onSelect?.();
              }}
              className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl text-xs font-semibold transition-all text-left ${getSidebarItemClass(item)}`}
            >
              <span className="flex items-center gap-3 min-w-0">
                {item.icon}
                <span className="truncate">{item.label}</span>
              </span>
              {item.id === "festival_generus" && (
                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-400 text-slate-950 shrink-0">BARU</span>
              )}
            </button>
          );
        })}
    </nav>
  );

  const activeNavItem = navItems.find((item) => item.id === activeTab);

  return (
    <div className="min-h-screen bg-slate-50 flex text-slate-900 font-sans">
      
      {/* Desktop & Tablet Sidebar */}
      <aside className="w-56 lg:w-64 bg-slate-950 text-slate-300 border-r border-slate-900 flex-col justify-between shrink-0 hidden md:flex text-left h-dvh sticky top-0">
        <div className="space-y-5 py-5 overflow-y-auto flex-grow scrollbar-thin">
          <div className="px-5 flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-lg bg-slate-900 flex items-center justify-center shadow-md overflow-hidden shrink-0">
              {!logoFailed ? (
                <img
                  src="https://cdn.phototourl.com/free/2026-07-09-8adacd09-43f1-441b-b2ea-577757bfa123.jpg"
                  alt="Logo PPG Magtim"
                  onError={() => setLogoFailed(true)}
                  className="h-full w-full object-cover"
                />
              ) : (
                <span className="text-[11px] font-black text-emerald-400">PPG</span>
              )}
            </div>
            <div className="min-w-0">
              <span className="font-display text-base font-bold text-white tracking-tight block truncate">PPG Magtim</span>
              <span className="block text-[11px] font-semibold text-emerald-400 tracking-wide uppercase">Generus Central App</span>
            </div>
          </div>

          {renderSidebarNavList()}
        </div>

        <div className="p-4 border-t border-slate-900">
          <Button onClick={onLogout} variant="ghost" className="w-full justify-start text-slate-300 hover:text-white hover:bg-slate-900 rounded-xl font-semibold text-xs gap-2">
            <LogOut className="h-4 w-4" /> Keluar Dashboard
          </Button>
        </div>
      </aside>

      {/* Mobile Drawer Navigation */}
      <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <SheetContent side="left" className="w-[82vw] max-w-xs bg-slate-950 text-slate-200 border-slate-900 p-0 flex flex-col">
          <SheetHeader className="p-5 pb-3 border-b border-slate-900 text-left">
            <div className="flex items-center gap-2.5 pr-6">
              <div className="h-8 w-8 rounded-lg bg-slate-900 flex items-center justify-center shadow-md overflow-hidden shrink-0">
                {!logoFailed ? (
                  <img
                    src="https://cdn.phototourl.com/free/2026-07-09-8adacd09-43f1-441b-b2ea-577757bfa123.jpg"
                    alt="Logo PPG Magtim"
                    onError={() => setLogoFailed(true)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="text-[11px] font-black text-emerald-400">PPG</span>
                )}
              </div>
              <div className="min-w-0">
                <SheetTitle className="font-display text-base font-bold text-white tracking-tight">PPG Magtim</SheetTitle>
                <SheetDescription className="text-[11px] font-semibold text-emerald-400 tracking-wide uppercase">
                  Generus Central App
                </SheetDescription>
              </div>
            </div>
          </SheetHeader>
          <div className="flex-1 overflow-y-auto py-4">
            {renderSidebarNavList(() => setMobileNavOpen(false))}
          </div>
          <div className="p-4 border-t border-slate-900 space-y-2">
            <button
              type="button"
              onClick={() => {
                setMobileNavOpen(false);
                handleInstallPwa();
              }}
              className="w-full flex items-center justify-center gap-2 bg-emerald-500/15 border border-emerald-500/30 rounded-xl px-3 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25 transition-colors"
            >
              <Download className="h-3.5 w-3.5" /> Pasang Aplikasi PWA
            </button>
            <Button onClick={onLogout} variant="ghost" className="w-full justify-start text-slate-300 hover:text-white hover:bg-slate-900 rounded-xl font-semibold text-xs gap-2">
              <LogOut className="h-4 w-4" /> Keluar Dashboard
            </Button>
          </div>
        </SheetContent>
      </Sheet>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 w-full">
        
        {/* Top Navbar with Hamburger Drawer Trigger & Role Switcher */}
        <header className="min-h-16 bg-white/95 backdrop-blur-sm border-b border-slate-200 px-3 sm:px-5 lg:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2 sm:gap-3 shrink-0 sticky top-0 z-30">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Buka menu navigasi"
              className="md:hidden h-9 w-9 rounded-xl border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 shrink-0"
            >
              <Menu className="h-4.5 w-4.5" />
            </Button>

            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-slate-600 text-xs font-semibold uppercase tracking-wider truncate">
                {activeNavItem?.shortLabel || activeTab.replace(/_/g, " ")}
              </span>
              <ChevronRight className="h-3.5 w-3.5 text-slate-400 shrink-0 hidden xl:block" />
              <span className="text-slate-900 text-sm font-bold hidden xl:inline truncate">PPG MAGETAN TIMUR CENTER</span>
            </div>

            {hasAccessTo("festival_generus") && (
              <button
                type="button"
                onClick={() => navigateToTab("festival_generus")}
                className="hidden sm:inline-flex bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl px-3 py-1.5 items-center gap-1.5 text-xs font-bold cursor-pointer transition-all shadow-sm shrink-0"
              >
                <Trophy className="h-3.5 w-3.5 shrink-0" /> Festival Generus
              </button>
            )}

            <button
              type="button"
              onClick={handleInstallPwa}
              className="hidden lg:inline-flex bg-emerald-50 border border-emerald-200 rounded-xl px-2.5 py-1.5 items-center gap-1.5 text-xs font-semibold text-emerald-800 cursor-pointer hover:bg-emerald-100 transition-colors shrink-0"
            >
              <Download className="h-3.5 w-3.5 shrink-0" /> Pasang PWA
            </button>
            
            <div className="hidden xl:flex items-center gap-1 text-xs text-slate-500 font-semibold uppercase shrink-0">
              <Wifi className="h-3.5 w-3.5 text-emerald-500" /> Online
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PanelErrorBoundary compact panelTitle="Notifikasi" resetKey={`${role}:${notifTick}`}>
              <NotificationCenterBell userRole={role} refreshTick={notifTick} />
            </PanelErrorBoundary>
            {/* RBAC Active Role Selector Switcher */}
            {actualMaxRole === "Super Admin" ? (
              <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 px-2.5 py-1.5 rounded-xl max-w-[140px] sm:max-w-none">
                <Shield className="h-4 w-4 text-emerald-600 shrink-0" />
                <select
                  aria-label="Pilih peran aktif"
                  value={role}
                  onChange={(e) => handleRoleChange(e.target.value)}
                  className="bg-transparent text-slate-700 border-none focus:outline-none text-xs font-semibold cursor-pointer min-w-0 truncate"
                >
                  {(ROLE_HIERARCHY[actualMaxRole] || ["Viewer"]).map((r) => (
                    <option key={r} value={r}>{r}</option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 px-2.5 py-1.5 rounded-xl">
                <Shield className="h-4 w-4 text-slate-500 shrink-0" />
                <span className="text-slate-700 text-xs font-semibold truncate max-w-[110px] sm:max-w-none">{role}</span>
              </div>
            )}

            <Button onClick={onLogout} variant="ghost" size="icon" aria-label="Keluar Dashboard" className="md:hidden h-9 w-9 text-slate-500 hover:text-slate-900 rounded-xl shrink-0">
              <LogOut className="h-4 w-4" />
            </Button>
            
            <div className="hidden sm:flex h-8 w-8 rounded-full bg-emerald-100 text-emerald-800 items-center justify-center font-bold text-xs border border-emerald-200 uppercase shrink-0">
              {role.substring(0, 2)}
            </div>
          </div>
        </header>

        {/* Quick Mobile Horizontal Nav Strip */}
        <div className="bg-slate-950 text-slate-300 px-2.5 py-2 overflow-x-auto flex items-center gap-1.5 md:hidden w-full max-w-full">
          {navItems
            .filter((item) => item.visible)
            .map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => navigateToTab(item.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${getSidebarItemClass(item)}`}
              >
                {item.shortLabel}
              </button>
            ))}
        </div>

        {/* Dynamic component layout viewport */}
        <main className="flex-1 min-w-0 p-3.5 sm:p-5 lg:p-6 overflow-y-auto max-w-7xl w-full mx-auto">
          {activeTab !== "dashboard" && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => navigateToTab("dashboard")}
                className="min-h-[40px] rounded-xl border-slate-200 bg-white text-slate-700 hover:bg-slate-100 hover:text-slate-900 font-semibold text-xs gap-2 shadow-xs"
              >
                <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden={true} />
                Kembali ke Dashboard
              </Button>

              {(activeTab === "raport" || activeTab === "kurikulum") &&
                hasAccessTo("raport") &&
                hasAccessTo("kurikulum") && (
                  <div
                    role="group"
                    aria-label="Navigasi Rapor dan Kalender Kurikulum"
                    className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-slate-200 bg-white p-1 shadow-xs"
                  >
                    <button
                      type="button"
                      onClick={() => navigateToTab("raport")}
                      className={`min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                        activeTab === "raport"
                          ? "bg-emerald-600 text-white shadow-xs"
                          : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                      }`}
                    >
                      Rapor Kurikulum
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateToTab("kurikulum")}
                      className={`min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                        activeTab === "kurikulum"
                          ? "bg-emerald-600 text-white shadow-xs"
                          : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                      }`}
                    >
                      Kalender Kurikulum
                    </button>
                  </div>
                )}
            </div>
          )}
          <PanelErrorBoundary
            panelTitle={activeNavItem?.label || activeTab.replace(/_/g, " ")}
            resetKey={`${activeTab}:${role}:${databaseSubTab}:${databaseAdminView}`}
            onRetry={() => setNotifTick((t) => t + 1)}
          >
            <Suspense
              fallback={
                <div className="p-8 rounded-2xl border border-slate-200 bg-white text-center text-xs text-slate-500">
                  Memuat modul {activeNavItem?.label || "panel"}...
                </div>
              }
            >
              {renderContent()}
            </Suspense>
          </PanelErrorBoundary>
        </main>
      </div>
    </div>
  );
}

// 15. Compliance and safety consolidated sub-tabs
function SafetyView({ role }: { role: string }) {
  const [safetyTab, setSafetyTab] = useState<"backup" | "audit" | "api">("backup");
  return (
    <div className="space-y-6">
      <div className="bg-slate-100 p-1 rounded-2xl flex flex-wrap gap-1 max-w-fit text-left">
        <button 
          onClick={() => setSafetyTab("backup")} 
          className={`px-4 py-2 rounded-xl text-xs font-bold transition-all ${
            safetyTab === "backup" ? "bg-white text-emerald-800 shadow-sm" : "text-slate-500 hover:bg-slate-200/50"
          }`}
        >
          Backup & Restore
        </button>
        <button 
          onClick={() => setSafetyTab("audit")} 
          className={`px-4 py-2 rounded-xl text-xs font-bold transition-all ${
            safetyTab === "audit" ? "bg-white text-emerald-800 shadow-sm" : "text-slate-500 hover:bg-slate-200/50"
          }`}
        >
          Audit Logs
        </button>
        <button 
          onClick={() => setSafetyTab("api")} 
          className={`px-4 py-2 rounded-xl text-xs font-bold transition-all ${
            safetyTab === "api" ? "bg-white text-emerald-800 shadow-sm" : "text-slate-500 hover:bg-slate-200/50"
          }`}
        >
          Dokumentasi REST API
        </button>
      </div>
      {safetyTab === "backup" && <BackupPanel userRole={role} />}
      {safetyTab === "audit" && <AuditPanel />}
      {safetyTab === "api" && <APIDocsPanel />}
    </div>
  );
}

// 16. Consolidated Database Panel View (Single Entry Point for 6 Jama'ah Subfeatures)
function DatabasePanelView({
  role,
  canAccessSiswa,
  canAccessGuru,
  initialSubTab,
  initialAdminSubView,
  onSubTabChange,
  onReportPublished,
}: {
  role: string;
  canAccessSiswa: boolean;
  canAccessGuru: boolean;
  initialSubTab?: DatabaseSubTab;
  initialAdminSubView?: "jamaah" | "wilayah" | "mubaligh";
  onSubTabChange?: (subTab: DatabaseSubTab) => void;
  onReportPublished?: () => void;
}) {
  return (
    <DatabaseHubContainer
      userRole={role}
      canAccessSiswa={canAccessSiswa}
      canAccessGuru={canAccessGuru}
      initialSubTab={initialSubTab}
      initialAdminSubView={initialAdminSubView}
      onSubTabChange={onSubTabChange}
      onReportPublished={onReportPublished}
    />
  );
}

// Consolidating Sarpras and Inventaris sub-tabs
function SarprasInventarisView({ role }: { role: string }) {
  const [subTab, setSubTab] = useState<"sarpras" | "inventaris">("sarpras");
  return (
    <div className="space-y-6 text-left animate-fade-in">
      <div className="bg-slate-100 p-1 rounded-2xl flex flex-wrap gap-1 max-w-fit shadow-sm">
        <button 
          onClick={() => setSubTab("sarpras")} 
          className={`px-5 py-2.5 rounded-xl text-xs font-bold transition-all duration-200 ${
            subTab === "sarpras" ? "bg-white text-emerald-800 shadow-sm" : "text-slate-500 hover:bg-slate-200/50"
          }`}
        >
          Audit Kelayakan Sarpras
        </button>
        <button 
          onClick={() => setSubTab("inventaris")} 
          className={`px-5 py-2.5 rounded-xl text-xs font-bold transition-all duration-200 ${
            subTab === "inventaris" ? "bg-white text-emerald-800 shadow-sm" : "text-slate-500 hover:bg-slate-200/50"
          }`}
        >
          Inventaris & Aset TPQ
        </button>
      </div>
      <div>
        {subTab === "sarpras" ? <SarprasPanel userRole={role} /> : <InventarisPanel userRole={role} />}
      </div>
    </div>
  );
}
