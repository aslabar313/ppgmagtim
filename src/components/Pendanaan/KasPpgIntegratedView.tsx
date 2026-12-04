import React, { useMemo, useState } from "react";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  ArrowDownRight,
  ArrowUpRight,
  DollarSign,
  Eye,
  Info,
  Plus,
  RotateCcw,
  Search,
} from "lucide-react";
import { toast } from "sonner";
import { getJakartaTodayIso } from "@/lib/jamaah/ageAndPeriod";
import {
  formatDateDDMMYYYY,
  formatDesaDisplayName,
  formatKelompokDisplayName,
} from "@/lib/jamaah/displayFormat";
import { getJamaahStore, sortDesasByConfig, sortKelompoksByDesaConfig } from "@/lib/jamaah/jamaahService";
import {
  canActorOperateKelompok,
  filterPendanaanSnapshot,
  formatRupiah,
  resolveHouseholdSummary,
  resolveLiveJamaahIdentity,
} from "@/lib/pendanaan/pendanaanService";
import { clientCreateKasTransaction, clientReverseFinance } from "@/lib/pendanaan/pendanaanClient";
import type {
  KasPpgTransactionRecord,
  KasPpgTransactionType,
  PendanaanActorContext,
  PendanaanIntegratedStore,
} from "@/lib/pendanaan/types";

interface KasPpgIntegratedViewProps {
  store: PendanaanIntegratedStore;
  actor: PendanaanActorContext;
  selectedKelompokId: string;
  selectedDesaId: string;
  onStoreChanged: () => void;
}

export function KasPpgIntegratedView({
  store,
  actor,
  selectedKelompokId,
  selectedDesaId,
  onStoreChanged,
}: KasPpgIntegratedViewProps) {
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string>("ALL");

  // Manual Kas Entry Modal
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [formKelompokId, setFormKelompokId] = useState(
    selectedKelompokId !== "ALL" ? selectedKelompokId : actor.kelompokId || "klp-1"
  );
  const [formTipe, setFormTipe] = useState<KasPpgTransactionType>("PEMASUKAN");
  const [formNominal, setFormNominal] = useState("");
  const [formTanggal, setFormTanggal] = useState(() => getJakartaTodayIso());
  const [formUraian, setFormUraian] = useState("");
  const [formMetode, setFormMetode] = useState("Tunai");
  const [savingManual, setSavingManual] = useState(false);

  // Traceability Modal
  const [traceTx, setTraceTx] = useState<KasPpgTransactionRecord | null>(null);

  // Reversal Modal
  const [reversalKas, setReversalKas] = useState<KasPpgTransactionRecord | null>(null);
  const [reversalReason, setReversalReason] = useState("");
  const [savingReversal, setSavingReversal] = useState(false);

  const jStore = useMemo(() => getJamaahStore(), []);
  const sortedDesas = useMemo(() => sortDesasByConfig(jStore.desas), [jStore.desas]);
  const sortedKelompoks = useMemo(
    () => sortKelompoksByDesaConfig(jStore.kelompoks, sortedDesas),
    [jStore.kelompoks, sortedDesas]
  );
  const klpMap = useMemo(() => new Map(jStore.kelompoks.map((k) => [k.id, k])), [jStore.kelompoks]);
  const desaMap = useMemo(() => new Map(jStore.desas.map((d) => [d.id, d])), [jStore.desas]);
  const setoranMap = useMemo(() => new Map(store.setorans.map((s) => [s.id, s])), [store.setorans]);
  const periodMap = useMemo(() => new Map(store.periods.map((p) => [p.id, p])), [store.periods]);

  const snap = useMemo(
    () =>
      filterPendanaanSnapshot(store, actor, {
        desaId: selectedDesaId,
        kelompokId: selectedKelompokId,
      }),
    [store, actor, selectedDesaId, selectedKelompokId]
  );

  const filteredKas = useMemo(() => {
    const q = search.trim().toLowerCase();
    return snap.scopedKasTransactions.filter((k) => {
      if (categoryFilter !== "ALL" && k.kategori !== categoryFilter) return false;
      if (!q) return true;
      return `${k.kodeTransaksi} ${k.uraian} ${k.bendaharaUsername} ${k.mtUsername || ""}`
        .toLowerCase()
        .includes(q);
    });
  }, [snap.scopedKasTransactions, categoryFilter, search]);

  const traceLinkedSiarTxs = useMemo(() => {
    if (!traceTx?.setoranId) return [];
    return store.siarTransactions.filter((tx) => tx.setoranId === traceTx.setoranId);
  }, [traceTx, store.siarTransactions]);

  const handleSaveManualKas = async (e: React.FormEvent) => {
    e.preventDefault();
    const nominalNum = Math.round(Number(formNominal || 0));
    if (!Number.isFinite(nominalNum) || nominalNum <= 0) {
      toast.error("Nominal transaksi Kas PPG harus lebih dari Rp 0.");
      return;
    }
    if (formUraian.trim().length < 3) {
      toast.error("Uraian transaksi wajib diisi minimal 3 karakter.");
      return;
    }

    const kategori =
      formTipe === "PEMASUKAN" ? "Pemasukan lainnya" : "Pengeluaran kelompok";
    setSavingManual(true);
    try {
      const res = await clientCreateKasTransaction({
        kelompokId: formKelompokId,
        tipe: formTipe,
        kategori,
        nominal: nominalNum,
        tanggalTransaksi: formTanggal,
        uraian: formUraian.trim(),
        metode: formMetode,
        idempotencyKey: `kasman-${formKelompokId}-${formTipe}-${nominalNum}-${Date.now()}-${actor.username}`,
      });
      if (!res.ok) {
        toast.error(res.error || "Gagal menyimpan transaksi Kas PPG.");
        return;
      }
      toast.success("Transaksi Kas PPG resmi berhasil dicatat.");
      setAddModalOpen(false);
      setFormNominal("");
      setFormUraian("");
      onStoreChanged();
    } finally {
      setSavingManual(false);
    }
  };

  const handleConfirmReversal = async () => {
    if (!reversalKas) return;
    if (reversalReason.trim().length < 3) {
      toast.error("Alasan pembatalan/reversal wajib minimal 3 karakter.");
      return;
    }
    setSavingReversal(true);
    try {
      const res = await clientReverseFinance({
        targetType: "KAS_PPG",
        targetId: reversalKas.id,
        reason: reversalReason.trim(),
      });
      if (!res.ok) {
        toast.error(res.error || "Gagal melakukan reversal transaksi Kas PPG.");
        return;
      }
      toast.success(
        `Transaksi ${reversalKas.kodeTransaksi} di-reversal. Riwayat koreksi tercatat pada audit log.`
      );
      setReversalKas(null);
      setReversalReason("");
      onStoreChanged();
    } finally {
      setSavingReversal(false);
    }
  };

  return (
    <div className="space-y-5 text-left">
      {/* Integrity Guard Notice */}
      <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-start gap-2">
          <Info className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5" />
          <div>
            <b>Integritas Kas PPG:</b> Saldo Kas PPG hanya menghitung transaksi terverifikasi resmi (<b>Pemasukan Siar-Siar</b> hasil verifikasi Bendahara, <b>Pemasukan lainnya</b>, dan <b>Pengeluaran kelompok</b>). Dana yang masih dipegang MT ({formatRupiah(snap.indicators.totalDanaDipegangMt)}) atau menunggu verifikasi ({formatRupiah(snap.indicators.totalDanaSudahDisetorkanMenunggu)}) <b>tidak dihitung</b> dalam saldo Kas PPG.
          </div>
        </div>
        {actor.canMutateKas && (
          <Button
            type="button"
            onClick={() => {
              setFormKelompokId(
                selectedKelompokId !== "ALL" ? selectedKelompokId : actor.kelompokId || "klp-1"
              );
              setAddModalOpen(true);
            }}
            className="rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold gap-1.5 shrink-0"
          >
            <Plus className="h-4 w-4" /> Input Kas Manual
          </Button>
        )}
      </div>

      {/* Official Kas Balance KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card className="bg-white border-slate-200 rounded-2xl p-4 flex items-center justify-between">
          <div>
            <span className="text-[11px] font-bold uppercase text-slate-400 block">
              Total Pemasukan Kas Resmi
            </span>
            <span className="font-display text-xl font-black text-emerald-600">
              {formatRupiah(snap.indicators.kasTotalPemasukanResmi)}
            </span>
          </div>
          <ArrowUpRight className="h-6 w-6 text-emerald-600" />
        </Card>

        <Card className="bg-white border-slate-200 rounded-2xl p-4 flex items-center justify-between">
          <div>
            <span className="text-[11px] font-bold uppercase text-slate-400 block">
              Total Pengeluaran Kas Resmi
            </span>
            <span className="font-display text-xl font-black text-rose-600">
              {formatRupiah(snap.indicators.kasTotalPengeluaranResmi)}
            </span>
          </div>
          <ArrowDownRight className="h-6 w-6 text-rose-600" />
        </Card>

        <Card className="bg-white border-slate-200 rounded-2xl p-4 flex items-center justify-between">
          <div>
            <span className="text-[11px] font-bold uppercase text-slate-400 block">
              Saldo Kas PPG Resmi
            </span>
            <span className="font-display text-xl font-black text-blue-700">
              {formatRupiah(snap.indicators.kasSaldoResmi)}
            </span>
          </div>
          <DollarSign className="h-6 w-6 text-blue-600" />
        </Card>
      </div>

      {/* Search & Category Filter */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
          <Input
            placeholder="Cari kode kas, uraian, MT, atau bendahara..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9 h-10 rounded-xl text-xs bg-white"
          />
        </div>
        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700"
        >
          <option value="ALL">Semua Kategori Kas</option>
          <option value="Pemasukan Siar-Siar">Pemasukan Siar-Siar</option>
          <option value="Pemasukan lainnya">Pemasukan lainnya</option>
          <option value="Pengeluaran kelompok">Pengeluaran kelompok</option>
        </select>
      </div>

      {/* Ledger Table */}
      <Card className="bg-white border-slate-200 rounded-2xl shadow-sm overflow-hidden">
        <CardHeader className="p-4 border-b border-slate-100">
          <CardTitle className="text-base font-bold text-slate-800">
            Buku Besar Kas PPG Terintegrasi ({filteredKas.length})
          </CardTitle>
        </CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 text-slate-500 font-bold uppercase border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">Kode & Tanggal</th>
                <th className="px-4 py-3">Wilayah</th>
                <th className="px-4 py-3">Kategori</th>
                <th className="px-4 py-3">Uraian</th>
                <th className="px-4 py-3 text-right">Nominal</th>
                <th className="px-4 py-3">Bendahara</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Aksi & Trace</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredKas.map((k) => {
                const klp = klpMap.get(k.kelompokId);
                const desa = desaMap.get(k.desaId);
                const canRev =
                  k.status === "TERVERIFIKASI" &&
                  actor.canReverseFinance &&
                  canActorOperateKelompok(actor, k.kelompokId);
                return (
                  <tr key={k.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <span className="font-mono font-bold text-slate-900 block">
                        {k.kodeTransaksi}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        {formatDateDDMMYYYY(k.tanggalTransaksi)}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-bold text-slate-800 block">
                        {formatKelompokDisplayName(klp?.namaKelompok || k.kelompokId)}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        {formatDesaDisplayName(desa?.nama || "-")}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <Badge
                        variant="outline"
                        className={`text-[10px] font-bold ${
                          k.kategori === "Pemasukan Siar-Siar"
                            ? "bg-amber-50 text-amber-800 border-amber-200"
                            : k.tipe === "PEMASUKAN"
                            ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                            : "bg-rose-50 text-rose-700 border-rose-200"
                        }`}
                      >
                        {k.kategori}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-slate-700 max-w-xs">{k.uraian}</td>
                    <td
                      className={`px-4 py-3 text-right font-mono font-black ${
                        k.status === "REVERSED"
                          ? "line-through text-slate-400"
                          : k.tipe === "PEMASUKAN"
                          ? "text-emerald-600"
                          : "text-rose-600"
                      }`}
                    >
                      {k.tipe === "PENGELUARAN" ? "-" : "+"}
                      {formatRupiah(k.nominal)}
                    </td>
                    <td className="px-4 py-3 font-semibold text-slate-700">
                      {k.bendaharaUsername}
                    </td>
                    <td className="px-4 py-3">
                      <Badge
                        variant="outline"
                        className={`text-[10px] font-bold ${
                          k.status === "TERVERIFIKASI"
                            ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                            : "bg-slate-100 text-slate-600 border-slate-200"
                        }`}
                      >
                        {k.status}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex justify-end gap-1">
                        {k.setoranId && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setTraceTx(k)}
                            className="h-7 px-2 text-[11px] font-bold gap-1 rounded-lg"
                          >
                            <Eye className="h-3.5 w-3.5" /> Trace
                          </Button>
                        )}
                        {canRev && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setReversalKas(k);
                              setReversalReason("");
                            }}
                            className="h-7 px-2 text-rose-600 hover:bg-rose-50 text-[11px]"
                          >
                            <RotateCcw className="h-3.5 w-3.5 mr-1" /> Reversal
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filteredKas.length === 0 && (
                <tr>
                  <td colSpan={8} className="text-center py-8 text-slate-400 font-semibold">
                    Belum ada transaksi resmi pada Kas PPG.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* MANUAL KAS MODAL */}
      {addModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveManualKas}
            role="dialog"
            aria-modal="true"
            aria-label="Input Transaksi Kas PPG"
            className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl"
          >
            <h3 className="font-bold text-base text-slate-900">
              Catat Transaksi Kas PPG Resmi
            </h3>
            <div className="space-y-1">
              <label className="text-xs font-bold text-slate-700">Kelompok</label>
              <select
                value={formKelompokId}
                disabled={actor.isKelompokAdmin}
                onChange={(e) => setFormKelompokId(e.target.value)}
                className="w-full h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold"
              >
                {sortedKelompoks
                  .filter((k) => actor.isSuperAdmin || k.id === actor.kelompokId)
                  .map((k) => (
                    <option key={k.id} value={k.id}>
                      {formatKelompokDisplayName(k.namaKelompok)}
                    </option>
                  ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-700">Kategori Transaksi</label>
                <select
                  value={formTipe}
                  onChange={(e) => setFormTipe(e.target.value as KasPpgTransactionType)}
                  className="w-full h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold"
                >
                  <option value="PEMASUKAN">Pemasukan lainnya</option>
                  <option value="PENGELUARAN">Pengeluaran kelompok</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-700">Tanggal</label>
                <Input
                  type="date"
                  required
                  value={formTanggal}
                  onChange={(e) => setFormTanggal(e.target.value)}
                  className="h-10 rounded-xl text-xs"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-700">Nominal (Rp)</label>
                <Input
                  type="number"
                  min={1}
                  required
                  placeholder="Contoh: 250000"
                  value={formNominal}
                  onChange={(e) => setFormNominal(e.target.value)}
                  className="h-10 rounded-xl font-mono text-sm font-bold"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-slate-700">Metode</label>
                <select
                  value={formMetode}
                  onChange={(e) => setFormMetode(e.target.value)}
                  className="w-full h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold"
                >
                  <option value="Tunai">Tunai</option>
                  <option value="Transfer Bank">Transfer Bank</option>
                  <option value="QRIS">QRIS</option>
                </select>
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-slate-700">Uraian / Keperluan</label>
              <Input
                required
                placeholder="Keterangan jelas pemasukan atau pengeluaran..."
                value={formUraian}
                onChange={(e) => setFormUraian(e.target.value)}
                className="h-10 rounded-xl text-xs"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setAddModalOpen(false)}
                className="rounded-xl text-xs"
              >
                Batal
              </Button>
              <Button
                type="submit"
                disabled={savingManual}
                className="rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
              >
                {savingManual ? "Menyimpan..." : "Simpan ke Kas PPG"}
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* TRACEABILITY DRAWER / MODAL */}
      {traceTx && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Penelusuran Jejak Transaksi Kas PPG"
            className="bg-white rounded-2xl max-w-xl w-full max-h-[85dvh] overflow-y-auto p-5 space-y-4 shadow-2xl"
          >
            <div className="flex justify-between items-start border-b border-slate-100 pb-3">
              <div>
                <h3 className="font-bold text-base text-slate-900">
                  Jejak Penelusuran Transaksi {traceTx.kodeTransaksi}
                </h3>
                <p className="text-xs text-slate-500">
                  Sumber: {traceTx.sumberModul} • Bendahara: <b>{traceTx.bendaharaUsername}</b>
                </p>
              </div>
              <Badge className="bg-emerald-100 text-emerald-800 border-none text-[10px]">
                {formatRupiah(traceTx.nominal)}
              </Badge>
            </div>

            {traceTx.setoranId && setoranMap.get(traceTx.setoranId) && (
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
                <div>
                  <b>Bukti Penyetoran:</b>{" "}
                  {setoranMap.get(traceTx.setoranId)?.kodeSetoran} (
                  {formatDateDDMMYYYY(setoranMap.get(traceTx.setoranId)?.tanggalPengajuan)})
                </div>
                <div>
                  <b>MT Pengumpul:</b> {traceTx.mtUsername || "-"}
                </div>
                <div>
                  <b>Periode Pengumpulan:</b>{" "}
                  {(traceTx.periodeId && periodMap.get(traceTx.periodeId)?.namaPeriode) || "-"}
                </div>
              </div>
            )}

            <div className="space-y-2">
              <div className="text-xs font-bold text-slate-700">
                Rincian Transaksi Jamaah Terhubung ({traceLinkedSiarTxs.length}):
              </div>
              <div className="max-h-60 overflow-y-auto rounded-xl border border-slate-200 divide-y divide-slate-100">
                {traceLinkedSiarTxs.map((tx) => {
                  const hh = tx.householdId ? resolveHouseholdSummary(store, tx.householdId) : null;
                  const live = tx.generusId ? resolveLiveJamaahIdentity(tx.generusId) : null;
                  return (
                    <div
                      key={tx.id}
                      className="px-3 py-2 flex items-center justify-between text-xs"
                    >
                      <div>
                        <span className="font-bold text-slate-900 block">
                          {hh ? `KK: ${hh.namaKepalaLive}` : live?.namaLengkap || tx.id}
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {hh ? `${hh.kodeKk} (${hh.memberCount} anggota)` : `ID: ${live?.id || "-"} • NIS: ${live?.nisInternal || "-"}`} •{" "}
                          {formatDateDDMMYYYY(tx.tanggalTransaksi)}
                        </span>
                      </div>
                      <span className="font-mono font-bold text-emerald-700">
                        {formatRupiah(tx.nominal)}
                      </span>
                    </div>
                  );
                })}
                {traceLinkedSiarTxs.length === 0 && (
                  <div className="p-3 text-xs text-slate-400">
                    Detail transaksi jamaah belum termuat pada snapshot lokal.
                  </div>
                )}
              </div>
            </div>

            <div className="flex justify-end">
              <Button
                type="button"
                variant="outline"
                onClick={() => setTraceTx(null)}
                className="rounded-xl text-xs"
              >
                Tutup
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* REVERSAL MODAL */}
      {reversalKas && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Reversal Transaksi Kas PPG"
            className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl"
          >
            <h3 className="font-bold text-base text-slate-900">
              Reversal Transaksi {reversalKas.kodeTransaksi}
            </h3>
            <p className="text-xs text-slate-600">
              Transaksi Kas terverifikasi tidak dapat dihapus permanen. Reversal menandai status REVERSED dengan jejak audit; jika berasal dari Siar-Siar, transaksi jamaah akan dikembalikan ke MT.
            </p>
            <Input
              placeholder="Wajib isi alasan reversal minimal 3 karakter..."
              value={reversalReason}
              onChange={(e) => setReversalReason(e.target.value)}
              className="rounded-xl text-xs"
            />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setReversalKas(null)}
                className="rounded-xl text-xs"
              >
                Batal
              </Button>
              <Button
                type="button"
                disabled={savingReversal}
                onClick={handleConfirmReversal}
                className="rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold"
              >
                {savingReversal ? "Memproses..." : "Proses Reversal"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
