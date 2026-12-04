import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  CalendarClock,
  CheckCircle2,
  Coins,
  Plus,
  Search,
  UserCheck,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { getJakartaDateParts, getJakartaTodayIso } from "@/lib/jamaah/ageAndPeriod";
import { formatDateDDMMYYYY, formatKelompokDisplayName } from "@/lib/jamaah/displayFormat";
import { getJamaahStore, sortDesasByConfig, sortKelompoksByDesaConfig } from "@/lib/jamaah/jamaahService";
import {
  canActorOperateKelompok,
  filterPendanaanSnapshot,
  formatRupiah,
  getScopedHouseholds,
} from "@/lib/pendanaan/pendanaanService";
import {
  clientRecordDanaPpgReceipt,
  clientSaveDanaPpgKunjungan,
  clientUpsertDanaPpgPeriod,
} from "@/lib/pendanaan/pendanaanClient";
import {
  DANA_PPG_VISIT_STATUS_LABELS,
  type DanaPpgVisitStatus,
  type PendanaanActorContext,
  type PendanaanIntegratedStore,
} from "@/lib/pendanaan/types";

interface DanaPpgBulananWorkspaceProps {
  store: PendanaanIntegratedStore;
  actor: PendanaanActorContext;
  selectedKelompokId: string;
  onSelectKelompokId: (id: string) => void;
  onStoreChanged: () => void;
}

export function DanaPpgBulananWorkspace({
  store,
  actor,
  selectedKelompokId,
  onSelectKelompokId,
  onStoreChanged,
}: DanaPpgBulananWorkspaceProps) {
  const todayIso = getJakartaTodayIso();
  const { month: curMonth, year: curYear } = getJakartaDateParts();

  const [selectedDanaPeriodeId, setSelectedDanaPeriodeId] = useState<string>(
    store.danaPpgPeriods.find((p) => p.status === "AKTIF")?.id ||
      store.danaPpgPeriods[0]?.id ||
      ""
  );
  const [searchKk, setSearchKk] = useState("");
  const [selectedHhId, setSelectedHhId] = useState("");
  const [visitStatus, setVisitStatus] = useState<DanaPpgVisitStatus>("DIKUNJUNGI_MEMBERI");
  const [nominalInput, setNominalInput] = useState("");
  const [keterangan, setKeterangan] = useState("");
  const [savingInput, setSavingInput] = useState(false);

  // Period management modal (strictly Super Admin & `admin_dana_ppg` only!)
  const [periodModalOpen, setPeriodModalOpen] = useState(false);
  const [perNama, setPerNama] = useState(`Dana PPG ${String(curMonth).padStart(2, "0")}/${curYear}`);
  const [perBulan, setPerBulan] = useState(curMonth);
  const [perTahun, setPerTahun] = useState(curYear);
  const [perMulai, setPerMulai] = useState(todayIso);
  const [perDeadline, setPerDeadline] = useState(todayIso);
  const [perStatus, setPerStatus] = useState<"AKTIF" | "DITUTUP">("AKTIF");
  const [savingPeriod, setSavingPeriod] = useState(false);

  const jStore = useMemo(() => getJamaahStore(), []);
  const sortedDesas = useMemo(() => sortDesasByConfig(jStore.desas), [jStore.desas]);
  const sortedKelompoks = useMemo(
    () => sortKelompoksByDesaConfig(jStore.kelompoks, sortedDesas),
    [jStore.kelompoks, sortedDesas]
  );

  const activePeriod = useMemo(
    () =>
      store.danaPpgPeriods.find((p) => p.id === selectedDanaPeriodeId) ||
      store.danaPpgPeriods[0] ||
      null,
    [store.danaPpgPeriods, selectedDanaPeriodeId]
  );

  const effectiveKelompokId =
    selectedKelompokId && selectedKelompokId !== "ALL"
      ? selectedKelompokId
      : actor.kelompokId || sortedKelompoks[0]?.id || "klp-1";

  const scopedHouseholds = useMemo(
    () =>
      getScopedHouseholds(store, actor, {
        kelompokId: actor.isMtOperator || actor.isKelompokAdmin ? effectiveKelompokId : selectedKelompokId === "ALL" ? undefined : effectiveKelompokId,
        search: searchKk,
      }),
    [store, actor, selectedKelompokId, effectiveKelompokId, searchKk]
  );

  const snap = useMemo(
    () =>
      filterPendanaanSnapshot(store, actor, {
        kelompokId: selectedKelompokId === "ALL" ? undefined : effectiveKelompokId,
        danaPeriodeId: activePeriod?.id || "ALL",
      }),
    [store, actor, selectedKelompokId, effectiveKelompokId, activePeriod]
  );

  const selectedHh = useMemo(
    () => scopedHouseholds.find((h) => h.id === selectedHhId) || null,
    [scopedHouseholds, selectedHhId]
  );

  const selectedHhHistory = useMemo(() => {
    if (!selectedHh) return [];
    return snap.scopedDanaPpgTransactions.filter((t) => t.householdId === selectedHh.id);
  }, [snap.scopedDanaPpgTransactions, selectedHh]);

  const selectedHhTotal = useMemo(
    () => selectedHhHistory.reduce((acc, t) => acc + t.nominal, 0),
    [selectedHhHistory]
  );

  const handleSavePeriod = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPeriod(true);
    try {
      const res = await clientUpsertDanaPpgPeriod({
        namaPeriode: perNama,
        bulan: Number(perBulan),
        tahun: Number(perTahun),
        tanggalMulai: perMulai,
        deadline: perDeadline,
        status: perStatus,
      });
      if (!res.ok) {
        toast.error(res.error || "Gagal menyimpan periode Dana PPG.");
        return;
      }
      const created = res.result as { id?: string } | undefined;
      if (created?.id) setSelectedDanaPeriodeId(created.id);
      toast.success("Periode pengumpulan Dana PPG (sukarela) berhasil disimpan.");
      setPeriodModalOpen(false);
      onStoreChanged();
    } finally {
      setSavingPeriod(false);
    }
  };

  const handleSubmitDanaPpg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePeriod) {
      toast.error("Periode Dana PPG belum tersedia.");
      return;
    }
    if (!selectedHh) {
      toast.error("Pilih KK terlebih dahulu.");
      return;
    }
    if (!canActorOperateKelompok(actor, selectedHh.kelompokId)) {
      toast.error("KK ini berada di luar kelompok Anda.");
      return;
    }

    setSavingInput(true);
    try {
      if (visitStatus !== "DIKUNJUNGI_MEMBERI") {
        // Record visit status ONLY — NEVER create Rp0 or debt transaction!
        const res = await clientSaveDanaPpgKunjungan({
          danaPeriodeId: activePeriod.id,
          householdId: selectedHh.id,
          statusKunjungan: visitStatus,
          catatan: keterangan,
        });
        if (!res.ok) {
          toast.error(res.error || "Gagal menyimpan status kunjungan Dana PPG.");
          return;
        }
        toast.success(`Status kunjungan KK ${selectedHh.namaKepalaLive} tersimpan tanpa transaksi fiktif.`);
        setKeterangan("");
        onStoreChanged();
        return;
      }

      const nominal = Math.round(Number(nominalInput || 0));
      if (!Number.isFinite(nominal) || nominal <= 0) {
        toast.error("Nominal sodakoh sukarela wajib > Rp 0 (atau ubah status jika tidak memberi).");
        return;
      }

      const res = await clientRecordDanaPpgReceipt({
        danaPeriodeId: activePeriod.id,
        householdId: selectedHh.id,
        nominal,
        keterangan,
        idempotencyKey: `dppg-${activePeriod.id}-${selectedHh.id}-${Date.now()}`,
      });
      if (!res.ok) {
        toast.error(res.error || "Gagal mencatat Dana PPG.");
        return;
      }
      toast.success(
        `Sodakoh Dana PPG ${formatRupiah(nominal)} dari KK ${selectedHh.namaKepalaLive} berhasil dicatat (dipegang MT).`
      );
      setNominalInput("");
      setKeterangan("");
      onStoreChanged();
    } finally {
      setSavingInput(false);
    }
  };

  return (
    <div className="space-y-4 text-left">
      {/* Header & Period Selector (Voluntary Guarantee Banner) */}
      <Card className="border-teal-200 bg-teal-50/50 rounded-2xl">
        <CardHeader className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <CardTitle className="text-sm font-bold text-teal-950 flex items-center gap-2">
              <Wallet className="h-4 w-4 text-teal-700" /> Dana PPG Bulanan (Sodakoh Sukarela Berbasis KK)
            </CardTitle>
            <CardDescription className="text-xs text-teal-800 mt-0.5">
              Tidak ada tarif wajib, tidak ada tunggakan/utang, dan nominal mengikuti pemberian jamaah. Batas waktu hanya penanda administrasi periode.
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-2 items-center">
            <select
              value={activePeriod?.id || ""}
              onChange={(e) => setSelectedDanaPeriodeId(e.target.value)}
              className="h-9 rounded-xl border border-teal-200 bg-white px-3 text-xs font-bold"
            >
              {store.danaPpgPeriods.length === 0 ? (
                <option value="">-- Belum Ada Periode Dana PPG --</option>
              ) : (
                store.danaPpgPeriods.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.namaPeriode} ({p.status}) — Batas: {formatDateDDMMYYYY(p.deadline)}
                  </option>
                ))
              )}
            </select>

            {actor.canManageDanaPpgPeriods && (
              <Button
                type="button"
                size="sm"
                onClick={() => setPeriodModalOpen(true)}
                className="rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold gap-1.5"
              >
                <CalendarClock className="h-4 w-4" /> Kelola Periode & Batas Waktu
              </Button>
            )}
          </div>
        </CardHeader>
      </Card>

      {/* Voluntary Summary Strip (Zero debt / zero completion %!) */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <Card className="rounded-2xl border-slate-200 p-3">
          <div className="text-[11px] font-bold text-slate-500 uppercase">Total Sodakoh Diterima</div>
          <div className="text-lg font-extrabold text-teal-700 font-mono mt-1">
            {formatRupiah(snap.indicators.danaPpgTotalPenerimaan)}
          </div>
        </Card>
        <Card className="rounded-2xl border-slate-200 p-3">
          <div className="text-[11px] font-bold text-slate-500 uppercase">KK Sudah Dikunjungi</div>
          <div className="text-lg font-extrabold text-slate-900 mt-1">
            {snap.indicators.danaPpgKkSudahDikunjungi} KK
          </div>
        </Card>
        <Card className="rounded-2xl border-slate-200 p-3">
          <div className="text-[11px] font-bold text-slate-500 uppercase">KK Belum Dikunjungi</div>
          <div className="text-lg font-extrabold text-slate-700 mt-1">
            {snap.indicators.danaPpgKkBelumDikunjungi} KK
          </div>
        </Card>
        <Card className="rounded-2xl border-slate-200 p-3">
          <div className="text-[11px] font-bold text-slate-500 uppercase">KK Memberi Sodakoh</div>
          <div className="text-lg font-extrabold text-emerald-700 mt-1">
            {snap.indicators.danaPpgKkMemberi} KK
          </div>
        </Card>
        <Card className="rounded-2xl border-slate-200 p-3">
          <div className="text-[11px] font-bold text-slate-500 uppercase">Dikunjungi (Tanpa Sodakoh)</div>
          <div className="text-lg font-extrabold text-amber-700 mt-1">
            {snap.indicators.danaPpgKkTidakMemberi} KK
          </div>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Input Kunjungan & Penerimaan Sukarela MT */}
        {actor.canRecordDanaPpg && (
          <Card className="lg:col-span-5 border-slate-200 rounded-2xl">
            <CardHeader className="p-4 pb-2">
              <CardTitle className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <Coins className="h-4 w-4 text-teal-600" /> Input Kunjungan & Penerimaan Dana PPG
              </CardTitle>
            </CardHeader>
            <CardContent className="p-4 pt-2">
              <form onSubmit={handleSubmitDanaPpg} className="space-y-3 text-xs">
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Cari & Pilih KK</label>
                  <div className="relative mb-1.5">
                    <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <Input
                      value={searchKk}
                      onChange={(e) => setSearchKk(e.target.value)}
                      placeholder="Ketik nama kepala keluarga / kode KK..."
                      className="pl-8 h-8 rounded-xl text-xs"
                    />
                  </div>
                  <select
                    required
                    value={selectedHhId}
                    onChange={(e) => setSelectedHhId(e.target.value)}
                    className="w-full h-10 rounded-xl border border-slate-200 px-3 font-semibold bg-white"
                  >
                    <option value="">-- Pilih KK ({scopedHouseholds.length}) --</option>
                    {scopedHouseholds.map((hh) => (
                      <option key={hh.id} value={hh.id}>
                        {hh.namaKepalaLive} ({hh.kodeKk} • {hh.memberCount} anggota)
                      </option>
                    ))}
                  </select>
                </div>

                {selectedHh && (
                  <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                    <div className="font-bold text-slate-900">
                      KK: {selectedHh.namaKepalaLive} ({selectedHh.kodeKk})
                    </div>
                    <div className="text-[11px] text-slate-600">
                      Anggota: {selectedHh.memberNames.join(", ")}
                    </div>
                    <div className="text-[11px] text-teal-700 font-bold">
                      Total kontribusi periode ini: {formatRupiah(selectedHhTotal)} ({selectedHhHistory.length}x)
                    </div>
                  </div>
                )}

                <div>
                  <label className="font-bold text-slate-700 block mb-1">Status Kunjungan</label>
                  <select
                    value={visitStatus}
                    onChange={(e) => setVisitStatus(e.target.value as DanaPpgVisitStatus)}
                    className="w-full h-9 rounded-xl border border-slate-200 px-3 font-semibold bg-white"
                  >
                    {Object.entries(DANA_PPG_VISIT_STATUS_LABELS).map(([k, lbl]) => (
                      <option key={k} value={k}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                </div>

                {visitStatus === "DIKUNJUNGI_MEMBERI" && (
                  <div>
                    <label className="font-bold text-slate-700 block mb-1">
                      Nominal Sodakoh Sukarela Diterima (Rp)
                    </label>
                    <Input
                      type="number"
                      min={1}
                      value={nominalInput}
                      onChange={(e) => setNominalInput(e.target.value)}
                      placeholder="Masukkan nominal sesuai pemberian jamaah"
                      className="h-10 rounded-xl font-mono text-sm"
                    />
                  </div>
                )}

                <div>
                  <label className="font-bold text-slate-700 block mb-1">Catatan (Opsional)</label>
                  <Input
                    value={keterangan}
                    onChange={(e) => setKeterangan(e.target.value)}
                    placeholder="Keterangan kunjungan atau titipan"
                    className="h-9 rounded-xl text-xs"
                  />
                </div>

                <Button
                  type="submit"
                  disabled={savingInput || !activePeriod}
                  className="w-full h-10 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold gap-1.5"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {savingInput
                    ? "Menyimpan..."
                    : visitStatus === "DIKUNJUNGI_MEMBERI"
                    ? "Simpan Penerimaan Sukarela"
                    : "Simpan Status Kunjungan"}
                </Button>
              </form>
            </CardContent>
          </Card>
        )}

        {/* Right: Monitoring Rekap Kontribusi KK (Zero Billing/Debt!) */}
        <Card className={`${actor.canRecordDanaPpg ? "lg:col-span-7" : "lg:col-span-12"} border-slate-200 rounded-2xl overflow-hidden`}>
          <CardHeader className="p-4 pb-2 flex flex-row items-center justify-between gap-2">
            <CardTitle className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
              <UserCheck className="h-4 w-4 text-teal-600" /> Rekap Kontribusi Sukarela per KK
            </CardTitle>
            {(actor.isSuperAdmin || actor.isGlobalAdmin || actor.isDesaAdmin || actor.isDanaPpgAdmin || actor.isDaerahTreasurer) && (
              <select
                value={selectedKelompokId}
                onChange={(e) => onSelectKelompokId(e.target.value)}
                className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs font-bold"
              >
                <option value="ALL">Semua Kelompok</option>
                {sortedKelompoks.map((k) => (
                  <option key={k.id} value={k.id}>
                    {formatKelompokDisplayName(k.namaKelompok)}
                  </option>
                ))}
              </select>
            )}
          </CardHeader>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left text-slate-700">
              <thead className="bg-slate-100 text-slate-700 font-bold uppercase border-b border-slate-200">
                <tr>
                  <th className="px-3 py-2.5">KK & Kepala Keluarga</th>
                  <th className="px-3 py-2.5">Status Kunjungan</th>
                  <th className="px-3 py-2.5 text-center">Kali</th>
                  <th className="px-3 py-2.5 text-right">Total Sukarela</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {scopedHouseholds.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-slate-400">
                      Belum ada KK pada kelompok ini. Silakan bentuk KK di tab <b>Database KK</b> terlebih dahulu.
                    </td>
                  </tr>
                ) : (
                  scopedHouseholds.map((hh) => {
                    const txs = snap.scopedDanaPpgTransactions.filter((t) => t.householdId === hh.id);
                    const total = txs.reduce((a, t) => a + t.nominal, 0);
                    const v = snap.scopedDanaPpgKunjungan.find((k) => k.householdId === hh.id);
                    const st = v?.statusKunjungan || "BELUM_DIKUNJUNGI";
                    return (
                      <tr key={hh.id} className="hover:bg-slate-50/70">
                        <td className="px-3 py-2.5">
                          <div className="font-bold text-slate-900">{hh.namaKepalaLive}</div>
                          <div className="text-[10px] text-slate-500">
                            {hh.kodeKk} • {hh.memberCount} anggota
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <Badge variant="outline" className="text-[10px]">
                            {DANA_PPG_VISIT_STATUS_LABELS[st]}
                          </Badge>
                        </td>
                        <td className="px-3 py-2.5 text-center font-semibold">{txs.length}x</td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold text-teal-700">
                          {total > 0 ? formatRupiah(total) : "-"}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      {/* Period Modal (Super Admin & admin_dana_ppg only) */}
      {periodModalOpen && actor.canManageDanaPpgPeriods && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleSavePeriod}
            className="bg-white rounded-2xl max-w-md w-full p-5 space-y-3.5 shadow-2xl text-xs"
          >
            <h3 className="font-bold text-base text-slate-900">Pengaturan Periode & Batas Dana PPG</h3>
            <p className="text-[11px] text-slate-500">
              Deadline adalah batas administrasi pengumpulan & pelaporan bulanan (bukan batas tagihan atau denda).
            </p>
            <div>
              <label className="font-bold block mb-1">Nama Periode</label>
              <Input value={perNama} onChange={(e) => setPerNama(e.target.value)} required className="h-9 rounded-xl text-xs" />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="font-bold block mb-1">Bulan (1-12)</label>
                <Input
                  type="number"
                  min={1}
                  max={12}
                  value={perBulan}
                  onChange={(e) => setPerBulan(Number(e.target.value))}
                  required
                  className="h-9 rounded-xl text-xs"
                />
              </div>
              <div>
                <label className="font-bold block mb-1">Tahun</label>
                <Input
                  type="number"
                  min={2024}
                  max={2100}
                  value={perTahun}
                  onChange={(e) => setPerTahun(Number(e.target.value))}
                  required
                  className="h-9 rounded-xl text-xs"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="font-bold block mb-1">Tanggal Mulai</label>
                <Input type="date" value={perMulai} onChange={(e) => setPerMulai(e.target.value)} required className="h-9 rounded-xl text-xs" />
              </div>
              <div>
                <label className="font-bold block mb-1">Batas Pengumpulan</label>
                <Input type="date" value={perDeadline} onChange={(e) => setPerDeadline(e.target.value)} required className="h-9 rounded-xl text-xs" />
              </div>
            </div>
            <div>
              <label className="font-bold block mb-1">Status Periode</label>
              <select
                value={perStatus}
                onChange={(e) => setPerStatus(e.target.value as "AKTIF" | "DITUTUP")}
                className="w-full h-9 rounded-xl border border-slate-200 px-3 font-semibold"
              >
                <option value="AKTIF">AKTIF</option>
                <option value="DITUTUP">DITUTUP</option>
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="outline" onClick={() => setPeriodModalOpen(false)} className="rounded-xl text-xs">
                Batal
              </Button>
              <Button type="submit" disabled={savingPeriod} className="rounded-xl bg-teal-700 text-white text-xs font-bold gap-1">
                <Plus className="h-3.5 w-3.5" /> {savingPeriod ? "Menyimpan..." : "Simpan Periode"}
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
