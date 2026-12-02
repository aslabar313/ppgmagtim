import React, { useEffect, useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Archive,
  BarChart3,
  Building2,
  CalendarCheck2,
  Database,
  FileText,
  ShieldCheck,
  UserCheck,
  UserPlus,
  Users,
} from "lucide-react";
import {
  fetchJamaahSnapshotFromServer,
  getBrowserJamaahActor,
  type ServerSyncStatus,
} from "@/lib/jamaah/actorClient";
import {
  createDefaultFilterState,
  filterJamaahByCriteria,
  getScopedDesas,
  getScopedKelompoks,
} from "@/lib/jamaah/jamaahService";
import { getLightweightDataQualityStats } from "@/lib/jamaah/dataQualityEngine";
import { buildAttendanceDashboardMetrics } from "@/lib/jamaah/attendanceAnalytics";
import { SiswaPanel } from "../SiswaPanel";
import { GuruPanel } from "../GuruPanel";
import { WilayahManagementPanel } from "./WilayahManagementPanel";
import { JamaahMonitoringDashboard } from "./JamaahMonitoringDashboard";
import { AdministrasiLaporanPanel } from "./AdministrasiLaporanPanel";
import { ArsipLaporanPanel } from "./ArsipLaporanPanel";
import { DataQualityCenterPanel } from "./DataQualityCenterPanel";
import { MonitoringPresensiPanel } from "./MonitoringPresensiPanel";
import { PanelErrorBoundary } from "@/components/ui/PanelErrorBoundary";
import { onStorageQuotaWarning } from "@/lib/mockDataHelper";
import { toast } from "sonner";

export type DatabaseSubTab =
  | "monitoring"
  | "administrasi"
  | "laporan"
  | "arsip"
  | "quality"
  | "presensi";

interface DatabaseHubContainerProps {
  userRole: string;
  canAccessSiswa?: boolean;
  canAccessGuru?: boolean;
  initialSubTab?: DatabaseSubTab;
  initialAdminSubView?: "jamaah" | "wilayah" | "mubaligh";
  onSubTabChange?: (subTab: DatabaseSubTab) => void;
  onReportPublished?: () => void;
}

export function DatabaseHubContainer({
  userRole,
  canAccessSiswa = true,
  canAccessGuru = true,
  initialSubTab = "administrasi",
  initialAdminSubView,
  onSubTabChange,
  onReportPublished,
}: DatabaseHubContainerProps) {
  const actor = useMemo(() => getBrowserJamaahActor(userRole), [userRole]);
  const [activeSubTab, setActiveSubTab] = useState<DatabaseSubTab>(initialSubTab);
  const [adminSubView, setAdminSubView] = useState<"jamaah" | "wilayah" | "mubaligh">(
    initialAdminSubView || (canAccessSiswa ? "jamaah" : "mubaligh")
  );
  const [openAddSignal, setOpenAddSignal] = useState<number>(0);
  const [syncTick, setSyncTick] = useState<number>(0);
  const [serverSync, setServerSync] = useState<ServerSyncStatus | null>(null);

  useEffect(() => {
    return onStorageQuotaWarning((w) => {
      toast.warning(w.message);
    });
  }, []);

  useEffect(() => {
    let active = true;
    void fetchJamaahSnapshotFromServer().then((status) => {
      if (!active) return;
      setServerSync(status);
      if (status.ok) {
        setSyncTick((t) => t + 1);
      }
    });
    return () => {
      active = false;
    };
  }, [userRole]);

  useEffect(() => {
    setActiveSubTab(initialSubTab);
  }, [initialSubTab]);

  useEffect(() => {
    if (initialAdminSubView) {
      setAdminSubView(initialAdminSubView);
    }
  }, [initialAdminSubView]);

  const handleSelectSubTab = (next: DatabaseSubTab) => {
    setActiveSubTab(next);
    onSubTabChange?.(next);
  };

  const canAccessDataQuality = useMemo(() => {
    const r = actor.role.toLowerCase();
    return r !== "viewer" && r !== "pengajar";
  }, [actor.role]);

  const summary = useMemo(() => {
    const defaultFilter = createDefaultFilterState();
    const scopedJamaah = filterJamaahByCriteria(actor, defaultFilter);
    const desas = getScopedDesas(actor, true);
    const kelompoks = getScopedKelompoks(actor, true).filter((k) => k.isActive);
    const quality = getLightweightDataQualityStats(actor);
    const att = buildAttendanceDashboardMetrics(actor, defaultFilter);
    return {
      totalJamaah: scopedJamaah.length,
      totalAktif: scopedJamaah.filter((j) => j.statusJamaah === "Aktif").length,
      totalDesa: desas.length,
      totalKelompok: kelompoks.length,
      qualityPercent: quality.qualityPercentage,
      needsReview: quality.needsReviewCount,
      attendancePercent: att.tingkatKehadiranPersen,
    };
  }, [actor, syncTick]);

  const subTabs: Array<{
    id: DatabaseSubTab;
    label: string;
    shortLabel: string;
    visible: boolean;
    icon: React.ReactNode;
    badge?: string;
  }> = [
    {
      id: "administrasi",
      label: "Administrasi Jama'ah",
      shortLabel: "Administrasi",
      visible: canAccessSiswa || canAccessGuru,
      icon: <Users className="h-4 w-4 shrink-0" />,
      badge: String(summary.totalJamaah),
    },
    {
      id: "monitoring",
      label: "Monitoring Jama'ah",
      shortLabel: "Monitoring",
      visible: true,
      icon: <BarChart3 className="h-4 w-4 shrink-0" />,
    },
    {
      id: "laporan",
      label: "Laporan & Ekspor",
      shortLabel: "Laporan",
      visible: true,
      icon: <FileText className="h-4 w-4 shrink-0" />,
    },
    {
      id: "arsip",
      label: "Riwayat & Arsip",
      shortLabel: "Arsip",
      visible: true,
      icon: <Archive className="h-4 w-4 shrink-0" />,
    },
    {
      id: "quality",
      label: "Validasi Kualitas Data",
      shortLabel: "Kualitas Data",
      visible: canAccessDataQuality,
      icon: <ShieldCheck className="h-4 w-4 shrink-0" />,
      badge: summary.needsReview > 0 ? String(summary.needsReview) : undefined,
    },
    {
      id: "presensi",
      label: "Monitoring Presensi",
      shortLabel: "Presensi",
      visible: true,
      icon: <CalendarCheck2 className="h-4 w-4 shrink-0" />,
    },
  ];

  const effectiveSubTab =
    activeSubTab === "quality" && !canAccessDataQuality
      ? "monitoring"
      : activeSubTab === "administrasi" && !(canAccessSiswa || canAccessGuru)
        ? "monitoring"
        : activeSubTab;

  return (
    <div className="space-y-6 text-left animate-fade-in">
      {/* Unified DATABASE Master Header */}
      <Card className="p-4 sm:p-5 rounded-3xl border-slate-200 bg-gradient-to-br from-white via-slate-50/70 to-emerald-50/40 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <div className="h-9 w-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-sm">
                <Database className="h-5 w-5" />
              </div>
              <div>
                <h1 className="font-display text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight">
                  DATABASE JAMAAH
                </h1>
                <p className="text-xs text-slate-500 font-medium">
                  Pusat Terpadu Administrasi, Monitoring, Pelaporan, Arsip, Kualitas Data, &amp; Monitoring Presensi
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge variant="outline" className="bg-white border-slate-200 px-3 py-1 font-semibold text-slate-700">
              {actor.role} • {actor.scope}
            </Badge>
            <Badge className="bg-emerald-50 text-emerald-800 border-emerald-200 px-3 py-1 font-bold">
              {summary.totalAktif} Aktif / {summary.totalJamaah} Total
            </Badge>
            <Badge className="bg-blue-50 text-blue-800 border-blue-200 px-3 py-1 font-bold">
              {summary.totalDesa} Desa • {summary.totalKelompok} Kelompok
            </Badge>
            <Badge className="bg-indigo-50 text-indigo-800 border-indigo-200 px-3 py-1 font-bold">
              Kualitas Data: {summary.qualityPercent}%
            </Badge>
            {serverSync && (
              <Badge
                title={serverSync.warning || serverSync.error || "Sinkronisasi server aktif"}
                className={
                  serverSync.synced
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200 px-3 py-1 font-semibold"
                    : "bg-amber-50 text-amber-800 border-amber-200 px-3 py-1 font-semibold"
                }
              >
                {serverSync.synced ? "Supabase Synced" : "Mode Cache Lokal"}
              </Badge>
            )}
            {canAccessSiswa && actor.role !== "Viewer" && (
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  handleSelectSubTab("administrasi");
                  setAdminSubView("jamaah");
                  setOpenAddSignal((s) => s + 1);
                }}
                className="bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold gap-1.5 shadow-sm"
              >
                <UserPlus className="h-3.5 w-3.5" /> Daftar Generus Baru
              </Button>
            )}
          </div>
        </div>

        {/* 6 Internal Subfeature Tabs */}
        <div className="mt-4 pt-4 border-t border-slate-200/80 flex items-center gap-1.5 overflow-x-auto pb-1">
          {subTabs
            .filter((t) => t.visible)
            .map((tab) => {
              const isActive = effectiveSubTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleSelectSubTab(tab.id)}
                  className={`inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-all cursor-pointer ${
                    isActive
                      ? "bg-emerald-600 text-white shadow-sm"
                      : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-50 hover:text-slate-900"
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                  {tab.badge && (
                    <span
                      className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold ${
                        isActive
                          ? "bg-white/20 text-white"
                          : tab.id === "quality"
                          ? "bg-amber-100 text-amber-800"
                          : "bg-slate-100 text-slate-700"
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
        </div>
      </Card>

      {/* Subfeature Content Area */}
      <div>
        {effectiveSubTab === "monitoring" && (
          <PanelErrorBoundary
            panelTitle="Monitoring Jama'ah"
            resetKey={`monitoring:${userRole}:${syncTick}`}
            onRetry={() => setSyncTick((t) => t + 1)}
          >
            <JamaahMonitoringDashboard userRole={userRole} />
          </PanelErrorBoundary>
        )}

        {effectiveSubTab === "administrasi" && (
          <div className="space-y-5">
            {/* Internal toggle inside Administrasi: Data Jama'ah, Struktur Wilayah & Kelompok, Mubaligh & Pengurus */}
            <div className="bg-slate-100 p-1 rounded-2xl inline-flex flex-wrap gap-1 shadow-sm">
              {canAccessSiswa && (
                <button
                  type="button"
                  onClick={() => setAdminSubView("jamaah")}
                  className={`px-4 py-2 rounded-xl text-xs font-bold transition-all inline-flex items-center gap-1.5 ${
                    adminSubView === "jamaah"
                      ? "bg-white text-emerald-800 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <Users className="h-3.5 w-3.5" /> Administrasi Jama&apos;ah
                </button>
              )}
              <button
                type="button"
                onClick={() => setAdminSubView("wilayah")}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition-all inline-flex items-center gap-1.5 ${
                  adminSubView === "wilayah"
                    ? "bg-white text-emerald-800 shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <Building2 className="h-3.5 w-3.5" /> Master Wilayah &amp; Kelompok
              </button>
              {canAccessGuru && (
                <button
                  type="button"
                  onClick={() => setAdminSubView("mubaligh")}
                  className={`px-4 py-2 rounded-xl text-xs font-bold transition-all inline-flex items-center gap-1.5 ${
                    adminSubView === "mubaligh"
                      ? "bg-white text-emerald-800 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <UserCheck className="h-3.5 w-3.5" /> Mubaligh &amp; Pengurus
                </button>
              )}
            </div>

            {adminSubView === "jamaah" && canAccessSiswa && (
              <PanelErrorBoundary
                panelTitle="Administrasi Jama'ah"
                resetKey={`jamaah:${userRole}:${syncTick}`}
                onRetry={() => setSyncTick((t) => t + 1)}
              >
                <SiswaPanel
                  userRole={userRole}
                  openAddSignal={openAddSignal}
                  onDataChanged={() => setSyncTick((t) => t + 1)}
                />
              </PanelErrorBoundary>
            )}
            {adminSubView === "wilayah" && (
              <PanelErrorBoundary
                panelTitle="Master Wilayah & Kelompok"
                resetKey={`wilayah:${userRole}:${syncTick}`}
                onRetry={() => setSyncTick((t) => t + 1)}
              >
                <WilayahManagementPanel userRole={userRole} />
              </PanelErrorBoundary>
            )}
            {adminSubView === "mubaligh" && canAccessGuru && (
              <PanelErrorBoundary
                panelTitle="Mubaligh & Pengurus"
                resetKey={`mubaligh:${userRole}:${syncTick}`}
                onRetry={() => setSyncTick((t) => t + 1)}
              >
                <GuruPanel userRole={userRole} />
              </PanelErrorBoundary>
            )}
          </div>
        )}

        {effectiveSubTab === "laporan" && (
          <PanelErrorBoundary
            panelTitle="Laporan & Ekspor"
            resetKey={`laporan:${userRole}:${syncTick}`}
            onRetry={() => setSyncTick((t) => t + 1)}
          >
            <AdministrasiLaporanPanel userRole={userRole} onReportPublished={onReportPublished} />
          </PanelErrorBoundary>
        )}

        {effectiveSubTab === "arsip" && (
          <PanelErrorBoundary
            panelTitle="Riwayat & Arsip"
            resetKey={`arsip:${userRole}:${syncTick}`}
            onRetry={() => setSyncTick((t) => t + 1)}
          >
            <ArsipLaporanPanel userRole={userRole} />
          </PanelErrorBoundary>
        )}

        {effectiveSubTab === "quality" && canAccessDataQuality && (
          <PanelErrorBoundary
            panelTitle="Validasi Kualitas Data"
            resetKey={`quality:${userRole}:${syncTick}`}
            onRetry={() => setSyncTick((t) => t + 1)}
          >
            <DataQualityCenterPanel
              userRole={userRole}
              onNavigateToAdministrasi={() => {
                handleSelectSubTab("administrasi");
                setAdminSubView("jamaah");
              }}
            />
          </PanelErrorBoundary>
        )}

        {effectiveSubTab === "presensi" && (
          <PanelErrorBoundary
            panelTitle="Monitoring Presensi"
            resetKey={`presensi:${userRole}:${syncTick}`}
            onRetry={() => setSyncTick((t) => t + 1)}
          >
            <MonitoringPresensiPanel userRole={userRole} />
          </PanelErrorBoundary>
        )}
      </div>
    </div>
  );
}
