import React, { Suspense, lazy, memo, startTransition, useCallback, useState, useEffect, useMemo } from "react";
import {
  getDocuments,
  saveDocuments,
  DocumentRecord,
} from "@/lib/mockData";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  Search,
  Edit2,
  UserPlus,
  QrCode,
  FileSpreadsheet,
  FileText,
  Printer,
  Upload,
  Download,
  Sparkles,
  CreditCard,
  Eye,
  ArrowRightLeft,
  History,
  Loader2,
  RefreshCw,
  ScanFace,
  Trash2,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { z } from "zod";
import {
  fetchDeletedJamaahFromServer,
  fetchJamaahSnapshotFromServer,
  fetchNextNisFromServer,
  getBrowserJamaahActor,
  restoreDeletedJamaahOnServer,
  syncJamaahActionToServer,
  triggerBrowserDownload,
} from "@/lib/jamaah/actorClient";
import {
  calculateDynamicAge,
  getAgeCategoryFromAge,
  getJakartaTodayIso,
  validateOptionalDateOfBirth,
} from "@/lib/jamaah/ageAndPeriod";
import {
  GenerusFaceRegistrationSection,
  type CapturedFaceRegistrationData,
} from "@/components/FaceAttendance/GenerusFaceRegistrationSection";
import type { FaceRegistrationStatus } from "@/components/FaceAttendance/types";
import {
  deleteFaceEnrollmentAsync,
  enrollGenerusFaceAsync,
  getFaceRegistrationStatus,
  getFaceRegistrationStatusMap,
  purgeLocalBiometricsForGenerus,
  syncFaceDataFromCloud,
} from "@/lib/faceStorage";
import { attendanceVoiceQueue } from "@/lib/voiceQueue";
import { useRfidCardReader } from "@/lib/rfid/useRfidCardReader";
import { recordRfidDiagnostic } from "@/lib/rfid/rfidDiagnostics";
import {
  checkRfidUidOnServer,
  registerRfidCardOnServer,
} from "@/lib/rfid/rfidClient";
import {
  formatCardFrequencyLabel,
  normalizeRfidUid,
  type CardFrequencyBand,
  type RfidReaderType,
} from "@/lib/rfid/uidNormalizer";
import {
  createDefaultFilterState,
  filterJamaahByCriteria,
  generateNextUniqueNis,
  getJamaahMutationHistory,
  getJamaahStore,
  getScopedDesas,
  getScopedKelompoks,
  updateJamaahBiodata,
} from "@/lib/jamaah/jamaahService";
import { extractSingleDocumentOcr } from "@/lib/jamaah/importFileExtractor";
import { getScopedImportBatches } from "@/lib/jamaah/importService";
const BulkImportModal = lazy(() =>
  import("./Jamaah/BulkImportModal").then((m) => ({ default: m.BulkImportModal }))
);
import {
  GenerusAppreciationModal,
  type GenerusAppreciationPayload,
} from "./Jamaah/GenerusAppreciationModal";
import {
  buildAdminReportDataset,
  generateReportCSVContent,
  generateReportPDFUint8,
  generateReportXLSXUint8,
} from "@/lib/jamaah/reportingEngine";
import { getMissingBiodataFields } from "@/lib/jamaah/dataQualityEngine";
import {
  formatDateDDMMYYYY,
  formatDesaDisplayName,
  formatKelompokDisplayName,
} from "@/lib/jamaah/displayFormat";
import {
  ALL_AGE_CATEGORIES,
  ALL_JAMAAH_STATUSES,
  type JamaahEnriched,
  type JamaahStatus,
  type ReportFilterState,
} from "@/lib/jamaah/types";

function normalizeWhatsappInput(raw: string): string {
  const cleaned = raw.replace(/[\s\-().]/g, "").trim();
  if (!cleaned) return "";
  if (cleaned.startsWith("+62")) return "0" + cleaned.slice(3);
  if (cleaned.startsWith("62") && cleaned.length >= 10) return "0" + cleaned.slice(2);
  return cleaned;
}

const jamaahFormSchema = z.object({
  namaLengkap: z
    .string()
    .transform((val) => val.replace(/<[^>]*>/g, "").trim())
    .refine((val) => val.length >= 3, "Nama lengkap wajib diisi minimal 3 karakter")
    .refine((val) => val.length <= 120, "Nama lengkap maksimal 120 karakter"),
  pronunciationAlias: z
    .string()
    .max(120, "Alias pelafalan maksimal 120 karakter")
    .optional()
    .transform((val) => (val ? val.replace(/<[^>]*>/g, "").trim() : "")),
  nisInternal: z
    .string()
    .transform((val) => val.replace(/<[^>]*>/g, "").trim())
    .refine((val) => val.length >= 3, "NIS internal wajib diisi minimal 3 karakter")
    .refine((val) => val.length <= 40, "NIS internal maksimal 40 karakter"),
  jenisKelamin: z.enum(["Laki-laki", "Perempuan"], {
    errorMap: () => ({ message: "Jenis kelamin wajib dipilih" }),
  }),
  tanggalLahir: z
    .string()
    .trim()
    .refine(
      (val) => val === "" || /^\d{4}-\d{2}-\d{2}$/.test(val),
      "Format tanggal lahir harus YYYY-MM-DD (atau kosongkan)"
    ),
  namaOrangTua: z
    .string()
    .max(120, "Nama orang tua/wali maksimal 120 karakter")
    .transform((val) => val.replace(/<[^>]*>/g, "").trim()),
  whatsappOrangTua: z
    .string()
    .transform((val) => normalizeWhatsappInput(val))
    .refine(
      (val) => val === "" || /^[0-9]{8,16}$/.test(val),
      "Nomor WhatsApp harus berisi 8–16 digit angka (contoh: 081234567890)"
    ),
  namaSekolah: z
    .string()
    .max(150, "Nama sekolah maksimal 150 karakter")
    .optional()
    .or(z.literal("")),
  kelas: z
    .string()
    .max(50, "Kelas maksimal 50 karakter")
    .optional()
    .or(z.literal("")),
  catatan: z
    .string()
    .max(1000, "Catatan maksimal 1000 karakter")
    .transform((val) => val.replace(/<[^>]*>/g, "").trim()),
  rfidUid: z.string().max(50).optional().or(z.literal("")),
});

interface SiswaPanelProps {
  userRole: string;
  openAddSignal?: number;
  onDataChanged?: () => void;
}

function getStatusBadgeClass(s: JamaahStatus) {
  switch (s) {
    case "Aktif":
      return "bg-emerald-50 text-emerald-700 border-emerald-200";
    case "Tidak aktif":
      return "bg-slate-100 text-slate-600 border-slate-200";
    case "Pindah kelompok":
    case "Pindah wilayah":
      return "bg-blue-50 text-blue-700 border-blue-200";
    case "Meninggal dunia":
      return "bg-slate-200 text-slate-800 border-slate-300";
    case "Keluar dari organisasi":
      return "bg-rose-50 text-rose-700 border-rose-200";
  }
}

interface GenerusDataTableProps {
  paginatedJamaah: JamaahEnriched[];
  totalDisplayedCount: number;
  currentPage: number;
  totalPages: number;
  pageSize: 25 | 50 | 100;
  viewMode: "induk" | "per_kelompok" | "belum_lengkap" | "arsip";
  missingFieldsById: Map<string, string[]>;
  faceStatusById: Map<string, FaceRegistrationStatus>;
  highlightedIdSet: Set<string>;
  isReadOnly: boolean;
  onDetail: (g: JamaahEnriched) => void;
  onTransferOrStatus: (g: JamaahEnriched) => void;
  onQuickLink: (g: JamaahEnriched) => void;
  onEdit: (g: JamaahEnriched) => void;
  onDelete: (g: JamaahEnriched) => void;
  onPageSizeChange: (size: 25 | 50 | 100) => void;
  onPageChange: React.Dispatch<React.SetStateAction<number>>;
}

const GenerusDataTable = memo(function GenerusDataTable({
  paginatedJamaah,
  totalDisplayedCount,
  currentPage,
  totalPages,
  pageSize,
  viewMode,
  missingFieldsById,
  faceStatusById,
  highlightedIdSet,
  isReadOnly,
  onDetail,
  onTransferOrStatus,
  onQuickLink,
  onEdit,
  onDelete,
  onPageSizeChange,
  onPageChange,
}: GenerusDataTableProps) {
  return (
    <Card className="bg-white border-slate-200 shadow-sm rounded-2xl overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left text-slate-700">
          <thead className="text-xs uppercase bg-slate-50 text-slate-500 border-b border-slate-200">
            <tr>
              <th className="px-4 py-3">NIS / ID</th>
              <th className="px-4 py-3">Nama Lengkap</th>
              <th className="px-4 py-3">Usia &amp; Kategori</th>
              <th className="px-4 py-3">Desa / Kelompok</th>
              <th className="px-4 py-3">Pendidikan</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-right">Aksi</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {paginatedJamaah.length > 0 ? (
              paginatedJamaah.map((g) => {
                const missingFields = viewMode === "belum_lengkap" ? missingFieldsById.get(g.id) || [] : [];
                const faceStatus = faceStatusById.get(g.id) || "BELUM_TERDAFTAR";
                const isHighlighted = highlightedIdSet.has(g.id);
                return (
                  <tr
                    key={g.id}
                    className={`transition-colors ${
                      isHighlighted ? "bg-emerald-50/75 hover:bg-emerald-50" : "hover:bg-slate-50/60"
                    }`}
                  >
                    <td className="px-4 py-3">
                      <span className="font-mono text-xs text-slate-700 font-bold block">{g.nisInternal}</span>
                      <span className="font-mono text-[10px] text-slate-400 block">{g.id}</span>
                      {g.rfidUid && (
                        <span className="font-mono text-[9px] text-indigo-700 bg-indigo-50 border border-indigo-100 px-1.5 py-0.5 rounded font-bold mt-0.5 inline-block">
                          RFID: {g.rfidUid}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-bold text-slate-900">{g.namaLengkap}</div>
                      <div className="text-[11px] text-slate-500">
                        {g.jenisKelamin} • Wali: {g.namaOrangTua || "-"}
                      </div>
                      {missingFields.length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-1">
                          {missingFields.map((mf) => (
                            <Badge key={mf} className="bg-amber-50 text-amber-800 border-amber-200 text-[9px] px-1.5 py-0">
                              Kurang: {mf}
                            </Badge>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="font-bold text-slate-800">
                        {g.usiaDinamis !== null
                          ? `${g.usiaDinamis} Thn`
                          : g.tanggalLahir
                            ? "DOB belum valid"
                            : "Tgl lahir belum diisi"}
                      </div>
                      {g.tanggalLahir && (
                        <div className="text-[11px] text-slate-500">
                          Lahir: {formatDateDDMMYYYY(g.tanggalLahir)}
                        </div>
                      )}
                      <div className="flex flex-wrap gap-1 mt-0.5">
                        <Badge variant="outline" className="text-[10px]">
                          {g.kategoriUsia}
                        </Badge>
                        {faceStatus === "BERHASIL_TERDAFTAR" ? (
                          <Badge className="bg-indigo-50 text-indigo-700 border-indigo-200 text-[9px] gap-1">
                            <ScanFace className="h-2.5 w-2.5" /> Wajah Terdaftar
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="text-[9px] text-slate-400 border-slate-200">
                            Wajah Belum
                          </Badge>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="font-semibold text-slate-800">{formatKelompokDisplayName(g.namaKelompok)}</div>
                      <div className="text-[11px] text-slate-500">{formatDesaDisplayName(g.namaDesa)}</div>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {g.namaSekolah || g.kelas ? (
                        <div>
                          <div className="font-semibold text-slate-700">{g.namaSekolah || "-"}</div>
                          <div className="text-[11px] text-slate-500">{g.kelas ? `Kelas ${g.kelas}` : ""}</div>
                        </div>
                      ) : (
                        <span className="text-slate-400 italic">Opsional (kosong)</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <Badge className={`font-semibold rounded-full text-[11px] ${getStatusBadgeClass(g.statusJamaah)}`}>
                        {g.statusJamaah}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          onClick={() => onDetail(g)}
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-slate-500 hover:text-emerald-700"
                          title="Detail & Riwayat Perubahan"
                        >
                          <Eye className="h-4 w-4" />
                        </Button>
                        {!isReadOnly && (
                          <>
                            <Button
                              onClick={() => onTransferOrStatus(g)}
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-blue-600 hover:bg-blue-50"
                              title="Pindah Kelompok / Ubah Status"
                            >
                              <ArrowRightLeft className="h-4 w-4" />
                            </Button>
                            <Button
                              onClick={() => onQuickLink(g)}
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-indigo-600 hover:bg-indigo-50"
                              title="Tautkan RFID"
                            >
                              <CreditCard className="h-4 w-4" />
                            </Button>
                            <Button
                              onClick={() => onEdit(g)}
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-slate-500 hover:text-emerald-600"
                              title="Edit Biodata"
                            >
                              <Edit2 className="h-4 w-4" />
                            </Button>
                            <Button
                              onClick={() => onDelete(g)}
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                              title="Hapus Data Generus"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            ) : (
              <tr>
                <td colSpan={7} className="px-6 py-12 text-center text-slate-400 font-medium">
                  Tidak ada data jama'ah sesuai filter yang dipilih.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {totalDisplayedCount > 0 && (
        <div className="px-4 py-3 border-t border-slate-100 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-600">
          <div className="flex flex-wrap items-center gap-2">
            <span>
              Menampilkan{" "}
              <strong>{(currentPage - 1) * pageSize + 1}</strong>–
              <strong>{Math.min(currentPage * pageSize, totalDisplayedCount)}</strong> dari{" "}
              <strong>{totalDisplayedCount}</strong> Generus
            </span>
            <select
              aria-label="Jumlah data per halaman"
              value={pageSize}
              onChange={(e) => onPageSizeChange(Number(e.target.value) as 25 | 50 | 100)}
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
              onClick={() => onPageChange((p) => Math.max(1, p - 1))}
              className="h-8 px-2.5 text-xs rounded-lg"
            >
              Sebelumnya
            </Button>
            <span className="px-2 font-semibold text-slate-700">
              Hal {currentPage} / {totalPages}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={currentPage >= totalPages}
              onClick={() => onPageChange((p) => Math.min(totalPages, p + 1))}
              className="h-8 px-2.5 text-xs rounded-lg"
            >
              Berikutnya
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
});

export function SiswaPanel({ userRole, openAddSignal, onDataChanged }: SiswaPanelProps) {
  const actor = useMemo(() => getBrowserJamaahActor(userRole), [userRole]);
  const isReadOnly = actor.role === "Viewer";

  const [tick, setTick] = useState(0);
  const refresh = () => {
    setTick((t) => t + 1);
    startTransition(() => {
      onDataChanged?.();
    });
  };

  useEffect(() => {
    let mounted = true;
    void fetchJamaahSnapshotFromServer().then((res) => {
      if (mounted && res.ok) {
        setTick((t) => t + 1);
      }
    });
    void syncFaceDataFromCloud({ includeTemplates: false }).then((res) => {
      if (mounted && res.success) {
        setTick((t) => t + 1);
      }
    });
    return () => {
      mounted = false;
    };
  }, [userRole]);

  const desas = useMemo(() => getScopedDesas(actor, true), [actor, tick]);
  const kelompoks = useMemo(() => getScopedKelompoks(actor, true), [actor, tick]);
  const activeKelompoks = useMemo(() => kelompoks.filter((k) => k.isActive), [kelompoks]);

  // Unified Filter State
  const [viewMode, setViewMode] = useState<"induk" | "per_kelompok" | "belum_lengkap">("induk");
  const [filter, setFilter] = useState<ReportFilterState>(() => createDefaultFilterState());
  const [searchInput, setSearchInput] = useState<string>("");
  const [ageTab, setAgeTab] = useState<"Semua" | typeof ALL_AGE_CATEGORIES[number]>("Semua");
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<25 | 50 | 100>(25);

  useEffect(() => {
    const timer = setTimeout(() => {
      setFilter((f) => (f.searchQuery === searchInput ? f : { ...f, searchQuery: searchInput }));
    }, 180);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const effectiveFilter = useMemo<ReportFilterState>(
    () => ({
      ...filter,
      kategoriUsia: ageTab === "Semua" ? filter.kategoriUsia : ageTab,
    }),
    [filter, ageTab]
  );

  const allScopedJamaah = useMemo(
    () => filterJamaahByCriteria(actor, createDefaultFilterState()),
    [actor, tick]
  );

  const ageCounts = useMemo(() => {
    const counts: Record<string, number> = { Semua: allScopedJamaah.length };
    for (const j of allScopedJamaah) {
      counts[j.kategoriUsia] = (counts[j.kategoriUsia] || 0) + 1;
    }
    return counts;
  }, [allScopedJamaah]);

  const missingFieldsById = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const j of allScopedJamaah) {
      map.set(j.id, getMissingBiodataFields(j));
    }
    return map;
  }, [allScopedJamaah]);

  const faceStatusById = useMemo(() => getFaceRegistrationStatusMap(), [tick]);

  const filteredJamaah = useMemo(() => {
    const noActiveFilters =
      effectiveFilter.desaId === "Semua" &&
      effectiveFilter.kelompokId === "Semua" &&
      effectiveFilter.kategoriUsia === "Semua" &&
      effectiveFilter.jenisKelamin === "Semua" &&
      effectiveFilter.pendidikanFilter === "Semua" &&
      effectiveFilter.statusJamaah === "Semua" &&
      !(effectiveFilter.namaSekolah || "").trim() &&
      !(effectiveFilter.kelas || "").trim() &&
      !(effectiveFilter.searchQuery || "").trim();
    if (noActiveFilters) return allScopedJamaah;
    return filterJamaahByCriteria(actor, effectiveFilter);
  }, [actor, effectiveFilter, allScopedJamaah, tick]);
  const displayedJamaah = useMemo(() => {
    if (viewMode === "belum_lengkap") {
      return filteredJamaah.filter((j) => (missingFieldsById.get(j.id) || []).length > 0);
    }
    if (viewMode === "per_kelompok") {
      return [...filteredJamaah].sort((a, b) => a.namaKelompok.localeCompare(b.namaKelompok));
    }
    return filteredJamaah;
  }, [filteredJamaah, viewMode, missingFieldsById]);

  const totalPages = Math.max(1, Math.ceil(displayedJamaah.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const paginatedJamaah = useMemo(
    () => displayedJamaah.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [displayedJamaah, currentPage, pageSize]
  );

  useEffect(() => {
    setPage(1);
  }, [viewMode, ageTab, filter, pageSize]);

  const incompleteTotalCount = useMemo(() => {
    let count = 0;
    for (const fields of missingFieldsById.values()) {
      if (fields.length > 0) count++;
    }
    return count;
  }, [missingFieldsById]);

  // Add / Edit Form Dialog
  const [isOpen, setIsOpen] = useState(false);
  const [isEdit, setIsEdit] = useState(false);
  const [currentId, setCurrentId] = useState("");
  const [scanning, setScanning] = useState(false);

  const [formNama, setFormNama] = useState("");
  const [formPronunciationAlias, setFormPronunciationAlias] = useState("");
  const [formNis, setFormNis] = useState("");
  const [formGender, setFormGender] = useState<"Laki-laki" | "Perempuan">("Laki-laki");
  const [formTglLahir, setFormTglLahir] = useState("");
  const [formDesaId, setFormDesaId] = useState(desas[0]?.id || "desa-selatan");
  const [formKelompokId, setFormKelompokId] = useState(activeKelompoks[0]?.id || "klp-1");
  const [formOrangTua, setFormOrangTua] = useState("");
  const [formWaOrangTua, setFormWaOrangTua] = useState("");
  const [formSekolah, setFormSekolah] = useState("");
  const [formKelas, setFormKelas] = useState("");
  const [formStatus, setFormStatus] = useState<JamaahStatus>("Aktif");
  const [formCatatan, setFormCatatan] = useState("");
  const [formRfidUid, setFormRfidUid] = useState("");
  const [formRfidFreq, setFormRfidFreq] = useState<CardFrequencyBand>("UNKNOWN");
  const [formRfidReaderType, setFormRfidReaderType] = useState<RfidReaderType>("MANUAL_ADMIN");
  const [formRfidStatusMsg, setFormRfidStatusMsg] = useState<string | null>(null);
  const [originalRfidUid, setOriginalRfidUid] = useState("");
  const [originalKelompokId, setOriginalKelompokId] = useState("");
  const [originalStatus, setOriginalStatus] = useState<JamaahStatus>("Aktif");
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [wizardStep, setWizardStep] = useState<1 | 2>(1);
  const [showOcrQuickFill, setShowOcrQuickFill] = useState(false);
  const [showAliasInput, setShowAliasInput] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pendingFaceCapture, setPendingFaceCapture] =
    useState<CapturedFaceRegistrationData | null>(null);
  const [faceRegStatusOverride, setFaceRegStatusOverride] = useState<
    FaceRegistrationStatus | undefined
  >(undefined);
  const [faceRegError, setFaceRegError] = useState<string | null>(null);

  // Live preview of dynamic age & category from DOB (opsional)
  const liveAgePreview = useMemo(() => {
    const check = validateOptionalDateOfBirth(formTglLahir);
    if (check.isEmpty) {
      return { valid: true, isEmpty: true, reason: undefined, age: null, kat: "Belum Diisi" as const };
    }
    const age = check.valid ? check.age : calculateDynamicAge(formTglLahir);
    const kat = getAgeCategoryFromAge(age);
    return { valid: check.valid, isEmpty: false, reason: check.reason, age, kat };
  }, [formTglLahir]);

  // Detail + Mutation History + QR/Docs Dialog
  const [detailTarget, setDetailTarget] = useState<JamaahEnriched | null>(null);
  const [detailTab, setDetailTab] = useState<"biodata" | "history" | "docs">("biodata");
  const [studentDocs, setStudentDocs] = useState<DocumentRecord[]>(() => getDocuments());
  const [docCategory, setDocCategory] = useState<"KK" | "Akta Kelahiran" | "KTP">("KK");

  // Status Change & Transfer Dialog
  const [actionTarget, setActionTarget] = useState<JamaahEnriched | null>(null);
  const [actionMode, setActionMode] = useState<"status" | "transfer">("transfer");
  const [targetStatus, setTargetStatus] = useState<JamaahStatus>("Aktif");
  const [targetKelompokId, setTargetKelompokId] = useState("");
  const [actionReason, setActionReason] = useState("");
  const [actionDate, setActionDate] = useState(() => getJakartaTodayIso());
  const [isActionSubmitting, setIsActionSubmitting] = useState(false);

  // Quick Link RFID / NFC States
  const [quickLinkStudent, setQuickLinkStudent] = useState<JamaahEnriched | null>(null);
  const [quickLinkRfid, setQuickLinkRfid] = useState("");
  const [quickLinkFreq, setQuickLinkFreq] = useState<CardFrequencyBand>("UNKNOWN");
  const [quickLinkReader, setQuickLinkReader] = useState<RfidReaderType>("MANUAL_ADMIN");
  const [quickLinkStatusMsg, setQuickLinkStatusMsg] = useState<string | null>(null);
  const [isSavingQuickLink, setIsSavingQuickLink] = useState(false);

  // Unified shared reader hook for Form Tambah/Edit Generus
  const formRfidReader = useRfidCardReader({
    context: "REGISTRATION",
    stopAfterRead: true,
    onCardRead: async (ev) => {
      setFormRfidUid(ev.normalizedUid);
      setFormRfidFreq(ev.cardFrequency);
      setFormRfidReaderType(ev.readerType);
      recordRfidDiagnostic({
        stage: "UID_ALREADY_REGISTERED_CHECK",
        context: "REGISTRATION",
        readerType: ev.readerType,
      });
      toast.success(`Kartu terbaca: ${ev.normalizedUid}`);
      const chk = await checkRfidUidOnServer(ev.normalizedUid, isEdit ? currentId : undefined);
      setFormRfidStatusMsg(chk.message || chk.status);
      if (chk.ok && (chk.status === "AVAILABLE" || chk.status === "INACTIVE")) {
        recordRfidDiagnostic({
          stage: "UID_READY_TO_SAVE",
          context: "REGISTRATION",
          readerType: ev.readerType,
          cardFrequency: ev.cardFrequency,
        });
      }
    },
    onError: (msg) => {
      setFormRfidStatusMsg(msg);
      toast.error(msg);
    },
  });

  // Unified shared reader hook for Quick Link Identitas Kartu dialog
  const quickLinkRfidReader = useRfidCardReader({
    context: "QUICK_LINK",
    stopAfterRead: true,
    onCardRead: async (ev) => {
      setQuickLinkRfid(ev.normalizedUid);
      setQuickLinkFreq(ev.cardFrequency);
      setQuickLinkReader(ev.readerType);
      recordRfidDiagnostic({
        stage: "UID_ALREADY_REGISTERED_CHECK",
        context: "QUICK_LINK",
        readerType: ev.readerType,
      });
      toast.success(`Kartu terbaca: ${ev.normalizedUid}`);
      const chk = await checkRfidUidOnServer(ev.normalizedUid, quickLinkStudent?.id);
      setQuickLinkStatusMsg(chk.message || chk.status);
      if (chk.ok && (chk.status === "AVAILABLE" || chk.status === "INACTIVE")) {
        recordRfidDiagnostic({
          stage: "UID_READY_TO_SAVE",
          context: "QUICK_LINK",
          readerType: ev.readerType,
          cardFrequency: ev.cardFrequency,
        });
      }
    },
    onError: (msg) => {
      setQuickLinkStatusMsg(msg);
      toast.error(msg);
    },
  });

  const stopQuickNfc = () => {
    quickLinkRfidReader.stopAll();
  };

  useEffect(() => {
    if (!quickLinkStudent) {
      quickLinkRfidReader.stopAll();
      setQuickLinkStatusMsg(null);
    }
  }, [quickLinkStudent]);

  useEffect(() => {
    if (!isOpen) {
      formRfidReader.stopAll();
      setFormRfidStatusMsg(null);
    }
  }, [isOpen]);

  // Delete Generus Confirmation Dialog States
  const [deleteTarget, setDeleteTarget] = useState<JamaahEnriched | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);

  // Deleted Archive & Restore Dialog States
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [archivedDeletedRows, setArchivedDeletedRows] = useState<
    ReturnType<typeof getJamaahStore>["jamaah"]
  >([]);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [restoreBioFlag, setRestoreBioFlag] = useState(false);

  // Bulk Import & Appreciation Notification State
  const [importOpen, setImportOpen] = useState(false);
  const [appreciationOpen, setAppreciationOpen] = useState(false);
  const [appreciationPayload, setAppreciationPayload] = useState<GenerusAppreciationPayload | null>(null);
  const [highlightedGenerusIds, setHighlightedGenerusIds] = useState<string[]>([]);
  const highlightedIdSet = useMemo(() => new Set(highlightedGenerusIds), [highlightedGenerusIds]);
  const allExistingJamaah = useMemo(
    () => getJamaahStore().jamaah.filter((j) => !j.isMerged),
    [tick]
  );
  const importHistory = useMemo(() => getScopedImportBatches(actor), [actor, tick]);

  const handleOpenAdd = () => {
    if (isReadOnly) {
      toast.error("Akun Viewer hanya memiliki hak akses baca.");
      return;
    }
    const defaultDesaId = desas[0]?.id || "desa-selatan";
    const defaultKlp =
      activeKelompoks.find((k) => k.desaId === defaultDesaId) ||
      activeKelompoks[0] ||
      kelompoks[0];
    const generatedLocalNis = generateNextUniqueNis(allExistingJamaah);
    setIsEdit(false);
    setCurrentId("");
    setFormNama("");
    setFormPronunciationAlias("");
    setFormNis(generatedLocalNis);
    setFormGender("Laki-laki");
    setFormTglLahir("");
    setFormDesaId(defaultKlp?.desaId || defaultDesaId);
    setFormKelompokId(defaultKlp?.id || "");
    setFormOrangTua("");
    setFormWaOrangTua("");
    setFormSekolah("");
    setFormKelas("");
    setFormStatus("Aktif");
    setFormCatatan("");
    setFormRfidUid("");
    setFormRfidFreq("UNKNOWN");
    setFormRfidReaderType("MANUAL_ADMIN");
    setFormRfidStatusMsg(null);
    setOriginalRfidUid("");
    setOriginalKelompokId("");
    setOriginalStatus("Aktif");
    setFormErrors({});
    setWizardStep(1);
    setShowOcrQuickFill(false);
    setShowAliasInput(false);
    setPendingFaceCapture(null);
    setFaceRegStatusOverride(undefined);
    setFaceRegError(null);
    setIsOpen(true);

    // Sinkronkan nomor urut NIS unik dari database (mencegah benturan dengan arsip terhapus atau admin lain)
    void fetchNextNisFromServer().then((res) => {
      if (res.ok && res.nisInternal) {
        setFormNis((prev) => (prev === generatedLocalNis ? res.nisInternal! : prev));
      }
    });
  };

  useEffect(() => {
    if (openAddSignal && openAddSignal > 0 && !isReadOnly) {
      handleOpenAdd();
    }
  }, [openAddSignal]);

  const handleOpenEdit = useCallback(
    (j: JamaahEnriched) => {
      if (isReadOnly) {
        toast.error("Akun Viewer hanya memiliki hak akses baca.");
        return;
      }
      setIsEdit(true);
      setCurrentId(j.id);
      setFormNama(j.namaLengkap);
      setFormPronunciationAlias(j.pronunciationAlias || "");
      setFormNis(j.nisInternal);
      setFormGender(j.jenisKelamin);
      setFormTglLahir(j.tanggalLahir || "");
      setFormDesaId(j.desaId || desas[0]?.id || "desa-selatan");
      setFormKelompokId(j.kelompokId);
      setFormOrangTua(j.namaOrangTua);
      setFormWaOrangTua(j.whatsappOrangTua);
      setFormSekolah(j.namaSekolah || "");
      setFormKelas(j.kelas || "");
      setFormStatus(j.statusJamaah);
      setFormCatatan(j.catatan);
      setFormRfidUid(j.rfidUid || "");
      setFormRfidFreq("UNKNOWN");
      setFormRfidReaderType("MANUAL_ADMIN");
      setFormRfidStatusMsg(null);
      setOriginalRfidUid(j.rfidUid || "");
      setOriginalKelompokId(j.kelompokId);
      setOriginalStatus(j.statusJamaah);
      setFormErrors({});
      setWizardStep(1);
      setShowOcrQuickFill(false);
      setShowAliasInput(Boolean(j.pronunciationAlias));
      setPendingFaceCapture(null);
      setFaceRegStatusOverride(undefined);
      setFaceRegError(null);
      setIsOpen(true);
    },
    [isReadOnly, desas]
  );

  const handleOpenDetail = useCallback((g: JamaahEnriched) => {
    setDetailTarget(g);
    setDetailTab("biodata");
  }, []);

  const handleOpenTransferOrStatus = useCallback((g: JamaahEnriched) => {
    setActionTarget(g);
    setActionMode("transfer");
    setTargetKelompokId(g.kelompokId);
    setTargetStatus(g.statusJamaah);
    setActionReason("");
  }, []);

  const handleOpenQuickLink = useCallback((g: JamaahEnriched) => {
    setQuickLinkStudent(g);
    setQuickLinkRfid(g.rfidUid || "");
    setQuickLinkFreq("UNKNOWN");
    setQuickLinkReader("MANUAL_ADMIN");
    setQuickLinkStatusMsg(null);
  }, []);

  const handlePageSizeChange = useCallback((size: 25 | 50 | 100) => {
    setPageSize(size);
  }, []);

  const handleOpenDelete = useCallback(
    (g: JamaahEnriched) => {
      if (isReadOnly) {
        toast.error("Akun Viewer hanya memiliki hak akses baca.");
        return;
      }
      setDeleteTarget(g);
      setDeleteReason("");
    },
    [isReadOnly]
  );

  const handleConfirmDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteTarget || isDeleting) return;
    const trimmedReason = deleteReason.trim();
    if (trimmedReason.length < 3) {
      toast.error("Alasan penghapusan wajib diisi minimal 3 karakter.");
      return;
    }
    setIsDeleting(true);
    try {
      const syncRes = await syncJamaahActionToServer<{ deletionMode?: string }>({
        action: "DELETE_JAMAAH",
        generusId: deleteTarget.id,
        reason: trimmedReason,
      });
      if (!syncRes.ok) {
        toast.error(syncRes.error || "Gagal menghapus data Generus di server.");
        return;
      }
      purgeLocalBiometricsForGenerus(deleteTarget.id, trimmedReason);
      toast.success(
        `Data Generus ${deleteTarget.namaLengkap} & template wajah aktifnya berhasil dinonaktifkan.`,
      );
      setDeleteTarget(null);
      setDeleteReason("");
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal memproses penghapusan Generus.");
    } finally {
      setIsDeleting(false);
    }
  };

  const validateIdentitasStep1 = () => {
    const nextErrors: Record<string, string> = {};
    const dobCheck = validateOptionalDateOfBirth(formTglLahir);
    if (!dobCheck.valid) {
      nextErrors.tanggalLahir = dobCheck.reason || "Tanggal lahir tidak valid.";
    }

    const parsed = jamaahFormSchema.safeParse({
      namaLengkap: formNama,
      pronunciationAlias: formPronunciationAlias,
      nisInternal: formNis,
      jenisKelamin: formGender,
      tanggalLahir: formTglLahir,
      namaOrangTua: formOrangTua,
      whatsappOrangTua: formWaOrangTua,
      namaSekolah: formSekolah,
      kelas: formKelas,
      catatan: formCatatan,
      rfidUid: formRfidUid,
    });

    const step1Fields = new Set(["namaLengkap", "pronunciationAlias", "nisInternal", "jenisKelamin", "tanggalLahir"]);
    if (!parsed.success) {
      for (const issue of parsed.error.errors) {
        const field = String(issue.path[0] || "form");
        if (step1Fields.has(field) && !nextErrors[field]) {
          nextErrors[field] = issue.message;
        }
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      setFormErrors((prev) => ({ ...prev, ...nextErrors }));
      const firstMsg = Object.values(nextErrors)[0] || "Periksa kembali isian Identitas pada Tahap 1.";
      toast.error(firstMsg);
      return { ok: false as const, normalizedDob: "" };
    }

    setFormErrors((prev) => {
      const cleaned = { ...prev };
      step1Fields.forEach((f) => delete cleaned[f]);
      return cleaned;
    });
    return { ok: true as const, normalizedDob: dobCheck.normalizedIso };
  };

  const validateBiodataAllSteps = () => {
    const nextErrors: Record<string, string> = {};

    const dobCheck = validateOptionalDateOfBirth(formTglLahir);
    if (!dobCheck.valid) {
      nextErrors.tanggalLahir = dobCheck.reason || "Tanggal lahir tidak valid.";
    }

    if (!formDesaId) {
      nextErrors.desaId = "Desa internal wajib dipilih.";
    }

    const selectedKlp = kelompoks.find((k) => k.id === formKelompokId);
    if (!formKelompokId || !selectedKlp) {
      nextErrors.kelompokId = "Kelompok binaan wajib dipilih.";
    } else if (selectedKlp.desaId !== formDesaId) {
      nextErrors.kelompokId = "Kelompok yang dipilih tidak sesuai dengan desa internal.";
    } else if (!selectedKlp.isActive && (!isEdit || formKelompokId !== originalKelompokId)) {
      nextErrors.kelompokId = "Kelompok tujuan berstatus nonaktif. Pilih kelompok yang aktif.";
    }

    const parsed = jamaahFormSchema.safeParse({
      namaLengkap: formNama,
      pronunciationAlias: formPronunciationAlias,
      nisInternal: formNis,
      jenisKelamin: formGender,
      tanggalLahir: formTglLahir,
      namaOrangTua: formOrangTua,
      whatsappOrangTua: formWaOrangTua,
      namaSekolah: formSekolah,
      kelas: formKelas,
      catatan: formCatatan,
      rfidUid: formRfidUid,
    });

    if (!parsed.success) {
      for (const issue of parsed.error.errors) {
        const field = String(issue.path[0] || "form");
        if (!nextErrors[field]) {
          nextErrors[field] = issue.message;
        }
      }
    }

    if (Object.keys(nextErrors).length > 0 || !parsed.success) {
      setFormErrors(nextErrors);
      const step1Fields = new Set(["namaLengkap", "pronunciationAlias", "nisInternal", "jenisKelamin", "tanggalLahir"]);
      const firstInvalidField = Object.keys(nextErrors)[0] || "";
      const failStep: 1 | 2 = step1Fields.has(firstInvalidField) ? 1 : 2;
      const firstMsg =
        Object.values(nextErrors)[0] ||
        `Periksa kembali isian biodata pada Tahap ${failStep}.`;
      toast.error(firstMsg);
      return { ok: false as const, normalizedDob: "", failStep };
    }

    setFormErrors({});
    return { ok: true as const, normalizedDob: dobCheck.normalizedIso, parsedData: parsed.data };
  };

  const handleNextToFaceStep = () => {
    const check = validateBiodataAllSteps();
    if (!check.ok) {
      setWizardStep(1);
      return;
    }
    setWizardStep(2);
  };

  const submitGenerusWizard = async (options?: { skipFaceCapture?: boolean }) => {
    if (isSubmitting) return;
    attendanceVoiceQueue.unlock();
    const check = validateBiodataAllSteps();
    if (!check.ok || !check.parsedData) {
      setWizardStep(1);
      return;
    }

    setFaceRegError(null);
    setIsSubmitting(true);
    const v = check.parsedData;
    const normalizedDob = check.normalizedDob;
    const effectiveFaceCapture = options?.skipFaceCapture ? null : pendingFaceCapture;

    const saveStartMs = Date.now();
    try {
      let savedGenerusId = currentId;
      let confirmedDb = false;

      if (isEdit) {
        const syncRes = await syncJamaahActionToServer<JamaahEnriched>({
          action: "UPDATE_JAMAAH",
          generusId: currentId,
          reason:
            formKelompokId !== originalKelompokId || formStatus !== originalStatus
              ? "Pembaruan biodata/wilayah/status melalui form edit Generus"
              : undefined,
          updates: {
            ...v,
            tanggalLahir: normalizedDob,
            rfidUid: v.rfidUid || "",
            ...(formKelompokId && formKelompokId !== originalKelompokId ? { kelompokId: formKelompokId } : {}),
            ...(formStatus !== originalStatus ? { statusJamaah: formStatus } : {}),
          },
        });
        if (!syncRes.ok) {
          toast.error(syncRes.error || "Gagal memperbarui data Generus di server/database.");
          return;
        }
        confirmedDb = Boolean(syncRes.persistedToSupabase);
      } else {
        const syncRes = await syncJamaahActionToServer<JamaahEnriched>({
          action: "CREATE_JAMAAH",
          data: {
            ...v,
            tanggalLahir: normalizedDob,
            kelompokId: formKelompokId,
            statusJamaah: formStatus,
            rfidUid: v.rfidUid || "",
          },
        });
        if (!syncRes.ok || !syncRes.result) {
          toast.error(syncRes.error || "Gagal menyimpan data Generus ke server/database.");
          return;
        }
        savedGenerusId = syncRes.result.id;
        confirmedDb = Boolean(syncRes.persistedToSupabase);
      }

      // Sinkronisasi atomik UID RFID/NFC ke public.rfid_cards (hilangkan split-brain!)
      const cleanedFormUid = (v.rfidUid || "").trim();
      if (savedGenerusId && cleanedFormUid && cleanedFormUid !== originalRfidUid) {
        const normFormUid = normalizeRfidUid(cleanedFormUid, {
          frequencyHint: formRfidFreq,
          readerType: formRfidReaderType,
        });
        if (normFormUid.ok) {
          recordRfidDiagnostic({
            stage: "DATABASE_SAVE_STARTED",
            context: "REGISTRATION",
            readerType: formRfidReaderType,
            cardFrequency: normFormUid.cardFrequency,
          });
          const cardRes = await registerRfidCardOnServer({
            generusId: savedGenerusId,
            cardUid: normFormUid.normalized,
            cardFrequency: normFormUid.cardFrequency,
            readerType: formRfidReaderType,
            notes: isEdit ? "Pendaftaran kartu dari Edit Data Generus" : "Pendaftaran kartu saat Tambah Generus",
          });
          if (cardRes.ok) {
            recordRfidDiagnostic({
              stage: "DATABASE_SAVE_SUCCESS",
              context: "REGISTRATION",
              readerType: formRfidReaderType,
              cardFrequency: normFormUid.cardFrequency,
            });
            setOriginalRfidUid(normFormUid.normalized);
          } else {
            recordRfidDiagnostic({
              stage: "DATABASE_SAVE_FAILED",
              context: "REGISTRATION",
              readerType: formRfidReaderType,
              status: "CONFLICT_OR_ERROR",
            });
            toast.warning(
              `Biodata tersimpan, namun penautan kartu RFID/NFC gagal: ${cardRes.error || "Kartu tidak dapat disimpan."}`,
            );
          }
        }
      }

      // Langkah 2 (Opsional & Non-Blocking): Registrasi wajah setelah ID Generus terbentuk
      let faceRegFailedMsg: string | null = null;
      if (effectiveFaceCapture && savedGenerusId) {
        setFaceRegStatusOverride("PROSES_REGISTRASI");
        const enrollRes = await enrollGenerusFaceAsync({
          generusId: savedGenerusId,
          embedding: effectiveFaceCapture.embedding,
          enrolledBy: actor.username,
          qualityScore: effectiveFaceCapture.qualityScore,
          livenessVerified: effectiveFaceCapture.livenessVerified,
          consentedBy: effectiveFaceCapture.consentedBy,
          modelVersion: effectiveFaceCapture.modelVersion,
          overrideDuplicateCheck: effectiveFaceCapture.overrideDuplicateCheck,
          overrideReason: effectiveFaceCapture.overrideReason,
        });

        if (enrollRes.ok) {
          setFaceRegStatusOverride("BERHASIL_TERDAFTAR");
          attendanceVoiceQueue.enqueue({
            dedupKey: `reg-ok::${savedGenerusId}`,
            kind: "REGISTRATION_SUCCESS",
            spokenName: v.pronunciationAlias || v.namaLengkap,
            jenisKelamin: v.jenisKelamin,
            cooldownMs: 0,
          });
          toast.success(
            `PENDAFTARAN WAJAH BERHASIL — ${v.namaLengkap} (Status: TEMPLATE TERSIMPAN)`,
          );
        } else {
          // Biodata TETAP tersimpan walaupun registrasi wajah gagal!
          setFaceRegStatusOverride("GAGAL");
          faceRegFailedMsg = enrollRes.error || "Gagal menyimpan template wajah ke database.";
          setFaceRegError(faceRegFailedMsg);
          attendanceVoiceQueue.enqueue({
            dedupKey: `reg-fail::${savedGenerusId}`,
            kind: enrollRes.duplicateStatus === "POSSIBLE_OTHER_OWNER" ? "ALREADY_REGISTERED" : "PROCESS_FAILED",
            cooldownMs: 2500,
          });
          toast.warning(
            `Biodata ${v.namaLengkap} tetap tersimpan, namun registrasi wajah gagal: ${faceRegFailedMsg}. Anda dapat mengulanginya melalui Edit Data Generus.`,
          );
          setIsEdit(true);
          setCurrentId(savedGenerusId);
          setPendingFaceCapture(null);
          setWizardStep(2);
          refresh();
          return;
        }
      }

      setHighlightedGenerusIds([savedGenerusId]);
      setIsOpen(false);
      refresh();

      if (confirmedDb) {
        setAppreciationPayload({
          source: "MANUAL",
          insertedCount: isEdit ? 0 : 1,
          updatedCount: isEdit ? 1 : 0,
          failedCount: 0,
          persistedToSupabase: true,
          actorName: actor.displayName || actor.username,
          actorScope: actor.scope,
          affectedIds: [savedGenerusId],
          durationMs: Date.now() - saveStartMs,
        });
        setAppreciationOpen(true);
      } else {
        toast.warning(
          "Tersimpan di server lokal, namun belum terkonfirmasi di Supabase PostgreSQL.",
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan data jama'ah.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (wizardStep === 1) {
      handleNextToFaceStep();
      return;
    }
    await submitGenerusWizard({ skipFaceCapture: false });
  };

  const handleSubmitStatusOrTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionTarget || isActionSubmitting) return;
    setIsActionSubmitting(true);
    try {
      if (actionMode === "status") {
        const syncRes = await syncJamaahActionToServer({
          action: "CHANGE_STATUS",
          generusId: actionTarget.id,
          newStatus: targetStatus,
          effectiveDate: actionDate,
          reason: actionReason,
        });
        if (!syncRes.ok) {
          toast.error(syncRes.error || "Gagal menyimpan perubahan status Generus ke server.");
          return;
        }
        toast.success(`Status ${actionTarget.namaLengkap} diperbarui menjadi ${targetStatus} (riwayat tercatat).`);
      } else {
        const syncRes = await syncJamaahActionToServer({
          action: "TRANSFER_GROUP",
          generusId: actionTarget.id,
          targetKelompokId,
          effectiveDate: actionDate,
          reason: actionReason,
        });
        if (!syncRes.ok) {
          toast.error(syncRes.error || "Gagal menyimpan perpindahan kelompok ke server.");
          return;
        }
        toast.success(`Perpindahan kelompok ${actionTarget.namaLengkap} tercatat dengan ID tetap (${actionTarget.id}).`);
      }
      setActionTarget(null);
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal memproses mutasi jama'ah.");
    } finally {
      setIsActionSubmitting(false);
    }
  };

  const handleStartQuickNfc = async () => {
    const started = await quickLinkRfidReader.startNfc();
    if (started) {
      setQuickLinkStatusMsg("Menunggu kartu... Tempelkan kartu NFC 13.56 MHz ke belakang HP.");
    }
  };

  const handleSaveQuickLink = async () => {
    if (!quickLinkStudent || !quickLinkRfid.trim() || isSavingQuickLink) {
      toast.error("Silakan pindai atau isi UID kartu RFID/NFC.");
      return;
    }
    const norm = normalizeRfidUid(quickLinkRfid, {
      frequencyHint: quickLinkFreq,
      readerType: quickLinkReader,
    });
    if (!norm.ok) {
      toast.error(norm.error || "Format UID kartu tidak valid.");
      return;
    }
    setIsSavingQuickLink(true);
    try {
      recordRfidDiagnostic({
        stage: "DATABASE_SAVE_STARTED",
        context: "QUICK_LINK",
        readerType: quickLinkReader,
        cardFrequency: norm.cardFrequency,
      });
      // Simpan atomik ke public.rfid_cards (otomatis sync generus.rfid_uid + riwayat kartu di server!)
      const srv = await registerRfidCardOnServer({
        generusId: quickLinkStudent.id,
        cardUid: norm.normalized,
        cardFrequency: norm.cardFrequency,
        readerType: quickLinkReader,
        notes: "Penautan identitas kartu dari Data Generus",
      });
      if (!srv.ok) {
        recordRfidDiagnostic({
          stage: "DATABASE_SAVE_FAILED",
          context: "QUICK_LINK",
          readerType: quickLinkReader,
          status: "ERROR",
        });
        setQuickLinkStatusMsg(srv.error || "Gagal menyimpan kartu.");
        toast.error(srv.error || "Gagal menautkan kartu ke database.");
        return;
      }
      recordRfidDiagnostic({
        stage: "DATABASE_SAVE_SUCCESS",
        context: "QUICK_LINK",
        readerType: quickLinkReader,
        cardFrequency: norm.cardFrequency,
        latencyMs: srv.timingMs,
      });

      updateJamaahBiodata(actor, quickLinkStudent.id, { rfidUid: norm.normalized });
      toast.success(
        srv.alreadyRegistered
          ? "Kartu ini sudah terdaftar pada Generus ini."
          : `Kartu ${norm.normalized} (${formatCardFrequencyLabel(norm.cardFrequency)}) berhasil ditautkan ke ${quickLinkStudent.namaLengkap}.`,
      );
      stopQuickNfc();
      setQuickLinkStudent(null);
      setQuickLinkRfid("");
      setQuickLinkStatusMsg(null);
      refresh();
    } finally {
      setIsSavingQuickLink(false);
    }
  };

  // Real Working Exports (using exact active filter so screen == export!)
  const handleExportExcel = () => {
    try {
      const ds = buildAdminReportDataset(actor, "DAFTAR_INDUK", effectiveFilter);
      const bytes = generateReportXLSXUint8(ds);
      triggerBrowserDownload(
        bytes,
        `daftar_jamaah_${new Date().toISOString().slice(0, 10)}.xlsx`,
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      );
      toast.success(`Berhasil mengekspor ${ds.rows.length} data jama'ah ke Excel (.xlsx).`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mengekspor Excel.");
    }
  };

  const handleExportCSV = () => {
    try {
      const ds = buildAdminReportDataset(actor, "DAFTAR_INDUK", effectiveFilter);
      const csv = generateReportCSVContent(ds);
      triggerBrowserDownload(
        new TextEncoder().encode(csv),
        `daftar_jamaah_${new Date().toISOString().slice(0, 10)}.csv`,
        "text/csv;charset=utf-8;"
      );
      toast.success(`Berhasil mengekspor ${ds.rows.length} data jama'ah ke CSV.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mengekspor CSV.");
    }
  };

  const handleExportPDF = () => {
    try {
      const ds = buildAdminReportDataset(actor, "DAFTAR_INDUK", effectiveFilter);
      const bytes = generateReportPDFUint8(ds);
      triggerBrowserDownload(
        bytes,
        `daftar_jamaah_${new Date().toISOString().slice(0, 10)}.pdf`,
        "application/pdf"
      );
      toast.success(`Berhasil membuat dokumen PDF (${ds.rows.length} data).`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mengekspor PDF.");
    }
  };

  const handleAiOcrScan = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setScanning(true);
    toast.info("Menjalankan OCR lokal pada foto dokumen...");
    try {
      const res = await extractSingleDocumentOcr(file);
      let filled = 0;
      if (res.fields.namaLengkap) { setFormNama(res.fields.namaLengkap); filled++; }
      if (res.fields.jenisKelamin) { setFormGender(res.fields.jenisKelamin); filled++; }
      if (res.fields.tanggalLahir) { setFormTglLahir(res.fields.tanggalLahir); filled++; }
      if (res.fields.namaOrangTua) { setFormOrangTua(res.fields.namaOrangTua); filled++; }
      if (filled > 0) {
        toast.success(`OCR selesai (akurasi ${res.confidence}%): ${filled} field terisi otomatis. Periksa sebelum menyimpan.`);
      } else {
        toast.warning(`OCR selesai (akurasi ${res.confidence}%), namun label field standar tidak ditemukan. Silakan isi manual.`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal membaca gambar dengan OCR.");
    } finally {
      setScanning(false);
    }
  };

  const detailHistory = useMemo(
    () => (detailTarget ? getJamaahMutationHistory(actor, detailTarget.id) : []),
    [actor, detailTarget, tick]
  );

  return (
    <div className="space-y-6 text-left">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-slate-800">
            Database Jama'ah &amp; Generus
          </h2>
          <p className="text-slate-500 text-sm">
            Administrasi jama'ah dengan kategori usia otomatis dari tanggal lahir, data pendidikan opsional, 6 status, dan riwayat perpindahan kelompok/wilayah.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {!isReadOnly && (
            <Button onClick={() => setImportOpen(true)} variant="outline" className="gap-1.5 border-emerald-200 bg-emerald-50/60 hover:bg-emerald-50 text-emerald-800 font-semibold rounded-xl text-xs">
              <Upload className="h-4 w-4 text-emerald-600" /> Upload File (Excel/PDF/Foto)
            </Button>
          )}
          <Button onClick={handleExportExcel} variant="outline" className="gap-1.5 border-slate-200 font-semibold rounded-xl text-xs">
            <FileSpreadsheet className="h-4 w-4 text-emerald-600" /> Excel
          </Button>
          <Button onClick={handleExportCSV} variant="outline" className="gap-1.5 border-slate-200 font-semibold rounded-xl text-xs">
            <Download className="h-4 w-4 text-blue-600" /> CSV
          </Button>
          <Button onClick={handleExportPDF} variant="outline" className="gap-1.5 border-slate-200 font-semibold rounded-xl text-xs">
            <FileText className="h-4 w-4 text-rose-600" /> PDF
          </Button>
          {!isReadOnly && (
            <Button onClick={handleOpenAdd} className="bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl font-semibold gap-1.5 text-xs">
              <UserPlus className="h-4 w-4" /> Daftar Generus / Jama&apos;ah
            </Button>
          )}
        </div>
      </div>

      {/* Quick View Mode Switcher (Administrasi Jama'ah Subviews) */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setViewMode("induk")}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-all ${
            viewMode === "induk"
              ? "bg-emerald-600 text-white border-emerald-600 shadow-sm"
              : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
          }`}
        >
          Daftar Induk Jama&apos;ah ({allScopedJamaah.length})
        </button>
        <button
          type="button"
          onClick={() => setViewMode("per_kelompok")}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-all ${
            viewMode === "per_kelompok"
              ? "bg-emerald-600 text-white border-emerald-600 shadow-sm"
              : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
          }`}
        >
          Daftar per Kelompok ({activeKelompoks.length})
        </button>
        <button
          type="button"
          onClick={() => setViewMode("belum_lengkap")}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-all flex items-center gap-1.5 ${
            viewMode === "belum_lengkap"
              ? "bg-amber-600 text-white border-amber-600 shadow-sm"
              : "bg-white text-amber-800 border-amber-200 hover:bg-amber-50"
          }`}
        >
          <span>Daftar Data Belum Lengkap</span>
          <Badge className="bg-amber-100 text-amber-900 border-none px-1.5 py-0 text-[10px]">
            {incompleteTotalCount}
          </Badge>
        </button>
        {!isReadOnly && (
          <button
            type="button"
            onClick={async () => {
              setArchiveOpen(true);
              setArchiveLoading(true);
              setArchiveError(null);
              const res = await fetchDeletedJamaahFromServer();
              if (res.ok) {
                setArchivedDeletedRows(res.deletedRecords || []);
              } else {
                setArchiveError(res.error || "Gagal memuat arsip terhapus.");
              }
              setArchiveLoading(false);
            }}
            className="px-3.5 py-2 rounded-xl text-xs font-bold border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-all flex items-center gap-1.5"
          >
            <History className="h-3.5 w-3.5 text-slate-500" />
            <span>Arsip Terhapus / Pulihkan</span>
          </button>
        )}
      </div>

      {/* Group Summary Selector when in Daftar per Kelompok Mode */}
      {viewMode === "per_kelompok" && (
        <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3 flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setFilter((f) => ({ ...f, kelompokId: "Semua" }))}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border ${
              filter.kelompokId === "Semua"
                ? "bg-slate-900 text-white border-slate-900"
                : "bg-white text-slate-700 border-slate-200"
            }`}
          >
            Semua Kelompok ({allScopedJamaah.length})
          </button>
          {kelompoks
            .filter((k) => filter.desaId === "Semua" || k.desaId === filter.desaId)
            .map((k) => {
              const cnt = allScopedJamaah.filter((j) => j.kelompokId === k.id).length;
              return (
                <button
                  key={k.id}
                  type="button"
                  onClick={() => setFilter((f) => ({ ...f, kelompokId: k.id }))}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border ${
                    filter.kelompokId === k.id
                      ? "bg-emerald-600 text-white border-emerald-600"
                      : "bg-white text-slate-700 border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  {formatKelompokDisplayName(k.namaKelompok)} ({cnt})
                </button>
              );
            })}
        </div>
      )}

      {/* 5-Tier Automatic Age Category Tabs */}
      <div className="bg-slate-100 p-1.5 rounded-2xl flex flex-wrap gap-1 border border-slate-200/60">
        {(["Semua", ...ALL_AGE_CATEGORIES] as const).map((tab) => {
          const count = ageCounts[tab] || 0;
          return (
            <button
              key={tab}
              type="button"
              onClick={() => setAgeTab(tab)}
              className={`py-2 px-3 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 ${
                ageTab === tab
                  ? "bg-white text-slate-900 shadow-sm border border-slate-200/60"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <span>{tab}</span>
              <Badge className="bg-slate-200 text-slate-700 border-none px-1.5 py-0 text-[10px]">
                {count}
              </Badge>
            </button>
          );
        })}
      </div>

      {/* Combination Filter Card */}
      <Card className="bg-white border-slate-200 shadow-sm rounded-2xl">
        <CardContent className="p-4 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="md:col-span-2 relative">
              <Search className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
              <Input
                placeholder="Cari nama, NIS, wali, sekolah, atau kelas..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                className="pl-9 rounded-xl border-slate-200 text-sm"
              />
            </div>

            <select
              value={filter.desaId}
              onChange={(e) => setFilter((f) => ({ ...f, desaId: e.target.value, kelompokId: "Semua" }))}
              className="rounded-xl border border-slate-200 bg-white text-slate-700 px-3 py-2 text-xs font-semibold h-10"
            >
              <option value="Semua">Semua Desa Internal ({desas.length})</option>
              {desas.map((d) => (
                <option key={d.id} value={d.id}>{formatDesaDisplayName(d.nama)}</option>
              ))}
            </select>

            <select
              value={filter.kelompokId}
              onChange={(e) => setFilter((f) => ({ ...f, kelompokId: e.target.value }))}
              className="rounded-xl border border-slate-200 bg-white text-slate-700 px-3 py-2 text-xs font-semibold h-10"
            >
              <option value="Semua">Semua Kelompok</option>
              {kelompoks
                .filter((k) => filter.desaId === "Semua" || k.desaId === filter.desaId)
                .map((k) => (
                  <option key={k.id} value={k.id}>{formatKelompokDisplayName(k.namaKelompok)}</option>
                ))}
            </select>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            <select
              value={filter.jenisKelamin}
              onChange={(e) => setFilter((f) => ({ ...f, jenisKelamin: e.target.value }))}
              className="rounded-xl border border-slate-200 bg-white text-slate-700 px-3 py-2 text-xs font-semibold"
            >
              <option value="Semua">Semua Gender</option>
              <option value="Laki-laki">Laki-laki</option>
              <option value="Perempuan">Perempuan</option>
            </select>

            <select
              value={filter.statusJamaah}
              onChange={(e) => setFilter((f) => ({ ...f, statusJamaah: e.target.value }))}
              className="rounded-xl border border-slate-200 bg-white text-slate-700 px-3 py-2 text-xs font-semibold"
            >
              <option value="Semua">Semua Status (6)</option>
              {ALL_JAMAAH_STATUSES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>

            <select
              value={filter.pendidikanFilter}
              onChange={(e) => setFilter((f) => ({ ...f, pendidikanFilter: e.target.value }))}
              className="rounded-xl border border-slate-200 bg-white text-slate-700 px-3 py-2 text-xs font-semibold"
            >
              <option value="Semua">Semua Pendidikan</option>
              <option value="Ada Pendidikan">Ada Data Sekolah/Kelas</option>
              <option value="Belum Ada Pendidikan">Belum Diisi</option>
            </select>

            <Input
              placeholder="Filter Nama Sekolah..."
              value={filter.namaSekolah}
              onChange={(e) => setFilter((f) => ({ ...f, namaSekolah: e.target.value }))}
              className="rounded-xl border-slate-200 text-xs h-9"
            />

            <Input
              placeholder="Filter Kelas..."
              value={filter.kelas}
              onChange={(e) => setFilter((f) => ({ ...f, kelas: e.target.value }))}
              className="rounded-xl border-slate-200 text-xs h-9"
            />
          </div>
        </CardContent>
      </Card>

      {/* Highlight banner for newly added/updated Generus */}
      {highlightedGenerusIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
          <span>
            Menyoroti <strong>{highlightedGenerusIds.length}</strong> data Generus yang baru ditambahkan atau diperbarui.
          </span>
          <button
            type="button"
            onClick={() => setHighlightedGenerusIds([])}
            className="font-bold text-emerald-700 hover:text-emerald-900 underline"
          >
            Hapus Sorotan
          </button>
        </div>
      )}

      {/* Main Data Table */}
      <GenerusDataTable
        paginatedJamaah={paginatedJamaah}
        totalDisplayedCount={displayedJamaah.length}
        currentPage={currentPage}
        totalPages={totalPages}
        pageSize={pageSize}
        viewMode={viewMode}
        missingFieldsById={missingFieldsById}
        faceStatusById={faceStatusById}
        highlightedIdSet={highlightedIdSet}
        isReadOnly={isReadOnly}
        onDetail={handleOpenDetail}
        onTransferOrStatus={handleOpenTransferOrStatus}
        onQuickLink={handleOpenQuickLink}
        onEdit={handleOpenEdit}
        onDelete={handleOpenDelete}
        onPageSizeChange={handlePageSizeChange}
        onPageChange={setPage}
      />

      {/* Detail + History + Docs Dialog */}
      <Dialog open={!!detailTarget} onOpenChange={(o) => !o && setDetailTarget(null)}>
        <DialogContent className="sm:max-w-xl rounded-2xl max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="font-display text-lg font-bold text-slate-900">
              Detail Jama'ah: {detailTarget?.namaLengkap}
            </DialogTitle>
            <DialogDescription className="text-xs">
              ID Permanen: <span className="font-mono font-bold">{detailTarget?.id}</span> • NIS: {detailTarget?.nisInternal}
            </DialogDescription>
          </DialogHeader>

          {detailTarget && (
            <div className="space-y-4">
              <div className="bg-slate-100 p-1 rounded-xl flex gap-1 text-xs font-bold">
                <button
                  type="button"
                  onClick={() => setDetailTab("biodata")}
                  className={`flex-1 py-1.5 rounded-lg ${detailTab === "biodata" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"}`}
                >
                  Biodata Lengkap
                </button>
                <button
                  type="button"
                  onClick={() => setDetailTab("history")}
                  className={`flex-1 py-1.5 rounded-lg ${detailTab === "history" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"}`}
                >
                  Riwayat Perubahan ({detailHistory.length})
                </button>
                <button
                  type="button"
                  onClick={() => setDetailTab("docs")}
                  className={`flex-1 py-1.5 rounded-lg ${detailTab === "docs" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"}`}
                >
                  Berkas ({studentDocs.filter((d) => d.ownerId === detailTarget.id).length})
                </button>
              </div>

              {detailTab === "biodata" && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-slate-50 p-4 rounded-xl border border-slate-200">
                  <div><span className="text-slate-400 block">Nama Lengkap</span><strong>{detailTarget.namaLengkap}</strong></div>
                  <div><span className="text-slate-400 block">Jenis Kelamin</span><strong>{detailTarget.jenisKelamin}</strong></div>
                  <div><span className="text-slate-400 block">Tanggal Lahir</span><strong>{formatDateDDMMYYYY(detailTarget.tanggalLahir)}</strong></div>
                  <div><span className="text-slate-400 block">Usia &amp; Kategori Otomatis</span><strong>{detailTarget.usiaDinamis ?? "-"} Tahun ({detailTarget.kategoriUsia})</strong></div>
                  <div><span className="text-slate-400 block">Desa Internal</span><strong>{formatDesaDisplayName(detailTarget.namaDesa)}</strong></div>
                  <div><span className="text-slate-400 block">Kelompok</span><strong>{formatKelompokDisplayName(detailTarget.namaKelompok)}</strong></div>
                  <div><span className="text-slate-400 block">Nama Sekolah (Opsional)</span><strong>{detailTarget.namaSekolah || "-"}</strong></div>
                  <div><span className="text-slate-400 block">Kelas (Opsional)</span><strong>{detailTarget.kelas || "-"}</strong></div>
                  <div><span className="text-slate-400 block">Orang Tua / Wali</span><strong>{detailTarget.namaOrangTua || "-"}</strong></div>
                  <div><span className="text-slate-400 block">WhatsApp Wali</span><strong>{detailTarget.whatsappOrangTua || "-"}</strong></div>
                  <div className="sm:col-span-2"><span className="text-slate-400 block">Alamat</span><strong>{detailTarget.alamat || "-"}</strong></div>
                  <div className="sm:col-span-2"><span className="text-slate-400 block">Status Jama'ah</span><Badge className={getStatusBadgeClass(detailTarget.statusJamaah)}>{detailTarget.statusJamaah}</Badge></div>
                </div>
              )}

              {detailTab === "history" && (
                <div className="space-y-2 max-h-[300px] overflow-y-auto">
                  {detailHistory.length === 0 ? (
                    <p className="text-xs text-slate-400 text-center py-6">Belum ada riwayat perubahan atau mutasi.</p>
                  ) : (
                    detailHistory.map((h) => (
                      <div key={h.id} className="p-3 rounded-xl border border-slate-200 bg-slate-50 text-xs space-y-1">
                        <div className="flex items-center justify-between">
                          <Badge variant="outline" className="text-[10px] font-bold">{h.mutationType}</Badge>
                          <span className="font-mono text-[11px] text-slate-400">{h.effectiveDate}</span>
                        </div>
                        {h.previousKelompokName && h.targetKelompokName && h.previousKelompokName !== h.targetKelompokName && (
                          <div className="font-semibold text-slate-800">
                            {formatKelompokDisplayName(h.previousKelompokName)} ({formatDesaDisplayName(h.previousDesaName)}) → {formatKelompokDisplayName(h.targetKelompokName)} ({formatDesaDisplayName(h.targetDesaName)})
                          </div>
                        )}
                        {h.previousStatus && h.targetStatus && h.previousStatus !== h.targetStatus && (
                          <div className="font-semibold text-slate-800">
                            Status: {h.previousStatus} → {h.targetStatus}
                          </div>
                        )}
                        {h.changedFields && Object.keys(h.changedFields).length > 0 && (
                          <div className="text-[11px] text-slate-600">
                            Field diubah: {Object.keys(h.changedFields).join(", ")}
                          </div>
                        )}
                        <div className="text-[11px] text-slate-500">
                          Pengurus: {h.changedBy} {h.reason ? `• Alasan: ${h.reason}` : ""}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {detailTab === "docs" && (
                <div className="space-y-3">
                  <div className="space-y-2 max-h-[160px] overflow-y-auto">
                    {studentDocs.filter((d) => d.ownerId === detailTarget.id).map((doc) => (
                      <div key={doc.id} className="flex justify-between items-center p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs">
                        <div>
                          <div className="font-bold text-slate-800">{doc.namaFile}</div>
                          <div className="text-[10px] text-slate-400">{doc.kategori} • v{doc.versi} • {doc.ukuran}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                  {!isReadOnly && (
                    <div className="flex gap-2">
                      <select
                        value={docCategory}
                        onChange={(e) => setDocCategory(e.target.value as "KK" | "Akta Kelahiran" | "KTP")}
                        className="rounded-xl border border-slate-200 bg-white px-2 py-1.5 text-xs font-bold"
                      >
                        <option value="KK">KK</option>
                        <option value="Akta Kelahiran">Akta Kelahiran</option>
                        <option value="KTP">KTP Wali</option>
                      </select>
                      <Button
                        type="button"
                        onClick={() => {
                          const newDoc: DocumentRecord = {
                            id: "doc-" + Date.now(),
                            ownerId: detailTarget.id,
                            ownerName: detailTarget.namaLengkap,
                            kategori: docCategory,
                            namaFile: `${docCategory.toLowerCase().replace(/ /g, "_")}_${detailTarget.namaLengkap.toLowerCase().replace(/ /g, "_")}.pdf`,
                            ukuran: "1.2 MB",
                            tanggalUpload: new Date().toISOString().slice(0, 10),
                            versi: 1,
                          };
                          const nextDocs = [...studentDocs, newDoc];
                          setStudentDocs(nextDocs);
                          saveDocuments(nextDocs);
                          toast.success("Metadata berkas ditambahkan.");
                        }}
                        className="bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs"
                      >
                        Catat Berkas
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Status Change / Transfer Modal (Preserves ID) */}
      <Dialog open={!!actionTarget} onOpenChange={(o) => !o && setActionTarget(null)}>
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle>Mutasi &amp; Status Jama'ah</DialogTitle>
            <DialogDescription className="text-xs">
              ID Jama'ah (<span className="font-mono font-bold">{actionTarget?.id}</span>) tetap dipertahankan dan riwayat perubahan dicatat otomatis.
            </DialogDescription>
          </DialogHeader>
          {actionTarget && (
            <form onSubmit={handleSubmitStatusOrTransfer} className="space-y-4 text-xs">
              <div className="bg-slate-100 p-1 rounded-xl flex gap-1 font-bold">
                <button
                  type="button"
                  onClick={() => setActionMode("transfer")}
                  className={`flex-1 py-1.5 rounded-lg ${actionMode === "transfer" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"}`}
                >
                  Pindah Kelompok / Wilayah
                </button>
                <button
                  type="button"
                  onClick={() => setActionMode("status")}
                  className={`flex-1 py-1.5 rounded-lg ${actionMode === "status" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"}`}
                >
                  Ubah Status (6 Status)
                </button>
              </div>

              {actionMode === "transfer" ? (
                <div className="space-y-1.5">
                  <label className="font-bold text-slate-700">Kelompok Tujuan *</label>
                  <select
                    value={targetKelompokId}
                    onChange={(e) => setTargetKelompokId(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
                  >
                    {activeKelompoks.map((k) => {
                      const d = desas.find((x) => x.id === k.desaId);
                      return (
                        <option key={k.id} value={k.id}>
                          {formatKelompokDisplayName(k.namaKelompok)} ({formatDesaDisplayName(d?.nama) || "-"})
                        </option>
                      );
                    })}
                  </select>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <label className="font-bold text-slate-700">Status Jama'ah Baru *</label>
                  <select
                    value={targetStatus}
                    onChange={(e) => setTargetStatus(e.target.value as JamaahStatus)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
                  >
                    {ALL_JAMAAH_STATUSES.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </div>
              )}

              <div className="space-y-1.5">
                <label className="font-bold text-slate-700">Tanggal Efektif *</label>
                <Input type="date" value={actionDate} onChange={(e) => setActionDate(e.target.value)} required />
              </div>

              <div className="space-y-1.5">
                <label className="font-bold text-slate-700">Alasan Perubahan (Opsional)</label>
                <Input
                  placeholder="Contoh: Pindah domisili / lulus kuliah / dsb..."
                  value={actionReason}
                  onChange={(e) => setActionReason(e.target.value)}
                />
              </div>

              <Button
                type="submit"
                disabled={isActionSubmitting}
                className="w-full bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl inline-flex items-center justify-center gap-2"
              >
                {isActionSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {isActionSubmitting ? "Menyimpan Perubahan..." : "Simpan Perubahan & Catat Riwayat"}
              </Button>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Add / Edit Biodata 2-Step Zero-Scroll Wizard Dialog */}
      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent
          className={`w-[calc(100vw-0.75rem)] sm:max-w-[700px] rounded-2xl p-3 sm:p-5 flex flex-col max-h-[95dvh] ${
            wizardStep === 2 ? "overflow-hidden" : "overflow-y-auto"
          }`}
        >
          <DialogHeader className="space-y-1.5 shrink-0">
            <DialogTitle className="font-display text-base sm:text-lg font-bold text-slate-900">
              {isEdit ? "Edit Data Generus" : "Tambah Data Generus"}
            </DialogTitle>
            <DialogDescription className="text-[11px] sm:text-xs">
              {wizardStep === 1
                ? "Tahap 1/2: Lengkapi biodata ringkas Generus, lalu tekan LANJUT KE PENDAFTARAN WAJAH."
                : "Tahap 2/2: Posisikan wajah di bingkai kamera (opsional), lalu daftarkan / simpan data."}
            </DialogDescription>

            {/* Navigasi 2-Step Wizard */}
            <div
              aria-label="Tahapan formulir Generus"
              className="grid grid-cols-2 gap-1.5 pt-0.5"
            >
              <button
                type="button"
                onClick={() => setWizardStep(1)}
                className={`flex items-center justify-center gap-1.5 rounded-xl px-2 py-1.5 text-[11px] sm:text-xs font-black border transition-all ${
                  wizardStep === 1
                    ? "bg-emerald-600 text-white border-emerald-600 shadow-sm"
                    : "bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100"
                }`}
              >
                <span className="font-mono">01.</span> IDENTITAS &amp; KELUARGA
              </button>
              <button
                type="button"
                onClick={handleNextToFaceStep}
                className={`flex items-center justify-center gap-1.5 rounded-xl px-2 py-1.5 text-[11px] sm:text-xs font-black border transition-all ${
                  wizardStep === 2
                    ? "bg-indigo-600 text-white border-indigo-600 shadow-sm"
                    : "bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200"
                }`}
              >
                <span className="font-mono">02.</span> PENDAFTARAN WAJAH
              </button>
            </div>

            {!isEdit && wizardStep === 1 && (
              <div className="bg-slate-100 p-1 rounded-xl flex gap-1 text-[11px] font-bold">
                <button
                  type="button"
                  className="flex-1 py-1 rounded-lg bg-white text-emerald-800 shadow-sm"
                >
                  Input Manual
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsOpen(false);
                    setImportOpen(true);
                  }}
                  className="flex-1 py-1 rounded-lg text-slate-600 hover:text-slate-900"
                >
                  Upload File
                </button>
              </div>
            )}
          </DialogHeader>

          <form
            onSubmit={handleSubmit}
            noValidate
            className={`pt-1 ${wizardStep === 2 ? "flex flex-col flex-1 min-h-0 justify-between gap-2" : "space-y-2.5"}`}
          >
            {wizardStep === 1 && (
              <>
                <fieldset className="border border-slate-200 rounded-2xl p-2.5 sm:p-3 bg-white space-y-2">
                  <legend className="px-2 text-[10px] font-black uppercase tracking-wider text-emerald-800">
                    01. Identitas Generus
                  </legend>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div className="sm:col-span-2 space-y-0.5">
                      <label htmlFor="form-nama-lengkap" className="text-[11px] font-bold text-slate-700">
                        Nama Lengkap <span aria-hidden="true">*</span>
                      </label>
                      <Input
                        id="form-nama-lengkap"
                        placeholder="Nama lengkap generus / jama'ah"
                        value={formNama}
                        required
                        className="h-9 text-sm"
                        onChange={(e) => {
                          setFormNama(e.target.value);
                          if (formErrors.namaLengkap) setFormErrors((prev) => ({ ...prev, namaLengkap: "" }));
                        }}
                        aria-invalid={Boolean(formErrors.namaLengkap)}
                      />
                      {formErrors.namaLengkap && (
                        <p className="text-[10px] font-medium text-rose-600">{formErrors.namaLengkap}</p>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2 sm:col-span-2">
                      <div className="space-y-0.5">
                        <label htmlFor="form-nis-internal" className="text-[11px] font-bold text-slate-700">
                          NIS Internal <span aria-hidden="true">*</span>
                        </label>
                        <Input
                          id="form-nis-internal"
                          value={formNis}
                          required
                          className="h-9 text-xs sm:text-sm font-mono"
                          onChange={(e) => {
                            setFormNis(e.target.value);
                            if (formErrors.nisInternal) setFormErrors((prev) => ({ ...prev, nisInternal: "" }));
                          }}
                          aria-invalid={Boolean(formErrors.nisInternal)}
                        />
                        {formErrors.nisInternal && (
                          <p className="text-[10px] font-medium text-rose-600">{formErrors.nisInternal}</p>
                        )}
                      </div>

                      <div className="space-y-0.5">
                        <label htmlFor="form-jenis-kelamin" className="text-[11px] font-bold text-slate-700">
                          Jenis Kelamin <span aria-hidden="true">*</span>
                        </label>
                        <select
                          id="form-jenis-kelamin"
                          value={formGender}
                          onChange={(e) => setFormGender(e.target.value as "Laki-laki" | "Perempuan")}
                          className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs sm:text-sm h-9"
                        >
                          <option value="Laki-laki">Laki-laki</option>
                          <option value="Perempuan">Perempuan</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 sm:col-span-2 items-end">
                      <div className="space-y-0.5">
                        <label htmlFor="form-tanggal-lahir" className="text-[11px] font-bold text-slate-700">
                          Tgl Lahir (Opsional)
                        </label>
                        <Input
                          id="form-tanggal-lahir"
                          type="date"
                          value={formTglLahir}
                          className="h-9 text-xs sm:text-sm"
                          onChange={(e) => {
                            setFormTglLahir(e.target.value);
                            if (formErrors.tanggalLahir) setFormErrors((prev) => ({ ...prev, tanggalLahir: "" }));
                          }}
                          aria-invalid={Boolean(formErrors.tanggalLahir)}
                        />
                        {formErrors.tanggalLahir && (
                          <p className="text-[10px] font-medium text-rose-600">{formErrors.tanggalLahir}</p>
                        )}
                      </div>

                      <div className="space-y-0.5">
                        <span className="text-[11px] font-bold text-slate-600 block">Kategori Usia</span>
                        <div className="h-9 px-2.5 rounded-xl border border-emerald-200 bg-emerald-50/40 flex items-center justify-between text-[11px]">
                          {liveAgePreview.isEmpty ? (
                            <span className="text-slate-500 font-medium truncate">Belum diisi</span>
                          ) : liveAgePreview.valid ? (
                            <>
                              <span className="font-bold text-slate-900">{liveAgePreview.age} Thn</span>
                              <Badge className="bg-emerald-600 text-white border-none text-[10px]">
                                {liveAgePreview.kat}
                              </Badge>
                            </>
                          ) : (
                            <span className="text-rose-600 font-semibold truncate">{liveAgePreview.reason}</span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="sm:col-span-2 flex flex-wrap gap-1.5">
                      {!isEdit && (
                        <button
                          type="button"
                          onClick={() => setShowOcrQuickFill((v) => !v)}
                          className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2 py-1 flex items-center gap-1"
                        >
                          <Sparkles className="h-3 w-3" />
                          {showOcrQuickFill ? "Tutup OCR" : "Scan OCR KK/Akta"}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setShowAliasInput((v) => !v)}
                        className="text-[10px] font-bold text-slate-700 bg-slate-100 border border-slate-200 rounded-lg px-2 py-1"
                      >
                        {showAliasInput ? "Tutup Alias TTS" : "+ Alias Suara TTS"}
                      </button>
                    </div>

                    {!isEdit && showOcrQuickFill && (
                      <div className="sm:col-span-2 bg-emerald-500/10 border border-emerald-500/20 p-2 rounded-xl space-y-1">
                        <span className="text-[10px] font-bold text-emerald-900 flex items-center gap-1">
                          <Sparkles className="h-3 w-3 text-emerald-600" /> Foto KK / Akta Kelahiran
                        </span>
                        <Input
                          type="file"
                          accept="image/*"
                          onChange={handleAiOcrScan}
                          disabled={scanning}
                          className="bg-white rounded-xl text-xs h-8 cursor-pointer"
                        />
                      </div>
                    )}

                    {(showAliasInput || Boolean(formPronunciationAlias)) && (
                      <div className="sm:col-span-2 space-y-0.5">
                        <label htmlFor="form-pronunciation-alias" className="text-[11px] font-bold text-slate-700">
                          Alias Pelafalan Suara TTS (Opsional)
                        </label>
                        <Input
                          id="form-pronunciation-alias"
                          placeholder="Contoh: Tisha / Syafiq (untuk pengucapan suara presensi)"
                          value={formPronunciationAlias}
                          onChange={(e) => setFormPronunciationAlias(e.target.value)}
                          className="h-8 text-xs"
                        />
                      </div>
                    )}
                  </div>
                </fieldset>

                <fieldset className="border border-slate-200 rounded-2xl p-2.5 sm:p-3 bg-white space-y-2">
                  <legend className="px-2 text-[10px] font-black uppercase tracking-wider text-emerald-800">
                    02. Data Keluarga, Pendidikan &amp; Wilayah
                  </legend>

                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-0.5">
                      <label htmlFor="form-desa-internal" className="text-[11px] font-bold text-slate-700">
                        Desa Internal <span aria-hidden="true">*</span>
                      </label>
                      <select
                        id="form-desa-internal"
                        value={formDesaId}
                        onChange={(e) => {
                          const nextDesa = e.target.value;
                          setFormDesaId(nextDesa);
                          const firstKlp = activeKelompoks.find((k) => k.desaId === nextDesa);
                          setFormKelompokId(firstKlp ? firstKlp.id : "");
                          if (formErrors.desaId || formErrors.kelompokId) {
                            setFormErrors((prev) => ({ ...prev, desaId: "", kelompokId: "" }));
                          }
                        }}
                        disabled={actor.level === "desa" || actor.level === "kelompok"}
                        className="w-full rounded-xl border border-slate-200 bg-white px-2 py-1 text-xs h-9 font-semibold"
                      >
                        {desas.map((d) => (
                          <option key={d.id} value={d.id}>{formatDesaDisplayName(d.nama)}</option>
                        ))}
                      </select>
                      {formErrors.desaId && (
                        <p className="text-[10px] font-medium text-rose-600">{formErrors.desaId}</p>
                      )}
                    </div>

                    <div className="space-y-0.5">
                      <label htmlFor="form-kelompok-binaan" className="text-[11px] font-bold text-slate-700">
                        Kelompok <span aria-hidden="true">*</span>
                      </label>
                      <select
                        id="form-kelompok-binaan"
                        value={formKelompokId}
                        onChange={(e) => {
                          setFormKelompokId(e.target.value);
                          if (formErrors.kelompokId) setFormErrors((prev) => ({ ...prev, kelompokId: "" }));
                        }}
                        disabled={actor.level === "kelompok"}
                        className="w-full rounded-xl border border-slate-200 bg-white px-2 py-1 text-xs h-9 font-semibold"
                      >
                        {activeKelompoks.filter((k) => k.desaId === formDesaId).length === 0 ? (
                          <option value="">-- Tidak ada --</option>
                        ) : (
                          activeKelompoks
                            .filter((k) => k.desaId === formDesaId)
                            .map((k) => (
                              <option key={k.id} value={k.id}>{formatKelompokDisplayName(k.namaKelompok)}</option>
                            ))
                        )}
                      </select>
                      {formErrors.kelompokId && (
                        <p className="text-[10px] font-medium text-rose-600">{formErrors.kelompokId}</p>
                      )}
                    </div>

                    <div className="space-y-0.5">
                      <label htmlFor="form-orang-tua" className="text-[11px] font-bold text-slate-700">Nama Orang Tua</label>
                      <Input
                        id="form-orang-tua"
                        placeholder="Nama ayah/wali"
                        value={formOrangTua}
                        onChange={(e) => setFormOrangTua(e.target.value)}
                        className="h-8 text-xs"
                      />
                    </div>

                    <div className="space-y-0.5">
                      <label htmlFor="form-wa-orang-tua" className="text-[11px] font-bold text-slate-700">WhatsApp Wali</label>
                      <Input
                        id="form-wa-orang-tua"
                        placeholder="08xxxxxxxxxx"
                        value={formWaOrangTua}
                        onChange={(e) => {
                          setFormWaOrangTua(e.target.value);
                          if (formErrors.whatsappOrangTua) {
                            setFormErrors((prev) => ({ ...prev, whatsappOrangTua: "" }));
                          }
                        }}
                        aria-invalid={Boolean(formErrors.whatsappOrangTua)}
                        className="h-8 text-xs"
                      />
                      {formErrors.whatsappOrangTua && (
                        <p className="text-[10px] font-medium text-rose-600">{formErrors.whatsappOrangTua}</p>
                      )}
                    </div>

                    <details className="col-span-2 group border border-slate-100 rounded-xl bg-slate-50/70 px-2.5 py-1.5">
                      <summary className="cursor-pointer text-[11px] font-bold text-slate-600 select-none">
                        Data Tambahan Opsional (Status, Sekolah, Kelas, RFID, Catatan)
                      </summary>
                      <div className="grid grid-cols-2 gap-2 pt-2">
                        <div className="col-span-2 space-y-0.5">
                          <label htmlFor="form-status-jamaah" className="text-[10px] font-bold text-slate-600">
                            Status Keaktifan
                          </label>
                          <select
                            id="form-status-jamaah"
                            value={formStatus}
                            onChange={(e) => setFormStatus(e.target.value as JamaahStatus)}
                            className="w-full rounded-xl border border-slate-200 bg-white px-2 py-1 text-xs h-8 font-semibold"
                          >
                            {ALL_JAMAAH_STATUSES.map((s) => (
                              <option key={s} value={s}>{s}</option>
                            ))}
                          </select>
                        </div>
                        <div className="space-y-0.5">
                          <label htmlFor="form-sekolah" className="text-[10px] font-bold text-slate-600">Nama Sekolah</label>
                          <Input
                            id="form-sekolah"
                            placeholder="SDN / SMPN / SMAN"
                            value={formSekolah}
                            onChange={(e) => setFormSekolah(e.target.value)}
                            className="h-8 text-xs bg-white"
                          />
                        </div>
                        <div className="space-y-0.5">
                          <label htmlFor="form-kelas" className="text-[10px] font-bold text-slate-600">Kelas</label>
                          <Input
                            id="form-kelas"
                            placeholder="5, 8B, XII..."
                            value={formKelas}
                            onChange={(e) => setFormKelas(e.target.value)}
                            className="h-8 text-xs bg-white"
                          />
                        </div>
                        <div className="col-span-2 space-y-1">
                          <label htmlFor="form-rfid-uid" className="text-[10px] font-bold text-slate-600 block">
                            Identitas Kartu RFID / NFC (13.56 MHz / 125 kHz)
                          </label>
                          <div className="flex flex-wrap gap-1">
                            <Input
                              id="form-rfid-uid"
                              value={formRfidUid}
                              onChange={(e) => {
                                setFormRfidUid(e.target.value);
                                setFormRfidReaderType("MANUAL_ADMIN");
                                setFormRfidStatusMsg(null);
                              }}
                              placeholder="Tap NFC HP / IoT atau ketik UID"
                              className="font-mono flex-1 h-8 text-xs min-w-[130px] bg-white"
                            />
                            <Button
                              type="button"
                              variant={formRfidReader.nfcActive ? "destructive" : "default"}
                              onClick={() => void formRfidReader.startNfc()}
                              className={`rounded-xl text-[10px] h-8 px-2.5 shrink-0 font-bold ${
                                formRfidReader.nfcActive ? "" : "bg-emerald-600 hover:bg-emerald-700 text-white"
                              }`}
                            >
                              {formRfidReader.nfcActive ? "Stop NFC" : "Scan NFC"}
                            </Button>
                            <Button
                              type="button"
                              variant={formRfidReader.iotActive ? "destructive" : "outline"}
                              onClick={formRfidReader.toggleIot}
                              className="rounded-xl text-[10px] h-8 px-2 shrink-0"
                            >
                              {formRfidReader.iotActive ? "Batal IoT" : "IoT"}
                            </Button>
                          </div>
                          {(formRfidStatusMsg || formRfidReader.statusMessage) && (
                            <p className="text-[10px] font-semibold text-emerald-700">
                              {formRfidStatusMsg || formRfidReader.statusMessage}
                            </p>
                          )}
                        </div>
                        <div className="space-y-0.5">
                          <label htmlFor="form-catatan" className="text-[10px] font-bold text-slate-600">Catatan</label>
                          <Input
                            id="form-catatan"
                            value={formCatatan}
                            onChange={(e) => setFormCatatan(e.target.value)}
                            className="h-8 text-xs bg-white"
                          />
                        </div>
                      </div>
                    </details>
                  </div>
                </fieldset>

                <div className="sticky bottom-0 bg-white/95 backdrop-blur pt-1.5 pb-0.5 flex flex-wrap items-center justify-end gap-2 border-t border-slate-100">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setIsOpen(false)}
                    className="min-h-[42px] rounded-xl text-xs font-bold px-3.5"
                  >
                    Batal
                  </Button>
                  {isEdit && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={isSubmitting}
                      onClick={() => void submitGenerusWizard({ skipFaceCapture: true })}
                      className="min-h-[42px] rounded-xl text-xs font-bold border-emerald-300 text-emerald-800 hover:bg-emerald-50 px-3"
                    >
                      {isSubmitting ? "Menyimpan..." : "SIMPAN BIODATA"}
                    </Button>
                  )}
                  <Button
                    type="button"
                    onClick={handleNextToFaceStep}
                    className="flex-1 sm:flex-none min-h-[44px] bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl px-4 font-black text-xs sm:text-sm"
                  >
                    NEXT: LANJUT KE PENDAFTARAN WAJAH &rarr;
                  </Button>
                </div>
              </>
            )}

            {wizardStep === 2 && (
              <>
                <div className="flex-1 min-h-0 flex flex-col gap-2">
                  <div className="bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs shrink-0">
                    <div className="min-w-0 truncate">
                      <strong className="text-slate-900">{formNama || "Generus Baru"}</strong>
                      <span className="text-slate-500 font-mono text-[10px] ml-2">{formNis}</span>
                    </div>
                    <Badge variant="outline" className="text-[10px] bg-white shrink-0">
                      {formatKelompokDisplayName(
                        kelompoks.find((k) => k.id === formKelompokId)?.namaKelompok || "-",
                      )}
                    </Badge>
                  </div>

                  <GenerusFaceRegistrationSection
                    compact
                    generusId={isEdit ? currentId : undefined}
                    generusName={formNama}
                    parentName={formOrangTua}
                    initialStatus={
                      isEdit && currentId
                        ? getFaceRegistrationStatus(currentId)
                        : "BELUM_TERDAFTAR"
                    }
                    externalStatusOverride={faceRegStatusOverride}
                    externalError={faceRegError}
                    initialCapture={pendingFaceCapture}
                    disabled={isSubmitting}
                    onCaptureReady={(capture) => {
                      setPendingFaceCapture(capture);
                      if (capture) {
                        setFaceRegError(null);
                        setFaceRegStatusOverride(undefined);
                      }
                    }}
                    onConfirmUseFace={() => void submitGenerusWizard({ skipFaceCapture: false })}
                    onRevokeExisting={
                      isEdit && currentId
                        ? async () => {
                            const res = await deleteFaceEnrollmentAsync(
                              currentId,
                              "Penghapusan wajah dari Edit Data Generus",
                            );
                            if (res.ok) {
                              toast.success("Data biometrik wajah berhasil dihapus.");
                              setFaceRegStatusOverride("BELUM_TERDAFTAR");
                              refresh();
                            } else {
                              toast.error(res.error || "Gagal menghapus data biometrik.");
                            }
                          }
                        : undefined
                    }
                  />
                </div>

                {/* Sticky Bottom Action Bar (Selalu terlihat tanpa scroll, aman untuk safe-area iPhone/Android) */}
                <div className="shrink-0 bg-white pt-2 pb-[max(0.25rem,env(safe-area-inset-bottom))] flex items-center gap-1.5 border-t border-slate-100">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={isSubmitting}
                    onClick={() => setWizardStep(1)}
                    className="min-h-[44px] rounded-xl text-[11px] sm:text-xs font-bold px-2.5 sm:px-3.5 shrink-0"
                  >
                    &larr; BACK / KEMBALI
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={isSubmitting}
                    onClick={() => void submitGenerusWizard({ skipFaceCapture: true })}
                    className="min-h-[44px] rounded-xl text-[11px] sm:text-xs font-bold border-amber-300 text-amber-800 hover:bg-amber-50 px-2.5 shrink-0"
                  >
                    LEWATI SEMENTARA
                  </Button>
                  <Button
                    type="submit"
                    disabled={isSubmitting}
                    className="flex-1 min-h-[44px] bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl px-3 font-black text-[11px] sm:text-sm gap-1.5"
                  >
                    {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                    {isSubmitting
                      ? isEdit
                        ? "Menyimpan..."
                        : "Mendaftarkan..."
                      : isEdit
                        ? "SIMPAN PERUBAHAN GENERUS"
                        : "SIMPAN DATA GENERUS"}
                  </Button>
                </div>
              </>
            )}
          </form>
        </DialogContent>
      </Dialog>

      {/* Bulk Import Modal (Lazy-loaded on demand) */}
      {importOpen && (
        <Suspense fallback={null}>
          <BulkImportModal
            open={importOpen}
            onOpenChange={setImportOpen}
            actor={actor}
            desas={desas}
            kelompoks={kelompoks}
            existingJamaah={allExistingJamaah}
            importHistory={importHistory}
            onSwitchToManual={handleOpenAdd}
            onImportCompleted={(affectedIds) => {
              if (affectedIds && affectedIds.length > 0) {
                setHighlightedGenerusIds(affectedIds);
              }
              refresh();
            }}
            onAppreciationTriggered={(payload) => {
              if (payload.persistedToSupabase && payload.insertedCount + payload.updatedCount > 0) {
                setImportOpen(false);
                setAppreciationPayload(payload);
                setAppreciationOpen(true);
              }
            }}
          />
        </Suspense>
      )}

      {/* Appreciation Modal (Strictly shown ONLY after confirmed DB save) */}
      <GenerusAppreciationModal
        open={appreciationOpen}
        payload={appreciationPayload}
        onClose={() => setAppreciationOpen(false)}
        onViewGenerus={(affectedIds) => {
          setAppreciationOpen(false);
          setImportOpen(false);
          setViewMode("induk");
          setAgeTab("Semua");
          setSearchInput("");
          setFilter(createDefaultFilterState());
          if (affectedIds && affectedIds.length > 0) {
            setHighlightedGenerusIds(affectedIds);
          }
          refresh();
        }}
      />

      {/* Quick Link RFID / NFC Dialog */}
      <Dialog
        open={!!quickLinkStudent}
        onOpenChange={(o) => {
          if (!o) {
            stopQuickNfc();
            setQuickLinkStudent(null);
          }
        }}
      >
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="font-black">Identitas Kartu RFID / NFC</DialogTitle>
            <DialogDescription className="text-xs">
              Tautkan kartu <strong>13.56 MHz (NFC)</strong> atau{" "}
              <strong>125 kHz (RFID)</strong> ke <strong>{quickLinkStudent?.namaLengkap}</strong>.
              Status saat ini:{" "}
              <strong>{quickLinkStudent?.rfidUid ? "Terdaftar" : "Belum Terdaftar"}</strong>.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                onClick={() => void handleStartQuickNfc()}
                className={`flex-1 min-h-[40px] text-xs font-bold ${
                  quickLinkRfidReader.nfcActive
                    ? "bg-rose-600 hover:bg-rose-700 text-white"
                    : "bg-emerald-600 hover:bg-emerald-700 text-white"
                }`}
              >
                {quickLinkRfidReader.nfcActive ? "Hentikan NFC" : "Scan NFC HP"}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={quickLinkRfidReader.toggleIot}
                className="min-h-[40px] text-xs font-bold"
              >
                {quickLinkRfidReader.iotActive ? "Batal IoT" : "Pindai IoT"}
              </Button>
            </div>
            <div className="flex gap-2">
              <Input
                value={quickLinkRfid}
                onChange={(e) => {
                  setQuickLinkRfid(e.target.value);
                  setQuickLinkReader("MANUAL_ADMIN");
                  setQuickLinkStatusMsg(null);
                }}
                placeholder="UID Kartu (mis. 04A1B2C3 / 0012345678)"
                className="font-mono flex-1"
              />
              <Button
                type="button"
                variant="outline"
                onClick={async () => {
                  const chk = await checkRfidUidOnServer(quickLinkRfid, quickLinkStudent?.id);
                  setQuickLinkStatusMsg(chk.message || chk.status);
                  if (chk.cardFrequency) setQuickLinkFreq(chk.cardFrequency);
                }}
                className="text-xs shrink-0"
              >
                Cek UID
              </Button>
            </div>
            {quickLinkStatusMsg && (
              <div
                role="status"
                aria-live="polite"
                className="p-2 rounded-xl bg-slate-50 border border-slate-200 text-[11px] font-semibold text-slate-700"
              >
                {quickLinkStatusMsg}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  stopQuickNfc();
                  setQuickLinkStudent(null);
                }}
                className="text-xs"
              >
                Batal
              </Button>
              <Button
                type="button"
                disabled={isSavingQuickLink || !quickLinkRfid.trim()}
                onClick={() => void handleSaveQuickLink()}
                className="bg-indigo-700 text-white text-xs font-bold"
              >
                {isSavingQuickLink ? "Menyimpan..." : "Simpan Tautan"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete Generus Confirmation Dialog */}
      <Dialog
        open={!!deleteTarget}
        onOpenChange={(o) => {
          if (!o && !isDeleting) {
            setDeleteTarget(null);
            setDeleteReason("");
          }
        }}
      >
        <DialogContent className="sm:max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-rose-700 flex items-center gap-2">
              <Trash2 className="h-4 w-4" /> Konfirmasi Hapus Data Generus
            </DialogTitle>
            <DialogDescription className="text-xs">
              Periksa identitas Generus berikut sebelum menghapus. Riwayat presensi dan transaksi historis tetap dijaga keutuhannya (soft delete).
            </DialogDescription>
          </DialogHeader>
          {deleteTarget && (
            <form onSubmit={handleConfirmDelete} className="space-y-4 text-xs">
              <div className="p-3.5 rounded-xl bg-rose-50/70 border border-rose-200 space-y-1.5">
                <div className="font-bold text-slate-900 text-sm">{deleteTarget.namaLengkap}</div>
                <div className="text-slate-600 font-mono">
                  NIS: {deleteTarget.nisInternal} • ID: {deleteTarget.id}
                </div>
                <div className="text-slate-700">
                  Desa: <strong>{formatDesaDisplayName(deleteTarget.namaDesa)}</strong> • Kelompok:{" "}
                  <strong>{formatKelompokDisplayName(deleteTarget.namaKelompok)}</strong>
                </div>
                <div className="text-slate-600">
                  Status: <strong>{deleteTarget.statusJamaah}</strong>
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="delete-generus-reason" className="font-bold text-slate-700 block">
                  Alasan Penghapusan <span aria-hidden="true">*</span>
                </label>
                <Input
                  id="delete-generus-reason"
                  placeholder="Contoh: Data ganda / data uji / salah input..."
                  value={deleteReason}
                  onChange={(e) => setDeleteReason(e.target.value)}
                  disabled={isDeleting}
                  required
                />
              </div>

              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={isDeleting}
                  onClick={() => {
                    setDeleteTarget(null);
                    setDeleteReason("");
                  }}
                  className="rounded-xl text-xs"
                >
                  Batal
                </Button>
                <Button
                  type="submit"
                  disabled={isDeleting || deleteReason.trim().length < 3}
                  className="bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-bold inline-flex items-center gap-1.5"
                >
                  {isDeleting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {isDeleting ? "Menghapus..." : "Ya, Hapus Data"}
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Dialog Arsip Terhapus & Pemulihan Biodata (Mempertahankan ID & NIS Lama) */}
      <Dialog open={archiveOpen} onOpenChange={(o) => !restoringId && setArchiveOpen(o)}>
        <DialogContent className="sm:max-w-xl max-h-[85vh] overflow-y-auto rounded-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-slate-900">
              <History className="h-4 w-4 text-emerald-600" /> Arsip Biodata Terhapus (Soft Delete)
            </DialogTitle>
            <DialogDescription className="text-xs">
              Biodata yang dihapus secara lunak dapat dipulihkan beserta ID internal dan NIS aslinya. Template wajah lama tidak aktif selama berada di arsip dan hanya dipulihkan bila persetujuan biometrik masih aktif.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 text-xs">
            <label className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={restoreBioFlag}
                onChange={(e) => setRestoreBioFlag(e.target.checked)}
              />
              <span className="text-slate-700">
                Pulihkan template wajah lama secara otomatis hanya jika persetujuan biometrik masih <strong>ACTIVE</strong> (opsional)
              </span>
            </label>

            {archiveLoading ? (
              <div className="py-8 text-center text-slate-500 flex items-center justify-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin" /> Memuat arsip terhapus...
              </div>
            ) : archiveError ? (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800">
                {archiveError}
              </div>
            ) : archivedDeletedRows.length === 0 ? (
              <div className="py-8 text-center text-slate-500 border border-dashed border-slate-200 rounded-xl">
                Tidak ada data Generus di arsip terhapus dalam cakupan wilayah Anda.
              </div>
            ) : (
              <div className="space-y-2">
                {archivedDeletedRows.map((rec) => {
                  const klpName =
                    kelompoks.find((k) => k.id === rec.kelompokId)?.namaKelompok || rec.kelompokId;
                  return (
                    <div
                      key={rec.id}
                      className="p-3 rounded-xl border border-slate-200 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div className="space-y-0.5">
                        <div className="font-bold text-slate-900">{rec.namaLengkap}</div>
                        <div className="font-mono text-[11px] text-slate-600">
                          NIS: {rec.nisInternal} • ID: {rec.id}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Kelompok: {formatKelompokDisplayName(klpName)} • Dihapus:{" "}
                          {rec.deletedAt ? formatDateDDMMYYYY(rec.deletedAt.slice(0, 10)) : "-"} (
                          {rec.deleteReason || "Tanpa catatan"})
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        disabled={restoringId === rec.id}
                        onClick={async () => {
                          setRestoringId(rec.id);
                          const res = await restoreDeletedJamaahOnServer({
                            generusId: rec.id,
                            reason: "Pemulihan biodata Generus dari arsip oleh admin",
                            restoreBiometricsIfValid: restoreBioFlag,
                          });
                          setRestoringId(null);
                          if (!res.ok) {
                            toast.error(res.error || "Gagal memulihkan biodata Generus.");
                            return;
                          }
                          toast.success(
                            `Biodata ${rec.namaLengkap} (${rec.nisInternal}) dipulihkan. Status wajah: ${res.result?.biometricStatus === "RESTORED" ? "Aktif Kembali" : "Perlu Registrasi Ulang"}.`,
                          );
                          setArchivedDeletedRows((prev) => prev.filter((x) => x.id !== rec.id));
                          refresh();
                        }}
                        className="bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold shrink-0"
                      >
                        {restoringId === rec.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5 mr-1" />
                        )}
                        Pulihkan
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
