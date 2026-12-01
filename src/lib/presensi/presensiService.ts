// ============================================================================
// UNIFIED MULTI-METHOD PPG ATTENDANCE SERVICE
// Single source of truth for Activity Master, Events, Manual/RFID/Face
// Attendance Recording, Anti-Duplication, Corrections, Devices, & Audit Trail.
// Consumes existing Jamaah/Generus database (no separate participant DB).
// ============================================================================

import { getPresensi, savePresensi, type Presensi as LegacyPresensi } from "../mockData";
import { loadData, saveData } from "../mockDataHelper";
import { getJakartaTodayIso } from "../jamaah/ageAndPeriod";
import {
  enrichJamaahList,
  getJamaahStore,
  normalizeDesaNameStr,
  normalizeGroupName,
} from "../jamaah/jamaahService";
import type { JamaahEnriched } from "../jamaah/types";
import {
  canActorAccessEvent,
  canActorAccessKelompok,
  canActorManageEvent,
  canActorOperateEventAttendance,
  isDaerahLevelActor,
  type PresensiActor,
} from "./rbac";
import {
  ATTENDANCE_METHOD_PRESET_MAP,
  type AttendanceCorrectionRecord,
  type AttendanceDevice,
  type AttendanceEvent,
  type AttendanceMethod,
  type AttendanceMethodPreset,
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
  const now = new Date();
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}

function toMinutes(hhmm?: string): number | null {
  if (!hhmm || !/^\d{1,2}:\d{2}$/.test(hhmm.trim())) return null;
  const [h, m] = hhmm.trim().split(":").map(Number);
  return h * 60 + m;
}

const DEFAULT_ACTIVITY_TYPES: MasterActivityType[] = [
  // PENGAJIAN
  {
    id: "act-pengajian-kelompok",
    kode: "PGJ-KLP",
    nama: "Pengajian kelompok",
    kategori: "PENGAJIAN",
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "RFID", "FACE_RECOGNITION"],
    defaultToleransiMenit: 10,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "act-pengajian-desa",
    kode: "PGJ-DESA",
    nama: "Pengajian desa",
    kategori: "PENGAJIAN",
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "RFID", "FACE_RECOGNITION"],
    defaultToleransiMenit: 15,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "act-pengajian-daerah",
    kode: "PGJ-DAERAH",
    nama: "Pengajian daerah",
    kategori: "PENGAJIAN",
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "RFID", "FACE_RECOGNITION"],
    defaultToleransiMenit: 15,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "act-pengajian-umum",
    kode: "PGJ-UMUM",
    nama: "Pengajian umum",
    kategori: "PENGAJIAN",
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "RFID"],
    defaultToleransiMenit: 15,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "act-pengajian-khusus",
    kode: "PGJ-KHUSUS",
    nama: "Pengajian khusus",
    kategori: "PENGAJIAN",
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "RFID", "FACE_RECOGNITION"],
    defaultToleransiMenit: 10,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  // ORGANISASI
  {
    id: "act-org-musyawarah",
    kode: "ORG-MUSY",
    nama: "Musyawarah",
    kategori: "ORGANISASI",
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "RFID"],
    defaultToleransiMenit: 15,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "act-org-rakor",
    kode: "ORG-RAKOR",
    nama: "Rapat koordinasi",
    kategori: "ORGANISASI",
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "RFID"],
    defaultToleransiMenit: 10,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "act-org-pembinaan",
    kode: "ORG-BINA",
    nama: "Pembinaan",
    kategori: "ORGANISASI",
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "RFID"],
    defaultToleransiMenit: 15,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "act-org-monev",
    kode: "ORG-MONEV",
    nama: "Monitoring dan evaluasi",
    kategori: "ORGANISASI",
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "RFID"],
    defaultToleransiMenit: 10,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "act-org-pelatihan",
    kode: "ORG-LATIH",
    nama: "Pelatihan",
    kategori: "ORGANISASI",
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "RFID", "FACE_RECOGNITION"],
    defaultToleransiMenit: 15,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "act-org-kepanitiaan",
    kode: "ORG-PANITIA",
    nama: "Kepanitiaan",
    kategori: "ORGANISASI",
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "RFID"],
    defaultToleransiMenit: 15,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  // KEGIATAN LAINNYA
  {
    id: "act-lain-sosial",
    kode: "KGT-SOSIAL",
    nama: "Kegiatan sosial",
    kategori: "KEGIATAN_LAINNYA",
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "RFID"],
    defaultToleransiMenit: 15,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "act-lain-pendidikan",
    kode: "KGT-DIDIK",
    nama: "Kegiatan pendidikan",
    kategori: "KEGIATAN_LAINNYA",
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "RFID", "FACE_RECOGNITION"],
    defaultToleransiMenit: 10,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "act-lain-keagamaan",
    kode: "KGT-AGAMA",
    nama: "Kegiatan keagamaan",
    kategori: "KEGIATAN_LAINNYA",
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "RFID"],
    defaultToleransiMenit: 15,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "act-lain-khusus",
    kode: "KGT-KHUSUS",
    nama: "Kegiatan khusus",
    kategori: "KEGIATAN_LAINNYA",
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "RFID", "FACE_RECOGNITION"],
    defaultToleransiMenit: 15,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

const DEFAULT_CONFIG: PresensiSystemConfig = {
  faceRecognitionGlobalApproved: false, // Disabled in production until testing & privacy sign-off complete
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
      namaKegiatan: "Pengajian Rutin Kelompok",
      activityTypeId: "act-pengajian-kelompok",
      jenisKegiatanNama: "Pengajian kelompok",
      kategori: "PENGAJIAN",
      deskripsi: "Pengajian rutin generus tingkat kelompok",
      tanggal: today,
      waktuMulai: "16:00",
      waktuSelesai: "17:30",
      toleransiMenit: 10,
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
      methodPreset: "MANUAL_RFID",
      enabledMethods: ["MANUAL", "RFID"],
      faceRecognitionApproved: false,
      allowedDeviceIds: ["dev-rfid-usb-01", "dev-rfid-gw-01"],
      status: "OPEN",
      createdBy: "system",
      updatedBy: "system",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: `evt-${today}-daerah-1`,
      namaKegiatan: "Pengajian Daerah Magetan Timur",
      activityTypeId: "act-pengajian-daerah",
      jenisKegiatanNama: "Pengajian daerah",
      kategori: "PENGAJIAN",
      deskripsi: "Pengajian gabungan seluruh desa di Daerah Magetan Timur",
      tanggal: today,
      waktuMulai: "19:30",
      waktuSelesai: "21:30",
      toleransiMenit: 15,
      lokasi: "Masjid Agung Magetan Timur",
      cakupan: "DAERAH",
      penyelenggara: "PPG Daerah Magetan Timur",
      penanggungJawab: "Admin Daerah",
      petugasUsernames: ["admin", "daerah"],
      sasaranKategori: ["Caberawit", "Pra Remaja", "Muda-mudi", "Usia Nikah", "Jama'ah Dewasa"],
      methodPreset: "MANUAL_RFID",
      enabledMethods: ["MANUAL", "RFID"],
      faceRecognitionApproved: false,
      allowedDeviceIds: ["dev-rfid-usb-01", "dev-rfid-gw-01"],
      status: "SCHEDULED",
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

export function getPresensiStore(): PresensiUnifiedStore {
  const existing = loadData<PresensiUnifiedStore | null>(KEY_PRESENSI_STORE, null);
  if (existing && Array.isArray(existing.activityTypes) && existing.activityTypes.length > 0) {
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

  savePresensiStore(merged);
  return merged;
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

export function listActivityTypes(includeInactive = false): MasterActivityType[] {
  const store = getPresensiStore();
  return includeInactive ? store.activityTypes : store.activityTypes.filter((a) => a.isActive);
}

export function saveActivityType(
  actor: PresensiActor,
  input: Omit<MasterActivityType, "id" | "createdAt" | "updatedAt"> & { id?: string },
): { ok: boolean; data?: MasterActivityType; error?: string } {
  if (!actor.permissions.canManageMasterActivities) {
    return { ok: false, error: "Hanya Super Admin yang dapat mengelola Master Jenis Kegiatan." };
  }
  const nama = input.nama.trim();
  const kode = input.kode.trim().toUpperCase();
  if (nama.length < 3) {
    return { ok: false, error: "Nama jenis kegiatan minimal 3 karakter." };
  }
  if (!kode) {
    return { ok: false, error: "Kode jenis kegiatan wajib diisi." };
  }
  const store = getPresensiStore();
  const now = nowIso();
  const existingIdx = input.id ? store.activityTypes.findIndex((a) => a.id === input.id) : -1;

  const duplicateKode = store.activityTypes.find(
    (a) => a.kode.toUpperCase() === kode && a.id !== input.id,
  );
  if (duplicateKode) {
    return { ok: false, error: `Kode '${kode}' sudah digunakan oleh '${duplicateKode.nama}'.` };
  }

  let saved: MasterActivityType;
  if (existingIdx > -1) {
    saved = {
      ...store.activityTypes[existingIdx],
      ...input,
      kode,
      nama,
      allowedMethods: input.allowedMethods.length > 0 ? input.allowedMethods : ["MANUAL"],
      updatedAt: now,
    };
    store.activityTypes[existingIdx] = saved;
  } else {
    saved = {
      id: makeId("act"),
      kode,
      nama,
      kategori: input.kategori,
      butuhPresensi: input.butuhPresensi,
      allowedMethods: input.allowedMethods.length > 0 ? input.allowedMethods : ["MANUAL"],
      defaultToleransiMenit: Math.max(0, input.defaultToleransiMenit ?? 10),
      isActive: input.isActive,
      deskripsi: input.deskripsi,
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
    `Master jenis kegiatan '${saved.nama}' disimpan.`,
  );
  savePresensiStore(store);
  return { ok: true, data: saved };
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
    namaKegiatan: string;
    activityTypeId: string;
    deskripsi?: string;
    tanggal: string;
    waktuMulai: string;
    waktuSelesai: string;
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
  },
): { ok: boolean; data?: AttendanceEvent; error?: string } {
  if (!actor.permissions.canManageEvents) {
    return { ok: false, error: "Peran Anda tidak memiliki izin mengelola kegiatan." };
  }

  // Enforce scope boundaries
  if (input.cakupan === "DAERAH" && !isDaerahLevelActor(actor)) {
    return {
      ok: false,
      error: "Hanya Super Admin atau Admin Daerah yang dapat membuat kegiatan tingkat Daerah.",
    };
  }
  if (input.cakupan === "DESA" && actor.roleLevel === "ADMIN_KELOMPOK") {
    return { ok: false, error: "Admin Kelompok tidak dapat membuat kegiatan tingkat Desa." };
  }

  const store = getPresensiStore();
  const jamaahStore = getJamaahStore();
  const activityType = store.activityTypes.find((a) => a.id === input.activityTypeId);
  if (!activityType || !activityType.isActive) {
    return { ok: false, error: "Jenis kegiatan tidak valid atau sedang dinonaktifkan." };
  }

  const resolvedKelompokName =
    input.cakupan === "KELOMPOK"
      ? actor.roleLevel === "ADMIN_KELOMPOK"
        ? actor.kelompokName
        : normalizeGroupName(input.kelompokName || "")
      : undefined;

  const klpRecord = resolvedKelompokName
    ? jamaahStore.kelompoks.find(
        (k) => k.namaKelompok.toLowerCase() === resolvedKelompokName.toLowerCase(),
      )
    : undefined;

  const resolvedDesaName =
    input.cakupan === "DAERAH"
      ? undefined
      : actor.roleLevel === "ADMIN_DESA"
        ? actor.desaName
        : klpRecord
          ? jamaahStore.desas.find((d) => d.id === klpRecord.desaId)?.nama
          : input.desaName
            ? normalizeDesaNameStr(input.desaName)
            : actor.desaName;

  const desaRecord = resolvedDesaName
    ? jamaahStore.desas.find((d) => d.nama.toLowerCase() === resolvedDesaName.toLowerCase())
    : undefined;

  if (input.cakupan === "KELOMPOK" && !resolvedKelompokName) {
    return { ok: false, error: "Kelompok wajib dipilih untuk kegiatan cakupan Kelompok." };
  }
  if (input.cakupan === "DESA" && !resolvedDesaName) {
    return { ok: false, error: "Desa wajib dipilih untuk kegiatan cakupan Desa." };
  }

  // Determine active methods from preset, enforcing face recognition readiness gate
  const presetMethods = ATTENDANCE_METHOD_PRESET_MAP[input.methodPreset].methods;
  const faceApproved =
    Boolean(input.faceRecognitionApproved) && store.config.faceRecognitionGlobalApproved;
  const enabledMethods = presetMethods.filter((m) => m !== "FACE_RECOGNITION" || faceApproved);
  if (enabledMethods.length === 0) {
    enabledMethods.push("MANUAL");
  }

  const now = nowIso();
  const existingIdx = input.id ? store.events.findIndex((e) => e.id === input.id) : -1;

  if (existingIdx > -1) {
    if (!canActorManageEvent(actor, store.events[existingIdx])) {
      return { ok: false, error: "Anda tidak berwenang mengubah kegiatan di luar wilayah Anda." };
    }
  }

  const eventObj: AttendanceEvent = {
    id: existingIdx > -1 ? store.events[existingIdx].id : makeId("evt"),
    namaKegiatan: input.namaKegiatan.trim(),
    activityTypeId: activityType.id,
    jenisKegiatanNama: activityType.nama,
    kategori: activityType.kategori,
    deskripsi: (input.deskripsi || "").trim(),
    tanggal: input.tanggal,
    waktuMulai: input.waktuMulai,
    waktuSelesai: input.waktuSelesai,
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
    status: input.status || (existingIdx > -1 ? store.events[existingIdx].status : "OPEN"),
    createdBy: existingIdx > -1 ? store.events[existingIdx].createdBy : actor.username,
    updatedBy: actor.username,
    createdAt: existingIdx > -1 ? store.events[existingIdx].createdAt : now,
    updatedAt: now,
  };

  if (existingIdx > -1) {
    store.events[existingIdx] = eventObj;
    appendAudit(
      store,
      actor,
      "EVENT_UPDATED",
      eventObj.id,
      `Kegiatan '${eventObj.namaKegiatan}' diperbarui.`,
    );
  } else {
    store.events = [eventObj, ...store.events];
    appendAudit(
      store,
      actor,
      "EVENT_CREATED",
      eventObj.id,
      `Kegiatan '${eventObj.namaKegiatan}' dibuat.`,
    );
  }

  savePresensiStore(store);
  return { ok: true, data: eventObj };
}

export function changeEventStatus(
  actor: PresensiActor,
  eventId: string,
  nextStatus: EventStatus,
): { ok: boolean; data?: AttendanceEvent; error?: string } {
  const store = getPresensiStore();
  const idx = store.events.findIndex((e) => e.id === eventId);
  if (idx === -1) return { ok: false, error: "Kegiatan tidak ditemukan." };
  const evt = store.events[idx];
  if (!canActorManageEvent(actor, evt)) {
    return { ok: false, error: "Anda tidak berwenang mengubah status kegiatan ini." };
  }

  if (nextStatus === "COMPLETED") {
    return completeEventAndFinalizeAlpa(actor, eventId);
  }

  store.events[idx] = {
    ...evt,
    status: nextStatus,
    updatedBy: actor.username,
    updatedAt: nowIso(),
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
  if (evt.status === "CANCELLED" || evt.status === "COMPLETED") {
    return {
      ok: false,
      error: `Kegiatan berstatus '${evt.status}'. Pencatatan presensi baru tidak diperbolehkan; gunakan menu Koreksi Data jika ada revisi.`,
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
  if (evt.status === "SCHEDULED" || evt.status === "OPEN") {
    const evtIdx = store.events.findIndex((e) => e.id === evt.id);
    if (evtIdx > -1) {
      store.events[evtIdx] = { ...evt, status: "IN_PROGRESS", updatedAt: now };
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
  input: { cardUid: string; generusId: string; notes?: string },
): { ok: boolean; data?: RfidCardRecord; error?: string } {
  if (!actor.permissions.canManageRfidCards) {
    return { ok: false, error: "Anda tidak memiliki izin mengelola kartu RFID." };
  }
  const uid = input.cardUid.trim();
  if (uid.length < 4) {
    return { ok: false, error: "UID kartu RFID minimal 4 karakter." };
  }

  const jamaahStore = getJamaahStore();
  const participant = getEnrichedParticipantsPool().find((j) => j.id === input.generusId);
  if (!participant) {
    return { ok: false, error: "Peserta tidak ditemukan di database jamaah/generus." };
  }
  if (!canActorAccessKelompok(actor, participant.namaKelompok)) {
    return {
      ok: false,
      error: "Anda tidak berwenang menautkan kartu untuk peserta di luar wilayah Anda.",
    };
  }

  const store = getPresensiStore();
  // Prevent 1 active card linked to multiple active participants
  const uidActiveOnOther = store.rfidCards.find(
    (c) => c.cardUid === uid && c.status === "ACTIVE" && c.generusId !== participant.id,
  );
  if (uidActiveOnOther) {
    const owner = jamaahStore.jamaah.find((j) => j.id === uidActiveOnOther.generusId);
    return {
      ok: false,
      error: `Kartu UID '${uid}' masih aktif digunakan oleh ${owner?.namaLengkap || uidActiveOnOther.generusId}.`,
    };
  }

  // Deactivate previous active card of the same participant as REPLACED
  const now = nowIso();
  const newCard: RfidCardRecord = {
    id: makeId("rfid"),
    cardUid: uid,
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
    `Kartu RFID '${uid}' ditautkan ke ${participant.namaLengkap}.`,
  );
  savePresensiStore(store);
  return { ok: true, data: newCard };
}

export function replaceRfidCard(
  actor: PresensiActor,
  input: { oldCardId: string; newCardUid: string; markOldAsLost?: boolean; reason?: string },
): { ok: boolean; data?: RfidCardRecord; error?: string } {
  if (!actor.permissions.canManageRfidCards) {
    return { ok: false, error: "Anda tidak memiliki izin mengganti kartu RFID." };
  }
  const store = getPresensiStore();
  const oldCard = store.rfidCards.find((c) => c.id === input.oldCardId);
  if (!oldCard) return { ok: false, error: "Kartu lama tidak ditemukan." };

  const newUid = input.newCardUid.trim();
  if (newUid.length < 4) return { ok: false, error: "UID kartu baru minimal 4 karakter." };

  const clash = store.rfidCards.find(
    (c) => c.cardUid === newUid && c.status === "ACTIVE" && c.generusId !== oldCard.generusId,
  );
  if (clash) {
    return { ok: false, error: `UID kartu baru '${newUid}' sedang dipakai peserta lain.` };
  }

  const now = nowIso();
  const newCard: RfidCardRecord = {
    id: makeId("rfid"),
    cardUid: newUid,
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
  },
): {
  ok: boolean;
  resultStatus: RfidScanResultStatus;
  message: string;
  transaction?: AttendanceTransaction;
  existingTransaction?: AttendanceTransaction;
  unregisteredUid?: string;
} {
  const uid = input.cardUid.trim();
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

  // Strict lookup on registered RFID cards (never confuse NIS as physical RFID UID)
  const cardsForUid = store.rfidCards.filter((c) => c.cardUid === uid);
  if (cardsForUid.length === 0) {
    const msg = `Kartu RFID UID '${uid}' belum terdaftar di database.`;
    logRfidScan(store, {
      cardUid: uid,
      eventId: evt.id,
      deviceId: device?.id,
      deviceName: device?.namaPerangkat,
      result: "UNREGISTERED_CARD",
      message: msg,
    });
    savePresensiStore(store);
    return { ok: false, resultStatus: "UNREGISTERED_CARD", message: msg, unregisteredUid: uid };
  }

  const activeCard = cardsForUid.find((c) => c.status === "ACTIVE");
  if (!activeCard) {
    const inactive = cardsForUid[0];
    const msg = `Kartu RFID '${uid}' berstatus ${inactive.status} dan tidak dapat digunakan.`;
    logRfidScan(store, {
      cardUid: uid,
      generusId: inactive.generusId,
      eventId: evt.id,
      deviceId: device?.id,
      deviceName: device?.namaPerangkat,
      result: "INACTIVE_CARD",
      message: msg,
    });
    savePresensiStore(store);
    return { ok: false, resultStatus: "INACTIVE_CARD", message: msg };
  }

  const jamaahStore = getJamaahStore();
  const participant = jamaahStore.jamaah.find((j) => j.id === activeCard.generusId);
  if (!participant) {
    const msg = "Data peserta pemilik kartu RFID tidak ditemukan.";
    logRfidScan(store, {
      cardUid: uid,
      eventId: evt.id,
      deviceId: device?.id,
      deviceName: device?.namaPerangkat,
      result: "UNREGISTERED_CARD",
      message: msg,
    });
    savePresensiStore(store);
    return { ok: false, resultStatus: "UNREGISTERED_CARD", message: msg };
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
    const msg = recordRes.error || `${participant.namaLengkap} sudah check-in sebelumnya.`;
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

  // Total target: if single event selected, use its target pool; otherwise sum unique target counts
  let totalTarget = filteredTx.length;
  if (filter.eventId && accessibleEvents.length === 1) {
    const evtSummary = computeEventSummary(accessibleEvents[0]);
    if (
      (!filter.status || filter.status === "ALL") &&
      (!filter.method || filter.method === "ALL") &&
      (!filter.desaName || filter.desaName === "ALL") &&
      (!filter.kelompokName || filter.kelompokName === "ALL")
    ) {
      return {
        events: accessibleEvents,
        transactions: filteredTx,
        summary: evtSummary,
      };
    }
    totalTarget = evtSummary.totalTarget;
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

export function getPendingSyncTransactions(): AttendanceTransaction[] {
  const store = getPresensiStore();
  return store.transactions.filter(
    (t) => t.syncStatus === "PENDING_SYNC" || t.syncStatus === "FAILED",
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
