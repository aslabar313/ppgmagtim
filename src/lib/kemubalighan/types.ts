// ============================================================================
// DOMAIN TYPES: MODUL KEMUBALIGHAN PPG MAGTIM
// Database MT (18 Bulan Fixed) & MS (Terintegrasi Generus), Permohonan MT
// (Kelompok <-> Daerah Magtim), Penempatan, MONEV MT & MS, Riwayat & Notifikasi
// ============================================================================

export type MtAssignmentStatus =
  | "CALON_PENEMPATAN"
  | "AKTIF"
  | "MENDEKATI_PURNA"
  | "MENUNGGU_PENGGANTI"
  | "DALAM_PROSES_PURNA"
  | "PURNA"
  | "NONAKTIF";

export type MsAssignmentStatus = "AKTIF" | "NONAKTIF";

export type MtApplicationStatus =
  | "DRAFT"
  | "DIAJUKAN"
  | "DALAM_PEMERIKSAAN"
  | "PERLU_REVISI"
  | "DISETUJUI"
  | "DITOLAK"
  | "MENUNGGU_PENEMPATAN"
  | "SEBAGIAN_TERPENUHI"
  | "TERPENUHI"
  | "DIBATALKAN";

export type MtApplicationNeedStatus =
  | "MENUNGGU"
  | "DISETUJUI"
  | "DITOLAK"
  | "CALON_DITETAPKAN"
  | "TERPENUHI"
  | "DIBATALKAN";

export type KemubalighanMonevKategori = "MT" | "MS";

export type EvaluationStatus =
  | "DRAFT"
  | "SELESAI"
  | "PERLU_TINDAK_LANJUT"
  | "SELESAI_TINDAK_LANJUT";

export interface KemubalighanConfig {
  key: "default";
  mtDurationMonths: number; // Fixed default: 18
  requestWindowBeforeMonths: number; // Fixed default: 3
  updatedBy: string;
  updatedAt: string;
}

export interface MubalighProfileRecord {
  id: string;
  kodeMubaligh: string;
  generusId?: string | null; // Links to public.generus.id without duplicating Generus
  namaLengkap: string;
  jenisKelamin: "Laki-laki" | "Perempuan";
  asalDaerah: string;
  asalPondok: string;
  whatsapp: string;
  desaAsalId?: string | null;
  kelompokAsalId?: string | null;
  tahunSelesaiPondok?: number | null;
  catatan: string;
  isActive: boolean;
  archivedAt?: string | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface MtAssignmentRecord {
  id: string;
  kodePenugasan: string;
  mubalighId: string;
  desaId: string;
  kelompokId: string;
  tanggalMulai: string; // YYYY-MM-DD
  bulanMulai: number; // 1..12
  tahunMulai: number;
  durasiBulan: number; // Fixed 18 months per policy
  estimasiPurna: string; // YYYY-MM-DD (tanggalMulai + durasiBulan)
  tanggalPurnaAktual?: string | null; // Separated from estimasiPurna; verified only
  statusPenugasan: MtAssignmentStatus;
  isPerpanjangan: boolean;
  previousAssignmentId?: string | null;
  sourceApplicationId?: string | null;
  catatan: string;
  verifiedPurnaBy?: string | null;
  verifiedPurnaAt?: string | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface MsAssignmentRecord {
  id: string;
  mubalighId: string;
  generusId?: string | null;
  desaAsalId?: string | null;
  kelompokAsalId?: string | null;
  desaMengajarId: string;
  kelompokMengajarId: string;
  tahunSelesaiPondok?: number | null;
  tahunMulaiMs: number;
  status: MsAssignmentStatus;
  catatan: string;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface MtApplicationNeedRecord {
  id: string;
  applicationId: string;
  urutan: number;
  kriteria: string;
  status: MtApplicationNeedStatus;
  calonMubalighId?: string | null;
  assignedMtId?: string | null;
  catatan: string;
  updatedAt: string;
}

export interface MtDecisionHistoryEntry {
  status: MtApplicationStatus;
  actorUsername: string;
  actorRole: string;
  note: string;
  decidedAt: string;
}

export interface MtApplicationRecord {
  id: string;
  nomorPermohonan: string;
  idempotencyKey: string;
  tanggalPengajuan: string;
  kelompokId: string;
  desaId: string;
  referensiMtAssignmentId?: string | null;
  jumlahKebutuhan: number;
  alasanPermohonan: string;
  kriteriaKebutuhan: string;
  catatanTambahan: string;
  status: MtApplicationStatus;
  catatanAdminDaerah: string;
  riwayatKeputusan: MtDecisionHistoryEntry[];
  needs: MtApplicationNeedRecord[];
  submittedBy: string;
  decidedBy?: string | null;
  decidedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface KemubalighanMonevPeriod {
  id: string;
  kodePeriode: string;
  namaPeriode: string;
  bulan: number;
  tahun: number;
  tanggalMulai: string;
  tanggalSelesai: string;
  status: "AKTIF" | "DITUTUP";
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface KemubalighanEvaluationRecord {
  id: string;
  idempotencyKey: string;
  periodeId: string;
  kategori: KemubalighanMonevKategori;
  mubalighId: string;
  assignmentId: string;
  desaId: string;
  kelompokId: string;
  tanggalEvaluasi: string;
  indikatorScores: Record<string, number>; // 1..5 scale per distinct MT/MS instrument
  skorAkhir: number; // 0..100
  kendala: string;
  tindakLanjut: string;
  perluPerhatian: boolean;
  perluTindakLanjut: boolean;
  statusEvaluasi: EvaluationStatus;
  lampiranUrls: string[];
  legacyDailyReportId?: string | null;
  evaluatorUsername: string;
  evaluatorRole: string;
  createdAt: string;
  updatedAt: string;
}

export interface MubalighAssignmentHistoryRecord {
  id: string;
  entityType: string;
  entityId: string;
  mubalighId?: string | null;
  desaId?: string | null;
  kelompokId?: string | null;
  actionType: string;
  reason: string;
  beforeSnapshot?: unknown;
  afterSnapshot?: unknown;
  actorUsername: string;
  actorRole: string;
  createdAt: string;
}

export interface KemubalighanNotificationRecord {
  id: string;
  idempotencyKey: string;
  eventType:
    | "MT_REGISTERED"
    | "MT_NEAR_PURNA"
    | "MT_REQUEST_OPENED"
    | "MT_REQUEST_SUBMITTED"
    | "MT_REQUEST_NEEDS_REVISION"
    | "MT_REQUEST_DECIDED"
    | "MT_PLACEMENT_ACTIVE"
    | "MONEV_PERIOD_STARTED"
    | "MONEV_PENDING"
    | "MONEV_FOLLOW_UP_REQUIRED";
  targetRoles: string[];
  desaId?: string | null;
  kelompokId?: string | null;
  title: string;
  message: string;
  entityId?: string | null;
  readByUsernames: string[];
  createdAt: string;
}

export interface KemubalighanActorContext {
  username: string;
  role: string;
  level: "global" | "daerah" | "desa" | "kelompok";
  scope: string;
  desaId?: string;
  kelompokId?: string;
  isSuperAdmin: boolean;
  isAdminDaerah: boolean;
  isAdminDesa: boolean;
  isAdminKelompok: boolean;
  isMubaligh: boolean;
  isReadOnly: boolean;
  canManageConfig: boolean;
  canDecideRequests: boolean; // Admin Daerah & Super Admin only (NO Pusat)
  canManagePlacements: boolean; // Admin Daerah & Super Admin
  canVerifyPurna: boolean; // Super Admin, Admin Daerah, Admin Desa (own desa)
  canSubmitRequests: boolean; // Admin Kelompok (own kelompok), Admin Daerah, Super Admin
  canManageDatabase: boolean; // Admin Daerah, Super Admin, Admin Kelompok (scoped)
  canEvaluateMonev: boolean; // Super Admin, Admin Daerah, Admin Desa (own desa), Admin Kelompok (own klp)
  canExportReports: boolean;
}

export interface KemubalighanStore {
  version: number;
  config: KemubalighanConfig;
  profiles: MubalighProfileRecord[];
  mtAssignments: MtAssignmentRecord[];
  msAssignments: MsAssignmentRecord[];
  applications: MtApplicationRecord[];
  monevPeriods: KemubalighanMonevPeriod[];
  evaluations: KemubalighanEvaluationRecord[];
  history: MubalighAssignmentHistoryRecord[];
  notifications: KemubalighanNotificationRecord[];
  updatedAt: string;
}

export interface KemubalighanFilter {
  periodeId?: string;
  desaId?: string;
  kelompokId?: string;
  kategori?: "ALL" | KemubalighanMonevKategori;
  statusEvaluasi?: "ALL" | EvaluationStatus;
  search?: string;
}
