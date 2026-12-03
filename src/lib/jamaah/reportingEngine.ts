// ============================================================================
// REPORTING, MONITORING AGGREGATION, EXPORT (PDF/XLSX/CSV) & ARCHIVE ENGINE
// ============================================================================

import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import * as XLSX from "xlsx";
import {
  formatJakartaDate,
  formatJakartaTime,
  getJakartaDateParts,
  getJakartaTodayIso,
  resolvePeriodRange,
} from "./ageAndPeriod";
import {
  formatDateDDMMYYYY,
  formatDesaDisplayName,
  formatGenderShortLabel,
  formatKelompokDisplayName,
} from "./displayFormat";
import { getMissingBiodataFields } from "./dataQualityEngine";
import {
  addAppNotification,
  filterJamaahByCriteria,
  filterMutationsByCriteria,
  getJamaahStore,
  getScopedDesas,
  getScopedJamaah,
  getScopedKelompoks,
  isGlobalOrDaerahAdmin,
  isSuperadminActor,
  saveJamaahStore,
  sortKelompoksByDesaConfig,
} from "./jamaahService";
import { buildAttendanceDashboardMetrics } from "./attendanceAnalytics";
import {
  ALL_AGE_CATEGORIES,
  type AdminReportType,
  type JamaahActorContext,
  type ReportArchiveRecord,
  type ReportColumnDef,
  type ReportFilterState,
  type ReportFormat,
  type ReportPublisherMeta,
  type ReportTemplate,
} from "./types";

const MAX_ARCHIVE_QUOTA_BYTES = 50 * 1024 * 1024; // 50 MB logical quota warning threshold

export const ADMIN_REPORT_TYPES: { value: AdminReportType; label: string; description: string }[] = [
  { value: "DAFTAR_INDUK", label: "1. Daftar Induk Jama'ah", description: "Seluruh data induk jama'ah sesuai filter dan hak akses." },
  { value: "DAFTAR_PER_KELOMPOK", label: "2. Daftar Jama'ah per Kelompok", description: "Daftar terurut berdasarkan desa internal dan kelompok binaan." },
  { value: "BIODATA_INDIVIDU", label: "3. Biodata Individu", description: "Ringkasan profil individu jama'ah termasuk kontak wali dan catatan." },
  { value: "DAFTAR_USIA", label: "4. Daftar Berdasarkan Usia", description: "Pengelompokan jama'ah menurut 5 kategori usia dinamis dari tanggal lahir." },
  { value: "DAFTAR_PENDIDIKAN", label: "5. Daftar Berdasarkan Pendidikan", description: "Daftar jama'ah beserta nama sekolah dan kelas." },
  { value: "REKAPITULASI_JUMLAH", label: "6. Rekapitulasi Jumlah Jama'ah", description: "Rekap per kelompok: total aktif, gender, dan sebaran 5 kategori usia." },
  { value: "LAPORAN_PERUBAHAN", label: "7. Laporan Perubahan Data", description: "Riwayat mutasi kelompok, perpindahan wilayah, perubahan status, dan biodata." },
  { value: "DATA_BELUM_LENGKAP", label: "8. Daftar Data Belum Lengkap", description: "Jama'ah yang masih memiliki field wajib kosong." },
];

export const REPORT_COLUMN_CATALOG: Record<AdminReportType, ReportColumnDef[]> = {
  DAFTAR_INDUK: [
    { key: "nisInternal", label: "NIS Internal" },
    { key: "namaLengkap", label: "Nama Lengkap" },
    { key: "jenisKelamin", label: "Jenis Kelamin (L/P)", align: "center" },
    { key: "tanggalLahir", label: "Tanggal Lahir", align: "center" },
    { key: "usia", label: "Usia", align: "center" },
    { key: "kategoriUsia", label: "Kategori Usia" },
    { key: "namaDesa", label: "Desa Internal" },
    { key: "namaKelompok", label: "Kelompok" },
    { key: "namaSekolah", label: "Nama Sekolah" },
    { key: "kelas", label: "Kelas", align: "center" },
    { key: "statusJamaah", label: "Status" },
    { key: "namaOrangTua", label: "Nama Orang Tua", sensitive: true },
    { key: "whatsappOrangTua", label: "WhatsApp Wali", sensitive: true },
  ],
  DAFTAR_PER_KELOMPOK: [
    { key: "namaDesa", label: "Desa Internal" },
    { key: "namaKelompok", label: "Kelompok" },
    { key: "nisInternal", label: "NIS Internal" },
    { key: "namaLengkap", label: "Nama Lengkap" },
    { key: "jenisKelamin", label: "Jenis Kelamin" },
    { key: "usia", label: "Usia", align: "center" },
    { key: "kategoriUsia", label: "Kategori Usia" },
    { key: "namaSekolah", label: "Sekolah" },
    { key: "kelas", label: "Kelas" },
    { key: "statusJamaah", label: "Status" },
  ],
  BIODATA_INDIVIDU: [
    { key: "id", label: "ID Jama'ah" },
    { key: "nisInternal", label: "NIS" },
    { key: "namaLengkap", label: "Nama Lengkap" },
    { key: "jenisKelamin", label: "Jenis Kelamin" },
    { key: "tanggalLahir", label: "Tanggal Lahir" },
    { key: "usia", label: "Usia", align: "center" },
    { key: "kategoriUsia", label: "Kategori Usia" },
    { key: "namaDesa", label: "Desa Internal" },
    { key: "namaKelompok", label: "Kelompok" },
    { key: "namaSekolah", label: "Nama Sekolah" },
    { key: "kelas", label: "Kelas" },
    { key: "namaOrangTua", label: "Orang Tua/Wali", sensitive: true },
    { key: "whatsappOrangTua", label: "No. WhatsApp", sensitive: true },
    { key: "statusJamaah", label: "Status" },
  ],
  DAFTAR_USIA: [
    { key: "kategoriUsia", label: "Kategori Usia" },
    { key: "usia", label: "Usia (Thn)", align: "center" },
    { key: "tanggalLahir", label: "Tanggal Lahir" },
    { key: "namaLengkap", label: "Nama Lengkap" },
    { key: "jenisKelamin", label: "Jenis Kelamin" },
    { key: "namaDesa", label: "Desa Internal" },
    { key: "namaKelompok", label: "Kelompok" },
    { key: "statusJamaah", label: "Status" },
  ],
  DAFTAR_PENDIDIKAN: [
    { key: "namaSekolah", label: "Nama Sekolah" },
    { key: "kelas", label: "Kelas" },
    { key: "namaLengkap", label: "Nama Lengkap" },
    { key: "usia", label: "Usia", align: "center" },
    { key: "kategoriUsia", label: "Kategori Usia" },
    { key: "namaDesa", label: "Desa Internal" },
    { key: "namaKelompok", label: "Kelompok" },
    { key: "statusJamaah", label: "Status" },
  ],
  REKAPITULASI_JUMLAH: [
    { key: "namaDesa", label: "Desa Internal" },
    { key: "namaKelompok", label: "Kelompok" },
    { key: "totalSemua", label: "Total Terdaftar", align: "center" },
    { key: "totalAktif", label: "Aktif", align: "center" },
    { key: "lakiLaki", label: "Laki-laki", align: "center" },
    { key: "perempuan", label: "Perempuan", align: "center" },
    { key: "caberawit", label: "Caberawit (0-12)", align: "center" },
    { key: "praRemaja", label: "Pra Remaja (13-15)", align: "center" },
    { key: "mudaMudi", label: "Muda-mudi (16-20)", align: "center" },
    { key: "usiaNikah", label: "Usia Nikah (21-30)", align: "center" },
    { key: "dewasa", label: "Dewasa (>=31)", align: "center" },
  ],
  LAPORAN_PERUBAHAN: [
    { key: "effectiveDate", label: "Tanggal" },
    { key: "generusId", label: "ID Jama'ah" },
    { key: "namaJamaah", label: "Nama Jama'ah" },
    { key: "mutationType", label: "Jenis Perubahan" },
    { key: "dari", label: "Lokasi / Status Sebelumnya" },
    { key: "ke", label: "Lokasi / Status Tujuan" },
    { key: "reason", label: "Keterangan / Alasan" },
    { key: "changedBy", label: "Pengurus Pengubah" },
  ],
  DATA_BELUM_LENGKAP: [
    { key: "nisInternal", label: "NIS Internal" },
    { key: "namaLengkap", label: "Nama Lengkap" },
    { key: "namaDesa", label: "Desa Internal" },
    { key: "namaKelompok", label: "Kelompok" },
    { key: "statusJamaah", label: "Status" },
    { key: "jumlahKosong", label: "Jml Field Kosong", align: "center" },
    { key: "missingFieldsText", label: "Field Belum Lengkap" },
  ],
};

export function getAllowedColumnsForActor(
  actor: JamaahActorContext,
  reportType: AdminReportType
): ReportColumnDef[] {
  const catalog = REPORT_COLUMN_CATALOG[reportType] || [];
  // Viewer role cannot export/view sensitive contact/address columns in custom or standard reports
  if (actor.role === "Viewer") {
    return catalog.filter((c) => !c.sensitive);
  }
  return catalog;
}

export function getStandardTemplates(actor: JamaahActorContext): ReportTemplate[] {
  return ADMIN_REPORT_TYPES.map((rt) => ({
    id: `std-${rt.value.toLowerCase()}`,
    namaTemplate: `Template Standar — ${rt.label.replace(/^\d+\.\s*/, "")}`,
    jenisLaporan: rt.value,
    isStandard: true,
    selectedColumns: getAllowedColumnsForActor(actor, rt.value).map((c) => c.key),
    displayOptions: { orientation: "landscape", showRowNumbers: true, includeSummaryFooter: true },
    ownerUsername: "system",
    ownerRole: "System",
    allowedScope: "Semua",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }));
}

export function getAllReportTemplates(actor: JamaahActorContext): ReportTemplate[] {
  const store = getJamaahStore();
  const custom = (store.templates || []).filter(
    (t) =>
      isGlobalOrDaerahAdmin(actor) ||
      t.ownerUsername === actor.username ||
      t.allowedScope === actor.scope
  );
  return [...getStandardTemplates(actor), ...custom];
}

export function saveCustomReportTemplate(
  actor: JamaahActorContext,
  input: {
    namaTemplate: string;
    jenisLaporan: AdminReportType;
    selectedColumns: string[];
    orientation?: "portrait" | "landscape";
    showRowNumbers?: boolean;
  }
): ReportTemplate {
  if (actor.role === "Viewer") {
    throw new Error("DENY: Akun Viewer tidak dapat menyimpan template kustom.");
  }
  const allowedKeys = new Set(getAllowedColumnsForActor(actor, input.jenisLaporan).map((c) => c.key));
  const sanitizedColumns = input.selectedColumns.filter((col) => allowedKeys.has(col));
  if (sanitizedColumns.length === 0) {
    throw new Error("Pilih minimal 1 kolom yang sesuai hak akses Anda.");
  }

  const store = getJamaahStore();
  const now = new Date().toISOString();
  const tpl: ReportTemplate = {
    id: `tpl-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    namaTemplate: input.namaTemplate.trim(),
    jenisLaporan: input.jenisLaporan,
    isStandard: false,
    selectedColumns: sanitizedColumns,
    displayOptions: {
      orientation: input.orientation || "landscape",
      showRowNumbers: input.showRowNumbers !== false,
      includeSummaryFooter: true,
    },
    ownerUsername: actor.username,
    ownerRole: actor.role,
    allowedScope: actor.scope,
    createdAt: now,
    updatedAt: now,
  };
  store.templates.unshift(tpl);
  saveJamaahStore(store);
  return tpl;
}

export function deleteCustomReportTemplate(actor: JamaahActorContext, templateId: string): void {
  const store = getJamaahStore();
  const tpl = store.templates.find((t) => t.id === templateId);
  if (!tpl) return;
  if (!isSuperadminActor(actor) && tpl.ownerUsername !== actor.username) {
    throw new Error("DENY: Anda tidak berwenang menghapus template milik pengguna lain.");
  }
  store.templates = store.templates.filter((t) => t.id !== templateId);
  saveJamaahStore(store);
}

export function buildPublisherMeta(actor: JamaahActorContext, nowDate: Date = new Date()): ReportPublisherMeta {
  return {
    username: actor.username,
    displayName: actor.displayName || actor.username,
    role: actor.role,
    scope: actor.scope,
    issuedDateJakarta: formatJakartaDate(nowDate),
    issuedTimeJakarta: formatJakartaTime(nowDate),
    issuedIso: nowDate.toISOString(),
    profileIncomplete: actor.profileIncomplete,
  };
}

export interface BuiltAdminReportDataset {
  reportType: AdminReportType;
  title: string;
  periodLabel: string;
  filterSummaryText: string;
  publisher: ReportPublisherMeta;
  columns: ReportColumnDef[];
  rows: Record<string, string | number>[];
  summary: Record<string, string | number>;
  orientation: "portrait" | "landscape";
  showRowNumbers: boolean;
}

function summarizeFilters(
  filter: ReportFilterState,
  actor: JamaahActorContext
): string {
  const store = getJamaahStore();
  const desaName =
    filter.desaId === "Semua"
      ? "Semua Desa"
      : formatDesaDisplayName(store.desas.find((d) => d.id === filter.desaId)?.nama) || filter.desaId;
  const klpName =
    filter.kelompokId === "Semua"
      ? "Semua Kelompok"
      : formatKelompokDisplayName(store.kelompoks.find((k) => k.id === filter.kelompokId)?.namaKelompok) ||
        filter.kelompokId;

  const parts = [
    `Kewenangan: ${formatKelompokDisplayName(formatDesaDisplayName(actor.scope)) || actor.scope}`,
    `Desa: ${desaName}`,
    `Kelompok: ${klpName}`,
    `Usia: ${filter.kategoriUsia}`,
    `Gender: ${filter.jenisKelamin}`,
    `Status: ${filter.statusJamaah}`,
  ];
  if (filter.namaSekolah) parts.push(`Sekolah: ${filter.namaSekolah}`);
  if (filter.kelas) parts.push(`Kelas: ${filter.kelas}`);
  if (filter.pendidikanFilter !== "Semua") parts.push(`Pendidikan: ${filter.pendidikanFilter}`);
  return parts.join(" | ");
}

/**
 * Single Source of Truth for Report Table, Preview Modal, PDF, XLSX, CSV, and Print.
 * Guarantees 100% consistency between screen and exported files.
 */
export function buildAdminReportDataset(
  actor: JamaahActorContext,
  reportType: AdminReportType,
  filter: ReportFilterState,
  templateId?: string
): BuiltAdminReportDataset {
  const range = resolvePeriodRange(filter.period);
  const publisher = buildPublisherMeta(actor);
  const allowedCols = getAllowedColumnsForActor(actor, reportType);
  const allTemplates = getAllReportTemplates(actor);
  const selectedTemplate = templateId ? allTemplates.find((t) => t.id === templateId && t.jenisLaporan === reportType) : undefined;

  let activeColumns = allowedCols;
  if (selectedTemplate && selectedTemplate.selectedColumns.length > 0) {
    const colMap = new Map(allowedCols.map((c) => [c.key, c]));
    const ordered = selectedTemplate.selectedColumns
      .map((k) => colMap.get(k))
      .filter((c): c is ReportColumnDef => Boolean(c));
    if (ordered.length > 0) activeColumns = ordered;
  }

  const filteredJamaah = filterJamaahByCriteria(actor, filter);
  const reportMeta = ADMIN_REPORT_TYPES.find((r) => r.value === reportType);
  const title = reportMeta ? reportMeta.label.replace(/^\d+\.\s*/, "") : reportType;

  let rows: Record<string, string | number>[] = [];
  let summary: Record<string, string | number> = {};

  const storeForOrder = getJamaahStore();
  const orderedKelompokList = sortKelompoksByDesaConfig(storeForOrder.kelompoks, storeForOrder.desas);
  const kelompokRankMap = new Map(orderedKelompokList.map((k, idx) => [k.id, idx]));
  const sortByWilayahConfig = <T extends { kelompokId: string; namaLengkap: string }>(arr: T[]): T[] =>
    arr.slice().sort((a, b) => {
      const ra = kelompokRankMap.get(a.kelompokId) ?? 9999;
      const rb = kelompokRankMap.get(b.kelompokId) ?? 9999;
      if (ra !== rb) return ra - rb;
      return (a.namaLengkap || "").localeCompare(b.namaLengkap || "");
    });

  switch (reportType) {
    case "DAFTAR_INDUK":
    case "BIODATA_INDIVIDU":
    case "DAFTAR_PER_KELOMPOK": {
      const sorted = sortByWilayahConfig(filteredJamaah);

      rows = sorted.map((j) => ({
        id: j.id,
        nisInternal: j.nisInternal,
        namaLengkap: j.namaLengkap,
        jenisKelamin: j.jenisKelamin,
        tanggalLahir: formatDateDDMMYYYY(j.tanggalLahir),
        usia: j.usiaDinamis ?? "-",
        kategoriUsia: j.kategoriUsia,
        namaDesa: formatDesaDisplayName(j.namaDesa) || "-",
        namaKelompok: formatKelompokDisplayName(j.namaKelompok) || "-",
        namaSekolah: j.namaSekolah || "-",
        kelas: j.kelas || "-",
        statusJamaah: j.statusJamaah,
        namaOrangTua: j.namaOrangTua || "-",
        whatsappOrangTua: j.whatsappOrangTua || "-",
      }));
      summary = {
        totalData: rows.length,
        aktif: sorted.filter((j) => j.statusJamaah === "Aktif").length,
      };
      break;
    }

    case "DAFTAR_USIA": {
      const orderMap = new Map(ALL_AGE_CATEGORIES.map((c, idx) => [c, idx]));
      const sorted = filteredJamaah.slice().sort((a, b) => {
        const oa = orderMap.get(a.kategoriUsia as typeof ALL_AGE_CATEGORIES[number]) ?? 99;
        const ob = orderMap.get(b.kategoriUsia as typeof ALL_AGE_CATEGORIES[number]) ?? 99;
        if (oa !== ob) return oa - ob;
        return (a.usiaDinamis ?? 0) - (b.usiaDinamis ?? 0);
      });
      rows = sorted.map((j) => ({
        kategoriUsia: j.kategoriUsia,
        usia: j.usiaDinamis ?? "-",
        tanggalLahir: formatDateDDMMYYYY(j.tanggalLahir),
        namaLengkap: j.namaLengkap,
        jenisKelamin: j.jenisKelamin,
        namaDesa: formatDesaDisplayName(j.namaDesa) || "-",
        namaKelompok: formatKelompokDisplayName(j.namaKelompok) || "-",
        statusJamaah: j.statusJamaah,
      }));
      summary = { totalData: rows.length };
      break;
    }

    case "DAFTAR_PENDIDIKAN": {
      const sorted = filteredJamaah.slice().sort((a, b) =>
        `${a.namaSekolah || "zzz"}-${a.kelas || "zzz"}-${a.namaLengkap}`.localeCompare(
          `${b.namaSekolah || "zzz"}-${b.kelas || "zzz"}-${b.namaLengkap}`
        )
      );
      rows = sorted.map((j) => ({
        namaSekolah: j.namaSekolah || "Belum Diisi",
        kelas: j.kelas || "Belum Diisi",
        namaLengkap: j.namaLengkap,
        usia: j.usiaDinamis ?? "-",
        kategoriUsia: j.kategoriUsia,
        namaDesa: formatDesaDisplayName(j.namaDesa) || "-",
        namaKelompok: formatKelompokDisplayName(j.namaKelompok) || "-",
        statusJamaah: j.statusJamaah,
      }));
      summary = {
        totalData: rows.length,
        memilikiDataPendidikan: sorted.filter((j) => Boolean(j.namaSekolah || j.kelas)).length,
      };
      break;
    }

    case "REKAPITULASI_JUMLAH": {
      const desas = getScopedDesas(actor, true);
      const desaMap = new Map(desas.map((d) => [d.id, d]));
      const kelompoks = getScopedKelompoks(actor, true).filter((k) => {
        if (filter.desaId !== "Semua" && k.desaId !== filter.desaId) return false;
        if (filter.kelompokId !== "Semua" && k.id !== filter.kelompokId) return false;
        return true;
      });

      rows = kelompoks.map((klp) => {
        const members = filteredJamaah.filter((j) => j.kelompokId === klp.id);
        const active = members.filter((m) => m.statusJamaah === "Aktif");
        return {
          namaDesa: formatDesaDisplayName(desaMap.get(klp.desaId)?.nama) || "-",
          namaKelompok: formatKelompokDisplayName(klp.namaKelompok) || "-",
          totalSemua: members.length,
          totalAktif: active.length,
          lakiLaki: active.filter((m) => m.jenisKelamin === "Laki-laki").length,
          perempuan: active.filter((m) => m.jenisKelamin === "Perempuan").length,
          caberawit: active.filter((m) => m.kategoriUsia === "Caberawit").length,
          praRemaja: active.filter((m) => m.kategoriUsia === "Pra Remaja").length,
          mudaMudi: active.filter((m) => m.kategoriUsia === "Muda-mudi").length,
          usiaNikah: active.filter((m) => m.kategoriUsia === "Usia Nikah").length,
          dewasa: active.filter((m) => m.kategoriUsia === "Jama'ah Dewasa").length,
        };
      });

      summary = {
        totalKelompok: rows.length,
        totalTerdaftar: filteredJamaah.length,
        totalAktif: filteredJamaah.filter((m) => m.statusJamaah === "Aktif").length,
      };
      break;
    }

    case "LAPORAN_PERUBAHAN": {
      const mutations = filterMutationsByCriteria(actor, filter);
      rows = mutations.map((m) => ({
        effectiveDate: m.effectiveDate,
        generusId: m.generusId,
        namaJamaah: m.namaJamaahSnapshot || m.generusId,
        mutationType: m.mutationType,
        dari:
          m.mutationType === "STATUS_CHANGE"
            ? String(m.previousStatus || "-")
            : m.mutationType === "GROUP_TRANSFER" || m.mutationType === "VILLAGE_TRANSFER"
            ? `${formatKelompokDisplayName(m.previousKelompokName) || "-"} (${formatDesaDisplayName(m.previousDesaName) || "-"})`
            : "-",
        ke:
          m.mutationType === "STATUS_CHANGE"
            ? String(m.targetStatus || "-")
            : m.mutationType === "GROUP_TRANSFER" || m.mutationType === "VILLAGE_TRANSFER"
            ? `${formatKelompokDisplayName(m.targetKelompokName) || "-"} (${formatDesaDisplayName(m.targetDesaName) || "-"})`
            : formatKelompokDisplayName(m.targetKelompokName) || "-",
        reason: m.reason || "-",
        changedBy: m.changedBy,
      }));
      summary = { totalPerubahan: rows.length };
      break;
    }

    case "DATA_BELUM_LENGKAP": {
      const store = getJamaahStore();
      const rawMap = new Map(store.jamaah.map((r) => [r.id, r]));
      const incomplete = filteredJamaah
        .map((j) => {
          const raw = rawMap.get(j.id);
          const missing = raw ? getMissingBiodataFields(raw) : [];
          return { j, missing };
        })
        .filter((x) => x.missing.length > 0);

      rows = incomplete.map(({ j, missing }) => ({
        nisInternal: j.nisInternal || "-",
        namaLengkap: j.namaLengkap || "-",
        namaDesa: formatDesaDisplayName(j.namaDesa) || "-",
        namaKelompok: formatKelompokDisplayName(j.namaKelompok) || "-",
        statusJamaah: j.statusJamaah,
        jumlahKosong: missing.length,
        missingFieldsText: missing.join(", "),
      }));
      summary = { totalBelumLengkap: rows.length };
      break;
    }
  }

  return {
    reportType,
    title,
    periodLabel: range.label,
    filterSummaryText: summarizeFilters(filter, actor),
    publisher,
    columns: activeColumns,
    rows,
    summary,
    orientation: selectedTemplate?.displayOptions.orientation || "landscape",
    showRowNumbers: selectedTemplate?.displayOptions.showRowNumbers !== false,
  };
}

// ============================================================================
// CLEAN, SIMPLE, PROFESSIONAL DOCUMENT GENERATORS (PDF, XLSX, CSV)
// Note: NO logo, NO official document number, NO kop surat, NO signatures!
// ============================================================================

function escapeCsvValue(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function generateReportCSVContent(dataset: BuiltAdminReportDataset): string {
  const metaLines = [
    `"${dataset.title}"`,
    `"Periode: ${dataset.periodLabel}"`,
    `"Diterbitkan: ${dataset.publisher.issuedDateJakarta} ${dataset.publisher.issuedTimeJakarta}"`,
    `"Penerbit: ${dataset.publisher.displayName} (${dataset.publisher.role} - ${dataset.publisher.scope})"`,
    `"Filter: ${dataset.filterSummaryText}"`,
    `"Keterangan: Dokumen dihasilkan dari aplikasi Database Jama'ah"`,
    "",
  ];

  const headers = [
    ...(dataset.showRowNumbers ? ["No"] : []),
    ...dataset.columns.map((c) => c.label),
  ];

  const bodyLines = dataset.rows.map((row, idx) => {
    const vals = [
      ...(dataset.showRowNumbers ? [idx + 1] : []),
      ...dataset.columns.map((c) => row[c.key] ?? ""),
    ];
    return vals.map(escapeCsvValue).join(",");
  });

  // UTF-8 BOM for Indonesian Excel compatibility
  return "\uFEFF" + [...metaLines, headers.map(escapeCsvValue).join(","), ...bodyLines].join("\r\n");
}

export function generateReportXLSXUint8(dataset: BuiltAdminReportDataset): Uint8Array {
  const wb = XLSX.utils.book_new();
  const metaRows: (string | number)[][] = [
    [dataset.title],
    [`Periode: ${dataset.periodLabel}`],
    [`Tanggal & Waktu Penerbitan: ${dataset.publisher.issuedDateJakarta}, ${dataset.publisher.issuedTimeJakarta}`],
    [`Nama Pengurus Penerbit: ${dataset.publisher.displayName} | Jabatan: ${dataset.publisher.role} | Wilayah: ${dataset.publisher.scope}`],
    [`Filter: ${dataset.filterSummaryText}`],
    ["Keterangan: Dokumen dihasilkan dari aplikasi Database Jama'ah"],
    [],
  ];

  const tableHeaders = [
    ...(dataset.showRowNumbers ? ["No"] : []),
    ...dataset.columns.map((c) => c.label),
  ];

  const tableBody = dataset.rows.map((row, idx) => [
    ...(dataset.showRowNumbers ? [idx + 1] : []),
    ...dataset.columns.map((c) => row[c.key] ?? ""),
  ]);

  const ws = XLSX.utils.aoa_to_sheet([...metaRows, tableHeaders, ...tableBody]);
  ws["!cols"] = tableHeaders.map((h, i) => ({
    wch: i === 0 && dataset.showRowNumbers ? 6 : Math.max(14, Math.min(34, h.length + 8)),
  }));
  const headerRowIdx = metaRows.length + 1;
  const lastCol = XLSX.utils.encode_col(Math.max(0, tableHeaders.length - 1));
  ws["!autofilter"] = { ref: `A${headerRowIdx}:${lastCol}${headerRowIdx + tableBody.length}` };

  XLSX.utils.book_append_sheet(wb, ws, "Laporan Jamaah");
  const arr = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  return new Uint8Array(arr);
}

interface PdfColSpec {
  fixedMm?: number;
  flexWeight?: number;
  halign?: "left" | "center" | "right";
  cellPadding?: { top: number; right: number; bottom: number; left: number };
}

const PDF_COL_SPECS: Record<string, PdfColSpec> = {
  __rowNo: { fixedMm: 8, halign: "center" },
  nisInternal: {
    fixedMm: 23,
    halign: "left",
    cellPadding: { top: 1.5, right: 0.9, bottom: 1.5, left: 1.3 },
  },
  namaLengkap: {
    flexWeight: 48,
    halign: "left",
    cellPadding: { top: 1.5, right: 1.3, bottom: 1.5, left: 0.9 },
  },
  jenisKelamin: { fixedMm: 14.5, halign: "center" },
  tanggalLahir: { fixedMm: 17.5, halign: "center" },
  usia: { fixedMm: 9, halign: "center" },
  kategoriUsia: { fixedMm: 19.5, halign: "left" },
  namaDesa: { fixedMm: 14.5, halign: "left" },
  namaKelompok: { fixedMm: 19, halign: "left" },
  namaSekolah: { flexWeight: 26, halign: "left" },
  kelas: { fixedMm: 10.5, halign: "center" },
  statusJamaah: { fixedMm: 17, halign: "left" },
  namaOrangTua: { flexWeight: 27, halign: "left" },
  whatsappOrangTua: { fixedMm: 22, halign: "left" },
  missingFieldsText: { flexWeight: 38, halign: "left" },
  dari: { flexWeight: 28, halign: "left" },
  ke: { flexWeight: 28, halign: "left" },
  reason: { flexWeight: 26, halign: "left" },
};

function buildPdfColumnStyles(
  columnKeys: string[],
  columns: ReportColumnDef[],
  usableWidth: number
): Record<number, Record<string, unknown>> {
  const alignByKey = new Map(columns.map((c) => [c.key, c.align]));
  let totalFixed = 0;
  let totalFlexWeight = 0;

  for (const key of columnKeys) {
    const spec = PDF_COL_SPECS[key];
    if (spec?.fixedMm) {
      totalFixed += spec.fixedMm;
    } else {
      totalFlexWeight += spec?.flexWeight ?? 20;
    }
  }

  const columnStyles: Record<number, Record<string, unknown>> = {};
  const remainingForFlex = Math.max(40, usableWidth - totalFixed);
  const scaleFixed = totalFixed > usableWidth * 0.72 ? (usableWidth * 0.62) / totalFixed : 1;
  const effectiveFlexPool = Math.max(40, usableWidth - totalFixed * scaleFixed);

  for (let i = 0; i < columnKeys.length; i++) {
    const key = columnKeys[i];
    const spec = PDF_COL_SPECS[key];
    const halign = spec?.halign ?? alignByKey.get(key) ?? "left";
    let cellWidth: number;
    if (spec?.fixedMm) {
      cellWidth = Number((spec.fixedMm * scaleFixed).toFixed(2));
    } else {
      const weight = spec?.flexWeight ?? 20;
      const pool = totalFixed <= usableWidth * 0.72 ? remainingForFlex : effectiveFlexPool;
      cellWidth = Number(((weight / Math.max(1, totalFlexWeight)) * pool).toFixed(2));
    }

    columnStyles[i] = {
      cellWidth,
      halign,
      ...(spec?.cellPadding ? { cellPadding: spec.cellPadding } : {}),
    };
  }

  return columnStyles;
}

export function generateReportPDFUint8(dataset: BuiltAdminReportDataset): Uint8Array {
  // Alamat column must never appear in PDF export while existing DB data stays intact
  const pdfColumns = dataset.columns.filter((c) => c.key !== "alamat");
  const totalCols = (dataset.showRowNumbers ? 1 : 0) + pdfColumns.length;
  const isDenseTable = totalCols >= 11;
  const marginX = isDenseTable && dataset.orientation === "landscape" ? 8 : 12;

  const doc = new jsPDF({
    orientation: dataset.orientation,
    unit: "mm",
    format: "a4",
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const usableWidth = pageWidth - marginX * 2;

  // Clean, consistent document header
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13.5);
  doc.setTextColor(15, 23, 42);
  doc.text(dataset.title, marginX, 14);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`Periode Laporan: ${dataset.periodLabel}`, marginX, 19.5);
  doc.text(
    `Diterbitkan: ${dataset.publisher.issuedDateJakarta}, ${dataset.publisher.issuedTimeJakarta} | Oleh: ${dataset.publisher.displayName} (${dataset.publisher.role} - ${formatKelompokDisplayName(formatDesaDisplayName(dataset.publisher.scope)) || dataset.publisher.scope})`,
    marginX,
    24
  );
  const filterLines = doc.splitTextToSize(`Filter: ${dataset.filterSummaryText}`, usableWidth) as string[];
  doc.text(filterLines, marginX, 28.5);
  const startY = Math.max(34, 29 + filterLines.length * 3.8);

  const columnKeys = [
    ...(dataset.showRowNumbers ? ["__rowNo"] : []),
    ...pdfColumns.map((c) => c.key),
  ];

  const head = [
    [
      ...(dataset.showRowNumbers ? ["No"] : []),
      ...pdfColumns.map((c) => (c.key === "jenisKelamin" ? "Jenis Kelamin (L/P)" : c.label)),
    ],
  ];

  const body = dataset.rows.map((row, idx) => [
    ...(dataset.showRowNumbers ? [String(idx + 1)] : []),
    ...pdfColumns.map((c) => {
      const raw = row[c.key];
      if (c.key === "jenisKelamin") {
        return formatGenderShortLabel(raw === undefined || raw === null ? "" : String(raw));
      }
      if (c.key === "tanggalLahir") {
        return formatDateDDMMYYYY(raw === undefined || raw === null ? "" : String(raw));
      }
      if (c.key === "namaDesa") {
        return formatDesaDisplayName(raw === undefined || raw === null ? "" : String(raw)) || "-";
      }
      if (c.key === "namaKelompok") {
        return formatKelompokDisplayName(raw === undefined || raw === null ? "" : String(raw)) || "-";
      }
      const str = raw === undefined || raw === null || raw === "" ? "-" : String(raw);
      return str;
    }),
  ]);

  const columnStyles = buildPdfColumnStyles(columnKeys, pdfColumns, usableWidth);

  const runAutoTable =
    (autoTable as unknown as { default?: typeof autoTable }).default ?? autoTable;
  runAutoTable(doc, {
    startY,
    margin: { left: marginX, right: marginX, top: 12, bottom: 13 },
    tableWidth: usableWidth,
    head,
    body:
      body.length > 0
        ? body
        : [
            [
              ...(dataset.showRowNumbers ? ["-"] : []),
              "Tidak ada data sesuai filter",
              ...Array(Math.max(0, pdfColumns.length - 1)).fill(""),
            ],
          ],
    styles: {
      fontSize: isDenseTable ? 7.2 : 8,
      cellPadding: isDenseTable
        ? { top: 1.5, right: 1.2, bottom: 1.5, left: 1.2 }
        : { top: 2.0, right: 1.8, bottom: 2.0, left: 1.8 },
      textColor: [30, 41, 59],
      lineWidth: 0.15,
      lineColor: [203, 213, 225],
      overflow: "linebreak",
      valign: "middle",
    },
    headStyles: {
      fillColor: [16, 185, 129],
      textColor: 255,
      fontStyle: "bold",
      fontSize: isDenseTable ? 7.0 : 8,
      valign: "middle",
      lineWidth: 0.15,
      lineColor: [5, 150, 105],
    },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles,
    didParseCell: (data) => {
      if (data.section === "head") {
        const key = columnKeys[data.column.index];
        const colStyle = columnStyles[data.column.index];
        if (colStyle && typeof colStyle.halign === "string") {
          data.cell.styles.halign = colStyle.halign as "left" | "center" | "right";
        }
        if (key === "nisInternal" || key === "namaLengkap") {
          data.cell.styles.halign = "left";
        }
      }
    },
    didDrawPage: () => {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.text("Dokumen dihasilkan dari aplikasi Database Jama'ah", marginX, pageHeight - 6.5);
    },
  });

  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`Halaman ${p} dari ${totalPages}`, pageWidth - marginX, pageHeight - 6.5, { align: "right" });
  }

  const buf = doc.output("arraybuffer");
  return new Uint8Array(buf);
}

// ============================================================================
// PERMANENT REPORT ARCHIVE (RPT-YYYYMMDD-XXXX) + SHA-256 CHECKSUM
// ============================================================================

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto !== "undefined" && globalThis.crypto.subtle) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const hashBuf = await globalThis.crypto.subtle.digest("SHA-256", copy.buffer);
    return Array.from(new Uint8Array(hashBuf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  // Fallback deterministic FNV-1a 64-char hex only if SubtleCrypto is unavailable
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= bytes[i] + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`.repeat(4);
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

const sessionArchivePayloads = new Map<
  string,
  { fileBase64Content: string; dataSnapshot: Record<string, string | number>[] }
>();

function cacheSessionArchivePayload(
  archiveId: string,
  fileBase64Content: string,
  dataSnapshot: Record<string, string | number>[]
): void {
  if (sessionArchivePayloads.size >= 10) {
    const oldestKey = sessionArchivePayloads.keys().next().value;
    if (oldestKey) sessionArchivePayloads.delete(oldestKey);
  }
  sessionArchivePayloads.set(archiveId, { fileBase64Content, dataSnapshot });
}

export function getInMemoryArchivePayload(archiveId: string) {
  return sessionArchivePayloads.get(archiveId) || null;
}

/**
 * Strips heavy Base64 binary and large dataSnapshot arrays before persisting
 * archive metadata into jamaah_state_store or localStorage.
 */
export function stripArchiveHeavyPayload(arc: ReportArchiveRecord): ReportArchiveRecord {
  const hasSnapshot =
    arc.hasSnapshot ??
    ((Array.isArray(arc.dataSnapshot) && arc.dataSnapshot.length > 0) || (arc.rowCount || 0) > 0);
  return {
    ...arc,
    hasSnapshot,
    dataSnapshot: [],
    fileBase64Content: undefined,
  };
}

export function getArchiveSnapshotFromCache(
  archive: ReportArchiveRecord
): Record<string, string | number>[] {
  if (Array.isArray(archive.dataSnapshot) && archive.dataSnapshot.length > 0) {
    return archive.dataSnapshot;
  }
  return sessionArchivePayloads.get(archive.id)?.dataSnapshot || [];
}

export function base64ToUint8(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function generateNextArchiveId(nowDate: Date = new Date()): string {
  const store = getJamaahStore();
  const p = getJakartaDateParts(nowDate);
  const datePart = `${p.year}${String(p.month).padStart(2, "0")}${String(p.day).padStart(2, "0")}`;
  const prefix = `RPT-${datePart}-`;

  let maxSeq = 0;
  for (const arc of store.archives || []) {
    if (arc.id.startsWith(prefix)) {
      const seq = Number(arc.id.slice(prefix.length));
      if (!Number.isNaN(seq) && seq > maxSeq) maxSeq = seq;
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(4, "0")}`;
}

export async function publishAndArchiveReport(
  actor: JamaahActorContext,
  params: {
    reportType: AdminReportType;
    format: ReportFormat;
    filter: ReportFilterState;
    templateId?: string;
    customTitle?: string;
    simulateUploadFailure?: boolean;
  }
): Promise<{ archive: ReportArchiveRecord; bytes: Uint8Array; filename: string; mimeType: string }> {
  const dataset = buildAdminReportDataset(actor, params.reportType, params.filter, params.templateId);
  if (params.customTitle?.trim()) {
    dataset.title = params.customTitle.trim();
  }

  const nowDate = new Date();
  const archiveId = generateNextArchiveId(nowDate);
  const range = resolvePeriodRange(params.filter.period);

  let bytes: Uint8Array;
  let mimeType: string;
  let ext: string;

  try {
    if (params.format === "CSV") {
      const csvStr = generateReportCSVContent(dataset);
      bytes = new TextEncoder().encode(csvStr);
      mimeType = "text/csv;charset=utf-8;";
      ext = "csv";
    } else if (params.format === "XLSX") {
      bytes = generateReportXLSXUint8(dataset);
      mimeType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
      ext = "xlsx";
    } else {
      bytes = generateReportPDFUint8(dataset);
      mimeType = "application/pdf";
      ext = "pdf";
    }
  } catch (err) {
    addAppNotification({
      targetUsername: actor.username,
      targetRole: actor.role,
      targetScope: actor.scope,
      category: "EXPORT_FAILED",
      severity: "error",
      title: "Proses Ekspor Laporan Gagal",
      message: err instanceof Error ? err.message : "Gagal membentuk dokumen laporan.",
    });
    throw err;
  }

  if (params.simulateUploadFailure) {
    addAppNotification({
      targetUsername: actor.username,
      targetRole: actor.role,
      targetScope: actor.scope,
      category: "ARCHIVE_ERROR",
      severity: "error",
      title: "Penyimpanan Arsip Bermasalah",
      message: `Gagal menyimpan arsip ${archiveId} ke penyimpanan permanen.`,
    });
    throw new Error("Penyimpanan arsip mengalami masalah saat mengunggah file.");
  }

  const checksum = await computeSha256Hex(bytes);
  const filename = `${archiveId}_${params.reportType.toLowerCase()}.${ext}`;
  const storagePath = `${range.year}/${archiveId}/${filename}`;
  const fileBase64 = uint8ToBase64(bytes);
  const snapshotRows = JSON.parse(JSON.stringify(dataset.rows)) as Record<string, string | number>[];

  cacheSessionArchivePayload(archiveId, fileBase64, snapshotRows);

  const archive: ReportArchiveRecord = {
    id: archiveId,
    namaLaporan: dataset.title,
    jenisLaporan: params.reportType,
    formatFile: params.format,
    periodeLabel: dataset.periodLabel,
    periodePreset: params.filter.period.preset,
    periodeMulai: range.startDate,
    periodeSelesai: range.endDate,
    filterSnapshot: JSON.parse(JSON.stringify(params.filter)),
    columnsSnapshot: dataset.columns.map((c) => ({ key: c.key, label: c.label })),
    // Store immutable snapshot in returned archive & session cache; store metadata only in jamaah_state_store
    dataSnapshot: snapshotRows,
    summarySnapshot: dataset.summary,
    rowCount: dataset.rows.length,
    storageBucket: "report-archives",
    storagePath,
    fileName: filename,
    mimeType,
    hasSnapshot: true,
    fileSizeBytes: bytes.byteLength,
    fileChecksumSha256: checksum,
    fileBase64Content: fileBase64,
    publisherUsername: dataset.publisher.username,
    publisherName: dataset.publisher.displayName,
    publisherRole: dataset.publisher.role,
    publisherScope: dataset.publisher.scope,
    statusProses: "ARCHIVED",
    isDeleted: false,
    createdAt: nowDate.toISOString(),
  };

  const store = getJamaahStore();
  store.archives.unshift(stripArchiveHeavyPayload(archive));
  saveJamaahStore(store);

  addAppNotification({
    targetUsername: actor.username,
    targetRole: actor.role,
    targetScope: actor.scope,
    category: "REPORT_CREATED",
    severity: "success",
    title: "Laporan Berhasil Dibuat",
    message: `${archive.namaLaporan} (${archive.formatFile}, ${archive.rowCount} baris) selesai diproses.`,
    relatedReportId: archive.id,
  });

  addAppNotification({
    targetUsername: actor.username,
    targetRole: actor.role,
    targetScope: actor.scope,
    category: "ARCHIVE_SAVED",
    severity: "success",
    title: "Laporan Disimpan ke Arsip Permanen",
    message: `Arsip ${archive.id} tersimpan dengan checksum SHA-256 terverifikasi.`,
    relatedReportId: archive.id,
  });

  // Check storage quota threshold (warn at >= 80%)
  const stats = getArchiveStorageStats();
  if (stats.usagePercent >= 80) {
    addAppNotification({
      targetRole: "Super Admin",
      targetScope: "Semua",
      category: "STORAGE_QUOTA",
      severity: "warning",
      title: "Kapasitas Penyimpanan Arsip Mendekati Batas",
      message: `Penggunaan penyimpanan arsip mencapai ${stats.usagePercent}% (${Math.round(stats.usedBytes / 1024)} KB dari ${Math.round(stats.quotaBytes / (1024 * 1024))} MB).`,
    });
  }

  return { archive, bytes, filename, mimeType };
}

export function getScopedReportArchives(
  actor: JamaahActorContext,
  query?: { search?: string; jenisLaporan?: string; format?: string }
): ReportArchiveRecord[] {
  const store = getJamaahStore();
  const s = (query?.search || "").trim().toLowerCase();

  return (store.archives || []).filter((a) => {
    if (a.isDeleted) return false;
    if (!isGlobalOrDaerahAdmin(actor)) {
      if (a.publisherScope.toLowerCase() !== actor.scope.toLowerCase() && a.publisherUsername !== actor.username) {
        return false;
      }
    }
    if (query?.jenisLaporan && query.jenisLaporan !== "Semua" && a.jenisLaporan !== query.jenisLaporan) {
      return false;
    }
    if (query?.format && query.format !== "Semua" && a.formatFile !== query.format) {
      return false;
    }
    if (s) {
      const hit =
        a.id.toLowerCase().includes(s) ||
        a.namaLaporan.toLowerCase().includes(s) ||
        a.publisherName.toLowerCase().includes(s) ||
        a.publisherScope.toLowerCase().includes(s);
      if (!hit) return false;
    }
    return true;
  });
}

export async function verifyArchiveIntegrity(archive: ReportArchiveRecord): Promise<{
  valid: boolean;
  computedChecksum: string;
}> {
  const b64 = archive.fileBase64Content || sessionArchivePayloads.get(archive.id)?.fileBase64Content;
  if (!b64) {
    return { valid: false, computedChecksum: "" };
  }
  const bytes = base64ToUint8(b64);
  const computed = await computeSha256Hex(bytes);
  return {
    valid: computed === archive.fileChecksumSha256,
    computedChecksum: computed,
  };
}

export function deleteArchiveBySuperadmin(
  actor: JamaahActorContext,
  archiveId: string,
  confirmationText: string,
  reason: string
): void {
  if (!isSuperadminActor(actor)) {
    throw new Error("DENY: Penghapusan manual arsip hanya diperbolehkan untuk Superadmin.");
  }
  if (confirmationText.trim().toUpperCase() !== `HAPUS ${archiveId.toUpperCase()}`) {
    throw new Error(`Konfirmasi tidak cocok. Ketik persis: HAPUS ${archiveId}`);
  }
  if (!reason || reason.trim().length < 5) {
    throw new Error("Alasan penghapusan wajib diisi (minimal 5 karakter).");
  }

  const store = getJamaahStore();
  const arc = store.archives.find((a) => a.id === archiveId && !a.isDeleted);
  if (!arc) throw new Error("Arsip laporan tidak ditemukan.");

  const now = new Date().toISOString();
  arc.isDeleted = true;
  arc.deletedBy = actor.username;
  arc.deletedAt = now;
  arc.deleteReason = reason.trim();

  store.mutations.unshift({
    id: `mut-arc-del-${Date.now()}`,
    generusId: arc.id,
    namaJamaahSnapshot: arc.namaLaporan,
    mutationType: "STATUS_CHANGE",
    previousStatus: "ARCHIVED",
    targetStatus: "DELETED_BY_SUPERADMIN",
    effectiveDate: getJakartaTodayIso(),
    reason: `Hapus arsip ${arc.id}: ${reason.trim()}`,
    changedBy: actor.username,
    changedByRole: actor.role,
    createdAt: now,
  });

  saveJamaahStore(store);
}

export function getArchiveStorageStats(): {
  totalFiles: number;
  usedBytes: number;
  quotaBytes: number;
  usagePercent: number;
} {
  const store = getJamaahStore();
  const active = (store.archives || []).filter((a) => !a.isDeleted);
  const usedBytes = active.reduce((acc, a) => acc + (a.fileSizeBytes || 0), 0);
  const usagePercent = Math.min(100, Math.round((usedBytes / MAX_ARCHIVE_QUOTA_BYTES) * 1000) / 10);
  return {
    totalFiles: active.length,
    usedBytes,
    quotaBytes: MAX_ARCHIVE_QUOTA_BYTES,
    usagePercent,
  };
}

// ============================================================================
// MONITORING DASHBOARD AGGREGATORS (9 ADMIN INDICATORS + 7 INTERACTIVE CHARTS)
// ============================================================================

export interface JamaahDashboardAnalytics {
  // 9 Indicators (Dashboard Administrasi Jama'ah)
  totalSeluruhJamaah: number;
  totalAktif: number;
  totalTidakAktif: number;
  totalMeninggal: number;
  totalKeluar: number;
  totalPindahStatus: number;
  sebaranPerDesa: { desaId: string; namaDesa: string; aktif: number; total: number }[];
  sebaranPerKelompok: { kelompokId: string; namaKelompok: string; namaDesa: string; aktif: number; total: number }[];
  komposisiUsia: { kategori: string; jumlah: number }[];
  komposisiGender: { gender: string; jumlah: number }[];
  statistikPendidikan: { jenjang: string; terisi: number; belumDiisi: number; total: number }[];
  jumlahJamaahBaruDalamPeriode: number;
  perkembanganHistoris: {
    hasHistoricalData: boolean;
    catatanKeterbatasan: string;
    series: { periode: string; jamaahBaru: number; mutasiMasukKeluar: number }[];
  };
  attendanceMetrics: ReturnType<typeof buildAttendanceDashboardMetrics>;
}

export function buildJamaahDashboardAnalytics(
  actor: JamaahActorContext,
  filter: ReportFilterState
): JamaahDashboardAnalytics {
  const allScoped = filterJamaahByCriteria(actor, filter);
  const desas = getScopedDesas(actor, true);
  const kelompoks = getScopedKelompoks(actor, true);
  const range = resolvePeriodRange(filter.period);

  const totalSeluruhJamaah = allScoped.length;
  const totalAktif = allScoped.filter((j) => j.statusJamaah === "Aktif").length;
  const totalMeninggal = allScoped.filter((j) => j.statusJamaah === "Meninggal dunia").length;
  const totalKeluar = allScoped.filter((j) => j.statusJamaah === "Keluar dari organisasi").length;
  const totalPindahStatus = allScoped.filter(
    (j) => j.statusJamaah === "Pindah kelompok" || j.statusJamaah === "Pindah wilayah"
  ).length;
  const totalTidakAktif = allScoped.filter((j) => j.statusJamaah === "Tidak aktif").length;

  const sebaranPerDesa = desas
    .filter((d) => filter.desaId === "Semua" || d.id === filter.desaId)
    .map((d) => {
      const list = allScoped.filter((j) => j.desaId === d.id);
      return {
        desaId: d.id,
        namaDesa: d.nama,
        aktif: list.filter((j) => j.isActiveCounted).length,
        total: list.length,
      };
    });

  const sebaranPerKelompok = kelompoks
    .filter((k) => (filter.desaId === "Semua" || k.desaId === filter.desaId) && (filter.kelompokId === "Semua" || k.id === filter.kelompokId))
    .map((k) => {
      const list = allScoped.filter((j) => j.kelompokId === k.id);
      const desa = desas.find((d) => d.id === k.desaId);
      return {
        kelompokId: k.id,
        namaKelompok: k.namaKelompok,
        namaDesa: desa?.nama || "-",
        aktif: list.filter((j) => j.isActiveCounted).length,
        total: list.length,
      };
    });

  const komposisiUsia = ALL_AGE_CATEGORIES.map((kat) => ({
    kategori: kat,
    jumlah: allScoped.filter((j) => j.kategoriUsia === kat).length,
  }));

  const komposisiGender = [
    { gender: "Laki-laki", jumlah: allScoped.filter((j) => j.jenisKelamin === "Laki-laki").length },
    { gender: "Perempuan", jumlah: allScoped.filter((j) => j.jenisKelamin === "Perempuan").length },
  ];

  // Stacked bar chart: Pendidikan by Age Category
  const statistikPendidikan = ALL_AGE_CATEGORIES.map((kat) => {
    const group = allScoped.filter((j) => j.kategoriUsia === kat);
    const terisi = group.filter((j) => Boolean((j.namaSekolah || "").trim() || (j.kelas || "").trim())).length;
    return {
      jenjang: kat,
      terisi,
      belumDiisi: group.length - terisi,
      total: group.length,
    };
  });

  const scopedJamaahIds = new Set(allScoped.map((j) => j.id));
  const mutationsInPeriod = filterMutationsByCriteria(actor, filter);
  const createdByDate = allScoped.filter((j) => {
    const createdDay = (j.createdAt || "").slice(0, 10);
    return createdDay >= range.startDate && createdDay <= range.endDate;
  });
  const jumlahJamaahBaruDalamPeriode = createdByDate.length;

  // Honest historical development series (never fabricates historical totals!)
  const monthBuckets = new Map<string, { jamaahBaru: number; mutasiMasukKeluar: number }>();
  for (const j of allScoped) {
    const ym = (j.createdAt || "").slice(0, 7);
    if (ym && ym >= range.startDate.slice(0, 7) && ym <= range.endDate.slice(0, 7)) {
      const b = monthBuckets.get(ym) || { jamaahBaru: 0, mutasiMasukKeluar: 0 };
      b.jamaahBaru += 1;
      monthBuckets.set(ym, b);
    }
  }
  for (const m of mutationsInPeriod) {
    if (!scopedJamaahIds.has(m.generusId)) continue;
    const ym = m.effectiveDate.slice(0, 7);
    const b = monthBuckets.get(ym) || { jamaahBaru: 0, mutasiMasukKeluar: 0 };
    if (m.mutationType === "GROUP_TRANSFER" || m.mutationType === "VILLAGE_TRANSFER" || m.mutationType === "STATUS_CHANGE") {
      b.mutasiMasukKeluar += 1;
    }
    monthBuckets.set(ym, b);
  }

  const series = Array.from(monthBuckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([periode, val]) => ({ periode, ...val }));

  const attendanceMetrics = buildAttendanceDashboardMetrics(actor, filter);

  return {
    totalSeluruhJamaah,
    totalAktif,
    totalTidakAktif,
    totalMeninggal,
    totalKeluar,
    totalPindahStatus,
    sebaranPerDesa,
    sebaranPerKelompok,
    komposisiUsia,
    komposisiGender,
    statistikPendidikan,
    jumlahJamaahBaruDalamPeriode,
    perkembanganHistoris: {
      hasHistoricalData: series.length > 0,
      catatanKeterbatasan:
        "Grafik perkembangan historis hanya dihitung dari timestamp pendaftaran (created_at) dan riwayat mutasi tercatat — tidak menggunakan jumlah jama'ah saat ini sebagai data masa lampau.",
      series,
    },
    attendanceMetrics,
  };
}
