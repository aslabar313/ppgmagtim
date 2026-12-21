// ============================================================================
// UNIFIED MULTI-METHOD PPG ATTENDANCE SYSTEM — DOMAIN TYPES & CONSTANTS
// Single participant identity (generus existing), unified attendance store,
// multi-method input (MANUAL | RFID | FACE_RECOGNITION), and audit trail.
// ============================================================================

export type AttendanceMethod = "MANUAL" | "RFID" | "FACE_RECOGNITION";

export const ALL_ATTENDANCE_METHODS: AttendanceMethod[] = ["MANUAL", "RFID", "FACE_RECOGNITION"];

export type AttendanceMethodPreset =
  | "MANUAL_ONLY"
  | "RFID_ONLY"
  | "FACE_ONLY"
  | "MANUAL_RFID"
  | "MANUAL_FACE"
  | "RFID_FACE"
  | "ALL_METHODS";

export const ATTENDANCE_METHOD_PRESET_MAP: Record<
  AttendanceMethodPreset,
  { label: string; methods: AttendanceMethod[] }
> = {
  MANUAL_ONLY: { label: "Manual Only", methods: ["MANUAL"] },
  RFID_ONLY: { label: "RFID Only", methods: ["RFID"] },
  FACE_ONLY: { label: "Face Recognition Only", methods: ["FACE_RECOGNITION"] },
  MANUAL_RFID: { label: "Manual + RFID", methods: ["MANUAL", "RFID"] },
  MANUAL_FACE: {
    label: "Manual + Face Recognition",
    methods: ["MANUAL", "FACE_RECOGNITION"],
  },
  RFID_FACE: {
    label: "RFID + Face Recognition",
    methods: ["RFID", "FACE_RECOGNITION"],
  },
  ALL_METHODS: {
    label: "All Methods (Manual + RFID + Face)",
    methods: ["MANUAL", "RFID", "FACE_RECOGNITION"],
  },
};

export type AttendanceStatus =
  "HADIR" | "TERLAMBAT" | "IZIN" | "SAKIT" | "ALPA" | "BELUM_ADA_KETERANGAN";

export const ATTENDANCE_STATUS_LABELS: Record<AttendanceStatus, string> = {
  HADIR: "Hadir",
  TERLAMBAT: "Terlambat",
  IZIN: "Izin",
  SAKIT: "Sakit",
  ALPA: "Alpa",
  BELUM_ADA_KETERANGAN: "Belum Ada Keterangan",
};

export type ActivityMainCategory = "PENGAJIAN" | "ORGANISASI" | "KEGIATAN_LAINNYA";

export const ACTIVITY_CATEGORY_LABELS: Record<ActivityMainCategory, string> = {
  PENGAJIAN: "Pengajian",
  ORGANISASI: "Organisasi",
  KEGIATAN_LAINNYA: "Kegiatan Lainnya",
};

export type EventScope = "DAERAH" | "DESA" | "KELOMPOK";

export type EventStatus =
  | "DRAFT"
  | "READY"
  | "ACTIVE"
  | "COMPLETED"
  | "CANCELLED"
  // Legacy aliases retained for backward-compatible hydration:
  | "SCHEDULED"
  | "OPEN"
  | "IN_PROGRESS";

export const EVENT_STATUS_LABELS: Record<EventStatus, string> = {
  DRAFT: "Draft",
  READY: "Siap",
  ACTIVE: "Aktif",
  COMPLETED: "Selesai",
  CANCELLED: "Dibatalkan",
  SCHEDULED: "Siap",
  OPEN: "Aktif",
  IN_PROGRESS: "Aktif",
};

export function normalizeEventStatus(status: EventStatus | string): "DRAFT" | "READY" | "ACTIVE" | "COMPLETED" | "CANCELLED" {
  const s = (status || "").toUpperCase();
  if (s === "DRAFT") return "DRAFT";
  if (s === "READY" || s === "SCHEDULED") return "READY";
  if (s === "ACTIVE" || s === "OPEN" || s === "IN_PROGRESS") return "ACTIVE";
  if (s === "COMPLETED") return "COMPLETED";
  if (s === "CANCELLED") return "CANCELLED";
  return "READY";
}

export interface MasterActivityType {
  id: string;
  kode: string;
  nama: string;
  tingkatOrganisasi: EventScope;
  allowedScopes?: EventScope[];
  isAdditional?: boolean;
  isDeleted?: boolean;
  deletedAt?: string;
  deletedBy?: string;
  createdBy?: string;
  updatedBy?: string;
  kategori: ActivityMainCategory;
  butuhPresensi: boolean;
  allowedMethods: AttendanceMethod[];
  defaultToleransiMenit: number;
  urutan: number;
  requiresSpecialApproval: boolean;
  isActive: boolean;
  deskripsi?: string;
  createdAt: string;
  updatedAt: string;
}

export type ApprovalStatus = "NOT_REQUIRED" | "PENDING" | "APPROVED" | "REJECTED";

export interface AttendanceEvent {
  id: string;
  namaKegiatan: string;
  activityTypeId: string;
  jenisKegiatanNama: string;
  catalogSnapshotNama?: string;
  kategori: ActivityMainCategory;
  deskripsi: string;
  tanggal: string; // YYYY-MM-DD
  tanggalSelesai?: string; // YYYY-MM-DD (same as tanggal or +1 day if isOvernight)
  waktuMulai: string; // HH:mm
  waktuSelesai: string; // HH:mm
  isOvernight?: boolean;
  toleransiMenit: number;
  lokasi: string;
  cakupan: EventScope;
  desaId?: string;
  desaName?: string;
  kelompokId?: string;
  kelompokName?: string;
  penyelenggara: string;
  penanggungJawab: string;
  petugasUsernames: string[];
  sasaranKategori: string[]; // e.g. ["Caberawit", "Muda-Mudi", "Jama'ah Dewasa"]
  targetParticipantIds?: string[]; // optional explicit target IDs; otherwise resolved by scope & sasaranKategori
  methodPreset: AttendanceMethodPreset;
  enabledMethods: AttendanceMethod[];
  faceRecognitionApproved: boolean;
  allowedDeviceIds: string[];
  status: EventStatus;
  requiresApproval?: boolean;
  approvalStatus?: ApprovalStatus;
  activatedBy?: string;
  activatedAt?: string;
  completedBy?: string;
  completedAt?: string;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ActivityApprovalRequest {
  id: string;
  eventId?: string;
  activityTypeId: string;
  namaKegiatan: string;
  tingkatOrganisasi: EventScope;
  desaId?: string;
  desaName?: string;
  kelompokId?: string;
  kelompokName?: string;
  tanggalKegiatan: string;
  adminPengaju: string;
  rolePengaju: string;
  alasanPermohonan: string;
  jenisAkses: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  catatanAdmin: string;
  reviewedBy?: string;
  reviewedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export type DeviceKind =
  | "RFID_USB"
  | "RFID_NETWORK"
  | "RFID_GATEWAY"
  | "WEB_NFC"
  | "CAMERA_LOCAL"
  | "CAMERA_EXTERNAL"
  | "FACE_TERMINAL";

export type DeviceConnectivityStatus = "ONLINE" | "OFFLINE" | "IDLE";

export interface AttendanceDevice {
  id: string;
  deviceCode: string;
  namaPerangkat: string;
  jenisPerangkat: DeviceKind;
  lokasi: string;
  cakupan: EventScope;
  desaName?: string;
  kelompokName?: string;
  isActive: boolean;
  ownerUsername: string;
  lastSeenAt?: string;
  connectivityStatus: DeviceConnectivityStatus;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export type RfidCardStatus = "ACTIVE" | "LOST" | "REPLACED" | "REVOKED";

export interface RfidCardRecord {
  id: string;
  cardUid: string;
  uidNormalized?: string;
  cardFrequency?: "13.56MHZ" | "125KHZ" | "UNKNOWN";
  uidFormat?: "HEX" | "DEC" | "RAW";
  cardType?: string;
  readerType?: string;
  generusId: string;
  status: RfidCardStatus;
  issuedAt: string;
  revokedAt?: string;
  deactivatedAt?: string;
  deactivatedBy?: string;
  replacedByCardId?: string;
  registeredBy: string;
  notes?: string;
}

export type RfidScanResultStatus =
  | "SUCCESS"
  | "DUPLICATE_REJECTED"
  | "UNREGISTERED_CARD"
  | "INACTIVE_CARD"
  | "NOT_IN_TARGET"
  | "METHOD_DISABLED"
  | "EVENT_CLOSED"
  | "UNAUTHORIZED";

export interface RfidScanLog {
  id: string;
  cardUid: string;
  generusId?: string;
  generusName?: string;
  eventId?: string;
  deviceId?: string;
  deviceName?: string;
  result: RfidScanResultStatus;
  message: string;
  scannedAt: string;
}

export type SyncState = "SYNCED" | "PENDING_SYNC" | "FAILED" | "LOCAL_ONLY";

export interface AttendanceTransaction {
  id: string;
  eventId: string;
  participantId: string; // references existing generus.id
  participantName: string;
  participantNis: string;
  kelompokIdAtTime: string;
  namaKelompokAtTime: string;
  desaIdAtTime: string;
  namaDesaAtTime: string;
  kategoriUsiaAtTime: string;
  tanggal: string; // YYYY-MM-DD
  statusKehadiran: AttendanceStatus;
  attendanceMethod: AttendanceMethod;
  transactionTime: string; // ISO timestamp
  waktuTap?: string; // HH:mm
  isTerlambat: boolean;
  menitTerlambat: number;
  petugasUserId?: string;
  deviceId?: string;
  sessionId?: string;
  deviceInfo?: string;
  validationMetadata?: Record<string, unknown>;
  syncStatus: SyncState;
  syncError?: string;
  idempotencyKey: string; // eventId::participantId
  keterangan: string;
  correctionNote?: string;
  correctedBy?: string;
  correctedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AttendanceCorrectionRecord {
  id: string;
  attendanceId: string;
  eventId: string;
  participantId: string;
  participantName: string;
  oldStatus: AttendanceStatus;
  newStatus: AttendanceStatus;
  oldKeterangan: string;
  newKeterangan: string;
  reason: string;
  changedBy: string;
  changedByRole: string;
  changedAt: string;
}

export type PresensiAuditAction =
  | "ACTIVITY_TYPE_SAVED"
  | "ACTIVITY_TYPE_DELETED"
  | "EVENT_CREATED"
  | "EVENT_UPDATED"
  | "EVENT_STATUS_CHANGED"
  | "EVENT_COMPLETED_FINALIZED"
  | "APPROVAL_REQUEST_CREATED"
  | "APPROVAL_REQUEST_REVIEWED"
  | "ATTENDANCE_RECORDED"
  | "ATTENDANCE_CORRECTED"
  | "DUPLICATE_ATTEMPT"
  | "RFID_CARD_REGISTERED"
  | "RFID_CARD_REPLACED"
  | "RFID_CARD_REVOKED"
  | "DEVICE_SAVED"
  | "BIOMETRIC_CONSENT_RECORDED"
  | "BIOMETRIC_ACCESS"
  | "BIOMETRIC_REVOKED"
  | "SYNC_FLUSHED"
  | "EXPORT_GENERATED"
  | "CONFIG_CHANGED";

export interface PresensiAuditLog {
  id: string;
  action: PresensiAuditAction;
  actorUsername: string;
  actorRole: string;
  actorScope: string;
  targetId: string;
  summary: string;
  details?: Record<string, unknown>;
  createdAt: string;
}

export interface BiometricPrivacyRecord {
  generusId: string;
  consentGiven: boolean;
  consentPurpose: string;
  consentedBy: string; // participant or guardian name
  recordedBy: string;
  consentedAt: string;
  retentionUntil: string; // ISO date
  status: "ACTIVE" | "REVOKED" | "EXPIRED";
  revokedAt?: string;
  revokedReason?: string;
}

export interface PresensiSystemConfig {
  faceRecognitionGlobalApproved: boolean;
  faceConfidenceThreshold: number; // e.g. 0.58 (cosine / distance-calibrated score)
  faceRequireLiveness: boolean;
  biometricRetentionDays: number; // default 365
  allowOfflineQueue: boolean;
}

export type AttendanceSessionStatus = "PREPARATION" | "ACTIVE" | "PAUSED" | "ENDED";

export interface AttendanceSessionRecord {
  id: string;
  kegiatanId: string;
  activityTypeId?: string;
  namaKegiatanSnapshot?: string;
  tanggalKegiatan?: string; // YYYY-MM-DD (WIB)
  tanggalSelesai?: string; // YYYY-MM-DD (WIB)
  jamMulai?: string; // HH:mm
  jamSelesai?: string; // HH:mm
  isOvernight?: boolean;
  cakupan: EventScope;
  desaId?: string;
  kelompokId?: string;
  method: AttendanceMethod;
  status: AttendanceSessionStatus;
  deviceId?: string;
  deviceLabel: string;
  startedBy: string;
  startedAt: string;
  actualStartedAt?: string;
  pausedAt?: string;
  endedAt?: string;
  actualEndedAt?: string;
  endedBy?: string;
  unrecognizedCount: number;
  lastHeartbeatAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface PresensiUnifiedStore {
  activityTypes: MasterActivityType[];
  events: AttendanceEvent[];
  sessions?: AttendanceSessionRecord[];
  approvalRequests: ActivityApprovalRequest[];
  transactions: AttendanceTransaction[];
  corrections: AttendanceCorrectionRecord[];
  devices: AttendanceDevice[];
  rfidCards: RfidCardRecord[];
  rfidScanLogs: RfidScanLog[];
  auditLogs: PresensiAuditLog[];
  biometricPrivacy: BiometricPrivacyRecord[];
  config: PresensiSystemConfig;
  lastSyncedAt?: string;
}

export type ReportPeriodType = "HARIAN" | "MINGGUAN" | "BULANAN" | "TAHUNAN" | "KUSTOM";

export interface PresensiDashboardFilter {
  periodType: ReportPeriodType;
  startDate: string;
  endDate: string;
  eventId?: string;
  activityTypeId?: string;
  desaName?: string;
  kelompokName?: string;
  status?: AttendanceStatus | "ALL";
  method?: AttendanceMethod | "ALL";
  petugas?: string;
  participantId?: string;
}

export interface AttendanceSummaryStats {
  totalTarget: number;
  hadir: number;
  terlambat: number;
  izin: number;
  sakit: number;
  alpa: number;
  belumPresensi: number;
  persentaseKehadiran: number; // (hadir + terlambat) / totalTarget * 100
  byMethod: Record<AttendanceMethod, number>;
}
