import React, { useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Layers,
  Plus,
  Printer,
  Save,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import {
  getBrowserJamaahActor,
  syncJamaahActionToServer,
  triggerBrowserDownload,
} from "@/lib/jamaah/actorClient";
import { PERIOD_PRESET_OPTIONS, resolvePeriodRange } from "@/lib/jamaah/ageAndPeriod";
import { formatDesaDisplayName, formatKelompokDisplayName } from "@/lib/jamaah/displayFormat";
import {
  createDefaultFilterState,
  getScopedDesas,
  getScopedKelompoks,
} from "@/lib/jamaah/jamaahService";
import {
  ADMIN_REPORT_TYPES,
  buildAdminReportDataset,
  deleteCustomReportTemplate,
  getAllReportTemplates,
  getAllowedColumnsForActor,
  publishAndArchiveReport,
  saveCustomReportTemplate,
} from "@/lib/jamaah/reportingEngine";
import {
  ALL_ACTIVITY_CATEGORIES,
  ALL_AGE_CATEGORIES,
  ALL_JAMAAH_STATUSES,
  type AdminReportType,
  type PeriodPreset,
  type ReportFilterState,
  type ReportFormat,
} from "@/lib/jamaah/types";

interface AdministrasiLaporanPanelProps {
  userRole: string;
  onReportPublished?: () => void;
}

export function AdministrasiLaporanPanel({ userRole, onReportPublished }: AdministrasiLaporanPanelProps) {
  const actor = useMemo(() => getBrowserJamaahActor(userRole), [userRole]);
  const [tick, setTick] = useState(0);
  const refresh = () => setTick((t) => t + 1);

  const desas = useMemo(() => getScopedDesas(actor, true), [actor, tick]);
  const kelompoks = useMemo(() => getScopedKelompoks(actor, true), [actor, tick]);

  const [reportGroup, setReportGroup] = useState<"Semua" | "Administrasi" | "Monitoring">("Semua");
  const [reportType, setReportType] = useState<AdminReportType>("DAFTAR_INDUK");
  const [filter, setFilter] = useState<ReportFilterState>(() => createDefaultFilterState());
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<25 | 50 | 100>(25);
  const [previewPage, setPreviewPage] = useState<number>(1);

  // Custom Template Builder Dialog
  const [tplDialogOpen, setTplDialogOpen] = useState(false);
  const [tplName, setTplName] = useState("");
  const [tplCols, setTplCols] = useState<string[]>([]);
  const [tplOrientation, setTplOrientation] = useState<"portrait" | "landscape">("landscape");

  const availableTemplates = useMemo(
    () => getAllReportTemplates(actor).filter((t) => t.jenisLaporan === reportType),
    [actor, reportType, tick]
  );

  const allowedColumns = useMemo(
    () => getAllowedColumnsForActor(actor, reportType),
    [actor, reportType]
  );

  // Single Source of Truth for Screen Table, Preview Modal & Exports
  const dataset = useMemo(
    () => buildAdminReportDataset(actor, reportType, filter, selectedTemplateId || undefined),
    [actor, reportType, filter, selectedTemplateId, tick]
  );

  const periodRange = useMemo(() => resolvePeriodRange(filter.period), [filter.period]);

  const totalPages = Math.max(1, Math.ceil(dataset.rows.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const paginatedRows = useMemo(
    () => dataset.rows.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [dataset.rows, currentPage, pageSize]
  );

  const previewTotalPages = Math.max(1, Math.ceil(dataset.rows.length / pageSize));
  const currentPreviewPage = Math.min(previewPage, previewTotalPages);
  const paginatedPreviewRows = useMemo(
    () => dataset.rows.slice((currentPreviewPage - 1) * pageSize, currentPreviewPage * pageSize),
    [dataset.rows, currentPreviewPage, pageSize]
  );

  useEffect(() => {
    setPage(1);
    setPreviewPage(1);
  }, [reportType, filter, selectedTemplateId, pageSize]);

  const handleOpenTemplateBuilder = () => {
    setTplName("");
    setTplCols(allowedColumns.map((c) => c.key));
    setTplOrientation("landscape");
    setTplDialogOpen(true);
  };

  const toggleTplCol = (key: string) => {
    setTplCols((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const moveTplCol = (index: number, dir: -1 | 1) => {
    setTplCols((prev) => {
      const target = index + dir;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      [copy[index], copy[target]] = [copy[target], copy[index]];
      return copy;
    });
  };

  const handleSaveTemplate = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const saved = saveCustomReportTemplate(actor, {
        namaTemplate: tplName || `Template Kustom ${reportType}`,
        jenisLaporan: reportType,
        selectedColumns: tplCols,
        orientation: tplOrientation,
      });
      setSelectedTemplateId(saved.id);
      setTplDialogOpen(false);
      refresh();
      toast.success(`Template kustom '${saved.namaTemplate}' berhasil disimpan.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan template.");
    }
  };

  const handlePublishAndDownload = async (format: ReportFormat) => {
    setExporting(true);
    try {
      const res = await publishAndArchiveReport(actor, {
        reportType,
        format,
        filter,
        templateId: selectedTemplateId || undefined,
      });
      triggerBrowserDownload(res.bytes, res.filename, res.mimeType);
      void syncJamaahActionToServer({
        action: "PUBLISH_ARCHIVE",
        reportType,
        format,
        filter,
        templateId: selectedTemplateId || undefined,
      });
      toast.success(
        `Laporan ${format} (${res.archive.rowCount} baris) diterbitkan & disimpan ke Arsip (${res.archive.id}).`
      );
      onReportPublished?.();
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Proses ekspor gagal.");
    } finally {
      setExporting(false);
    }
  };

  const handlePrint = () => {
    setPreviewOpen(true);
    setTimeout(() => {
      window.print();
    }, 250);
  };

  const getReportCategory = (val: AdminReportType): "Administrasi" | "Monitoring" => {
    if (
      val === "DAFTAR_USIA" ||
      val === "DAFTAR_PENDIDIKAN" ||
      val === "REKAPITULASI_JUMLAH"
    ) {
      return "Monitoring";
    }
    return "Administrasi";
  };

  const visibleReportTypes = ADMIN_REPORT_TYPES.filter(
    (rt) => reportGroup === "Semua" || getReportCategory(rt.value) === reportGroup
  );

  return (
    <div className="space-y-6 text-left">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h3 className="font-display text-xl font-bold text-slate-900">
            Laporan &amp; Ekspor Data Jama&apos;ah
          </h3>
          <p className="text-slate-500 text-xs sm:text-sm">
            Laporan Administrasi, Laporan Monitoring, dan Laporan Presensi dengan Template Standar &amp; Kustom, Preview, serta Ekspor PDF/Excel/CSV otomatis masuk Arsip Permanen.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => setPreviewOpen(true)} className="rounded-xl text-xs font-semibold gap-1.5">
            <Eye className="h-4 w-4 text-indigo-600" /> Preview
          </Button>
          <Button type="button" variant="outline" onClick={handlePrint} className="rounded-xl text-xs font-semibold gap-1.5">
            <Printer className="h-4 w-4 text-slate-600" /> Cetak
          </Button>
          <Button
            type="button"
            disabled={exporting}
            onClick={() => void handlePublishAndDownload("PDF")}
            className="rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold gap-1.5"
          >
            <FileText className="h-4 w-4" /> PDF
          </Button>
          <Button
            type="button"
            disabled={exporting}
            onClick={() => void handlePublishAndDownload("XLSX")}
            className="rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold gap-1.5"
          >
            <FileSpreadsheet className="h-4 w-4" /> Excel (.xlsx)
          </Button>
          <Button
            type="button"
            disabled={exporting}
            onClick={() => void handlePublishAndDownload("CSV")}
            variant="outline"
            className="rounded-xl text-xs font-semibold gap-1.5 border-blue-200 text-blue-700 hover:bg-blue-50"
          >
            <Download className="h-4 w-4" /> CSV
          </Button>
        </div>
      </div>

      {/* Automatic Publisher Metadata Banner */}
      <Card className="rounded-2xl border-emerald-200 bg-emerald-50/40">
        <CardContent className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
          <div className="space-y-0.5">
            <div className="font-bold text-slate-900">
              Informasi Penerbit Otomatis: {dataset.publisher.displayName} • {dataset.publisher.role} ({dataset.publisher.scope})
            </div>
            <div className="text-slate-600">
              Tanggal &amp; Waktu Penerbitan (Asia/Jakarta): {dataset.publisher.issuedDateJakarta}, {dataset.publisher.issuedTimeJakarta}
            </div>
          </div>
          {dataset.publisher.profileIncomplete && (
            <Badge className="bg-amber-100 text-amber-800 border-amber-300 gap-1">
              <AlertCircle className="h-3.5 w-3.5" /> Profil pengurus belum lengkap
            </Badge>
          )}
        </CardContent>
      </Card>

      {/* Report Category Filter Pills */}
      <div className="bg-slate-100 p-1 rounded-2xl inline-flex flex-wrap gap-1">
        {(["Semua", "Administrasi", "Monitoring"] as const).map((grp) => (
          <button
            key={grp}
            type="button"
            onClick={() => setReportGroup(grp)}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all ${
              reportGroup === grp ? "bg-white text-emerald-800 shadow-sm" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            {grp === "Semua" ? "Semua Jenis Laporan (8)" : `Laporan ${grp}`}
          </button>
        ))}
      </div>

      {/* Report Type Selector (8 Outputs) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {visibleReportTypes.map((rt) => {
          const cat = getReportCategory(rt.value);
          return (
            <button
              key={rt.value}
              type="button"
              onClick={() => {
                setReportType(rt.value);
                setSelectedTemplateId("");
              }}
              className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer ${
                reportType === rt.value
                  ? "bg-emerald-50 border-emerald-500 shadow-sm"
                  : "bg-white border-slate-200 hover:border-slate-300"
              }`}
            >
              <div className="flex items-center justify-between gap-1.5 mb-1">
                <Badge
                  variant="outline"
                  className={`text-[10px] ${
                    cat === "Monitoring"
                      ? "text-indigo-700 border-indigo-200 bg-indigo-50"
                      : "text-emerald-700 border-emerald-200 bg-emerald-50"
                  }`}
                >
                  Laporan {cat}
                </Badge>
              </div>
              <div className="text-xs font-bold text-slate-900">{rt.label}</div>
              <div className="text-[11px] text-slate-500 mt-1 line-clamp-2">{rt.description}</div>
            </button>
          );
        })}
      </div>

      {/* Template & 10 Combination Filters */}
      <Card className="rounded-2xl border-slate-200 shadow-sm">
        <CardHeader className="p-4 pb-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <CardTitle className="text-sm font-bold">Filter Kombinasi &amp; Template Laporan</CardTitle>
            <CardDescription className="text-xs">
              Data pada tabel, preview, PDF, Excel, dan CSV dijamin 100% identik.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedTemplateId}
              onChange={(e) => setSelectedTemplateId(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold"
            >
              <option value="">Template Standar Bawaan</option>
              {availableTemplates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.namaTemplate} ({t.selectedColumns.length} kolom)
                </option>
              ))}
            </select>
            {actor.role !== "Viewer" && (
              <Button type="button" size="sm" variant="outline" onClick={handleOpenTemplateBuilder} className="rounded-xl text-xs gap-1">
                <Plus className="h-3.5 w-3.5" /> Buat Template Kustom
              </Button>
            )}
            {selectedTemplateId && !selectedTemplateId.startsWith("std-") && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  deleteCustomReportTemplate(actor, selectedTemplateId);
                  setSelectedTemplateId("");
                  refresh();
                  toast.info("Template kustom dihapus.");
                }}
                className="text-rose-600 h-8 px-2"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        </CardHeader>

        <CardContent className="p-4 pt-2 space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
            <select
              value={filter.desaId}
              onChange={(e) => setFilter((f) => ({ ...f, desaId: e.target.value, kelompokId: "Semua" }))}
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold"
            >
              <option value="Semua">1. Semua Desa Internal</option>
              {desas.map((d) => (
                <option key={d.id} value={d.id}>{formatDesaDisplayName(d.nama)}</option>
              ))}
            </select>

            <select
              value={filter.kelompokId}
              onChange={(e) => setFilter((f) => ({ ...f, kelompokId: e.target.value }))}
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold"
            >
              <option value="Semua">2. Semua Kelompok</option>
              {kelompoks
                .filter((k) => filter.desaId === "Semua" || k.desaId === filter.desaId)
                .map((k) => (
                  <option key={k.id} value={k.id}>{formatKelompokDisplayName(k.namaKelompok)}</option>
                ))}
            </select>

            <select
              value={filter.kategoriUsia}
              onChange={(e) => setFilter((f) => ({ ...f, kategoriUsia: e.target.value }))}
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold"
            >
              <option value="Semua">3. Semua Kategori Usia</option>
              {ALL_AGE_CATEGORIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>

            <select
              value={filter.jenisKelamin}
              onChange={(e) => setFilter((f) => ({ ...f, jenisKelamin: e.target.value }))}
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold"
            >
              <option value="Semua">4. Semua Gender</option>
              <option value="Laki-laki">Laki-laki</option>
              <option value="Perempuan">Perempuan</option>
            </select>

            <select
              value={filter.pendidikanFilter}
              onChange={(e) => setFilter((f) => ({ ...f, pendidikanFilter: e.target.value }))}
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold"
            >
              <option value="Semua">5. Semua Pendidikan</option>
              <option value="Ada Pendidikan">Ada Sekolah / Kelas</option>
              <option value="Belum Ada Pendidikan">Belum Ada Pendidikan</option>
            </select>

            <Input
              placeholder="6. Nama Sekolah..."
              value={filter.namaSekolah}
              onChange={(e) => setFilter((f) => ({ ...f, namaSekolah: e.target.value }))}
              className="rounded-xl text-xs h-9"
            />

            <Input
              placeholder="7. Kelas..."
              value={filter.kelas}
              onChange={(e) => setFilter((f) => ({ ...f, kelas: e.target.value }))}
              className="rounded-xl text-xs h-9"
            />

            <select
              value={filter.statusJamaah}
              onChange={(e) => setFilter((f) => ({ ...f, statusJamaah: e.target.value }))}
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold"
            >
              <option value="Semua">8. Semua Status</option>
              {ALL_JAMAAH_STATUSES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>

            <select
              value={filter.period.preset}
              onChange={(e) =>
                setFilter((f) => ({ ...f, period: { ...f.period, preset: e.target.value as PeriodPreset } }))
              }
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold"
            >
              {PERIOD_PRESET_OPTIONS.map((p) => (
                <option key={p.value} value={p.value}>9. {p.label}</option>
              ))}
            </select>

            <select
              value={filter.period.year || 2026}
              onChange={(e) =>
                setFilter((f) => ({ ...f, period: { ...f.period, year: Number(e.target.value) } }))
              }
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold"
            >
              {[2024, 2025, 2026, 2027].map((y) => (
                <option key={y} value={y}>Tahun {y}</option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <select
              value={filter.jenisKegiatan}
              onChange={(e) => setFilter((f) => ({ ...f, jenisKegiatan: e.target.value }))}
              className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold"
            >
              <option value="Semua">10. Semua Jenis Kegiatan Presensi</option>
              {ALL_ACTIVITY_CATEGORIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>

            {filter.period.preset === "CUSTOM" && (
              <div className="flex items-center gap-2 text-xs">
                <Input
                  type="date"
                  value={filter.period.customStart || periodRange.startDate}
                  onChange={(e) => setFilter((f) => ({ ...f, period: { ...f.period, customStart: e.target.value } }))}
                  className="h-9 text-xs"
                />
                <span>s/d</span>
                <Input
                  type="date"
                  value={filter.period.customEnd || periodRange.endDate}
                  onChange={(e) => setFilter((f) => ({ ...f, period: { ...f.period, customEnd: e.target.value } }))}
                  className="h-9 text-xs"
                />
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Output Table (Consistent with Preview & Export) */}
      <Card className="rounded-2xl border-slate-200 shadow-sm overflow-hidden">
        <CardHeader className="p-4 bg-slate-50 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <CardTitle className="text-sm font-bold text-slate-900">{dataset.title}</CardTitle>
            <CardDescription className="text-xs">
              {dataset.periodLabel} • Total baris: <strong>{dataset.rows.length}</strong>
            </CardDescription>
          </div>
          <Badge variant="outline" className="text-[11px] bg-white">
            {dataset.columns.length} kolom aktif
          </Badge>
        </CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left text-slate-700">
            <thead className="bg-slate-50 text-slate-500 uppercase border-b border-slate-200">
              <tr>
                {dataset.showRowNumbers && <th className="px-3 py-2.5">No</th>}
                {dataset.columns.map((c) => (
                  <th key={c.key} className="px-3 py-2.5 whitespace-nowrap">{c.label}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginatedRows.length === 0 ? (
                <tr>
                  <td colSpan={dataset.columns.length + (dataset.showRowNumbers ? 1 : 0)} className="px-4 py-10 text-center text-slate-400">
                    Tidak ada data yang cocok dengan kombinasi filter.
                  </td>
                </tr>
              ) : (
                paginatedRows.map((row, idx) => {
                  const rowNum = (currentPage - 1) * pageSize + idx + 1;
                  return (
                    <tr key={rowNum} className="hover:bg-slate-50/70">
                      {dataset.showRowNumbers && <td className="px-3 py-2 font-mono text-slate-400">{rowNum}</td>}
                      {dataset.columns.map((c) => (
                        <td key={c.key} className="px-3 py-2">{String(row[c.key] ?? "-")}</td>
                      ))}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        {dataset.rows.length > 0 && (
          <div className="px-4 py-3 border-t border-slate-100 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-600">
            <div className="flex flex-wrap items-center gap-2">
              <span>
                Menampilkan <strong>{(currentPage - 1) * pageSize + 1}</strong>–
                <strong>{Math.min(currentPage * pageSize, dataset.rows.length)}</strong> dari{" "}
                <strong>{dataset.rows.length}</strong> baris (ekspor mencakup seluruh baris)
              </span>
              <select
                aria-label="Jumlah baris laporan per halaman"
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value) as 25 | 50 | 100)}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-700"
              >
                <option value={25}>25 / halaman</option>
                <option value={50}>50 / halaman</option>
                <option value={100}>100 / halaman</option>
              </select>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={currentPage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="h-7 px-2.5 text-xs rounded-lg"
              >
                Sebelumnya
              </Button>
              <span className="px-1.5 font-semibold">Hal {currentPage} / {totalPages}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={currentPage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="h-7 px-2.5 text-xs rounded-lg"
              >
                Berikutnya
              </Button>
            </div>
          </div>
        )}
      </Card>

      {/* Preview Modal */}
      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="sm:max-w-4xl rounded-2xl max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{dataset.title}</DialogTitle>
            <DialogDescription className="text-xs">
              Preview Dokumen Sebelum Diterbitkan (Desain Sederhana &amp; Bersih)
            </DialogDescription>
          </DialogHeader>
          <div className="border border-slate-200 rounded-xl p-5 bg-white space-y-4 text-xs">
            <div className="border-b pb-3 space-y-1">
              <div className="text-base font-bold text-slate-900">{dataset.title}</div>
              <div className="text-slate-600">Periode: {dataset.periodLabel}</div>
              <div className="text-slate-600">
                Diterbitkan: {dataset.publisher.issuedDateJakarta}, {dataset.publisher.issuedTimeJakarta} • Oleh: {dataset.publisher.displayName} ({dataset.publisher.role} - {dataset.publisher.scope})
              </div>
              <div className="text-slate-500">Filter: {dataset.filterSummaryText}</div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse border border-slate-200">
                <thead className="bg-emerald-600 text-white">
                  <tr>
                    {dataset.showRowNumbers && <th className="border border-emerald-500 p-2 text-left">No</th>}
                    {dataset.columns.map((c) => (
                      <th key={c.key} className="border border-emerald-500 p-2 text-left">{c.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {paginatedPreviewRows.map((row, idx) => {
                    const rowNum = (currentPreviewPage - 1) * pageSize + idx + 1;
                    return (
                      <tr key={rowNum} className={idx % 2 === 1 ? "bg-slate-50" : "bg-white"}>
                        {dataset.showRowNumbers && <td className="border border-slate-200 p-2">{rowNum}</td>}
                        {dataset.columns.map((c) => (
                          <td key={c.key} className="border border-slate-200 p-2">{String(row[c.key] ?? "-")}</td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {dataset.rows.length > pageSize && (
              <div className="flex items-center justify-between text-[11px] text-slate-600 pt-1">
                <span>
                  Preview baris {(currentPreviewPage - 1) * pageSize + 1}–{Math.min(currentPreviewPage * pageSize, dataset.rows.length)} dari {dataset.rows.length}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button type="button" size="sm" variant="outline" disabled={currentPreviewPage <= 1} onClick={() => setPreviewPage((p) => Math.max(1, p - 1))} className="h-7 text-[11px]">
                    Sebelumnya
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={currentPreviewPage >= previewTotalPages} onClick={() => setPreviewPage((p) => Math.min(previewTotalPages, p + 1))} className="h-7 text-[11px]">
                    Berikutnya
                  </Button>
                </div>
              </div>
            )}

            <div className="pt-2 border-t text-[11px] text-slate-500 flex justify-between">
              <span>Dokumen dihasilkan dari aplikasi Database Jama'ah</span>
              <span>Total: {dataset.rows.length} baris</span>
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => window.print()} className="text-xs gap-1.5 rounded-xl">
              <Printer className="h-3.5 w-3.5" /> Cetak Sekarang
            </Button>
            <Button onClick={() => void handlePublishAndDownload("PDF")} className="bg-rose-600 text-white text-xs gap-1.5 rounded-xl">
              <FileText className="h-3.5 w-3.5" /> Terbitkan &amp; Unduh PDF
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Custom Template Builder Modal */}
      <Dialog open={tplDialogOpen} onOpenChange={setTplDialogOpen}>
        <DialogContent className="sm:max-w-lg rounded-2xl max-h-[85dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Buat Template Laporan Kustom</DialogTitle>
            <DialogDescription className="text-xs">
              Pilih dan atur urutan kolom yang ditampilkan sesuai kewenangan peran Anda ({actor.role}).
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveTemplate} className="space-y-4 text-xs">
            <div className="space-y-1">
              <label className="font-bold text-slate-700">Nama Template *</label>
              <Input
                required
                placeholder="Contoh: Daftar Ringkas per Kelompok"
                value={tplName}
                onChange={(e) => setTplName(e.target.value)}
              />
            </div>

            <div className="space-y-1">
              <label className="font-bold text-slate-700">Orientasi PDF</label>
              <select
                value={tplOrientation}
                onChange={(e) => setTplOrientation(e.target.value as "portrait" | "landscape")}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
              >
                <option value="landscape">Landscape (Melebar)</option>
                <option value="portrait">Portrait (Tegak)</option>
              </select>
            </div>

            <div className="space-y-2">
              <label className="font-bold text-slate-700 block">Pilih &amp; Urutkan Kolom ({tplCols.length} dipilih)</label>
              <div className="space-y-1.5 max-h-[220px] overflow-y-auto border rounded-xl p-2 bg-slate-50">
                {tplCols.map((key, idx) => {
                  const def = allowedColumns.find((c) => c.key === key);
                  if (!def) return null;
                  return (
                    <div key={key} className="flex items-center justify-between bg-white p-2 rounded-lg border">
                      <label className="flex items-center gap-2 font-semibold cursor-pointer">
                        <input type="checkbox" checked onChange={() => toggleTplCol(key)} />
                        <span>{def.label}</span>
                      </label>
                      <div className="flex gap-1">
                        <Button type="button" size="icon" variant="ghost" className="h-6 w-6" onClick={() => moveTplCol(idx, -1)}>
                          <ArrowUp className="h-3 w-3" />
                        </Button>
                        <Button type="button" size="icon" variant="ghost" className="h-6 w-6" onClick={() => moveTplCol(idx, 1)}>
                          <ArrowDown className="h-3 w-3" />
                        </Button>
                      </div>
                    </div>
                  );
                })}
                {allowedColumns
                  .filter((c) => !tplCols.includes(c.key))
                  .map((c) => (
                    <div key={c.key} className="flex items-center bg-white/60 p-2 rounded-lg border border-dashed">
                      <label className="flex items-center gap-2 text-slate-500 cursor-pointer">
                        <input type="checkbox" checked={false} onChange={() => toggleTplCol(c.key)} />
                        <span>{c.label} (tersembunyi)</span>
                      </label>
                    </div>
                  ))}
              </div>
            </div>

            <Button type="submit" className="w-full bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl gap-1.5">
              <Save className="h-4 w-4" /> Simpan Template Kustom
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
