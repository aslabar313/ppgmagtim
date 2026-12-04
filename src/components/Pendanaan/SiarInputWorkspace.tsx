import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  CheckCircle2,
  Coins,
  Search,
  Users,
  UserCheck,
  AlertCircle,
  CalendarDays,
  RotateCcw,
  Save,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { toast } from "sonner";
import { getJakartaTodayIso } from "@/lib/jamaah/ageAndPeriod";
import { formatDateDDMMYYYY, formatKelompokDisplayName } from "@/lib/jamaah/displayFormat";
import { getJamaahStore, sortDesasByConfig, sortKelompoksByDesaConfig } from "@/lib/jamaah/jamaahService";
import {
  canActorOperateKelompok,
  filterPendanaanSnapshot,
  formatRupiah,
  getScopedHouseholds,
  getScopedJamaahDirectory,
  resolveHouseholdSummary,
  resolveLiveJamaahIdentity,
} from "@/lib/pendanaan/pendanaanService";
import {
  clientRecordBatchSiar,
  clientRecordIndividualSiar,
  clientRecordSiarReceiptWithAllocations,
  clientReverseFinance,
  clientSaveVisitStatus,
} from "@/lib/pendanaan/pendanaanClient";
import {
  VISIT_STATUS_LABELS,
  type BatchSiarRowInput,
  type PendanaanActorContext,
  type PendanaanIntegratedStore,
  type VisitStatus,
} from "@/lib/pendanaan/types";

interface SiarInputWorkspaceProps {
  store: PendanaanIntegratedStore;
  actor: PendanaanActorContext;
  selectedPeriodeId: string;
  onSelectPeriodeId: (id: string) => void;
  selectedKelompokId: string;
  onSelectKelompokId: (id: string) => void;
  onStoreChanged: () => void;
}

const PRESET_NOMINALS = [10000, 20000, 50000, 100000];

const DEPOSIT_BADGE_MAP: Record<string, { label: string; cls: string }> = {
  TERKUMPUL_MT: {
    label: "Dipegang MT",
    cls: "bg-amber-50 text-amber-800 border-amber-200",
  },
  DIAJUKAN_SETORAN: {
    label: "Menunggu Verifikasi",
    cls: "bg-blue-50 text-blue-800 border-blue-200",
  },
  DITERIMA_KAS: {
    label: "Masuk Kas PPG",
    cls: "bg-emerald-50 text-emerald-800 border-emerald-200",
  },
  DIBATALKAN: {
    label: "Dibatalkan",
    cls: "bg-slate-100 text-slate-600 border-slate-200",
  },
};

interface BatchDraftRow {
  statusKunjungan: VisitStatus;
  nominal: string;
  keterangan: string;
}

export function SiarInputWorkspace({
  store,
  actor,
  selectedPeriodeId,
  onSelectPeriodeId,
  selectedKelompokId,
  onSelectKelompokId,
  onStoreChanged,
}: SiarInputWorkspaceProps) {
  const [inputMode, setInputMode] = useState<"individual" | "massal">("individual");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedHouseholdId, setSelectedHouseholdId] = useState("");
  const [selectedGenerusId, setSelectedGenerusId] = useState("");
  const [indivNominal, setIndivNominal] = useState<string>("");
  const [indivVisitStatus, setIndivVisitStatus] = useState<VisitStatus>("DIKUNJUNGI_MEMBERI");
  const [indivKeterangan, setIndivKeterangan] = useState("");
  const [useMultiWeekAlloc, setUseMultiWeekAlloc] = useState(false);
  const [multiAllocs, setMultiAllocs] = useState<Array<{ periodeId: string; nominal: string }>>([]);
  const [isSusulan, setIsSusulan] = useState(false);
  const [susulanDate, setSusulanDate] = useState(() => getJakartaTodayIso());
  const [alasanSusulan, setAlasanSusulan] = useState("");
  const [savingIndiv, setSavingIndiv] = useState(false);

  // Batch input state
  const [batchFilterUnvisited, setBatchFilterUnvisited] = useState(false);
  const [batchDrafts, setBatchDrafts] = useState<Record<string, BatchDraftRow>>({});
  const [batchPage, setBatchPage] = useState(1);
  const [batchPageSize, setBatchPageSize] = useState(25);
  const [savingBatch, setSavingBatch] = useState(false);
  const [lastBatchErrors, setLastBatchErrors] = useState<
    Array<{ rowIndex: number; generusId: string; generusName: string; error: string }>
  >([]);

  // Reversal modal state
  const [reversalTargetId, setReversalTargetId] = useState<string | null>(null);
  const [reversalReason, setReversalReason] = useState("");
  const [savingReversal, setSavingReversal] = useState(false);

  const jStore = useMemo(() => getJamaahStore(), []);
  const sortedDesas = useMemo(() => sortDesasByConfig(jStore.desas), [jStore.desas]);
  const sortedKelompoks = useMemo(
    () => sortKelompoksByDesaConfig(jStore.kelompoks, sortedDesas),
    [jStore.kelompoks, sortedDesas]
  );

  const operableKelompoks = useMemo(
    () =>
      sortedKelompoks.filter((k) => {
        if (actor.isSuperAdmin || actor.isGlobalAdmin) return true;
        if (actor.isDesaAdmin) return k.desaId === actor.desaId;
        return k.id === actor.kelompokId;
      }),
    [sortedKelompoks, actor]
  );

  const effectiveKelompokId =
    selectedKelompokId && selectedKelompokId !== "ALL"
      ? selectedKelompokId
      : actor.kelompokId || operableKelompoks[0]?.id || "klp-1";

  const scopedHouseholds = useMemo(
    () =>
      getScopedHouseholds(store, actor, {
        kelompokId: effectiveKelompokId,
        search: searchQuery,
      }),
    [store, actor, effectiveKelompokId, searchQuery]
  );

  const scopedJamaah = useMemo(
    () =>
      getScopedJamaahDirectory(actor, {
        kelompokId: effectiveKelompokId,
        search: searchQuery,
      }),
    [actor, effectiveKelompokId, searchQuery]
  );

  const snapshot = useMemo(
    () =>
      filterPendanaanSnapshot(store, actor, {
        periodeId: selectedPeriodeId,
        kelompokId: effectiveKelompokId,
      }),
    [store, actor, selectedPeriodeId, effectiveKelompokId]
  );

  const visitByGenerusId = useMemo(() => {
    const map = new Map<string, VisitStatus>();
    for (const k of snapshot.scopedKunjungan) {
      if (k.householdId) map.set(k.householdId, k.statusKunjungan);
      if (k.generusId) map.set(k.generusId, k.statusKunjungan);
    }
    return map;
  }, [snapshot.scopedKunjungan]);

  const txInPeriodByGenerusId = useMemo(() => {
    const map = new Map<string, number>();
    for (const tx of snapshot.scopedSiarTransactions) {
      if (tx.householdId) map.set(tx.householdId, (map.get(tx.householdId) || 0) + tx.nominal);
      if (tx.generusId) map.set(tx.generusId, (map.get(tx.generusId) || 0) + tx.nominal);
    }
    return map;
  }, [snapshot.scopedSiarTransactions]);

  const filteredBatchJamaah = useMemo(() => {
    if (!batchFilterUnvisited) return scopedJamaah;
    return scopedJamaah.filter((j) => !visitByGenerusId.has(j.id));
  }, [scopedJamaah, batchFilterUnvisited, visitByGenerusId]);

  const totalBatchPages = Math.max(1, Math.ceil(filteredBatchJamaah.length / batchPageSize));
  const pagedBatchJamaah = useMemo(() => {
    const safePage = Math.min(batchPage, totalBatchPages);
    const start = (safePage - 1) * batchPageSize;
    return filteredBatchJamaah.slice(start, start + batchPageSize);
  }, [filteredBatchJamaah, batchPage, totalBatchPages, batchPageSize]);

  const selectedHouseholdItem = useMemo(
    () => scopedHouseholds.find((h) => h.id === selectedHouseholdId) || null,
    [scopedHouseholds, selectedHouseholdId]
  );

  const selectedJamaahItem = useMemo(
    () => scopedJamaah.find((j) => j.id === selectedGenerusId) || null,
    [scopedJamaah, selectedGenerusId]
  );

  const canOperateCurrentGroup =
    actor.canRecordSiar && canActorOperateKelompok(actor, effectiveKelompokId);

  const handleIndividualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canOperateCurrentGroup) {
      toast.error("Peran atau wilayah Anda hanya memiliki akses lihat untuk kelompok ini.");
      return;
    }
    if (!selectedHouseholdId && !selectedGenerusId) {
      toast.error("Pilih Kartu Keluarga (KK) atau Jamaah terlebih dahulu.");
      return;
    }

    setSavingIndiv(true);
    try {
      if (indivVisitStatus !== "DIKUNJUNGI_MEMBERI") {
        // Record visit status only — NO money entry created
        const res = await clientSaveVisitStatus({
          householdId: selectedHouseholdId || undefined,
          generusId: selectedGenerusId || undefined,
          periodeId: selectedPeriodeId,
          statusKunjungan: indivVisitStatus,
          tanggalKunjungan: isSusulan ? susulanDate : getJakartaTodayIso(),
          catatan: indivKeterangan,
        });
        if (!res.ok) {
          toast.error(res.error || "Gagal menyimpan status kunjungan.");
          return;
        }
        toast.success("Status kunjungan berhasil dicatat (tanpa transaksi uang).");
      } else {
        const nominalNum = Math.round(Number(indivNominal || 0));
        if (!Number.isFinite(nominalNum) || nominalNum <= 0) {
          toast.error("Nominal Siar-Siar harus lebih dari Rp 0.");
          return;
        }
        if (isSusulan && alasanSusulan.trim().length < 3) {
          toast.error("Transaksi susulan wajib menyertakan alasan minimal 3 karakter.");
          return;
        }

        const parsedAllocs = useMultiWeekAlloc
          ? multiAllocs
              .map((a) => ({
                periodeId: a.periodeId,
                nominalAlokasi: Math.round(Number(a.nominal || 0)),
              }))
              .filter((a) => a.periodeId && a.nominalAlokasi > 0)
          : undefined;

        if (useMultiWeekAlloc) {
          const sumAlloc = (parsedAllocs || []).reduce((acc, a) => acc + a.nominalAlokasi, 0);
          if (!parsedAllocs || parsedAllocs.length === 0 || sumAlloc !== nominalNum) {
            toast.error(
              `Total alokasi (${formatRupiah(sumAlloc)}) harus sama persis dengan total penerimaan (${formatRupiah(nominalNum)}).`
            );
            return;
          }
        }

        const targetId = selectedHouseholdId || selectedGenerusId;
        const idempKey = `ind-${selectedPeriodeId}-${targetId}-${
          selectedHouseholdId || useMultiWeekAlloc ? Date.now() : isSusulan ? `sus-${susulanDate}-${Date.now()}` : "reg"
        }-${actor.username}`;

        const res =
          selectedHouseholdId && parsedAllocs && parsedAllocs.length > 0
            ? await clientRecordSiarReceiptWithAllocations({
                householdId: selectedHouseholdId,
                nominal: nominalNum,
                tanggalTransaksi: isSusulan ? susulanDate : getJakartaTodayIso(),
                keterangan: indivKeterangan,
                idempotencyKey: idempKey,
                allocations: parsedAllocs,
              })
            : await clientRecordIndividualSiar({
                householdId: selectedHouseholdId || undefined,
                generusId: selectedGenerusId || undefined,
                periodeId: selectedPeriodeId,
                nominal: nominalNum,
                tanggalTransaksi: isSusulan ? susulanDate : getJakartaTodayIso(),
                keterangan: indivKeterangan,
                isSusulan,
                alasanSusulan: isSusulan ? alasanSusulan : "",
                idempotencyKey: idempKey,
                allowMultipleInPeriod: Boolean(selectedHouseholdId),
                allocations: parsedAllocs,
              });
        if (!res.ok) {
          toast.error(res.error || "Gagal menyimpan transaksi Siar-Siar.");
          return;
        }
        const label =
          selectedHouseholdItem?.namaKepalaLive || selectedJamaahItem?.namaLengkap || "";
        toast.success(
          `Siar-Siar ${label} (${formatRupiah(nominalNum)}) berhasil tersimpan.`
        );
      }

      setIndivNominal("");
      setIndivKeterangan("");
      setAlasanSusulan("");
      setMultiAllocs([]);
      setUseMultiWeekAlloc(false);
      setSelectedHouseholdId("");
      setSelectedGenerusId("");
      onStoreChanged();
    } finally {
      setSavingIndiv(false);
    }
  };

  const handleBatchSubmit = async () => {
    if (!canOperateCurrentGroup) {
      toast.error("Anda tidak memiliki hak input untuk kelompok ini.");
      return;
    }

    const rows: BatchSiarRowInput[] = [];
    scopedJamaah.forEach((j, idx) => {
      const draft = batchDrafts[j.id];
      if (!draft) return;
      const hasNominal = draft.nominal.trim() !== "";
      const parsedNum = hasNominal ? Number(draft.nominal) : undefined;
      const visitChanged = draft.statusKunjungan !== "BELUM_DIKUNJUNGI";
      if (!hasNominal && !visitChanged && !draft.keterangan.trim()) return;

      rows.push({
        rowIndex: idx + 1,
        generusId: j.id,
        statusKunjungan: draft.statusKunjungan,
        nominal: parsedNum,
        keterangan: draft.keterangan,
        idempotencyKey: `batch-${selectedPeriodeId}-${j.id}-${
          hasNominal ? `${parsedNum}` : draft.statusKunjungan
        }-${actor.username}`,
        tanggalTransaksi: getJakartaTodayIso(),
      });
    });

    if (rows.length === 0) {
      toast.error("Isi minimal 1 baris nominal atau status kunjungan sebelum menyimpan.");
      return;
    }

    setSavingBatch(true);
    try {
      const res = await clientRecordBatchSiar({
        periodeId: selectedPeriodeId,
        rows,
      });
      if (!res.ok) {
        toast.error(res.error || "Gagal menyimpan input massal.");
        return;
      }

      const batchOut = res.result as
        | {
            succeededCount?: number;
            failedCount?: number;
            succeededTransactions?: Array<{ householdId?: string | null; generusId?: string | null }>;
            updatedKunjungan?: Array<{ householdId?: string | null; generusId?: string | null }>;
            rowErrors?: Array<{ rowIndex: number; generusId: string; generusName: string; error: string }>;
          }
        | undefined;

      const succeededIds = new Set<string>(
        [
          ...(batchOut?.succeededTransactions || []).map((t) => t.householdId || t.generusId || ""),
          ...(batchOut?.updatedKunjungan || []).map((k) => k.householdId || k.generusId || ""),
        ].filter(Boolean)
      );

      setBatchDrafts((prev) => {
        const next = { ...prev };
        for (const gid of succeededIds) delete next[gid];
        return next;
      });
      setLastBatchErrors(batchOut?.rowErrors || []);

      if ((batchOut?.failedCount || 0) > 0) {
        toast.warning(
          `${batchOut?.succeededCount || 0} baris berhasil disimpan; ${batchOut?.failedCount} baris perlu perbaikan (baris valid tetap tersimpan).`
        );
      } else {
        toast.success(`${batchOut?.succeededCount || rows.length} entri massal berhasil disimpan.`);
      }
      onStoreChanged();
    } finally {
      setSavingBatch(false);
    }
  };

  const handleConfirmReversal = async () => {
    if (!reversalTargetId) return;
    if (reversalReason.trim().length < 3) {
      toast.error("Alasan koreksi/pembatalan wajib minimal 3 karakter.");
      return;
    }
    setSavingReversal(true);
    try {
      const res = await clientReverseFinance({
        targetType: "SIAR_TX",
        targetId: reversalTargetId,
        reason: reversalReason.trim(),
      });
      if (!res.ok) {
        toast.error(res.error || "Gagal membatalkan transaksi.");
        return;
      }
      toast.success("Transaksi Siar-Siar berhasil di-reversal dengan jejak audit.");
      setReversalTargetId(null);
      setReversalReason("");
      onStoreChanged();
    } finally {
      setSavingReversal(false);
    }
  };

  return (
    <div className="space-y-5 text-left">
      {/* Top Control & Sticky Quick Balance Strip */}
      <Card className="border-slate-200 bg-white rounded-2xl shadow-sm">
        <CardContent className="p-4 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-bold text-slate-600 flex items-center gap-1.5">
                <CalendarDays className="h-3.5 w-3.5 text-amber-600" />
                Periode Pengumpulan (Sabtu Mingguan)
              </label>
              <select
                value={selectedPeriodeId}
                onChange={(e) => onSelectPeriodeId(e.target.value)}
                className="w-full h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-800"
              >
                {store.periods.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.namaPeriode} ({p.kodePeriode})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-bold text-slate-600 flex items-center gap-1.5">
                <Users className="h-3.5 w-3.5 text-emerald-600" />
                Kelompok Pencatatan (Sumber: Database Jamaah)
              </label>
              <select
                value={effectiveKelompokId}
                onChange={(e) => {
                  onSelectKelompokId(e.target.value);
                  setSelectedGenerusId("");
                  setBatchPage(1);
                }}
                disabled={actor.isKelompokAdmin || actor.isMtOperator}
                className="w-full h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-800 disabled:opacity-80"
              >
                {operableKelompoks.map((k) => (
                  <option key={k.id} value={k.id}>
                    {formatKelompokDisplayName(k.namaKelompok)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
            <div className="rounded-xl bg-amber-50/80 border border-amber-200 px-3.5 py-2.5">
              <span className="text-[11px] font-bold text-amber-700 uppercase block">
                Terkumpul Periode Ini
              </span>
              <span className="font-display text-lg font-black text-amber-900">
                {formatRupiah(snapshot.indicators.totalPenerimaanSiar)}
              </span>
            </div>
            <div className="rounded-xl bg-blue-50/80 border border-blue-200 px-3.5 py-2.5">
              <span className="text-[11px] font-bold text-blue-700 uppercase block">
                Masih Dipegang MT
              </span>
              <span className="font-display text-lg font-black text-blue-900">
                {formatRupiah(snapshot.indicators.totalDanaDipegangMt)}
              </span>
            </div>
            <div className="rounded-xl bg-emerald-50/80 border border-emerald-200 px-3.5 py-2.5">
              <span className="text-[11px] font-bold text-emerald-700 uppercase block">
                Masuk Kas PPG Resmi
              </span>
              <span className="font-display text-lg font-black text-emerald-900">
                {formatRupiah(snapshot.indicators.totalDanaMasukKasPpg)}
              </span>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Mode Switcher: Individual vs Massal */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="bg-slate-100 p-1 rounded-2xl inline-flex gap-1">
          <button
            type="button"
            onClick={() => setInputMode("individual")}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all ${
              inputMode === "individual"
                ? "bg-white text-emerald-800 shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Input Individual (Cepat Mobile)
          </button>
          <button
            type="button"
            onClick={() => setInputMode("massal")}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all ${
              inputMode === "massal"
                ? "bg-white text-emerald-800 shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Input Massal ({scopedJamaah.length} Jamaah)
          </button>
        </div>

        <div className="text-xs font-semibold text-slate-500">
          Kunjungan Periode Ini:{" "}
          <span className="font-bold text-slate-800">
            {snapshot.indicators.jumlahSudahDikunjungi}/{snapshot.indicators.totalJamaahKelompok} jamaah
          </span>
        </div>
      </div>

      {/* =================================================================== */}
      {/* METHOD A: INPUT INDIVIDUAL                                          */}
      {/* =================================================================== */}
      {inputMode === "individual" && (
        <Card className="border-slate-200 bg-white rounded-2xl shadow-sm">
          <CardHeader className="pb-3 border-b border-slate-100">
            <CardTitle className="text-base font-bold text-slate-800 flex items-center gap-2">
              <Coins className="h-5 w-5 text-amber-600" />
              Pencatatan Individual Siar-Siar (Terhubung ID Jamaah)
            </CardTitle>
          </CardHeader>
          <CardContent className="p-4 sm:p-5">
            {!canOperateCurrentGroup ? (
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 font-semibold">
                Mode Pantau ({actor.role}): Anda hanya dapat meninjau daftar transaksi kelompok ini tanpa mengubah data.
              </div>
            ) : (
              <form onSubmit={handleIndividualSubmit} className="space-y-4">
                <div className="space-y-2">
                  <label className="text-xs font-bold text-slate-700 block">
                    1. Cari & Pilih Kartu Keluarga (KK) {scopedHouseholds.length === 0 ? "/ Jamaah" : ""}
                  </label>
                  <div className="relative">
                    <Search className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
                    <Input
                      placeholder="Ketik nama kepala keluarga / kode KK / nama anggota..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="pl-9 rounded-xl h-10 text-sm"
                    />
                  </div>
                  <div className="max-h-48 overflow-y-auto rounded-xl border border-slate-200 divide-y divide-slate-100 bg-slate-50/40">
                    {scopedHouseholds.map((hh) => {
                      const alreadyNominal = txInPeriodByGenerusId.get(hh.id) || 0;
                      const currentVisit = visitByGenerusId.get(hh.id);
                      const active = selectedHouseholdId === hh.id;
                      return (
                        <button
                          key={hh.id}
                          type="button"
                          onClick={() => {
                            setSelectedHouseholdId(hh.id);
                            setSelectedGenerusId("");
                          }}
                          className={`w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs transition-colors ${
                            active
                              ? "bg-emerald-600 text-white"
                              : "hover:bg-white text-slate-800"
                          }`}
                        >
                          <div className="min-w-0">
                            <span className="font-bold block truncate">
                              KK: {hh.namaKepalaLive} ({hh.memberCount} jiwa)
                            </span>
                            <span
                              className={`text-[11px] block truncate ${
                                active ? "text-emerald-100" : "text-slate-500"
                              }`}
                            >
                              {hh.kodeKk} • Anggota: {hh.memberNames.join(", ")}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {alreadyNominal > 0 ? (
                              <Badge className="bg-emerald-100 text-emerald-800 border-none text-[10px]">
                                {formatRupiah(alreadyNominal)}
                              </Badge>
                            ) : currentVisit ? (
                              <Badge variant="outline" className="text-[10px]">
                                {VISIT_STATUS_LABELS[currentVisit].slice(0, 18)}
                              </Badge>
                            ) : (
                              <span className={`text-[10px] ${active ? "text-emerald-100" : "text-slate-400"}`}>
                                Belum dikunjungi
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                    {scopedHouseholds.length === 0 &&
                      scopedJamaah.slice(0, 60).map((j) => {
                        const alreadyNominal = txInPeriodByGenerusId.get(j.id) || 0;
                        const currentVisit = visitByGenerusId.get(j.id);
                        const active = selectedGenerusId === j.id;
                        return (
                          <button
                            key={j.id}
                            type="button"
                            onClick={() => {
                              setSelectedGenerusId(j.id);
                              setSelectedHouseholdId("");
                            }}
                            className={`w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs transition-colors ${
                              active
                                ? "bg-emerald-600 text-white"
                                : "hover:bg-white text-slate-800"
                            }`}
                          >
                            <div className="min-w-0">
                              <span className="font-bold block truncate">
                                {j.namaLengkap}
                                {j.hasDuplicateName && j.namaOrangTua
                                  ? ` (Ortu: ${j.namaOrangTua})`
                                  : ""}
                              </span>
                              <span
                                className={`text-[11px] block ${
                                  active ? "text-emerald-100" : "text-slate-500"
                                }`}
                              >
                                {j.namaKelompokDisplay} • {j.nisInternal}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              {alreadyNominal > 0 ? (
                                <Badge className="bg-emerald-100 text-emerald-800 border-none text-[10px]">
                                  {formatRupiah(alreadyNominal)}
                                </Badge>
                              ) : currentVisit ? (
                                <Badge variant="outline" className="text-[10px]">
                                  {VISIT_STATUS_LABELS[currentVisit].slice(0, 18)}
                                </Badge>
                              ) : (
                                <span className={`text-[10px] ${active ? "text-emerald-100" : "text-slate-400"}`}>
                                  Belum dikunjungi
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    {scopedHouseholds.length === 0 && scopedJamaah.length === 0 && (
                      <div className="p-4 text-center text-xs text-slate-400">
                        Tidak ada KK / jamaah aktif ditemukan pada pencarian ini.
                      </div>
                    )}
                  </div>
                </div>

                {(selectedHouseholdItem || selectedJamaahItem) && (
                  <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-2">
                    <div className="text-xs">
                      <span className="font-bold text-emerald-900 block">
                        Terpilih:{" "}
                        {selectedHouseholdItem
                          ? `KK ${selectedHouseholdItem.namaKepalaLive} (${selectedHouseholdItem.kodeKk})`
                          : selectedJamaahItem?.namaLengkap}
                      </span>
                      <span className="text-emerald-700 text-[11px]">
                        {selectedHouseholdItem
                          ? `Anggota (${selectedHouseholdItem.memberCount}): ${selectedHouseholdItem.memberNames.join(", ")}`
                          : `ID: ${selectedJamaahItem?.id} • ${selectedJamaahItem?.nisInternal} • ${selectedJamaahItem?.namaKelompokDisplay}`}
                      </span>
                    </div>
                    <UserCheck className="h-5 w-5 text-emerald-600 shrink-0" />
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-bold text-slate-700">2. Status Kunjungan</label>
                    <select
                      value={indivVisitStatus}
                      onChange={(e) => setIndivVisitStatus(e.target.value as VisitStatus)}
                      className="w-full h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-800"
                    >
                      {(Object.keys(VISIT_STATUS_LABELS) as VisitStatus[])
                        .filter((k) => k !== "BELUM_DIKUNJUNGI")
                        .map((k) => (
                          <option key={k} value={k}>
                            {VISIT_STATUS_LABELS[k]}
                          </option>
                        ))}
                    </select>
                  </div>

                  {indivVisitStatus === "DIKUNJUNGI_MEMBERI" && (
                    <div className="space-y-1">
                      <label className="text-xs font-bold text-slate-700">
                        3. Nominal Siar-Siar (Rp)
                      </label>
                      <Input
                        type="number"
                        min={1}
                        step={500}
                        inputMode="numeric"
                        placeholder="Contoh: 50000"
                        value={indivNominal}
                        onChange={(e) => setIndivNominal(e.target.value)}
                        className="h-10 rounded-xl font-mono text-sm font-bold"
                      />
                    </div>
                  )}
                </div>

                {indivVisitStatus === "DIKUNJUNGI_MEMBERI" && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap gap-1.5">
                      {PRESET_NOMINALS.map((amt) => (
                        <button
                          key={amt}
                          type="button"
                          onClick={() => setIndivNominal(String(amt))}
                          className="px-3 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-200 text-xs font-bold text-amber-900"
                        >
                          {formatRupiah(amt)}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        id="multi-alloc-chk"
                        type="checkbox"
                        checked={useMultiWeekAlloc}
                        onChange={(e) => {
                          const on = e.target.checked;
                          setUseMultiWeekAlloc(on);
                          if (on && multiAllocs.length === 0) {
                            setMultiAllocs([
                              { periodeId: selectedPeriodeId, nominal: indivNominal || "" },
                            ]);
                          }
                        }}
                        className="h-4 w-4 rounded border-slate-300"
                      />
                      <label htmlFor="multi-alloc-chk" className="text-xs font-bold text-indigo-800">
                        Bagi Alokasi ke Beberapa Minggu (Receipt & Allocation Terpisah)
                      </label>
                    </div>

                    {useMultiWeekAlloc && (
                      <div className="p-3 rounded-xl bg-indigo-50/70 border border-indigo-200 space-y-2 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-indigo-950">
                            Rincian Alokasi Minggu (Total harus tepat sama dengan Penerimaan)
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              setMultiAllocs((prev) => [
                                ...prev,
                                { periodeId: store.periods[prev.length]?.id || selectedPeriodeId, nominal: "" },
                              ])
                            }
                            className="h-7 text-[11px] rounded-lg"
                          >
                            + Tambah Minggu
                          </Button>
                        </div>
                        {multiAllocs.map((al, idx) => (
                          <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                            <select
                              value={al.periodeId}
                              onChange={(e) =>
                                setMultiAllocs((prev) =>
                                  prev.map((row, i) => (i === idx ? { ...row, periodeId: e.target.value } : row))
                                )
                              }
                              className="col-span-6 h-8 rounded-lg border border-indigo-200 bg-white px-2 text-xs"
                            >
                              {store.periods.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.namaPeriode}
                                </option>
                              ))}
                            </select>
                            <Input
                              type="number"
                              min={1}
                              placeholder="Nominal (Rp)"
                              value={al.nominal}
                              onChange={(e) =>
                                setMultiAllocs((prev) =>
                                  prev.map((row, i) => (i === idx ? { ...row, nominal: e.target.value } : row))
                                )
                              }
                              className="col-span-4 h-8 rounded-lg bg-white font-mono text-xs"
                            />
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => setMultiAllocs((prev) => prev.filter((_, i) => i !== idx))}
                              className="col-span-2 h-8 text-rose-600 text-[11px]"
                            >
                              Hapus
                            </Button>
                          </div>
                        ))}
                        {(() => {
                          const totalTerima = Math.round(Number(indivNominal || 0));
                          const totalAlok = multiAllocs.reduce(
                            (acc, r) => acc + Math.round(Number(r.nominal || 0)),
                            0
                          );
                          const balanced = totalTerima > 0 && totalTerima === totalAlok;
                          return (
                            <div
                              className={`text-[11px] font-bold ${
                                balanced ? "text-emerald-700" : "text-rose-700"
                              }`}
                            >
                              Diterima: {formatRupiah(totalTerima)} | Total Alokasi: {formatRupiah(totalAlok)}{" "}
                              {balanced ? "✓ Seimbang" : "✗ Belum Seimbang"}
                            </div>
                          );
                        })()}
                      </div>
                    )}
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <input
                    id="susulan-chk"
                    type="checkbox"
                    checked={isSusulan}
                    onChange={(e) => setIsSusulan(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300"
                  />
                  <label htmlFor="susulan-chk" className="text-xs font-bold text-slate-700">
                    Catat sebagai Transaksi Susulan (dengan tanggal & alasan)
                  </label>
                </div>

                {isSusulan && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-xl bg-amber-50/70 border border-amber-200">
                    <div className="space-y-1">
                      <label className="text-xs font-bold text-amber-900">Tanggal Susulan</label>
                      <Input
                        type="date"
                        value={susulanDate}
                        onChange={(e) => setSusulanDate(e.target.value)}
                        className="h-9 rounded-xl bg-white text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-bold text-amber-900">
                        Alasan Susulan (Wajib)
                      </label>
                      <Input
                        placeholder="Misal: Sabtu lalu sedang keluar kota"
                        value={alasanSusulan}
                        onChange={(e) => setAlasanSusulan(e.target.value)}
                        className="h-9 rounded-xl bg-white text-xs"
                      />
                    </div>
                  </div>
                )}

                <div className="space-y-1">
                  <label className="text-xs font-bold text-slate-700">Keterangan (Opsional)</label>
                  <Input
                    placeholder="Catatan tambahan kunjungan..."
                    value={indivKeterangan}
                    onChange={(e) => setIndivKeterangan(e.target.value)}
                    className="h-10 rounded-xl text-xs"
                  />
                </div>

                <Button
                  type="submit"
                  disabled={savingIndiv || !selectedGenerusId}
                  className="w-full sm:w-auto h-11 px-6 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs gap-2"
                >
                  <Save className="h-4 w-4" />
                  {savingIndiv
                    ? "Menyimpan..."
                    : indivVisitStatus === "DIKUNJUNGI_MEMBERI"
                    ? "Simpan Transaksi Siar-Siar"
                    : "Simpan Status Kunjungan"}
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      )}

      {/* =================================================================== */}
      {/* METHOD B: INPUT MASSAL (PAGINATED)                                  */}
      {/* =================================================================== */}
      {inputMode === "massal" && (
        <Card className="border-slate-200 bg-white rounded-2xl shadow-sm overflow-hidden">
          <CardHeader className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base font-bold text-slate-800">
                Input Massal Siar-Siar (Daftar Jamaah Kelompok)
              </CardTitle>
              <p className="text-xs text-slate-500 mt-0.5">
                Validasi per baris: baris yang valid tetap disimpan meski ada baris lain gagal validasi.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
                <Input
                  placeholder="Cari nama..."
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setBatchPage(1);
                  }}
                  className="pl-8 h-9 w-48 rounded-xl text-xs"
                />
              </div>
              <Button
                type="button"
                variant={batchFilterUnvisited ? "default" : "outline"}
                size="sm"
                onClick={() => {
                  setBatchFilterUnvisited((v) => !v);
                  setBatchPage(1);
                }}
                className="h-9 rounded-xl text-xs"
              >
                {batchFilterUnvisited ? "Semua Jamaah" : "Belum Dikunjungi Saja"}
              </Button>
              {canOperateCurrentGroup && (
                <Button
                  type="button"
                  disabled={savingBatch}
                  onClick={handleBatchSubmit}
                  className="h-9 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold gap-1.5"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingBatch ? "Menyimpan..." : "Simpan Massal"}
                </Button>
              )}
            </div>
          </CardHeader>

          {lastBatchErrors.length > 0 && (
            <div className="m-4 p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 space-y-1">
              <div className="font-bold flex items-center gap-1.5">
                <AlertCircle className="h-4 w-4 shrink-0" />
                Baris berikut gagal validasi (baris valid lainnya sudah tersimpan):
              </div>
              <ul className="list-disc pl-5 space-y-0.5">
                {lastBatchErrors.map((err, i) => (
                  <li key={i}>
                    <b>{err.generusName}</b>: {err.error}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 font-bold uppercase border-b border-slate-200">
                <tr>
                  <th className="px-3 py-3 w-12 text-center">No</th>
                  <th className="px-3 py-3">Nama Jamaah</th>
                  <th className="px-3 py-3">Status Kunjungan</th>
                  <th className="px-3 py-3 w-40">Nominal (Rp)</th>
                  <th className="px-3 py-3">Keterangan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pagedBatchJamaah.map((j, idx) => {
                  const rowNo = (batchPage - 1) * batchPageSize + idx + 1;
                  const savedVisit = visitByGenerusId.get(j.id) || "BELUM_DIKUNJUNGI";
                  const savedNominal = txInPeriodByGenerusId.get(j.id) || 0;
                  const draft = batchDrafts[j.id] || {
                    statusKunjungan: savedVisit,
                    nominal: "",
                    keterangan: "",
                  };
                  return (
                    <tr key={j.id} className="hover:bg-slate-50/70">
                      <td className="px-3 py-2.5 text-center font-bold text-slate-400">{rowNo}</td>
                      <td className="px-3 py-2.5">
                        <span className="font-bold text-slate-900 block">
                          {j.namaLengkap}
                          {j.hasDuplicateName && j.namaOrangTua ? ` (${j.namaOrangTua})` : ""}
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {j.nisInternal}
                          {savedNominal > 0 && (
                            <span className="ml-2 text-emerald-700 font-bold">
                              • Tercatat: {formatRupiah(savedNominal)}
                            </span>
                          )}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <select
                          disabled={!canOperateCurrentGroup}
                          value={draft.statusKunjungan}
                          onChange={(e) => {
                            const nextStatus = e.target.value as VisitStatus;
                            setBatchDrafts((prev) => ({
                              ...prev,
                              [j.id]: { ...draft, statusKunjungan: nextStatus },
                            }));
                          }}
                          className="h-9 rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-800 max-w-[200px]"
                        >
                          {(Object.keys(VISIT_STATUS_LABELS) as VisitStatus[]).map((st) => (
                            <option key={st} value={st}>
                              {VISIT_STATUS_LABELS[st]}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-3 py-2.5">
                        <Input
                          type="number"
                          disabled={!canOperateCurrentGroup}
                          inputMode="numeric"
                          placeholder={savedNominal > 0 ? "Lunas periode ini" : "0"}
                          value={draft.nominal}
                          onChange={(e) => {
                            const val = e.target.value;
                            setBatchDrafts((prev) => ({
                              ...prev,
                              [j.id]: {
                                ...draft,
                                nominal: val,
                                statusKunjungan:
                                  Number(val) > 0 ? "DIKUNJUNGI_MEMBERI" : draft.statusKunjungan,
                              },
                            }));
                          }}
                          className="h-9 rounded-lg font-mono text-xs"
                        />
                      </td>
                      <td className="px-3 py-2.5">
                        <Input
                          disabled={!canOperateCurrentGroup}
                          placeholder="Catatan..."
                          value={draft.keterangan}
                          onChange={(e) =>
                            setBatchDrafts((prev) => ({
                              ...prev,
                              [j.id]: { ...draft, keterangan: e.target.value },
                            }))
                          }
                          className="h-9 rounded-lg text-xs"
                        />
                      </td>
                    </tr>
                  );
                })}
                {pagedBatchJamaah.length === 0 && (
                  <tr>
                    <td colSpan={5} className="text-center py-8 text-slate-400 font-semibold">
                      Tidak ada daftar jamaah pada filter ini.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="p-3 bg-slate-50 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-slate-600 font-semibold">
              Menampilkan {pagedBatchJamaah.length} dari {filteredBatchJamaah.length} jamaah
            </span>
            <div className="flex items-center gap-2">
              <select
                value={batchPageSize}
                onChange={(e) => {
                  setBatchPageSize(Number(e.target.value));
                  setBatchPage(1);
                }}
                className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold"
              >
                <option value={25}>25 / hal</option>
                <option value={50}>50 / hal</option>
                <option value={100}>100 / hal</option>
              </select>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={batchPage <= 1}
                onClick={() => setBatchPage((p) => Math.max(1, p - 1))}
                className="h-8 px-2"
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span className="font-bold">
                {batchPage} / {totalBatchPages}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={batchPage >= totalBatchPages}
                onClick={() => setBatchPage((p) => Math.min(totalBatchPages, p + 1))}
                className="h-8 px-2"
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* =================================================================== */}
      {/* RECENT TRANSACTIONS IN SELECTED PERIOD                              */}
      {/* =================================================================== */}
      <Card className="border-slate-200 bg-white rounded-2xl shadow-sm overflow-hidden">
        <CardHeader className="p-4 border-b border-slate-100 flex flex-row items-center justify-between">
          <CardTitle className="text-sm font-bold text-slate-800 flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            Daftar Transaksi Siar-Siar Periode Terpilih ({snapshot.scopedSiarTransactions.length})
          </CardTitle>
        </CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 text-slate-500 font-bold uppercase border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">Tanggal</th>
                <th className="px-4 py-3">Jamaah (ID Terhubung)</th>
                <th className="px-4 py-3">MT Pencatat</th>
                <th className="px-4 py-3 text-right">Nominal</th>
                <th className="px-4 py-3">Status Dana</th>
                {canOperateCurrentGroup && <th className="px-4 py-3 text-right">Koreksi</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {snapshot.scopedSiarTransactions.slice(0, 100).map((tx) => {
                const hh = tx.householdId ? resolveHouseholdSummary(store, tx.householdId) : null;
                const live = tx.generusId ? resolveLiveJamaahIdentity(tx.generusId) : null;
                const displayTitle = hh ? `${hh.namaKepalaLive} (KK)` : live?.namaLengkap || tx.id;
                const displaySub = hh
                  ? `${hh.kodeKk} • ${hh.memberCount} anggota`
                  : live?.nisInternal || "-";
                const badge = DEPOSIT_BADGE_MAP[tx.depositStatus] || DEPOSIT_BADGE_MAP.TERKUMPUL_MT;
                return (
                  <tr key={tx.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono text-slate-500">
                      {formatDateDDMMYYYY(tx.tanggalTransaksi)}
                      {tx.isSusulan && (
                        <Badge className="ml-1.5 bg-purple-50 text-purple-700 border-purple-200 text-[9px]">
                          Susulan
                        </Badge>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className="font-bold text-slate-900 block">
                        {displayTitle}
                        {!hh && live && live.statusJamaah !== "Aktif" && (
                          <span className="ml-1.5 text-[10px] text-amber-700">
                            [{live.statusJamaah}]
                          </span>
                        )}
                      </span>
                      <span className="text-[11px] text-slate-400">{displaySub}</span>
                    </td>
                    <td className="px-4 py-2.5 font-semibold text-slate-700">{tx.mtUsername}</td>
                    <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900">
                      {formatRupiah(tx.nominal)}
                    </td>
                    <td className="px-4 py-2.5">
                      <Badge variant="outline" className={`text-[10px] font-bold ${badge.cls}`}>
                        {badge.label}
                      </Badge>
                    </td>
                    {canOperateCurrentGroup && (
                      <td className="px-4 py-2.5 text-right">
                        {tx.depositStatus === "TERKUMPUL_MT" ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setReversalTargetId(tx.id);
                              setReversalReason("");
                            }}
                            className="h-7 px-2 text-rose-600 hover:bg-rose-50 text-[11px]"
                          >
                            <RotateCcw className="h-3.5 w-3.5 mr-1" /> Batalkan
                          </Button>
                        ) : (
                          <span className="text-[10px] text-slate-400">Terkunci</span>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
              {snapshot.scopedSiarTransactions.length === 0 && (
                <tr>
                  <td colSpan={6} className="text-center py-8 text-slate-400 font-semibold">
                    Belum ada transaksi Siar-Siar pada periode & kelompok ini.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Reversal Modal */}
      {reversalTargetId && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Pembatalan Transaksi Siar-Siar"
            className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-xl"
          >
            <h3 className="font-bold text-base text-slate-900">
              Konfirmasi Reversal Transaksi Siar-Siar
            </h3>
            <p className="text-xs text-slate-600">
              Transaksi tidak dihapus permanen; status akan diubah menjadi Reversed dengan jejak audit lengkap.
            </p>
            <Input
              placeholder="Wajib isi alasan pembatalan / koreksi..."
              value={reversalReason}
              onChange={(e) => setReversalReason(e.target.value)}
              className="rounded-xl text-xs"
            />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setReversalTargetId(null)}
                className="rounded-xl text-xs"
              >
                Tutup
              </Button>
              <Button
                type="button"
                disabled={savingReversal}
                onClick={handleConfirmReversal}
                className="rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold"
              >
                {savingReversal ? "Memproses..." : "Konfirmasi Reversal"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
