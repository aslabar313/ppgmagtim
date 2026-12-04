import React, { useCallback, useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx";
import { getKelompok, Kelompok } from "@/lib/mockData";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Wallet,
  Coins,
  Plus,
  Save,
  RefreshCw,
  ShieldCheck,
  Lock,
  AlertTriangle,
  BarChart3,
  ArrowRightLeft,
  Edit,
  Download,
  Eye,
  EyeOff,
  Home,
} from "lucide-react";
import { toast } from "sonner";
import { getJakartaDateParts, getJakartaTodayIso } from "@/lib/jamaah/ageAndPeriod";
import { fetchJamaahSnapshotFromServer } from "@/lib/jamaah/actorClient";
import { formatDesaDisplayName, formatKelompokDisplayName } from "@/lib/jamaah/displayFormat";
import { getJamaahStore, sortDesasByConfig, sortKelompoksByDesaConfig } from "@/lib/jamaah/jamaahService";
import {
  canActorOperateKelompok,
  createEmptyDanaBulanan,
  formatRupiah,
  getPendanaanStore,
  resolveCanonicalSaturdayIso,
} from "@/lib/pendanaan/pendanaanService";
import {
  clientSaveDanaPpg,
  fetchPendanaanSnapshot,
  getBrowserPendanaanActor,
} from "@/lib/pendanaan/pendanaanClient";
import type { DanaPpgMonthlyMap, PendanaanIntegratedStore } from "@/lib/pendanaan/types";
import { SiarInputWorkspace } from "@/components/Pendanaan/SiarInputWorkspace";
import { PenyetoranBendaharaView } from "@/components/Pendanaan/PenyetoranBendaharaView";
import { KasPpgIntegratedView } from "@/components/Pendanaan/KasPpgIntegratedView";
import { PendanaanDashboardReportsView } from "@/components/Pendanaan/PendanaanDashboardReportsView";
import { DatabaseKkPanel } from "@/components/Pendanaan/DatabaseKkPanel";
import { DanaPpgBulananWorkspace } from "@/components/Pendanaan/DanaPpgBulananWorkspace";

interface PendanaanPanelProps {
  userRole: string;
}

export interface DanaPPGRecord {
  id: string;
  kelompokId: string;
  no: number;
  desa: string;
  desaId: string;
  namaKelompok: string;
  bulanan: DanaPpgMonthlyMap;
}

const BULAN_LIST = [
  { key: "januari", label: "Januari" },
  { key: "februari", label: "Februari" },
  { key: "maret", label: "Maret" },
  { key: "april", label: "April" },
  { key: "mei", label: "Mei" },
  { key: "juni", label: "Juni" },
  { key: "juli", label: "Juli" },
  { key: "agustus", label: "Agustus" },
  { key: "september", label: "September" },
  { key: "oktober", label: "Oktober" },
  { key: "november", label: "November" },
  { key: "desember", label: "Desember" },
] as const;

type PendanaanSubTab =
  | "database_kk"
  | "siar_input"
  | "penyetoran"
  | "kas_ppg"
  | "dashboard_laporan"
  | "dana_ppg";

export function PendanaanPanel({ userRole }: PendanaanPanelProps) {
  const isAuthenticatedUser =
    typeof window !== "undefined" && Boolean(localStorage.getItem("sim_tpq_logged_user"));

  const actor = useMemo(() => getBrowserPendanaanActor(userRole), [userRole]);
  const [store, setStore] = useState<PendanaanIntegratedStore>(() => getPendanaanStore());
  const [storeVersion, setStoreVersion] = useState(0);
  const [loadingSync, setLoadingSync] = useState(false);
  const [sqlMigrationWarning, setSqlMigrationWarning] = useState<string | null>(null);

  const [activeSubTab, setActiveSubTab] = useState<PendanaanSubTab>(() =>
    !isAuthenticatedUser || actor.isDanaPpgAdmin
      ? "dana_ppg"
      : actor.isDaerahTreasurer
      ? "penyetoran"
      : "siar_input"
  );

  const defaultPeriodeId = useMemo(() => {
    const targetSat = resolveCanonicalSaturdayIso(getJakartaTodayIso());
    const match = store.periods.find(
      (p) => p.id === `per-${targetSat}` || p.tanggalSabtu === targetSat
    );
    return match?.id || store.periods[0]?.id || `per-${targetSat}`;
  }, [store.periods]);

  const [selectedPeriodeId, setSelectedPeriodeId] = useState<string>(defaultPeriodeId);
  const [selectedKelompokId, setSelectedKelompokId] = useState<string>(
    actor.kelompokId || "ALL"
  );
  const [selectedDesaId, setSelectedDesaId] = useState<string>(actor.desaId || "ALL");

  // Dana PPG Monthly state (preserves legacy tab seamlessly)
  const [kelompokList] = useState<Kelompok[]>(getKelompok());
  const [editingDanaPPG, setEditingDanaPPG] = useState<DanaPPGRecord | null>(null);
  const [quickPPGOpen, setQuickPPGOpen] = useState(false);
  const [quickKelompokId, setQuickKelompokId] = useState(actor.kelompokId || "klp-1");
  const [quickBulan, setQuickBulan] = useState<keyof DanaPpgMonthlyMap>("juli");
  const [quickNominal, setQuickNominal] = useState<number>(0);

  // Singleton Bendahara Daerah Onboarding State (Super Admin only)
  const [bendaharaStatus, setBendaharaStatus] = useState<{
    exists: boolean;
    count: number;
    hasPasswordConfigured?: boolean;
    awaitingContactInfo: boolean;
    accounts: Array<{ username: string; fullName: string; emailMasked: string | null; status: string }>;
  } | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [invitePassword, setInvitePassword] = useState("");
  const [inviteConfirmPassword, setInviteConfirmPassword] = useState("");
  const [showInvitePassword, setShowInvitePassword] = useState(false);
  const [inviting, setInviting] = useState(false);

  const refreshAllFromServer = useCallback(async (force = false) => {
    if (typeof window === "undefined") return;
    if (!localStorage.getItem("sim_tpq_logged_user")) return;
    setLoadingSync(true);
    try {
      await Promise.all([
        fetchJamaahSnapshotFromServer({ force }),
        fetchPendanaanSnapshot({ force }).then((res) => {
          if (res.result) setStore(res.result);
          if (res.sqlMigrationRequired) {
            setSqlMigrationWarning(
              res.warning ||
                "Migrasi SQL Supabase 20261207_siar_siar_kas_integration.sql belum dijalankan."
            );
          } else {
            setSqlMigrationWarning(null);
          }
        }),
      ]);
      setStore(getPendanaanStore());
      setStoreVersion((v) => v + 1);
    } finally {
      setLoadingSync(false);
    }
  }, []);

  useEffect(() => {
    refreshAllFromServer(false);
  }, [refreshAllFromServer, userRole]);

  useEffect(() => {
    if (!actor.isSuperAdmin || typeof window === "undefined") return;
    fetch("/api/bendahara-onboarding", { method: "GET" })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { success?: boolean; status?: typeof bendaharaStatus } | null) => {
        if (json?.success && json.status) setBendaharaStatus(json.status);
      })
      .catch(() => {});
  }, [actor.isSuperAdmin]);

  const handleStoreChanged = useCallback(() => {
    setStore(getPendanaanStore());
    setStoreVersion((v) => v + 1);
  }, []);

  // Build Dana PPG rows cleanly from Wilayah master + persisted store
  const jStore = useMemo(() => getJamaahStore(), [storeVersion]);
  const sortedDesas = useMemo(() => sortDesasByConfig(jStore.desas), [jStore.desas]);
  const sortedKelompoks = useMemo(
    () => sortKelompoksByDesaConfig(jStore.kelompoks, sortedDesas),
    [jStore.kelompoks, sortedDesas]
  );
  const desaMap = useMemo(() => new Map(jStore.desas.map((d) => [d.id, d])), [jStore.desas]);
  const currentYear = getJakartaDateParts().year;

  const danaPpgRows: DanaPPGRecord[] = useMemo(() => {
    const persistedMap = new Map(
      store.danaPpgRecords
        .filter((r) => r.tahun === currentYear)
        .map((r) => [r.kelompokId, r.bulanan])
    );
    const localLegacy =
      typeof window !== "undefined" ? localStorage.getItem("sim_tpq_dana_ppg") : null;
    const legacyParsed: Array<{ id?: string; namaKelompok?: string; bulanan?: DanaPpgMonthlyMap }> =
      localLegacy ? JSON.parse(localLegacy) : [];

    return sortedKelompoks
      .filter((k) => {
        if (actor.isGlobalAdmin || actor.role.toLowerCase() === "viewer") return true;
        if (actor.isDesaAdmin) return k.desaId === actor.desaId;
        return k.id === actor.kelompokId;
      })
      .map((k, idx) => {
        const desa = desaMap.get(k.desaId);
        const fromDb = persistedMap.get(k.id);
        const fromLegacy = legacyParsed.find(
          (l) => l.namaKelompok === k.namaKelompok || l.id === `dppg-${k.id}`
        )?.bulanan;
        return {
          id: `dppg-${k.id}-${currentYear}`,
          kelompokId: k.id,
          no: idx + 1,
          desa: formatDesaDisplayName(desa?.nama || "-"),
          desaId: k.desaId,
          namaKelompok: formatKelompokDisplayName(k.namaKelompok),
          bulanan: fromDb || fromLegacy || createEmptyDanaBulanan(),
        };
      });
  }, [sortedKelompoks, store.danaPpgRecords, currentYear, actor, desaMap, kelompokList]);

  const totalDanaPPGGrand = useMemo(
    () =>
      danaPpgRows.reduce(
        (acc, row) => acc + Object.values(row.bulanan).reduce((a, b) => a + (b || 0), 0),
        0
      ),
    [danaPpgRows]
  );

  const saveDanaPpgRow = async (kelompokId: string, bulanan: DanaPpgMonthlyMap) => {
    const res = await clientSaveDanaPpg({
      kelompokId,
      tahun: currentYear,
      bulanan,
    });
    if (!res.ok) {
      toast.error(res.error || "Gagal menyimpan Dana PPG.");
      return;
    }
    toast.success("Data Dana PPG berhasil disimpan.");
    handleStoreChanged();
  };

  const downloadDanaPPGReport = () => {
    const headers = ["No", "Desa", "Nama Kelompok", ...BULAN_LIST.map((b) => b.label), "Total (Rp)"];
    const rows = danaPpgRows.map((item, idx) => [
      idx + 1,
      item.desa,
      item.namaKelompok,
      ...BULAN_LIST.map((b) => item.bulanan[b.key] || 0),
      Object.values(item.bulanan).reduce((a, b) => a + (b || 0), 0),
    ]);
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
    XLSX.utils.book_append_sheet(wb, ws, "Dana PPG");
    XLSX.writeFile(wb, `Laporan_Dana_PPG_${getJakartaTodayIso()}.xlsx`);
    toast.success("File Excel Laporan Dana PPG berhasil diunduh.");
  };

  // Public unauthenticated preview guard (PortalPublic embeds <PendanaanPanel userRole="Viewer" />)
  if (!isAuthenticatedUser) {
    return (
      <div className="space-y-4 text-left">
        <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-xl font-bold text-slate-800">
              Pendanaan Wilayah PPG Magetan Timur
            </h2>
            <p className="text-xs text-slate-600 mt-1">
              Ringkasan publik agregat Dana PPG kelompok. Silakan login menggunakan akun Pengurus/MT/Admin untuk mengakses pencatatan Siar-Siar berbasis Database Jamaah dan Kas PPG.
            </p>
          </div>
          <Badge className="bg-slate-800 text-white text-xs shrink-0">Mode Publik Terbatas</Badge>
        </div>
        <Card className="bg-white border-slate-200 rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 font-bold uppercase border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 text-center w-12">No</th>
                  <th className="px-4 py-3">Desa</th>
                  <th className="px-4 py-3">Kelompok</th>
                  <th className="px-4 py-3 text-right">Total Akumulasi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {danaPpgRows.map((row, idx) => (
                  <tr key={row.id}>
                    <td className="px-4 py-2.5 text-center text-slate-400 font-bold">{idx + 1}</td>
                    <td className="px-4 py-2.5 font-semibold text-slate-700">{row.desa}</td>
                    <td className="px-4 py-2.5 font-bold text-slate-900">{row.namaKelompok}</td>
                    <td className="px-4 py-2.5 text-right font-mono font-bold text-emerald-700">
                      {formatRupiah(
                        Object.values(row.bulanan).reduce((a, b) => a + (b || 0), 0)
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-5 text-left">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-xl sm:text-2xl font-bold text-slate-800">
              Pendanaan Terintegrasi: Siar-Siar & Kas PPG
            </h2>
            <Badge className="bg-emerald-500/10 text-emerald-700 border border-emerald-500/20 font-semibold rounded-full text-xs">
              Terhubung Database Jamaah
            </Badge>
          </div>
          <p className="text-slate-500 text-xs sm:text-sm mt-1">
            Alur terpadu dari pencatatan MT berbasis ID Jamaah, pengajuan penyetoran, verifikasi Bendahara, hingga buku besar Kas PPG resmi.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loadingSync}
            onClick={() => refreshAllFromServer(true)}
            className="rounded-xl text-xs font-bold gap-1.5"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingSync ? "animate-spin" : ""}`} />
            {loadingSync ? "Sinkronisasi..." : "Muat Ulang Data"}
          </Button>
        </div>
      </div>

      {/* RBAC & SQL Migration Banner */}
      <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
          <span className="font-semibold text-slate-700">
            Aktor: <b>{actor.username}</b> ({actor.role}) • Wilayah: <b>{actor.scope}</b>
            {actor.isMtOperator && " • Hak: Catat Siar-Siar & Ajukan Penyetoran"}
            {actor.isKelompokAdmin && " • Hak: Catat Siar-Siar, Verifikasi Setoran & Kelola Kas Kelompok"}
            {actor.isDaerahTreasurer && " • Hak: Bendahara Daerah — Verifikasi / Tolak Setoran Daerah, Pantau Dana PPG & Unduh Laporan Kas PPG"}
            {actor.isDesaAdmin && " • Hak: Pantau & Ekspor Laporan Seluruh Kelompok Se-Desa"}
            {actor.isGlobalAdmin && " • Hak: Monitoring Daerah & Audit Keuangan"}
          </span>
        </div>
      </div>

      {sqlMigrationWarning && (
        <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-300 text-xs text-amber-900 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <b>Menunggu Eksekusi Migrasi SQL Supabase:</b> {sqlMigrationWarning}. Sementara ini transaksi tersimpan di cache sesi lokal hingga SQL migration diterapkan pada SQL Editor.
          </div>
        </div>
      )}

      {actor.isSuperAdmin && bendaharaStatus && (
        <div className="p-3.5 rounded-2xl bg-indigo-50/70 border border-indigo-200 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <span className="font-bold text-indigo-950 block">
              Akun Khusus Bendahara Daerah (`bendahara_daerah` — Batas Tunggal):{" "}
              {bendaharaStatus.exists ? (
                <Badge className="ml-1 bg-emerald-600 text-white text-[10px]">
                  Aktif ({bendaharaStatus.count}/1) — Username: {bendaharaStatus.accounts[0]?.username || "bendaharadaerah"}
                  {bendaharaStatus.hasPasswordConfigured ? " (Password Siap)" : " (Belum Set Password)"}
                </Badge>
              ) : (
                <Badge className="ml-1 bg-amber-600 text-white text-[10px]">
                  Siap Diaktifkan (0/1) — Username: bendaharadaerah
                </Badge>
              )}
            </span>
            <span className="text-[11px] text-indigo-800 block mt-0.5">
              Login tanpa email memakai username tunggal <b>bendaharadaerah</b> + password khusus ter-hash (bukan password default).
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setInvitePassword("");
              setInviteConfirmPassword("");
              setShowInvitePassword(false);
              setInviteOpen(true);
            }}
            className="rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shrink-0"
          >
            {bendaharaStatus.hasPasswordConfigured
              ? "Ganti Password Bendahara Daerah"
              : "Atur Password Bendahara Daerah"}
          </Button>
        </div>
      )}

      {/* Sub-Navigation */}
      <div className="bg-slate-100 p-1.5 rounded-2xl flex flex-wrap gap-1.5 border border-slate-200/70">
        <button
          type="button"
          onClick={() => setActiveSubTab("database_kk")}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all ${
            activeSubTab === "database_kk"
              ? "bg-indigo-600 text-white shadow-sm"
              : "text-slate-600 hover:bg-slate-200/60"
          }`}
        >
          <Home className="h-4 w-4" /> Database KK
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab("siar_input")}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all ${
            activeSubTab === "siar_input"
              ? "bg-amber-600 text-white shadow-sm"
              : "text-slate-600 hover:bg-slate-200/60"
          }`}
        >
          <Coins className="h-4 w-4" /> 1. Input Siar-Siar (Sabtu)
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab("penyetoran")}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all ${
            activeSubTab === "penyetoran"
              ? "bg-blue-600 text-white shadow-sm"
              : "text-slate-600 hover:bg-slate-200/60"
          }`}
        >
          <ArrowRightLeft className="h-4 w-4" /> 2. Penyetoran ke Bendahara
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab("kas_ppg")}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all ${
            activeSubTab === "kas_ppg"
              ? "bg-emerald-600 text-white shadow-sm"
              : "text-slate-600 hover:bg-slate-200/60"
          }`}
        >
          <Wallet className="h-4 w-4" /> 3. Kas PPG Terintegrasi
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab("dashboard_laporan")}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all ${
            activeSubTab === "dashboard_laporan"
              ? "bg-slate-900 text-white shadow-sm"
              : "text-slate-600 hover:bg-slate-200/60"
          }`}
        >
          <BarChart3 className="h-4 w-4" /> 4. Dashboard & Laporan
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab("dana_ppg")}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all ${
            activeSubTab === "dana_ppg"
              ? "bg-teal-700 text-white shadow-sm"
              : "text-slate-600 hover:bg-slate-200/60"
          }`}
        >
          <Wallet className="h-4 w-4" /> 5. Dana PPG Bulanan
        </button>
      </div>

      {/* Active Tab Content */}
      {activeSubTab === "database_kk" && (
        <DatabaseKkPanel
          store={store}
          actor={actor}
          selectedKelompokId={selectedKelompokId}
          onSelectKelompokId={setSelectedKelompokId}
          onStoreChanged={handleStoreChanged}
        />
      )}

      {activeSubTab === "siar_input" && (
        <SiarInputWorkspace
          store={store}
          actor={actor}
          selectedPeriodeId={selectedPeriodeId}
          onSelectPeriodeId={setSelectedPeriodeId}
          selectedKelompokId={selectedKelompokId}
          onSelectKelompokId={setSelectedKelompokId}
          onStoreChanged={handleStoreChanged}
        />
      )}

      {activeSubTab === "penyetoran" && (
        <PenyetoranBendaharaView
          store={store}
          actor={actor}
          selectedKelompokId={selectedKelompokId}
          selectedPeriodeId={selectedPeriodeId}
          onStoreChanged={handleStoreChanged}
        />
      )}

      {activeSubTab === "kas_ppg" && (
        <KasPpgIntegratedView
          store={store}
          actor={actor}
          selectedKelompokId={selectedKelompokId}
          selectedDesaId={selectedDesaId}
          onStoreChanged={handleStoreChanged}
        />
      )}

      {activeSubTab === "dashboard_laporan" && (
        <PendanaanDashboardReportsView store={store} actor={actor} />
      )}

      {activeSubTab === "dana_ppg" && (
        <div className="space-y-4">
          <DanaPpgBulananWorkspace
            store={store}
            actor={actor}
            selectedKelompokId={selectedKelompokId}
            onSelectKelompokId={setSelectedKelompokId}
            onStoreChanged={handleStoreChanged}
          />
          <Card className="bg-white border-slate-200 shadow-sm rounded-2xl overflow-hidden">
          <CardHeader className="bg-slate-50/80 border-b border-slate-100 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base font-bold text-slate-800">
                Rekap Perolehan Dana PPG Bulanan ({currentYear}) — Total: {formatRupiah(totalDanaPPGGrand)}
              </CardTitle>
              <CardDescription className="text-xs text-slate-500 mt-0.5">
                Pengisian rutin 1x setiap bulan per kelompok.
              </CardDescription>
            </div>
            <div className="flex flex-wrap gap-2">
              {actor.canMutateKas && (
                <Button
                  type="button"
                  onClick={() => setQuickPPGOpen(true)}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl gap-1.5"
                >
                  <Plus className="h-4 w-4" /> Input Dana PPG
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                onClick={downloadDanaPPGReport}
                className="text-xs font-bold rounded-xl gap-1.5"
              >
                <Download className="h-4 w-4 text-emerald-600" /> Unduh Excel
              </Button>
            </div>
          </CardHeader>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left text-slate-700">
              <thead className="bg-slate-100 text-slate-700 font-bold uppercase border-b border-slate-200">
                <tr>
                  <th className="px-3 py-3 text-center w-10">No</th>
                  <th className="px-3 py-3">Desa</th>
                  <th className="px-3 py-3">Kelompok</th>
                  {BULAN_LIST.map((b) => (
                    <th key={b.key} className="px-2.5 py-3 text-right">
                      {b.label.slice(0, 3)}
                    </th>
                  ))}
                  <th className="px-3 py-3 text-right bg-emerald-50 text-emerald-900">Total</th>
                  {!actor.isReadOnly && <th className="px-3 py-3 text-center">Edit</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {danaPpgRows.map((row) => {
                  const totalRow = Object.values(row.bulanan).reduce((a, b) => a + (b || 0), 0);
                  const canEdit = canActorOperateKelompok(actor, row.kelompokId);
                  return (
                    <tr key={row.id} className="hover:bg-slate-50/70">
                      <td className="px-3 py-2.5 text-center text-slate-400 font-bold">{row.no}</td>
                      <td className="px-3 py-2.5 font-semibold">{row.desa}</td>
                      <td className="px-3 py-2.5 font-bold text-slate-900">{row.namaKelompok}</td>
                      {BULAN_LIST.map((b) => (
                        <td key={b.key} className="px-2.5 py-2.5 text-right font-mono">
                          {(row.bulanan[b.key] || 0).toLocaleString("id-ID")}
                        </td>
                      ))}
                      <td className="px-3 py-2.5 text-right font-mono font-bold text-emerald-700 bg-emerald-50/40">
                        {formatRupiah(totalRow)}
                      </td>
                      {!actor.isReadOnly && (
                        <td className="px-3 py-2.5 text-center">
                          {canEdit ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => setEditingDanaPPG({ ...row })}
                              className="h-7 w-7 p-0 text-emerald-600"
                            >
                              <Edit className="h-3.5 w-3.5" />
                            </Button>
                          ) : (
                            <Lock className="h-3.5 w-3.5 text-slate-300 inline" />
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
        </div>
      )}

      {/* Quick Dana PPG Modal */}
      {quickPPGOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl">
            <h3 className="font-bold text-base text-slate-900">Input Cepat Dana PPG Bulanan</h3>
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-700">Kelompok</label>
                <select
                  value={quickKelompokId}
                  disabled={actor.isKelompokAdmin || actor.isMtOperator}
                  onChange={(e) => setQuickKelompokId(e.target.value)}
                  className="w-full h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold"
                >
                  {danaPpgRows.map((r) => (
                    <option key={r.kelompokId} value={r.kelompokId}>
                      {r.namaKelompok}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-700">Bulan</label>
                <select
                  value={quickBulan}
                  onChange={(e) => setQuickBulan(e.target.value as keyof DanaPpgMonthlyMap)}
                  className="w-full h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold"
                >
                  {BULAN_LIST.map((b) => (
                    <option key={b.key} value={b.key}>
                      {b.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-700">Nominal (Rp)</label>
                <Input
                  type="number"
                  min={0}
                  value={quickNominal === 0 ? "" : quickNominal}
                  onChange={(e) => setQuickNominal(Math.max(0, Number(e.target.value) || 0))}
                  className="h-10 rounded-xl font-mono text-sm"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setQuickPPGOpen(false)}
                className="rounded-xl text-xs"
              >
                Batal
              </Button>
              <Button
                type="button"
                onClick={async () => {
                  const row = danaPpgRows.find((r) => r.kelompokId === quickKelompokId);
                  if (!row) return;
                  await saveDanaPpgRow(quickKelompokId, {
                    ...row.bulanan,
                    [quickBulan]: quickNominal,
                  });
                  setQuickPPGOpen(false);
                }}
                className="rounded-xl bg-emerald-600 text-white text-xs font-bold gap-1.5"
              >
                <Save className="h-3.5 w-3.5" /> Simpan
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Full Edit Dana PPG Modal */}
      {editingDanaPPG && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[85dvh] overflow-y-auto p-5 space-y-4 shadow-2xl">
            <h3 className="font-bold text-base text-slate-900">
              Edit Dana PPG — {editingDanaPPG.namaKelompok} ({editingDanaPPG.desa})
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {BULAN_LIST.map((b) => (
                <div key={b.key} className="space-y-1 bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                  <label className="text-xs font-bold text-slate-700">{b.label}</label>
                  <Input
                    type="number"
                    min={0}
                    value={editingDanaPPG.bulanan[b.key] || 0}
                    onChange={(e) =>
                      setEditingDanaPPG({
                        ...editingDanaPPG,
                        bulanan: {
                          ...editingDanaPPG.bulanan,
                          [b.key]: Math.max(0, Number(e.target.value) || 0),
                        },
                      })
                    }
                    className="h-9 rounded-lg font-mono text-xs bg-white"
                  />
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditingDanaPPG(null)}
                className="rounded-xl text-xs"
              >
                Batal
              </Button>
              <Button
                type="button"
                onClick={async () => {
                  await saveDanaPpgRow(editingDanaPPG.kelompokId, editingDanaPPG.bulanan);
                  setEditingDanaPPG(null);
                }}
                className="rounded-xl bg-emerald-600 text-white text-xs font-bold"
              >
                Simpan Perubahan
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Set Password Singleton Bendahara Daerah Modal (Super Admin Only, No Email Needed) */}
      {inviteOpen && actor.isSuperAdmin && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (invitePassword.length < 8) {
                toast.error("Password baru minimal 8 karakter.");
                return;
              }
              if (invitePassword !== inviteConfirmPassword) {
                toast.error("Konfirmasi password tidak cocok.");
                return;
              }
              setInviting(true);
              try {
                const res = await fetch("/api/bendahara-onboarding", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    mode: "SET_USERNAME_PASSWORD",
                    password: invitePassword,
                  }),
                });
                const json = (await res.json().catch(() => ({}))) as {
                  success?: boolean;
                  username?: string;
                  error?: string;
                };
                if (!res.ok || !json.success) {
                  toast.error(json.error || "Gagal menyimpan password Bendahara Daerah.");
                  return;
                }
                toast.success(
                  `Akun tunggal '${json.username || "bendaharadaerah"}' aktif! Silakan login dengan username tersebut.`
                );
                setInviteOpen(false);
                const statusRes = await fetch("/api/bendahara-onboarding").then((r) =>
                  r.ok ? r.json() : null
                );
                if (statusRes?.status) setBendaharaStatus(statusRes.status);
              } finally {
                setInviting(false);
              }
            }}
            className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl"
          >
            <h3 className="font-bold text-base text-slate-900">
              Atur Password Akun Tunggal (`bendaharadaerah`)
            </h3>
            <p className="text-xs text-slate-600">
              Tanpa email: Bendahara Daerah login langsung menggunakan username{" "}
              <b>bendaharadaerah</b> dan password pribadi ini (minimal 8 karakter, bukan password default).
            </p>
            <div className="space-y-2.5">
              <div className="relative">
                <Input
                  type={showInvitePassword ? "text" : "password"}
                  name="bendahara-new-password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  placeholder="Password khusus Bendahara Daerah (min. 8 karakter)"
                  value={invitePassword}
                  onChange={(e) => setInvitePassword(e.target.value)}
                  className="h-10 rounded-xl text-xs pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowInvitePassword((prev) => !prev)}
                  aria-label={showInvitePassword ? "Sembunyikan password" : "Lihat password"}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-1"
                >
                  {showInvitePassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <Input
                type={showInvitePassword ? "text" : "password"}
                name="bendahara-confirm-password"
                autoComplete="new-password"
                required
                minLength={8}
                placeholder="Ulangi password"
                value={inviteConfirmPassword}
                onChange={(e) => setInviteConfirmPassword(e.target.value)}
                className="h-10 rounded-xl text-xs"
              />
              {invitePassword !== invitePassword.trim() && (
                <p className="text-[11px] text-amber-700">
                  Perhatian: password mengandung spasi di awal atau akhir. Klik ikon mata untuk memastikan pengetikan.
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setInviteOpen(false)}
                className="rounded-xl text-xs"
              >
                Batal
              </Button>
              <Button
                type="submit"
                disabled={inviting}
                className="rounded-xl bg-indigo-600 text-white text-xs font-bold"
              >
                {inviting ? "Menyimpan..." : "Simpan Password & Aktifkan"}
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
