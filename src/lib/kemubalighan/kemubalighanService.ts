// ============================================================================
// MODUL KEMUBALIGHAN PPG MAGTIM — CORE SERVICE ENGINE
// Handles:
//   * Exact 18-month MT date math & 3-month pre-purna request window (Asia/Jakarta)
//   * Unique Mubaligh identity separated from MT & MS assignments (allows dual MT+MS)
//   * Kelompok <-> Daerah Magtim MT requests (multiple, multi-need, staged placement)
//   * Immutable Assignment History & Idempotent Notifications
// ============================================================================

import { getRawCacheItem, loadData, saveData } from "../mockDataHelper";
import { getUserDetails } from "../mockData";
import { getJakartaTodayIso } from "../jamaah/ageAndPeriod";
import {
  formatDesaDisplayName,
  formatKelompokDisplayName,
} from "../jamaah/displayFormat";
import {
  getJamaahStore,
  normalizeDesaNameStr,
  normalizeGroupName,
} from "../jamaah/jamaahService";
import type {
  KemubalighanActorContext,
  KemubalighanConfig,
  KemubalighanNotificationRecord,
  KemubalighanStore,
  MsAssignmentRecord,
  MtApplicationNeedRecord,
  MtApplicationRecord,
  MtApplicationStatus,
  MtAssignmentRecord,
  MtAssignmentStatus,
  MubalighAssignmentHistoryRecord,
  MubalighProfileRecord,
} from "./types";

const KEMUBALIGHAN_STORAGE_KEY = "sim_tpq_kemubalighan_v1";

function nowIso(): string {
  return new Date().toISOString();
}

function makeUid(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

// ============================================================================
// EXACT CALENDAR DATE MATH (NO TIMEZONE DRIFT, LEAP-YEAR & EOM SAFE)
// ============================================================================

function daysInMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

export function addMonthsExactIso(dateIso: string, deltaMonths: number): string {
  const m = String(dateIso || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) {
    throw new Error("INVALID_DATE: Tanggal wajib berformat YYYY-MM-DD.");
  }
  const origYear = Number(m[1]);
  const origMonth = Number(m[2]); // 1..12
  const origDay = Number(m[3]);

  const totalMonths = origYear * 12 + (origMonth - 1) + deltaMonths;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth0 = ((totalMonths % 12) + 12) % 12; // 0..11
  const targetMonth = targetMonth0 + 1;
  const maxDay = daysInMonth(targetYear, targetMonth);
  const clampedDay = Math.min(origDay, maxDay);

  return `${targetYear}-${String(targetMonth).padStart(2, "0")}-${String(clampedDay).padStart(2, "0")}`;
}

export function calculateMtDates(
  tanggalMulai: string,
  durationMonths = 18,
  windowBeforeMonths = 3
): {
  bulanMulai: number;
  tahunMulai: number;
  durasiBulan: number;
  estimasiPurna: string;
  tanggalBukaPermohonan: string;
} {
  const m = String(tanggalMulai || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) {
    throw new Error("INVALID_START_DATE: Tanggal mulai tugas wajib berformat YYYY-MM-DD.");
  }
  const tahunMulai = Number(m[1]);
  const bulanMulai = Number(m[2]);
  const estimasiPurna = addMonthsExactIso(tanggalMulai, durationMonths);
  const tanggalBukaPermohonan = addMonthsExactIso(estimasiPurna, -windowBeforeMonths);
  return {
    bulanMulai,
    tahunMulai,
    durasiBulan: durationMonths,
    estimasiPurna,
    tanggalBukaPermohonan,
  };
}

export function computeEffectiveMtStatus(
  assignment: MtAssignmentRecord,
  store: Pick<KemubalighanStore, "config">,
  todayIso: string = getJakartaTodayIso()
): MtAssignmentStatus {
  if (assignment.statusPenugasan === "PURNA" || Boolean(assignment.tanggalPurnaAktual)) {
    return "PURNA";
  }
  if (
    assignment.statusPenugasan === "NONAKTIF" ||
    assignment.statusPenugasan === "CALON_PENEMPATAN" ||
    assignment.statusPenugasan === "DALAM_PROSES_PURNA"
  ) {
    return assignment.statusPenugasan;
  }
  const openIso = addMonthsExactIso(
    assignment.estimasiPurna,
    -(store.config?.requestWindowBeforeMonths || 3)
  );
  if (todayIso >= assignment.estimasiPurna) {
    return "MENUNGGU_PENGGANTI";
  }
  if (todayIso >= openIso) {
    return "MENDEKATI_PURNA";
  }
  return "AKTIF";
}

export function isMtApplicationWindowOpen(
  assignment: MtAssignmentRecord,
  store: Pick<KemubalighanStore, "config" | "applications">,
  todayIso: string = getJakartaTodayIso()
): {
  open: boolean;
  windowOpenDate: string;
  reason: string;
} {
  const windowOpenDate = addMonthsExactIso(
    assignment.estimasiPurna,
    -(store.config?.requestWindowBeforeMonths || 3)
  );
  if (assignment.statusPenugasan === "NONAKTIF" || assignment.statusPenugasan === "CALON_PENEMPATAN") {
    return {
      open: false,
      windowOpenDate,
      reason: "Penugasan belum aktif atau dinonaktifkan.",
    };
  }
  if (todayIso < windowOpenDate) {
    return {
      open: false,
      windowOpenDate,
      reason: `Akses permohonan otomatis terbuka mulai ${windowOpenDate} (3 bulan sebelum estimasi purna ${assignment.estimasiPurna}).`,
    };
  }
  // Note: If todayIso >= estimasiPurna and no replacement fulfilled yet, window STAYS OPEN!
  return {
    open: true,
    windowOpenDate,
    reason:
      todayIso >= assignment.estimasiPurna
        ? "MT telah mencapai estimasi purna dan tetap terbuka hingga ada permohonan/pengganti."
        : "Masa permohonan 3 bulan menjelang purna sedang terbuka.",
  };
}

// ============================================================================
// STORE NORMALIZATION & PERSISTENCE
// ============================================================================

export function createInitialKemubalighanStore(): KemubalighanStore {
  return {
    version: 1,
    config: {
      key: "default",
      mtDurationMonths: 18,
      requestWindowBeforeMonths: 3,
      updatedBy: "system",
      updatedAt: nowIso(),
    },
    profiles: [],
    mtAssignments: [],
    msAssignments: [],
    applications: [],
    monevPeriods: [],
    evaluations: [],
    history: [],
    notifications: [],
    updatedAt: nowIso(),
  };
}

function ensureStoreNormalized(
  raw: Partial<KemubalighanStore> | null | undefined
): KemubalighanStore {
  const base = createInitialKemubalighanStore();
  if (!raw || typeof raw !== "object") return base;
  return {
    version: typeof raw.version === "number" ? raw.version : 1,
    config: raw.config && typeof raw.config === "object"
      ? {
          key: "default",
          mtDurationMonths: Number(raw.config.mtDurationMonths || 18),
          requestWindowBeforeMonths: Number(raw.config.requestWindowBeforeMonths || 3),
          updatedBy: String(raw.config.updatedBy || "system"),
          updatedAt: String(raw.config.updatedAt || base.config.updatedAt),
        }
      : base.config,
    profiles: Array.isArray(raw.profiles) ? raw.profiles : [],
    mtAssignments: Array.isArray(raw.mtAssignments) ? raw.mtAssignments : [],
    msAssignments: Array.isArray(raw.msAssignments) ? raw.msAssignments : [],
    applications: Array.isArray(raw.applications) ? raw.applications : [],
    monevPeriods: Array.isArray(raw.monevPeriods) ? raw.monevPeriods : [],
    evaluations: Array.isArray(raw.evaluations) ? raw.evaluations : [],
    history: Array.isArray(raw.history) ? raw.history : [],
    notifications: Array.isArray(raw.notifications) ? raw.notifications : [],
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : nowIso(),
  };
}

let cachedRaw: string | null = null;
let cachedObj: KemubalighanStore | null = null;

export function getKemubalighanStore(): KemubalighanStore {
  if (typeof window !== "undefined") {
    const rawStr = getRawCacheItem(KEMUBALIGHAN_STORAGE_KEY);
    if (rawStr && rawStr === cachedRaw && cachedObj) return cachedObj;
    const loaded = ensureStoreNormalized(
      loadData<Partial<KemubalighanStore>>(KEMUBALIGHAN_STORAGE_KEY, createInitialKemubalighanStore())
    );
    if (rawStr) {
      cachedRaw = rawStr;
      cachedObj = loaded;
    }
    return loaded;
  }
  return ensureStoreNormalized(
    loadData<Partial<KemubalighanStore>>(KEMUBALIGHAN_STORAGE_KEY, createInitialKemubalighanStore())
  );
}

export function saveKemubalighanStore(store: KemubalighanStore): KemubalighanStore {
  const normalized = ensureStoreNormalized({ ...store, updatedAt: nowIso() });
  cachedRaw = null;
  cachedObj = normalized;
  saveData(KEMUBALIGHAN_STORAGE_KEY, normalized);
  return normalized;
}

export function mergeRemoteKemubalighanStore(
  remote: Partial<KemubalighanStore>
): KemubalighanStore {
  const local = getKemubalighanStore();
  const mergeById = <T extends { id: string }>(localArr: T[], remoteArr?: T[]): T[] => {
    const map = new Map<string, T>();
    for (const item of localArr) if (item?.id) map.set(item.id, item);
    for (const item of Array.isArray(remoteArr) ? remoteArr : []) {
      if (item?.id) map.set(item.id, item);
    }
    return Array.from(map.values());
  };
  return saveKemubalighanStore({
    version: Math.max(local.version, remote.version || 1),
    config: remote.config || local.config,
    profiles: Array.isArray(remote.profiles) ? remote.profiles : local.profiles,
    mtAssignments: Array.isArray(remote.mtAssignments) ? remote.mtAssignments : local.mtAssignments,
    msAssignments: Array.isArray(remote.msAssignments) ? remote.msAssignments : local.msAssignments,
    applications: Array.isArray(remote.applications) ? remote.applications : local.applications,
    monevPeriods: mergeById(local.monevPeriods, remote.monevPeriods),
    evaluations: Array.isArray(remote.evaluations) ? remote.evaluations : local.evaluations,
    history: mergeById(local.history, remote.history)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 800),
    notifications: mergeById(local.notifications, remote.notifications)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 300),
    updatedAt: remote.updatedAt || nowIso(),
  });
}

// ============================================================================
// RBAC & SCOPE ENFORCEMENT
// ============================================================================

export function resolveKemubalighanActor(
  username: string,
  roleOverride?: string,
  scopeOverride?: string
): KemubalighanActorContext {
  const details = getUserDetails(username || "viewer");
  const role = (details?.role || roleOverride || "Viewer").trim();
  const roleLower = role.toLowerCase();
  const scope = (details?.scope || scopeOverride || "Semua").trim();
  const level =
    details?.level ||
    (roleLower.includes("daerah")
      ? "daerah"
      : roleLower.includes("desa")
      ? "desa"
      : roleLower.includes("kelompok") || roleLower === "pengajar"
      ? "kelompok"
      : "global");

  const jStore = getJamaahStore();
  let desaId: string | undefined;
  let kelompokId: string | undefined;
  if (level === "desa") {
    const target = normalizeDesaNameStr(scope).toLowerCase();
    desaId = jStore.desas.find(
      (d) =>
        normalizeDesaNameStr(d.nama).toLowerCase() === target ||
        formatDesaDisplayName(d.nama).toLowerCase() === formatDesaDisplayName(target).toLowerCase()
    )?.id;
  } else if (level === "kelompok") {
    const target = normalizeGroupName(scope).toLowerCase();
    const klp = jStore.kelompoks.find(
      (k) =>
        normalizeGroupName(k.namaKelompok).toLowerCase() === target ||
        formatKelompokDisplayName(k.namaKelompok).toLowerCase() ===
          formatKelompokDisplayName(target).toLowerCase()
    );
    kelompokId = klp?.id;
    desaId = klp?.desaId;
  }

  const isSuperAdmin = roleLower === "super admin" || roleLower === "superadmin";
  const isAdminDaerah = roleLower === "admin daerah" || roleLower === "pengurus daerah";
  const isAdminDesa = roleLower === "admin desa" || roleLower === "pengurus desa";
  const isAdminKelompok = roleLower === "admin kelompok" || roleLower === "pengurus kelompok";
  const isMubaligh = roleLower === "pengajar";
  const isReadOnly =
    roleLower === "viewer" ||
    roleLower === "bendahara_daerah" ||
    roleLower === "admin_dana_ppg" ||
    (!isSuperAdmin && !isAdminDaerah && !isAdminDesa && !isAdminKelompok && !isMubaligh);

  return {
    username: details?.username || username || "viewer",
    role,
    level,
    scope,
    desaId,
    kelompokId,
    isSuperAdmin,
    isAdminDaerah,
    isAdminDesa,
    isAdminKelompok,
    isMubaligh,
    isReadOnly,
    canManageConfig: isSuperAdmin,
    canDecideRequests: isSuperAdmin || isAdminDaerah,
    canManagePlacements: isSuperAdmin || isAdminDaerah,
    canVerifyPurna: isSuperAdmin || isAdminDaerah || isAdminDesa,
    canSubmitRequests: isSuperAdmin || isAdminDaerah || isAdminKelompok,
    canManageDatabase: isSuperAdmin || isAdminDaerah || isAdminKelompok,
    canEvaluateMonev: isSuperAdmin || isAdminDaerah || isAdminDesa || isAdminKelompok,
    canExportReports: !isReadOnly || roleLower === "viewer",
  };
}

export function canViewKelompokKemubalighan(
  actor: KemubalighanActorContext,
  kelompokId?: string | null,
  desaId?: string | null
): boolean {
  if (actor.isSuperAdmin || actor.isAdminDaerah || actor.role.toLowerCase() === "viewer") {
    return true;
  }
  if (actor.isAdminDesa) {
    if (actor.desaId && desaId) return actor.desaId === desaId;
    if (actor.desaId && kelompokId) {
      const klp = getJamaahStore().kelompoks.find((k) => k.id === kelompokId);
      return Boolean(klp && klp.desaId === actor.desaId);
    }
    return false;
  }
  if (actor.isAdminKelompok || actor.isMubaligh) {
    return Boolean(actor.kelompokId && kelompokId && actor.kelompokId === kelompokId);
  }
  return false;
}

export function appendHistory(
  store: KemubalighanStore,
  actor: KemubalighanActorContext,
  entry: Omit<MubalighAssignmentHistoryRecord, "id" | "actorUsername" | "actorRole" | "createdAt">
): void {
  store.history = [
    {
      ...entry,
      id: makeUid("mhist"),
      actorUsername: actor.username,
      actorRole: actor.role,
      createdAt: nowIso(),
    },
    ...store.history,
  ];
}

export function emitKemubalighanNotification(
  store: KemubalighanStore,
  input: Omit<KemubalighanNotificationRecord, "id" | "readByUsernames" | "createdAt">
): KemubalighanNotificationRecord {
  const existing = store.notifications.find((n) => n.idempotencyKey === input.idempotencyKey);
  if (existing) return existing;
  const rec: KemubalighanNotificationRecord = {
    ...input,
    id: makeUid("knotif"),
    readByUsernames: [],
    createdAt: nowIso(),
  };
  store.notifications = [rec, ...store.notifications].slice(0, 300);
  return rec;
}

// ============================================================================
// CONFIG UPDATE (FIXED 18 MONTHS POLICY, AUDITED, NO RETROACTIVE MUTATION)
// ============================================================================

export function updateKemubalighanConfigInStore(
  store: KemubalighanStore,
  actor: KemubalighanActorContext,
  input: { mtDurationMonths: number; requestWindowBeforeMonths?: number; reason: string }
): KemubalighanConfig {
  if (!actor.canManageConfig) {
    throw new Error("FORBIDDEN: Hanya Superadmin yang berwenang mengubah konfigurasi durasi tugas MT.");
  }
  const cleanReason = (input.reason || "").trim();
  if (cleanReason.length < 3) {
    throw new Error("REASON_REQUIRED: Perubahan konfigurasi sistem wajib menyertakan alasan audit.");
  }
  const prev = { ...store.config };
  const next: KemubalighanConfig = {
    key: "default",
    mtDurationMonths: Math.max(1, Math.round(input.mtDurationMonths)),
    requestWindowBeforeMonths: Math.max(
      1,
      Math.round(input.requestWindowBeforeMonths ?? prev.requestWindowBeforeMonths)
    ),
    updatedBy: actor.username,
    updatedAt: nowIso(),
  };
  store.config = next;
  // Strictly does NOT alter historical/existing assignments (`durasiBulan` stays frozen on old records)
  appendHistory(store, actor, {
    entityType: "CONFIG",
    entityId: "default",
    actionType: "UPDATE_MT_DURATION_CONFIG",
    reason: cleanReason,
    beforeSnapshot: prev,
    afterSnapshot: next,
  });
  return next;
}

// ============================================================================
// DATABASE MT & MS (UNIQUE PERSON, GENERUS LINK, NO DUPLICATION)
// ============================================================================

export function registerOrUpdateMubalighProfileInStore(
  store: KemubalighanStore,
  actor: KemubalighanActorContext,
  input: {
    id?: string;
    generusId?: string | null;
    namaLengkap: string;
    jenisKelamin?: "Laki-laki" | "Perempuan";
    asalDaerah?: string;
    asalPondok?: string;
    whatsapp?: string;
    desaAsalId?: string | null;
    kelompokAsalId?: string | null;
    tahunSelesaiPondok?: number | null;
    catatan?: string;
  }
): MubalighProfileRecord {
  if (!actor.canManageDatabase && !actor.isMubaligh) {
    throw new Error("FORBIDDEN: Peran Anda tidak berwenang mengelola biodata Mubaligh.");
  }

  const jStore = getJamaahStore();
  let linkedGenerus = input.generusId
    ? jStore.jamaah.find((g) => g.id === input.generusId && !g.isMerged && !g.isDeleted)
    : undefined;
  if (input.generusId && !linkedGenerus) {
    throw new Error("GENERUS_NOT_FOUND: ID Generus tidak ditemukan di Database Jamaah.");
  }

  const cleanName = (linkedGenerus?.namaLengkap || input.namaLengkap || "").trim();
  if (cleanName.length < 2) {
    throw new Error("INVALID_NAME: Nama lengkap Mubaligh wajib diisi.");
  }

  const cleanWa = (input.whatsapp || "").trim();
  const ts = nowIso();

  // Check duplicate generusId or duplicate person by normalized name + whatsapp
  let idx = input.id ? store.profiles.findIndex((p) => p.id === input.id) : -1;
  if (idx < 0 && linkedGenerus) {
    idx = store.profiles.findIndex((p) => p.generusId === linkedGenerus!.id);
  }
  if (idx < 0) {
    const normName = cleanName.toLowerCase().replace(/\s+/g, " ");
    const normWa = cleanWa.replace(/\D/g, "");
    const dup = store.profiles.find(
      (p) =>
        p.namaLengkap.toLowerCase().replace(/\s+/g, " ") === normName &&
        ((normWa && p.whatsapp.replace(/\D/g, "") === normWa) ||
          (input.asalPondok &&
            p.asalPondok.toLowerCase() === (input.asalPondok || "").trim().toLowerCase()))
    );
    if (dup) {
      throw new Error(
        `DUPLICATE_PROFILE: Identitas mubaligh '${dup.namaLengkap}' (${dup.kodeMubaligh}) sudah terdaftar. Gunakan profil existing untuk menjaga keunikan.`
      );
    }
  }

  const prev = idx >= 0 ? { ...store.profiles[idx] } : null;
  const resolvedDesaAsal =
    input.desaAsalId ??
    (linkedGenerus
      ? jStore.kelompoks.find((k) => k.id === linkedGenerus!.kelompokId)?.desaId || null
      : prev?.desaAsalId || null);

  const profile: MubalighProfileRecord = {
    id: prev ? prev.id : input.id || makeUid("mub"),
    kodeMubaligh: prev
      ? prev.kodeMubaligh
      : `MUB-${String(store.profiles.length + 1).padStart(4, "0")}`,
    generusId: linkedGenerus ? linkedGenerus.id : prev?.generusId ?? null,
    namaLengkap: cleanName,
    jenisKelamin: linkedGenerus?.jenisKelamin || input.jenisKelamin || prev?.jenisKelamin || "Laki-laki",
    asalDaerah: (input.asalDaerah ?? prev?.asalDaerah ?? "").trim(),
    asalPondok: (input.asalPondok ?? prev?.asalPondok ?? "").trim(),
    whatsapp: cleanWa || prev?.whatsapp || "",
    desaAsalId: resolvedDesaAsal,
    kelompokAsalId: input.kelompokAsalId ?? linkedGenerus?.kelompokId ?? prev?.kelompokAsalId ?? null,
    tahunSelesaiPondok: input.tahunSelesaiPondok ?? prev?.tahunSelesaiPondok ?? null,
    catatan: (input.catatan ?? prev?.catatan ?? "").trim(),
    isActive: true,
    archivedAt: null,
    createdBy: prev ? prev.createdBy : actor.username,
    updatedBy: actor.username,
    createdAt: prev ? prev.createdAt : ts,
    updatedAt: ts,
  };

  if (idx >= 0) store.profiles[idx] = profile;
  else store.profiles = [profile, ...store.profiles];

  appendHistory(store, actor, {
    entityType: "MUBALIGH_PROFILE",
    entityId: profile.id,
    mubalighId: profile.id,
    desaId: profile.desaAsalId,
    kelompokId: profile.kelompokAsalId,
    actionType: prev ? "BIODATA" : "KEDATANGAN_MT",
    reason: prev ? "Pembaruan biodata Mubaligh" : "Registrasi profil unik Mubaligh",
    beforeSnapshot: prev,
    afterSnapshot: profile,
  });

  return profile;
}

export function createMtAssignmentInStore(
  store: KemubalighanStore,
  actor: KemubalighanActorContext,
  input: {
    mubalighId: string;
    kelompokId: string;
    tanggalMulai: string;
    durasiBulan?: number;
    isPerpanjangan?: boolean;
    previousAssignmentId?: string | null;
    sourceApplicationId?: string | null;
    catatan?: string;
  }
): MtAssignmentRecord {
  if (!actor.canManagePlacements && !(actor.isAdminKelompok && actor.kelompokId === input.kelompokId)) {
    throw new Error("FORBIDDEN: Anda tidak berwenang mencatat penugasan MT di kelompok ini.");
  }

  const profile = store.profiles.find((p) => p.id === input.mubalighId);
  if (!profile) {
    throw new Error("PROFILE_NOT_FOUND: Profil Mubaligh tidak ditemukan.");
  }

  // Enforce fixed 18 months from system config unless Superadmin explicit override via config
  const durasiBulan = input.durasiBulan && input.durasiBulan === store.config.mtDurationMonths
    ? input.durasiBulan
    : store.config.mtDurationMonths;
  if (durasiBulan !== store.config.mtDurationMonths && !actor.canManageConfig) {
    throw new Error(
      `INVALID_DURATION: Durasi masa tugas MT ditetapkan tetap ${store.config.mtDurationMonths} bulan.`
    );
  }

  // Prevent unintentional duplicate simultaneous active MT assignments for the same person
  const existingActive = store.mtAssignments.find(
    (a) =>
      a.mubalighId === profile.id &&
      ["AKTIF", "MENDEKATI_PURNA", "MENUNGGU_PENGGANTI", "DALAM_PROSES_PURNA"].includes(
        computeEffectiveMtStatus(a, store)
      ) &&
      (!input.isPerpanjangan || a.id !== input.previousAssignmentId)
  );
  if (existingActive) {
    throw new Error(
      `DUPLICATE_ACTIVE_MT: ${profile.namaLengkap} masih memiliki penugasan MT aktif (${existingActive.kodePenugasan}). Selesaikan purna atau lakukan transfer/perpanjangan resmi.`
    );
  }

  const jStore = getJamaahStore();
  const klp = jStore.kelompoks.find((k) => k.id === input.kelompokId);
  if (!klp) {
    throw new Error("KELOMPOK_NOT_FOUND: Kelompok penempatan tidak ditemukan.");
  }

  const dates = calculateMtDates(
    input.tanggalMulai,
    durasiBulan,
    store.config.requestWindowBeforeMonths
  );
  const ts = nowIso();
  const assignment: MtAssignmentRecord = {
    id: makeUid("mta"),
    kodePenugasan: `MT-${dates.tahunMulai}${String(dates.bulanMulai).padStart(2, "0")}-${String(
      store.mtAssignments.length + 1
    ).padStart(3, "0")}`,
    mubalighId: profile.id,
    desaId: klp.desaId,
    kelompokId: klp.id,
    tanggalMulai: input.tanggalMulai,
    bulanMulai: dates.bulanMulai,
    tahunMulai: dates.tahunMulai,
    durasiBulan: dates.durasiBulan,
    estimasiPurna: dates.estimasiPurna,
    tanggalPurnaAktual: null,
    statusPenugasan: "AKTIF",
    isPerpanjangan: Boolean(input.isPerpanjangan),
    previousAssignmentId: input.previousAssignmentId || null,
    sourceApplicationId: input.sourceApplicationId || null,
    catatan: (input.catatan || "").trim(),
    verifiedPurnaBy: null,
    verifiedPurnaAt: null,
    createdBy: actor.username,
    updatedBy: actor.username,
    createdAt: ts,
    updatedAt: ts,
  };

  store.mtAssignments = [assignment, ...store.mtAssignments];

  appendHistory(store, actor, {
    entityType: "MT_ASSIGNMENT",
    entityId: assignment.id,
    mubalighId: profile.id,
    desaId: assignment.desaId,
    kelompokId: assignment.kelompokId,
    actionType: assignment.isPerpanjangan ? "PERPANJANGAN_TUGAS" : "PENEMPATAN",
    reason: assignment.catatan || `Mulai tugas MT di ${formatKelompokDisplayName(klp.namaKelompok)} (${assignment.durasiBulan} bulan)`,
    afterSnapshot: assignment,
  });

  emitKemubalighanNotification(store, {
    idempotencyKey: `notif-mt-reg-${assignment.id}`,
    eventType: "MT_REGISTERED",
    targetRoles: ["Super Admin", "Admin Daerah", "Admin Desa", "Admin Kelompok"],
    desaId: assignment.desaId,
    kelompokId: assignment.kelompokId,
    title: "MT Baru Terdaftar & Aktif",
    message: `${profile.namaLengkap} ditempatkan di ${formatKelompokDisplayName(klp.namaKelompok)} mulai ${assignment.tanggalMulai} (estimasi purna ${assignment.estimasiPurna}).`,
    entityId: assignment.id,
  });

  return assignment;
}

export function transferOrExtendMtAssignmentInStore(
  store: KemubalighanStore,
  actor: KemubalighanActorContext,
  input: {
    assignmentId: string;
    mode: "MOVE_KELOMPOK" | "EXTEND";
    targetKelompokId?: string;
    newStartDate?: string;
    reason: string;
  }
): MtAssignmentRecord {
  if (!actor.canManagePlacements) {
    throw new Error("FORBIDDEN: Hanya Admin Daerah atau Superadmin yang berwenang memindah/memperpanjang tugas MT.");
  }
  const cleanReason = (input.reason || "").trim();
  if (cleanReason.length < 3) {
    throw new Error("REASON_REQUIRED: Alasan perubahan atau perpanjangan wajib diisi.");
  }

  const idx = store.mtAssignments.findIndex((a) => a.id === input.assignmentId);
  if (idx < 0) throw new Error("ASSIGNMENT_NOT_FOUND");
  const prev = store.mtAssignments[idx];
  const ts = nowIso();

  if (input.mode === "MOVE_KELOMPOK") {
    const targetKlp = getJamaahStore().kelompoks.find((k) => k.id === input.targetKelompokId);
    if (!targetKlp) throw new Error("TARGET_KELOMPOK_NOT_FOUND");
    const updated: MtAssignmentRecord = {
      ...prev,
      kelompokId: targetKlp.id,
      desaId: targetKlp.desaId,
      updatedBy: actor.username,
      updatedAt: ts,
    };
    store.mtAssignments[idx] = updated;
    appendHistory(store, actor, {
      entityType: "MT_ASSIGNMENT",
      entityId: updated.id,
      mubalighId: updated.mubalighId,
      desaId: updated.desaId,
      kelompokId: updated.kelompokId,
      actionType: prev.desaId !== updated.desaId ? "PERUBAHAN_DESA" : "PERUBAHAN_KELOMPOK",
      reason: cleanReason,
      beforeSnapshot: prev,
      afterSnapshot: updated,
    });
    return updated;
  }

  // Explicit extension creates a linked continuation assignment while marking previous PURNA
  store.mtAssignments[idx] = {
    ...prev,
    statusPenugasan: "PURNA",
    tanggalPurnaAktual: prev.tanggalPurnaAktual || getJakartaTodayIso(),
    verifiedPurnaBy: actor.username,
    verifiedPurnaAt: ts,
    updatedBy: actor.username,
    updatedAt: ts,
  };
  return createMtAssignmentInStore(store, actor, {
    mubalighId: prev.mubalighId,
    kelompokId: input.targetKelompokId || prev.kelompokId,
    tanggalMulai: input.newStartDate || getJakartaTodayIso(),
    isPerpanjangan: true,
    previousAssignmentId: prev.id,
    catatan: `Perpanjangan eksplisit: ${cleanReason}`,
  });
}

export function verifyPurnaMtAssignmentInStore(
  store: KemubalighanStore,
  actor: KemubalighanActorContext,
  input: {
    assignmentId: string;
    tanggalPurnaAktual: string;
    reason: string;
  }
): MtAssignmentRecord {
  const idx = store.mtAssignments.findIndex((a) => a.id === input.assignmentId);
  if (idx < 0) throw new Error("ASSIGNMENT_NOT_FOUND");
  const prev = store.mtAssignments[idx];

  const authorized =
    actor.isSuperAdmin ||
    actor.isAdminDaerah ||
    (actor.isAdminDesa && actor.desaId === prev.desaId);
  if (!authorized) {
    throw new Error(
      "FORBIDDEN: Verifikasi purna MT hanya dapat dilakukan Admin Daerah, Admin Desa terkait, atau Superadmin."
    );
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.tanggalPurnaAktual)) {
    throw new Error("INVALID_PURNA_DATE: Tanggal purna aktual wajib berformat YYYY-MM-DD.");
  }

  const ts = nowIso();
  const updated: MtAssignmentRecord = {
    ...prev,
    tanggalPurnaAktual: input.tanggalPurnaAktual,
    statusPenugasan: "PURNA",
    verifiedPurnaBy: actor.username,
    verifiedPurnaAt: ts,
    updatedBy: actor.username,
    updatedAt: ts,
  };
  store.mtAssignments[idx] = updated;

  appendHistory(store, actor, {
    entityType: "MT_ASSIGNMENT",
    entityId: updated.id,
    mubalighId: updated.mubalighId,
    desaId: updated.desaId,
    kelompokId: updated.kelompokId,
    actionType: "VERIFIKASI_PURNA",
    reason: (input.reason || "Verifikasi resmi MT Purna").trim(),
    beforeSnapshot: prev,
    afterSnapshot: updated,
  });

  return updated;
}

export function createOrUpdateMsAssignmentInStore(
  store: KemubalighanStore,
  actor: KemubalighanActorContext,
  input: {
    id?: string;
    mubalighId?: string;
    generusId?: string | null;
    namaLengkap?: string;
    jenisKelamin?: "Laki-laki" | "Perempuan";
    whatsapp?: string;
    desaAsalId?: string | null;
    kelompokAsalId?: string | null;
    kelompokMengajarId: string;
    tahunSelesaiPondok?: number | null;
    tahunMulaiMs: number;
    status?: "AKTIF" | "NONAKTIF";
    catatan?: string;
  }
): MsAssignmentRecord {
  if (!actor.canManageDatabase) {
    throw new Error("FORBIDDEN: Anda tidak berwenang mengelola data Mubaligh Setempat.");
  }
  if (actor.isAdminKelompok && actor.kelompokId !== input.kelompokMengajarId) {
    throw new Error("FORBIDDEN: Admin Kelompok hanya dapat mengelola MS pada kelompoknya sendiri.");
  }

  const jStore = getJamaahStore();
  const teachKlp = jStore.kelompoks.find((k) => k.id === input.kelompokMengajarId);
  if (!teachKlp) throw new Error("KELOMPOK_NOT_FOUND");

  const existingById = input.mubalighId
    ? store.profiles.find((p) => p.id === input.mubalighId)
    : undefined;
  const resolvedName = (input.namaLengkap || existingById?.namaLengkap || "").trim();

  // Resolve or create unique Mubaligh profile (DO NOT disable or touch any active MT assignment!)
  const profile = registerOrUpdateMubalighProfileInStore(store, actor, {
    id: input.mubalighId,
    generusId: input.generusId,
    namaLengkap: resolvedName,
    jenisKelamin: input.jenisKelamin,
    whatsapp: input.whatsapp,
    desaAsalId: input.desaAsalId,
    kelompokAsalId: input.kelompokAsalId,
    tahunSelesaiPondok: input.tahunSelesaiPondok,
  });

  const idx = input.id
    ? store.msAssignments.findIndex((m) => m.id === input.id)
    : store.msAssignments.findIndex(
        (m) =>
          m.mubalighId === profile.id &&
          m.kelompokMengajarId === teachKlp.id &&
          m.status === "AKTIF"
      );

  const prev = idx >= 0 ? { ...store.msAssignments[idx] } : null;
  const ts = nowIso();
  const rec: MsAssignmentRecord = {
    id: prev ? prev.id : input.id || makeUid("msa"),
    mubalighId: profile.id,
    generusId: profile.generusId ?? input.generusId ?? null,
    desaAsalId: profile.desaAsalId ?? input.desaAsalId ?? null,
    kelompokAsalId: profile.kelompokAsalId ?? input.kelompokAsalId ?? null,
    desaMengajarId: teachKlp.desaId,
    kelompokMengajarId: teachKlp.id,
    tahunSelesaiPondok: input.tahunSelesaiPondok ?? profile.tahunSelesaiPondok ?? null,
    tahunMulaiMs: input.tahunMulaiMs,
    status: input.status || "AKTIF",
    catatan: (input.catatan || "").trim(),
    createdBy: prev ? prev.createdBy : actor.username,
    updatedBy: actor.username,
    createdAt: prev ? prev.createdAt : ts,
    updatedAt: ts,
  };

  if (idx >= 0) store.msAssignments[idx] = rec;
  else store.msAssignments = [rec, ...store.msAssignments];

  appendHistory(store, actor, {
    entityType: "MS_ASSIGNMENT",
    entityId: rec.id,
    mubalighId: profile.id,
    desaId: rec.desaMengajarId,
    kelompokId: rec.kelompokMengajarId,
    actionType: "MS_REGISTER",
    reason: prev ? "Pembaruan tugas mengajar MS" : "Penugasan MS aktif (kompatibel rangkap MT)",
    beforeSnapshot: prev,
    afterSnapshot: rec,
  });

  return rec;
}

// ============================================================================
// PERMOHONAN & PENEMPATAN MT (KELOMPOK <-> DAERAH MAGTIM ONLY)
// ============================================================================

export function createMtApplicationInStore(
  store: KemubalighanStore,
  actor: KemubalighanActorContext,
  input: {
    kelompokId: string;
    referensiMtAssignmentId?: string | null;
    jumlahKebutuhan: number;
    alasanPermohonan: string;
    kriteriaKebutuhan?: string;
    catatanTambahan?: string;
    needsKriteria?: string[];
    status?: "DRAFT" | "DIAJUKAN";
    idempotencyKey?: string;
    todayIsoOverride?: string;
    bypassWindowByDaerahReason?: string;
  }
): { application: MtApplicationRecord; deduplicated: boolean } {
  if (!actor.canSubmitRequests) {
    throw new Error("FORBIDDEN: Peran Anda tidak berwenang mengajukan permohonan MT.");
  }
  if (actor.isAdminKelompok && actor.kelompokId !== input.kelompokId) {
    throw new Error("FORBIDDEN: Kelompok hanya dapat mengajukan permohonan untuk kelompoknya sendiri.");
  }
  const jStore = getJamaahStore();
  const klp = jStore.kelompoks.find((k) => k.id === input.kelompokId);
  if (!klp) throw new Error("KELOMPOK_NOT_FOUND");

  const idempotencyKey = (
    input.idempotencyKey ||
    `mtapp-${input.kelompokId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  ).trim();
  const dup = store.applications.find((a) => a.idempotencyKey === idempotencyKey);
  if (dup) return { application: dup, deduplicated: true };

  const jumlahKebutuhan = Math.max(1, Math.round(Number(input.jumlahKebutuhan || 1)));
  if ((input.alasanPermohonan || "").trim().length < 3) {
    throw new Error("REASON_REQUIRED: Alasan permohonan MT wajib diisi minimal 3 karakter.");
  }

  const todayIso = input.todayIsoOverride || getJakartaTodayIso();
  const bypassByDaerah =
    actor.canDecideRequests && Boolean((input.bypassWindowByDaerahReason || "").trim());

  if (input.referensiMtAssignmentId) {
    const refMt = store.mtAssignments.find((a) => a.id === input.referensiMtAssignmentId);
    if (!refMt) {
      throw new Error("REF_MT_NOT_FOUND: Referensi penugasan MT tidak ditemukan.");
    }
    if (refMt.kelompokId !== input.kelompokId) {
      throw new Error(
        "FORBIDDEN_CROSS_GROUP_MT: Kelompok lain tidak boleh melihat atau mengajukan permohonan untuk penugasan MT di luar kelompoknya."
      );
    }
    const win = isMtApplicationWindowOpen(refMt, store, todayIso);
    if (!win.open && !bypassByDaerah) {
      throw new Error(`REQUEST_WINDOW_NOT_OPEN: ${win.reason}`);
    }
  } else if (!bypassByDaerah) {
    const activeGroupMts = store.mtAssignments.filter(
      (a) =>
        a.kelompokId === input.kelompokId &&
        !["PURNA", "NONAKTIF", "CALON_PENEMPATAN"].includes(
          computeEffectiveMtStatus(a, store, todayIso)
        )
    );
    if (activeGroupMts.length > 0) {
      const anyOpen = activeGroupMts.some(
        (mt) => isMtApplicationWindowOpen(mt, store, todayIso).open
      );
      if (!anyOpen) {
        const firstWin = isMtApplicationWindowOpen(activeGroupMts[0], store, todayIso);
        throw new Error(`REQUEST_WINDOW_NOT_OPEN: ${firstWin.reason}`);
      }
    }
  }

  const ts = nowIso();
  const appId = makeUid("app");
  const ym = todayIso.slice(0, 7).replace("-", "");
  const seq = String(store.applications.length + 1).padStart(4, "0");
  const initStatus: MtApplicationStatus = input.status === "DRAFT" ? "DRAFT" : "DIAJUKAN";

  const needs: MtApplicationNeedRecord[] = Array.from({ length: jumlahKebutuhan }, (_, i) => ({
    id: makeUid("need"),
    applicationId: appId,
    urutan: i + 1,
    kriteria: (input.needsKriteria?.[i] || input.kriteriaKebutuhan || `Kebutuhan MT #${i + 1}`).trim(),
    status: "MENUNGGU",
    calonMubalighId: null,
    assignedMtId: null,
    catatan: "",
    updatedAt: ts,
  }));

  const app: MtApplicationRecord = {
    id: appId,
    nomorPermohonan: `PRM-${ym}-${seq}`,
    idempotencyKey,
    tanggalPengajuan: todayIso,
    kelompokId: klp.id,
    desaId: klp.desaId,
    referensiMtAssignmentId: input.referensiMtAssignmentId || null,
    jumlahKebutuhan,
    alasanPermohonan: input.alasanPermohonan.trim(),
    kriteriaKebutuhan: (input.kriteriaKebutuhan || "").trim(),
    catatanTambahan: (input.catatanTambahan || "").trim(),
    status: initStatus,
    catatanAdminDaerah: "",
    riwayatKeputusan: [
      {
        status: initStatus,
        actorUsername: actor.username,
        actorRole: actor.role,
        note: input.alasanPermohonan.trim(),
        decidedAt: ts,
      },
    ],
    needs,
    submittedBy: actor.username,
    decidedBy: null,
    decidedAt: null,
    createdAt: ts,
    updatedAt: ts,
  };

  store.applications = [app, ...store.applications];

  appendHistory(store, actor, {
    entityType: "MT_APPLICATION",
    entityId: app.id,
    desaId: app.desaId,
    kelompokId: app.kelompokId,
    actionType: "PERMOHONAN_MT",
    reason: `${app.nomorPermohonan}: ${app.alasanPermohonan} (${app.jumlahKebutuhan} MT)`,
    afterSnapshot: app,
  });

  if (initStatus === "DIAJUKAN") {
    emitKemubalighanNotification(store, {
      idempotencyKey: `notif-app-sub-${app.id}`,
      eventType: "MT_REQUEST_SUBMITTED",
      targetRoles: ["Admin Daerah", "Super Admin"],
      desaId: app.desaId,
      kelompokId: app.kelompokId,
      title: `Permohonan MT Baru (${app.nomorPermohonan})`,
      message: `${formatKelompokDisplayName(klp.namaKelompok)} mengajukan ${app.jumlahKebutuhan} kebutuhan MT ke Daerah Magtim.`,
      entityId: app.id,
    });
  }

  return { application: app, deduplicated: false };
}

export function decideMtApplicationInStore(
  store: KemubalighanStore,
  actor: KemubalighanActorContext,
  input: {
    applicationId: string;
    decision: "DALAM_PEMERIKSAAN" | "PERLU_REVISI" | "DISETUJUI" | "DITOLAK" | "DIBATALKAN";
    note: string;
  }
): MtApplicationRecord {
  const idx = store.applications.findIndex((a) => a.id === input.applicationId);
  if (idx < 0) throw new Error("APPLICATION_NOT_FOUND");
  const prev = store.applications[idx];

  const isSelfCancel =
    input.decision === "DIBATALKAN" &&
    actor.isAdminKelompok &&
    actor.kelompokId === prev.kelompokId;

  if (!actor.canDecideRequests && !isSelfCancel) {
    throw new Error(
      "FORBIDDEN_DECISION: Keputusan permohonan MT hanya dilakukan langsung oleh Admin Daerah Magtim atau Superadmin (tanpa persetujuan pusat)."
    );
  }
  const cleanNote = (input.note || "").trim();
  if (cleanNote.length < 3) {
    throw new Error("NOTE_REQUIRED: Catatan keputusan Admin Daerah wajib diisi minimal 3 karakter.");
  }

  const ts = nowIso();
  const nextStatus: MtApplicationStatus =
    input.decision === "DISETUJUI" ? "MENUNGGU_PENEMPATAN" : input.decision;

  const updatedNeeds = prev.needs.map((n) => {
    if (input.decision === "DISETUJUI" && n.status === "MENUNGGU") {
      return { ...n, status: "DISETUJUI" as const, updatedAt: ts };
    }
    if (input.decision === "DITOLAK") {
      return { ...n, status: "DITOLAK" as const, updatedAt: ts };
    }
    if (input.decision === "DIBATALKAN") {
      return { ...n, status: "DIBATALKAN" as const, updatedAt: ts };
    }
    return n;
  });

  // Note: Approval strictly transitions to `MENUNGGU_PENEMPATAN` — DOES NOT automatically create active MT assignment!
  const updated: MtApplicationRecord = {
    ...prev,
    status: nextStatus,
    catatanAdminDaerah: cleanNote,
    riwayatKeputusan: [
      ...prev.riwayatKeputusan,
      {
        status: nextStatus,
        actorUsername: actor.username,
        actorRole: actor.role,
        note: cleanNote,
        decidedAt: ts,
      },
    ],
    needs: updatedNeeds,
    decidedBy: actor.username,
    decidedAt: ts,
    updatedAt: ts,
  };
  store.applications[idx] = updated;

  appendHistory(store, actor, {
    entityType: "MT_APPLICATION",
    entityId: updated.id,
    desaId: updated.desaId,
    kelompokId: updated.kelompokId,
    actionType: `DECISION_${nextStatus}`,
    reason: cleanNote,
    beforeSnapshot: prev,
    afterSnapshot: updated,
  });

  emitKemubalighanNotification(store, {
    idempotencyKey: `notif-app-dec-${updated.id}-${updated.riwayatKeputusan.length}`,
    eventType:
      nextStatus === "PERLU_REVISI" ? "MT_REQUEST_NEEDS_REVISION" : "MT_REQUEST_DECIDED",
    targetRoles: ["Admin Kelompok", "Admin Desa"],
    desaId: updated.desaId,
    kelompokId: updated.kelompokId,
    title: `Keputusan Permohonan ${updated.nomorPermohonan}: ${nextStatus}`,
    message: cleanNote,
    entityId: updated.id,
  });

  return updated;
}

export function assignCalonMtNeedInStore(
  store: KemubalighanStore,
  actor: KemubalighanActorContext,
  input: {
    applicationId: string;
    needId: string;
    calonMubalighId: string;
    catatan?: string;
  }
): MtApplicationRecord {
  if (!actor.canManagePlacements) {
    throw new Error("FORBIDDEN: Hanya Admin Daerah atau Superadmin yang menetapkan calon MT.");
  }
  const appIdx = store.applications.findIndex((a) => a.id === input.applicationId);
  if (appIdx < 0) throw new Error("APPLICATION_NOT_FOUND");
  const app = store.applications[appIdx];
  if (["DITOLAK", "DIBATALKAN", "DRAFT"].includes(app.status)) {
    throw new Error("INVALID_APP_STATE: Permohonan belum disetujui atau sudah dibatalkan.");
  }
  const calon = store.profiles.find((p) => p.id === input.calonMubalighId);
  if (!calon) throw new Error("PROFILE_NOT_FOUND: Profil calon MT tidak ditemukan.");

  const needIdx = app.needs.findIndex((n) => n.id === input.needId);
  if (needIdx < 0) throw new Error("NEED_NOT_FOUND");

  const ts = nowIso();
  const nextNeeds = app.needs.map((n, i) =>
    i === needIdx
      ? {
          ...n,
          calonMubalighId: calon.id,
          status: "CALON_DITETAPKAN" as const,
          catatan: (input.catatan || n.catatan).trim(),
          updatedAt: ts,
        }
      : n
  );

  const updated: MtApplicationRecord = { ...app, needs: nextNeeds, updatedAt: ts };
  store.applications[appIdx] = updated;

  appendHistory(store, actor, {
    entityType: "MT_APPLICATION",
    entityId: updated.id,
    mubalighId: calon.id,
    desaId: updated.desaId,
    kelompokId: updated.kelompokId,
    actionType: "CALON_DITETAPKAN",
    reason: `Calon MT ${calon.namaLengkap} ditetapkan untuk kebutuhan #${app.needs[needIdx].urutan}`,
    afterSnapshot: updated,
  });

  return updated;
}

export function activateMtPlacementFromNeedInStore(
  store: KemubalighanStore,
  actor: KemubalighanActorContext,
  input: {
    applicationId: string;
    needId: string;
    tanggalMulai: string;
    catatan?: string;
  }
): { application: MtApplicationRecord; assignment: MtAssignmentRecord } {
  if (!actor.canManagePlacements) {
    throw new Error("FORBIDDEN: Hanya Admin Daerah atau Superadmin yang mengaktifkan penempatan MT.");
  }
  const appIdx = store.applications.findIndex((a) => a.id === input.applicationId);
  if (appIdx < 0) throw new Error("APPLICATION_NOT_FOUND");
  const app = store.applications[appIdx];
  const need = app.needs.find((n) => n.id === input.needId);
  if (!need) throw new Error("NEED_NOT_FOUND");
  if (!need.calonMubalighId) {
    throw new Error("CALON_REQUIRED: Tetapkan calon MT terlebih dahulu sebelum aktivasi tugas.");
  }
  if (need.status === "TERPENUHI" && need.assignedMtId) {
    const existingAss = store.mtAssignments.find((a) => a.id === need.assignedMtId);
    if (existingAss) return { application: app, assignment: existingAss };
  }

  const assignment = createMtAssignmentInStore(store, actor, {
    mubalighId: need.calonMubalighId,
    kelompokId: app.kelompokId,
    tanggalMulai: input.tanggalMulai,
    sourceApplicationId: app.id,
    catatan: input.catatan || `Penempatan dari permohonan ${app.nomorPermohonan}`,
  });

  const ts = nowIso();
  const nextNeeds = app.needs.map((n) =>
    n.id === need.id
      ? { ...n, status: "TERPENUHI" as const, assignedMtId: assignment.id, updatedAt: ts }
      : n
  );
  const fulfilledCount = nextNeeds.filter((n) => n.status === "TERPENUHI").length;
  const nextAppStatus: MtApplicationStatus =
    fulfilledCount >= nextNeeds.length ? "TERPENUHI" : "SEBAGIAN_TERPENUHI";

  const updatedApp: MtApplicationRecord = {
    ...app,
    status: nextAppStatus,
    needs: nextNeeds,
    updatedAt: ts,
  };
  store.applications[appIdx] = updatedApp;

  emitKemubalighanNotification(store, {
    idempotencyKey: `notif-place-active-${assignment.id}`,
    eventType: "MT_PLACEMENT_ACTIVE",
    targetRoles: ["Admin Kelompok", "Admin Desa", "Admin Daerah"],
    desaId: assignment.desaId,
    kelompokId: assignment.kelompokId,
    title: `Penempatan MT Aktif (${app.nomorPermohonan})`,
    message: `Penugasan MT ${assignment.kodePenugasan} telah aktif mulai ${assignment.tanggalMulai}.`,
    entityId: assignment.id,
  });

  return { application: updatedApp, assignment };
}

export function scanAndEmitDeadlineAlertsInStore(
  store: KemubalighanStore,
  todayIso: string = getJakartaTodayIso()
): KemubalighanNotificationRecord[] {
  const generated: KemubalighanNotificationRecord[] = [];
  for (const a of store.mtAssignments) {
    const eff = computeEffectiveMtStatus(a, store, todayIso);
    if (eff === "MENDEKATI_PURNA" || eff === "MENUNGGU_PENGGANTI") {
      const profile = store.profiles.find((p) => p.id === a.mubalighId);
      const klpName = formatKelompokDisplayName(
        getJamaahStore().kelompoks.find((k) => k.id === a.kelompokId)?.namaKelompok || a.kelompokId
      );
      generated.push(
        emitKemubalighanNotification(store, {
          idempotencyKey: `notif-window-${a.id}-${eff}`,
          eventType: eff === "MENDEKATI_PURNA" ? "MT_REQUEST_OPENED" : "MT_NEAR_PURNA",
          targetRoles: ["Admin Kelompok", "Admin Desa", "Admin Daerah"],
          desaId: a.desaId,
          kelompokId: a.kelompokId,
          title:
            eff === "MENDEKATI_PURNA"
              ? `Permohonan Pengganti MT Dibuka (${klpName})`
              : `MT Mencapai Estimasi Purna (${klpName})`,
          message: `${profile?.namaLengkap || a.kodePenugasan} (${klpName}) estimasi purna ${a.estimasiPurna}.`,
          entityId: a.id,
        })
      );
    }
  }
  return generated;
}
