import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import {
  Activity,
  BarChart3,
  CalendarPlus,
  CheckCircle2,
  ClipboardCheck,
  TrendingDown,
  TrendingUp,
  UserCheck,
} from "lucide-react";
import { MonitoringMubalighPanel } from "../MonitoringMubalighPanel";
import {
  computeSkorAkhirFromIndicators,
  getIndicatorsForKategori,
  type KemubalighanDashboardStats,
} from "@/lib/kemubalighan/monevAndReportsEngine";
import { kemubalighanClient } from "@/lib/kemubalighan/kemubalighanClient";
import { computeEffectiveMtStatus } from "@/lib/kemubalighan/kemubalighanService";
import type {
  EvaluationStatus,
  KemubalighanActorContext,
  KemubalighanEvaluationRecord,
  KemubalighanMonevKategori,
  KemubalighanStore,
  MsAssignmentRecord,
  MtAssignmentRecord,
} from "@/lib/kemubalighan/types";
import { getJamaahStore } from "@/lib/jamaah/jamaahService";
import { getJakartaTodayIso } from "@/lib/jamaah/ageAndPeriod";
import {
  formatDateDDMMYYYY,
  formatDesaDisplayName,
  formatKelompokDisplayName,
} from "@/lib/jamaah/displayFormat";

interface MonevKemubalighanTabProps {
  userRole: string;
  store: KemubalighanStore;
  actor: KemubalighanActorContext;
  stats: KemubalighanDashboardStats;
  mtList: MtAssignmentRecord[];
  msList: MsAssignmentRecord[];
  evaluations: KemubalighanEvaluationRecord[];
  onStoreUpdated: (next: KemubalighanStore) => void;
}

export function MonevKemubalighanTab({
  userRole,
  store,
  actor,
  stats,
  mtList,
  msList,
  evaluations,
  onStoreUpdated,
}: MonevKemubalighanTabProps) {
  const [section, setSection] = useState<"dashboard" | "monev_mt" | "monev_ms">("dashboard");
  const [mtSubView, setMtSubView] = useState<"instrumen" | "harian_legacy">("instrumen");
  const [busy, setBusy] = useState(false);

  const todayIso = getJakartaTodayIso();
  const jamaahStore = getJamaahStore();
  const profileMap = useMemo(
    () => new Map(store.profiles.map((p) => [p.id, p])),
    [store.profiles]
  );
  const klpMap = useMemo(
    () => new Map(jamaahStore.kelompoks.map((k) => [k.id, k.namaKelompok])),
    [jamaahStore.kelompoks]
  );
  const desaMap = useMemo(
    () => new Map(jamaahStore.desas.map((d) => [d.id, d.nama])),
    [jamaahStore.desas]
  );

  // --- Period Creator (Admin Daerah / Super Admin) ---
  const [showPeriodForm, setShowPeriodForm] = useState(false);
  const currentMonth = Number(todayIso.slice(5, 7));
  const currentYear = Number(todayIso.slice(0, 4));
  const [perBulan, setPerBulan] = useState(currentMonth);
  const [perTahun, setPerTahun] = useState(currentYear);
  const [perStart, setPerStart] = useState(`${currentYear}-${String(currentMonth).padStart(2, "0")}-01`);
  const [perEnd, setPerEnd] = useState(`${currentYear}-${String(currentMonth).padStart(2, "0")}-28`);

  const handleCreatePeriod = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const res = await kemubalighanClient.upsertMonevPeriod({
      bulan: perBulan,
      tahun: perTahun,
      tanggalMulai: perStart,
      tanggalSelesai: perEnd,
      status: "AKTIF",
    });
    setBusy(false);
    if (!res.ok) {
      toast.error(res.error || "Gagal membuat periode MONEV.");
      return;
    }
    if (res.result) onStoreUpdated(res.result);
    toast.success("Periode MONEV Kemubalighan aktif dibuat.");
    setShowPeriodForm(false);
  };

  // --- Structured Evaluation Form State (shared UI parameterized by kategori: MT vs MS) ---
  const [selectedPeriodId, setSelectedPeriodId] = useState(
    stats.activePeriodId || store.monevPeriods[0]?.id || ""
  );
  const [evalAssignmentId, setEvalAssignmentId] = useState("");
  const [evalDate, setEvalDate] = useState(todayIso);
  const [scoresMap, setScoresMap] = useState<Record<string, number>>({});
  const [kendala, setKendala] = useState("");
  const [tindakLanjut, setTindakLanjut] = useState("");
  const [perluTindakLanjut, setPerluTindakLanjut] = useState(false);

  const activeKat: KemubalighanMonevKategori = section === "monev_ms" ? "MS" : "MT";
  const indicatorDefs = getIndicatorsForKategori(activeKat);

  const effectivePeriodId =
    selectedPeriodId || stats.activePeriodId || store.monevPeriods[0]?.id || "";

  const previewScore = useMemo(() => {
    const filled: Record<string, number> = {};
    for (const d of indicatorDefs) {
      filled[d.key] = scoresMap[d.key] ?? 4;
    }
    try {
      return computeSkorAkhirFromIndicators(activeKat, filled);
    } catch {
      return 0;
    }
  }, [indicatorDefs, scoresMap, activeKat]);

  const handleSaveEvaluation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectivePeriodId) {
      toast.error("Buat atau pilih Periode MONEV Kemubalighan terlebih dahulu.");
      return;
    }
    if (!evalAssignmentId) {
      toast.error(`Pilih mubaligh ${activeKat} yang dievaluasi.`);
      return;
    }
    const payloadScores: Record<string, number> = {};
    for (const d of indicatorDefs) {
      payloadScores[d.key] = scoresMap[d.key] ?? 4;
    }

    setBusy(true);
    const res = await kemubalighanClient.recordEvaluation({
      periodeId: effectivePeriodId,
      kategori: activeKat,
      assignmentId: evalAssignmentId,
      tanggalEvaluasi: evalDate,
      indikatorScores: payloadScores,
      kendala: kendala.trim(),
      tindakLanjut: tindakLanjut.trim(),
      perluTindakLanjut,
      statusEvaluasi: perluTindakLanjut || previewScore < 65 ? "PERLU_TINDAK_LANJUT" : "SELESAI",
    });
    setBusy(false);
    if (!res.ok) {
      toast.error(res.error || "Gagal menyimpan hasil evaluasi.");
      return;
    }
    if (res.result) onStoreUpdated(res.result);
    toast.success(`Evaluasi MONEV ${activeKat} tersimpan (Skor: ${previewScore}/100).`);
    setKendala("");
    setTindakLanjut("");
    setPerluTindakLanjut(false);
  };

  const activeMtOptions = useMemo(
    () =>
      mtList.filter((a) => {
        const eff = computeEffectiveMtStatus(a, store, todayIso);
        return eff !== "NONAKTIF" && eff !== "PURNA";
      }),
    [mtList, store, todayIso]
  );

  const activeMsOptions = useMemo(
    () => msList.filter((a) => a.status === "AKTIF"),
    [msList]
  );

  const renderStructuredEvaluationForm = (kategori: KemubalighanMonevKategori) => {
    const defs = getIndicatorsForKategori(kategori);
    const targets = kategori === "MT" ? activeMtOptions : activeMsOptions;

    return (
      <div className="space-y-4">
        <Card className="rounded-2xl border-slate-200">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-black text-slate-900">
              Instrumen Resmi MONEV {kategori} ({defs.length} Indikator Terstandar)
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSaveEvaluation} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Periode MONEV *</label>
                  <select
                    value={effectivePeriodId}
                    onChange={(e) => setSelectedPeriodId(e.target.value)}
                    required
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                  >
                    <option value="">-- Pilih Periode --</option>
                    {store.monevPeriods.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.namaPeriode} ({p.status})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Target Penugasan {kategori} *
                  </label>
                  <select
                    value={evalAssignmentId}
                    onChange={(e) => setEvalAssignmentId(e.target.value)}
                    required
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                  >
                    <option value="">-- Pilih Mubaligh {kategori} --</option>
                    {targets.map((a) => {
                      const prof = profileMap.get(a.mubalighId);
                      const klpId =
                        kategori === "MT"
                          ? (a as MtAssignmentRecord).kelompokId
                          : (a as MsAssignmentRecord).kelompokMengajarId;
                      return (
                        <option key={a.id} value={a.id}>
                          {prof?.namaLengkap || a.id} —{" "}
                          {formatKelompokDisplayName(klpMap.get(klpId) || klpId)}
                        </option>
                      );
                    })}
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Tanggal Evaluasi *</label>
                  <input
                    type="date"
                    value={evalDate}
                    onChange={(e) => setEvalDate(e.target.value)}
                    required
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                  />
                </div>
              </div>

              {/* Distinct MT vs MS Indicators */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {defs.map((ind) => {
                  const val = scoresMap[ind.key] ?? 4;
                  return (
                    <div
                      key={ind.key}
                      className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-slate-800">{ind.label}</div>
                        <div className="text-[11px] text-slate-500">{ind.description}</div>
                      </div>
                      <select
                        value={val}
                        onChange={(e) =>
                          setScoresMap((prev) => ({
                            ...prev,
                            [ind.key]: Number(e.target.value),
                          }))
                        }
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-black text-emerald-700 shrink-0"
                      >
                        <option value={5}>5 - Sangat Baik</option>
                        <option value={4}>4 - Baik</option>
                        <option value={3}>3 - Cukup</option>
                        <option value={2}>2 - Kurang</option>
                        <option value={1}>1 - Perlu Pembinaan</option>
                      </select>
                    </div>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Kendala / Temuan Lapangan
                  </label>
                  <textarea
                    rows={2}
                    value={kendala}
                    onChange={(e) => setKendala(e.target.value)}
                    placeholder="Catat kendala KBM, kedisiplinan, atau kondisi jamaah kelompok..."
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Rencana Tindak Lanjut
                  </label>
                  <textarea
                    rows={2}
                    value={tindakLanjut}
                    onChange={(e) => setTindakLanjut(e.target.value)}
                    placeholder="Saran pembinaan oleh Pengurus Kelompok / Desa / Daerah..."
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                <div className="flex items-center gap-4">
                  <div className="px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 font-black">
                    Pratinjau Skor Akhir: {previewScore} / 100
                  </div>
                  <label className="flex items-center gap-2 font-bold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={perluTindakLanjut}
                      onChange={(e) => setPerluTindakLanjut(e.target.checked)}
                    />
                    Tandai Perlu Tindak Lanjut Daerah/Desa
                  </label>
                </div>
                {actor.canEvaluateMonev && !actor.isReadOnly && (
                  <Button
                    type="submit"
                    disabled={busy}
                    className="bg-emerald-600 hover:bg-emerald-700 font-bold"
                  >
                    <CheckCircle2 className="w-4 h-4 mr-1.5" />
                    Simpan Evaluasi MONEV {kategori}
                  </Button>
                )}
              </div>
            </form>
          </CardContent>
        </Card>

        {/* Saved Evaluations Table for Kategori */}
        <Card className="rounded-2xl border-slate-200 overflow-hidden">
          <div className="p-3 bg-slate-50 border-b border-slate-200 text-xs font-black text-slate-800">
            Riwayat Hasil Evaluasi MONEV {kategori}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-white border-b border-slate-200 text-slate-500 text-[10px] uppercase">
                <tr>
                  <th className="p-3">Tanggal & Periode</th>
                  <th className="p-3">Mubaligh</th>
                  <th className="p-3">Desa / Kelompok</th>
                  <th className="p-3">Skor</th>
                  <th className="p-3">Status & Tindak Lanjut</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {evaluations.filter((ev) => ev.kategori === kategori).length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-6 text-center text-slate-400">
                      Belum ada hasil evaluasi MONEV {kategori} tersimpan pada filter ini.
                    </td>
                  </tr>
                ) : (
                  evaluations
                    .filter((ev) => ev.kategori === kategori)
                    .map((ev) => (
                      <tr key={ev.id}>
                        <td className="p-3">
                          <div className="font-bold">{formatDateDDMMYYYY(ev.tanggalEvaluasi)}</div>
                          <div className="text-[11px] text-slate-500">{ev.evaluatorUsername}</div>
                        </td>
                        <td className="p-3 font-bold text-slate-900">
                          {profileMap.get(ev.mubalighId)?.namaLengkap || ev.mubalighId}
                        </td>
                        <td className="p-3">
                          {formatDesaDisplayName(desaMap.get(ev.desaId) || ev.desaId)} /{" "}
                          {formatKelompokDisplayName(klpMap.get(ev.kelompokId) || ev.kelompokId)}
                        </td>
                        <td className="p-3 font-black text-emerald-700">{ev.skorAkhir}</td>
                        <td className="p-3">
                          <Badge
                            className={
                              ev.statusEvaluasi === "PERLU_TINDAK_LANJUT"
                                ? "bg-rose-100 text-rose-800"
                                : "bg-emerald-100 text-emerald-800"
                            }
                          >
                            {ev.statusEvaluasi.replace(/_/g, " ")}
                          </Badge>
                          {ev.kendala && (
                            <div className="text-[11px] text-slate-600 mt-1">Kendala: {ev.kendala}</div>
                          )}
                        </td>
                      </tr>
                    ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Sub-tabs inside MONEV Kemubalighan (strictly 1 unified center: Gabungan, MONEV MT, MONEV MS) */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-white p-3 rounded-2xl border border-slate-200 shadow-xs">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setSection("dashboard")}
            className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 cursor-pointer ${
              section === "dashboard"
                ? "bg-slate-900 text-white"
                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            Dashboard Gabungan MONEV
          </button>
          <button
            type="button"
            onClick={() => {
              setSection("monev_mt");
              setEvalAssignmentId("");
            }}
            className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 cursor-pointer ${
              section === "monev_mt"
                ? "bg-emerald-600 text-white"
                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
            }`}
          >
            <ClipboardCheck className="w-3.5 h-3.5" />
            MONEV MT (Terintegrasi Existing)
          </button>
          <button
            type="button"
            onClick={() => {
              setSection("monev_ms");
              setEvalAssignmentId("");
            }}
            className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 cursor-pointer ${
              section === "monev_ms"
                ? "bg-teal-600 text-white"
                : "bg-slate-100 text-slate-700 hover:bg-slate-200"
            }`}
          >
            <UserCheck className="w-3.5 h-3.5" />
            MONEV MS
          </button>
        </div>

        {(actor.isSuperAdmin || actor.isAdminDaerah) && !actor.isReadOnly && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setShowPeriodForm((v) => !v)}
            className="rounded-xl text-xs font-bold gap-1.5"
          >
            <CalendarPlus className="w-3.5 h-3.5" />
            Kelola Periode MONEV
          </Button>
        )}
      </div>

      {showPeriodForm && (
        <Card className="rounded-2xl border-emerald-200 bg-emerald-50/40">
          <CardContent className="pt-4">
            <form onSubmit={handleCreatePeriod} className="grid grid-cols-1 md:grid-cols-5 gap-3 text-xs items-end">
              <div>
                <label className="block font-bold mb-1">Bulan</label>
                <input
                  type="number"
                  min={1}
                  max={12}
                  value={perBulan}
                  onChange={(e) => setPerBulan(Number(e.target.value))}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">Tahun</label>
                <input
                  type="number"
                  min={2024}
                  max={2100}
                  value={perTahun}
                  onChange={(e) => setPerTahun(Number(e.target.value))}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">Tanggal Mulai</label>
                <input
                  type="date"
                  value={perStart}
                  onChange={(e) => setPerStart(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">Tanggal Selesai</label>
                <input
                  type="date"
                  value={perEnd}
                  onChange={(e) => setPerEnd(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              <Button type="submit" disabled={busy} className="bg-emerald-600 hover:bg-emerald-700">
                Buka / Perbarui Periode
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      {section === "dashboard" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <Card className="rounded-2xl border-emerald-200 bg-emerald-50/50 p-4">
              <div className="text-[11px] font-bold text-emerald-700 uppercase">Capaian MONEV MT</div>
              <div className="text-2xl font-black text-emerald-950 mt-1">
                {stats.mtPersenEvaluasi}%
              </div>
              <div className="text-xs text-emerald-800 mt-1">
                {stats.mtSudahDievaluasiCount} / {stats.mtTargetEvaluasiCount} MT dievaluasi • Rata-rata skor{" "}
                <strong>{stats.mtRataSkor}</strong>
              </div>
            </Card>
            <Card className="rounded-2xl border-teal-200 bg-teal-50/50 p-4">
              <div className="text-[11px] font-bold text-teal-700 uppercase">Capaian MONEV MS</div>
              <div className="text-2xl font-black text-teal-950 mt-1">
                {stats.msPersenEvaluasi}%
              </div>
              <div className="text-xs text-teal-800 mt-1">
                {stats.msSudahDievaluasiCount} / {stats.msTargetEvaluasiCount} MS dievaluasi • Rata-rata skor{" "}
                <strong>{stats.msRataSkor}</strong>
              </div>
            </Card>
            <Card className="rounded-2xl border-slate-200 bg-white p-4">
              <div className="text-[11px] font-bold text-slate-500 uppercase">Gabungan MT + MS</div>
              <div className="text-2xl font-black text-slate-900 mt-1 flex items-center gap-2">
                {stats.combinedPersenEvaluasi}%
                {stats.trendDeltaPersen !== null && (
                  <Badge
                    variant="outline"
                    className={
                      stats.trendDeltaPersen >= 0
                        ? "text-emerald-700 border-emerald-300"
                        : "text-rose-700 border-rose-300"
                    }
                  >
                    {stats.trendDeltaPersen >= 0 ? (
                      <TrendingUp className="w-3 h-3 mr-1" />
                    ) : (
                      <TrendingDown className="w-3 h-3 mr-1" />
                    )}
                    {stats.trendDeltaPersen >= 0 ? `+${stats.trendDeltaPersen}%` : `${stats.trendDeltaPersen}%`}
                  </Badge>
                )}
              </div>
              <div className="text-xs text-slate-600 mt-1">
                Periode aktif: <strong>{stats.activePeriodName}</strong>
              </div>
            </Card>
            <Card className="rounded-2xl border-rose-200 bg-rose-50/50 p-4">
              <div className="text-[11px] font-bold text-rose-700 uppercase">Perlu Perhatian & Tindak Lanjut</div>
              <div className="text-2xl font-black text-rose-950 mt-1">
                {stats.perluTindakLanjutCount}
              </div>
              <div className="text-xs text-rose-800 mt-1">
                Perlu perhatian: <strong>{stats.perluPerhatianCount}</strong> laporan
              </div>
            </Card>
          </div>
        </div>
      )}

      {section === "monev_mt" && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setMtSubView("instrumen")}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${
                mtSubView === "instrumen"
                  ? "bg-emerald-600 text-white"
                  : "bg-white border border-slate-200 text-slate-700"
              }`}
            >
              A. Instrumen MONEV MT Periode ({store.evaluations.filter((e) => e.kategori === "MT").length})
            </button>
            <button
              type="button"
              onClick={() => setMtSubView("harian_legacy")}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer ${
                mtSubView === "harian_legacy"
                  ? "bg-emerald-600 text-white"
                  : "bg-white border border-slate-200 text-slate-700"
              }`}
            >
              <Activity className="w-3.5 h-3.5" />
              B. Monitoring Harian MT (Integrasi Data MONEV MT Existing)
            </button>
          </div>

          {mtSubView === "instrumen" ? (
            renderStructuredEvaluationForm("MT")
          ) : (
            <div className="space-y-3">
              <div className="rounded-2xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs text-emerald-900">
                <strong>Integrasi Struktural MONEV MT:</strong> Seluruh data aktivitas harian, catatan evaluasi, chart, dan riwayat MONEV MT sebelumnya telah dipindahkan dan dipusatkan di sini tanpa menghapus data existing.
              </div>
              <MonitoringMubalighPanel userRole={userRole} />
            </div>
          )}
        </div>
      )}

      {section === "monev_ms" && renderStructuredEvaluationForm("MS")}
    </div>
  );
}
