import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Archive, CheckCircle2, Download, Eye, HardDrive, Search, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  fetchArchiveDetailFromServer,
  fetchArchiveDownloadFromServer,
  getBrowserJamaahActor,
  syncJamaahActionToServer,
  triggerBrowserDownload,
} from "@/lib/jamaah/actorClient";
import { formatJakartaDate, formatJakartaTime } from "@/lib/jamaah/ageAndPeriod";
import { isSuperadminActor } from "@/lib/jamaah/jamaahService";
import {
  ADMIN_REPORT_TYPES,
  base64ToUint8,
  deleteArchiveBySuperadmin,
  getArchiveSnapshotFromCache,
  getArchiveStorageStats,
  getInMemoryArchivePayload,
  getScopedReportArchives,
  verifyArchiveIntegrity,
} from "@/lib/jamaah/reportingEngine";
import type { ReportArchiveRecord } from "@/lib/jamaah/types";

interface ArsipLaporanPanelProps {
  userRole: string;
}

export function ArsipLaporanPanel({ userRole }: ArsipLaporanPanelProps) {
  const actor = useMemo(() => getBrowserJamaahActor(userRole), [userRole]);
  const isSuper = isSuperadminActor(actor);

  const [tick, setTick] = useState(0);
  const refresh = () => setTick((t) => t + 1);

  const [search, setSearch] = useState("");
  const [jenisFilter, setJenisFilter] = useState("Semua");
  const [formatFilter, setFormatFilter] = useState("Semua");

  const archives = useMemo(
    () => getScopedReportArchives(actor, { search, jenisLaporan: jenisFilter, format: formatFilter }),
    [actor, search, jenisFilter, formatFilter, tick]
  );
  const storageStats = useMemo(() => getArchiveStorageStats(), [tick]);

  const [previewArchive, setPreviewArchive] = useState<ReportArchiveRecord | null>(null);
  const [previewSnapshotRows, setPreviewSnapshotRows] = useState<Record<string, string | number>[]>([]);
  const [previewColumns, setPreviewColumns] = useState<{ key: string; label: string }[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewPage, setPreviewPage] = useState(1);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ReportArchiveRecord | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [deleteReason, setDeleteReason] = useState("");

  const handleOpenPreview = async (arc: ReportArchiveRecord) => {
    setPreviewArchive(arc);
    setPreviewPage(1);
    setPreviewError(null);
    setPreviewColumns(arc.columnsSnapshot || []);
    const localRows = getArchiveSnapshotFromCache(arc);
    if (localRows.length > 0) {
      setPreviewSnapshotRows(localRows);
      setPreviewLoading(false);
      return;
    }
    setPreviewSnapshotRows([]);
    setPreviewLoading(true);
    const res = await fetchArchiveDetailFromServer(arc.id);
    setPreviewLoading(false);
    if (!res.ok) {
      setPreviewError(res.error || "Snapshot arsip tidak tersedia.");
      return;
    }
    setPreviewSnapshotRows(res.dataSnapshot || []);
    if (res.columnsSnapshot && res.columnsSnapshot.length > 0) {
      setPreviewColumns(res.columnsSnapshot);
    }
  };

  const resolveArchiveBase64 = async (arc: ReportArchiveRecord): Promise<{ b64?: string; fileName?: string; mimeType?: string; error?: string }> => {
    const localB64 = arc.fileBase64Content || getInMemoryArchivePayload(arc.id)?.fileBase64Content;
    if (localB64) {
      const ext = arc.formatFile.toLowerCase();
      const mime =
        arc.mimeType ||
        (arc.formatFile === "PDF"
          ? "application/pdf"
          : arc.formatFile === "XLSX"
          ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          : "text/csv;charset=utf-8;");
      return {
        b64: localB64,
        fileName: arc.fileName || `${arc.id}_${arc.jenisLaporan.toLowerCase()}.${ext}`,
        mimeType: mime,
      };
    }
    const remote = await fetchArchiveDownloadFromServer(arc.id);
    if (!remote.ok || !remote.fileBase64Content) {
      return { error: remote.error || "Payload arsip tidak tersedia di Storage." };
    }
    return {
      b64: remote.fileBase64Content,
      fileName: remote.fileName,
      mimeType: remote.mimeType,
    };
  };

  const handleRedownload = async (arc: ReportArchiveRecord) => {
    setDownloadingId(arc.id);
    try {
      const resolved = await resolveArchiveBase64(arc);
      if (!resolved.b64) {
        toast.error(resolved.error || "Payload arsip tidak tersedia.");
        return;
      }
      const bytes = base64ToUint8(resolved.b64);
      const mime =
        resolved.mimeType ||
        (arc.formatFile === "PDF"
          ? "application/pdf"
          : arc.formatFile === "XLSX"
          ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          : "text/csv;charset=utf-8;");
      const ext = arc.formatFile.toLowerCase();
      triggerBrowserDownload(bytes, resolved.fileName || `${arc.id}_${arc.jenisLaporan.toLowerCase()}.${ext}`, mime);
      toast.success(`Mengunduh ulang arsip snapshot ${arc.id}.${ext}`);
    } finally {
      setDownloadingId(null);
    }
  };

  const handleVerifyChecksum = async (arc: ReportArchiveRecord) => {
    const resolved = await resolveArchiveBase64(arc);
    if (!resolved.b64) {
      toast.error(resolved.error || "Berkas arsip belum tersedia untuk verifikasi.");
      return;
    }
    const res = await verifyArchiveIntegrity({ ...arc, fileBase64Content: resolved.b64 });
    if (res.valid) {
      toast.success(`Integritas arsip ${arc.id} VALID (SHA-256 cocok).`);
    } else {
      toast.error(`Peringatan: Checksum arsip ${arc.id} tidak cocok atau file korup!`);
    }
  };

  const handleConfirmDelete = (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteTarget) return;
    try {
      deleteArchiveBySuperadmin(actor, deleteTarget.id, deleteConfirmText, deleteReason);
      void syncJamaahActionToServer({
        action: "DELETE_ARCHIVE",
        archiveId: deleteTarget.id,
        confirmationText: deleteConfirmText,
        reason: deleteReason,
      });
      toast.success(`Arsip ${deleteTarget.id} dihapus secara manual oleh Superadmin (audit log tercatat).`);
      setDeleteTarget(null);
      setDeleteConfirmText("");
      setDeleteReason("");
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menghapus arsip.");
    }
  };

  return (
    <div className="space-y-6 text-left">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-slate-900">
            Riwayat &amp; Arsip Laporan Permanen
          </h2>
          <p className="text-slate-500 text-sm">
            Setiap dokumen tersimpan sebagai snapshot permanen saat penerbitan dengan ID unik RPT-YYYYMMDD-XXXX dan checksum SHA-256. Tidak ada penghapusan otomatis.
          </p>
        </div>

        <Card className="p-3.5 rounded-2xl border-slate-200 min-w-[260px]">
          <div className="flex items-center justify-between text-xs font-bold text-slate-700">
            <span className="flex items-center gap-1.5">
              <HardDrive className="h-4 w-4 text-emerald-600" /> Kapasitas Arsip
            </span>
            <span>{storageStats.usagePercent}%</span>
          </div>
          <div className="h-2 bg-slate-100 rounded-full overflow-hidden mt-2">
            <div
              className={`h-full rounded-full ${storageStats.usagePercent >= 80 ? "bg-rose-500" : "bg-emerald-500"}`}
              style={{ width: `${Math.max(2, storageStats.usagePercent)}%` }}
            />
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            {storageStats.totalFiles} arsip • {(storageStats.usedBytes / 1024).toFixed(1)} KB terpakai
          </div>
        </Card>
      </div>

      {/* Search & Filter */}
      <Card className="rounded-2xl border-slate-200 shadow-sm">
        <CardContent className="p-4 flex flex-col md:flex-row gap-3">
          <div className="flex-1 relative">
            <Search className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
            <Input
              placeholder="Cari ID laporan (RPT-...), nama laporan, atau pengurus penerbit..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 rounded-xl text-sm"
            />
          </div>
          <select
            value={jenisFilter}
            onChange={(e) => setJenisFilter(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
          >
            <option value="Semua">Semua Jenis Laporan</option>
            {ADMIN_REPORT_TYPES.map((r) => (
              <option key={r.value} value={r.value}>{r.label}</option>
            ))}
          </select>
          <select
            value={formatFilter}
            onChange={(e) => setFormatFilter(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
          >
            <option value="Semua">Semua Format</option>
            <option value="PDF">PDF</option>
            <option value="XLSX">XLSX</option>
            <option value="CSV">CSV</option>
          </select>
        </CardContent>
      </Card>

      {/* Archive List */}
      <Card className="rounded-2xl border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left text-slate-700">
            <thead className="bg-slate-50 uppercase text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">ID Laporan</th>
                <th className="px-4 py-3">Nama &amp; Jenis Laporan</th>
                <th className="px-4 py-3">Format &amp; Ukuran</th>
                <th className="px-4 py-3">Penerbit &amp; Wilayah</th>
                <th className="px-4 py-3">Waktu Terbit (WIB)</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {archives.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-12 text-center text-slate-400">
                    Belum ada arsip laporan yang diterbitkan sesuai hak akses Anda. Terbitkan laporan dari menu Administrasi &amp; Laporan.
                  </td>
                </tr>
              ) : (
                archives.map((arc) => (
                  <tr key={arc.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-mono font-bold text-slate-900 whitespace-nowrap">
                      {arc.id}
                      <span className="block text-[10px] font-normal text-slate-400">
                        SHA256: {arc.fileChecksumSha256.slice(0, 12)}...
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-bold text-slate-900">{arc.namaLaporan}</div>
                      <div className="text-[11px] text-slate-500">{arc.periodeLabel} • {arc.rowCount} baris</div>
                    </td>
                    <td className="px-4 py-3">
                      <Badge variant="outline" className="font-bold">{arc.formatFile}</Badge>
                      <span className="block text-[10px] text-slate-400 mt-0.5">
                        {(arc.fileSizeBytes / 1024).toFixed(1)} KB
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-800">{arc.publisherName}</div>
                      <div className="text-[11px] text-slate-500">{arc.publisherRole} • {arc.publisherScope}</div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div>{formatJakartaDate(arc.createdAt)}</div>
                      <div className="text-[11px] text-slate-400">{formatJakartaTime(arc.createdAt)}</div>
                    </td>
                    <td className="px-4 py-3">
                      <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200">{arc.statusProses}</Badge>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap space-x-1">
                      <Button type="button" size="icon" variant="ghost" className="h-8 w-8 text-indigo-600" onClick={() => void handleOpenPreview(arc)} title="Preview Snapshot Historis">
                        <Eye className="h-4 w-4" />
                      </Button>
                      <Button type="button" size="icon" variant="ghost" className="h-8 w-8 text-emerald-600" onClick={() => void handleVerifyChecksum(arc)} title="Verifikasi Integritas SHA-256">
                        <ShieldCheck className="h-4 w-4" />
                      </Button>
                      <Button type="button" size="icon" variant="ghost" className="h-8 w-8 text-slate-700" disabled={downloadingId === arc.id} onClick={() => void handleRedownload(arc)} title="Unduh Kembali">
                        <Download className="h-4 w-4" />
                      </Button>
                      {isSuper && (
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="h-8 w-8 text-rose-600"
                          onClick={() => {
                            setDeleteTarget(arc);
                            setDeleteConfirmText("");
                            setDeleteReason("");
                          }}
                          title="Hapus Manual (Khusus Superadmin)"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Immutable Historical Snapshot Preview Modal */}
      <Dialog open={!!previewArchive} onOpenChange={(o) => !o && setPreviewArchive(null)}>
        <DialogContent className="sm:max-w-4xl rounded-2xl max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Snapshot Historis Arsip: {previewArchive?.id}</DialogTitle>
            <DialogDescription className="text-xs">
              Menampilkan data tepat seperti saat laporan diterbitkan (tidak berubah meskipun data jama'ah terbaru telah dimutakhirkan).
            </DialogDescription>
          </DialogHeader>
          {previewArchive && (
            <div className="space-y-4 text-xs">
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-1">
                <div className="font-bold text-slate-900">{previewArchive.namaLaporan}</div>
                <div>Periode: {previewArchive.periodeLabel}</div>
                <div>Penerbit: {previewArchive.publisherName} ({previewArchive.publisherRole} — {previewArchive.publisherScope})</div>
                <div className="font-mono text-[11px] text-slate-500">Checksum SHA-256: {previewArchive.fileChecksumSha256}</div>
              </div>
              {previewLoading ? (
                <div className="py-10 text-center text-slate-500">Memuat snapshot historis dari server...</div>
              ) : previewError ? (
                <div className="py-8 text-center text-rose-600 font-semibold">{previewError}</div>
              ) : (
                <>
                  <div className="overflow-x-auto border rounded-xl">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-100 border-b">
                        <tr>
                          <th className="p-2">No</th>
                          {previewColumns.map((c) => (
                            <th key={c.key} className="p-2">{c.label}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {previewSnapshotRows.length === 0 ? (
                          <tr>
                            <td colSpan={previewColumns.length + 1} className="p-6 text-center text-slate-400">
                              Snapshot baris kosong.
                            </td>
                          </tr>
                        ) : (
                          previewSnapshotRows
                            .slice((previewPage - 1) * 25, previewPage * 25)
                            .map((row, idx) => (
                              <tr key={(previewPage - 1) * 25 + idx}>
                                <td className="p-2">{(previewPage - 1) * 25 + idx + 1}</td>
                                {previewColumns.map((c) => (
                                  <td key={c.key} className="p-2">{String(row[c.key] ?? "-")}</td>
                                ))}
                              </tr>
                            ))
                        )}
                      </tbody>
                    </table>
                  </div>
                  {previewSnapshotRows.length > 25 && (
                    <div className="flex items-center justify-between text-xs text-slate-600">
                      <span>
                        Baris {Math.min((previewPage - 1) * 25 + 1, previewSnapshotRows.length)}–
                        {Math.min(previewPage * 25, previewSnapshotRows.length)} dari {previewSnapshotRows.length}
                      </span>
                      <div className="flex gap-1.5">
                        <Button type="button" size="sm" variant="outline" disabled={previewPage <= 1} onClick={() => setPreviewPage((p) => Math.max(1, p - 1))} className="h-7 text-xs">
                          Sebelumnya
                        </Button>
                        <Button type="button" size="sm" variant="outline" disabled={previewPage * 25 >= previewSnapshotRows.length} onClick={() => setPreviewPage((p) => p + 1)} className="h-7 text-xs">
                          Berikutnya
                        </Button>
                      </div>
                    </div>
                  )}
                </>
              )}
              <div className="flex justify-end">
                <Button disabled={downloadingId === previewArchive.id} onClick={() => void handleRedownload(previewArchive)} className="bg-emerald-600 text-white rounded-xl text-xs gap-1.5">
                  <Download className="h-3.5 w-3.5" /> Unduh File Arsip ({previewArchive.formatFile})
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Superadmin-only Manual Delete Confirmation Modal */}
      <Dialog open={!!deleteTarget} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-rose-700">Konfirmasi Khusus Hapus Arsip Permanen</DialogTitle>
            <DialogDescription className="text-xs">
              Penghapusan arsip hanya diizinkan untuk Superadmin dan akan dicatat permanen pada Audit Log.
            </DialogDescription>
          </DialogHeader>
          {deleteTarget && (
            <form onSubmit={handleConfirmDelete} className="space-y-3 text-xs">
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-900">
                Ketik persis <strong className="font-mono">HAPUS {deleteTarget.id}</strong> untuk melanjutkan.
              </div>
              <Input
                required
                placeholder={`HAPUS ${deleteTarget.id}`}
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
              />
              <Input
                required
                placeholder="Alasan penghapusan (wajib minimal 5 karakter)..."
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
              />
              <Button type="submit" variant="destructive" className="w-full rounded-xl text-xs">
                Hapus Arsip &amp; Catat Audit Log
              </Button>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
