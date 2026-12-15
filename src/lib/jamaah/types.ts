// ============================================================================
// DOMAIN TYPES: DATABASE JAMA'AH
// Administration, Monitoring, Reporting, Archive & Data Quality System
// ============================================================================

export type JamaahStatus =
  | "Aktif"
  | "Tidak aktif"
  | "Pindah kelompok"
  | "Pindah wilayah"
  | "Meninggal dunia"
  | "Keluar dari organisasi";

export const ALL_JAMAAH_STATUSES: JamaahStatus[] = [
  "Aktif",
  "Tidak aktif",
  "Pindah kelompok",
  "Pindah wilayah",
  "Meninggal dunia",
  "Keluar dari organisasi",
];

export type AgeCategory =
  | "Caberawit"
  | "Pra Remaja"
  | "Muda-mudi"
  | "Usia Nikah"
  | "Jama'ah Dewasa";

export const ALL_AGE_CATEGORIES: AgeCategory[] = [
  "Caberawit",
  "Pra Remaja",
  "Muda-mudi",
  "Usia Nikah",
  "Jama'ah Dewasa",
];

export interface DaerahMaster {
  id: string;
  nama: string;
  kode: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DesaInternalMaster {
  id: string;
  daerahId: string;
  nama: string;
  kode: string;
  urutan: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface KelompokMaster {
  id: string;
  desaId: string;
  namaKelompok: string;
  kode: string;
  alamat: string;
  koordinatMaps: string;
  isActive: boolean;
  archivedAt?: string | null;
  archivedBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface KelompokHistoryRecord {
  id: string;
  kelompokId: string;
  actionType: "CREATE" | "RENAME" | "MOVE_DESA" | "DEACTIVATE" | "REACTIVATE";
  previousName?: string;
  newName?: string;
  previousDesaId?: string;
  previousDesaName?: string;
  newDesaId?: string;
  newDesaName?: string;
  reason?: string;
  changedBy: string;
  createdAt: string;
}

export interface JamaahRecord {
  id: string;
  nisInternal: string;
  kelompokId: string;
  namaLengkap: string;
  pronunciationAlias?: string;
  jenisKelamin: "Laki-laki" | "Perempuan";
  tanggalLahir: string; // YYYY-MM-DD (primary source for age)
  alamat: string;
  namaOrangTua: string;
  whatsappOrangTua: string;
  namaSekolah?: string; // optional
  kelas?: string;       // optional
  statusJamaah: JamaahStatus;
  rfidUid?: string;
  catatan: string;
  fotoUrl?: string;
  mergedIntoId?: string | null;
  isMerged: boolean;
  isDeleted?: boolean;
  deletedAt?: string | null;
  deletedBy?: string | null;
  deleteReason?: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
  updatedBy?: string;
}

export interface JamaahEnriched extends JamaahRecord {
  namaKelompok: string;
  desaId: string;
  namaDesa: string;
  kelompokIsActive: boolean;
  usiaDinamis: number | null;
  kategoriUsia: AgeCategory | "Belum Diisi";
  isActiveCounted: boolean; // true only when statusJamaah === "Aktif" && !isMerged
}

export type MutationType =
  | "CREATE"
  | "BIODATA_UPDATE"
  | "STATUS_CHANGE"
  | "GROUP_TRANSFER"
  | "VILLAGE_TRANSFER"
  | "MERGE"
  | "DELETE"
  | "RESTORE";

export interface JamaahMutationRecord {
  id: string;
  generusId: string;
  namaJamaahSnapshot?: string;
  mutationType: MutationType;
  previousKelompokId?: string;
  previousKelompokName?: string;
  targetKelompokId?: string;
  targetKelompokName?: string;
  previousDesaId?: string;
  previousDesaName?: string;
  targetDesaId?: string;
  targetDesaName?: string;
  previousStatus?: JamaahStatus | string;
  targetStatus?: JamaahStatus | string;
  changedFields?: Record<string, { oldValue: unknown; newValue: unknown }>;
  effectiveDate: string; // YYYY-MM-DD
  reason?: string;
  changedBy: string;
  changedByRole?: string;
  createdAt: string;
}

export interface JamaahIdAlias {
  oldId: string;
  primaryGenerusId: string;
  mergedBy: string;
  mergeReason?: string;
  snapshotOldRecord?: Partial<JamaahRecord>;
  mergedAt: string;
}

export type ActivityCategory =
  | "Pengajian rutin"
  | "Pengajian kelompok"
  | "Pengajian tingkat desa internal"
  | "Pengajian tingkat daerah"
  | "Kegiatan khusus atau insidental";

export const ALL_ACTIVITY_CATEGORIES: ActivityCategory[] = [
  "Pengajian rutin",
  "Pengajian kelompok",
  "Pengajian tingkat desa internal",
  "Pengajian tingkat daerah",
  "Kegiatan khusus atau insidental",
];

export interface KegiatanRecord {
  id: string;
  namaKegiatan: string;
  jenisKegiatan: ActivityCategory;
  tanggal: string;
  waktuMulai?: string;
  waktuSelesai?: string;
  toleransiMenit: number;
  lokasi: string;
  penyelenggara: string;
  desaId?: string;
  kelompokId?: string;
  sasaranKategori: string[];
  registeredParticipantIds?: string[]; // explicit denominator when defined
  status: "Terjadwal" | "Berjalan" | "Selesai" | "Batal";
  createdAt?: string;
  updatedAt?: string;
}

export interface EnrichedAttendanceRecord {
  id: string;
  generusId: string;
  namaLengkap: string;
  kelompokIdAtTime: string;
  namaKelompokAtTime: string;
  desaIdAtTime: string;
  namaDesaAtTime: string;
  kategoriUsiaAtRef: AgeCategory | "Belum Diisi";
  kegiatanId?: string;
  namaKegiatan: string;
  jenisPengajian: string;
  kategoriKegiatan: ActivityCategory;
  tanggal: string;
  statusKehadiran: "Hadir" | "Izin" | "Sakit" | "Alfa";
  isTerlambat: boolean;
  menitTerlambat: number;
  waktuTap?: string;
  keterangan?: string;
}

export type PeriodPreset =
  | "TODAY"
  | "YESTERDAY"
  | "THIS_WEEK"
  | "THIS_MONTH"
  | "LAST_MONTH"
  | "SEMESTER_1"
  | "SEMESTER_2"
  | "THIS_YEAR"
  | "LAST_YEAR"
  | "CUSTOM";

export interface PeriodFilterInput {
  preset: PeriodPreset;
  year?: number;
  customStart?: string;
  customEnd?: string;
}

export interface ResolvedPeriodRange {
  preset: PeriodPreset;
  label: string;
  startDate: string; // YYYY-MM-DD
  endDate: string;   // YYYY-MM-DD
  year: number;
}

export interface ReportFilterState {
  desaId: string;            // "Semua" | desa.id
  kelompokId: string;        // "Semua" | kelompok.id
  kategoriUsia: string;      // "Semua" | AgeCategory
  jenisKelamin: string;      // "Semua" | "Laki-laki" | "Perempuan"
  pendidikanFilter: string;  // "Semua" | "Ada Pendidikan" | "Belum Ada Pendidikan"
  namaSekolah: string;       // "" | substring/exact
  kelas: string;             // "" | substring/exact
  statusJamaah: string;      // "Semua" | JamaahStatus
  period: PeriodFilterInput;
  jenisKegiatan: string;     // "Semua" | ActivityCategory
  searchQuery?: string;
}

export type AdminReportType =
  | "DAFTAR_INDUK"
  | "DAFTAR_PER_KELOMPOK"
  | "BIODATA_INDIVIDU"
  | "DAFTAR_USIA"
  | "DAFTAR_PENDIDIKAN"
  | "REKAPITULASI_JUMLAH"
  | "LAPORAN_PERUBAHAN"
  | "DATA_BELUM_LENGKAP";

export type ReportFormat = "PDF" | "XLSX" | "CSV";

export interface ReportColumnDef {
  key: string;
  label: string;
  sensitive?: boolean;
  align?: "left" | "center" | "right";
  minRoleLevel?: "global" | "daerah" | "desa" | "kelompok";
}

export interface ReportTemplate {
  id: string;
  namaTemplate: string;
  jenisLaporan: AdminReportType;
  isStandard: boolean;
  selectedColumns: string[];
  displayOptions: {
    orientation?: "portrait" | "landscape";
    showRowNumbers?: boolean;
    includeSummaryFooter?: boolean;
  };
  ownerUsername: string;
  ownerRole: string;
  allowedScope: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReportPublisherMeta {
  username: string;
  displayName: string;
  role: string;
  scope: string;
  issuedDateJakarta: string; // DD MMMM YYYY
  issuedTimeJakarta: string; // HH:mm:ss WIB
  issuedIso: string;
  profileIncomplete?: boolean;
}

export interface ReportArchiveRecord {
  id: string; // RPT-YYYYMMDD-XXXX
  namaLaporan: string;
  jenisLaporan: AdminReportType;
  formatFile: ReportFormat;
  periodeLabel: string;
  periodePreset: PeriodPreset;
  periodeMulai: string;
  periodeSelesai: string;
  filterSnapshot: ReportFilterState;
  columnsSnapshot: { key: string; label: string }[];
  dataSnapshot: Record<string, string | number>[];
  summarySnapshot?: Record<string, string | number>;
  rowCount: number;
  storageBucket: string;
  storagePath?: string;
  fileName?: string;
  mimeType?: string;
  hasSnapshot?: boolean;
  fileSizeBytes: number;
  fileChecksumSha256: string;
  fileBase64Content?: string; // transient in-memory payload only; persisted in Storage (not jamaah_state_store)
  publisherUsername: string;
  publisherName: string;
  publisherRole: string;
  publisherScope: string;
  statusProses: "PROCESSING" | "ARCHIVED" | "FAILED";
  errorMessage?: string;
  isDeleted: boolean;
  deletedBy?: string;
  deletedAt?: string;
  deleteReason?: string;
  createdAt: string;
}

export type NotificationCategory =
  | "REPORT_CREATED"
  | "ARCHIVE_SAVED"
  | "EXPORT_FAILED"
  | "ARCHIVE_ERROR"
  | "STORAGE_QUOTA"
  | "DATA_QUALITY";

export interface AppNotification {
  id: string;
  targetUsername?: string;
  targetRole?: string;
  targetScope: string;
  category: NotificationCategory;
  severity: "info" | "success" | "warning" | "error";
  title: string;
  message: string;
  relatedReportId?: string;
  isRead: boolean;
  createdAt: string;
}

export type DataQualityIssueType =
  | "DUPLICATE_EXACT"
  | "DUPLICATE_FUZZY"
  | "INVALID_DOB"
  | "MISSING_FIELDS"
  | "INVALID_GROUP"
  | "INACTIVE_GROUP_MEMBER";

export interface DataQualityIssue {
  id: string;
  issueType: DataQualityIssueType;
  primaryGenerusId: string;
  candidateGenerusId?: string;
  similarityScore?: number;
  detectionReasons: string[];
  missingFields?: string[];
  recommendedAction: string;
  reviewStatus: "PENDING" | "CONFIRMED_MERGE" | "DISMISSED" | "RESOLVED";
  reviewedBy?: string;
  reviewedAt?: string;
  notes?: string;
  createdAt: string;
}

export interface JamaahActorContext {
  username: string;
  displayName: string;
  role: string;
  level: "global" | "daerah" | "desa" | "kelompok";
  scope: string;
  profileIncomplete: boolean;
}

export type ImportFileType = "EXCEL" | "CSV" | "PDF" | "IMAGE";

export type ImportBatchStatus =
  | "MENUNGGU"
  | "SEDANG_DIPROSES"
  | "MENUNGGU_KONFIRMASI"
  | "BERHASIL"
  | "BERHASIL_SEBAGIAN"
  | "GAGAL";

export type ImportDuplicateClass = "NEW" | "POSSIBLE" | "STRONG";

export type ImportDuplicateAction = "IMPORT_AS_NEW" | "SKIP" | "UPDATE_EXISTING";

export type JamaahImportTargetField =
  | "namaLengkap"
  | "jenisKelamin"
  | "tanggalLahir"
  | "desaInternal"
  | "kelompok"
  | "namaSekolah"
  | "pendidikan"
  | "kelas"
  | "statusJamaah"
  | "whatsappOrangTua"
  | "alamat"
  | "namaOrangTua"
  | "nisInternal"
  | "rfidUid"
  | "catatan";

export interface ImportBatchItemResult {
  rowIndex: number;
  sourcePageOrSheet?: string;
  actionTaken: "INSERTED" | "UPDATED" | "SKIPPED" | "FAILED";
  generusId?: string | null;
  namaLengkap?: string;
  kelompokId?: string;
  duplicateStatus?: ImportDuplicateClass;
  errorMessage?: string;
}

export interface ImportBatchRecord {
  id: string;
  idempotencyKey?: string;
  fileName: string;
  fileType: ImportFileType;
  fileMime?: string;
  fileSizeBytes: number;
  fileChecksumSha256?: string;
  storageBucket?: string;
  storagePath?: string;
  sourceInfo?: Record<string, unknown>;
  importedBy: string;
  importedByRole: string;
  importedByScope: string;
  totalRowsRead: number;
  insertedCount: number;
  updatedCount: number;
  skippedCount: number;
  failedCount: number;
  status: ImportBatchStatus;
  errorSummary: string[];
  items?: ImportBatchItemResult[];
  createdAt: string;
  completedAt?: string;
  updatedAt?: string;
}

export interface JamaahFullStore {
  daerah: DaerahMaster[];
  desas: DesaInternalMaster[];
  kelompoks: KelompokMaster[];
  kelompokHistory: KelompokHistoryRecord[];
  jamaah: JamaahRecord[];
  mutations: JamaahMutationRecord[];
  aliases: JamaahIdAlias[];
  kegiatan: KegiatanRecord[];
  templates: ReportTemplate[];
  archives: ReportArchiveRecord[];
  notifications: AppNotification[];
  qualityReviews: Record<string, { status: "DISMISSED" | "CONFIRMED_MERGE"; reviewedBy: string; reviewedAt: string; notes?: string }>;
  importBatches?: ImportBatchRecord[];
  updatedAt: string;
}
