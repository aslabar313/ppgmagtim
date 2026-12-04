import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  ArrowRightLeft,
  CheckCircle2,
  Coins,
  FileSpreadsheet,
  FileText,
  History,
  Home,
  UserCheck,
  UserX,
  Users,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { formatDateDDMMYYYY, formatDesaDisplayName, formatKelompokDisplayName } from "@/lib/jamaah/displayFormat";
import { getJamaahStore, sortDesasByConfig, sortKelompoksByDesaConfig } from "@/lib/jamaah/jamaahService";
import {
  buildPendanaanReportTable,
  filterPendanaanSnapshot,
  formatRupiah,
  type SiarReportType,
} from "@/lib/pendanaan/pendanaanService";
import {
  downloadPendanaanExcelReport,
  downloadPendanaanPdfReport,
} from "@/lib/pendanaan/reportExporter";
import type {
  PendanaanActorContext,
  PendanaanDashboardFilter,
  PendanaanIntegratedStore,
  SiarDepositStatus,
} from "@/lib/pendanaan/types";

interface PendanaanDashboardReportsViewProps {
  store: PendanaanIntegratedStore;
  actor: PendanaanActorContext;
}

const REPORT_OPTIONS: Array<{ value: SiarReportType; label: string }> = [
  { value: "PER_KK", label: "0. Rekap Siar-Siar per KK (Utama)" },
  { value: "PER_JAMAAH", label: "1. Rekap Siar-Siar per Jamaah / Legacy" },
  { value: "PER_MT", label: "2. Rekap Siar-Siar per MT" },
  { value: "PER_KELOMPOK", label: "3. Rekap Siar-Siar per Kelompok" },
  { value: "PER_DESA", label: "4. Rekap Siar-Siar per Desa" },
  { value: "MINGGUAN", label: "5. Rekap Mingguan (Alokasi Periode Sabtu)" },
  { value: "BULANAN", label: "6. Rekap Bulanan" },
  { value: "RIWAYAT_PENYETORAN", label: "7. Riwayat Penyetoran MT" },
  { value: "INTEGRASI_KAS_PPG", label: "8. Laporan Integrasi Kas PPG" },
  { value: "DANA_PPG_PER_KK", label: "9. Rekap Dana PPG Bulanan per KK (Sukarela)" },
  { value: "DANA_PPG_PER_PERIODE", label: "10. Rekap Dana PPG per Periode & Deadline" },
];

export function PendanaanDashboardReportsView({
  store,
  actor,
}: PendanaanDashboardReportsViewProps) {
  const [periodeId, setPeriodeId] = useState("ALL");
  const [desaId, setDesaId] = useState(actor.isDesaAdmin && actor.desaId ? actor.desaId : "ALL");
  const [kelompokId, setKelompokId] = useState(
    (actor.isKelompokAdmin || actor.isMtOperator) && actor.kelompokId ? actor.kelompokId : "ALL"
  );
  const [mtUsername, setMtUsername] = useState("ALL");
  const [depositStatus, setDepositStatus] = useState<"ALL" | SiarDepositStatus>("ALL");
  const [reportType, setReportType] = useState<SiarReportType>("PER_KELOMPOK");

  const jStore = useMemo(() => getJamaahStore(), []);
  const sortedDesas = useMemo(() => sortDesasByConfig(jStore.desas), [jStore.desas]);
  const sortedKelompoks = useMemo(
    () => sortKelompoksByDesaConfig(jStore.kelompoks, sortedDesas),
    [jStore.kelompoks, sortedDesas]
  );

  const visibleDesas = useMemo(
    () =>
      sortedDesas.filter((d) => {
        if (actor.isGlobalAdmin || actor.role.toLowerCase() === "viewer") return true;
        return d.id === actor.desaId;
      }),
    [sortedDesas, actor]
  );

  const visibleKelompoks = useMemo(
    () =>
      sortedKelompoks.filter((k) => {
        if (actor.isGlobalAdmin || actor.role.toLowerCase() === "viewer") {
          return desaId === "ALL" || k.desaId === desaId;
        }
        if (actor.isDesaAdmin) return k.desaId === actor.desaId;
        return k.id === actor.kelompokId;
      }),
    [sortedKelompoks, actor, desaId]
  );

  const uniqueMts = useMemo(() => {
    const set = new Set<string>();
    for (const tx of store.siarTransactions) {
      if (tx.mtUsername) set.add(tx.mtUsername);
    }
    return Array.from(set).sort();
  }, [store.siarTransactions]);

  const filter: PendanaanDashboardFilter = useMemo(
    () => ({
      periodeId,
      desaId,
      kelompokId,
      mtUsername,
      depositStatus,
    }),
    [periodeId, desaId, kelompokId, mtUsername, depositStatus]
  );

  const snap = useMemo(() => filterPendanaanSnapshot(store, actor, filter), [store, actor, filter]);
  const reportTable = useMemo(
    () => buildPendanaanReportTable(store, actor, reportType, filter),
    [store, actor, reportType, filter]
  );

  const ind = snap.indicators;

  const kpiCards = [
    {
      label: "1. Unit KK / Jamaah",
      value: `${ind.totalKkKelompok} KK (${ind.totalJamaahKelompok} jiwa)`,
      cls: "text-slate-900",
      icon: <Home className="h-5 w-5 text-indigo-600" />,
    },
    {
      label: "2. Sudah Dikunjungi (Siar)",
      value: `${ind.jumlahSudahDikunjungi} unit (${ind.jumlahKkMultiTransaksi} multi-tx)`,
      cls: "text-emerald-700",
      icon: <UserCheck className="h-5 w-5 text-emerald-600" />,
    },
    {
      label: "3. Belum Dikunjungi (Siar)",
      value: `${ind.jumlahBelumDikunjungi} unit`,
      cls: "text-amber-700",
      icon: <UserX className="h-5 w-5 text-amber-600" />,
    },
    {
      label: "4. Total Penerimaan Siar-Siar",
      value: formatRupiah(ind.totalPenerimaanSiar),
      cls: "text-slate-900",
      icon: <Coins className="h-5 w-5 text-amber-600" />,
    },
    {
      label: "5. Dana PPG Bulanan (Sukarela)",
      value: `${formatRupiah(ind.danaPpgTotalPenerimaan)} (${ind.danaPpgKkMemberi} KK)`,
      cls: "text-teal-700",
      icon: <Wallet className="h-5 w-5 text-teal-600" />,
    },
    {
      label: "6. Masih Dipegang MT",
      value: formatRupiah(ind.totalDanaDipegangMt),
      cls: "text-amber-700",
      icon: <Coins className="h-5 w-5 text-amber-600" />,
    },
    {
      label: "7. Menunggu Verifikasi Bendahara",
      value: formatRupiah(ind.totalDanaSudahDisetorkanMenunggu),
      cls: "text-blue-700",
      icon: <ArrowRightLeft className="h-5 w-5 text-blue-600" />,
    },
    {
      label: "8. Saldo Resmi Kas PPG",
      value: formatRupiah(ind.kasSaldoResmi),
      cls: "text-emerald-700",
      icon: <Wallet className="h-5 w-5 text-emerald-600" />,
    },
  ];

  const handleExportExcel = () => {
    const res = downloadPendanaanExcelReport(store, actor, reportType, filter);
    if (!res.ok) toast.error(res.error || "Gagal ekspor Excel.");
    else toast.success(`Laporan Excel berhasil diunduh (${res.rowCount} baris).`);
  };

  const handleExportPdf = () => {
    const res = downloadPendanaanPdfReport(store, actor, reportType, filter);
    if (!res.ok) toast.error(res.error || "Gagal ekspor PDF.");
    else toast.success(`Laporan PDF berhasil diunduh (${res.rowCount} baris).`);
  };

  return (
    <div className="space-y-5 text-left">
      {/* 5 Filters */}
      <Card className="bg-white border-slate-200 rounded-2xl shadow-sm">
        <CardContent className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="space-y-1">
            <label className="text-[11px] font-bold text-slate-500 uppercase">Periode</label>
            <select
              value={periodeId}
              onChange={(e) => setPeriodeId(e.target.value)}
              className="w-full h-9 rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs font-bold"
            >
              <option value="ALL">Semua Periode</option>
              {store.periods.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.namaPeriode}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-bold text-slate-500 uppercase">Desa</label>
            <select
              value={desaId}
              disabled={!actor.isGlobalAdmin && actor.role.toLowerCase() !== "viewer"}
              onChange={(e) => {
                setDesaId(e.target.value);
                setKelompokId("ALL");
              }}
              className="w-full h-9 rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs font-bold disabled:opacity-80"
            >
              <option value="ALL">Semua Desa</option>
              {visibleDesas.map((d) => (
                <option key={d.id} value={d.id}>
                  {formatDesaDisplayName(d.nama)}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-bold text-slate-500 uppercase">Kelompok</label>
            <select
              value={kelompokId}
              disabled={actor.isKelompokAdmin || actor.isMtOperator}
              onChange={(e) => setKelompokId(e.target.value)}
              className="w-full h-9 rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs font-bold disabled:opacity-80"
            >
              <option value="ALL">Semua Kelompok</option>
              {visibleKelompoks.map((k) => (
                <option key={k.id} value={k.id}>
                  {formatKelompokDisplayName(k.namaKelompok)}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-bold text-slate-500 uppercase">MT Pengumpul</label>
            <select
              value={mtUsername}
              onChange={(e) => setMtUsername(e.target.value)}
              className="w-full h-9 rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs font-bold"
            >
              <option value="ALL">Semua MT</option>
              {uniqueMts.map((mt) => (
                <option key={mt} value={mt}>
                  {mt}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-bold text-slate-500 uppercase">
              Status Penyetoran
            </label>
            <select
              value={depositStatus}
              onChange={(e) => setDepositStatus(e.target.value as "ALL" | SiarDepositStatus)}
              className="w-full h-9 rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs font-bold"
            >
              <option value="ALL">Semua Status</option>
              <option value="TERKUMPUL_MT">Dipegang MT</option>
              <option value="DIAJUKAN_SETORAN">Diajukan ke Bendahara</option>
              <option value="DITERIMA_KAS">Sudah Masuk Kas PPG</option>
            </select>
          </div>
        </CardContent>
      </Card>

      {/* 8 Required Indicators */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {kpiCards.map((c, idx) => (
          <Card
            key={idx}
            className="bg-white border-slate-200 rounded-2xl p-4 flex items-center justify-between gap-2"
          >
            <div className="min-w-0">
              <span className="text-[11px] font-bold text-slate-500 block">{c.label}</span>
              <span className={`font-display text-lg font-black block mt-0.5 ${c.cls}`}>
                {c.value}
              </span>
            </div>
            <div className="h-9 w-9 rounded-xl bg-slate-50 flex items-center justify-center shrink-0">
              {c.icon}
            </div>
          </Card>
        ))}
      </div>

      {/* 8 Reports + PDF & Excel Exporters */}
      <Card className="bg-white border-slate-200 rounded-2xl shadow-sm overflow-hidden">
        <CardHeader className="p-4 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <CardTitle className="text-base font-bold text-slate-800">{reportTable.title}</CardTitle>
            <p className="text-xs text-slate-500 mt-0.5">
              Menampilkan {reportTable.rows.length} baris laporan sesuai filter dan hak akses Anda.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={reportType}
              onChange={(e) => setReportType(e.target.value as SiarReportType)}
              className="h-9 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-800"
            >
              {REPORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            {actor.canExportReports && (
              <>
                <Button
                  type="button"
                  onClick={handleExportExcel}
                  variant="outline"
                  className="h-9 rounded-xl border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold gap-1.5"
                >
                  <FileSpreadsheet className="h-4 w-4" /> Ekspor Excel
                </Button>
                <Button
                  type="button"
                  onClick={handleExportPdf}
                  className="h-9 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold gap-1.5"
                >
                  <FileText className="h-4 w-4 text-rose-400" /> Ekspor PDF
                </Button>
              </>
            )}
          </div>
        </CardHeader>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 text-slate-600 font-bold uppercase border-b border-slate-200">
              <tr>
                {reportTable.headers.map((h, i) => (
                  <th
                    key={i}
                    className={`px-3.5 py-3 ${h.includes("(Rp)") ? "text-right" : "text-left"}`}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {reportTable.rows.map((row, rIdx) => (
                <tr key={rIdx} className="hover:bg-slate-50/70">
                  {row.map((cell, cIdx) => {
                    const hdr = reportTable.headers[cIdx] || "";
                    const isCurrency = hdr.includes("(Rp)") && typeof cell === "number";
                    return (
                      <td
                        key={cIdx}
                        className={`px-3.5 py-2.5 ${
                          isCurrency ? "text-right font-mono font-bold text-slate-800" : "text-slate-700"
                        }`}
                      >
                        {isCurrency ? formatRupiah(Number(cell)) : String(cell)}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {reportTable.rows.length === 0 && (
                <tr>
                  <td
                    colSpan={reportTable.headers.length}
                    className="text-center py-8 text-slate-400 font-semibold"
                  >
                    Tidak ada data laporan pada filter terpilih.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Audit Trail Keuangan */}
      <Card className="bg-white border-slate-200 rounded-2xl shadow-sm overflow-hidden">
        <CardHeader className="p-4 border-b border-slate-100">
          <CardTitle className="text-sm font-bold text-slate-800 flex items-center gap-2">
            <History className="h-4 w-4 text-indigo-600" />
            Jejak Audit Keuangan & Integrasi (20 Aktivitas Terakhir)
          </CardTitle>
        </CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 text-slate-500 font-bold uppercase border-b border-slate-200">
              <tr>
                <th className="px-4 py-2.5">Waktu</th>
                <th className="px-4 py-2.5">Aktor</th>
                <th className="px-4 py-2.5">Modul</th>
                <th className="px-4 py-2.5">Aksi</th>
                <th className="px-4 py-2.5">Alasan / Keterangan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {store.auditLogs.slice(0, 20).map((log) => (
                <tr key={log.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2 font-mono text-[11px] text-slate-500">
                    {formatDateDDMMYYYY(log.createdAt)}
                  </td>
                  <td className="px-4 py-2 font-semibold text-slate-800">
                    {log.actorUsername} ({log.actorRole})
                  </td>
                  <td className="px-4 py-2">
                    <Badge variant="outline" className="text-[10px]">
                      {log.entityType}
                    </Badge>
                  </td>
                  <td className="px-4 py-2 font-mono font-bold text-slate-700">{log.action}</td>
                  <td className="px-4 py-2 text-slate-600">{log.reason || "-"}</td>
                </tr>
              ))}
              {store.auditLogs.length === 0 && (
                <tr>
                  <td colSpan={5} className="text-center py-6 text-slate-400">
                    Belum ada aktivitas audit keuangan tercatat.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
