// ============================================================================
// DOMAIN TYPES: INTEGRASI DATABASE JAMAAH, PENDANAAN SIAR-SIAR & KAS PPG
// ============================================================================

export type VisitStatus =
  | "BELUM_DIKUNJUNGI"
  | "DIKUNJUNGI_MEMBERI"
  | "DIKUNJUNGI_TIDAK_MEMBERI"
  | "TIDAK_DI_RUMAH"
  | "DITUNDA";

export const VISIT_STATUS_LABELS: Record<VisitStatus, string> = {
  BELUM_DIKUNJUNGI: "Belum dikunjungi",
  DIKUNJUNGI_MEMBERI: "Sudah dikunjungi & memberi Siar-Siar",
  DIKUNJUNGI_TIDAK_MEMBERI: "Sudah dikunjungi, tidak memberi Siar-Siar",
  TIDAK_DI_RUMAH: "Tidak berada di rumah",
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
  | "DIBATALKAN";

export type KasPpgTransactionType = "PEMASUKAN" | "PENGELUARAN";

export type KasPpgCategory =
  | "Pemasukan Siar-Siar"
  | "Pemasukan lainnya"
  | "Pengeluaran kelompok"
  | "Koreksi / Reversal Kas";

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
  generusId: string;
  kelompokId: string;
  desaId: string;
  mtUsername: string;
  statusKunjungan: VisitStatus;
  tanggalKunjungan: string; // YYYY-MM-DD
  catatan: string;
  updatedBy: string;
  updatedAt: string;
}

export interface SiarTransactionRecord {
  id: string;
  idempotencyKey: string;
  generusId: string; // FK -> generus.id (Single Source of Truth)
  kelompokId: string;
  desaId: string;
  periodeId: string;
  mtUsername: string;
  mtDisplayName: string;
  nominal: number;
  tanggalTransaksi: string; // YYYY-MM-DD
  waktuTransaksi: string; // ISO string
  isSusulan: boolean;
  alasanSusulan: string;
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

export interface SiarSetoranRecord {
  id: string;
  kodeSetoran: string;
  idempotencyKey: string;
  kelompokId: string;
  desaId: string;
  periodeId?: string | null;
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
  sumberModul: "SIAR_SIAR" | "KAS_MANUAL" | "REVERSAL";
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
  entityType: "SIAR_TX" | "SIAR_KUNJUNGAN" | "SIAR_SETORAN" | "KAS_PPG" | "DANA_PPG";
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
  periods: SiarPeriod[];
  kunjunganStatuses: SiarKunjunganRecord[];
  siarTransactions: SiarTransactionRecord[];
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
  isDesaAdmin: boolean;
  isKelompokAdmin: boolean;
  isMtOperator: boolean;
  isReadOnly: boolean;
  canRecordSiar: boolean;
  canSubmitSetoran: boolean;
  canVerifySetoran: boolean;
  canMutateKas: boolean;
  canReverseFinance: boolean;
  canExportReports: boolean;
}

export interface PendanaanDashboardFilter {
  periodeId?: string; // "ALL" or period id
  bulanKey?: string; // "ALL" or "YYYY-MM"
  desaId?: string; // "ALL" or desa id
  kelompokId?: string; // "ALL" or kelompok id
  mtUsername?: string; // "ALL" or mt username
  depositStatus?: "ALL" | SiarDepositStatus;
}

export interface SiarDashboardIndicators {
  totalJamaahKelompok: number;
  jumlahSudahDikunjungi: number;
  jumlahBelumDikunjungi: number;
  jumlahMemberiSiar: number;
  totalPenerimaanSiar: number;
  totalDanaDipegangMt: number;
  totalDanaSudahDisetorkanMenunggu: number;
  totalDanaMasukKasPpg: number;
  kasTotalPemasukanResmi: number;
  kasTotalPengeluaranResmi: number;
  kasSaldoResmi: number;
}

export interface BatchSiarRowInput {
  rowIndex: number;
  generusId: string;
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
