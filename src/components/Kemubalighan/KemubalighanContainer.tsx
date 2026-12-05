import React, {
  Component,
  type ErrorInfo,
  type ReactNode,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import {
  AlertTriangle,
  Bell,
  BookOpenCheck,
  ClipboardCheck,
  Database,
  FileBarChart2,
  FilePlus2,
  GraduationCap,
  History,
  LayoutDashboard,
  RefreshCw,
  Search,
  Settings2,
} from "lucide-react";
import { getKemubalighanStore } from "@/lib/kemubalighan/kemubalighanService";
import {
  fetchKemubalighanSnapshot,
  getBrowserKemubalighanActor,
  kemubalighanClient,
} from "@/lib/kemubalighan/kemubalighanClient";
import { getKemubalighanDashboardStats } from "@/lib/kemubalighan/monevAndReportsEngine";
import type { KemubalighanFilter, KemubalighanStore } from "@/lib/kemubalighan/types";
import { getJamaahStore } from "@/lib/jamaah/jamaahService";
import {
  formatDateDDMMYYYY,
  formatDesaDisplayName,
  formatKelompokDisplayName,
} from "@/lib/jamaah/displayFormat";
import { MubalighDatabaseTab } from "./MubalighDatabaseTab";
import { PermohonanMtTab } from "./PermohonanMtTab";
import { MonevKemubalighanTab } from "./MonevKemubalighanTab";
import { KemubalighanReportsTab } from "./KemubalighanReportsTab";
import { RuangBelajarContainer } from "./RuangBelajar/RuangBelajarContainer";

export type KemubalighanSubMenu =
  "dashboard" | "database" | "permohonan" | "monev" | "riwayat" | "laporan" | "ruang_belajar";

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class KemubalighanErrorBoundary extends Component<
  { children: ReactNode; resetKey?: string },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || "Gagal memuat modul Kemubalighan.",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[Kemubalighan]", error, info);
  }

  componentDidUpdate(prevProps: { resetKey?: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, message: "" });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <Card className="p-6 rounded-2xl border-rose-200 bg-rose-50 text-rose-950 space-y-3">
          <div className="flex items-center gap-2 font-black text-sm">
            <AlertTriangle className="w-5 h-5 text-rose-600" />
            Terjadi kendala pada Modul Kemubalighan
          </div>
          <p className="text-xs">{this.state.message}</p>
          <Button
            size="sm"
            onClick={() => this.setState({ hasError: false, message: "" })}
            className="bg-emerald-600 hover:bg-emerald-700"
          >
            Muat Ulang
          </Button>
        </Card>
      );
    }
    return this.props.children;
  }
}

interface KemubalighanContainerProps {
  userRole: string;
  initialSubMenu?: KemubalighanSubMenu;
}

export function KemubalighanContainer({
  userRole,
  initialSubMenu = "dashboard",
}: KemubalighanContainerProps) {
  const [subMenu, setSubMenu] = useState<KemubalighanSubMenu>(initialSubMenu);
  const [store, setStore] = useState<KemubalighanStore>(() => getKemubalighanStore());
  const [loading, setLoading] = useState(false);
  const [sqlWarning, setSqlWarning] = useState(false);
  const [showNotifDrawer, setShowNotifDrawer] = useState(false);

  // Filters
  const [filterDesaId, setFilterDesaId] = useState("");
  const [filterKelompokId, setFilterKelompokId] = useState("");
  const [filterPeriodeId, setFilterPeriodeId] = useState("");
  const [filterSearch, setFilterSearch] = useState("");

  // Config editor modal state
  const [showConfigEdit, setShowConfigEdit] = useState(false);
  const [cfgMonths, setCfgMonths] = useState(store.config.mtDurationMonths || 18);
  const [cfgWindow, setCfgWindow] = useState(store.config.requestWindowBeforeMonths || 3);
  const [cfgReason, setCfgReason] = useState("");

  const actor = useMemo(() => getBrowserKemubalighanActor(userRole), [userRole]);
  const jamaahStore = getJamaahStore();

  const refreshSnapshot = async (force = true) => {
    setLoading(true);
    const res = await fetchKemubalighanSnapshot({ force });
    setLoading(false);
    if (res.result) setStore(res.result);
    setSqlWarning(Boolean(res.sqlMigrationRequired));
  };

  useEffect(() => {
    void refreshSnapshot(true);
  }, [userRole]);

  const filter: KemubalighanFilter = useMemo(
    () => ({
      desaId: filterDesaId || undefined,
      kelompokId: filterKelompokId || undefined,
      periodeId: filterPeriodeId || undefined,
      search: filterSearch || undefined,
    }),
    [filterDesaId, filterKelompokId, filterPeriodeId, filterSearch],
  );

  const snapshot = useMemo(
    () => getKemubalighanDashboardStats(store, actor, filter),
    [store, actor, filter],
  );

  const unreadNotifs = useMemo(
    () => store.notifications.filter((n) => !n.readByUsernames.includes(actor.username)),
    [store.notifications, actor.username],
  );

  const klpNameById = useMemo(
    () => new Map(jamaahStore.kelompoks.map((k) => [k.id, k.namaKelompok])),
    [jamaahStore.kelompoks],
  );

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cfgReason.trim().length < 3) {
      toast.error("Alasan perubahan konfigurasi wajib diisi.");
      return;
    }
    const res = await kemubalighanClient.updateConfig({
      mtDurationMonths: cfgMonths,
      requestWindowBeforeMonths: cfgWindow,
      reason: cfgReason.trim(),
    });
    if (!res.ok) {
      toast.error(res.error || "Gagal menyimpan konfigurasi.");
      return;
    }
    if (res.result) setStore(res.result);
    toast.success("Konfigurasi Kemubalighan diperbarui (berlaku untuk penugasan baru).");
    setShowConfigEdit(false);
    setCfgReason("");
  };

  const SUBMENUS: Array<{
    id: KemubalighanSubMenu;
    label: string;
    icon: ReactNode;
  }> = [
    {
      id: "dashboard",
      label: "Dashboard Kemubalighan",
      icon: <LayoutDashboard className="w-3.5 h-3.5" />,
    },
    { id: "database", label: "Database Mubaligh", icon: <Database className="w-3.5 h-3.5" /> },
    { id: "permohonan", label: "Permohonan MT", icon: <FilePlus2 className="w-3.5 h-3.5" /> },
    { id: "monev", label: "MONEV Kemubalighan", icon: <ClipboardCheck className="w-3.5 h-3.5" /> },
    { id: "riwayat", label: "Riwayat Penugasan", icon: <History className="w-3.5 h-3.5" /> },
    {
      id: "laporan",
      label: "Laporan Kemubalighan",
      icon: <FileBarChart2 className="w-3.5 h-3.5" />,
    },
    {
      id: "ruang_belajar",
      label: "Ruang Belajar Mubaligh",
      icon: <GraduationCap className="w-3.5 h-3.5" />,
    },
  ];

  return (
    <div className="space-y-4 pb-8">
      {/* Header Banner */}
      <div className="bg-linear-to-r from-emerald-950 via-emerald-900 to-teal-900 text-white p-5 rounded-3xl shadow-lg">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white/10 text-[10px] font-black tracking-wider uppercase">
              <BookOpenCheck className="w-3.5 h-3.5 text-emerald-300" />
              PPG Magetan Timur (Lingkup Daerah — Tanpa Pusat)
            </div>
            <h2 className="text-xl font-black tracking-tight">KEMUBALIGHAN PPG MAGTIM</h2>
            <p className="text-xs text-emerald-100/85 max-w-2xl">
              Pusat pengelolaan Mubaligh Tugasan (MT {store.config.mtDurationMonths} bulan),
              Mubaligh Setempat (MS terintegrasi Generus), permohonan langsung Kelompok ↔ Daerah
              Magtim, dan MONEV MT & MS.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <button
              type="button"
              onClick={() => setShowNotifDrawer((v) => !v)}
              className="relative px-3 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Bell className="w-4 h-4" />
              Notifikasi
              {unreadNotifs.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[10px] font-black">
                  {unreadNotifs.length}
                </span>
              )}
            </button>
            {actor.canManageConfig && (
              <button
                type="button"
                onClick={() => setShowConfigEdit((v) => !v)}
                className="px-3 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <Settings2 className="w-4 h-4" />
                Aturan {store.config.mtDurationMonths} Bln
              </button>
            )}
            <button
              type="button"
              onClick={() => refreshSnapshot(true)}
              className="px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              Sinkron
            </button>
          </div>
        </div>
      </div>

      {sqlWarning && (
        <div className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs text-amber-900 flex items-center gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>
            Mode penyimpanan lokal aktif. Jalankan migrasi SQL{" "}
            <code className="font-mono font-bold">20261211_kemubalighan_ppg_magtim.sql</code> di SQL
            Editor Supabase agar tersinkron ke cloud database.
          </span>
        </div>
      )}

      {/* Notifications Drawer */}
      {showNotifDrawer && (
        <Card className="rounded-2xl border-amber-200 bg-amber-50/40 p-4 space-y-2">
          <div className="flex items-center justify-between">
            <div className="text-xs font-black text-slate-900">
              Pusat Notifikasi Kemubalighan ({unreadNotifs.length} belum dibaca)
            </div>
            <button
              type="button"
              onClick={() => setShowNotifDrawer(false)}
              className="text-xs font-bold text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              Tutup
            </button>
          </div>
          {store.notifications.length === 0 ? (
            <div className="text-xs text-slate-500">Belum ada notifikasi saat ini.</div>
          ) : (
            <div className="space-y-1.5 max-h-64 overflow-y-auto">
              {store.notifications.slice(0, 15).map((n) => {
                const isRead = n.readByUsernames.includes(actor.username);
                return (
                  <div
                    key={n.id}
                    className={`rounded-xl p-2.5 text-xs border flex items-start justify-between gap-2 ${
                      isRead ? "bg-white border-slate-200" : "bg-amber-50 border-amber-300"
                    }`}
                  >
                    <div>
                      <div className="font-black text-slate-900">{n.title}</div>
                      <div className="text-slate-600 mt-0.5">{n.message}</div>
                    </div>
                    {!isRead && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-[10px] shrink-0"
                        onClick={async () => {
                          const res = await kemubalighanClient.markNotificationRead(n.id);
                          if (res.result) setStore(res.result);
                        }}
                      >
                        Tandai Dibaca
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {/* Config Dialog */}
      {showConfigEdit && actor.canManageConfig && (
        <Card className="rounded-2xl border-slate-300 p-4">
          <form
            onSubmit={handleSaveConfig}
            className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs items-end"
          >
            <div>
              <label className="block font-bold mb-1">Durasi Baku MT (Bulan)</label>
              <input
                type="number"
                min={1}
                max={60}
                value={cfgMonths}
                onChange={(e) => setCfgMonths(Number(e.target.value))}
                className="w-full rounded-xl border border-slate-300 px-3 py-2"
              />
            </div>
            <div>
              <label className="block font-bold mb-1">Jendela Permohonan (H-Bulan)</label>
              <input
                type="number"
                min={1}
                max={12}
                value={cfgWindow}
                onChange={(e) => setCfgWindow(Number(e.target.value))}
                className="w-full rounded-xl border border-slate-300 px-3 py-2"
              />
            </div>
            <div>
              <label className="block font-bold mb-1">Alasan Audit Kebijakan *</label>
              <input
                value={cfgReason}
                onChange={(e) => setCfgReason(e.target.value)}
                placeholder="Alasan perubahan aturan Daerah"
                required
                className="w-full rounded-xl border border-slate-300 px-3 py-2"
              />
            </div>
            <Button type="submit" className="bg-slate-900 hover:bg-slate-800">
              Simpan Kebijakan
            </Button>
          </form>
        </Card>
      )}

      {/* 6 Submenu Navigation */}
      <div className="flex flex-wrap gap-2 bg-white p-2 rounded-2xl border border-slate-200 shadow-xs print:hidden">
        {SUBMENUS.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => setSubMenu(m.id)}
            className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 transition cursor-pointer ${
              subMenu === m.id
                ? "bg-emerald-600 text-white shadow-sm"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            {m.icon}
            {m.label}
          </button>
        ))}
      </div>

      {/* Global Filter Bar (for MONEV & Penugasan tabs) */}
      {subMenu !== "ruang_belajar" && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 bg-white p-3 rounded-2xl border border-slate-200 text-xs print:hidden">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
            <input
              value={filterSearch}
              onChange={(e) => setFilterSearch(e.target.value)}
              placeholder="Cari nama, pondok, nomor permohonan..."
              className="w-full rounded-xl border border-slate-200 pl-8 pr-3 py-1.5"
            />
          </div>
          {(actor.isSuperAdmin || actor.isAdminDaerah || actor.role.toLowerCase() === "viewer") && (
            <select
              value={filterDesaId}
              onChange={(e) => {
                setFilterDesaId(e.target.value);
                setFilterKelompokId("");
              }}
              className="rounded-xl border border-slate-200 px-3 py-1.5 bg-white"
            >
              <option value="">Semua Desa (Magtim)</option>
              {jamaahStore.desas.map((d) => (
                <option key={d.id} value={d.id}>
                  Desa {formatDesaDisplayName(d.nama)}
                </option>
              ))}
            </select>
          )}
          <select
            value={filterKelompokId}
            onChange={(e) => setFilterKelompokId(e.target.value)}
            className="rounded-xl border border-slate-200 px-3 py-1.5 bg-white"
          >
            <option value="">Semua Kelompok dalam Cakupan</option>
            {jamaahStore.kelompoks
              .filter((k) => !filterDesaId || k.desaId === filterDesaId)
              .map((k) => (
                <option key={k.id} value={k.id}>
                  {formatKelompokDisplayName(k.namaKelompok)}
                </option>
              ))}
          </select>
          <select
            value={filterPeriodeId}
            onChange={(e) => setFilterPeriodeId(e.target.value)}
            className="rounded-xl border border-slate-200 px-3 py-1.5 bg-white"
          >
            <option value="">Periode MONEV Terbaru ({snapshot.stats.activePeriodName})</option>
            {store.monevPeriods.map((p) => (
              <option key={p.id} value={p.id}>
                {p.namaPeriode}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Main Content */}
      <KemubalighanErrorBoundary resetKey={`${userRole}:${subMenu}`}>
        {subMenu === "dashboard" && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <Card className="rounded-2xl border-emerald-200 bg-white p-4">
                <div className="text-[11px] font-bold text-slate-500 uppercase">Total MT Aktif</div>
                <div className="text-2xl font-black text-emerald-700 mt-1">
                  {snapshot.stats.totalMtAktif}
                </div>
                <div className="text-[11px] text-slate-600 mt-1">
                  Mendekati Purna (H-3): <strong>{snapshot.stats.mtMendekatiPurna}</strong> •
                  Menunggu Pengganti: <strong>{snapshot.stats.mtMenungguPengganti}</strong>
                </div>
              </Card>
              <Card className="rounded-2xl border-teal-200 bg-white p-4">
                <div className="text-[11px] font-bold text-slate-500 uppercase">Total MS Aktif</div>
                <div className="text-2xl font-black text-teal-700 mt-1">
                  {snapshot.stats.totalMsAktif}
                </div>
                <div className="text-[11px] text-slate-600 mt-1">
                  Mubaligh Unik: <strong>{snapshot.stats.totalMubalighUnik}</strong> • Rangkap
                  MT+MS: <strong>{snapshot.stats.totalDualRoleMtMs}</strong>
                </div>
              </Card>
              <Card className="rounded-2xl border-amber-200 bg-white p-4">
                <div className="text-[11px] font-bold text-slate-500 uppercase">
                  Permohonan MT Kelompok
                </div>
                <div className="text-2xl font-black text-amber-700 mt-1">
                  {snapshot.stats.jumlahPermohonanTotal}
                </div>
                <div className="text-[11px] text-slate-600 mt-1">
                  Menunggu Daerah: <strong>{snapshot.stats.permohonanMenungguDaerah}</strong> •
                  Menunggu Penempatan:{" "}
                  <strong>{snapshot.stats.permohonanMenungguPenempatan}</strong>
                </div>
              </Card>
              <Card className="rounded-2xl border-indigo-200 bg-white p-4">
                <div className="text-[11px] font-bold text-slate-500 uppercase">MONEV MT & MS</div>
                <div className="text-2xl font-black text-indigo-700 mt-1">
                  {snapshot.stats.combinedPersenEvaluasi}%
                </div>
                <div className="text-[11px] text-slate-600 mt-1">
                  MT: {snapshot.stats.mtPersenEvaluasi}% • MS: {snapshot.stats.msPersenEvaluasi}% •
                  Tindak Lanjut: <strong>{snapshot.stats.perluTindakLanjutCount}</strong>
                </div>
              </Card>
            </div>

            {/* Kelompok Request Window Status Panel */}
            <Card className="rounded-2xl border-slate-200 p-4 space-y-2 text-xs">
              <div className="font-black text-slate-900">
                Monitoring Jendela Permohonan Pengganti MT (Otomatis H-
                {store.config.requestWindowBeforeMonths} Bulan Sebelum Purna)
              </div>
              <div className="flex flex-wrap gap-3">
                <Badge className="bg-emerald-100 text-emerald-900">
                  Kelompok Sudah Mengajukan: {snapshot.stats.kelompokSudahMengajukanCount}
                </Badge>
                <Badge className="bg-amber-100 text-amber-900">
                  Terbuka Namun Belum Mengajukan:{" "}
                  {snapshot.stats.kelompokBelumMengajukanSaatTerbukaCount}
                </Badge>
                <Badge variant="outline">
                  MT Sudah Purna Terverifikasi: {snapshot.stats.mtSudahPurna}
                </Badge>
              </div>
              {snapshot.stats.kelompokBelumMengajukanIds.length > 0 && (
                <div className="pt-1 text-amber-900">
                  Kelompok yang akses permohonannya sudah terbuka dan belum mengajukan:{" "}
                  <strong>
                    {snapshot.stats.kelompokBelumMengajukanIds
                      .map((id) => formatKelompokDisplayName(klpNameById.get(id) || id))
                      .join(", ")}
                  </strong>
                </div>
              )}
            </Card>
          </div>
        )}

        {subMenu === "database" && (
          <MubalighDatabaseTab
            store={store}
            actor={actor}
            mtList={snapshot.mtAssignments}
            msList={snapshot.msAssignments}
            filterDesaId={filterDesaId || undefined}
            filterKelompokId={filterKelompokId || undefined}
            onStoreUpdated={setStore}
          />
        )}

        {subMenu === "permohonan" && (
          <PermohonanMtTab
            store={store}
            actor={actor}
            applications={snapshot.applications}
            onStoreUpdated={setStore}
          />
        )}

        {subMenu === "monev" && (
          <MonevKemubalighanTab
            userRole={userRole}
            store={store}
            actor={actor}
            stats={snapshot.stats}
            mtList={snapshot.mtAssignments}
            msList={snapshot.msAssignments}
            evaluations={snapshot.evaluations}
            onStoreUpdated={setStore}
          />
        )}

        {subMenu === "riwayat" && (
          <Card className="rounded-2xl border-slate-200 overflow-hidden">
            <div className="p-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <div className="text-xs font-black text-slate-900">
                Riwayat Penugasan & Audit Trail Kemubalighan ({store.history.length} entri)
              </div>
            </div>
            <div className="divide-y divide-slate-100">
              {store.history.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-400">
                  Belum ada catatan riwayat perubahan penugasan.
                </div>
              ) : (
                store.history.slice(0, 100).map((h) => (
                  <div
                    key={h.id}
                    className="p-3 text-xs flex flex-wrap items-start justify-between gap-2"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {h.actionType}
                        </Badge>
                        <span className="font-bold text-slate-800">{h.entityType}</span>
                        {h.kelompokId && (
                          <span className="text-slate-500">
                            •{" "}
                            {formatKelompokDisplayName(
                              klpNameById.get(h.kelompokId) || h.kelompokId,
                            )}
                          </span>
                        )}
                      </div>
                      <div className="text-slate-700 mt-1">{h.reason}</div>
                    </div>
                    <div className="text-right text-[11px] text-slate-500">
                      <div>
                        Oleh <strong>{h.actorUsername}</strong> ({h.actorRole})
                      </div>
                      <div>{formatDateDDMMYYYY(h.createdAt.slice(0, 10))}</div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </Card>
        )}

        {subMenu === "laporan" && (
          <KemubalighanReportsTab store={store} actor={actor} filter={filter} />
        )}

        {subMenu === "ruang_belajar" && <RuangBelajarContainer userRole={userRole} />}
      </KemubalighanErrorBoundary>
    </div>
  );
}
