import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  ArrowRightLeft,
  CheckCircle2,
  Coins,
  ShieldCheck,
  Wallet,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { getJakartaTodayIso } from "@/lib/jamaah/ageAndPeriod";
import {
  formatDateDDMMYYYY,
  formatDesaDisplayName,
  formatKelompokDisplayName,
} from "@/lib/jamaah/displayFormat";
import { getJamaahStore } from "@/lib/jamaah/jamaahService";
import {
  canActorVerifyKelompokSetoran,
  canActorOperateKelompok,
  filterPendanaanSnapshot,
  formatRupiah,
  resolveHouseholdSummary,
  resolveLiveJamaahIdentity,
} from "@/lib/pendanaan/pendanaanService";
import {
  clientCreateSetoran,
  clientRejectSetoran,
  clientVerifySetoran,
} from "@/lib/pendanaan/pendanaanClient";
import type {
  PendanaanActorContext,
  PendanaanIntegratedStore,
  SiarSetoranRecord,
} from "@/lib/pendanaan/types";

interface PenyetoranBendaharaViewProps {
  store: PendanaanIntegratedStore;
  actor: PendanaanActorContext;
  selectedKelompokId: string;
  selectedPeriodeId: string;
  onStoreChanged: () => void;
}

const SETORAN_BADGE: Record<string, { label: string; cls: string }> = {
  DIAJUKAN: {
    label: "Menunggu Verifikasi Bendahara",
    cls: "bg-blue-50 text-blue-800 border-blue-200",
  },
  DIVERIFIKASI: {
    label: "Terverifikasi & Masuk Kas PPG",
    cls: "bg-emerald-50 text-emerald-800 border-emerald-200",
  },
  DITOLAK: {
    label: "Ditolak Bendahara",
    cls: "bg-rose-50 text-rose-700 border-rose-200",
  },
  PERLU_KOREKSI: {
    label: "Perlu Koreksi MT",
    cls: "bg-amber-50 text-amber-800 border-amber-300",
  },
  DIBATALKAN: {
    label: "Dibatalkan",
    cls: "bg-slate-100 text-slate-600 border-slate-200",
  },
};

export function PenyetoranBendaharaView({
  store,
  actor,
  selectedKelompokId,
  selectedPeriodeId,
  onStoreChanged,
}: PenyetoranBendaharaViewProps) {
  const [selectedTxIds, setSelectedTxIds] = useState<string[]>([]);
  const [selectedDanaTxIds, setSelectedDanaTxIds] = useState<string[]>([]);
  const [catatanMt, setCatatanMt] = useState("");
  const [submittingSetoran, setSubmittingSetoran] = useState(false);

  // Bendahara Verification Modal
  const [verifyingSetoran, setVerifyingSetoran] = useState<SiarSetoranRecord | null>(null);
  const [nominalFisikInput, setNominalFisikInput] = useState<string>("");
  const [alasanSelisih, setAlasanSelisih] = useState("");
  const [catatanBendahara, setCatatanBendahara] = useState("");
  const [savingVerify, setSavingVerify] = useState(false);

  // Reject / Cancel Modal
  const [rejectingSetoran, setRejectingSetoran] = useState<SiarSetoranRecord | null>(null);
  const [rejectStatus, setRejectStatus] = useState<"DITOLAK" | "PERLU_KOREKSI">("DITOLAK");
  const [rejectReason, setRejectReason] = useState("");
  const [savingReject, setSavingReject] = useState(false);

  const jStore = useMemo(() => getJamaahStore(), []);
  const klpMap = useMemo(() => new Map(jStore.kelompoks.map((k) => [k.id, k])), [jStore.kelompoks]);
  const desaMap = useMemo(() => new Map(jStore.desas.map((d) => [d.id, d])), [jStore.desas]);

  const effectiveKelompokId =
    selectedKelompokId && selectedKelompokId !== "ALL"
      ? selectedKelompokId
      : actor.kelompokId || "klp-1";

  // Show all pending / deposited state across periods for the selected group
  const groupSnap = useMemo(
    () =>
      filterPendanaanSnapshot(store, actor, {
        kelompokId: selectedKelompokId === "ALL" ? undefined : selectedKelompokId,
      }),
    [store, actor, selectedKelompokId]
  );

  const unsubmittedTxs = useMemo(
    () =>
      groupSnap.scopedSiarTransactions.filter(
        (tx) =>
          tx.depositStatus === "TERKUMPUL_MT" &&
          (selectedKelompokId === "ALL" ? true : tx.kelompokId === effectiveKelompokId)
      ),
    [groupSnap.scopedSiarTransactions, selectedKelompokId, effectiveKelompokId]
  );

  const unsubmittedDanaTxs = useMemo(
    () =>
      groupSnap.scopedDanaPpgTransactions.filter(
        (tx) =>
          tx.depositStatus === "TERKUMPUL_MT" &&
          (selectedKelompokId === "ALL" ? true : tx.kelompokId === effectiveKelompokId)
      ),
    [groupSnap.scopedDanaPpgTransactions, selectedKelompokId, effectiveKelompokId]
  );

  const selectedNominalSum = useMemo(
    () =>
      unsubmittedTxs
        .filter((tx) => selectedTxIds.includes(tx.id))
        .reduce((acc, tx) => acc + tx.nominal, 0) +
      unsubmittedDanaTxs
        .filter((tx) => selectedDanaTxIds.includes(tx.id))
        .reduce((acc, tx) => acc + tx.nominal, 0),
    [unsubmittedTxs, selectedTxIds, unsubmittedDanaTxs, selectedDanaTxIds]
  );

  const toggleAllUnsubmitted = () => {
    const allSelected =
      selectedTxIds.length === unsubmittedTxs.length &&
      selectedDanaTxIds.length === unsubmittedDanaTxs.length;
    if (allSelected) {
      setSelectedTxIds([]);
      setSelectedDanaTxIds([]);
    } else {
      setSelectedTxIds(unsubmittedTxs.map((t) => t.id));
      setSelectedDanaTxIds(unsubmittedDanaTxs.map((t) => t.id));
    }
  };

  const handleSubmitSetoran = async () => {
    if (selectedTxIds.length === 0 && selectedDanaTxIds.length === 0) {
      toast.error("Pilih minimal 1 transaksi Siar-Siar atau Dana PPG yang masih dipegang MT.");
      return;
    }
    const firstSiar = unsubmittedTxs.find((t) => selectedTxIds.includes(t.id));
    const firstDana = unsubmittedDanaTxs.find((t) => selectedDanaTxIds.includes(t.id));
    const targetKlp = firstSiar?.kelompokId || firstDana?.kelompokId || effectiveKelompokId;
    if (!canActorOperateKelompok(actor, targetKlp)) {
      toast.error("Kelompok pengajuan penyetoran di luar kewenangan Anda.");
      return;
    }

    setSubmittingSetoran(true);
    try {
      const allIds = [...selectedTxIds, ...selectedDanaTxIds].sort().join(",");
      const idemp = `str-${targetKlp}-${allIds}`;
      const res = await clientCreateSetoran({
        kelompokId: targetKlp,
        periodeId: selectedPeriodeId !== "ALL" ? selectedPeriodeId : firstSiar?.periodeId || null,
        danaPeriodeId: firstDana?.danaPeriodeId || null,
        transactionIds: selectedTxIds,
        danaTransactionIds: selectedDanaTxIds,
        catatanMt,
        tanggalPengajuan: getJakartaTodayIso(),
        idempotencyKey: idemp,
      });
      if (!res.ok) {
        toast.error(res.error || "Gagal mengajukan penyetoran.");
        return;
      }
      toast.success(
        `Pengajuan penyetoran ${formatRupiah(selectedNominalSum)} berhasil dikirim ke Bendahara.`
      );
      setSelectedTxIds([]);
      setSelectedDanaTxIds([]);
      setCatatanMt("");
      onStoreChanged();
    } finally {
      setSubmittingSetoran(false);
    }
  };

  const openVerifyModal = (s: SiarSetoranRecord) => {
    setVerifyingSetoran(s);
    setNominalFisikInput(String(s.nominalSistem));
    setAlasanSelisih("");
    setCatatanBendahara("");
  };

  const handleConfirmVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifyingSetoran) return;
    const fisikNum = Math.round(Number(nominalFisikInput || 0));
    if (!Number.isFinite(fisikNum) || fisikNum <= 0) {
      toast.error("Nominal fisik diterima harus lebih dari Rp 0.");
      return;
    }
    const diff = fisikNum - verifyingSetoran.nominalSistem;
    if (diff !== 0 && alasanSelisih.trim().length < 3) {
      toast.error("Nominal fisik berbeda dengan catatan aplikasi! Wajib isi alasan selisih.");
      return;
    }

    setSavingVerify(true);
    try {
      const res = await clientVerifySetoran({
        setoranId: verifyingSetoran.id,
        nominalFisik: fisikNum,
        alasanSelisih: alasanSelisih.trim(),
        catatanBendahara: catatanBendahara.trim(),
      });
      if (!res.ok) {
        toast.error(res.error || "Gagal memverifikasi setoran.");
        return;
      }
      toast.success(
        `Penyetoran ${verifyingSetoran.kodeSetoran} terverifikasi! Otomatis masuk Pemasukan Kas PPG (${formatRupiah(
          fisikNum
        )}).`
      );
      setVerifyingSetoran(null);
      onStoreChanged();
    } finally {
      setSavingVerify(false);
    }
  };

  const handleConfirmReject = async () => {
    if (!rejectingSetoran) return;
    if (rejectReason.trim().length < 3) {
      toast.error("Alasan penolakan/pembatalan wajib minimal 3 karakter.");
      return;
    }
    setSavingReject(true);
    try {
      const res = await clientRejectSetoran({
        setoranId: rejectingSetoran.id,
        reason: rejectReason.trim(),
        targetStatus: rejectStatus,
      });
      if (!res.ok) {
        toast.error(res.error || "Gagal menolak setoran.");
        return;
      }
      toast.success(
        "Pengajuan penyetoran dibatalkan; transaksi dikembalikan ke status Dipegang MT."
      );
      setRejectingSetoran(null);
      setRejectReason("");
      onStoreChanged();
    } finally {
      setSavingReject(false);
    }
  };

  const liveSelisih = verifyingSetoran
    ? Math.round(Number(nominalFisikInput || 0)) - verifyingSetoran.nominalSistem
    : 0;

  return (
    <div className="space-y-5 text-left">
      {/* 3-State Separation Banner */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card className="bg-amber-50/70 border-amber-200 rounded-2xl p-4">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-[11px] font-bold uppercase text-amber-800 block">
                1. Dana Terkumpul di MT
              </span>
              <span className="font-display text-xl font-black text-amber-950">
                {formatRupiah(groupSnap.indicators.totalDanaDipegangMt)}
              </span>
              <span className="text-[11px] text-amber-700 block mt-0.5">
                Belum disetorkan — Belum masuk saldo Kas PPG
              </span>
            </div>
            <Coins className="h-7 w-7 text-amber-600 shrink-0" />
          </div>
        </Card>

        <Card className="bg-blue-50/70 border-blue-200 rounded-2xl p-4">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-[11px] font-bold uppercase text-blue-800 block">
                2. Diajukan ke Bendahara
              </span>
              <span className="font-display text-xl font-black text-blue-950">
                {formatRupiah(groupSnap.indicators.totalDanaSudahDisetorkanMenunggu)}
              </span>
              <span className="text-[11px] text-blue-700 block mt-0.5">
                Menunggu konfirmasi fisik Bendahara
              </span>
            </div>
            <ArrowRightLeft className="h-7 w-7 text-blue-600 shrink-0" />
          </div>
        </Card>

        <Card className="bg-emerald-50/70 border-emerald-200 rounded-2xl p-4">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-[11px] font-bold uppercase text-emerald-800 block">
                3. Masuk Kas PPG Resmi
              </span>
              <span className="font-display text-xl font-black text-emerald-950">
                {formatRupiah(groupSnap.indicators.totalDanaMasukKasPpg)}
              </span>
              <span className="text-[11px] text-emerald-700 block mt-0.5">
                Terverifikasi masuk saldo resmi Kas PPG
              </span>
            </div>
            <Wallet className="h-7 w-7 text-emerald-600 shrink-0" />
          </div>
        </Card>
      </div>

      {/* SECTION A: SUBMIT SETORAN BY MT */}
      {actor.canSubmitSetoran && (
        <Card className="border-slate-200 bg-white rounded-2xl shadow-sm overflow-hidden">
          <CardHeader className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base font-bold text-slate-800">
                Ajukan Penyetoran Dana MT ke Bendahara ({unsubmittedTxs.length + unsubmittedDanaTxs.length} transaksi belum disetor)
              </CardTitle>
              <p className="text-xs text-slate-500 mt-0.5">
                Dana hanya berpindah ke Kas PPG resmi setelah Bendahara memeriksa nominal fisik dan mengonfirmasi penerimaan.
              </p>
            </div>
            {(unsubmittedTxs.length > 0 || unsubmittedDanaTxs.length > 0) && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={toggleAllUnsubmitted}
                className="rounded-xl text-xs font-bold"
              >
                {selectedTxIds.length === unsubmittedTxs.length &&
                selectedDanaTxIds.length === unsubmittedDanaTxs.length
                  ? "Batal Pilih Semua"
                  : "Pilih Semua Belum Disetor"}
              </Button>
            )}
          </CardHeader>

          <CardContent className="p-4 space-y-4">
            {unsubmittedTxs.length === 0 && unsubmittedDanaTxs.length === 0 ? (
              <div className="text-xs text-slate-500 font-semibold py-4 text-center bg-slate-50 rounded-xl">
                Semua dana Siar-Siar & Dana PPG yang dicatat MT pada filter ini sudah diajukan atau masuk Kas PPG.
              </div>
            ) : (
              <>
                <div className="max-h-60 overflow-y-auto rounded-xl border border-slate-200 divide-y divide-slate-100">
                  {unsubmittedTxs.map((tx) => {
                    const hh = tx.householdId ? resolveHouseholdSummary(store, tx.householdId) : null;
                    const live = tx.generusId ? resolveLiveJamaahIdentity(tx.generusId) : null;
                    const label = hh ? `KK: ${hh.namaKepalaLive} (${hh.kodeKk})` : live?.namaLengkap || tx.id;
                    const checked = selectedTxIds.includes(tx.id);
                    return (
                      <label
                        key={tx.id}
                        className={`flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs cursor-pointer ${
                          checked ? "bg-amber-50/80" : "hover:bg-slate-50"
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              if (e.target.checked) setSelectedTxIds((p) => [...p, tx.id]);
                              else setSelectedTxIds((p) => p.filter((id) => id !== tx.id));
                            }}
                            className="h-4 w-4 rounded"
                          />
                          <div className="min-w-0">
                            <span className="font-bold text-slate-900 block truncate">
                              [Siar-Siar] {label}
                            </span>
                            <span className="text-[11px] text-slate-500">
                              {formatDateDDMMYYYY(tx.tanggalTransaksi)} • MT: {tx.mtUsername}
                            </span>
                          </div>
                        </div>
                        <span className="font-mono font-bold text-slate-900 shrink-0">
                          {formatRupiah(tx.nominal)}
                        </span>
                      </label>
                    );
                  })}
                  {unsubmittedDanaTxs.map((tx) => {
                    const hh = resolveHouseholdSummary(store, tx.householdId);
                    const checked = selectedDanaTxIds.includes(tx.id);
                    return (
                      <label
                        key={tx.id}
                        className={`flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs cursor-pointer ${
                          checked ? "bg-teal-50/80" : "hover:bg-slate-50"
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              if (e.target.checked) setSelectedDanaTxIds((p) => [...p, tx.id]);
                              else setSelectedDanaTxIds((p) => p.filter((id) => id !== tx.id));
                            }}
                            className="h-4 w-4 rounded"
                          />
                          <div className="min-w-0">
                            <span className="font-bold text-teal-900 block truncate">
                              [Dana PPG] {hh ? `KK: ${hh.namaKepalaLive} (${hh.kodeKk})` : tx.householdId}
                            </span>
                            <span className="text-[11px] text-slate-500">
                              {formatDateDDMMYYYY(tx.tanggalTransaksi)} • MT: {tx.mtUsername}
                            </span>
                          </div>
                        </div>
                        <span className="font-mono font-bold text-teal-800 shrink-0">
                          {formatRupiah(tx.nominal)}
                        </span>
                      </label>
                    );
                  })}
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                  <div className="flex-1 space-y-1">
                    <span className="text-xs font-bold text-slate-700 block">
                      Terpilih: {selectedTxIds.length + selectedDanaTxIds.length} transaksi — Total:{" "}
                      <span className="text-amber-700 font-black">
                        {formatRupiah(selectedNominalSum)}
                      </span>
                    </span>
                    <Input
                      placeholder="Catatan serah terima MT (opsional)..."
                      value={catatanMt}
                      onChange={(e) => setCatatanMt(e.target.value)}
                      className="h-9 rounded-xl bg-white text-xs"
                    />
                  </div>
                  <Button
                    type="button"
                    disabled={submittingSetoran || (selectedTxIds.length === 0 && selectedDanaTxIds.length === 0)}
                    onClick={handleSubmitSetoran}
                    className="h-10 px-5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs shrink-0"
                  >
                    {submittingSetoran ? "Mengirim..." : "Ajukan Penyetoran ke Bendahara"}
                  </Button>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {/* SECTION B: DAFTAR PENGAJUAN PENYETORAN & VERIFIKASI BENDAHARA */}
      <Card className="border-slate-200 bg-white rounded-2xl shadow-sm overflow-hidden">
        <CardHeader className="p-4 border-b border-slate-100">
          <CardTitle className="text-base font-bold text-slate-800 flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-emerald-600" />
            Daftar Penyetoran MT & Verifikasi Bendahara ({groupSnap.scopedSetorans.length})
          </CardTitle>
        </CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 text-slate-500 font-bold uppercase border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">Kode & Tanggal</th>
                <th className="px-4 py-3">Wilayah</th>
                <th className="px-4 py-3">MT Pengumpul</th>
                <th className="px-4 py-3 text-right">Nominal Aplikasi</th>
                <th className="px-4 py-3 text-right">Nominal Fisik</th>
                <th className="px-4 py-3 text-right">Selisih</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Aksi Bendahara</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {groupSnap.scopedSetorans.map((s) => {
                const badge = SETORAN_BADGE[s.status] || SETORAN_BADGE.DIAJUKAN;
                const klp = klpMap.get(s.kelompokId);
                const desa = desaMap.get(s.desaId);
                const canOperate = canActorVerifyKelompokSetoran(actor, s.kelompokId);
                const canCancelSelf =
                  s.status === "DIAJUKAN" &&
                  (canOperate || (actor.isMtOperator && s.submittedBy === actor.username));

                return (
                  <tr key={s.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <span className="font-mono font-bold text-slate-900 block">
                        {s.kodeSetoran}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        {formatDateDDMMYYYY(s.tanggalPengajuan)} • {s.jumlahTransaksi} jamaah
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-bold text-slate-800 block">
                        {formatKelompokDisplayName(klp?.namaKelompok || s.kelompokId)}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        {formatDesaDisplayName(desa?.nama || "-")}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-semibold text-slate-700">{s.mtUsername}</td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-slate-900">
                      {formatRupiah(s.nominalSistem)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-emerald-700">
                      {s.nominalFisik !== null ? formatRupiah(s.nominalFisik) : "-"}
                    </td>
                    <td className="px-4 py-3 text-right font-mono">
                      {s.selisihNominal !== 0 ? (
                        <span className="text-rose-600 font-bold" title={s.alasanSelisih}>
                          {s.selisihNominal > 0 ? "+" : ""}
                          {formatRupiah(s.selisihNominal)}
                        </span>
                      ) : (
                        <span className="text-slate-400">Rp 0</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <Badge variant="outline" className={`text-[10px] font-bold ${badge.cls}`}>
                        {badge.label}
                      </Badge>
                      {s.verifiedBy && (
                        <span className="text-[10px] text-slate-500 block mt-0.5">
                          Oleh: {s.verifiedBy}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex justify-end gap-1.5">
                        {s.status === "DIAJUKAN" && canOperate && (
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => openVerifyModal(s)}
                            className="h-8 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold gap-1"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" /> Konfirmasi Kas
                          </Button>
                        )}
                        {canCancelSelf && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setRejectingSetoran(s);
                              setRejectReason("");
                            }}
                            className="h-8 rounded-lg border-rose-200 text-rose-600 hover:bg-rose-50 text-[11px] font-bold gap-1"
                          >
                            <XCircle className="h-3.5 w-3.5" /> Tolak / Batal
                          </Button>
                        )}
                        {s.status === "DIVERIFIKASI" && s.kasTransactionId && (
                          <span className="text-[11px] font-mono text-emerald-700 font-semibold">
                            Terposting ke Kas
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {groupSnap.scopedSetorans.length === 0 && (
                <tr>
                  <td colSpan={8} className="text-center py-8 text-slate-400 font-semibold">
                    Belum ada pengajuan penyetoran.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* VERIFY & RECONCILE MODAL */}
      {verifyingSetoran && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmVerify}
            role="dialog"
            aria-modal="true"
            aria-label="Konfirmasi Penerimaan Penyetoran oleh Bendahara"
            className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl"
          >
            <div className="border-b border-slate-100 pb-3">
              <h3 className="font-bold text-base text-slate-900">
                Verifikasi Penyetoran ke Kas PPG
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {verifyingSetoran.kodeSetoran} • MT: <b>{verifyingSetoran.mtUsername}</b>
              </p>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex justify-between text-xs">
              <span className="font-semibold text-slate-600">Nominal Catatan Aplikasi:</span>
              <span className="font-mono font-black text-slate-900">
                {formatRupiah(verifyingSetoran.nominalSistem)}
              </span>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-bold text-slate-700">
                Nominal Fisik Diterima Bendahara (Rp)
              </label>
              <Input
                type="number"
                min={1}
                required
                value={nominalFisikInput}
                onChange={(e) => setNominalFisikInput(e.target.value)}
                className="h-10 rounded-xl font-mono font-bold text-sm"
              />
            </div>

            {liveSelisih !== 0 && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 space-y-2">
                <div className="flex justify-between text-xs font-bold text-amber-900">
                  <span>Selisih Fisik vs Aplikasi:</span>
                  <span className="font-mono">
                    {liveSelisih > 0 ? "+" : ""}
                    {formatRupiah(liveSelisih)}
                  </span>
                </div>
                <Input
                  required
                  placeholder="Wajib isi alasan perbedaan nominal..."
                  value={alasanSelisih}
                  onChange={(e) => setAlasanSelisih(e.target.value)}
                  className="h-9 rounded-xl bg-white text-xs"
                />
              </div>
            )}

            <div className="space-y-1">
              <label className="text-xs font-bold text-slate-700">
                Catatan Bendahara (Opsional)
              </label>
              <Input
                placeholder="Misal: Diterima tunai di sekretariat kelompok"
                value={catatanBendahara}
                onChange={(e) => setCatatanBendahara(e.target.value)}
                className="h-9 rounded-xl text-xs"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setVerifyingSetoran(null)}
                className="rounded-xl text-xs"
              >
                Batal
              </Button>
              <Button
                type="submit"
                disabled={savingVerify}
                className="rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
              >
                {savingVerify ? "Memverifikasi..." : "Konfirmasi & Masuk Kas PPG"}
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* REJECT / CANCEL MODAL */}
      {rejectingSetoran && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Tolak atau Batalkan Penyetoran"
            className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl"
          >
            <h3 className="font-bold text-base text-slate-900">
              Tolak / Minta Koreksi Pengajuan {rejectingSetoran.kodeSetoran}
            </h3>
            <p className="text-xs text-slate-600">
              Semua transaksi pada pengajuan ini akan dikembalikan ke status Dipegang MT agar dapat diperbaiki dan diajukan ulang (tidak menambah saldo Kas PPG).
            </p>
            <select
              value={rejectStatus}
              onChange={(e) => setRejectStatus(e.target.value as "DITOLAK" | "PERLU_KOREKSI")}
              className="w-full h-9 rounded-xl border border-slate-200 px-3 text-xs font-bold"
            >
              <option value="DITOLAK">DITOLAK (Setoran Ditolak)</option>
              <option value="PERLU_KOREKSI">PERLU_KOREKSI (Dikembalikan untuk Koreksi MT)</option>
            </select>
            <Input
              placeholder="Wajib isi alasan penolakan / koreksi..."
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              className="rounded-xl text-xs"
            />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setRejectingSetoran(null)}
                className="rounded-xl text-xs"
              >
                Tutup
              </Button>
              <Button
                type="button"
                disabled={savingReject}
                onClick={handleConfirmReject}
                className="rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold"
              >
                {savingReject ? "Memproses..." : "Tolak / Batalkan"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
