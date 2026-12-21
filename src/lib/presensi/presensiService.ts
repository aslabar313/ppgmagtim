// ============================================================================
// UNIFIED MULTI-METHOD PPG ATTENDANCE SERVICE
// Single source of truth for Activity Master, Events, Manual/RFID/Face
// Attendance Recording, Anti-Duplication, Corrections, Devices, & Audit Trail.
// Consumes existing Jamaah/Generus database (no separate participant DB).
// ============================================================================

import { getPresensi, savePresensi, type Presensi as LegacyPresensi } from "../mockData";
import { normalizeRfidUid, type CardFrequencyBand, type RfidReaderType } from "../rfid/uidNormalizer";
import { loadData, saveData } from "../mockDataHelper";
import { getJakartaDateParts, getJakartaTodayIso } from "../jamaah/ageAndPeriod";
import {
  enrichJamaahList,
  getJamaahStore,
  normalizeDesaNameStr,
  normalizeGroupName,
} from "../jamaah/jamaahService";
import type { JamaahEnriched } from "../jamaah/types";
import {
  canActorAccessDesa,
  canActorAccessEvent,
  canActorAccessKelompok,
  canActorManageEvent,
  canActorOperateEventAttendance,
  isDaerahLevelActor,
  isSuperadminAldi,
  type PresensiActor,
} from "./rbac";
import {
  ATTENDANCE_METHOD_PRESET_MAP,
  normalizeEventStatus,
  type ActivityApprovalRequest,
  type AttendanceCorrectionRecord,
  type AttendanceDevice,
  type AttendanceEvent,
  type AttendanceMethod,
  type AttendanceMethodPreset,
  type AttendanceSessionRecord,
  type AttendanceSessionStatus,
  type AttendanceStatus,
  type AttendanceSummaryStats,
  type AttendanceTransaction,
  type DeviceKind,
  type EventScope,
  type EventStatus,
  type MasterActivityType,
  type PresensiAuditAction,
  type PresensiAuditLog,
  type PresensiDashboardFilter,
  type PresensiSystemConfig,
  type PresensiUnifiedStore,
  type RfidCardRecord,
  type RfidScanLog,
  type RfidScanResultStatus,
} from "./types";

const KEY_PRESENSI_STORE = "sim_tpq_presensi_unified_v2";

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function getCurrentHHmm(): string {
  const parts = getJakartaDateParts(new Date());
  return `${parts.hour}:${parts.minute}`;
}

function toMinutes(hhmm?: string): number | null {
  if (!hhmm || !/^\d{1,2}:\d{2}$/.test(hhmm.trim())) return null;
  const [h, m] = hhmm.trim().split(":").map(Number);
  return h * 60 + m;
}

export function formatDateDDMMYYYY(isoYmd?: string): string {
  if (!isoYmd) return "-";
  const clean = isoYmd.trim().slice(0, 10);
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return clean;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

export function addDaysIso(isoYmd: string, days: number): string {
  const m = isoYmd.trim().slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return isoYmd;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function validateScheduleDateAndTime(input: {
  tanggal?: string;
  jamMulai?: string;
  jamSelesai?: string;
  allowOvernight?: boolean;
}): {
  ok: boolean;
  tanggal?: string;
  tanggalSelesai?: string;
  jamMulai?: string;
  jamSelesai?: string;
  isOvernight?: boolean;
  error?: string;
} {
  const tanggal = (input.tanggal || "").trim().slice(0, 10);
  const jamMulai = (input.jamMulai || "").trim();
  const jamSelesai = (input.jamSelesai || "").trim();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggal)) {
    return { ok: false, error: "Tanggal kegiatan wajib diisi dengan format kalender yang valid." };
  }
  const [y, mo, d] = tanggal.split("-").map(Number);
  const parsedDate = new Date(Date.UTC(y, mo - 1, d));
  if (
    parsedDate.getUTCFullYear() !== y ||
    parsedDate.getUTCMonth() !== mo - 1 ||
    parsedDate.getUTCDate() !== d
  ) {
    return { ok: false, error: "Tanggal kegiatan tidak valid." };
  }

  const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!jamMulai || !timeRegex.test(jamMulai)) {
    return { ok: false, error: "Jam Mulai wajib diisi dalam format 24 jam (HH:MM)." };
  }
  if (!jamSelesai || !timeRegex.test(jamSelesai)) {
    return { ok: false, error: "Jam Selesai wajib diisi dalam format 24 jam (HH:MM)." };
  }

  const startMin = toMinutes(jamMulai)!;
  const endMin = toMinutes(jamSelesai)!;
  if (endMin === startMin) {
    return { ok: false, error: "Jam selesai tidak boleh sama dengan jam mulai." };
  }

  if (endMin < startMin) {
    if (!input.allowOvernight) {
      return {
        ok: false,
        error:
          "Jam selesai harus lebih besar dari jam mulai pada hari yang sama, atau aktifkan opsi melewati tengah malam.",
      };
    }
    return {
      ok: true,
      tanggal,
      tanggalSelesai: addDaysIso(tanggal, 1),
      jamMulai,
      jamSelesai,
      isOvernight: true,
    };
  }

  return {
    ok: true,
    tanggal,
    tanggalSelesai: tanggal,
    jamMulai,
    jamSelesai,
    isOvernight: false,
  };
}

function makeCatalogItem(
  id: string,
  kode: string,
  nama: string,
  tingkatOrganisasi: EventScope,
  kategori: MasterActivityType["kategori"],
  urutan: number,
  defaultToleransiMenit = 15,
  options?: {
    allowedScopes?: EventScope[];
    isAdditional?: boolean;
    deskripsi?: string;
  },
): MasterActivityType {
  const allowedScopes =
    options?.allowedScopes && options.allowedScopes.length > 0
      ? options.allowedScopes
      : [tingkatOrganisasi];
  return {
    id,
    kode,
    nama,
    tingkatOrganisasi,
    allowedScopes,
    isAdditional: Boolean(options?.isAdditional),
    isDeleted: false,
    kategori,
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "RFID", "FACE_RECOGNITION"],
    defaultToleransiMenit,
    urutan,
    requiresSpecialApproval: false,
    isActive: true,
    deskripsi: options?.deskripsi,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

export const DEFAULT_ACTIVITY_TYPES: MasterActivityType[] = [
  // 1. KEGIATAN UTAMA KELOMPOK (7 item resmi)
  makeCatalogItem("cat-klp-01", "KLP-SAMBUNG-KLP", "Sambung Kelompok", "KELOMPOK", "ORGANISASI", 1, 15),
  makeCatalogItem("cat-klp-07", "KLP-PGJ-CABERAWIT", "Pengajian Caberawit", "KELOMPOK", "PENGAJIAN", 2, 15),
  makeCatalogItem("cat-klp-08", "KLP-PGJ-MUDAMUDI", "Pengajian Muda-Mudi", "KELOMPOK", "PENGAJIAN", 3, 15),
  makeCatalogItem("cat-klp-11", "KLP-SAMBUNG-CABERAWIT", "Sambung Caberawit", "KELOMPOK", "ORGANISASI", 4, 15),
  makeCatalogItem("cat-klp-12", "KLP-SAMBUNG-MUDAMUDI", "Sambung Muda-Mudi", "KELOMPOK", "ORGANISASI", 5, 15),
  makeCatalogItem("cat-klp-03", "KLP-SAMBUNG-TEKS", "Sambung Teks Kelompok", "KELOMPOK", "PENGAJIAN", 6, 15),
  makeCatalogItem("cat-klp-02", "KLP-MUSY-KLP", "Musyawarah Kelompok", "KELOMPOK", "ORGANISASI", 7, 15),

  // 1B. KEGIATAN TAMBAHAN KELOMPOK (tetap aktif di sub-daftar Kegiatan Lainnya)
  makeCatalogItem("cat-klp-04", "KLP-MUSY-MTMS", "Musyawarah MTMS", "KELOMPOK", "ORGANISASI", 10, 15, { isAdditional: true }),
  makeCatalogItem("cat-klp-05", "KLP-MUSY-5UNSUR", "Musyawarah Lima Unsur", "KELOMPOK", "ORGANISASI", 11, 15, { isAdditional: true }),
  makeCatalogItem("cat-klp-06", "KLP-MUSY-GURU", "Musyawarah dengan Guru", "KELOMPOK", "ORGANISASI", 12, 15, { isAdditional: true }),
  makeCatalogItem("cat-klp-09", "KLP-PGJ-KEMANDIRIAN", "Pengajian Kemandirian", "KELOMPOK", "PENGAJIAN", 13, 15, { isAdditional: true }),
  makeCatalogItem("cat-klp-10", "KLP-PGJ-IBU", "Pengajian Ibu-Ibu", "KELOMPOK", "PENGAJIAN", 14, 15, { isAdditional: true }),

  // 2. KEGIATAN UTAMA DESA (3 item resmi)
  makeCatalogItem("cat-desa-01", "DSA-PGJ-UMUM", "Pengajian Umum Desa", "DESA", "PENGAJIAN", 1, 20),
  makeCatalogItem("cat-desa-03", "DSA-PGJ-MUDAMUDI", "Pengajian Muda-Mudi Desa", "DESA", "PENGAJIAN", 2, 20),
  makeCatalogItem("cat-desa-02", "DSA-PGJ-IBU", "Pengajian Ibu-Ibu Desa", "DESA", "PENGAJIAN", 3, 20),

  // 2B. KEGIATAN TAMBAHAN DESA (tetap aktif di sub-daftar Kegiatan Lainnya)
  makeCatalogItem("cat-desa-04", "DSA-PGJ-4S", "Pengajian 4S Desa", "DESA", "PENGAJIAN", 10, 20, { isAdditional: true }),
  makeCatalogItem("cat-desa-05", "DSA-MUSY-PPG", "Musyawarah PPG", "DESA", "ORGANISASI", 11, 15, { isAdditional: true }),
  makeCatalogItem("cat-desa-06", "DSA-MUSY-DESA", "Musyawarah Desa", "DESA", "ORGANISASI", 12, 15, { isAdditional: true }),
  makeCatalogItem("cat-desa-07", "DSA-PGJ-MPS", "Pengajian MPS Desa", "DESA", "PENGAJIAN", 13, 20, { isAdditional: true }),

  // 3. KEGIATAN UTAMA DAERAH (5 item resmi)
  makeCatalogItem("cat-drh-01", "DRH-PGJ-UMUM", "Pengajian Umum Daerah", "DAERAH", "PENGAJIAN", 1, 30),
  makeCatalogItem("cat-drh-06", "DRH-PGJ-MM", "Pengajian Muda-Mudi Daerah", "DAERAH", "PENGAJIAN", 2, 30),
  makeCatalogItem("cat-drh-05", "DRH-PGJ-PRAREMAJA", "Pengajian Pra-Remaja", "DAERAH", "PENGAJIAN", 3, 30),
  makeCatalogItem("cat-drh-08", "DRH-PGJ-REMAJA", "Pengajian Remaja", "DAERAH", "PENGAJIAN", 4, 30),
  makeCatalogItem("cat-drh-09", "DRH-PGJ-USIANIKAH", "Pengajian Usia Nikah", "DAERAH", "PENGAJIAN", 5, 30),

  // 3B. KEGIATAN TAMBAHAN DAERAH (tetap aktif di sub-daftar Kegiatan Lainnya)
  makeCatalogItem("cat-drh-02", "DRH-PGJ-4S", "Pengajian 4S Daerah", "DAERAH", "PENGAJIAN", 10, 30, { isAdditional: true }),
  makeCatalogItem("cat-drh-03", "DRH-PGJ-IBU", "Pengajian Ibu-Ibu Daerah", "DAERAH", "PENGAJIAN", 11, 30, { isAdditional: true }),
  makeCatalogItem("cat-drh-04", "DRH-PGJ-MTMS", "Pengajian MTMS Daerah", "DAERAH", "PENGAJIAN", 12, 30, { isAdditional: true }),
  makeCatalogItem("cat-drh-07", "DRH-PGJ-KMM", "Pengajian KMM Daerah", "DAERAH", "PENGAJIAN", 13, 30, { isAdditional: true }),

  // 4. KEGIATAN LAINNYA DISETUJUI SUPERADMIN ALDI (Multi-cakupan)
  makeCatalogItem(
    "cat-add-asrama-bukhori",
    "ADD-PGJ-ASRAMA-BUKHORI",
    "Pengajian Asrama Bukhori",
    "KELOMPOK",
    "PENGAJIAN",
    20,
    15,
    {
      allowedScopes: ["KELOMPOK", "DESA", "DAERAH"],
      isAdditional: true,
      deskripsi: "Kegiatan khusus Asrama / Pengajian Kitab Bukhori (Kelompok, Desa, dan Daerah).",
    },
  ),
];

const DEFAULT_CONFIG: PresensiSystemConfig = {
  faceRecognitionGlobalApproved: true, // Enabled for routine activities; Superadmin retains global policy toggle
  faceConfidenceThreshold: 0.58,
  faceRequireLiveness: true,
  biometricRetentionDays: 365,
  allowOfflineQueue: true,
};

function buildInitialDevices(): AttendanceDevice[] {
  const now = nowIso();
  return [
    {
      id: "dev-rfid-usb-01",
      deviceCode: "RFID-USB-01",
      namaPerangkat: "Reader USB Meja Presensi",
      jenisPerangkat: "RFID_USB",
      lokasi: "Sekretariat / Masjid Kelompok",
      cakupan: "DAERAH",
      isActive: true,
      ownerUsername: "admin",
      lastSeenAt: now,
      connectivityStatus: "ONLINE",
      notes: "USB HID Keyboard Emulation / WebHID Reader",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "dev-rfid-gw-01",
      deviceCode: "RFID-GW-MAGTIM-01",
      namaPerangkat: "Gateway RFID IoT ESP32/NodeMCU",
      jenisPerangkat: "RFID_GATEWAY",
      lokasi: "Pintu Utama Masjid Daerah Magetan Timur",
      cakupan: "DAERAH",
      isActive: true,
      ownerUsername: "admin",
      lastSeenAt: now,
      connectivityStatus: "IDLE",
      notes: "Terhubung via HTTPS POST /api/rfid-scan dengan autentikasi perangkat",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "dev-web-nfc-android",
      deviceCode: "WEB-NFC-ANDROID",
      namaPerangkat: "NFC Perangkat Petugas (Android Chrome)",
      jenisPerangkat: "WEB_NFC",
      lokasi: "Perangkat HP Android Admin/Petugas",
      cakupan: "DAERAH",
      isActive: true,
      ownerUsername: "admin",
      lastSeenAt: now,
      connectivityStatus: "ONLINE",
      notes: "Web NFC Android Chrome (13.56 MHz MIFARE/NTAG)",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "dev-cam-local-01",
      deviceCode: "CAM-WEB-01",
      namaPerangkat: "Kamera Perangkat Petugas (Staging)",
      jenisPerangkat: "CAMERA_LOCAL",
      lokasi: "Perangkat Petugas Lapangan",
      cakupan: "DAERAH",
      isActive: true,
      ownerUsername: "admin",
      lastSeenAt: now,
      connectivityStatus: "IDLE",
      notes: "Khusus uji coba terbatas Face Recognition",
      createdAt: now,
      updatedAt: now,
    },
  ];
}

function buildInitialEventsAndBackfill(): {
  events: AttendanceEvent[];
  transactions: AttendanceTransaction[];
  rfidCards: RfidCardRecord[];
} {
  const jamaahStore = getJamaahStore();
  const today = getJakartaTodayIso();
  const now = nowIso();
  const firstKelompok = jamaahStore.kelompoks[0];
  const firstDesa = firstKelompok
    ? jamaahStore.desas.find((d) => d.id === firstKelompok.desaId)
    : jamaahStore.desas[0];

  const defaultEvents: AttendanceEvent[] = [
    {
      id: `evt-${today}-klp-1`,
      namaKegiatan: "Pengajian Caberawit",
      activityTypeId: "cat-klp-07",
      jenisKegiatanNama: "Pengajian Caberawit",
      catalogSnapshotNama: "Pengajian Caberawit",
      kategori: "PENGAJIAN",
      deskripsi: "Pengajian rutin generus tingkat kelompok",
      tanggal: today,
      waktuMulai: "16:00",
      waktuSelesai: "17:30",
      toleransiMenit: 15,
      lokasi: firstKelompok ? `Masjid ${firstKelompok.namaKelompok}` : "Masjid Kelompok",
      cakupan: "KELOMPOK",
      desaId: firstDesa?.id,
      desaName: firstDesa?.nama,
      kelompokId: firstKelompok?.id,
      kelompokName: firstKelompok?.namaKelompok,
      penyelenggara: firstKelompok?.namaKelompok || "Pengurus Kelompok",
      penanggungJawab: "Pengurus Kelompok",
      petugasUsernames: ["admin", "daerah"],
      sasaranKategori: ["Caberawit", "Pra Remaja", "Muda-mudi"],
      methodPreset: "ALL_METHODS",
      enabledMethods: ["MANUAL", "RFID", "FACE_RECOGNITION"],
      faceRecognitionApproved: true,
      allowedDeviceIds: ["dev-rfid-usb-01", "dev-rfid-gw-01", "dev-cam-local-01"],
      status: "ACTIVE",
      requiresApproval: false,
      approvalStatus: "NOT_REQUIRED",
      createdBy: "system",
      updatedBy: "system",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: `evt-${today}-daerah-1`,
      namaKegiatan: "Pengajian Umum Daerah",
      activityTypeId: "cat-drh-01",
      jenisKegiatanNama: "Pengajian Umum Daerah",
      catalogSnapshotNama: "Pengajian Umum Daerah",
      kategori: "PENGAJIAN",
      deskripsi: "Pengajian gabungan seluruh desa di Daerah Magetan Timur",
      tanggal: today,
      waktuMulai: "19:30",
      waktuSelesai: "21:30",
      toleransiMenit: 30,
      lokasi: "Masjid Agung Magetan Timur",
      cakupan: "DAERAH",
      penyelenggara: "PPG Daerah Magetan Timur",
      penanggungJawab: "Admin Daerah",
      petugasUsernames: ["admin", "daerah"],
      sasaranKategori: ["Caberawit", "Pra Remaja", "Muda-mudi", "Usia Nikah", "Jama'ah Dewasa"],
      methodPreset: "ALL_METHODS",
      enabledMethods: ["MANUAL", "RFID", "FACE_RECOGNITION"],
      faceRecognitionApproved: true,
      allowedDeviceIds: ["dev-rfid-usb-01", "dev-rfid-gw-01", "dev-cam-local-01"],
      status: "READY",
      requiresApproval: false,
      approvalStatus: "NOT_REQUIRED",
      createdBy: "system",
      updatedBy: "system",
      createdAt: now,
      updatedAt: now,
    },
  ];

  // Hydrate RFID cards from existing generus records that already carry an explicit rfidUid
  const rfidCards: RfidCardRecord[] = [];
  const seenUids = new Set<string>();
  jamaahStore.jamaah.forEach((j) => {
    const uid = (j.rfidUid || "").trim();
    if (!uid || seenUids.has(uid)) return;
    seenUids.add(uid);
    rfidCards.push({
      id: `card-${j.id}`,
      cardUid: uid,
      generusId: j.id,
      status: "ACTIVE",
      issuedAt: j.createdAt || now,
      registeredBy: "system-seed",
      notes: "Sinkronisasi kartu awal dari master generus",
    });
  });

  // Backfill legacy presensi rows into unified transactions without creating duplicate participant DB
  const legacyList = getPresensi() || [];
  const enrichedList = enrichJamaahList(
    jamaahStore.jamaah,
    jamaahStore.kelompoks,
    jamaahStore.desas,
  );
  const jamaahById = new Map(enrichedList.map((j) => [j.id, j]));
  const desaById = new Map(jamaahStore.desas.map((d) => [d.id, d]));
  const klpByName = new Map(jamaahStore.kelompoks.map((k) => [k.namaKelompok.toLowerCase(), k]));

  const transactions: AttendanceTransaction[] = [];
  const seenKeys = new Set<string>();
  legacyList.forEach((row) => {
    const j = jamaahById.get(row.generusId);
    const klp = klpByName.get(normalizeGroupName(row.namaKelompok).toLowerCase());
    const desa = klp ? desaById.get(klp.desaId) : undefined;
    const eventId = `evt-legacy-${row.tanggal}-${(row.jenisPengajian || "umum").toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

    if (!defaultEvents.some((e) => e.id === eventId)) {
      defaultEvents.push({
        id: eventId,
        namaKegiatan: row.jenisPengajian || "Pengajian Kelompok",
        activityTypeId: "act-pengajian-kelompok",
        jenisKegiatanNama: row.jenisPengajian || "Pengajian kelompok",
        kategori: "PENGAJIAN",
        deskripsi: "Sesi presensi tersinkron dari log historis",
        tanggal: row.tanggal,
        waktuMulai: "16:00",
        waktuSelesai: "17:30",
        toleransiMenit: 10,
        lokasi: klp?.namaKelompok || row.namaKelompok || "Kelompok",
        cakupan: "KELOMPOK",
        desaId: desa?.id,
        desaName: desa?.nama,
        kelompokId: klp?.id,
        kelompokName: klp?.namaKelompok || row.namaKelompok,
        penyelenggara: klp?.namaKelompok || row.namaKelompok,
        penanggungJawab: "Pengurus Kelompok",
        petugasUsernames: ["admin"],
        sasaranKategori: ["Caberawit", "Pra Remaja", "Muda-mudi", "Usia Nikah", "Jama'ah Dewasa"],
        methodPreset: "MANUAL_RFID",
        enabledMethods: ["MANUAL", "RFID"],
        faceRecognitionApproved: false,
        allowedDeviceIds: ["dev-rfid-usb-01"],
        status: "COMPLETED",
        createdBy: "legacy-sync",
        updatedBy: "legacy-sync",
        createdAt: now,
        updatedAt: now,
      });
    }

    const idempotencyKey = `${eventId}::${row.generusId}`;
    if (seenKeys.has(idempotencyKey)) return;
    seenKeys.add(idempotencyKey);

    const isLate = Boolean(
      row.statusKehadiran === "Hadir" &&
      row.keterangan &&
      row.keterangan.toLowerCase().includes("terlambat"),
    );
    const lateMatch = row.keterangan?.match(/(\d+)\s*menit/i);
    const menitTerlambat = isLate ? Number(lateMatch?.[1] || 1) : 0;

    const status: AttendanceStatus = isLate
      ? "TERLAMBAT"
      : row.statusKehadiran === "Hadir"
        ? "HADIR"
        : row.statusKehadiran === "Izin"
          ? "IZIN"
          : row.statusKehadiran === "Sakit"
            ? "SAKIT"
            : "ALPA";

    const method: AttendanceMethod = row.id.includes("rfid")
      ? "RFID"
      : row.keterangan?.toLowerCase().includes("wajah") ||
          row.keterangan?.toLowerCase().includes("face")
        ? "FACE_RECOGNITION"
        : "MANUAL";

    transactions.push({
      id: row.id,
      eventId,
      participantId: row.generusId,
      participantName: j?.namaLengkap || row.namaLengkap,
      participantNis: j?.nisInternal || "-",
      kelompokIdAtTime: klp?.id || j?.kelompokId || "",
      namaKelompokAtTime: klp?.namaKelompok || row.namaKelompok,
      desaIdAtTime: desa?.id || j?.desaId || "",
      namaDesaAtTime: desa?.nama || "",
      kategoriUsiaAtTime: j?.kategoriUsia || "Caberawit",
      tanggal: row.tanggal,
      statusKehadiran: status,
      attendanceMethod: method,
      transactionTime: `${row.tanggal}T${row.waktuTap || "16:00"}:00.000Z`,
      waktuTap: row.waktuTap,
      isTerlambat: isLate,
      menitTerlambat,
      petugasUserId: "legacy-sync",
      syncStatus: "LOCAL_ONLY",
      idempotencyKey,
      keterangan: row.keterangan || "",
      createdAt: now,
      updatedAt: now,
    });
  });

  return { events: defaultEvents, transactions, rfidCards };
}

function buildInitialStore(): PresensiUnifiedStore {
  const { events, transactions, rfidCards } = buildInitialEventsAndBackfill();
  return {
    activityTypes: DEFAULT_ACTIVITY_TYPES,
    events,
    approvalRequests: [],
    transactions,
    corrections: [],
    devices: buildInitialDevices(),
    rfidCards,
    rfidScanLogs: [],
    auditLogs: [],
    biometricPrivacy: [],
    config: DEFAULT_CONFIG,
  };
}

function hydrateCatalogAndEvents(store: PresensiUnifiedStore): PresensiUnifiedStore {
  const referencedIds = new Set((store.events || []).map((e) => e.activityTypeId));
  const byId = new Map<string, MasterActivityType>();

  // Ensure all 24 official catalog items exist with proper tingkatOrganisasi & urutan
  DEFAULT_ACTIVITY_TYPES.forEach((def) => byId.set(def.id, { ...def }));

  (store.activityTypes || []).forEach((item) => {
    if (byId.has(item.id)) {
      const def = byId.get(item.id)!;
      const hasCustomUserEdit = Boolean(item.updatedAt && item.updatedAt > "2026-01-01T00:00:00.000Z");
      const allowedScopes =
        hasCustomUserEdit && Array.isArray(item.allowedScopes) && item.allowedScopes.length > 0
          ? item.allowedScopes
          : def.allowedScopes;
      byId.set(item.id, {
        ...def,
        ...item,
        nama: hasCustomUserEdit ? item.nama : def.nama,
        tingkatOrganisasi: hasCustomUserEdit ? item.tingkatOrganisasi || def.tingkatOrganisasi : def.tingkatOrganisasi,
        allowedScopes,
        isAdditional:
          hasCustomUserEdit && typeof item.isAdditional === "boolean"
            ? item.isAdditional
            : def.isAdditional,
        isDeleted: Boolean(item.isDeleted),
        urutan: hasCustomUserEdit ? (item.urutan ?? def.urutan) : def.urutan,
        requiresSpecialApproval: Boolean(item.requiresSpecialApproval),
      });
    } else if (item.tingkatOrganisasi) {
      const allowedScopes =
        Array.isArray(item.allowedScopes) && item.allowedScopes.length > 0
          ? item.allowedScopes
          : [item.tingkatOrganisasi];
      byId.set(item.id, {
        ...item,
        allowedScopes,
        isAdditional: typeof item.isAdditional === "boolean" ? item.isAdditional : true,
        isDeleted: Boolean(item.isDeleted),
        urutan: item.urutan ?? 99,
        requiresSpecialApproval: Boolean(item.requiresSpecialApproval),
      });
    } else if (referencedIds.has(item.id)) {
      // Preserve legacy referenced activity types as inactive so historical snapshots remain intact
      const inferredScope: EventScope = item.nama.toLowerCase().includes("daerah")
        ? "DAERAH"
        : item.nama.toLowerCase().includes("desa")
          ? "DESA"
          : "KELOMPOK";
      byId.set(item.id, {
        ...item,
        tingkatOrganisasi: inferredScope,
        allowedScopes: [inferredScope],
        isAdditional: true,
        isDeleted: Boolean(item.isDeleted),
        urutan: 999,
        requiresSpecialApproval: false,
        isActive: false,
      });
    }
  });

  const normalizedEvents = (store.events || []).map((evt) => ({
    ...evt,
    status: normalizeEventStatus(evt.status),
    catalogSnapshotNama: evt.catalogSnapshotNama || evt.jenisKegiatanNama || evt.namaKegiatan,
    approvalStatus: evt.approvalStatus || "NOT_REQUIRED",
    requiresApproval: Boolean(evt.requiresApproval),
  }));

  return {
    ...store,
    activityTypes: Array.from(byId.values()),
    events: normalizedEvents,
    approvalRequests: Array.isArray(store.approvalRequests) ? store.approvalRequests : [],
    config: {
      ...DEFAULT_CONFIG,
      ...(store.config || {}),
    },
  };
}

export function getPresensiStore(): PresensiUnifiedStore {
  const existing = loadData<PresensiUnifiedStore | null>(KEY_PRESENSI_STORE, null);
  if (existing && Array.isArray(existing.activityTypes) && existing.activityTypes.length > 0) {
    const needsMigration =
      !Array.isArray(existing.approvalRequests) ||
      !existing.activityTypes.some((a) => a.id === "cat-klp-01" && a.tingkatOrganisasi === "KELOMPOK") ||
      !existing.activityTypes.some((a) => a.id === "cat-add-asrama-bukhori") ||
      !existing.activityTypes.some((a) => a.id === "cat-klp-11") ||
      !existing.activityTypes.some((a) => Array.isArray(a.allowedScopes));
    if (needsMigration) {
      const migrated = hydrateCatalogAndEvents(existing);
      saveData(KEY_PRESENSI_STORE, migrated);
      return migrated;
    }
    return existing;
  }
  const initial = buildInitialStore();
  saveData(KEY_PRESENSI_STORE, initial);
  return initial;
}

export function savePresensiStore(store: PresensiUnifiedStore): void {
  saveData(KEY_PRESENSI_STORE, store);
  syncLegacyPresensiMirror(store);
}

function mergeByKey<T>(
  localItems: T[],
  remoteItems: T[] | undefined,
  getKey: (item: T) => string,
  getUpdatedAt: (item: T) => string,
): T[] {
  if (!Array.isArray(remoteItems) || remoteItems.length === 0) return localItems;
  const map = new Map<string, T>();
  localItems.forEach((it) => map.set(getKey(it), it));
  remoteItems.forEach((rem) => {
    const k = getKey(rem);
    const cur = map.get(k);
    if (!cur) {
      map.set(k, rem);
      return;
    }
    const curTs = Date.parse(getUpdatedAt(cur) || "") || 0;
    const remTs = Date.parse(getUpdatedAt(rem) || "") || 0;
    if (remTs > curTs) {
      map.set(k, rem);
    }
  });
  return Array.from(map.values());
}

export function mergeRemotePresensiStore(
  remote: Partial<PresensiUnifiedStore> | null | undefined,
): PresensiUnifiedStore {
  const local = getPresensiStore();
  if (!remote || typeof remote !== "object") return local;

  const mergedTransactions = mergeByKey(
    local.transactions,
    remote.transactions,
    (t) => t.idempotencyKey || t.id,
    (t) => t.updatedAt || t.createdAt,
  ).map((t) => {
    const localMatch = local.transactions.find(
      (lt) => (lt.idempotencyKey || lt.id) === (t.idempotencyKey || t.id),
    );
    if (localMatch && localMatch.syncStatus === "PENDING_SYNC" && t.syncStatus !== "SYNCED") {
      return localMatch;
    }
    return t;
  });

  const merged: PresensiUnifiedStore = {
    activityTypes: mergeByKey(
      local.activityTypes,
      remote.activityTypes,
      (a) => a.id,
      (a) => a.updatedAt || a.createdAt,
    ),
    events: mergeByKey(
      local.events,
      remote.events,
      (e) => e.id,
      (e) => e.updatedAt || e.createdAt,
    ),
    sessions: mergeByKey(
      local.sessions || [],
      remote.sessions,
      (s) => s.id,
      (s) => s.updatedAt || s.startedAt,
    ),
    approvalRequests: mergeByKey(
      local.approvalRequests || [],
      remote.approvalRequests,
      (r) => r.id,
      (r) => r.updatedAt || r.createdAt,
    ),
    transactions: mergedTransactions,
    corrections: mergeByKey(
      local.corrections,
      remote.corrections,
      (c) => c.id,
      (c) => c.changedAt,
    ),
    devices: mergeByKey(
      local.devices,
      remote.devices,
      (d) => d.id,
      (d) => d.updatedAt || d.createdAt,
    ),
    rfidCards: mergeByKey(
      local.rfidCards,
      remote.rfidCards,
      (c) => c.id,
      (c) => c.revokedAt || c.issuedAt,
    ),
    rfidScanLogs: mergeByKey(
      local.rfidScanLogs,
      remote.rfidScanLogs,
      (l) => l.id,
      (l) => l.scannedAt,
    ).slice(0, 500),
    auditLogs: mergeByKey(
      local.auditLogs,
      remote.auditLogs,
      (a) => a.id,
      (a) => a.createdAt,
    ).slice(0, 500),
    biometricPrivacy: mergeByKey(
      local.biometricPrivacy,
      remote.biometricPrivacy,
      (b) => b.generusId,
      (b) => b.revokedAt || b.consentedAt,
    ),
    config: remote.config ? { ...local.config, ...remote.config } : local.config,
    lastSyncedAt: remote.lastSyncedAt || local.lastSyncedAt,
  };

  const hydrated = hydrateCatalogAndEvents(merged);
  savePresensiStore(hydrated);
  return hydrated;
}

export function resetPresensiStoreForTests(): PresensiUnifiedStore {
  const initial = buildInitialStore();
  savePresensiStore(initial);
  return initial;
}

function syncLegacyPresensiMirror(store: PresensiUnifiedStore): void {
  const eventMap = new Map(store.events.map((e) => [e.id, e]));
  const legacy: LegacyPresensi[] = store.transactions
    .filter((t) => t.statusKehadiran !== "BELUM_ADA_KETERANGAN")
    .map((t) => {
      const evt = eventMap.get(t.eventId);
      const legacyStatus: LegacyPresensi["statusKehadiran"] =
        t.statusKehadiran === "HADIR" || t.statusKehadiran === "TERLAMBAT"
          ? "Hadir"
          : t.statusKehadiran === "IZIN"
            ? "Izin"
            : t.statusKehadiran === "SAKIT"
              ? "Sakit"
              : "Alfa";
      return {
        id: t.id,
        generusId: t.participantId,
        namaLengkap: t.participantName,
        namaKelompok: t.namaKelompokAtTime,
        tanggal: t.tanggal,
        statusKehadiran: legacyStatus,
        jenisPengajian: evt?.namaKegiatan || evt?.jenisKegiatanNama || "Pengajian Kelompok",
        waktuTap: t.waktuTap,
        keterangan:
          t.statusKehadiran === "TERLAMBAT"
            ? `Terlambat ${t.menitTerlambat} menit (${t.attendanceMethod})`
            : t.keterangan
              ? t.keterangan.includes(t.attendanceMethod)
                ? t.keterangan
                : `${t.keterangan} (${t.attendanceMethod})`
              : t.attendanceMethod,
      };
    });
  savePresensi(legacy);
}

function appendAudit(
  store: PresensiUnifiedStore,
  actor: PresensiActor,
  action: PresensiAuditAction,
  targetId: string,
  summary: string,
  details?: Record<string, unknown>,
): void {
  const entry: PresensiAuditLog = {
    id: makeId("paudit"),
    action,
    actorUsername: actor.username,
    actorRole: actor.rawRole,
    actorScope: actor.scopeLabel,
    targetId,
    summary,
    details,
    createdAt: nowIso(),
  };
  store.auditLogs = [entry, ...store.auditLogs].slice(0, 500);
}

// ============================================================================
// 1. MASTER JENIS KEGIATAN
// ============================================================================

export function getActivityTypeAllowedScopes(activity: MasterActivityType): EventScope[] {
  if (Array.isArray(activity.allowedScopes) && activity.allowedScopes.length > 0) {
    return activity.allowedScopes;
  }
  return [activity.tingkatOrganisasi || "KELOMPOK"];
}

export function listActivityTypes(
  options?:
    | boolean
    | { includeInactive?: boolean; includeDeleted?: boolean; tingkatOrganisasi?: EventScope },
): MasterActivityType[] {
  const store = getPresensiStore();
  const includeInactive =
    typeof options === "boolean" ? options : Boolean(options?.includeInactive);
  const includeDeleted =
    typeof options === "object" ? Boolean(options?.includeDeleted) : false;
  const tingkat = typeof options === "object" ? options?.tingkatOrganisasi : undefined;
  return store.activityTypes
    .filter((a) => (includeDeleted ? true : !a.isDeleted))
    .filter((a) => (includeInactive ? true : a.isActive))
    .filter((a) => (tingkat ? getActivityTypeAllowedScopes(a).includes(tingkat) : true))
    .sort((a, b) => {
      if (Boolean(a.isAdditional) !== Boolean(b.isAdditional)) {
        return a.isAdditional ? 1 : -1;
      }
      if ((a.urutan ?? 100) !== (b.urutan ?? 100)) {
        return (a.urutan ?? 100) - (b.urutan ?? 100);
      }
      if (a.tingkatOrganisasi !== b.tingkatOrganisasi) {
        return a.tingkatOrganisasi.localeCompare(b.tingkatOrganisasi);
      }
      return a.nama.localeCompare(b.nama);
    });
}

export function getAllowedOrganizationScopesForActor(actor: PresensiActor): EventScope[] {
  if (actor.roleLevel === "SUPERADMIN") return ["KELOMPOK", "DESA", "DAERAH"];
  if (actor.roleLevel === "ADMIN_DAERAH") return ["DAERAH"];
  if (actor.roleLevel === "ADMIN_DESA") return ["DESA"];
  if (actor.roleLevel === "ADMIN_KELOMPOK" || actor.roleLevel === "PENGAJAR") return ["KELOMPOK"];
  return [];
}

export function listScopedCatalogForActor(
  actor: PresensiActor,
  requestedTingkat?: EventScope,
): MasterActivityType[] {
  const allowed = getAllowedOrganizationScopesForActor(actor);
  if (allowed.length === 0) return [];
  const targetTingkat =
    requestedTingkat && allowed.includes(requestedTingkat)
      ? requestedTingkat
      : allowed.length === 1
        ? allowed[0]
        : undefined;
  return listActivityTypes({
    includeInactive: false,
    includeDeleted: false,
    tingkatOrganisasi: targetTingkat,
  }).filter((a) => getActivityTypeAllowedScopes(a).some((s) => allowed.includes(s)));
}

export function splitCatalogPrimaryAndAdditional(items: MasterActivityType[]): {
  primary: MasterActivityType[];
  additional: MasterActivityType[];
} {
  return {
    primary: items.filter((a) => !a.isAdditional),
    additional: items.filter((a) => Boolean(a.isAdditional)),
  };
}

export function saveActivityType(
  actor: PresensiActor,
  input: Omit<
    MasterActivityType,
    "id" | "createdAt" | "updatedAt" | "tingkatOrganisasi" | "urutan" | "requiresSpecialApproval"
  > & {
    id?: string;
    tingkatOrganisasi?: EventScope;
    allowedScopes?: EventScope[];
    isAdditional?: boolean;
    urutan?: number;
    requiresSpecialApproval?: boolean;
  },
): { ok: boolean; data?: MasterActivityType; error?: string } {
  if (!isSuperadminAldi(actor)) {
    return {
      ok: false,
      error: "Akses ditolak: Hanya Super Admin Aldi yang dapat menambahkan atau mengubah Master Kegiatan.",
    };
  }
  const nama = input.nama.trim();
  const kode = input.kode.trim().toUpperCase();
  if (nama.length < 3) {
    return { ok: false, error: "Nama jenis kegiatan minimal 3 karakter." };
  }
  if (!kode) {
    return { ok: false, error: "Kode jenis kegiatan wajib diisi." };
  }

  const normalizedScopes = Array.from(
    new Set(
      (input.allowedScopes && input.allowedScopes.length > 0
        ? input.allowedScopes
        : [input.tingkatOrganisasi || "KELOMPOK"]
      ).filter((s): s is EventScope => s === "KELOMPOK" || s === "DESA" || s === "DAERAH"),
    ),
  );
  if (normalizedScopes.length === 0) {
    return { ok: false, error: "Pilih minimal satu cakupan role (Kelompok, Desa, atau Daerah)." };
  }
  const primaryTier = input.tingkatOrganisasi && normalizedScopes.includes(input.tingkatOrganisasi)
    ? input.tingkatOrganisasi
    : normalizedScopes[0];

  const store = getPresensiStore();
  const now = nowIso();
  const existingIdx = input.id ? store.activityTypes.findIndex((a) => a.id === input.id) : -1;

  const duplicateKode = store.activityTypes.find(
    (a) => !a.isDeleted && a.kode.toUpperCase() === kode && a.id !== input.id,
  );
  if (duplicateKode) {
    return { ok: false, error: `Kode '${kode}' sudah digunakan oleh '${duplicateKode.nama}'.` };
  }

  let saved: MasterActivityType;
  if (existingIdx > -1) {
    const prev = store.activityTypes[existingIdx];
    saved = {
      ...prev,
      ...input,
      kode,
      nama,
      tingkatOrganisasi: primaryTier,
      allowedScopes: normalizedScopes,
      isAdditional: typeof input.isAdditional === "boolean" ? input.isAdditional : prev.isAdditional ?? true,
      isDeleted: false,
      urutan: Number.isFinite(input.urutan) ? Number(input.urutan) : prev.urutan ?? 100,
      requiresSpecialApproval: Boolean(input.requiresSpecialApproval),
      allowedMethods: input.allowedMethods.length > 0 ? input.allowedMethods : ["MANUAL"],
      updatedBy: actor.username,
      updatedAt: now,
    };
    store.activityTypes[existingIdx] = saved;
  } else {
    saved = {
      id: makeId("cat"),
      kode,
      nama,
      tingkatOrganisasi: primaryTier,
      allowedScopes: normalizedScopes,
      isAdditional: typeof input.isAdditional === "boolean" ? input.isAdditional : true,
      isDeleted: false,
      kategori: input.kategori,
      butuhPresensi: input.butuhPresensi,
      allowedMethods: input.allowedMethods.length > 0 ? input.allowedMethods : ["MANUAL"],
      defaultToleransiMenit: Math.max(0, input.defaultToleransiMenit ?? 15),
      urutan: Number.isFinite(input.urutan) ? Number(input.urutan) : 50,
      requiresSpecialApproval: Boolean(input.requiresSpecialApproval),
      isActive: input.isActive,
      deskripsi: input.deskripsi,
      createdBy: actor.username,
      updatedBy: actor.username,
      createdAt: now,
      updatedAt: now,
    };
    store.activityTypes = [...store.activityTypes, saved];
  }

  appendAudit(
    store,
    actor,
    "ACTIVITY_TYPE_SAVED",
    saved.id,
    `Master katalog '${saved.nama}' (${saved.allowedScopes?.join(", ") || saved.tingkatOrganisasi}) disimpan oleh ${actor.username}.`,
  );
  savePresensiStore(store);
  return { ok: true, data: saved };
}

export function deleteActivityType(
  actor: PresensiActor,
  activityTypeId: string,
): { ok: boolean; softDeleted?: boolean; data?: MasterActivityType; error?: string } {
  if (!isSuperadminAldi(actor)) {
    return {
      ok: false,
      error: "Akses ditolak: Hanya Super Admin Aldi yang dapat menghapus Master Kegiatan.",
    };
  }
  const store = getPresensiStore();
  const targetIdx = store.activityTypes.findIndex((a) => a.id === activityTypeId);
  if (targetIdx === -1) return { ok: false, error: "Item katalog tidak ditemukan." };
  const target = store.activityTypes[targetIdx];

  const usedInEvents = store.events.some((e) => e.activityTypeId === activityTypeId);
  const usedInSessions = (store.sessions || []).some((s) => s.activityTypeId === activityTypeId);
  const now = nowIso();

  if (usedInEvents || usedInSessions) {
    const softDeletedItem: MasterActivityType = {
      ...target,
      isActive: false,
      isDeleted: true,
      deletedAt: now,
      deletedBy: actor.username,
      updatedBy: actor.username,
      updatedAt: now,
    };
    store.activityTypes[targetIdx] = softDeletedItem;
    appendAudit(
      store,
      actor,
      "ACTIVITY_TYPE_DELETED",
      activityTypeId,
      `Master katalog '${target.nama}' dinonaktifkan (soft-delete) agar riwayat presensi lama tetap utuh.`,
    );
    savePresensiStore(store);
    return { ok: true, softDeleted: true, data: softDeletedItem };
  }

  store.activityTypes = store.activityTypes.filter((a) => a.id !== activityTypeId);
  appendAudit(
    store,
    actor,
    "ACTIVITY_TYPE_DELETED",
    activityTypeId,
    `Master katalog '${target.nama}' dihapus permanen karena belum dipakai di riwayat kegiatan.`,
  );
  savePresensiStore(store);
  return { ok: true, softDeleted: false };
}

// ============================================================================
// 2. MANAJEMEN KEGIATAN & PESERTA SASARAN
// ============================================================================

export function getEnrichedParticipantsPool(): JamaahEnriched[] {
  const jamaahStore = getJamaahStore();
  return enrichJamaahList(jamaahStore.jamaah, jamaahStore.kelompoks, jamaahStore.desas);
}

export function resolveEventTargetParticipants(event: AttendanceEvent): JamaahEnriched[] {
  const jamaahStore = getJamaahStore();
  const activeJamaah = getEnrichedParticipantsPool().filter(
    (j) => j.statusJamaah === "Aktif" || !j.statusJamaah,
  );

  if (event.targetParticipantIds && event.targetParticipantIds.length > 0) {
    const idSet = new Set(event.targetParticipantIds);
    return activeJamaah.filter((j) => idSet.has(j.id));
  }

  return activeJamaah.filter((j) => {
    if (event.cakupan === "KELOMPOK") {
      if (event.kelompokId && j.kelompokId !== event.kelompokId) {
        if (
          !event.kelompokName ||
          normalizeGroupName(j.namaKelompok).toLowerCase() !==
            normalizeGroupName(event.kelompokName).toLowerCase()
        ) {
          return false;
        }
      } else if (
        event.kelompokName &&
        normalizeGroupName(j.namaKelompok).toLowerCase() !==
          normalizeGroupName(event.kelompokName).toLowerCase()
      ) {
        return false;
      }
    } else if (event.cakupan === "DESA") {
      if (event.desaId && j.desaId !== event.desaId) {
        const desa = jamaahStore.desas.find((d) => d.id === j.desaId);
        if (
          !event.desaName ||
          !desa ||
          normalizeDesaNameStr(desa.nama).toLowerCase() !==
            normalizeDesaNameStr(event.desaName).toLowerCase()
        ) {
          return false;
        }
      }
    }

    if (event.sasaranKategori && event.sasaranKategori.length > 0) {
      const targetsLower = event.sasaranKategori.map((s) => s.toLowerCase());
      const participantCatLower = (j.kategoriUsia || "Belum Diisi").toLowerCase();
      if (targetsLower.includes("semua usia")) return true;
      if (participantCatLower === "belum diisi") {
        return targetsLower.includes("belum diisi") || event.sasaranKategori.length >= 2;
      }
      return targetsLower.includes(participantCatLower);
    }
    return true;
  });
}

export function listScopedEvents(actor: PresensiActor): AttendanceEvent[] {
  const store = getPresensiStore();
  return store.events
    .filter((evt) => canActorAccessEvent(actor, evt))
    .sort((a, b) => b.tanggal.localeCompare(a.tanggal));
}

export function createOrUpdateEvent(
  actor: PresensiActor,
  input: {
    id?: string;
    namaKegiatan?: string;
    activityTypeId: string;
    deskripsi?: string;
    tanggal: string;
    tanggalSelesai?: string;
    waktuMulai: string;
    waktuSelesai: string;
    isOvernight?: boolean;
    allowOvernight?: boolean;
    toleransiMenit?: number;
    lokasi: string;
    cakupan: EventScope;
    desaName?: string;
    kelompokName?: string;
    penyelenggara?: string;
    penanggungJawab?: string;
    petugasUsernames?: string[];
    sasaranKategori: string[];
    targetParticipantIds?: string[];
    methodPreset: AttendanceMethodPreset;
    allowedDeviceIds?: string[];
    status?: EventStatus;
    faceRecognitionApproved?: boolean;
    alasanPermohonan?: string;
  },
): { ok: boolean; data?: AttendanceEvent; approvalRequest?: ActivityApprovalRequest; error?: string } {
  if (!actor.permissions.canManageEvents) {
    return { ok: false, error: "Peran Anda tidak memiliki izin mengelola kegiatan." };
  }

  // Strict RBAC level-to-organization-tier enforcement (no cross-tier creation)
  const allowedScopes = getAllowedOrganizationScopesForActor(actor);
  if (!allowedScopes.includes(input.cakupan)) {
    return {
      ok: false,
      error: `Role '${actor.rawRole}' tidak berwenang membuat kegiatan tingkat ${input.cakupan}.`,
    };
  }

  const store = getPresensiStore();
  const jamaahStore = getJamaahStore();
  const existingIdx = input.id ? store.events.findIndex((e) => e.id === input.id) : -1;
  const existingEvent = existingIdx > -1 ? store.events[existingIdx] : undefined;

  if (existingEvent && !canActorManageEvent(actor, existingEvent)) {
    return { ok: false, error: "Anda tidak berwenang mengubah kegiatan di luar wilayah Anda." };
  }

  const activityType = store.activityTypes.find((a) => a.id === input.activityTypeId);
  if (!activityType) {
    return { ok: false, error: "Katalog kegiatan tidak ditemukan." };
  }
  if (activityType.isDeleted && existingEvent?.activityTypeId !== activityType.id) {
    return { ok: false, error: "Jenis kegiatan telah dihapus/diarsipkan oleh Superadmin Aldi." };
  }
  if (!activityType.isActive && existingEvent?.activityTypeId !== activityType.id) {
    return { ok: false, error: "Jenis kegiatan sedang dinonaktifkan oleh Superadmin Aldi." };
  }
  const catalogScopes = getActivityTypeAllowedScopes(activityType);
  if (!catalogScopes.includes(input.cakupan)) {
    return {
      ok: false,
      error: `Katalog '${activityType.nama}' khusus tingkat ${catalogScopes.join("/")} dan tidak dapat digunakan untuk tingkat ${input.cakupan}.`,
    };
  }

  const scheduleCheck = validateScheduleDateAndTime({
    tanggal: input.tanggal,
    jamMulai: input.waktuMulai,
    jamSelesai: input.waktuSelesai,
    allowOvernight: input.allowOvernight ?? Boolean(input.isOvernight),
  });
  if (!scheduleCheck.ok) {
    return { ok: false, error: scheduleCheck.error };
  }

  // Resolve scope strictly from authenticated actor for non-Superadmin roles
  let resolvedKelompokName: string | undefined;
  let resolvedDesaName: string | undefined;

  if (input.cakupan === "KELOMPOK") {
    resolvedKelompokName =
      actor.roleLevel === "SUPERADMIN"
        ? normalizeGroupName(input.kelompokName || "")
        : actor.kelompokName;
    if (!resolvedKelompokName) {
      return { ok: false, error: "Kelompok wajib dipilih untuk kegiatan tingkat Kelompok." };
    }
    if (
      actor.roleLevel !== "SUPERADMIN" &&
      input.kelompokName &&
      normalizeGroupName(input.kelompokName).toLowerCase() !== resolvedKelompokName.toLowerCase()
    ) {
      return { ok: false, error: "Admin Kelompok tidak boleh membuat kegiatan untuk kelompok lain." };
    }
  } else if (input.cakupan === "DESA") {
    resolvedDesaName =
      actor.roleLevel === "SUPERADMIN"
        ? normalizeDesaNameStr(input.desaName || "")
        : actor.desaName;
    if (!resolvedDesaName) {
      return { ok: false, error: "Desa wajib dipilih untuk kegiatan tingkat Desa." };
    }
    if (
      actor.roleLevel === "ADMIN_DESA" &&
      input.desaName &&
      normalizeDesaNameStr(input.desaName).toLowerCase() !== resolvedDesaName.toLowerCase()
    ) {
      return { ok: false, error: "Admin Desa tidak boleh membuat kegiatan untuk desa lain." };
    }
  }

  const klpRecord = resolvedKelompokName
    ? jamaahStore.kelompoks.find(
        (k) => k.namaKelompok.toLowerCase() === resolvedKelompokName!.toLowerCase(),
      )
    : undefined;

  if (input.cakupan === "KELOMPOK" && !klpRecord) {
    return { ok: false, error: `Kelompok '${resolvedKelompokName}' tidak terdaftar di master wilayah.` };
  }

  if (klpRecord) {
    const klpDesa = jamaahStore.desas.find((d) => d.id === klpRecord.desaId);
    resolvedDesaName = klpDesa?.nama || resolvedDesaName;
  }

  const desaRecord = resolvedDesaName
    ? jamaahStore.desas.find((d) => d.nama.toLowerCase() === resolvedDesaName!.toLowerCase())
    : undefined;

  if (input.cakupan === "DESA" && !desaRecord) {
    return { ok: false, error: `Desa '${resolvedDesaName}' tidak terdaftar di master wilayah.` };
  }

  // Enforce method preset intersection with catalog allowedMethods & global biometric policy
  const presetMethods = ATTENDANCE_METHOD_PRESET_MAP[input.methodPreset].methods;
  const catalogAllowedSet = new Set(
    activityType.allowedMethods?.length ? activityType.allowedMethods : ["MANUAL", "RFID", "FACE_RECOGNITION"],
  );
  const wantFace = presetMethods.includes("FACE_RECOGNITION");
  const faceApproved =
    wantFace &&
    catalogAllowedSet.has("FACE_RECOGNITION") &&
    store.config.faceRecognitionGlobalApproved &&
    (input.faceRecognitionApproved !== false);

  const enabledMethods = presetMethods.filter(
    (m) => catalogAllowedSet.has(m) && (m !== "FACE_RECOGNITION" || faceApproved),
  );
  if (enabledMethods.length === 0) {
    enabledMethods.push("MANUAL");
  }

  const now = nowIso();
  const needsSpecialApproval =
    Boolean(activityType.requiresSpecialApproval) && actor.roleLevel !== "SUPERADMIN";

  const requestedStatus = input.status
    ? normalizeEventStatus(input.status)
    : existingEvent
      ? normalizeEventStatus(existingEvent.status)
      : "READY";

  const effectiveStatus: EventStatus = needsSpecialApproval
    ? "DRAFT"
    : requestedStatus;

  const catalogNama =
    existingEvent && existingEvent.activityTypeId === activityType.id && existingEvent.catalogSnapshotNama
      ? existingEvent.catalogSnapshotNama
      : activityType.nama;

  const finalNamaKegiatan =
    (input.namaKegiatan || "").trim() || catalogNama;

  const eventObj: AttendanceEvent = {
    id: existingEvent ? existingEvent.id : makeId("evt"),
    namaKegiatan: finalNamaKegiatan,
    activityTypeId: activityType.id,
    jenisKegiatanNama: catalogNama,
    catalogSnapshotNama: catalogNama,
    kategori: activityType.kategori,
    deskripsi: (input.deskripsi || "").trim(),
    tanggal: scheduleCheck.tanggal!,
    tanggalSelesai: input.tanggalSelesai || scheduleCheck.tanggalSelesai,
    waktuMulai: scheduleCheck.jamMulai!,
    waktuSelesai: scheduleCheck.jamSelesai!,
    isOvernight: Boolean(scheduleCheck.isOvernight),
    toleransiMenit: Math.max(0, input.toleransiMenit ?? activityType.defaultToleransiMenit),
    lokasi: input.lokasi.trim(),
    cakupan: input.cakupan,
    desaId: desaRecord?.id,
    desaName: desaRecord?.nama || resolvedDesaName,
    kelompokId: klpRecord?.id,
    kelompokName: klpRecord?.namaKelompok || resolvedKelompokName,
    penyelenggara: (
      input.penyelenggara ||
      resolvedKelompokName ||
      resolvedDesaName ||
      "PPG Magetan Timur"
    ).trim(),
    penanggungJawab: (input.penanggungJawab || actor.username).trim(),
    petugasUsernames:
      input.petugasUsernames && input.petugasUsernames.length > 0
        ? input.petugasUsernames
        : [actor.username],
    sasaranKategori:
      input.sasaranKategori.length > 0
        ? input.sasaranKategori
        : ["Caberawit", "Pra Remaja", "Muda-mudi", "Usia Nikah", "Jama'ah Dewasa"],
    targetParticipantIds: input.targetParticipantIds,
    methodPreset: input.methodPreset,
    enabledMethods,
    faceRecognitionApproved: faceApproved,
    allowedDeviceIds: input.allowedDeviceIds || [],
    status: effectiveStatus,
    requiresApproval: needsSpecialApproval,
    approvalStatus: needsSpecialApproval
      ? existingEvent?.approvalStatus === "APPROVED"
        ? "APPROVED"
        : "PENDING"
      : "NOT_REQUIRED",
    activatedBy:
      effectiveStatus === "ACTIVE"
        ? existingEvent?.activatedBy || actor.username
        : existingEvent?.activatedBy,
    activatedAt:
      effectiveStatus === "ACTIVE"
        ? existingEvent?.activatedAt || now
        : existingEvent?.activatedAt,
    completedBy: existingEvent?.completedBy,
    completedAt: existingEvent?.completedAt,
    createdBy: existingEvent ? existingEvent.createdBy : actor.username,
    updatedBy: actor.username,
    createdAt: existingEvent ? existingEvent.createdAt : now,
    updatedAt: now,
  };

  let createdApproval: ActivityApprovalRequest | undefined;
  if (needsSpecialApproval && eventObj.approvalStatus === "PENDING") {
    const existingReq = (store.approvalRequests || []).find(
      (r) => r.eventId === eventObj.id && r.status === "PENDING",
    );
    if (!existingReq) {
      createdApproval = {
        id: makeId("req"),
        eventId: eventObj.id,
        activityTypeId: activityType.id,
        namaKegiatan: eventObj.namaKegiatan,
        tingkatOrganisasi: eventObj.cakupan,
        desaId: eventObj.desaId,
        desaName: eventObj.desaName,
        kelompokId: eventObj.kelompokId,
        kelompokName: eventObj.kelompokName,
        tanggalKegiatan: eventObj.tanggal,
        adminPengaju: actor.username,
        rolePengaju: actor.rawRole,
        alasanPermohonan:
          (input.alasanPermohonan || "").trim() ||
          `Permohonan izin pelaksanaan kegiatan khusus '${eventObj.namaKegiatan}'.`,
        jenisAkses: "KEGIATAN_KHUSUS",
        status: "PENDING",
        catatanAdmin: "",
        createdAt: now,
        updatedAt: now,
      };
      store.approvalRequests = [createdApproval, ...(store.approvalRequests || [])];
      appendAudit(
        store,
        actor,
        "APPROVAL_REQUEST_CREATED",
        createdApproval.id,
        `Permohonan izin kegiatan '${eventObj.namaKegiatan}' diajukan ke Superadmin.`,
      );
    }
  }

  if (existingIdx > -1) {
    store.events[existingIdx] = eventObj;
    appendAudit(
      store,
      actor,
      "EVENT_UPDATED",
      eventObj.id,
      `Kegiatan '${eventObj.namaKegiatan}' diperbarui (${eventObj.status}).`,
    );
  } else {
    store.events = [eventObj, ...store.events];
    appendAudit(
      store,
      actor,
      "EVENT_CREATED",
      eventObj.id,
      `Kegiatan '${eventObj.namaKegiatan}' (${eventObj.cakupan}) dibuat berstatus ${eventObj.status}.`,
    );
  }

  savePresensiStore(store);
  return { ok: true, data: eventObj, approvalRequest: createdApproval };
}

export function changeEventStatus(
  actor: PresensiActor,
  eventId: string,
  nextStatusInput: EventStatus,
): { ok: boolean; data?: AttendanceEvent; error?: string } {
  const store = getPresensiStore();
  const idx = store.events.findIndex((e) => e.id === eventId);
  if (idx === -1) return { ok: false, error: "Kegiatan tidak ditemukan." };
  const evt = store.events[idx];
  if (!canActorManageEvent(actor, evt)) {
    return { ok: false, error: "Anda tidak berwenang mengubah status kegiatan ini." };
  }

  const nextStatus = normalizeEventStatus(nextStatusInput);
  if (
    (nextStatus === "ACTIVE" || nextStatus === "READY") &&
    evt.requiresApproval &&
    evt.approvalStatus !== "APPROVED" &&
    actor.roleLevel !== "SUPERADMIN"
  ) {
    return {
      ok: false,
      error: "Kegiatan khusus ini masih menunggu persetujuan Superadmin sebelum diaktifkan.",
    };
  }

  if (nextStatus === "COMPLETED") {
    return completeEventAndFinalizeAlpa(actor, eventId);
  }

  const now = nowIso();
  store.events[idx] = {
    ...evt,
    status: nextStatus,
    activatedBy: nextStatus === "ACTIVE" ? evt.activatedBy || actor.username : evt.activatedBy,
    activatedAt: nextStatus === "ACTIVE" ? evt.activatedAt || now : evt.activatedAt,
    updatedBy: actor.username,
    updatedAt: now,
  };
  appendAudit(
    store,
    actor,
    "EVENT_STATUS_CHANGED",
    evt.id,
    `Status kegiatan '${evt.namaKegiatan}' diubah menjadi ${nextStatus}.`,
  );
  savePresensiStore(store);
  return { ok: true, data: store.events[idx] };
}

/**
 * Menutup kegiatan (COMPLETED) dan memfinalisasi peserta sasaran yang belum
 * memiliki catatan presensi menjadi status ALPA.
 * Sebelum kegiatan ditutup, peserta tanpa record tidak boleh dihitung ALPA.
 */
export function completeEventAndFinalizeAlpa(
  actor: PresensiActor,
  eventId: string,
): { ok: boolean; data?: AttendanceEvent; finalizedAlpaCount?: number; error?: string } {
  const store = getPresensiStore();
  const idx = store.events.findIndex((e) => e.id === eventId);
  if (idx === -1) return { ok: false, error: "Kegiatan tidak ditemukan." };
  const evt = store.events[idx];
  if (!canActorManageEvent(actor, evt)) {
    return { ok: false, error: "Anda tidak berwenang menutup dan memfinalisasi kegiatan ini." };
  }

  const targets = resolveEventTargetParticipants(evt);
  const recordedSet = new Set(
    store.transactions.filter((t) => t.eventId === eventId).map((t) => t.participantId),
  );
  const jamaahStore = getJamaahStore();
  const desaById = new Map(jamaahStore.desas.map((d) => [d.id, d]));
  const now = nowIso();
  let finalizedAlpaCount = 0;

  targets.forEach((participant) => {
    if (recordedSet.has(participant.id)) return;
    const desa = desaById.get(participant.desaId);
    store.transactions.push({
      id: makeId("pr-alpa"),
      eventId: evt.id,
      participantId: participant.id,
      participantName: participant.namaLengkap,
      participantNis: participant.nisInternal,
      kelompokIdAtTime: participant.kelompokId,
      namaKelompokAtTime: participant.namaKelompok,
      desaIdAtTime: participant.desaId,
      namaDesaAtTime: desa?.nama || participant.namaDesa || "",
      kategoriUsiaAtTime: participant.kategoriUsia,
      tanggal: evt.tanggal,
      statusKehadiran: "ALPA",
      attendanceMethod: "MANUAL",
      transactionTime: now,
      isTerlambat: false,
      menitTerlambat: 0,
      petugasUserId: actor.username,
      syncStatus: "PENDING_SYNC",
      idempotencyKey: `${evt.id}::${participant.id}`,
      keterangan: "Otomatis ALPA saat penutupan & finalisasi kegiatan",
      createdAt: now,
      updatedAt: now,
    });
    finalizedAlpaCount++;
  });

  store.events[idx] = {
    ...evt,
    status: "COMPLETED",
    completedBy: actor.username,
    completedAt: now,
    updatedBy: actor.username,
    updatedAt: now,
  };

  appendAudit(
    store,
    actor,
    "EVENT_COMPLETED_FINALIZED",
    evt.id,
    `Kegiatan '${evt.namaKegiatan}' ditutup & difinalisasi (${finalizedAlpaCount} peserta ditandai ALPA).`,
  );
  savePresensiStore(store);
  return { ok: true, data: store.events[idx], finalizedAlpaCount };
}

export function listApprovalRequests(
  actor: PresensiActor,
  statusFilter?: "PENDING" | "APPROVED" | "REJECTED" | "ALL",
): ActivityApprovalRequest[] {
  const store = getPresensiStore();
  const all = store.approvalRequests || [];
  return all
    .filter((req) => {
      if (statusFilter && statusFilter !== "ALL" && req.status !== statusFilter) return false;
      if (isDaerahLevelActor(actor)) return true;
      if (actor.roleLevel === "ADMIN_DESA") {
        return canActorAccessDesa(actor, req.desaName);
      }
      if (actor.roleLevel === "ADMIN_KELOMPOK") {
        return canActorAccessKelompok(actor, req.kelompokName, req.desaName);
      }
      return req.adminPengaju === actor.username;
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function createApprovalRequest(
  actor: PresensiActor,
  input: {
    eventId?: string;
    activityTypeId: string;
    namaKegiatan: string;
    tingkatOrganisasi: EventScope;
    desaName?: string;
    kelompokName?: string;
    tanggalKegiatan: string;
    alasanPermohonan: string;
    jenisAkses: string;
  },
): { ok: boolean; data?: ActivityApprovalRequest; error?: string } {
  if (!actor.permissions.canManageEvents) {
    return { ok: false, error: "Peran Anda tidak berwenang mengajukan permohonan kegiatan." };
  }
  const alasan = (input.alasanPermohonan || "").trim();
  if (alasan.length < 5) {
    return { ok: false, error: "Alasan permohonan wajib diisi (minimal 5 karakter)." };
  }
  const store = getPresensiStore();
  const jamaahStore = getJamaahStore();
  const klp = input.kelompokName
    ? jamaahStore.kelompoks.find(
        (k) => k.namaKelompok.toLowerCase() === normalizeGroupName(input.kelompokName!).toLowerCase(),
      )
    : undefined;
  const desa = klp
    ? jamaahStore.desas.find((d) => d.id === klp.desaId)
    : input.desaName
      ? jamaahStore.desas.find(
          (d) => d.nama.toLowerCase() === normalizeDesaNameStr(input.desaName!).toLowerCase(),
        )
      : undefined;

  const now = nowIso();
  const reqObj: ActivityApprovalRequest = {
    id: makeId("req"),
    eventId: input.eventId,
    activityTypeId: input.activityTypeId,
    namaKegiatan: input.namaKegiatan.trim(),
    tingkatOrganisasi: input.tingkatOrganisasi,
    desaId: desa?.id,
    desaName: desa?.nama || input.desaName,
    kelompokId: klp?.id,
    kelompokName: klp?.namaKelompok || input.kelompokName,
    tanggalKegiatan: input.tanggalKegiatan,
    adminPengaju: actor.username,
    rolePengaju: actor.rawRole,
    alasanPermohonan: alasan,
    jenisAkses: input.jenisAkses.trim() || "KEGIATAN_KHUSUS",
    status: "PENDING",
    catatanAdmin: "",
    createdAt: now,
    updatedAt: now,
  };
  store.approvalRequests = [reqObj, ...(store.approvalRequests || [])];
  appendAudit(
    store,
    actor,
    "APPROVAL_REQUEST_CREATED",
    reqObj.id,
    `Permohonan kegiatan '${reqObj.namaKegiatan}' (${reqObj.jenisAkses}) diajukan.`,
  );
  savePresensiStore(store);
  return { ok: true, data: reqObj };
}

export function reviewApprovalRequest(
  actor: PresensiActor,
  requestId: string,
  decision: "APPROVED" | "REJECTED",
  catatanAdmin?: string,
): { ok: boolean; data?: ActivityApprovalRequest; error?: string } {
  if (actor.roleLevel !== "SUPERADMIN") {
    return { ok: false, error: "Hanya Superadmin yang dapat menyetujui atau menolak permohonan." };
  }
  const store = getPresensiStore();
  const idx = (store.approvalRequests || []).findIndex((r) => r.id === requestId);
  if (idx === -1) return { ok: false, error: "Permohonan tidak ditemukan." };

  const note = (catatanAdmin || "").trim();
  if (decision === "REJECTED" && note.length < 3) {
    return { ok: false, error: "Catatan penolakan wajib diisi minimal 3 karakter." };
  }

  const now = nowIso();
  const updated: ActivityApprovalRequest = {
    ...store.approvalRequests[idx],
    status: decision,
    catatanAdmin: note,
    reviewedBy: actor.username,
    reviewedAt: now,
    updatedAt: now,
  };
  store.approvalRequests[idx] = updated;

  if (updated.eventId) {
    const evtIdx = store.events.findIndex((e) => e.id === updated.eventId);
    if (evtIdx > -1) {
      const evt = store.events[evtIdx];
      store.events[evtIdx] = {
        ...evt,
        approvalStatus: decision,
        status: decision === "APPROVED" ? "READY" : "CANCELLED",
        updatedBy: actor.username,
        updatedAt: now,
      };
    }
  }

  appendAudit(
    store,
    actor,
    "APPROVAL_REQUEST_REVIEWED",
    updated.id,
    `Permohonan '${updated.namaKegiatan}' ${decision === "APPROVED" ? "disetujui" : "ditolak"} oleh ${actor.username}.`,
    { catatanAdmin: note },
  );
  savePresensiStore(store);
  return { ok: true, data: updated };
}

// ============================================================================
// 3. UNIFIED MULTI-METHOD ATTENDANCE RECORDING (ANTI-DUPLICATION)
// ============================================================================

export interface RecordAttendanceInput {
  eventId: string;
  participantId: string;
  method: AttendanceMethod;
  status?: AttendanceStatus; // optional explicit status (e.g. IZIN, SAKIT, HADIR, TERLAMBAT)
  waktuTap?: string; // HH:mm
  deviceId?: string;
  sessionId?: string;
  deviceInfo?: string;
  keterangan?: string;
  validationMetadata?: Record<string, unknown>;
  isOffline?: boolean;
  allowBiometricFallback?: boolean;
}

export interface RecordAttendanceResult {
  ok: boolean;
  duplicate?: boolean;
  transaction?: AttendanceTransaction;
  existingTransaction?: AttendanceTransaction;
  error?: string;
}

export function recordUnifiedAttendance(
  actor: PresensiActor,
  input: RecordAttendanceInput,
): RecordAttendanceResult {
  const store = getPresensiStore();
  const evt = store.events.find((e) => e.id === input.eventId);
  if (!evt) {
    return { ok: false, error: "Kegiatan tidak ditemukan." };
  }
  if (!canActorOperateEventAttendance(actor, evt)) {
    return {
      ok: false,
      error: "Anda tidak memiliki kewenangan mengoperasikan presensi pada kegiatan ini.",
    };
  }
  const normalizedEvtStatus = normalizeEventStatus(evt.status);
  if (normalizedEvtStatus === "DRAFT") {
    return {
      ok: false,
      error: "Kegiatan masih berstatus DRAFT. Aktifkan kegiatan (Siap / Aktif) sebelum memulai presensi.",
    };
  }
  if (evt.requiresApproval && evt.approvalStatus !== "APPROVED") {
    return {
      ok: false,
      error: "Kegiatan khusus ini masih menunggu persetujuan Superadmin sebelum presensi dimulai.",
    };
  }
  if (normalizedEvtStatus === "CANCELLED" || normalizedEvtStatus === "COMPLETED") {
    return {
      ok: false,
      error: `Kegiatan berstatus '${normalizedEvtStatus}'. Pencatatan presensi baru tidak diperbolehkan; gunakan menu Koreksi Data jika ada revisi.`,
    };
  }

  // Method check: Manual is always available as non-biometric fallback
  if (
    input.method !== "MANUAL" &&
    !evt.enabledMethods.includes(input.method) &&
    !input.allowBiometricFallback
  ) {
    return {
      ok: false,
      error: `Metode '${input.method}' tidak diaktifkan untuk kegiatan '${evt.namaKegiatan}'.`,
    };
  }
  if (
    input.method === "FACE_RECOGNITION" &&
    (!store.config.faceRecognitionGlobalApproved || !evt.faceRecognitionApproved)
  ) {
    return {
      ok: false,
      error:
        "Face Recognition belum disetujui untuk kegiatan ini. Gunakan metode Manual atau RFID.",
    };
  }

  const jamaahStore = getJamaahStore();
  const participant = getEnrichedParticipantsPool().find((j) => j.id === input.participantId);
  if (!participant) {
    return { ok: false, error: "Peserta tidak ditemukan di database jamaah/generus." };
  }
  if (participant.statusJamaah && participant.statusJamaah !== "Aktif") {
    return {
      ok: false,
      error: `Status jamaah '${participant.namaLengkap}' saat ini '${participant.statusJamaah}' (non-aktif).`,
    };
  }

  // Validate participant belongs to event target pool
  const targets = resolveEventTargetParticipants(evt);
  if (!targets.some((t) => t.id === participant.id)) {
    return {
      ok: false,
      error: `${participant.namaLengkap} (${participant.namaKelompok}) tidak termasuk peserta sasaran kegiatan ini.`,
    };
  }

  // STRICT ANTI-DUPLICATION: 1 participant = 1 primary record per event
  const existing = store.transactions.find(
    (t) => t.eventId === evt.id && t.participantId === participant.id,
  );
  if (existing) {
    appendAudit(
      store,
      actor,
      "DUPLICATE_ATTEMPT",
      existing.id,
      `Percobaan presensi ganda (${input.method}) untuk ${participant.namaLengkap} pada '${evt.namaKegiatan}'.`,
      {
        eventId: evt.id,
        participantId: participant.id,
        method: input.method,
        deviceId: input.deviceId,
      },
    );
    savePresensiStore(store);
    return {
      ok: false,
      duplicate: true,
      existingTransaction: existing,
      error: `${participant.namaLengkap} sudah tercatat (${existing.statusKehadiran}) pada ${existing.waktuTap || existing.transactionTime}.`,
    };
  }

  const tapTime = input.waktuTap || getCurrentHHmm();
  const startMin = toMinutes(evt.waktuMulai);
  const tapMin = toMinutes(tapTime);
  const graceEnd = startMin !== null ? startMin + evt.toleransiMenit : null;

  let computedStatus: AttendanceStatus = input.status || "HADIR";
  let isTerlambat = false;
  let menitTerlambat = 0;

  if (
    (computedStatus === "HADIR" || computedStatus === "TERLAMBAT") &&
    startMin !== null &&
    tapMin !== null &&
    graceEnd !== null
  ) {
    if (tapMin > graceEnd || computedStatus === "TERLAMBAT") {
      computedStatus = "TERLAMBAT";
      isTerlambat = true;
      menitTerlambat = Math.max(1, tapMin - startMin);
    } else {
      computedStatus = "HADIR";
    }
  }

  const desa = jamaahStore.desas.find((d) => d.id === participant.desaId);
  const now = nowIso();
  const tx: AttendanceTransaction = {
    id: makeId("pr"),
    eventId: evt.id,
    participantId: participant.id,
    participantName: participant.namaLengkap,
    participantNis: participant.nisInternal,
    kelompokIdAtTime: participant.kelompokId,
    namaKelompokAtTime: participant.namaKelompok,
    desaIdAtTime: participant.desaId,
    namaDesaAtTime: desa?.nama || participant.namaDesa || "",
    kategoriUsiaAtTime: participant.kategoriUsia,
    tanggal: evt.tanggal,
    statusKehadiran: computedStatus,
    attendanceMethod: input.method,
    transactionTime: now,
    waktuTap: computedStatus === "HADIR" || computedStatus === "TERLAMBAT" ? tapTime : undefined,
    isTerlambat,
    menitTerlambat,
    petugasUserId: actor.username,
    deviceId: input.deviceId,
    sessionId: input.sessionId,
    deviceInfo: input.deviceInfo,
    validationMetadata: input.validationMetadata,
    syncStatus: input.isOffline ? "PENDING_SYNC" : "PENDING_SYNC",
    idempotencyKey: `${evt.id}::${participant.id}`,
    keterangan:
      input.keterangan?.trim() ||
      (isTerlambat
        ? `Terlambat ${menitTerlambat} menit`
        : computedStatus === "HADIR"
          ? "Tepat Waktu"
          : computedStatus),
    createdAt: now,
    updatedAt: now,
  };

  store.transactions = [tx, ...store.transactions];
  if (normalizedEvtStatus === "READY") {
    const evtIdx = store.events.findIndex((e) => e.id === evt.id);
    if (evtIdx > -1) {
      store.events[evtIdx] = {
        ...evt,
        status: "ACTIVE",
        activatedBy: evt.activatedBy || actor.username,
        activatedAt: evt.activatedAt || now,
        updatedAt: now,
      };
    }
  }

  appendAudit(
    store,
    actor,
    "ATTENDANCE_RECORDED",
    tx.id,
    `Presensi ${tx.participantName} tercatat ${tx.statusKehadiran} via ${tx.attendanceMethod}.`,
    { eventId: evt.id, deviceId: input.deviceId },
  );
  savePresensiStore(store);

  return { ok: true, transaction: tx };
}

// ============================================================================
// 4. KOREKSI DATA DENGAN ALASAN WAJIB & AUDIT TRAIL PERMANEN
// ============================================================================

export function correctAttendanceRecord(
  actor: PresensiActor,
  input: {
    eventId: string;
    participantId: string;
    newStatus: AttendanceStatus;
    newKeterangan?: string;
    reason: string;
  },
): {
  ok: boolean;
  transaction?: AttendanceTransaction;
  correction?: AttendanceCorrectionRecord;
  error?: string;
} {
  const cleanReason = (input.reason || "").trim();
  if (cleanReason.length < 3) {
    return { ok: false, error: "Alasan koreksi wajib diisi (minimal 3 karakter)." };
  }

  const store = getPresensiStore();
  const evt = store.events.find((e) => e.id === input.eventId);
  if (!evt) return { ok: false, error: "Kegiatan tidak ditemukan." };

  const canCorrect =
    actor.permissions.canApplyDirectCorrection ||
    (actor.roleLevel === "ADMIN_KELOMPOK" && canActorOperateEventAttendance(actor, evt));
  if (!canCorrect) {
    return {
      ok: false,
      error: "Anda tidak memiliki izin melakukan koreksi presensi pada kegiatan ini.",
    };
  }

  const txIdx = store.transactions.findIndex(
    (t) => t.eventId === input.eventId && t.participantId === input.participantId,
  );
  const jamaahStore = getJamaahStore();
  const participant = getEnrichedParticipantsPool().find((j) => j.id === input.participantId);
  if (!participant) return { ok: false, error: "Peserta tidak ditemukan." };

  const now = nowIso();
  const oldStatus: AttendanceStatus =
    txIdx > -1 ? store.transactions[txIdx].statusKehadiran : "BELUM_ADA_KETERANGAN";
  const oldKeterangan = txIdx > -1 ? store.transactions[txIdx].keterangan : "";

  let updatedTx: AttendanceTransaction;
  if (txIdx > -1) {
    updatedTx = {
      ...store.transactions[txIdx],
      statusKehadiran: input.newStatus,
      isTerlambat: input.newStatus === "TERLAMBAT",
      keterangan: input.newKeterangan?.trim() || store.transactions[txIdx].keterangan,
      correctionNote: cleanReason,
      correctedBy: actor.username,
      correctedAt: now,
      syncStatus: "PENDING_SYNC",
      updatedAt: now,
    };
    store.transactions[txIdx] = updatedTx;
  } else {
    const desa = jamaahStore.desas.find((d) => d.id === participant.desaId);
    updatedTx = {
      id: makeId("pr-corr"),
      eventId: evt.id,
      participantId: participant.id,
      participantName: participant.namaLengkap,
      participantNis: participant.nisInternal,
      kelompokIdAtTime: participant.kelompokId,
      namaKelompokAtTime: participant.namaKelompok,
      desaIdAtTime: participant.desaId,
      namaDesaAtTime: desa?.nama || participant.namaDesa || "",
      kategoriUsiaAtTime: participant.kategoriUsia,
      tanggal: evt.tanggal,
      statusKehadiran: input.newStatus,
      attendanceMethod: "MANUAL",
      transactionTime: now,
      isTerlambat: input.newStatus === "TERLAMBAT",
      menitTerlambat: input.newStatus === "TERLAMBAT" ? 1 : 0,
      petugasUserId: actor.username,
      syncStatus: "PENDING_SYNC",
      idempotencyKey: `${evt.id}::${participant.id}`,
      keterangan: input.newKeterangan?.trim() || `Koreksi: ${cleanReason}`,
      correctionNote: cleanReason,
      correctedBy: actor.username,
      correctedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    store.transactions = [updatedTx, ...store.transactions];
  }

  const correction: AttendanceCorrectionRecord = {
    id: makeId("corr"),
    attendanceId: updatedTx.id,
    eventId: evt.id,
    participantId: participant.id,
    participantName: participant.namaLengkap,
    oldStatus,
    newStatus: input.newStatus,
    oldKeterangan,
    newKeterangan: updatedTx.keterangan,
    reason: cleanReason,
    changedBy: actor.username,
    changedByRole: actor.rawRole,
    changedAt: now,
  };

  store.corrections = [correction, ...store.corrections];
  appendAudit(
    store,
    actor,
    "ATTENDANCE_CORRECTED",
    updatedTx.id,
    `Koreksi presensi ${participant.namaLengkap}: ${oldStatus} -> ${input.newStatus} (${cleanReason}).`,
  );
  savePresensiStore(store);
  return { ok: true, transaction: updatedTx, correction };
}

// ============================================================================
// 5. PERANGKAT KERAS & MANAJEMEN KARTU RFID
// ============================================================================

export function saveAttendanceDevice(
  actor: PresensiActor,
  input: {
    id?: string;
    deviceCode: string;
    namaPerangkat: string;
    jenisPerangkat: DeviceKind;
    lokasi: string;
    cakupan: EventScope;
    desaName?: string;
    kelompokName?: string;
    isActive: boolean;
    notes?: string;
  },
): { ok: boolean; data?: AttendanceDevice; error?: string } {
  if (!actor.permissions.canManageDevices) {
    return {
      ok: false,
      error: "Hanya Super Admin atau Admin Daerah yang dapat mengelola perangkat.",
    };
  }
  const code = input.deviceCode.trim().toUpperCase();
  const name = input.namaPerangkat.trim();
  if (!code || !name) {
    return { ok: false, error: "Kode perangkat dan nama perangkat wajib diisi." };
  }

  const store = getPresensiStore();
  const duplicate = store.devices.find(
    (d) => d.deviceCode.toUpperCase() === code && d.id !== input.id,
  );
  if (duplicate) {
    return { ok: false, error: `Kode perangkat '${code}' sudah terdaftar.` };
  }

  const now = nowIso();
  const idx = input.id ? store.devices.findIndex((d) => d.id === input.id) : -1;
  let saved: AttendanceDevice;
  if (idx > -1) {
    saved = {
      ...store.devices[idx],
      ...input,
      deviceCode: code,
      namaPerangkat: name,
      updatedAt: now,
    };
    store.devices[idx] = saved;
  } else {
    saved = {
      id: makeId("dev"),
      deviceCode: code,
      namaPerangkat: name,
      jenisPerangkat: input.jenisPerangkat,
      lokasi: input.lokasi.trim(),
      cakupan: input.cakupan,
      desaName: input.desaName,
      kelompokName: input.kelompokName,
      isActive: input.isActive,
      ownerUsername: actor.username,
      lastSeenAt: now,
      connectivityStatus: input.isActive ? "ONLINE" : "OFFLINE",
      notes: input.notes,
      createdAt: now,
      updatedAt: now,
    };
    store.devices = [saved, ...store.devices];
  }

  appendAudit(
    store,
    actor,
    "DEVICE_SAVED",
    saved.id,
    `Perangkat '${saved.namaPerangkat}' (${saved.deviceCode}) disimpan.`,
  );
  savePresensiStore(store);
  return { ok: true, data: saved };
}

export function registerRfidCard(
  actor: PresensiActor,
  input: {
    cardUid: string;
    generusId: string;
    notes?: string;
    cardFrequency?: CardFrequencyBand;
    cardType?: string;
    readerType?: RfidReaderType;
  },
): { ok: boolean; data?: RfidCardRecord; error?: string } {
  if (!actor.permissions.canManageRfidCards) {
    return { ok: false, error: "Anda tidak memiliki izin mengelola kartu RFID/NFC." };
  }
  const norm = normalizeRfidUid(input.cardUid, {
    frequencyHint: input.cardFrequency,
    readerType: input.readerType,
  });
  if (!norm.ok) {
    return { ok: false, error: norm.error || "UID kartu RFID minimal 4 karakter." };
  }
  const uid = norm.normalized;

  const jamaahStore = getJamaahStore();
  const participant = getEnrichedParticipantsPool().find(
    (j) => j.id === input.generusId && !j.isDeleted && !j.isMerged,
  );
  if (!participant) {
    return { ok: false, error: "Peserta tidak ditemukan atau sudah dihapus." };
  }
  if (!canActorAccessKelompok(actor, participant.namaKelompok)) {
    return {
      ok: false,
      error: "Anda tidak berwenang menautkan kartu untuk peserta di luar wilayah Anda.",
    };
  }

  const store = getPresensiStore();
  // Prevent 1 active card linked to multiple active participants (compare normalized UIDs!)
  const uidActiveOnOther = store.rfidCards.find((c) => {
    if (c.status !== "ACTIVE" || c.generusId === participant.id) return false;
    const cn = normalizeRfidUid(c.uidNormalized || c.cardUid);
    return cn.ok && cn.normalized === uid;
  });
  if (uidActiveOnOther) {
    const owner = jamaahStore.jamaah.find((j) => j.id === uidActiveOnOther.generusId);
    const ownerKlp = owner ? jamaahStore.kelompoks.find((k) => k.id === owner.kelompokId) : undefined;
    const ownerDesa = ownerKlp ? jamaahStore.desas.find((d) => d.id === ownerKlp.desaId) : undefined;
    const canSeeOwner =
      owner && canActorAccessKelompok(actor, ownerKlp?.namaKelompok || "", ownerDesa?.nama || "");
    return {
      ok: false,
      error: canSeeOwner
        ? `Kartu UID '${uid}' masih aktif digunakan oleh ${owner.namaLengkap}.`
        : "Kartu sudah digunakan oleh Generus lain.",
    };
  }

  // Deactivate previous active card of the same participant as REPLACED
  const now = nowIso();
  const newCard: RfidCardRecord = {
    id: makeId("rfid"),
    cardUid: uid,
    uidNormalized: uid,
    cardFrequency: norm.cardFrequency,
    uidFormat: norm.uidFormat,
    cardType: input.cardType,
    readerType: input.readerType,
    generusId: participant.id,
    status: "ACTIVE",
    issuedAt: now,
    registeredBy: actor.username,
    notes: input.notes?.trim() || "Registrasi kartu aktif",
  };

  store.rfidCards = store.rfidCards.map((c) => {
    if (c.generusId === participant.id && c.status === "ACTIVE") {
      return {
        ...c,
        status: "REPLACED",
        revokedAt: now,
        deactivatedAt: now,
        deactivatedBy: actor.username,
        replacedByCardId: newCard.id,
        notes: `Diganti dengan kartu baru (${uid})`,
      };
    }
    return c;
  });

  store.rfidCards = [newCard, ...store.rfidCards];
  appendAudit(
    store,
    actor,
    "RFID_CARD_REGISTERED",
    newCard.id,
    `Kartu RFID/NFC '${uid}' (${norm.cardFrequency}) ditautkan ke ${participant.namaLengkap}.`,
  );
  savePresensiStore(store);
  return { ok: true, data: newCard };
}

export function replaceRfidCard(
  actor: PresensiActor,
  input: {
    oldCardId: string;
    newCardUid: string;
    markOldAsLost?: boolean;
    reason?: string;
    cardFrequency?: CardFrequencyBand;
    cardType?: string;
    readerType?: RfidReaderType;
  },
): { ok: boolean; data?: RfidCardRecord; error?: string } {
  if (!actor.permissions.canManageRfidCards) {
    return { ok: false, error: "Anda tidak memiliki izin mengganti kartu RFID/NFC." };
  }
  const store = getPresensiStore();
  const oldCard = store.rfidCards.find((c) => c.id === input.oldCardId);
  if (!oldCard) return { ok: false, error: "Kartu lama tidak ditemukan." };

  const cardOwner = getEnrichedParticipantsPool().find((j) => j.id === oldCard.generusId);
  if (cardOwner && !canActorAccessKelompok(actor, cardOwner.namaKelompok, cardOwner.namaDesa)) {
    return { ok: false, error: "Anda tidak berwenang mengganti kartu RFID peserta di luar wilayah Anda." };
  }

  const norm = normalizeRfidUid(input.newCardUid, {
    frequencyHint: input.cardFrequency,
    readerType: input.readerType,
  });
  if (!norm.ok) return { ok: false, error: norm.error || "UID kartu baru minimal 4 karakter." };
  const newUid = norm.normalized;

  const clash = store.rfidCards.find((c) => {
    if (c.status !== "ACTIVE" || c.generusId === oldCard.generusId) return false;
    const cn = normalizeRfidUid(c.uidNormalized || c.cardUid);
    return cn.ok && cn.normalized === newUid;
  });
  if (clash) {
    return { ok: false, error: "Kartu sudah digunakan oleh Generus lain." };
  }

  const now = nowIso();
  const newCard: RfidCardRecord = {
    id: makeId("rfid"),
    cardUid: newUid,
    uidNormalized: newUid,
    cardFrequency: norm.cardFrequency,
    uidFormat: norm.uidFormat,
    cardType: input.cardType,
    readerType: input.readerType,
    generusId: oldCard.generusId,
    status: "ACTIVE",
    issuedAt: now,
    registeredBy: actor.username,
    notes: input.reason?.trim() || "Penggantian kartu",
  };

  store.rfidCards = store.rfidCards.map((c) =>
    c.id === oldCard.id
      ? {
          ...c,
          status: input.markOldAsLost ? "LOST" : "REPLACED",
          revokedAt: now,
          deactivatedAt: now,
          deactivatedBy: actor.username,
          replacedByCardId: newCard.id,
          notes:
            input.reason?.trim() ||
            (input.markOldAsLost ? "Kartu hilang & diganti" : "Kartu diganti"),
        }
      : c,
  );
  store.rfidCards = [newCard, ...store.rfidCards];
  appendAudit(
    store,
    actor,
    "RFID_CARD_REPLACED",
    newCard.id,
    `Kartu '${oldCard.cardUid}' diganti dengan '${newUid}'.`,
  );
  savePresensiStore(store);
  return { ok: true, data: newCard };
}

export function revokeRfidCard(
  actor: PresensiActor,
  cardId: string,
  status: "LOST" | "REVOKED",
  reason: string,
): { ok: boolean; error?: string } {
  if (!actor.permissions.canManageRfidCards) {
    return { ok: false, error: "Anda tidak memiliki izin menonaktifkan kartu RFID." };
  }
  const store = getPresensiStore();
  const idx = store.rfidCards.findIndex((c) => c.id === cardId);
  if (idx === -1) return { ok: false, error: "Kartu RFID tidak ditemukan." };

  const cardOwner = getEnrichedParticipantsPool().find((j) => j.id === store.rfidCards[idx].generusId);
  if (cardOwner && !canActorAccessKelompok(actor, cardOwner.namaKelompok, cardOwner.namaDesa)) {
    return { ok: false, error: "Anda tidak berwenang menonaktifkan kartu RFID peserta di luar wilayah Anda." };
  }

  const now = nowIso();
  store.rfidCards[idx] = {
    ...store.rfidCards[idx],
    status,
    revokedAt: now,
    notes: reason.trim() || `Dinonaktifkan (${status})`,
  };

  appendAudit(
    store,
    actor,
    "RFID_CARD_REVOKED",
    cardId,
    `Kartu '${store.rfidCards[idx].cardUid}' dinonaktifkan (${status}): ${reason}.`,
  );
  savePresensiStore(store);
  return { ok: true };
}

function logRfidScan(
  store: PresensiUnifiedStore,
  entry: Omit<RfidScanLog, "id" | "scannedAt">,
): RfidScanLog {
  const log: RfidScanLog = {
    id: makeId("rlog"),
    ...entry,
    scannedAt: nowIso(),
  };
  store.rfidScanLogs = [log, ...store.rfidScanLogs].slice(0, 300);
  return log;
}

export function processRfidScan(
  actor: PresensiActor,
  input: {
    cardUid: string;
    eventId: string;
    deviceId?: string;
    waktuTap?: string;
    isOffline?: boolean;
    overrideCards?: RfidCardRecord[];
  },
): {
  ok: boolean;
  resultStatus: RfidScanResultStatus;
  message: string;
  transaction?: AttendanceTransaction;
  existingTransaction?: AttendanceTransaction;
  unregisteredUid?: string;
  participantName?: string;
  participantAlias?: string;
  participantGender?: "Laki-laki" | "Perempuan";
  participantId?: string;
} {
  const norm = normalizeRfidUid(input.cardUid);
  const uid = norm.ok ? norm.normalized : input.cardUid.trim();
  const store = getPresensiStore();
  const evt = store.events.find((e) => e.id === input.eventId);
  const device = input.deviceId
    ? store.devices.find((d) => d.id === input.deviceId || d.deviceCode === input.deviceId)
    : undefined;

  if (device) {
    const devIdx = store.devices.findIndex((d) => d.id === device.id);
    if (devIdx > -1) {
      store.devices[devIdx] = {
        ...store.devices[devIdx],
        lastSeenAt: nowIso(),
        connectivityStatus: "ONLINE",
      };
    }
  }

  if (!evt) {
    const msg = "Kegiatan aktif tidak ditemukan untuk pemindaian RFID.";
    logRfidScan(store, {
      cardUid: uid,
      deviceId: device?.id,
      deviceName: device?.namaPerangkat,
      result: "EVENT_CLOSED",
      message: msg,
    });
    savePresensiStore(store);
    return { ok: false, resultStatus: "EVENT_CLOSED", message: msg };
  }

  if (!canActorOperateEventAttendance(actor, evt)) {
    const msg = "Petugas tidak berwenang mengoperasikan presensi pada kegiatan ini.";
    logRfidScan(store, {
      cardUid: uid,
      eventId: evt.id,
      deviceId: device?.id,
      deviceName: device?.namaPerangkat,
      result: "UNAUTHORIZED",
      message: msg,
    });
    savePresensiStore(store);
    return { ok: false, resultStatus: "UNAUTHORIZED", message: msg };
  }

  if (!evt.enabledMethods.includes("RFID")) {
    const msg = `Metode RFID tidak diaktifkan pada kegiatan '${evt.namaKegiatan}'.`;
    logRfidScan(store, {
      cardUid: uid,
      eventId: evt.id,
      deviceId: device?.id,
      deviceName: device?.namaPerangkat,
      result: "METHOD_DISABLED",
      message: msg,
    });
    savePresensiStore(store);
    return { ok: false, resultStatus: "METHOD_DISABLED", message: msg };
  }

  // Strict normalized lookup on registered RFID/NFC cards (prefer server-synced list when provided)
  const cardSource =
    Array.isArray(input.overrideCards) && input.overrideCards.length > 0
      ? input.overrideCards
      : store.rfidCards;
  const cardsForUid = cardSource.filter((c) => {
    const cn = normalizeRfidUid(c.uidNormalized || c.cardUid);
    return (cn.ok && cn.normalized === uid) || c.cardUid === input.cardUid.trim();
  });
  if (cardsForUid.length === 0) {
    const msg = "Kartu belum terdaftar";
    logRfidScan(store, {
      cardUid: uid,
      eventId: evt.id,
      deviceId: device?.id,
      deviceName: device?.namaPerangkat,
      result: "UNREGISTERED_CARD",
      message: `${msg} (UID: ${uid})`,
    });
    savePresensiStore(store);
    return { ok: false, resultStatus: "UNREGISTERED_CARD", message: msg, unregisteredUid: uid };
  }

  const activeCard = cardsForUid.find((c) => c.status === "ACTIVE");
  if (!activeCard) {
    const inactive = cardsForUid[0];
    const msg = "Kartu tidak aktif";
    logRfidScan(store, {
      cardUid: uid,
      generusId: inactive.generusId,
      eventId: evt.id,
      deviceId: device?.id,
      deviceName: device?.namaPerangkat,
      result: "INACTIVE_CARD",
      message: `${msg} (${inactive.status})`,
    });
    savePresensiStore(store);
    return { ok: false, resultStatus: "INACTIVE_CARD", message: msg };
  }

  const jamaahStore = getJamaahStore();
  const participant = jamaahStore.jamaah.find(
    (j) => j.id === activeCard.generusId && !j.isDeleted && !j.isMerged,
  );
  if (!participant) {
    const msg = "Kartu tidak aktif (data peserta sudah dihapus/digabung).";
    logRfidScan(store, {
      cardUid: uid,
      eventId: evt.id,
      deviceId: device?.id,
      deviceName: device?.namaPerangkat,
      result: "INACTIVE_CARD",
      message: msg,
    });
    savePresensiStore(store);
    return { ok: false, resultStatus: "INACTIVE_CARD", message: msg };
  }

  savePresensiStore(store);
  const recordRes = recordUnifiedAttendance(actor, {
    eventId: evt.id,
    participantId: participant.id,
    method: "RFID",
    waktuTap: input.waktuTap,
    deviceId: device?.id || input.deviceId,
    isOffline: input.isOffline,
    validationMetadata: {
      cardId: activeCard.id,
      cardUid: activeCard.cardUid,
      deviceCode: device?.deviceCode,
    },
  });

  const latestStore = getPresensiStore();
  if (recordRes.duplicate) {
    const msg = `Sudah melakukan presensi (${participant.namaLengkap}).`;
    logRfidScan(latestStore, {
      cardUid: uid,
      generusId: participant.id,
      generusName: participant.namaLengkap,
      eventId: evt.id,
      deviceId: device?.id,
      deviceName: device?.namaPerangkat,
      result: "DUPLICATE_REJECTED",
      message: msg,
    });
    savePresensiStore(latestStore);
    return {
      ok: false,
      resultStatus: "DUPLICATE_REJECTED",
      message: msg,
      existingTransaction: recordRes.existingTransaction,
      participantId: participant.id,
      participantName: participant.namaLengkap,
      participantGender: participant.jenisKelamin,
    };
  }

  if (!recordRes.ok || !recordRes.transaction) {
    const resultStatus: RfidScanResultStatus = recordRes.error?.includes("sasaran")
      ? "NOT_IN_TARGET"
      : "EVENT_CLOSED";
    const msg = recordRes.error || "Gagal mencatat presensi RFID.";
    logRfidScan(latestStore, {
      cardUid: uid,
      generusId: participant.id,
      generusName: participant.namaLengkap,
      eventId: evt.id,
      deviceId: device?.id,
      deviceName: device?.namaPerangkat,
      result: resultStatus,
      message: msg,
    });
    savePresensiStore(latestStore);
    return { ok: false, resultStatus, message: msg };
  }

  const successMsg = `${participant.namaLengkap} tercatat ${recordRes.transaction.statusKehadiran} via RFID (${recordRes.transaction.waktuTap || "-"})`;
  logRfidScan(latestStore, {
    cardUid: uid,
    generusId: participant.id,
    generusName: participant.namaLengkap,
    eventId: evt.id,
    deviceId: device?.id,
    deviceName: device?.namaPerangkat,
    result: "SUCCESS",
    message: successMsg,
  });
  savePresensiStore(latestStore);

  return {
    ok: true,
    resultStatus: "SUCCESS",
    message: successMsg,
    transaction: recordRes.transaction,
    participantId: participant.id,
    participantName: participant.namaLengkap,
    participantAlias: participant.pronunciationAlias,
    participantGender: participant.jenisKelamin,
  };
}

// ============================================================================
// 6. REKAPITULASI, FILTER DASHBOARD & SINKRONISASI OFFLINE IDEMPOTEN
// ============================================================================

export function computeEventSummary(event: AttendanceEvent): AttendanceSummaryStats {
  const store = getPresensiStore();
  const targets = resolveEventTargetParticipants(event);
  const txs = store.transactions.filter((t) => t.eventId === event.id);
  const txMap = new Map(txs.map((t) => [t.participantId, t]));

  let hadir = 0;
  let terlambat = 0;
  let izin = 0;
  let sakit = 0;
  let alpa = 0;
  let belumPresensi = 0;
  const byMethod: Record<AttendanceMethod, number> = {
    MANUAL: 0,
    RFID: 0,
    FACE_RECOGNITION: 0,
  };

  targets.forEach((p) => {
    const tx = txMap.get(p.id);
    if (!tx) {
      if (event.status === "COMPLETED") {
        alpa++;
      } else {
        belumPresensi++;
      }
      return;
    }
    byMethod[tx.attendanceMethod] = (byMethod[tx.attendanceMethod] || 0) + 1;
    switch (tx.statusKehadiran) {
      case "HADIR":
        hadir++;
        break;
      case "TERLAMBAT":
        terlambat++;
        break;
      case "IZIN":
        izin++;
        break;
      case "SAKIT":
        sakit++;
        break;
      case "ALPA":
        alpa++;
        break;
      default:
        belumPresensi++;
    }
  });

  const totalTarget = targets.length;
  const persentaseKehadiran =
    totalTarget > 0 ? Math.round(((hadir + terlambat) / totalTarget) * 100) : 0;

  return {
    totalTarget,
    hadir,
    terlambat,
    izin,
    sakit,
    alpa,
    belumPresensi,
    persentaseKehadiran,
    byMethod,
  };
}

export function filterDashboardTransactions(
  actor: PresensiActor,
  filter: PresensiDashboardFilter,
): {
  events: AttendanceEvent[];
  transactions: AttendanceTransaction[];
  summary: AttendanceSummaryStats;
} {
  const store = getPresensiStore();
  const accessibleEvents = store.events.filter((evt) => {
    if (!canActorAccessEvent(actor, evt)) return false;
    if (filter.eventId && evt.id !== filter.eventId) return false;
    if (filter.activityTypeId && evt.activityTypeId !== filter.activityTypeId) return false;
    if (filter.startDate && evt.tanggal < filter.startDate) return false;
    if (filter.endDate && evt.tanggal > filter.endDate) return false;
    if (
      filter.desaName &&
      filter.desaName !== "ALL" &&
      evt.desaName &&
      evt.desaName !== filter.desaName
    ) {
      return false;
    }
    if (
      filter.kelompokName &&
      filter.kelompokName !== "ALL" &&
      evt.kelompokName &&
      evt.kelompokName !== filter.kelompokName
    ) {
      return false;
    }
    return true;
  });

  const eventIdSet = new Set(accessibleEvents.map((e) => e.id));
  const filteredTx = store.transactions.filter((t) => {
    if (!eventIdSet.has(t.eventId)) return false;
    if (filter.desaName && filter.desaName !== "ALL" && t.namaDesaAtTime !== filter.desaName) {
      return false;
    }
    if (
      filter.kelompokName &&
      filter.kelompokName !== "ALL" &&
      t.namaKelompokAtTime !== filter.kelompokName
    ) {
      return false;
    }
    if (filter.status && filter.status !== "ALL" && t.statusKehadiran !== filter.status) {
      return false;
    }
    if (filter.method && filter.method !== "ALL" && t.attendanceMethod !== filter.method) {
      return false;
    }
    if (filter.petugas && filter.petugas !== "ALL" && t.petugasUserId !== filter.petugas) {
      return false;
    }
    if (filter.participantId && t.participantId !== filter.participantId) {
      return false;
    }
    return true;
  });

  const byMethod: Record<AttendanceMethod, number> = {
    MANUAL: 0,
    RFID: 0,
    FACE_RECOGNITION: 0,
  };
  let hadir = 0;
  let terlambat = 0;
  let izin = 0;
  let sakit = 0;
  let alpa = 0;
  let belumPresensi = 0;

  filteredTx.forEach((t) => {
    byMethod[t.attendanceMethod] = (byMethod[t.attendanceMethod] || 0) + 1;
    if (t.statusKehadiran === "HADIR") hadir++;
    else if (t.statusKehadiran === "TERLAMBAT") terlambat++;
    else if (t.statusKehadiran === "IZIN") izin++;
    else if (t.statusKehadiran === "SAKIT") sakit++;
    else if (t.statusKehadiran === "ALPA") alpa++;
    else belumPresensi++;
  });

  // Compute accurate scoped target pool across accessible events (no artificial inflation or underestimation)
  let totalTarget = 0;
  const scopedTargetPairs = new Set<string>();
  const jamaahDesaMap = new Map(getJamaahStore().desas.map((d) => [d.id, d.nama]));

  accessibleEvents.forEach((evt) => {
    const targets = resolveEventTargetParticipants(evt);
    targets.forEach((p) => {
      const pDesa = jamaahDesaMap.get(p.desaId) || p.namaDesa || "";
      if (filter.desaName && filter.desaName !== "ALL" && pDesa !== filter.desaName) return;
      if (filter.kelompokName && filter.kelompokName !== "ALL" && p.namaKelompok !== filter.kelompokName) return;
      if (filter.participantId && p.id !== filter.participantId) return;
      scopedTargetPairs.add(`${evt.id}::${p.id}`);
    });
  });

  if (
    filter.eventId &&
    accessibleEvents.length === 1 &&
    (!filter.status || filter.status === "ALL") &&
    (!filter.method || filter.method === "ALL") &&
    (!filter.desaName || filter.desaName === "ALL") &&
    (!filter.kelompokName || filter.kelompokName === "ALL") &&
    (!filter.petugas || filter.petugas === "ALL") &&
    !filter.participantId
  ) {
    return {
      events: accessibleEvents,
      transactions: filteredTx,
      summary: computeEventSummary(accessibleEvents[0]),
    };
  }

  totalTarget = scopedTargetPairs.size > 0 ? scopedTargetPairs.size : filteredTx.length;
  if (
    (!filter.status || filter.status === "ALL") &&
    (!filter.method || filter.method === "ALL") &&
    (!filter.petugas || filter.petugas === "ALL") &&
    scopedTargetPairs.size > 0
  ) {
    const recordedPairSet = new Set(
      store.transactions
        .filter((t) => eventIdSet.has(t.eventId) && t.statusKehadiran !== "BELUM_ADA_KETERANGAN")
        .map((t) => `${t.eventId}::${t.participantId}`),
    );
    let missingCount = 0;
    scopedTargetPairs.forEach((pair) => {
      if (!recordedPairSet.has(pair)) missingCount++;
    });
    belumPresensi += missingCount;
  }

  const persentaseKehadiran =
    totalTarget > 0 ? Math.round(((hadir + terlambat) / totalTarget) * 100) : 0;

  return {
    events: accessibleEvents,
    transactions: filteredTx,
    summary: {
      totalTarget,
      hadir,
      terlambat,
      izin,
      sakit,
      alpa,
      belumPresensi,
      persentaseKehadiran,
      byMethod,
    },
  };
}

export function rollbackLocalTransaction(idempotencyKey: string): void {
  const store = getPresensiStore();
  const next = store.transactions.filter((t) => t.idempotencyKey !== idempotencyKey);
  if (next.length !== store.transactions.length) {
    store.transactions = next;
    savePresensiStore(store);
  }
}

export function getPendingSyncTransactions(): AttendanceTransaction[] {
  const store = getPresensiStore();
  return store.transactions.filter(
    (t) => t.syncStatus === "PENDING_SYNC",
  );
}

export function markTransactionsSynced(actor: PresensiActor, idempotencyKeys: string[]): number {
  const store = getPresensiStore();
  const keySet = new Set(idempotencyKeys);
  let syncedCount = 0;
  store.transactions = store.transactions.map((t) => {
    if (keySet.has(t.idempotencyKey) && t.syncStatus !== "SYNCED") {
      syncedCount++;
      return { ...t, syncStatus: "SYNCED", syncError: undefined, updatedAt: nowIso() };
    }
    return t;
  });
  if (syncedCount > 0) {
    store.lastSyncedAt = nowIso();
    appendAudit(
      store,
      actor,
      "SYNC_FLUSHED",
      "sync-queue",
      `${syncedCount} transaksi tersinkron ke server.`,
    );
    savePresensiStore(store);
  }
  return syncedCount;
}

export function markTransactionsFailed(
  actor: PresensiActor,
  idempotencyKeys: string[],
  reason: string,
): number {
  const store = getPresensiStore();
  const keySet = new Set(idempotencyKeys);
  let failedCount = 0;
  store.transactions = store.transactions.map((t) => {
    if (keySet.has(t.idempotencyKey) && t.syncStatus !== "SYNCED") {
      failedCount++;
      return { ...t, syncStatus: "FAILED", syncError: reason, updatedAt: nowIso() };
    }
    return t;
  });
  if (failedCount > 0) {
    appendAudit(
      store,
      actor,
      "SYNC_FLUSHED",
      "sync-queue-failed",
      `${failedCount} transaksi gagal disinkronkan ke server: ${reason}`,
    );
    savePresensiStore(store);
  }
  return failedCount;
}

export function recordExportAudit(
  actor: PresensiActor,
  format: "PDF" | "EXCEL",
  description: string,
): void {
  const store = getPresensiStore();
  appendAudit(store, actor, "EXPORT_GENERATED", format, description);
  savePresensiStore(store);
}

export function updateFaceSystemConfig(
  actor: PresensiActor,
  updates: Partial<PresensiSystemConfig>,
): { ok: boolean; config?: PresensiSystemConfig; error?: string } {
  if (!actor.permissions.canManageFaceConfig) {
    return {
      ok: false,
      error: "Hanya Super Admin yang dapat mengubah konfigurasi Face Recognition.",
    };
  }
  const store = getPresensiStore();
  store.config = {
    ...store.config,
    ...updates,
    faceConfidenceThreshold: Math.min(
      0.95,
      Math.max(0.4, updates.faceConfidenceThreshold ?? store.config.faceConfidenceThreshold),
    ),
    biometricRetentionDays: Math.max(
      30,
      updates.biometricRetentionDays ?? store.config.biometricRetentionDays,
    ),
  };
  appendAudit(
    store,
    actor,
    "CONFIG_CHANGED",
    "face-config",
    "Konfigurasi Face Recognition & retensi diperbarui.",
    updates as Record<string, unknown>,
  );
  savePresensiStore(store);
  return { ok: true, config: store.config };
}

// ============================================================================
// 9. MANAJEMEN SESI PRESENSI & ANTI-DUPLIKASI SESI
// ============================================================================

export function upsertLocalSession(session: AttendanceSessionRecord): AttendanceSessionRecord {
  const store = getPresensiStore();
  const list = Array.isArray(store.sessions) ? [...store.sessions] : [];
  const idx = list.findIndex((s) => s.id === session.id);
  if (idx >= 0) {
    list[idx] = session;
  } else {
    list.unshift(session);
  }
  store.sessions = list.slice(0, 200);
  savePresensiStore(store);
  return session;
}

export function listScopedSessionsForActor(actor: PresensiActor): AttendanceSessionRecord[] {
  const store = getPresensiStore();
  const eventsById = new Map(store.events.map((e) => [e.id, e]));
  const jamaahStore = getJamaahStore();
  const klpById = new Map(jamaahStore.kelompoks.map((k) => [k.id, k]));
  const desaById = new Map(jamaahStore.desas.map((d) => [d.id, d]));

  return (store.sessions || [])
    .filter((sess) => {
      const evt = eventsById.get(sess.kegiatanId);
      if (evt) return canActorAccessEvent(actor, evt);
      if (isDaerahLevelActor(actor)) return true;
      if (actor.roleLevel === "ADMIN_DESA") {
        const desa = sess.desaId ? desaById.get(sess.desaId) : undefined;
        return canActorAccessDesa(actor, desa?.nama);
      }
      if (actor.roleLevel === "ADMIN_KELOMPOK" || actor.roleLevel === "PENGAJAR") {
        const klp = sess.kelompokId ? klpById.get(sess.kelompokId) : undefined;
        const desa = sess.desaId ? desaById.get(sess.desaId) : undefined;
        return canActorAccessKelompok(actor, klp?.namaKelompok, desa?.nama);
      }
      return sess.startedBy === actor.username;
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function findResumableSessionForActor(
  actor: PresensiActor,
  options?: { scope?: EventScope; eventId?: string; activityTypeId?: string; tanggal?: string },
): AttendanceSessionRecord | undefined {
  const scoped = listScopedSessionsForActor(actor);
  return scoped.find((sess) => {
    if (sess.status !== "PREPARATION" && sess.status !== "ACTIVE" && sess.status !== "PAUSED") {
      return false;
    }
    if (options?.eventId && sess.kegiatanId !== options.eventId) return false;
    if (options?.scope && sess.cakupan !== options.scope) return false;
    if (options?.activityTypeId && sess.activityTypeId && sess.activityTypeId !== options.activityTypeId) {
      return false;
    }
    if (options?.tanggal && sess.tanggalKegiatan && sess.tanggalKegiatan !== options.tanggal) {
      return false;
    }
    return true;
  });
}

export function startOrResumeLocalSession(
  actor: PresensiActor,
  event: AttendanceEvent,
  options?: {
    method?: AttendanceMethod;
    deviceId?: string;
    deviceLabel?: string;
    initialStatus?: AttendanceSessionStatus;
  },
): { ok: boolean; session?: AttendanceSessionRecord; resumed?: boolean; error?: string } {
  if (!canActorOperateEventAttendance(actor, event)) {
    return {
      ok: false,
      error: "Anda tidak memiliki izin membuka sesi presensi untuk kegiatan di luar wilayah Anda.",
    };
  }

  const existing = findResumableSessionForActor(actor, { eventId: event.id });
  const now = nowIso();

  if (existing) {
    const updated: AttendanceSessionRecord = {
      ...existing,
      status: existing.status === "PREPARATION" ? (options?.initialStatus || "ACTIVE") : existing.status,
      actualStartedAt: existing.actualStartedAt || (existing.status !== "PREPARATION" ? existing.startedAt : now),
      lastHeartbeatAt: now,
      updatedAt: now,
    };
    upsertLocalSession(updated);
    return { ok: true, session: updated, resumed: true };
  }

  const status = options?.initialStatus || "ACTIVE";
  const created: AttendanceSessionRecord = {
    id: makeId("sess"),
    kegiatanId: event.id,
    activityTypeId: event.activityTypeId,
    namaKegiatanSnapshot: event.catalogSnapshotNama || event.namaKegiatan,
    tanggalKegiatan: event.tanggal,
    tanggalSelesai: event.tanggalSelesai || event.tanggal,
    jamMulai: event.waktuMulai,
    jamSelesai: event.waktuSelesai,
    isOvernight: Boolean(event.isOvernight),
    cakupan: event.cakupan,
    desaId: event.desaId,
    kelompokId: event.kelompokId,
    method: options?.method || "FACE_RECOGNITION",
    status,
    deviceId: options?.deviceId || "web-kiosk",
    deviceLabel: options?.deviceLabel || "Perangkat Presensi Web",
    startedBy: actor.username,
    startedAt: now,
    actualStartedAt: status === "ACTIVE" ? now : undefined,
    unrecognizedCount: 0,
    lastHeartbeatAt: now,
    createdAt: now,
    updatedAt: now,
  };
  upsertLocalSession(created);
  return { ok: true, session: created, resumed: false };
}

export function updateLocalSessionStatus(
  actor: PresensiActor,
  sessionId: string,
  status: AttendanceSessionStatus,
  unrecognizedCount?: number,
): { ok: boolean; session?: AttendanceSessionRecord; error?: string } {
  const store = getPresensiStore();
  const list = Array.isArray(store.sessions) ? store.sessions : [];
  const existing = list.find((s) => s.id === sessionId);
  if (!existing) {
    return { ok: false, error: "Sesi presensi tidak ditemukan." };
  }
  const evt = store.events.find((e) => e.id === existing.kegiatanId);
  if (evt && !canActorOperateEventAttendance(actor, evt)) {
    return { ok: false, error: "Anda tidak berwenang mengubah sesi presensi wilayah lain." };
  }
  const now = nowIso();
  const next: AttendanceSessionRecord = {
    ...existing,
    status,
    actualStartedAt: existing.actualStartedAt || (status === "ACTIVE" ? now : undefined),
    pausedAt: status === "PAUSED" ? now : existing.pausedAt,
    endedAt: status === "ENDED" ? now : existing.endedAt,
    actualEndedAt: status === "ENDED" ? now : existing.actualEndedAt,
    endedBy: status === "ENDED" ? actor.username : existing.endedBy,
    unrecognizedCount:
      typeof unrecognizedCount === "number" ? unrecognizedCount : existing.unrecognizedCount,
    lastHeartbeatAt: now,
    updatedAt: now,
  };
  upsertLocalSession(next);
  return { ok: true, session: next };
}
