import React, { useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AlertTriangle, CheckCircle2, GitMerge, ShieldCheck, Users, XCircle, FileWarning, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { getBrowserJamaahActor, syncJamaahActionToServer } from "@/lib/jamaah/actorClient";
import {
  formatDateDDMMYYYY,
  formatDesaDisplayName,
  formatKelompokDisplayName,
} from "@/lib/jamaah/displayFormat";
import {
  dismissDuplicateCandidate,
  mergeDuplicateJamaah,
  runDataQualityScanAsync,
  type DataQualityDashboardSummary,
  type DuplicateCandidatePair,
} from "@/lib/jamaah/dataQualityEngine";
import { isGlobalOrDaerahAdmin, isSuperadminActor } from "@/lib/jamaah/jamaahService";

interface DataQualityCenterPanelProps {
  userRole: string;
  onNavigateToAdministrasi?: () => void;
}

export function DataQualityCenterPanel({ userRole, onNavigateToAdministrasi }: DataQualityCenterPanelProps) {
  const actor = useMemo(() => getBrowserJamaahActor(userRole), [userRole]);
  const canApproveMerge = isSuperadminActor(actor) || isGlobalOrDaerahAdmin(actor);
  const canReview = canApproveMerge || actor.role.toLowerCase().includes("desa");

  const [tick, setTick] = useState(0);
  const [forceRescan, setForceRescan] = useState(false);
  const [isScanning, setIsScanning] = useState(true);
  const [scan, setScan] = useState<DataQualityDashboardSummary>({
    totalRecords: 0,
    totalComplete: 0,
    totalIncomplete: 0,
    duplicateCandidatesCount: 0,
    invalidDobCount: 0,
    invalidGroupCount: 0,
    needsReviewCount: 0,
    qualityPercentage: 100,
    duplicatePairs: [],
    issues: [],
    incompleteRecords: [],
  });

  const refresh = (force = false) => {
    setForceRescan(force);
    setTick((t) => t + 1);
  };

  useEffect(() => {
    let active = true;
    setIsScanning(true);
    void runDataQualityScanAsync(actor, undefined, { forceRefresh: forceRescan }).then((res) => {
      if (!active) return;
      setScan(res);
      setIsScanning(false);
      setForceRescan(false);
    });
    return () => {
      active = false;
    };
  }, [actor, tick]);

  const [tablePage, setTablePage] = useState(1);
  const PAGE_SIZE = 25;
  const [activeTab, setActiveTab] = useState<
    "duplicates" | "dob" | "group" | "incomplete" | "recommendations"
  >("duplicates");
  const [selectedPair, setSelectedPair] = useState<DuplicateCandidatePair | null>(null);
  const [primaryChoiceId, setPrimaryChoiceId] = useState<string>("");
  const [mergeReason, setMergeReason] = useState("");

  const handleOpenReview = (pair: DuplicateCandidatePair) => {
    setSelectedPair(pair);
    setPrimaryChoiceId(pair.primary.id);
    setMergeReason("");
  };

  const handleConfirmMerge = () => {
    if (!selectedPair) return;
    const secondaryId =
      primaryChoiceId === selectedPair.primary.id
        ? selectedPair.candidate.id
        : selectedPair.primary.id;
    try {
      mergeDuplicateJamaah(actor, {
        issueId: selectedPair.issueId,
        primaryId: primaryChoiceId,
        secondaryId,
        reason: mergeReason || "Verifikasi manual pengurus: data milik orang yang sama",
      });
      void syncJamaahActionToServer({
        action: "MERGE_DUPLICATE",
        issueId: selectedPair.issueId,
        primaryId: primaryChoiceId,
        secondaryId,
        reason: mergeReason,
      });
      toast.success("Penggabungan data selesai. ID utama dipertahankan & ID lama disimpan sebagai alias.");
      setSelectedPair(null);
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menggabungkan data.");
    }
  };

  const handleDismiss = (pair: DuplicateCandidatePair) => {
    try {
      dismissDuplicateCandidate(actor, pair.issueId, "Dinyatakan berbeda oleh pengurus");
      void syncJamaahActionToServer({
        action: "DISMISS_DUPLICATE",
        issueId: pair.issueId,
        notes: "Dinyatakan berbeda oleh pengurus",
      });
      toast.info("Kandidat duplikat ditandai sebagai bukan duplikat.");
      setSelectedPair(null);
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan keputusan.");
    }
  };

  const dobIssues = scan.issues.filter((i) => i.issueType === "INVALID_DOB");
  const groupIssues = scan.issues.filter(
    (i) => i.issueType === "INVALID_GROUP" || i.issueType === "INACTIVE_GROUP_MEMBER"
  );
  const biodataRecommendations = scan.incompleteRecords.map(({ jamaah, missingFields }) => ({
    id: `rec-bio-${jamaah.id}`,
    kategori: "Kelengkapan Biodata",
    subjek: `${jamaah.namaLengkap} (${jamaah.nisInternal}) — ${formatKelompokDisplayName(jamaah.namaKelompok)}`,
    rekomendasi: `Lengkapi field: ${missingFields.join(", ")} pada subfitur Administrasi Jama'ah.`,
  }));

  return (
    <div className="space-y-6 text-left">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-xl font-bold text-slate-900">Data Quality &amp; Validation Center</h3>
          <p className="text-slate-500 text-xs sm:text-sm">
            Pemantauan kualitas database jama&apos;ah: deteksi duplikasi, validasi biodata, validasi kelompok, validasi tanggal lahir, kelengkapan data, serta rekomendasi perbaikan. Tidak pernah menghapus data secara otomatis.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={isScanning}
          onClick={() => refresh(true)}
          className="rounded-xl text-xs font-semibold gap-1.5 shrink-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isScanning ? "animate-spin" : ""}`} />
          {isScanning ? "Memindai..." : "Pindai Ulang Kualitas Data"}
        </Button>
      </div>

      {/* KPI Dashboard */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        <Card className="p-4 rounded-2xl border-slate-200">
          <div className="text-xs font-semibold text-slate-500">Kualitas Data</div>
          <div className="text-2xl font-bold text-emerald-700 mt-1">{scan.qualityPercentage}%</div>
          <div className="text-[11px] text-slate-400 mt-0.5">{scan.totalRecords} total jama&apos;ah</div>
        </Card>
        <Card className="p-4 rounded-2xl border-slate-200">
          <div className="text-xs font-semibold text-slate-500">Data Lengkap</div>
          <div className="text-2xl font-bold text-slate-900 mt-1">{scan.totalComplete}</div>
          <div className="text-[11px] text-emerald-600 mt-0.5">Memenuhi standar</div>
        </Card>
        <Card className="p-4 rounded-2xl border-slate-200">
          <div className="text-xs font-semibold text-slate-500">Belum Lengkap</div>
          <div className="text-2xl font-bold text-amber-700 mt-1">{scan.totalIncomplete}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">Perlu dilengkapi</div>
        </Card>
        <Card className="p-4 rounded-2xl border-slate-200">
          <div className="text-xs font-semibold text-slate-500">Kandidat Duplikat</div>
          <div className="text-2xl font-bold text-rose-600 mt-1">{scan.duplicateCandidatesCount}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">Menunggu review</div>
        </Card>
        <Card className="p-4 rounded-2xl border-slate-200">
          <div className="text-xs font-semibold text-slate-500">Tanggal / Kelompok</div>
          <div className="text-2xl font-bold text-rose-700 mt-1">{scan.invalidDobCount + scan.invalidGroupCount}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">Temuan validasi</div>
        </Card>
        <Card className="p-4 rounded-2xl border-slate-200">
          <div className="text-xs font-semibold text-slate-500">Rekomendasi Aktif</div>
          <div className="text-2xl font-bold text-indigo-700 mt-1">{scan.needsReviewCount}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">Butuh tindak lanjut</div>
        </Card>
      </div>

      {/* Sub Tabs */}
      <div className="bg-slate-100 p-1 rounded-2xl inline-flex flex-wrap gap-1">
        <button
          type="button"
          onClick={() => { setActiveTab("duplicates"); setTablePage(1); }}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all ${
            activeTab === "duplicates" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"
          }`}
        >
          Deteksi Duplikasi ({scan.duplicatePairs.length})
        </button>
        <button
          type="button"
          onClick={() => { setActiveTab("dob"); setTablePage(1); }}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all ${
            activeTab === "dob" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"
          }`}
        >
          Validasi Tanggal Lahir ({dobIssues.length})
        </button>
        <button
          type="button"
          onClick={() => { setActiveTab("group"); setTablePage(1); }}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all ${
            activeTab === "group" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"
          }`}
        >
          Validasi Kelompok ({groupIssues.length})
        </button>
        <button
          type="button"
          onClick={() => { setActiveTab("incomplete"); setTablePage(1); }}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all ${
            activeTab === "incomplete" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"
          }`}
        >
          Validasi Biodata &amp; Kelengkapan ({scan.incompleteRecords.length})
        </button>
        <button
          type="button"
          onClick={() => { setActiveTab("recommendations"); setTablePage(1); }}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all ${
            activeTab === "recommendations" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"
          }`}
        >
          Rekomendasi Perbaikan ({scan.issues.length + biodataRecommendations.length})
        </button>
      </div>

      {activeTab === "duplicates" && (
        <div className="space-y-3">
          {scan.duplicatePairs.length === 0 ? (
            <Card className="p-8 text-center rounded-2xl border-slate-200">
              <CheckCircle2 className="h-8 w-8 text-emerald-600 mx-auto mb-2" />
              <div className="text-sm font-bold text-slate-800">Tidak ada kandidat duplikasi terdeteksi</div>
              <p className="text-xs text-slate-500 mt-1">
                Sistem memeriksa kecocokan exact maupun fuzzy berdasarkan nama, tanggal lahir, jenis kelamin, dan data wali.
              </p>
            </Card>
          ) : (
            scan.duplicatePairs.map((pair) => (
              <Card key={pair.issueId} className="p-4 rounded-2xl border-slate-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Badge className="bg-rose-50 text-rose-700 border-rose-200">
                      {pair.issueType === "DUPLICATE_EXACT" ? "Duplikat Exact" : "Kemiripan Fuzzy"} • {pair.similarityScore}%
                    </Badge>
                    <Badge variant="outline" className="text-[11px]">
                      Status: {pair.reviewStatus}
                    </Badge>
                  </div>
                  {canReview && pair.reviewStatus === "PENDING" && (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => handleOpenReview(pair)}
                      className="rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs gap-1.5"
                    >
                      <GitMerge className="h-3.5 w-3.5" /> Periksa & Putuskan
                    </Button>
                  )}
                </div>
                <div className="text-xs text-slate-600">
                  <strong>Alasan terdeteksi:</strong> {pair.reasons.join(", ")}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                    <div className="font-bold text-slate-900">{pair.primary.namaLengkap}</div>
                    <div className="text-slate-500 font-mono">{pair.primary.id} • {pair.primary.nisInternal}</div>
                    <div className="text-slate-600">
                      Lahir: {formatDateDDMMYYYY(pair.primary.tanggalLahir)} • {pair.primary.jenisKelamin} • {formatKelompokDisplayName(pair.primary.namaKelompok)}
                    </div>
                    <div className="text-slate-500">Wali: {pair.primary.namaOrangTua || "-"} ({pair.primary.whatsappOrangTua || "-"})</div>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                    <div className="font-bold text-slate-900">{pair.candidate.namaLengkap}</div>
                    <div className="text-slate-500 font-mono">{pair.candidate.id} • {pair.candidate.nisInternal}</div>
                    <div className="text-slate-600">
                      Lahir: {formatDateDDMMYYYY(pair.candidate.tanggalLahir)} • {pair.candidate.jenisKelamin} • {formatKelompokDisplayName(pair.candidate.namaKelompok)}
                    </div>
                    <div className="text-slate-500">Wali: {pair.candidate.namaOrangTua || "-"} ({pair.candidate.whatsappOrangTua || "-"})</div>
                  </div>
                </div>
              </Card>
            ))
          )}
        </div>
      )}

      {(activeTab === "dob" || activeTab === "group") && (
        <Card className="rounded-2xl border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">Jenis Temuan</th>
                  <th className="px-4 py-3">ID Jama&apos;ah</th>
                  <th className="px-4 py-3">Alasan / Detail</th>
                  <th className="px-4 py-3">Rekomendasi Perbaikan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {(activeTab === "dob" ? dobIssues : groupIssues).length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-slate-400">
                      {activeTab === "dob"
                        ? "Seluruh tanggal lahir jama'ah valid dan masuk akal."
                        : "Seluruh relasi kelompok dan desa internal valid serta aktif."}
                    </td>
                  </tr>
                ) : (
                  (activeTab === "dob" ? dobIssues : groupIssues).map((iss) => (
                    <tr key={iss.id}>
                      <td className="px-4 py-3">
                        <Badge className="bg-rose-50 text-rose-700 border-rose-200">{iss.issueType}</Badge>
                      </td>
                      <td className="px-4 py-3 font-mono">{iss.primaryGenerusId}</td>
                      <td className="px-4 py-3 font-medium text-slate-800">{iss.detectionReasons.join("; ")}</td>
                      <td className="px-4 py-3 text-slate-600">{iss.recommendedAction}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {scan.incompleteRecords.length > PAGE_SIZE && (
            <div className="px-4 py-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
              <span>
                Menampilkan {Math.min((tablePage - 1) * PAGE_SIZE + 1, scan.incompleteRecords.length)}–
                {Math.min(tablePage * PAGE_SIZE, scan.incompleteRecords.length)} dari {scan.incompleteRecords.length} data
              </span>
              <div className="flex items-center gap-1.5">
                <Button type="button" size="sm" variant="outline" disabled={tablePage <= 1} onClick={() => setTablePage((p) => Math.max(1, p - 1))} className="h-7 text-xs">
                  Sebelumnya
                </Button>
                <Button type="button" size="sm" variant="outline" disabled={tablePage * PAGE_SIZE >= scan.incompleteRecords.length} onClick={() => setTablePage((p) => p + 1)} className="h-7 text-xs">
                  Berikutnya
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}

      {activeTab === "incomplete" && (
        <Card className="rounded-2xl border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">NIS / ID</th>
                  <th className="px-4 py-3">Nama Lengkap</th>
                  <th className="px-4 py-3">Kelompok / Desa</th>
                  <th className="px-4 py-3">Field Belum Lengkap</th>
                  <th className="px-4 py-3 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {scan.incompleteRecords.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                      Semua biodata jama&apos;ah dalam lingkup Anda telah lengkap.
                    </td>
                  </tr>
                ) : (
                  scan.incompleteRecords
                    .slice((tablePage - 1) * PAGE_SIZE, tablePage * PAGE_SIZE)
                    .map(({ jamaah, missingFields }) => (
                    <tr key={jamaah.id}>
                      <td className="px-4 py-3 font-mono">{jamaah.nisInternal}</td>
                      <td className="px-4 py-3 font-bold text-slate-900">{jamaah.namaLengkap}</td>
                      <td className="px-4 py-3">{formatKelompokDisplayName(jamaah.namaKelompok)} ({formatDesaDisplayName(jamaah.namaDesa)})</td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1">
                          {missingFields.map((f) => (
                            <Badge key={f} className="bg-amber-50 text-amber-800 border-amber-200 text-[10px]">{f}</Badge>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        {onNavigateToAdministrasi && (
                          <Button type="button" size="sm" variant="outline" onClick={onNavigateToAdministrasi} className="rounded-lg text-[11px] h-7">
                            Lengkapi di Administrasi
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {scan.incompleteRecords.length > PAGE_SIZE && (
            <div className="px-4 py-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
              <span>
                Menampilkan {Math.min((tablePage - 1) * PAGE_SIZE + 1, scan.incompleteRecords.length)}–
                {Math.min(tablePage * PAGE_SIZE, scan.incompleteRecords.length)} dari {scan.incompleteRecords.length} data
              </span>
              <div className="flex items-center gap-1.5">
                <Button type="button" size="sm" variant="outline" disabled={tablePage <= 1} onClick={() => setTablePage((p) => Math.max(1, p - 1))} className="h-7 text-xs">
                  Sebelumnya
                </Button>
                <Button type="button" size="sm" variant="outline" disabled={tablePage * PAGE_SIZE >= scan.incompleteRecords.length} onClick={() => setTablePage((p) => p + 1)} className="h-7 text-xs">
                  Berikutnya
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}

      {activeTab === "recommendations" && (
        <div className="space-y-4">
          <Card className="p-4 rounded-2xl border-slate-200 bg-indigo-50/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-slate-700">
              <strong className="text-slate-900 block text-sm">Pusat Rekomendasi Perbaikan Data</strong>
              Menampilkan gabungan temuan validasi (duplikasi, tanggal lahir, kelompok, dan kelengkapan biodata) untuk ditindaklanjuti pengurus.
            </div>
            {onNavigateToAdministrasi && (
              <Button type="button" size="sm" onClick={onNavigateToAdministrasi} className="rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs shrink-0">
                Buka Administrasi Jama&apos;ah
              </Button>
            )}
          </Card>

          <Card className="rounded-2xl border-slate-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 uppercase text-slate-500 border-b">
                  <tr>
                    <th className="px-4 py-3">Kategori</th>
                    <th className="px-4 py-3">Subjek / ID</th>
                    <th className="px-4 py-3">Langkah Rekomendasi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(() => {
                    const allRecRows = [
                      ...scan.issues.map((iss) => ({ kind: "issue" as const, id: iss.id, badge: iss.issueType, badgeCls: "bg-rose-50 text-rose-700 border-rose-200", subject: iss.primaryGenerusId, action: iss.recommendedAction, mono: true })),
                      ...biodataRecommendations.map((rec) => ({ kind: "bio" as const, id: rec.id, badge: rec.kategori, badgeCls: "bg-amber-50 text-amber-800 border-amber-200", subject: rec.subjek, action: rec.rekomendasi, mono: false })),
                    ];
                    if (allRecRows.length === 0) {
                      return (
                        <tr>
                          <td colSpan={3} className="px-4 py-8 text-center text-emerald-700 font-semibold">
                            Luar biasa! Tidak ada temuan perbaikan yang perlu ditindaklanjuti saat ini.
                          </td>
                        </tr>
                      );
                    }
                    return allRecRows
                      .slice((tablePage - 1) * PAGE_SIZE, tablePage * PAGE_SIZE)
                      .map((row) => (
                        <tr key={row.id}>
                          <td className="px-4 py-3">
                            <Badge className={row.badgeCls}>{row.badge}</Badge>
                          </td>
                          <td className={`px-4 py-3 ${row.mono ? "font-mono" : "font-semibold text-slate-900"}`}>{row.subject}</td>
                          <td className="px-4 py-3 text-slate-700">{row.action}</td>
                        </tr>
                      ));
                  })()}
                </tbody>
              </table>
            </div>
            {scan.issues.length + biodataRecommendations.length > PAGE_SIZE && (
              <div className="px-4 py-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
                <span>
                  Menampilkan {Math.min((tablePage - 1) * PAGE_SIZE + 1, scan.issues.length + biodataRecommendations.length)}–
                  {Math.min(tablePage * PAGE_SIZE, scan.issues.length + biodataRecommendations.length)} dari {scan.issues.length + biodataRecommendations.length} rekomendasi
                </span>
                <div className="flex items-center gap-1.5">
                  <Button type="button" size="sm" variant="outline" disabled={tablePage <= 1} onClick={() => setTablePage((p) => Math.max(1, p - 1))} className="h-7 text-xs">
                    Sebelumnya
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={tablePage * PAGE_SIZE >= scan.issues.length + biodataRecommendations.length} onClick={() => setTablePage((p) => p + 1)} className="h-7 text-xs">
                    Berikutnya
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* Modal Review & Persetujuan Penggabungan Duplikat */}
      <Dialog open={!!selectedPair} onOpenChange={(o) => !o && setSelectedPair(null)}>
        <DialogContent className="sm:max-w-xl rounded-2xl max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Pemeriksaan Kandidat Duplikat</DialogTitle>
            <DialogDescription className="text-xs">
              Pilih ID utama yang dipertahankan jika kedua data terbukti milik orang yang sama. Riwayat presensi dan alias ID lama akan tetap tersimpan.
            </DialogDescription>
          </DialogHeader>
          {selectedPair && (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {[selectedPair.primary, selectedPair.candidate].map((rec) => (
                  <label
                    key={rec.id}
                    className={`p-3 rounded-xl border cursor-pointer space-y-1 ${
                      primaryChoiceId === rec.id
                        ? "border-emerald-500 bg-emerald-50/40"
                        : "border-slate-200 bg-white"
                    }`}
                  >
                    <div className="flex items-center gap-2 font-bold text-slate-900">
                      <input
                        type="radio"
                        name="primaryRecord"
                        checked={primaryChoiceId === rec.id}
                        onChange={() => setPrimaryChoiceId(rec.id)}
                      />
                      Jadikan ID Utama: {rec.id}
                    </div>
                    <div className="font-semibold">{rec.namaLengkap} ({rec.nisInternal})</div>
                    <div className="text-slate-500">Lahir: {formatDateDDMMYYYY(rec.tanggalLahir)} • {formatKelompokDisplayName(rec.namaKelompok)}</div>
                  </label>
                ))}
              </div>

              <div className="space-y-1.5">
                <label className="font-bold text-slate-700">Alasan / Catatan Pemeriksaan</label>
                <Input
                  placeholder="Contoh: Sama-sama putra Bapak Joko, satu record salah ketik nama..."
                  value={mergeReason}
                  onChange={(e) => setMergeReason(e.target.value)}
                />
              </div>

              <div className="flex flex-wrap justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => handleDismiss(selectedPair)} className="rounded-xl text-xs gap-1">
                  <XCircle className="h-3.5 w-3.5" /> Nyatakan Berbeda
                </Button>
                {canApproveMerge && (
                  <Button type="button" onClick={handleConfirmMerge} className="rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs gap-1">
                    <ShieldCheck className="h-3.5 w-3.5" /> Setujui & Gabungkan Data
                  </Button>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
