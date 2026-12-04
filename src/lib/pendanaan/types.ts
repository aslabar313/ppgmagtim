// ============================================================================
// DOMAIN TYPES: INTEGRASI DATABASE JAMAAH, KK, SIAR-SIAR, DANA PPG & KAS PPG
// ============================================================================

export type VisitStatus =
  | "BELUM_DIKUNJUNGI"
  | "DIKUNJUNGI_MEMBERI"
  | "DIKUNJUNGI_TIDAK_MEMBERI"
  | "TIDAK_DI_RUMAH"
  | "DITUNDA";

export type DanaPpgVisitStatus =
  | "BELUM_DIKUNJUNGI"
  | "DIKUNJUNGI_MEMBERI"
  | "DIKUNJUNGI_TIDAK_MEMBERI"
  | "DITUNDA";

export const VISIT_STATUS_LABELS: Record<VisitStatus, string> = {
  BELUM_DIKUNJUNGI: "Belum dikunjungi",
  DIKUNJUNGI_MEMBERI: "Sudah dikunjungi & memberi Siar-Siar",
  DIKUNJUNGI_TIDAK_MEMBERI: "Sudah dikunjungi, tidak memberi Siar-Siar",
  TIDAK_DI_RUMAH: "Tidak berada di rumah",
  DITUNDA: "Kunjungan ditunda",
};

export const DANA_PPG_VISIT_STATUS_LABELS: Record<DanaPpgVisitStatus, string> = {
  BELUM_DIKUNJUNGI: "Belum dikunjungi",
  DIKUNJUNGI_MEMBERI: "Sudah dikunjungi & memberi sodakoh",
  DIKUNJUNGI_TIDAK_MEMBERI: "Sudah dikunjungi tetapi tidak memberi sodakoh",
  DITUNDA: "Kunjungan ditunda",
};

export type SiarDepositStatus =
  | "TERKUMPUL_MT"
  | "DIAJUKAN_SETORAN"
  | "DITERIMA_KAS"
  | "DIBATALKAN";

export type SiarSetoranStatus =
  | "DIAJUKAN"
  | "DIVERIFIKASI"
  | "DITOLAK"
  | "PERLU_KOREKSI"
  | "DIBATALKAN";

export type JenisPendanaanSetoran = "SIAR_SIAR" | "DANA_PPG" | "CAMPURAN";

export type KasPpgTransactionType = "PEMASUKAN" | "PENGELUARAN";

export type KasPpgCategory =
  | "Pemasukan Siar-Siar"
  | "Pemasukan Dana PPG"
  | "Pemasukan lainnya"
  | "Pengeluaran kelompok"
  | "Koreksi / Reversal Kas";

// ============================================================================
// DATABASE KARTU KELUARGA (KK)
// ============================================================================

export type HouseholdMemberRelation =
  | "Kepala Keluarga"
  | "Istri"
  | "Anak"
  | "Orang Tua"
  | "Saudara"
  | "Anggota";

export interface HouseholdRecord {
  id: string; // household_id (immutable primary unit for financial transactions)
  kodeKk: string;
  kelompokId: string;
  desaId: string;
  kepalaKeluargaId?: string | null; // generus.id
  namaKepalaDisplay: string;
  alamat: string;
  catatan: string;
  status: "AKTIF" | "NONAKTIF";
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface HouseholdMemberRecord {
  id: string;
  householdId: string;
  generusId: string;
  hubungan: HouseholdMemberRelation;
  isActive: boolean;
  joinedAt: string;
  leftAt?: string | null;
  createdBy: string;
  updatedAt: string;
}

export interface HouseholdHistoryRecord {
  id: string;
  householdId: string;
  actionType:
    | "CREATE_KK"
    | "ADD_MEMBER"
    | "REMOVE_MEMBER"
    | "MOVE_MEMBER"
    | "CHANGE_HEAD"
    | "UPDATE_KK"
    | "MIGRATE_LEGACY";
  generusId?: string | null;
  previousHeadId?: string | null;
  newHeadId?: string | null;
  previousHouseholdId?: string | null;
  newHouseholdId?: string | null;
  reason: string;
  actorUsername: string;
  actorRole: string;
  createdAt: string;
}

export interface HouseholdEnriched extends HouseholdRecord {
  namaKepalaLive: string;
  memberIds: string[];
  memberNames: string[];
  memberCount: number;
}

export interface HouseholdSuggestion {
  suggestionKey: string;
  kelompokId: string;
  suggestedHeadGenerusId: string;
  suggestedHeadName: string;
  reason: string;
  candidateGenerusIds: string[];
  candidateNames: string[];
}

// ============================================================================
// MODUL SIAR-SIAR (RECEIPT + ALLOCATIONS + KUNJUNGAN KK)
// ============================================================================

export interface SiarPeriod {
  id: string;
  kodePeriode: string;
  namaPeriode: string;
  tanggalSabtu: string; // YYYY-MM-DD (Saturday in Asia/Jakarta)
  bulan: number; // 1..12
  tahun: number;
  mingguKe: number; // 1..5
  isClosed: boolean;
  createdBy: string;
  createdAt: string;
}

export interface SiarKunjunganRecord {
  id: string;
  periodeId: string;
  householdId?: string | null; // Primary unit for KK-based Siar-Siar
  generusId?: string | null; // Optional legacy reference
  kelompokId: string;
  desaId: string;
  mtUsername: string;
  statusKunjungan: VisitStatus;
  tanggalKunjungan: string; // YYYY-MM-DD
  catatan: string;
  updatedBy: string;
  updatedAt: string;
}

export interface SiarAllocationRecord {
  id: string;
  receiptId: string; // FK -> SiarTransactionRecord.id
  householdId?: string | null;
  kelompokId: string;
  desaId: string;
  periodeId: string;
  nominalAlokasi: number;
  catatan: string;
  createdBy: string;
  createdAt: string;
}

export interface SiarTransactionRecord {
  id: string; // Receipt ID
  idempotencyKey: string;
  householdId?: string | null; // Primary unit for KK-based Siar-Siar
  generusId?: string | null; // Legacy reference or representative head snapshot
  kelompokId: string;
  desaId: string;
  periodeId: string; // Primary period reference
  mtUsername: string;
  mtDisplayName: string;
  nominal: number; // Total Receipt amount handed by KK to MT
  tanggalTransaksi: string; // YYYY-MM-DD
  waktuTransaksi: string; // ISO string
  isSusulan: boolean;
  alasanSusulan: string;
  keterangan: string;
  depositStatus: SiarDepositStatus;
  setoranId?: string | null;
  isKkMigrated?: boolean;
  migrationNeedsReview?: boolean;
  statusRecord: "ACTIVE" | "REVERSED";
  reversedBy?: string | null;
  reversedAt?: string | null;
  reversalReason?: string | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

// ============================================================================
// MODUL DANA PPG BULANAN SUKARELA (PERIOD/DEADLINE + KUNJUNGAN KK + RECEIPTS)
// ============================================================================

export interface DanaPpgPeriod {
  id: string;
  kodePeriode: string;
  namaPeriode: string;
  bulan: number; // 1..12
  tahun: number;
  tanggalMulai: string; // YYYY-MM-DD
  deadline: string; // Administrative deadline only (NOT debt due date!)
  status: "AKTIF" | "DITUTUP";
  keterangan: string;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface DanaPpgKunjunganRecord {
  id: string;
  danaPeriodeId: string;
  householdId: string;
  kelompokId: string;
  desaId: string;
  mtUsername: string;
  statusKunjungan: DanaPpgVisitStatus;
  tanggalKunjungan: string;
  catatan: string;
  updatedBy: string;
  updatedAt: string;
}

export interface DanaPpgTransactionRecord {
  id: string;
  idempotencyKey: string;
  danaPeriodeId: string;
  householdId: string;
  kelompokId: string;
  desaId: string;
  mtUsername: string;
  mtDisplayName: string;
  nominal: number; // Voluntary > 0 (never 0 or debt)
  tanggalTransaksi: string;
  waktuTransaksi: string;
  keterangan: string;
  depositStatus: SiarDepositStatus;
  setoranId?: string | null;
  statusRecord: "ACTIVE" | "REVERSED";
  reversedBy?: string | null;
  reversedAt?: string | null;
  reversalReason?: string | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

// ============================================================================
// SETORAN, KAS PPG, AUDIT & DASHBOARD TYPES
// ============================================================================

export interface SiarSetoranRecord {
  id: string;
  kodeSetoran: string;
  idempotencyKey: string;
  jenisPendanaan: JenisPendanaanSetoran;
  kelompokId: string;
  desaId: string;
  periodeId?: string | null;
  danaPeriodeId?: string | null;
  mtUsername: string;
  tanggalPengajuan: string;
  jumlahTransaksi: number;
  nominalSistem: number;
  nominalFisik: number | null;
  selisihNominal: number;
  alasanSelisih: string;
  catatanMt: string;
  catatanBendahara: string;
  status: SiarSetoranStatus;
  submittedBy: string;
  submittedAt: string;
  verifiedBy?: string | null;
  verifiedByRole?: string | null;
  verifiedAt?: string | null;
  kasTransactionId?: string | null;
  cancelledBy?: string | null;
  cancelledAt?: string | null;
  cancelReason?: string | null;
}

export interface KasPpgTransactionRecord {
  id: string;
  kodeTransaksi: string;
  idempotencyKey: string;
  kelompokId: string;
  desaId: string;
  tipe: KasPpgTransactionType;
  kategori: KasPpgCategory;
  nominal: number;
  tanggalTransaksi: string;
  periodeId?: string | null;
  setoranId?: string | null;
  sumberModul: "SIAR_SIAR" | "DANA_PPG" | "KAS_MANUAL" | "REVERSAL";
  mtUsername?: string | null;
  bendaharaUsername: string;
  uraian: string;
  metode: string;
  status: "TERVERIFIKASI" | "REVERSED";
  reversalOfId?: string | null;
  reversedBy?: string | null;
  reversedAt?: string | null;
  reversalReason?: string | null;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface FinanceAuditLogRecord {
  id: string;
  entityType:
    | "HOUSEHOLD"
    | "SIAR_TX"
    | "SIAR_ALLOCATION"
    | "SIAR_KUNJUNGAN"
    | "SIAR_SETORAN"
    | "KAS_PPG"
    | "DANA_PPG"
    | "DANA_PPG_PERIOD"
    | "DANA_PPG_KUNJUNGAN"
    | "DANA_PPG_TX";
  entityId: string;
  action: string;
  actorUsername: string;
  actorRole: string;
  kelompokId?: string;
  desaId?: string;
  reason: string;
  beforeSnapshot?: unknown;
  afterSnapshot?: unknown;
  createdAt: string;
}

export interface DanaPpgMonthlyMap {
  januari: number;
  februari: number;
  maret: number;
  april: number;
  mei: number;
  juni: number;
  juli: number;
  agustus: number;
  september: number;
  oktober: number;
  november: number;
  desember: number;
}

export interface DanaPpgPersistedRecord {
  id: string;
  kelompokId: string;
  desaId: string;
  tahun: number;
  bulanan: DanaPpgMonthlyMap;
  updatedBy: string;
  updatedAt: string;
}

export interface PendanaanIntegratedStore {
  version: number;
  households: HouseholdRecord[];
  householdMembers: HouseholdMemberRecord[];
  householdHistory: HouseholdHistoryRecord[];
  periods: SiarPeriod[];
  kunjunganStatuses: SiarKunjunganRecord[];
  siarTransactions: SiarTransactionRecord[];
  siarAllocations: SiarAllocationRecord[];
  danaPpgPeriods: DanaPpgPeriod[];
  danaPpgKunjungan: DanaPpgKunjunganRecord[];
  danaPpgTransactions: DanaPpgTransactionRecord[];
  setorans: SiarSetoranRecord[];
  kasTransactions: KasPpgTransactionRecord[];
  danaPpgRecords: DanaPpgPersistedRecord[];
  auditLogs: FinanceAuditLogRecord[];
  updatedAt: string;
}

export interface PendanaanActorContext {
  username: string;
  role: string;
  level: "global" | "daerah" | "desa" | "kelompok";
  scope: string;
  desaId?: string;
  kelompokId?: string;
  isGlobalAdmin: boolean;
  isSuperAdmin: boolean;
  isDaerahTreasurer: boolean;
  isDanaPpgAdmin: boolean;
  isDesaAdmin: boolean;
  isKelompokAdmin: boolean;
  isMtOperator: boolean;
  isReadOnly: boolean;
  canManageKk: boolean;
  canManageDanaPpgPeriods: boolean;
  canRecordSiar: boolean;
  canRecordDanaPpg: boolean;
  canSubmitSetoran: boolean;
  canVerifySetoran: boolean;
  canMutateKas: boolean;
  canReverseFinance: boolean;
  canExportReports: boolean;
}

export interface PendanaanDashboardFilter {
  periodeId?: string; // "ALL" or period id
  danaPeriodeId?: string; // "ALL" or dana ppg period id
  bulanKey?: string; // "ALL" or "YYYY-MM"
  desaId?: string; // "ALL" or desa id
  kelompokId?: string; // "ALL" or kelompok id
  mtUsername?: string; // "ALL" or mt username
  depositStatus?: "ALL" | SiarDepositStatus;
}

export interface SiarDashboardIndicators {
  totalJamaahKelompok: number;
  totalKkKelompok: number;
  jumlahSudahDikunjungi: number;
  jumlahBelumDikunjungi: number;
  jumlahMemberiSiar: number;
  jumlahKkMultiTransaksi: number;
  totalPenerimaanSiar: number;
  totalDanaDipegangMt: number;
  totalDanaSudahDisetorkanMenunggu: number;
  totalDanaMasukKasPpg: number;
  danaPpgTotalPenerimaan: number;
  danaPpgKkSudahDikunjungi: number;
  danaPpgKkBelumDikunjungi: number;
  danaPpgKkMemberi: number;
  danaPpgKkTidakMemberi: number;
  kasTotalPemasukanResmi: number;
  kasTotalPengeluaranResmi: number;
  kasSaldoResmi: number;
}

export interface BatchSiarRowInput {
  rowIndex: number;
  householdId?: string;
  generusId?: string;
  statusKunjungan?: VisitStatus;
  nominal?: number | null;
  keterangan?: string;
  idempotencyKey?: string;
  isSusulan?: boolean;
  alasanSusulan?: string;
  tanggalTransaksi?: string;
}

export interface BatchSiarResult {
  succeededCount: number;
  failedCount: number;
  succeededTransactions: SiarTransactionRecord[];
  updatedKunjungan: SiarKunjunganRecord[];
  rowErrors: Array<{
    rowIndex: number;
    generusId: string;
    generusName: string;
    error: string;
  }>;
}
