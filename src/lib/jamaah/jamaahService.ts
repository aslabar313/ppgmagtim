// ============================================================================
// CORE DOMAIN SERVICE: DATABASE JAMA'AH & STRUKTUR WILAYAH DINAMIS
// ============================================================================

import {
  getGenerus,
  getKegiatan,
  getKelompok,
  getPresensi,
  getUserDetails,
  saveGenerus,
  saveKelompok,
  type Generus,
  type Kelompok,
} from "../mockData";
import { getRawCacheItem, LOCAL_CACHE_VERSION, loadData, removeLocalCacheKey, saveData } from "../mockDataHelper";
import {
  calculateDynamicAge,
  getAgeCategoryFromAge,
  getJakartaTodayIso,
  resolvePeriodRange,
  validateOptionalDateOfBirth,
} from "./ageAndPeriod";
import type {
  ActivityCategory,
  AppNotification,
  DaerahMaster,
  DesaInternalMaster,
  ImportBatchRecord,
  JamaahActorContext,
  JamaahEnriched,
  JamaahFullStore,
  JamaahIdAlias,
  JamaahMutationRecord,
  JamaahRecord,
  JamaahStatus,
  KegiatanRecord,
  KelompokHistoryRecord,
  KelompokMaster,
  ReportArchiveRecord,
  ReportFilterState,
} from "./types";

const KEY_JAMAAH_STORE = "sim_tpq_jamaah_master_store_v1";

const INITIAL_DAERAH: DaerahMaster[] = [
  {
    id: "daerah-magtim",
    nama: "Daerah Magetan Timur",
    kode: "MAGTIM",
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

const INITIAL_DESAS: DesaInternalMaster[] = [
  {
    id: "desa-selatan",
    daerahId: "daerah-magtim",
    nama: "Desa Selatan",
    kode: "SELATAN",
    urutan: 1,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "desa-tengah",
    daerahId: "daerah-magtim",
    nama: "Desa Tengah",
    kode: "TENGAH",
    urutan: 2,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "desa-utara",
    daerahId: "daerah-magtim",
    nama: "Desa Utara",
    kode: "UTARA",
    urutan: 3,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "desa-timur",
    daerahId: "daerah-magtim",
    nama: "Desa Timur",
    kode: "TIMUR",
    urutan: 4,
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

export function normalizeGroupName(name: string): string {
  const clean = (name || "").trim();
  if (!clean) return "";
  if (/^kelompok\s+wruk$/i.test(clean) || /^wruk$/i.test(clean)) return "Kelompok Waruk";
  if (/^kelompok\s+panggangung$/i.test(clean) || /^panggangung$/i.test(clean)) return "Kelompok Panggung";
  if (/^kelompok\s+/i.test(clean)) return clean;
  return `Kelompok ${clean}`;
}

export function normalizeDesaNameStr(name: string): string {
  const clean = (name || "").trim();
  if (!clean) return "";
  if (/^desa\s+/i.test(clean)) return clean;
  return `Desa ${clean}`;
}

function mapKegiatanCategory(nama: string, kategoriSasaran: string[]): ActivityCategory {
  const lower = (nama || "").toLowerCase();
  if (lower.includes("daerah")) return "Pengajian tingkat daerah";
  if (lower.includes("desa")) return "Pengajian tingkat desa internal";
  if (lower.includes("kelompok")) return "Pengajian kelompok";
  if (lower.includes("festival") || lower.includes("akbar") || lower.includes("khusus")) {
    return "Kegiatan khusus atau insidental";
  }
  if (kategoriSasaran.length > 0) return "Pengajian rutin";
  return "Kegiatan khusus atau insidental";
}

function buildSeedStore(): JamaahFullStore {
  const now = new Date().toISOString();
  const legacyKelompoks = getKelompok();
  const desas = INITIAL_DESAS.map((d) => ({ ...d }));

  const desaByName = new Map(desas.map((d) => [d.nama.toLowerCase(), d]));
  const kelompoks: KelompokMaster[] = legacyKelompoks.map((k, idx) => {
    const matchedDesa = desaByName.get((k.desa || "").toLowerCase()) || desas[0];
    const cleanName = normalizeGroupName(k.namaKelompok);
    const shortCode = cleanName.replace(/^Kelompok\s+/i, "").replace(/[^a-zA-Z0-9]/g, "").slice(0, 4).toUpperCase();
    return {
      id: k.id || `klp-${idx + 1}`,
      desaId: matchedDesa.id,
      namaKelompok: cleanName,
      kode: shortCode || `K${idx + 1}`,
      alamat: k.alamat || "",
      koordinatMaps: k.koordinatMaps || "",
      isActive: k.statusAktif !== false,
      archivedAt: k.statusAktif === false ? now : null,
      archivedBy: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: now,
    };
  });

  const klpByName = new Map(kelompoks.map((k) => [k.namaKelompok.toLowerCase(), k]));
  const legacyGenerus = getGenerus();
  const jamaah: JamaahRecord[] = legacyGenerus.map((g) => {
    const normGroup = normalizeGroupName(g.namaKelompok);
    const matchedKlp = klpByName.get(normGroup.toLowerCase()) || kelompoks[0];
    return {
      id: g.id,
      nisInternal: g.nisInternal,
      kelompokId: matchedKlp.id,
      namaLengkap: g.namaLengkap,
      jenisKelamin: g.jenisKelamin,
      tanggalLahir: g.tanggalLahir,
      alamat: g.alamat || "",
      namaOrangTua: g.namaOrangTua || "",
      whatsappOrangTua: g.whatsappOrangTua || "",
      namaSekolah: g.namaSekolah || "",
      kelas: g.kelas || "",
      statusJamaah: g.statusJamaah || (g.statusAktif ? "Aktif" : "Tidak aktif"),
      rfidUid: g.rfidUid || "",
      catatan: g.catatan || "",
      fotoUrl: g.foto || "",
      mergedIntoId: g.mergedIntoId || null,
      isMerged: Boolean(g.isMerged),
      createdAt: g.createdAt || "2026-01-01T00:00:00.000Z",
      updatedAt: g.updatedAt || now,
      createdBy: "system_seed",
      updatedBy: "system_seed",
    };
  });

  const legacyKegiatan = getKegiatan();
  const kegiatan: KegiatanRecord[] = legacyKegiatan.map((k) => ({
    id: k.id,
    namaKegiatan: k.nama,
    jenisKegiatan: mapKegiatanCategory(k.nama, k.kategoriSasaran || []),
    tanggal: k.tanggal,
    waktuMulai: k.waktu || "16:00",
    waktuSelesai: "17:30",
    toleransiMenit: 10,
    lokasi: k.lokasi,
    penyelenggara: "PPG Magetan Timur",
    sasaranKategori: k.kategoriSasaran || [],
    status: k.status,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: now,
  }));

  return {
    daerah: INITIAL_DAERAH.map((d) => ({ ...d })),
    desas,
    kelompoks,
    kelompokHistory: [],
    jamaah,
    mutations: [],
    aliases: [],
    kegiatan,
    templates: [],
    archives: [],
    notifications: [],
    qualityReviews: {},
    importBatches: [],
    updatedAt: now,
  };
}

function toSafeArray<T>(val: unknown): T[] {
  if (!Array.isArray(val)) return [];
  return val.filter((item): item is T => item !== null && item !== undefined && typeof item === "object");
}

/**
 * Defensively normalizes a full or partial JamaahFullStore so partial payloads
 * from localStorage or remote sync never leave arrays or maps undefined.
 */
export function normalizeJamaahStore(raw: Partial<JamaahFullStore> | null | undefined): JamaahFullStore {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const daerahArr = toSafeArray<DaerahMaster>(src.daerah);
  const qualityReviews =
    src.qualityReviews && typeof src.qualityReviews === "object" && !Array.isArray(src.qualityReviews)
      ? src.qualityReviews
      : {};

  return {
    daerah: daerahArr.length > 0 ? daerahArr : INITIAL_DAERAH.map((d) => ({ ...d })),
    desas: toSafeArray<DesaInternalMaster>(src.desas),
    kelompoks: toSafeArray<KelompokMaster>(src.kelompoks),
    kelompokHistory: toSafeArray<KelompokHistoryRecord>(src.kelompokHistory),
    jamaah: toSafeArray<JamaahRecord>(src.jamaah),
    mutations: toSafeArray<JamaahMutationRecord>(src.mutations),
    aliases: toSafeArray<JamaahIdAlias>(src.aliases),
    kegiatan: toSafeArray<KegiatanRecord>(src.kegiatan),
    templates: toSafeArray(src.templates),
    archives: toSafeArray(src.archives),
    notifications: toSafeArray<AppNotification>(src.notifications),
    qualityReviews,
    importBatches: toSafeArray(src.importBatches),
    updatedAt: typeof src.updatedAt === "string" && src.updatedAt ? src.updatedAt : new Date().toISOString(),
  };
}

let inMemoryStoreCache: JamaahFullStore | null = null;
let inMemoryRawSnapshot: string | null = null;

function buildPersistedCacheCopy(store: JamaahFullStore): JamaahFullStore & { _cacheVersion?: number } {
  return {
    ...store,
    _cacheVersion: LOCAL_CACHE_VERSION,
    archives: toSafeArray<ReportArchiveRecord>(store.archives).map((a) => ({
      ...a,
      hasSnapshot:
        a.hasSnapshot ??
        ((Array.isArray(a.dataSnapshot) && a.dataSnapshot.length > 0) || (a.rowCount || 0) > 0),
      dataSnapshot: [],
      fileBase64Content: undefined,
    })),
    importBatches: toSafeArray<ImportBatchRecord>(store.importBatches).map((b) => ({
      ...b,
      items: undefined,
    })),
  };
}

function persistMasterStoreCache(store: JamaahFullStore): void {
  const cacheCopy = buildPersistedCacheCopy(store);
  saveData(KEY_JAMAAH_STORE, cacheCopy);
  inMemoryStoreCache = store;
  inMemoryRawSnapshot = getRawCacheItem(KEY_JAMAAH_STORE);
}

export function getJamaahStore(): JamaahFullStore {
  const currentRaw = getRawCacheItem(KEY_JAMAAH_STORE);
  if (inMemoryStoreCache && currentRaw && currentRaw === inMemoryRawSnapshot) {
    return inMemoryStoreCache;
  }

  const rawStored = loadData<Partial<JamaahFullStore> | null>(KEY_JAMAAH_STORE, null);
  if (
    !rawStored ||
    typeof rawStored !== "object" ||
    !Array.isArray(rawStored.desas) ||
    !Array.isArray(rawStored.kelompoks) ||
    !Array.isArray(rawStored.jamaah)
  ) {
    const seeded = normalizeJamaahStore(buildSeedStore());
    persistMasterStoreCache(seeded);
    return seeded;
  }

  const stored = normalizeJamaahStore(rawStored);
  let changed =
    !Array.isArray(rawStored.notifications) ||
    !Array.isArray(rawStored.mutations) ||
    !Array.isArray(rawStored.aliases) ||
    !Array.isArray(rawStored.importBatches) ||
    !Array.isArray(rawStored.archives) ||
    !Array.isArray(rawStored.kelompokHistory) ||
    !Array.isArray(rawStored.kegiatan) ||
    !Array.isArray(rawStored.templates) ||
    !rawStored.qualityReviews ||
    typeof rawStored.qualityReviews !== "object";

  // Merge any newly added legacy generus only when explicit sim_tpq_generus exists
  const explicitLegacyRaw = getRawCacheItem("sim_tpq_generus");
  const legacyRaw = explicitLegacyRaw ? getGenerus() : [];
  const legacyGenerus = Array.isArray(legacyRaw) ? legacyRaw : [];
  const existingIds = new Set(stored.jamaah.map((j) => j.id));
  const aliasOldIds = new Set(stored.aliases.map((a) => a.oldId));

  const klpByName = new Map(stored.kelompoks.map((k) => [(k.namaKelompok || "").toLowerCase(), k]));
  for (const g of legacyGenerus) {
    if (!g || !g.id) continue;
    if (!existingIds.has(g.id) && !aliasOldIds.has(g.id)) {
      const matchedKlp = klpByName.get(normalizeGroupName(g.namaKelompok).toLowerCase()) || stored.kelompoks[0];
      if (matchedKlp) {
        stored.jamaah.push({
          id: g.id,
          nisInternal: g.nisInternal,
          kelompokId: matchedKlp.id,
          namaLengkap: g.namaLengkap,
          jenisKelamin: g.jenisKelamin,
          tanggalLahir: g.tanggalLahir,
          alamat: g.alamat || "",
          namaOrangTua: g.namaOrangTua || "",
          whatsappOrangTua: g.whatsappOrangTua || "",
          namaSekolah: g.namaSekolah || "",
          kelas: g.kelas || "",
          statusJamaah: g.statusJamaah || (g.statusAktif ? "Aktif" : "Tidak aktif"),
          rfidUid: g.rfidUid || "",
          catatan: g.catatan || "",
          fotoUrl: g.foto || "",
          mergedIntoId: g.mergedIntoId || null,
          isMerged: Boolean(g.isMerged),
          createdAt: g.createdAt || new Date().toISOString(),
          updatedAt: g.updatedAt || new Date().toISOString(),
        });
        changed = true;
      }
    }
  }

  if (changed) {
    stored.updatedAt = new Date().toISOString();
    persistMasterStoreCache(stored);
  } else {
    inMemoryStoreCache = stored;
    inMemoryRawSnapshot = currentRaw;
  }
  return stored;
}

export function saveJamaahStore(
  store: JamaahFullStore,
  options?: { skipNormalize?: boolean; skipLegacySync?: boolean }
): void {
  const target = options?.skipNormalize ? store : normalizeJamaahStore(store);
  target.updatedAt = new Date().toISOString();
  persistMasterStoreCache(target);
  if (!options?.skipLegacySync) {
    syncStoreToLegacyMockData(target);
  }
}

function mergeArrayById<T extends { id: string; updatedAt?: string }>(
  localArr: T[] | undefined,
  remoteArr: T[] | undefined
): T[] {
  const safeLocal = toSafeArray<T>(localArr);
  const safeRemote = toSafeArray<T>(remoteArr);
  if (safeRemote.length === 0) return safeLocal;
  const map = new Map<string, T>();
  for (const item of safeLocal) {
    if (item.id) map.set(item.id, item);
  }
  for (const rItem of safeRemote) {
    if (!rItem.id) continue;
    const existing = map.get(rItem.id);
    if (!existing) {
      map.set(rItem.id, rItem);
    } else if (rItem.updatedAt && (!existing.updatedAt || rItem.updatedAt >= existing.updatedAt)) {
      map.set(rItem.id, rItem);
    }
  }
  return Array.from(map.values());
}

/**
 * Non-destructively merges a remote/server snapshot into the active store,
 * preserving local offline records while applying newer remote updates.
 * When `options.authoritativeJamaah` is true (verified snapshot from Supabase),
 * removes stale seed/deleted records not present on the authoritative server.
 */
export function mergeRemoteJamaahStore(
  remote: Partial<JamaahFullStore> | null | undefined,
  options?: { authoritativeJamaah?: boolean }
): JamaahFullStore {
  const local = getJamaahStore();
  const safeRemote = remote && typeof remote === "object" && !Array.isArray(remote) ? remote : {};
  const mergedJamaah = options?.authoritativeJamaah && Array.isArray(safeRemote.jamaah)
    ? toSafeArray<JamaahRecord>(safeRemote.jamaah).filter(
        (j) => !j.isDeleted && j.createdBy !== "system_seed"
      )
    : mergeArrayById(local.jamaah, safeRemote.jamaah);
  const merged = normalizeJamaahStore({
    daerah: mergeArrayById(local.daerah, safeRemote.daerah),
    desas: mergeArrayById(local.desas, safeRemote.desas),
    kelompoks: mergeArrayById(local.kelompoks, safeRemote.kelompoks),
    kelompokHistory: mergeArrayById(local.kelompokHistory, safeRemote.kelompokHistory),
    jamaah: mergedJamaah,
    mutations: mergeArrayById(local.mutations, safeRemote.mutations),
    aliases: Array.isArray(safeRemote.aliases)
      ? Array.from(
          new Map(
            [...local.aliases, ...toSafeArray<JamaahIdAlias>(safeRemote.aliases)]
              .filter((a) => Boolean(a.oldId))
              .map((a) => [a.oldId, a])
          ).values()
        )
      : local.aliases,
    kegiatan: mergeArrayById(local.kegiatan, safeRemote.kegiatan),
    templates: mergeArrayById(local.templates, safeRemote.templates),
    archives: mergeArrayById(local.archives, safeRemote.archives),
    notifications: mergeArrayById(local.notifications, safeRemote.notifications),
    qualityReviews: {
      ...(local.qualityReviews || {}),
      ...(safeRemote.qualityReviews && typeof safeRemote.qualityReviews === "object" && !Array.isArray(safeRemote.qualityReviews)
        ? safeRemote.qualityReviews
        : {}),
    },
    importBatches: mergeArrayById(local.importBatches, safeRemote.importBatches),
    updatedAt:
      safeRemote.updatedAt && safeRemote.updatedAt > local.updatedAt ? safeRemote.updatedAt : local.updatedAt,
  });
  persistMasterStoreCache(merged);
  syncStoreToLegacyMockData(merged);
  return merged;
}

/**
 * Fast O(N) single-record store update used after CREATE_JAMAAH / UPDATE_JAMAAH /
 * CHANGE_STATUS / TRANSFER_GROUP so UI updates immediately without re-merging or
 * re-downloading the entire snapshot.
 */
export function upsertSingleJamaahInStore(
  record: JamaahRecord,
  mutation?: JamaahMutationRecord
): JamaahFullStore {
  const store = getJamaahStore();
  const idx = store.jamaah.findIndex((j) => j.id === record.id);
  const cleanRecord: JamaahRecord = {
    id: record.id,
    nisInternal: record.nisInternal,
    kelompokId: record.kelompokId,
    namaLengkap: record.namaLengkap,
    pronunciationAlias: record.pronunciationAlias,
    jenisKelamin: record.jenisKelamin,
    tanggalLahir: record.tanggalLahir,
    alamat: record.alamat || "",
    namaOrangTua: record.namaOrangTua || "",
    whatsappOrangTua: record.whatsappOrangTua || "",
    namaSekolah: record.namaSekolah,
    kelas: record.kelas,
    statusJamaah: record.statusJamaah,
    rfidUid: record.rfidUid,
    catatan: record.catatan || "",
    fotoUrl: record.fotoUrl,
    mergedIntoId: record.mergedIntoId ?? null,
    isMerged: Boolean(record.isMerged),
    isDeleted: Boolean(record.isDeleted),
    deletedAt: record.deletedAt ?? null,
    deletedBy: record.deletedBy ?? null,
    deleteReason: record.deleteReason ?? null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    createdBy: record.createdBy,
    updatedBy: record.updatedBy,
  };
  if (cleanRecord.isDeleted) {
    store.jamaah = store.jamaah.filter((j) => j.id !== cleanRecord.id);
  } else if (idx >= 0) {
    store.jamaah[idx] = cleanRecord;
  } else {
    store.jamaah.push(cleanRecord);
  }
  if (mutation && !store.mutations.some((m) => m.id === mutation.id)) {
    store.mutations.unshift(mutation);
  }
  store.updatedAt = record.updatedAt || new Date().toISOString();
  persistMasterStoreCache(store);
  return store;
}

export function removeJamaahFromStore(
  generusId: string,
  mutation?: JamaahMutationRecord
): JamaahFullStore {
  const store = getJamaahStore();
  const dying = store.jamaah.find((j) => j.id === generusId);
  if (dying?.nisInternal) {
    reservedNisRegistry.add(dying.nisInternal.toLowerCase());
  }
  store.jamaah = store.jamaah.filter((j) => j.id !== generusId);
  if (mutation && !store.mutations.some((m) => m.id === mutation.id)) {
    store.mutations.unshift(mutation);
  }
  store.updatedAt = new Date().toISOString();
  persistMasterStoreCache(store);
  return store;
}

export function resetJamaahStoreToSeed(): JamaahFullStore {
  reservedNisRegistry.clear();
  inMemoryStoreCache = null;
  inMemoryRawSnapshot = null;
  removeLocalCacheKey(KEY_JAMAAH_STORE);
  removeLocalCacheKey("sim_tpq_generus");
  const seeded = normalizeJamaahStore(buildSeedStore());
  persistMasterStoreCache(seeded);
  return seeded;
}

/**
 * Synchronizes lightweight kelompok metadata to sim_tpq_kelompok and removes
 * redundant sim_tpq_generus duplication (getGenerus derives directly from master store).
 */
function syncStoreToLegacyMockData(store: JamaahFullStore): void {
  const desaMap = new Map(store.desas.map((d) => [d.id, d]));
  const activeCountByKelompok = new Map<string, number>();
  for (const j of store.jamaah) {
    if (!j.isMerged && !j.isDeleted && j.statusJamaah === "Aktif") {
      activeCountByKelompok.set(j.kelompokId, (activeCountByKelompok.get(j.kelompokId) ?? 0) + 1);
    }
  }

  const legacyKelompoks: Kelompok[] = store.kelompoks.map((k) => {
    const desa = desaMap.get(k.desaId);
    return {
      id: k.id,
      namaKelompok: k.namaKelompok,
      desa: desa?.nama || "Desa Selatan",
      kecamatan: "Magetan Timur",
      alamat: k.alamat || "",
      koordinatMaps: k.koordinatMaps || "",
      foto: "",
      statusAktif: k.isActive,
      jumlahGenerus: activeCountByKelompok.get(k.id) ?? 0,
      jumlahPengajar: 2,
    };
  });
  saveKelompok(legacyKelompoks);
  removeLocalCacheKey("sim_tpq_generus");
}

// ============================================================================
// ACTOR & ROLE AUTHORIZATION HELPERS
// ============================================================================

export function resolveJamaahActor(
  username?: string | null,
  roleOverride?: string | null,
  scopeOverride?: string | null
): JamaahActorContext {
  const cleanUser = (username || "").trim();
  const details = cleanUser ? getUserDetails(cleanUser) : null;

  // Canonical directory details always take precedence over client localStorage overrides
  const role = details?.role || roleOverride || "Viewer";
  const scope = details?.scope || scopeOverride || "Semua";

  let level: JamaahActorContext["level"] = "kelompok";
  const rLower = role.toLowerCase();
  if (rLower.includes("super")) level = "global";
  else if (rLower.includes("daerah") || rLower.includes("ketua panitia") || rLower.includes("sekretaris")) level = "daerah";
  else if (rLower.includes("desa")) level = "desa";
  else if (rLower === "viewer") level = "global";
  else level = "kelompok";

  const displayMap: Record<string, string> = {
    superadminaldi: "Ust. Aldi (Superadmin)",
    superadminharjito: "Ust. Harjito (Superadmin)",
    superadminwanda: "Ust. Wanda (Superadmin)",
    superadmindeni: "Ust. Deni (Superadmin)",
    superadminoga: "Ust. Oga (Superadmin)",
  };

  const displayName =
    displayMap[cleanUser.toLowerCase()] ||
    (cleanUser ? `${cleanUser} (${role})` : "");

  return {
    username: cleanUser || "viewer",
    displayName,
    role,
    level,
    scope,
    profileIncomplete: !cleanUser || !role || !scope,
  };
}

export function isGlobalOrDaerahAdmin(actor: JamaahActorContext): boolean {
  return actor.level === "global" || actor.level === "daerah";
}

export function isSuperadminActor(actor: JamaahActorContext): boolean {
  return actor.role === "Super Admin" || actor.role === "Superadmin";
}

export function canMutateJamaah(actor: JamaahActorContext): boolean {
  const r = (actor.role || "").toLowerCase();
  if (r === "viewer" || r === "bendahara_daerah" || r === "bendahara daerah") {
    return false;
  }
  return true;
}

export function canAccessKelompok(
  actor: JamaahActorContext,
  kelompok: KelompokMaster,
  desas: DesaInternalMaster[]
): boolean {
  if (actor.level === "global" || actor.level === "daerah") return true;
  if (actor.level === "desa") {
    const desa = desas.find((d) => d.id === kelompok.desaId);
    if (!desa) return false;
    return (
      desa.nama.toLowerCase() === actor.scope.toLowerCase() ||
      desa.id === actor.scope
    );
  }
  // kelompok / pengajar / operator
  return (
    kelompok.namaKelompok.toLowerCase() === actor.scope.toLowerCase() ||
    kelompok.id === actor.scope
  );
}

export function canAccessDesa(actor: JamaahActorContext, desa: DesaInternalMaster): boolean {
  if (actor.level === "global" || actor.level === "daerah") return true;
  if (actor.level === "desa") {
    return desa.nama.toLowerCase() === actor.scope.toLowerCase() || desa.id === actor.scope;
  }
  const store = getJamaahStore();
  const ownKlp = store.kelompoks.find(
    (k) => k.namaKelompok.toLowerCase() === actor.scope.toLowerCase() || k.id === actor.scope
  );
  return ownKlp ? ownKlp.desaId === desa.id : false;
}

// ============================================================================
// DYNAMIC WILAYAH OPERATIONS (DAERAH -> DESA INTERNAL -> KELOMPOK)
// ============================================================================

function extractTrailingOrderNumber(id: string): number {
  const m = (id || "").match(/(\d+)$/);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}

export function sortDesasByConfig(desas: DesaInternalMaster[]): DesaInternalMaster[] {
  return [...toSafeArray<DesaInternalMaster>(desas)].sort((a, b) => {
    const ua = Number.isFinite(a.urutan) ? a.urutan : 999;
    const ub = Number.isFinite(b.urutan) ? b.urutan : 999;
    if (ua !== ub) return ua - ub;
    return a.nama.localeCompare(b.nama);
  });
}

export function sortKelompoksByDesaConfig(
  kelompoks: KelompokMaster[],
  desas: DesaInternalMaster[]
): KelompokMaster[] {
  const desaOrder = new Map<string, number>();
  for (const d of sortDesasByConfig(desas)) {
    desaOrder.set(d.id, Number.isFinite(d.urutan) ? d.urutan : 999);
  }
  return [...toSafeArray<KelompokMaster>(kelompoks)].sort((a, b) => {
    const da = desaOrder.get(a.desaId) ?? 999;
    const db = desaOrder.get(b.desaId) ?? 999;
    if (da !== db) return da - db;
    const na = extractTrailingOrderNumber(a.id);
    const nb = extractTrailingOrderNumber(b.id);
    if (na !== nb) return na - nb;
    return a.namaKelompok.localeCompare(b.namaKelompok);
  });
}

export function getScopedDesas(actor: JamaahActorContext, includeInactive = false): DesaInternalMaster[] {
  const store = getJamaahStore();
  return sortDesasByConfig(
    store.desas.filter((d) => (includeInactive || d.isActive) && canAccessDesa(actor, d))
  );
}

export function getScopedKelompoks(actor: JamaahActorContext, includeInactive = false): KelompokMaster[] {
  const store = getJamaahStore();
  return sortKelompoksByDesaConfig(
    store.kelompoks.filter(
      (k) => (includeInactive || k.isActive) && canAccessKelompok(actor, k, store.desas)
    ),
    store.desas
  );
}

export function addDesaInternal(
  actor: JamaahActorContext,
  input: { nama: string; kode?: string }
): DesaInternalMaster {
  if (!isSuperadminActor(actor)) {
    throw new Error("DENY: Hanya Superadmin yang berwenang menambahkan desa internal.");
  }
  const cleanName = normalizeDesaNameStr(input.nama);
  if (!cleanName || cleanName.length < 4) {
    throw new Error("Nama desa internal tidak valid.");
  }

  const store = getJamaahStore();
  if (store.desas.some((d) => d.nama.toLowerCase() === cleanName.toLowerCase())) {
    throw new Error(`Desa internal '${cleanName}' sudah terdaftar.`);
  }

  const now = new Date().toISOString();
  const slug = cleanName.replace(/^Desa\s+/i, "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const newDesa: DesaInternalMaster = {
    id: `desa-${slug}-${Date.now().toString().slice(-4)}`,
    daerahId: store.daerah[0]?.id || "daerah-magtim",
    nama: cleanName,
    kode: (input.kode || slug).toUpperCase().slice(0, 12),
    urutan: store.desas.length + 1,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };

  store.desas.push(newDesa);
  saveJamaahStore(store);
  return newDesa;
}

export function renameDesaInternal(
  actor: JamaahActorContext,
  desaId: string,
  newName: string
): DesaInternalMaster {
  if (!isSuperadminActor(actor)) {
    throw new Error("DENY: Hanya Superadmin yang berwenang mengubah nama desa internal.");
  }
  const cleanName = normalizeDesaNameStr(newName);
  const store = getJamaahStore();
  const desa = store.desas.find((d) => d.id === desaId);
  if (!desa) throw new Error("Desa internal tidak ditemukan.");

  if (store.desas.some((d) => d.id !== desaId && d.nama.toLowerCase() === cleanName.toLowerCase())) {
    throw new Error(`Nama desa internal '${cleanName}' sudah digunakan.`);
  }

  desa.nama = cleanName;
  desa.updatedAt = new Date().toISOString();
  saveJamaahStore(store);
  return desa;
}

export function addKelompok(
  actor: JamaahActorContext,
  input: { desaId: string; namaKelompok: string; kode?: string; alamat?: string; koordinatMaps?: string }
): KelompokMaster {
  if (!isSuperadminActor(actor)) {
    throw new Error("DENY: Hanya Superadmin yang berwenang menambahkan kelompok.");
  }
  const store = getJamaahStore();
  const desa = store.desas.find((d) => d.id === input.desaId);
  if (!desa) throw new Error("Desa internal tujuan tidak ditemukan.");

  const cleanName = normalizeGroupName(input.namaKelompok);
  if (!cleanName || cleanName.length < 10) {
    throw new Error("Nama kelompok minimal 2 karakter setelah awalan 'Kelompok '.");
  }
  if (store.kelompoks.some((k) => k.namaKelompok.toLowerCase() === cleanName.toLowerCase())) {
    throw new Error(`Kelompok '${cleanName}' sudah terdaftar.`);
  }

  const now = new Date().toISOString();
  const newId = `klp-${Date.now()}`;
  const klp: KelompokMaster = {
    id: newId,
    desaId: desa.id,
    namaKelompok: cleanName,
    kode: (input.kode || cleanName.replace(/^Kelompok\s+/i, "").slice(0, 4)).toUpperCase(),
    alamat: input.alamat || "",
    koordinatMaps: input.koordinatMaps || "",
    isActive: true,
    archivedAt: null,
    archivedBy: null,
    createdAt: now,
    updatedAt: now,
  };

  store.kelompoks.push(klp);
  store.kelompokHistory.unshift({
    id: `kh-${Date.now()}`,
    kelompokId: klp.id,
    actionType: "CREATE",
    newName: klp.namaKelompok,
    newDesaId: desa.id,
    newDesaName: desa.nama,
    changedBy: actor.username,
    createdAt: now,
  });

  saveJamaahStore(store);
  return klp;
}

export function updateKelompokMaster(
  actor: JamaahActorContext,
  kelompokId: string,
  updates: { namaKelompok?: string; desaId?: string; alamat?: string; koordinatMaps?: string; reason?: string }
): KelompokMaster {
  if (!isSuperadminActor(actor)) {
    throw new Error("DENY: Hanya Superadmin yang berwenang mengubah atau memindahkan kelompok.");
  }
  const store = getJamaahStore();
  const klp = store.kelompoks.find((k) => k.id === kelompokId);
  if (!klp) throw new Error("Kelompok tidak ditemukan.");

  const now = new Date().toISOString();

  if (updates.namaKelompok && normalizeGroupName(updates.namaKelompok) !== klp.namaKelompok) {
    const newName = normalizeGroupName(updates.namaKelompok);
    if (store.kelompoks.some((k) => k.id !== klp.id && k.namaKelompok.toLowerCase() === newName.toLowerCase())) {
      throw new Error(`Nama kelompok '${newName}' sudah digunakan.`);
    }
    const prevName = klp.namaKelompok;
    klp.namaKelompok = newName;
    store.kelompokHistory.unshift({
      id: `kh-${Date.now()}-r`,
      kelompokId: klp.id,
      actionType: "RENAME",
      previousName: prevName,
      newName,
      reason: updates.reason,
      changedBy: actor.username,
      createdAt: now,
    });
  }

  if (updates.desaId && updates.desaId !== klp.desaId) {
    const prevDesa = store.desas.find((d) => d.id === klp.desaId);
    const nextDesa = store.desas.find((d) => d.id === updates.desaId);
    if (!nextDesa) throw new Error("Desa internal tujuan tidak ditemukan.");
    klp.desaId = nextDesa.id;
    store.kelompokHistory.unshift({
      id: `kh-${Date.now()}-m`,
      kelompokId: klp.id,
      actionType: "MOVE_DESA",
      previousDesaId: prevDesa?.id,
      previousDesaName: prevDesa?.nama,
      newDesaId: nextDesa.id,
      newDesaName: nextDesa.nama,
      reason: updates.reason,
      changedBy: actor.username,
      createdAt: now,
    });
  }

  if (updates.alamat !== undefined) klp.alamat = updates.alamat;
  if (updates.koordinatMaps !== undefined) klp.koordinatMaps = updates.koordinatMaps;
  klp.updatedAt = now;

  saveJamaahStore(store);
  return klp;
}

export function setKelompokActiveStatus(
  actor: JamaahActorContext,
  kelompokId: string,
  isActive: boolean,
  reason?: string
): KelompokMaster {
  if (!isSuperadminActor(actor)) {
    throw new Error("DENY: Hanya Superadmin yang berwenang mengaktifkan/menonaktifkan kelompok.");
  }
  const store = getJamaahStore();
  const klp = store.kelompoks.find((k) => k.id === kelompokId);
  if (!klp) throw new Error("Kelompok tidak ditemukan.");

  const now = new Date().toISOString();
  klp.isActive = isActive;
  klp.archivedAt = isActive ? null : now;
  klp.archivedBy = isActive ? null : actor.username;
  klp.updatedAt = now;

  store.kelompokHistory.unshift({
    id: `kh-${Date.now()}`,
    kelompokId: klp.id,
    actionType: isActive ? "REACTIVATE" : "DEACTIVATE",
    reason,
    changedBy: actor.username,
    createdAt: now,
  });

  saveJamaahStore(store);
  return klp;
}

/**
 * Guard: prevents deleting a kelompok that still has jamaah or attendance records.
 */
export function deleteKelompokSafely(actor: JamaahActorContext, kelompokId: string): void {
  if (!isSuperadminActor(actor)) {
    throw new Error("DENY: Hanya Superadmin yang berwenang mengelola penghapusan kelompok.");
  }
  const store = getJamaahStore();
  const klp = store.kelompoks.find((k) => k.id === kelompokId);
  if (!klp) throw new Error("Kelompok tidak ditemukan.");

  const hasMembers = store.jamaah.some((j) => j.kelompokId === kelompokId);
  const presensi = getPresensi();
  const hasAttendance = presensi.some(
    (p) => p.namaKelompok.toLowerCase() === klp.namaKelompok.toLowerCase()
  );

  if (hasMembers || hasAttendance) {
    throw new Error(
      `DITOLAK: Kelompok '${klp.namaKelompok}' masih memiliki relasi jama'ah atau riwayat presensi. Gunakan fitur Nonaktifkan/Arsipkan.`
    );
  }

  store.kelompoks = store.kelompoks.filter((k) => k.id !== kelompokId);
  saveJamaahStore(store);
}

// ============================================================================
// JAMA'AH CRUD, DYNAMIC AGE, EDUCATION, 6 STATUSES & TRANSFER HISTORY
// ============================================================================

export function enrichJamaahList(
  records: JamaahRecord[],
  kelompoks: KelompokMaster[],
  desas: DesaInternalMaster[],
  referenceDateIso: string = getJakartaTodayIso()
): JamaahEnriched[] {
  const safeRecords = toSafeArray<JamaahRecord>(records);
  const safeKelompoks = toSafeArray<KelompokMaster>(kelompoks);
  const safeDesas = toSafeArray<DesaInternalMaster>(desas);
  const klpMap = new Map(safeKelompoks.map((k) => [k.id, k]));
  const desaMap = new Map(safeDesas.map((d) => [d.id, d]));

  return safeRecords
    .filter((r) => !r.isMerged && !r.isDeleted)
    .map((r) => {
      const klp = klpMap.get(r.kelompokId);
      const desa = klp ? desaMap.get(klp.desaId) : undefined;
      const usiaDinamis = calculateDynamicAge(r.tanggalLahir, referenceDateIso);
      const kategoriUsia = getAgeCategoryFromAge(usiaDinamis);
      return {
        ...r,
        namaKelompok: klp?.namaKelompok || "Kelompok Tidak Dikenal",
        desaId: desa?.id || "",
        namaDesa: desa?.nama || "Desa Tidak Dikenal",
        kelompokIsActive: klp?.isActive ?? false,
        usiaDinamis,
        kategoriUsia,
        isActiveCounted: r.statusJamaah === "Aktif" && !r.isMerged && !r.isDeleted,
      };
    });
}

export function getScopedJamaah(
  actor: JamaahActorContext,
  referenceDateIso: string = getJakartaTodayIso()
): JamaahEnriched[] {
  const store = getJamaahStore();
  const allowedKelompokIds = new Set(
    store.kelompoks
      .filter((k) => canAccessKelompok(actor, k, store.desas))
      .map((k) => k.id)
  );
  const scoped = store.jamaah.filter(
    (j) => !j.isMerged && !j.isDeleted && allowedKelompokIds.has(j.kelompokId)
  );
  return enrichJamaahList(scoped, store.kelompoks, store.desas, referenceDateIso);
}

const reservedNisRegistry = new Set<string>();

export function generateNextUniqueNis(
  existingRecords: Array<{ nisInternal?: string }>,
  year = new Date().getFullYear(),
  extraUsedNis?: Iterable<string>,
): string {
  const used = new Set<string>();
  let maxSeq = 1000;
  const nisPattern = /^NIS-(\d{4})(\d+)$/i;

  const inspectNis = (raw?: string) => {
    const clean = (raw || "").trim();
    if (!clean) return;
    used.add(clean.toLowerCase());
    const m = clean.match(nisPattern);
    if (m) {
      const seqNum = Number(m[2]);
      if (Number.isFinite(seqNum) && seqNum > maxSeq) {
        maxSeq = seqNum;
      }
    }
  };

  for (const r of existingRecords) {
    inspectNis(r.nisInternal);
  }
  if (extraUsedNis) {
    for (const extra of extraUsedNis) {
      inspectNis(extra);
    }
  }
  for (const reserved of reservedNisRegistry) {
    inspectNis(reserved);
  }

  let candidateSeq = maxSeq + 1;
  while (true) {
    const candidate = `NIS-${year}${String(candidateSeq).padStart(4, "0")}`;
    if (!used.has(candidate.toLowerCase())) {
      return candidate;
    }
    candidateSeq++;
  }
}

export function createJamaahRecord(
  actor: JamaahActorContext,
  input: {
    id?: string;
    namaLengkap: string;
    pronunciationAlias?: string;
    nisInternal?: string;
    kelompokId: string;
    jenisKelamin: "Laki-laki" | "Perempuan";
    tanggalLahir?: string | null;
    alamat?: string;
    namaOrangTua?: string;
    whatsappOrangTua?: string;
    namaSekolah?: string;
    kelas?: string;
    statusJamaah?: JamaahStatus;
    rfidUid?: string;
    catatan?: string;
    allowInactiveGroupOverride?: boolean;
  }
): JamaahEnriched {
  if (!canMutateJamaah(actor)) {
    throw new Error("DENY: Akun Viewer hanya memiliki akses baca.");
  }
  const store = getJamaahStore();
  const klp = store.kelompoks.find((k) => k.id === input.kelompokId);
  if (!klp) throw new Error("Kelompok tidak ditemukan.");
  if (!canAccessKelompok(actor, klp, store.desas)) {
    throw new Error(`DENY: Anda tidak berwenang menambahkan jama'ah ke ${klp.namaKelompok}.`);
  }
  if (!klp.isActive && !(isSuperadminActor(actor) && input.allowInactiveGroupOverride)) {
    throw new Error(
      `DITOLAK: ${klp.namaKelompok} berstatus nonaktif dan tidak dapat menerima pendaftaran baru tanpa otorisasi Superadmin.`
    );
  }

  const dobCheck = validateOptionalDateOfBirth(input.tanggalLahir);
  if (!dobCheck.valid) {
    throw new Error(dobCheck.reason || "Format tanggal lahir tidak valid.");
  }

  const now = new Date().toISOString();
  const requestedId = input.id?.trim();
  const id =
    requestedId && !store.jamaah.some((j) => j.id === requestedId)
      ? requestedId
      : `g-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const nis = (input.nisInternal || generateNextUniqueNis(store.jamaah)).trim();

  if (
    reservedNisRegistry.has(nis.toLowerCase()) ||
    store.jamaah.some((j) => !j.isMerged && !j.isDeleted && j.nisInternal.toLowerCase() === nis.toLowerCase())
  ) {
    throw new Error(`NIS Internal '${nis}' sudah digunakan atau tercatat pada riwayat sistem.`);
  }
  reservedNisRegistry.add(nis.toLowerCase());

  const record: JamaahRecord = {
    id,
    nisInternal: nis,
    kelompokId: klp.id,
    namaLengkap: input.namaLengkap.trim(),
    pronunciationAlias: input.pronunciationAlias?.trim() || undefined,
    jenisKelamin: input.jenisKelamin,
    tanggalLahir: dobCheck.normalizedIso,
    alamat: (input.alamat || "").trim(),
    namaOrangTua: (input.namaOrangTua || "").trim(),
    whatsappOrangTua: (input.whatsappOrangTua || "").trim(),
    namaSekolah: input.namaSekolah?.trim() || undefined,
    kelas: input.kelas?.trim() || undefined,
    statusJamaah: input.statusJamaah || "Aktif",
    rfidUid: input.rfidUid?.trim() || undefined,
    catatan: (input.catatan || "").trim(),
    isMerged: false,
    mergedIntoId: null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.username,
    updatedBy: actor.username,
  };

  const desa = store.desas.find((d) => d.id === klp.desaId);
  store.jamaah.push(record);
  store.mutations.unshift({
    id: `mut-${Date.now()}`,
    generusId: record.id,
    namaJamaahSnapshot: record.namaLengkap,
    mutationType: "CREATE",
    targetKelompokId: klp.id,
    targetKelompokName: klp.namaKelompok,
    targetDesaId: desa?.id,
    targetDesaName: desa?.nama,
    targetStatus: record.statusJamaah,
    effectiveDate: getJakartaTodayIso(),
    changedBy: actor.username,
    changedByRole: actor.role,
    createdAt: now,
  });

  saveJamaahStore(store, { skipNormalize: true });
  return enrichJamaahList([record], store.kelompoks, store.desas)[0];
}

export function updateJamaahBiodata(
  actor: JamaahActorContext,
  generusId: string,
  updates: Partial<{
    namaLengkap: string;
    pronunciationAlias: string;
    nisInternal: string;
    jenisKelamin: "Laki-laki" | "Perempuan";
    tanggalLahir: string | null;
    alamat: string;
    namaOrangTua: string;
    whatsappOrangTua: string;
    namaSekolah: string;
    kelas: string;
    rfidUid: string;
    catatan: string;
  }>,
  reason?: string
): JamaahEnriched {
  if (!canMutateJamaah(actor)) {
    throw new Error("DENY: Akun Viewer hanya memiliki akses baca.");
  }
  const store = getJamaahStore();
  const record = store.jamaah.find((j) => j.id === generusId && !j.isMerged && !j.isDeleted);
  if (!record) throw new Error("Data jama'ah tidak ditemukan.");

  const klp = store.kelompoks.find((k) => k.id === record.kelompokId);
  if (!klp || !canAccessKelompok(actor, klp, store.desas)) {
    throw new Error("DENY: Anda tidak berwenang mengubah biodata jama'ah di luar wilayah kewenangan Anda.");
  }

  if (updates.nisInternal !== undefined) {
    const nextNis = updates.nisInternal.trim();
    if (
      nextNis &&
      store.jamaah.some(
        (j) => !j.isMerged && !j.isDeleted && j.id !== generusId && j.nisInternal.toLowerCase() === nextNis.toLowerCase()
      )
    ) {
      throw new Error(`NIS Internal '${nextNis}' sudah digunakan oleh jama'ah lain.`);
    }
  }

  const normalizedUpdates: Record<string, unknown> = { ...updates };
  if (updates.tanggalLahir !== undefined) {
    const dobCheck = validateOptionalDateOfBirth(updates.tanggalLahir);
    if (!dobCheck.valid) {
      throw new Error(dobCheck.reason || "Format tanggal lahir tidak valid.");
    }
    normalizedUpdates.tanggalLahir = dobCheck.normalizedIso;
  }

  const changedFields: Record<string, { oldValue: unknown; newValue: unknown }> = {};
  const keys = Object.keys(normalizedUpdates) as (keyof typeof updates)[];
  for (const key of keys) {
    const newVal = normalizedUpdates[key];
    if (newVal !== undefined && newVal !== record[key]) {
      changedFields[key] = { oldValue: record[key] ?? "", newValue: newVal };
      (record as unknown as Record<string, unknown>)[key] = typeof newVal === "string" ? newVal.trim() : newVal;
    }
  }

  const now = new Date().toISOString();
  record.updatedAt = now;
  record.updatedBy = actor.username;

  if (Object.keys(changedFields).length > 0) {
    store.mutations.unshift({
      id: `mut-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      generusId: record.id,
      namaJamaahSnapshot: record.namaLengkap,
      mutationType: "BIODATA_UPDATE",
      previousKelompokId: klp.id,
      previousKelompokName: klp.namaKelompok,
      targetKelompokId: klp.id,
      targetKelompokName: klp.namaKelompok,
      changedFields,
      effectiveDate: getJakartaTodayIso(),
      reason,
      changedBy: actor.username,
      changedByRole: actor.role,
      createdAt: now,
    });
  }

  saveJamaahStore(store, { skipNormalize: true });
  return enrichJamaahList([record], store.kelompoks, store.desas)[0];
}

export function changeJamaahStatus(
  actor: JamaahActorContext,
  params: {
    generusId: string;
    newStatus: JamaahStatus;
    effectiveDate?: string;
    reason?: string;
  }
): JamaahEnriched {
  if (!canMutateJamaah(actor)) {
    throw new Error("DENY: Akun Viewer hanya memiliki akses baca.");
  }
  const store = getJamaahStore();
  const record = store.jamaah.find((j) => j.id === params.generusId && !j.isMerged && !j.isDeleted);
  if (!record) throw new Error("Data jama'ah tidak ditemukan.");

  const klp = store.kelompoks.find((k) => k.id === record.kelompokId);
  if (!klp || !canAccessKelompok(actor, klp, store.desas)) {
    throw new Error("DENY: Akses ditolak untuk mengubah status jama'ah di luar wilayah Anda.");
  }

  const prevStatus = record.statusJamaah;
  if (prevStatus === params.newStatus) {
    return enrichJamaahList([record], store.kelompoks, store.desas)[0];
  }

  const now = new Date().toISOString();
  const desa = store.desas.find((d) => d.id === klp.desaId);
  record.statusJamaah = params.newStatus;
  record.updatedAt = now;
  record.updatedBy = actor.username;

  store.mutations.unshift({
    id: `mut-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    generusId: record.id,
    namaJamaahSnapshot: record.namaLengkap,
    mutationType: "STATUS_CHANGE",
    previousKelompokId: klp.id,
    previousKelompokName: klp.namaKelompok,
    targetKelompokId: klp.id,
    targetKelompokName: klp.namaKelompok,
    previousDesaId: desa?.id,
    previousDesaName: desa?.nama,
    targetDesaId: desa?.id,
    targetDesaName: desa?.nama,
    previousStatus: prevStatus,
    targetStatus: params.newStatus,
    effectiveDate: params.effectiveDate || getJakartaTodayIso(),
    reason: params.reason,
    changedBy: actor.username,
    changedByRole: actor.role,
    createdAt: now,
  });

  saveJamaahStore(store, { skipNormalize: true });
  return enrichJamaahList([record], store.kelompoks, store.desas)[0];
}

/**
 * Transfers a jama'ah between groups or villages while strictly preserving generus.id.
 */
export function transferJamaahGroup(
  actor: JamaahActorContext,
  params: {
    generusId: string;
    targetKelompokId: string;
    effectiveDate?: string;
    reason?: string;
    newStatus?: JamaahStatus;
  }
): JamaahEnriched {
  if (!canMutateJamaah(actor)) {
    throw new Error("DENY: Akun Viewer hanya memiliki akses baca.");
  }
  const store = getJamaahStore();
  const record = store.jamaah.find((j) => j.id === params.generusId && !j.isMerged && !j.isDeleted);
  if (!record) throw new Error("Data jama'ah tidak ditemukan.");

  const prevKlp = store.kelompoks.find((k) => k.id === record.kelompokId);
  const targetKlp = store.kelompoks.find((k) => k.id === params.targetKelompokId);
  if (!prevKlp || !targetKlp) throw new Error("Kelompok asal atau tujuan tidak ditemukan.");
  if (!targetKlp.isActive && !isSuperadminActor(actor)) {
    throw new Error(`DITOLAK: ${targetKlp.namaKelompok} berstatus nonaktif.`);
  }
  if (!canAccessKelompok(actor, prevKlp, store.desas)) {
    throw new Error("DENY: Anda tidak berwenang memindahkan jama'ah dari kelompok luar kewenangan Anda.");
  }
  if (actor.level === "kelompok" && !canAccessKelompok(actor, targetKlp, store.desas)) {
    throw new Error("DENY: Pengurus kelompok tidak dapat memindahkan jama'ah lintas kelompok tanpa eskalasi Desa/Daerah.");
  }
  if (actor.level === "desa" && !canAccessKelompok(actor, targetKlp, store.desas)) {
    throw new Error("DENY: Pengurus desa tidak dapat memindahkan jama'ah ke luar desa internalnya.");
  }

  const prevDesa = store.desas.find((d) => d.id === prevKlp.desaId);
  const targetDesa = store.desas.find((d) => d.id === targetKlp.desaId);
  const isVillageTransfer = prevKlp.desaId !== targetKlp.desaId;
  const prevStatus = record.statusJamaah;
  const now = new Date().toISOString();

  // Preserve record.id! Only update kelompokId and optional status
  record.kelompokId = targetKlp.id;
  if (params.newStatus) {
    record.statusJamaah = params.newStatus;
  }
  record.updatedAt = now;
  record.updatedBy = actor.username;

  store.mutations.unshift({
    id: `mut-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    generusId: record.id,
    namaJamaahSnapshot: record.namaLengkap,
    mutationType: isVillageTransfer ? "VILLAGE_TRANSFER" : "GROUP_TRANSFER",
    previousKelompokId: prevKlp.id,
    previousKelompokName: prevKlp.namaKelompok,
    targetKelompokId: targetKlp.id,
    targetKelompokName: targetKlp.namaKelompok,
    previousDesaId: prevDesa?.id,
    previousDesaName: prevDesa?.nama,
    targetDesaId: targetDesa?.id,
    targetDesaName: targetDesa?.nama,
    previousStatus: prevStatus,
    targetStatus: record.statusJamaah,
    effectiveDate: params.effectiveDate || getJakartaTodayIso(),
    reason: params.reason,
    changedBy: actor.username,
    changedByRole: actor.role,
    createdAt: now,
  });

  saveJamaahStore(store, { skipNormalize: true });
  return enrichJamaahList([record], store.kelompoks, store.desas)[0];
}

/**
 * Authorizes and soft-deletes a Generus record inside local/server store,
 * appending an immutable DELETE mutation entry for auditability.
 */
export function deleteJamaahRecord(
  actor: JamaahActorContext,
  params: { generusId: string; reason: string }
): { deletedRecord: JamaahRecord; mutation: JamaahMutationRecord } {
  if (!canMutateJamaah(actor)) {
    throw new Error("DENY: Akun Viewer hanya memiliki akses baca dan tidak dapat menghapus data.");
  }
  const cleanReason = (params.reason || "").trim();
  if (cleanReason.length < 3) {
    throw new Error("Alasan penghapusan wajib diisi minimal 3 karakter.");
  }

  const store = getJamaahStore();
  const idx = store.jamaah.findIndex((j) => j.id === params.generusId && !j.isMerged && !j.isDeleted);
  if (idx < 0) {
    throw new Error("Data Generus tidak ditemukan atau sudah dihapus.");
  }
  const record = store.jamaah[idx];
  const klp = store.kelompoks.find((k) => k.id === record.kelompokId);
  if (!klp || !canAccessKelompok(actor, klp, store.desas)) {
    throw new Error("DENY: Anda tidak berwenang menghapus data Generus di luar wilayah kewenangan Anda.");
  }

  const desa = store.desas.find((d) => d.id === klp.desaId);
  const now = new Date().toISOString();
  const deletedSnapshot: JamaahRecord = {
    ...record,
    isDeleted: true,
    deletedAt: now,
    deletedBy: actor.username,
    deleteReason: cleanReason,
    updatedAt: now,
    updatedBy: actor.username,
  };

  // Track deleted NIS so newly created identities never collide or reuse retired NIS
  if (record.nisInternal) {
    reservedNisRegistry.add(record.nisInternal.toLowerCase());
  }

  // Remove from active store.jamaah list so UI and searches never surface deleted entries
  store.jamaah.splice(idx, 1);

  const mutation: JamaahMutationRecord = {
    id: `mut-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    generusId: record.id,
    namaJamaahSnapshot: record.namaLengkap,
    mutationType: "DELETE",
    previousKelompokId: klp.id,
    previousKelompokName: klp.namaKelompok,
    previousDesaId: desa?.id,
    previousDesaName: desa?.nama,
    previousStatus: record.statusJamaah,
    effectiveDate: getJakartaTodayIso(),
    reason: cleanReason,
    changedBy: actor.username,
    changedByRole: actor.role,
    createdAt: now,
  };
  store.mutations.unshift(mutation);
  saveJamaahStore(store, { skipNormalize: true });

  return { deletedRecord: deletedSnapshot, mutation };
}

/**
 * Memulihkan biodata Generus yang dihapus secara lunak dengan mempertahankan ID internal dan NIS lama.
 */
export function restoreJamaahRecord(
  actor: JamaahActorContext,
  params: { restoredRecord: JamaahRecord; reason?: string },
): { restoredRecord: JamaahRecord; mutation: JamaahMutationRecord } {
  if (!canMutateJamaah(actor)) {
    throw new Error("DENY: Akun Viewer hanya memiliki akses baca dan tidak dapat memulihkan data.");
  }
  const store = getJamaahStore();
  const klp = store.kelompoks.find((k) => k.id === params.restoredRecord.kelompokId);
  if (!klp || !canAccessKelompok(actor, klp, store.desas)) {
    throw new Error("DENY: Anda tidak berwenang memulihkan data Generus di luar wilayah kewenangan Anda.");
  }
  const desa = store.desas.find((d) => d.id === klp.desaId);
  const now = new Date().toISOString();
  const activeRecord: JamaahRecord = {
    ...params.restoredRecord,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    deleteReason: null,
    updatedAt: now,
    updatedBy: actor.username,
  };

  store.jamaah = [
    activeRecord,
    ...store.jamaah.filter((j) => j.id !== activeRecord.id),
  ];

  const mutation: JamaahMutationRecord = {
    id: `mut-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    generusId: activeRecord.id,
    namaJamaahSnapshot: activeRecord.namaLengkap,
    mutationType: "RESTORE",
    targetKelompokId: klp.id,
    targetKelompokName: klp.namaKelompok,
    targetDesaId: desa?.id,
    targetDesaName: desa?.nama,
    targetStatus: activeRecord.statusJamaah,
    effectiveDate: getJakartaTodayIso(),
    reason: (params.reason || "Pemulihan data Generus terhapus").trim(),
    changedBy: actor.username,
    changedByRole: actor.role,
    createdAt: now,
  };
  store.mutations.unshift(mutation);
  saveJamaahStore(store, { skipNormalize: true });

  return { restoredRecord: activeRecord, mutation };
}

export function getJamaahMutationHistory(
  actor: JamaahActorContext,
  generusId?: string
): JamaahMutationRecord[] {
  const store = getJamaahStore();
  const allowedKlpIds = new Set(getScopedKelompoks(actor, true).map((k) => k.id));
  const allowedGenerusIds = new Set(
    store.jamaah.filter((j) => allowedKlpIds.has(j.kelompokId)).map((j) => j.id)
  );

  return store.mutations.filter((m) => {
    if (generusId && m.generusId !== generusId) return false;
    return (
      allowedGenerusIds.has(m.generusId) ||
      (m.previousKelompokId && allowedKlpIds.has(m.previousKelompokId)) ||
      (m.targetKelompokId && allowedKlpIds.has(m.targetKelompokId))
    );
  });
}

// ============================================================================
// UNIFIED COMBINATION FILTER (SHARED BY DASHBOARD, TABLE, PREVIEW & EXPORTS)
// ============================================================================

export function createDefaultFilterState(): ReportFilterState {
  const year = Number(getJakartaTodayIso().slice(0, 4));
  return {
    desaId: "Semua",
    kelompokId: "Semua",
    kategoriUsia: "Semua",
    jenisKelamin: "Semua",
    pendidikanFilter: "Semua",
    namaSekolah: "",
    kelas: "",
    statusJamaah: "Semua",
    period: { preset: "THIS_YEAR", year },
    jenisKegiatan: "Semua",
    searchQuery: "",
  };
}

export function filterJamaahByCriteria(
  actor: JamaahActorContext,
  filter: ReportFilterState,
  referenceDateIso: string = getJakartaTodayIso()
): JamaahEnriched[] {
  const scoped = getScopedJamaah(actor, referenceDateIso);
  const search = (filter.searchQuery || "").trim().toLowerCase();
  const schoolSearch = (filter.namaSekolah || "").trim().toLowerCase();
  const kelasSearch = (filter.kelas || "").trim().toLowerCase();

  return scoped.filter((j) => {
    if (filter.desaId !== "Semua" && j.desaId !== filter.desaId) return false;
    if (filter.kelompokId !== "Semua" && j.kelompokId !== filter.kelompokId) return false;
    if (filter.kategoriUsia !== "Semua" && j.kategoriUsia !== filter.kategoriUsia) return false;
    if (filter.jenisKelamin !== "Semua" && j.jenisKelamin !== filter.jenisKelamin) return false;
    if (filter.statusJamaah !== "Semua" && j.statusJamaah !== filter.statusJamaah) return false;

    const hasEdu = Boolean((j.namaSekolah || "").trim() || (j.kelas || "").trim());
    if (filter.pendidikanFilter === "Ada Pendidikan" && !hasEdu) return false;
    if (filter.pendidikanFilter === "Belum Ada Pendidikan" && hasEdu) return false;

    if (schoolSearch && !(j.namaSekolah || "").toLowerCase().includes(schoolSearch)) return false;
    if (kelasSearch && !(j.kelas || "").toLowerCase().includes(kelasSearch)) return false;

    if (search) {
      const hit =
        j.namaLengkap.toLowerCase().includes(search) ||
        j.nisInternal.toLowerCase().includes(search) ||
        j.namaDesa.toLowerCase().includes(search) ||
        j.namaKelompok.toLowerCase().includes(search) ||
        (j.namaSekolah || "").toLowerCase().includes(search) ||
        (j.kelas || "").toLowerCase().includes(search) ||
        j.namaOrangTua.toLowerCase().includes(search);
      if (!hit) return false;
    }

    return true;
  });
}

export function filterMutationsByCriteria(
  actor: JamaahActorContext,
  filter: ReportFilterState
): JamaahMutationRecord[] {
  const range = resolvePeriodRange(filter.period);
  const allScoped = getJamaahMutationHistory(actor);
  const store = getJamaahStore();
  const klpMap = new Map(store.kelompoks.map((k) => [k.id, k]));

  return allScoped.filter((m) => {
    if (m.effectiveDate < range.startDate || m.effectiveDate > range.endDate) return false;
    if (filter.kelompokId !== "Semua") {
      if (m.targetKelompokId !== filter.kelompokId && m.previousKelompokId !== filter.kelompokId) {
        return false;
      }
    }
    if (filter.desaId !== "Semua") {
      const tDesa = m.targetDesaId || (m.targetKelompokId ? klpMap.get(m.targetKelompokId)?.desaId : undefined);
      const pDesa = m.previousDesaId || (m.previousKelompokId ? klpMap.get(m.previousKelompokId)?.desaId : undefined);
      if (tDesa !== filter.desaId && pDesa !== filter.desaId) return false;
    }
    return true;
  });
}

export function addAppNotification(
  notif: Omit<AppNotification, "id" | "isRead" | "createdAt">
): AppNotification {
  const store = getJamaahStore();
  const entry: AppNotification = {
    ...notif,
    id: `ntf-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    isRead: false,
    createdAt: new Date().toISOString(),
  };
  store.notifications.unshift(entry);
  if (store.notifications.length > 200) {
    store.notifications = store.notifications.slice(0, 200);
  }
  saveJamaahStore(store);
  return entry;
}

export function getScopedNotifications(actor: JamaahActorContext): AppNotification[] {
  const store = getJamaahStore();
  const notifications = toSafeArray<AppNotification>(store.notifications);
  const actorScopeLower = (actor?.scope || "").toLowerCase();
  return notifications.filter((n) => {
    if (isGlobalOrDaerahAdmin(actor)) return true;
    if (n.targetUsername && n.targetUsername === actor?.username) return true;
    const targetScope = typeof n.targetScope === "string" ? n.targetScope : "";
    return targetScope === "Semua" || targetScope.toLowerCase() === actorScopeLower;
  });
}

export function markNotificationRead(actor: JamaahActorContext, notifId?: string): void {
  const store = getJamaahStore();
  const notifications = toSafeArray<AppNotification>(store.notifications);
  for (const n of notifications) {
    if (!notifId || n.id === notifId) {
      if (isGlobalOrDaerahAdmin(actor) || n.targetScope === "Semua" || n.targetScope === actor.scope || n.targetUsername === actor.username) {
        n.isRead = true;
      }
    }
  }
  store.notifications = notifications;
  saveJamaahStore(store);
}
