// ============================================================================
// PENDANAAN TERINTEGRASI SERVICE ENGINE (DATABASE JAMAAH + SIAR-SIAR + KAS PPG)
// ============================================================================

import { getRawCacheItem, loadData, saveData } from "../mockDataHelper";
import { getUserDetails } from "../mockData";
import { getJakartaDateParts, getJakartaTodayIso } from "../jamaah/ageAndPeriod";
import {
  formatDateDDMMYYYY,
  formatDesaDisplayName,
  formatKelompokDisplayName,
} from "../jamaah/displayFormat";
import {
  getJamaahStore,
  normalizeDesaNameStr,
  normalizeGroupName,
  sortDesasByConfig,
  sortKelompoksByDesaConfig,
} from "../jamaah/jamaahService";
import type { DesaInternalMaster, JamaahRecord, KelompokMaster } from "../jamaah/types";
import type {
  BatchSiarResult,
  BatchSiarRowInput,
  DanaPpgMonthlyMap,
  DanaPpgPersistedRecord,
  FinanceAuditLogRecord,
  KasPpgCategory,
  KasPpgTransactionRecord,
  KasPpgTransactionType,
  PendanaanActorContext,
  PendanaanDashboardFilter,
  PendanaanIntegratedStore,
  SiarDashboardIndicators,
  SiarKunjunganRecord,
  SiarPeriod,
  SiarSetoranRecord,
  SiarTransactionRecord,
  VisitStatus,
} from "./types";

const PENDANAAN_STORAGE_KEY = "sim_tpq_pendanaan_integrated_v1";

function nowIso(): string {
  return new Date().toISOString();
}

function makeUid(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now()}-${rand}`;
}

export function formatRupiah(value: number): string {
  return `Rp ${Math.round(Number(value || 0)).toLocaleString("id-ID")}`;
}

export function createEmptyDanaBulanan(): DanaPpgMonthlyMap {
  return {
    januari: 0,
    februari: 0,
    maret: 0,
    april: 0,
    mei: 0,
    juni: 0,
    juli: 0,
    agustus: 0,
    september: 0,
    oktober: 0,
    november: 0,
    desember: 0,
  };
}

/**
 * Resolves the canonical Saturday ISO date (YYYY-MM-DD) for weekly Siar-Siar collection.
 * - Saturday -> itself
 * - Sunday..Tuesday -> previous Saturday (post-collection / catch-up input)
 * - Wednesday..Friday -> upcoming Saturday
 */
export function resolveCanonicalSaturdayIso(referenceIso: string = getJakartaTodayIso()): string {
  const match = String(referenceIso || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const baseDate = match
    ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
    : new Date();
  const dow = baseDate.getUTCDay(); // 0=Sun .. 6=Sat
  let diffDays = 0;
  if (dow === 6) diffDays = 0;
  else if (dow <= 2) diffDays = -(dow + 1); // Sun(-1), Mon(-2), Tue(-3)
  else diffDays = 6 - dow; // Wed(+3), Thu(+2), Fri(+1)

  const sat = new Date(baseDate.getTime() + diffDays * 86_400_000);
  const y = sat.getUTCFullYear();
  const m = String(sat.getUTCMonth() + 1).padStart(2, "0");
  const d = String(sat.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function buildSiarPeriodFromSaturdayIso(
  saturdayIso: string,
  createdBy = "system"
): SiarPeriod {
  const cleanIso = /^\d{4}-\d{2}-\d{2}$/.test(saturdayIso)
    ? saturdayIso
    : resolveCanonicalSaturdayIso(getJakartaTodayIso());
  const [yStr, mStr, dStr] = cleanIso.split("-");
  const tahun = Number(yStr);
  const bulan = Number(mStr);
  const day = Number(dStr);
  const mingguKe = Math.min(5, Math.max(1, Math.ceil(day / 7)));
  return {
    id: `per-${cleanIso}`,
    kodePeriode: `SIAR-${cleanIso}`,
    namaPeriode: `Sabtu, ${formatDateDDMMYYYY(cleanIso)} (M${mingguKe})`,
    tanggalSabtu: cleanIso,
    bulan,
    tahun,
    mingguKe,
    isClosed: false,
    createdBy,
    createdAt: nowIso(),
  };
}

export function generateSaturdayPeriodsForWindow(
  anchorIso: string = getJakartaTodayIso(),
  pastWeeks = 8,
  futureWeeks = 2
): SiarPeriod[] {
  const currentSatIso = resolveCanonicalSaturdayIso(anchorIso);
  const [y, m, d] = currentSatIso.split("-").map(Number);
  const anchorMs = Date.UTC(y, m - 1, d);
  const periods: SiarPeriod[] = [];
  for (let offset = -pastWeeks; offset <= futureWeeks; offset++) {
    const dt = new Date(anchorMs + offset * 7 * 86_400_000);
    const iso = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(
      dt.getUTCDate()
    ).padStart(2, "0")}`;
    periods.push(buildSiarPeriodFromSaturdayIso(iso));
  }
  return periods.sort((a, b) => b.tanggalSabtu.localeCompare(a.tanggalSabtu));
}

function createInitialStore(): PendanaanIntegratedStore {
  return {
    version: 1,
    periods: generateSaturdayPeriodsForWindow(getJakartaTodayIso(), 8, 2),
    kunjunganStatuses: [],
    siarTransactions: [],
    setorans: [],
    kasTransactions: [],
    danaPpgRecords: [],
    auditLogs: [],
    updatedAt: nowIso(),
  };
}

let cachedPendanaanStoreRaw: string | null = null;
let cachedPendanaanStoreObj: PendanaanIntegratedStore | null = null;

function ensureStoreNormalized(raw: Partial<PendanaanIntegratedStore> | null | undefined): PendanaanIntegratedStore {
  const base = createInitialStore();
  if (!raw || typeof raw !== "object") return base;

  const periodMap = new Map<string, SiarPeriod>();
  for (const p of base.periods) periodMap.set(p.id, p);
  for (const p of Array.isArray(raw.periods) ? raw.periods : []) {
    if (p && p.id) periodMap.set(p.id, p);
  }

  return {
    version: typeof raw.version === "number" ? raw.version : 1,
    periods: Array.from(periodMap.values()).sort((a, b) =>
      b.tanggalSabtu.localeCompare(a.tanggalSabtu)
    ),
    kunjunganStatuses: Array.isArray(raw.kunjunganStatuses) ? raw.kunjunganStatuses : [],
    siarTransactions: Array.isArray(raw.siarTransactions) ? raw.siarTransactions : [],
    setorans: Array.isArray(raw.setorans) ? raw.setorans : [],
    kasTransactions: Array.isArray(raw.kasTransactions) ? raw.kasTransactions : [],
    danaPpgRecords: Array.isArray(raw.danaPpgRecords) ? raw.danaPpgRecords : [],
    auditLogs: Array.isArray(raw.auditLogs) ? raw.auditLogs : [],
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : nowIso(),
  };
}

export function getPendanaanStore(): PendanaanIntegratedStore {
  if (typeof window !== "undefined") {
    const rawStr = getRawCacheItem(PENDANAAN_STORAGE_KEY);
    if (rawStr && rawStr === cachedPendanaanStoreRaw && cachedPendanaanStoreObj) {
      return cachedPendanaanStoreObj;
    }
    const loaded = ensureStoreNormalized(
      loadData<Partial<PendanaanIntegratedStore>>(PENDANAAN_STORAGE_KEY, createInitialStore())
    );
    if (rawStr) {
      cachedPendanaanStoreRaw = rawStr;
      cachedPendanaanStoreObj = loaded;
    }
    return loaded;
  }

  const loaded = ensureStoreNormalized(
    loadData<Partial<PendanaanIntegratedStore>>(PENDANAAN_STORAGE_KEY, createInitialStore())
  );
  return loaded;
}

export function savePendanaanStore(store: PendanaanIntegratedStore): PendanaanIntegratedStore {
  const normalized = ensureStoreNormalized({
    ...store,
    updatedAt: nowIso(),
  });
  cachedPendanaanStoreRaw = null;
  cachedPendanaanStoreObj = normalized;
  saveData(PENDANAAN_STORAGE_KEY, normalized);
  return normalized;
}

export function mergeRemotePendanaanStore(
  remote: Partial<PendanaanIntegratedStore>
): PendanaanIntegratedStore {
  const local = getPendanaanStore();

  const mergeById = <T extends { id: string }>(localArr: T[], remoteArr?: T[]): T[] => {
    const map = new Map<string, T>();
    for (const item of localArr) if (item && item.id) map.set(item.id, item);
    for (const item of Array.isArray(remoteArr) ? remoteArr : []) {
      if (item && item.id) map.set(item.id, item);
    }
    return Array.from(map.values());
  };

  // For authoritative server snapshots, remote lists replace deleted/superseded state cleanly while keeping extra period templates
  const merged = ensureStoreNormalized({
    version: Math.max(local.version, remote.version || 1),
    periods: mergeById(local.periods, remote.periods),
    kunjunganStatuses: Array.isArray(remote.kunjunganStatuses)
      ? remote.kunjunganStatuses
      : local.kunjunganStatuses,
    siarTransactions: Array.isArray(remote.siarTransactions)
      ? remote.siarTransactions
      : local.siarTransactions,
    setorans: Array.isArray(remote.setorans) ? remote.setorans : local.setorans,
    kasTransactions: Array.isArray(remote.kasTransactions)
      ? remote.kasTransactions
      : local.kasTransactions,
    danaPpgRecords: Array.isArray(remote.danaPpgRecords)
      ? remote.danaPpgRecords
      : local.danaPpgRecords,
    auditLogs: mergeById(local.auditLogs, remote.auditLogs)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 500),
    updatedAt: remote.updatedAt || nowIso(),
  });

  return savePendanaanStore(merged);
}

// ============================================================================
// RBAC & ACTOR RESOLUTION
// ============================================================================

export function resolvePendanaanActor(
  username: string,
  roleOverride?: string,
  scopeOverride?: string
): PendanaanActorContext {
  const details = getUserDetails(username || "viewer");
  const role = (details?.role || roleOverride || "Viewer").trim();
  const roleLowerRaw = role.toLowerCase();
  const isDaerahTreasurer =
    roleLowerRaw === "bendahara_daerah" || roleLowerRaw === "bendahara daerah";
  const scope = isDaerahTreasurer
    ? "Daerah Magetan Timur"
    : (details?.scope || scopeOverride || "Semua").trim();
  const level = details?.level || (
    role === "Admin Daerah" || isDaerahTreasurer ? "daerah"
    : role === "Admin Desa" ? "desa"
    : role === "Admin Kelompok" || role === "Pengajar" ? "kelompok"
    : "global"
  );

  const jamaahStore = getJamaahStore();
  let desaId: string | undefined;
  let kelompokId: string | undefined;

  if (level === "desa") {
    const targetDesa = normalizeDesaNameStr(scope).toLowerCase();
    const matched = jamaahStore.desas.find(
      (d) =>
        normalizeDesaNameStr(d.nama).toLowerCase() === targetDesa ||
        formatDesaDisplayName(d.nama).toLowerCase() === formatDesaDisplayName(targetDesa).toLowerCase()
    );
    desaId = matched?.id;
  } else if (level === "kelompok") {
    const targetKlp = normalizeGroupName(scope).toLowerCase();
    const matched = jamaahStore.kelompoks.find(
      (k) =>
        normalizeGroupName(k.namaKelompok).toLowerCase() === targetKlp ||
        formatKelompokDisplayName(k.namaKelompok).toLowerCase() === formatKelompokDisplayName(targetKlp).toLowerCase()
    );
    kelompokId = matched?.id;
    desaId = matched?.desaId;
  }

  const roleLower = role.toLowerCase();
  const isSuperAdmin = roleLower === "super admin" || roleLower === "superadmin";
  const isGlobalAdmin = isSuperAdmin || roleLower === "admin daerah" || roleLower === "pengurus daerah";
  const isDesaAdmin = roleLower === "admin desa" || roleLower === "pengurus desa";
  const isKelompokAdmin = roleLower === "admin kelompok" || roleLower === "pengurus kelompok";
  const isMtOperator = roleLower === "pengajar";
  const isReadOnly =
    roleLower === "viewer" ||
    (!isGlobalAdmin && !isDaerahTreasurer && !isDesaAdmin && !isKelompokAdmin && !isMtOperator);

  return {
    username: details?.username || username || "viewer",
    role: isDaerahTreasurer ? "bendahara_daerah" : role,
    level,
    scope,
    desaId,
    kelompokId,
    isGlobalAdmin,
    isSuperAdmin,
    isDaerahTreasurer,
    isDesaAdmin,
    isKelompokAdmin,
    isMtOperator,
    isReadOnly,
    canRecordSiar: isSuperAdmin || isKelompokAdmin || isMtOperator,
    canSubmitSetoran: isSuperAdmin || isKelompokAdmin || isMtOperator,
    // Separation of duties: Pengajar (MT) submits; Admin Kelompok, Bendahara Daerah, or Super Admin verifies
    canVerifySetoran: isSuperAdmin || isDaerahTreasurer || isKelompokAdmin,
    canMutateKas: isSuperAdmin || isKelompokAdmin,
    canReverseFinance: isSuperAdmin || isKelompokAdmin,
    canExportReports: isGlobalAdmin || isDaerahTreasurer || isDesaAdmin || isKelompokAdmin || isMtOperator,
  };
}

export function canActorViewDesa(actor: PendanaanActorContext, desaId?: string): boolean {
  if (actor.isGlobalAdmin || actor.isDaerahTreasurer || actor.role.toLowerCase() === "viewer") return true;
  if (actor.isDesaAdmin) return Boolean(actor.desaId && desaId && actor.desaId === desaId);
  if (actor.isKelompokAdmin || actor.isMtOperator) {
    return Boolean(actor.desaId && desaId && actor.desaId === desaId);
  }
  return false;
}

export function canActorViewKelompok(
  actor: PendanaanActorContext,
  kelompokId?: string,
  desaId?: string
): boolean {
  if (actor.isGlobalAdmin || actor.isDaerahTreasurer || actor.role.toLowerCase() === "viewer") return true;
  if (actor.isDesaAdmin) {
    if (actor.desaId && desaId) return actor.desaId === desaId;
    if (actor.desaId && kelompokId) {
      const klp = getJamaahStore().kelompoks.find((k) => k.id === kelompokId);
      return Boolean(klp && klp.desaId === actor.desaId);
    }
    return false;
  }
  if (actor.isKelompokAdmin || actor.isMtOperator) {
    return Boolean(actor.kelompokId && kelompokId && actor.kelompokId === kelompokId);
  }
  return false;
}

export function canActorOperateKelompok(
  actor: PendanaanActorContext,
  kelompokId: string
): boolean {
  if (actor.isReadOnly || actor.isDaerahTreasurer) return false;
  if (actor.isSuperAdmin) return true;
  if (actor.isKelompokAdmin || actor.isMtOperator) {
    return Boolean(actor.kelompokId && actor.kelompokId === kelompokId);
  }
  return false;
}

export function canActorVerifyKelompokSetoran(
  actor: PendanaanActorContext,
  kelompokId: string
): boolean {
  if (actor.isReadOnly || !actor.canVerifySetoran) return false;
  if (actor.isSuperAdmin || actor.isDaerahTreasurer) return true;
  return canActorOperateKelompok(actor, kelompokId);
}

// ============================================================================
// SINGLE SOURCE OF TRUTH LOOKUPS (PUBLIC.GENERUS & WILAYAH)
// ============================================================================

export interface ScopedJamaahItem {
  id: string;
  nisInternal: string;
  namaLengkap: string;
  jenisKelamin: "Laki-laki" | "Perempuan";
  kelompokId: string;
  namaKelompok: string;
  namaKelompokDisplay: string;
  desaId: string;
  namaDesa: string;
  namaDesaDisplay: string;
  namaOrangTua: string;
  statusJamaah: string;
  isDeleted: boolean;
  hasDuplicateName: boolean;
  disambiguatedLabel: string;
}

export function getScopedJamaahDirectory(
  actor: PendanaanActorContext,
  options?: {
    desaId?: string;
    kelompokId?: string;
    search?: string;
    includeInactiveOrDeleted?: boolean;
  }
): ScopedJamaahItem[] {
  const jStore = getJamaahStore();
  const desaById = new Map<string, DesaInternalMaster>(jStore.desas.map((d) => [d.id, d]));
  const klpById = new Map<string, KelompokMaster>(jStore.kelompoks.map((k) => [k.id, k]));

  // Count duplicate names within allowed rows so we can surface unambiguous hints
  const nameFreq = new Map<string, number>();
  const baseFiltered: JamaahRecord[] = [];

  for (const g of jStore.jamaah) {
    if (g.isMerged) continue;
    if (!options?.includeInactiveOrDeleted && (g.isDeleted || g.statusJamaah !== "Aktif")) {
      continue;
    }
    const klp = klpById.get(g.kelompokId);
    const desaId = klp?.desaId || "";
    if (!canActorViewKelompok(actor, g.kelompokId, desaId)) continue;
    if (options?.desaId && options.desaId !== "ALL" && desaId !== options.desaId) continue;
    if (options?.kelompokId && options.kelompokId !== "ALL" && g.kelompokId !== options.kelompokId) {
      continue;
    }
    baseFiltered.push(g);
    const lowerName = (g.namaLengkap || "").trim().toLowerCase();
    nameFreq.set(lowerName, (nameFreq.get(lowerName) || 0) + 1);
  }

  const q = (options?.search || "").trim().toLowerCase();
  const result: ScopedJamaahItem[] = [];

  for (const g of baseFiltered) {
    const klp = klpById.get(g.kelompokId);
    const desa = klp ? desaById.get(klp.desaId) : undefined;
    const klpDisp = formatKelompokDisplayName(klp?.namaKelompok || g.kelompokId);
    const desaDisp = formatDesaDisplayName(desa?.nama || "");
    const hasDuplicateName = (nameFreq.get((g.namaLengkap || "").trim().toLowerCase()) || 0) > 1;
    const disambiguatedLabel = hasDuplicateName
      ? `${g.namaLengkap} (${klpDisp} • ${g.nisInternal}${g.namaOrangTua ? ` • Ortu: ${g.namaOrangTua}` : ""})`
      : `${g.namaLengkap} (${klpDisp} • ${g.nisInternal})`;

    if (q) {
      const hay = `${g.namaLengkap} ${g.nisInternal} ${klpDisp} ${desaDisp} ${g.namaOrangTua || ""}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }

    result.push({
      id: g.id,
      nisInternal: g.nisInternal,
      namaLengkap: g.namaLengkap,
      jenisKelamin: g.jenisKelamin,
      kelompokId: g.kelompokId,
      namaKelompok: klp?.namaKelompok || g.kelompokId,
      namaKelompokDisplay: klpDisp,
      desaId: klp?.desaId || "",
      namaDesa: desa?.nama || "-",
      namaDesaDisplay: desaDisp || "-",
      namaOrangTua: g.namaOrangTua || "",
      statusJamaah: g.statusJamaah,
      isDeleted: Boolean(g.isDeleted),
      hasDuplicateName,
      disambiguatedLabel,
    });
  }

  return result.sort((a, b) => a.namaLengkap.localeCompare(b.namaLengkap, "id"));
}

export function resolveLiveJamaahIdentity(generusId: string): {
  id: string;
  namaLengkap: string;
  nisInternal: string;
  kelompokId: string;
  namaKelompokDisplay: string;
  desaId: string;
  namaDesaDisplay: string;
  statusJamaah: string;
  isDeleted: boolean;
} {
  const jStore = getJamaahStore();
  const g = jStore.jamaah.find((item) => item.id === generusId);
  const klp = g ? jStore.kelompoks.find((k) => k.id === g.kelompokId) : undefined;
  const desa = klp ? jStore.desas.find((d) => d.id === klp.desaId) : undefined;
  if (!g) {
    const deleteMut = jStore.mutations?.find(
      (m) => m.generusId === generusId && m.namaJamaahSnapshot
    );
    if (deleteMut) {
      return {
        id: generusId,
        namaLengkap: deleteMut.namaJamaahSnapshot || `Jamaah (${generusId})`,
        nisInternal: "-",
        kelompokId: deleteMut.previousKelompokId || "",
        namaKelompokDisplay: formatKelompokDisplayName(deleteMut.previousKelompokName || "-"),
        desaId: deleteMut.previousDesaId || "",
        namaDesaDisplay: formatDesaDisplayName(deleteMut.previousDesaName || "-"),
        statusJamaah: "Dihapus / Tidak Aktif",
        isDeleted: true,
      };
    }
    return {
      id: generusId,
      namaLengkap: `Jamaah (${generusId})`,
      nisInternal: "-",
      kelompokId: "",
      namaKelompokDisplay: "-",
      desaId: "",
      namaDesaDisplay: "-",
      statusJamaah: "Tidak diketahui",
      isDeleted: true,
    };
  }
  return {
    id: g.id,
    namaLengkap: g.namaLengkap,
    nisInternal: g.nisInternal,
    kelompokId: g.kelompokId,
    namaKelompokDisplay: formatKelompokDisplayName(klp?.namaKelompok || g.kelompokId),
    desaId: klp?.desaId || "",
    namaDesaDisplay: formatDesaDisplayName(desa?.nama || "-"),
    statusJamaah: g.statusJamaah,
    isDeleted: Boolean(g.isDeleted),
  };
}

// ============================================================================
// MUTATIONS: KUNJUNGAN, SIAR-SIAR (INDIVIDUAL & MASSAL), PENYETORAN, KAS PPG
// ============================================================================

function appendAuditEntry(
  store: PendanaanIntegratedStore,
  entry: Omit<FinanceAuditLogRecord, "id" | "createdAt">
): FinanceAuditLogRecord {
  const rec: FinanceAuditLogRecord = {
    ...entry,
    id: makeUid("faudit"),
    createdAt: nowIso(),
  };
  store.auditLogs = [rec, ...store.auditLogs].slice(0, 500);
  return rec;
}

export function ensurePeriodInStore(
  store: PendanaanIntegratedStore,
  periodeIdOrSaturdayDate: string,
  createdBy: string
): SiarPeriod {
  const existingById = store.periods.find((p) => p.id === periodeIdOrSaturdayDate);
  if (existingById) return existingById;

  const saturdayIso = resolveCanonicalSaturdayIso(
    periodeIdOrSaturdayDate.replace(/^per-/, "")
  );
  const existingSat = store.periods.find(
    (p) => p.id === `per-${saturdayIso}` || p.tanggalSabtu === saturdayIso
  );
  if (existingSat) return existingSat;

  const created = buildSiarPeriodFromSaturdayIso(saturdayIso, createdBy);
  store.periods = [created, ...store.periods].sort((a, b) =>
    b.tanggalSabtu.localeCompare(a.tanggalSabtu)
  );
  return created;
}

export function upsertVisitStatusInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  input: {
    generusId: string;
    periodeId: string;
    statusKunjungan: VisitStatus;
    tanggalKunjungan?: string;
    catatan?: string;
  }
): SiarKunjunganRecord {
  if (!actor.canRecordSiar) {
    throw new Error("FORBIDDEN: Peran Anda tidak berwenang mencatat status kunjungan Siar-Siar.");
  }

  const jStore = getJamaahStore();
  const generus = jStore.jamaah.find((g) => g.id === input.generusId && !g.isMerged && !g.isDeleted);
  if (!generus) {
    throw new Error("JAMAAH_NOT_FOUND: Identitas jamaah tidak ditemukan pada Database Jamaah.");
  }
  if (!canActorOperateKelompok(actor, generus.kelompokId)) {
    throw new Error("FORBIDDEN: Jamaah ini berada di luar kelompok kewenangan Anda.");
  }

  const klp = jStore.kelompoks.find((k) => k.id === generus.kelompokId);
  const desaId = klp?.desaId || "";
  const period = ensurePeriodInStore(store, input.periodeId, actor.username);
  const tgl = input.tanggalKunjungan && /^\d{4}-\d{2}-\d{2}$/.test(input.tanggalKunjungan)
    ? input.tanggalKunjungan
    : getJakartaTodayIso();

  const existingIdx = store.kunjunganStatuses.findIndex(
    (k) => k.generusId === generus.id && k.periodeId === period.id
  );
  const prevSnapshot = existingIdx >= 0 ? { ...store.kunjunganStatuses[existingIdx] } : null;

  const record: SiarKunjunganRecord = {
    id: existingIdx >= 0 ? store.kunjunganStatuses[existingIdx].id : `kunj-${period.id}-${generus.id}`,
    periodeId: period.id,
    generusId: generus.id,
    kelompokId: generus.kelompokId,
    desaId,
    mtUsername: actor.username,
    statusKunjungan: input.statusKunjungan,
    tanggalKunjungan: tgl,
    catatan: (input.catatan || "").trim(),
    updatedBy: actor.username,
    updatedAt: nowIso(),
  };

  if (existingIdx >= 0) {
    store.kunjunganStatuses[existingIdx] = record;
  } else {
    store.kunjunganStatuses = [record, ...store.kunjunganStatuses];
  }

  appendAuditEntry(store, {
    entityType: "SIAR_KUNJUNGAN",
    entityId: record.id,
    action: existingIdx >= 0 ? "UPDATE_VISIT_STATUS" : "CREATE_VISIT_STATUS",
    actorUsername: actor.username,
    actorRole: actor.role,
    kelompokId: generus.kelompokId,
    desaId,
    reason: record.catatan,
    beforeSnapshot: prevSnapshot,
    afterSnapshot: record,
  });

  return record;
}

export function recordIndividualSiarInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  input: {
    generusId: string;
    periodeId: string;
    nominal: number;
    tanggalTransaksi?: string;
    keterangan?: string;
    isSusulan?: boolean;
    alasanSusulan?: string;
    idempotencyKey?: string;
    statusKunjungan?: VisitStatus;
  }
): { transaction: SiarTransactionRecord; deduplicated: boolean } {
  if (!actor.canRecordSiar) {
    throw new Error("FORBIDDEN: Peran Anda tidak berwenang mencatat transaksi Siar-Siar.");
  }

  const nominal = Math.round(Number(input.nominal || 0));
  if (!Number.isFinite(nominal) || nominal <= 0) {
    throw new Error("INVALID_NOMINAL: Nominal Siar-Siar harus lebih besar dari Rp 0.");
  }

  const idempotencyKey = (
    input.idempotencyKey ||
    `siar-${input.periodeId}-${input.generusId}-${input.isSusulan ? Date.now() : "reg"}-${actor.username}`
  ).trim();

  // Strict idempotency check
  const existingByKey = store.siarTransactions.find(
    (tx) => tx.idempotencyKey === idempotencyKey
  );
  if (existingByKey) {
    return { transaction: existingByKey, deduplicated: true };
  }

  const jStore = getJamaahStore();
  const generus = jStore.jamaah.find(
    (g) => g.id === input.generusId && !g.isMerged && !g.isDeleted
  );
  if (!generus) {
    throw new Error("JAMAAH_NOT_FOUND: Identitas jamaah tidak ditemukan pada Database Jamaah.");
  }
  if (!canActorOperateKelompok(actor, generus.kelompokId)) {
    throw new Error("FORBIDDEN: Tidak dapat mencatat Siar-Siar untuk jamaah di luar kelompok Anda.");
  }

  const klp = jStore.kelompoks.find((k) => k.id === generus.kelompokId);
  const desaId = klp?.desaId || "";
  const period = ensurePeriodInStore(store, input.periodeId, actor.username);
  const isSusulan = Boolean(input.isSusulan);
  const alasanSusulan = (input.alasanSusulan || "").trim();

  if (isSusulan && alasanSusulan.length < 3) {
    throw new Error("SUSULAN_REASON_REQUIRED: Transaksi susulan wajib menyertakan alasan minimal 3 karakter.");
  }

  // Prevent accidental duplicate in the same regular weekly period
  if (!isSusulan) {
    const duplicateInPeriod = store.siarTransactions.find(
      (tx) =>
        tx.generusId === generus.id &&
        tx.periodeId === period.id &&
        tx.statusRecord === "ACTIVE" &&
        !tx.isSusulan
    );
    if (duplicateInPeriod) {
      throw new Error(
        `DUPLICATE_PERIOD_TX: ${generus.namaLengkap} sudah memiliki transaksi reguler pada periode ${period.namaPeriode}. Gunakan opsi Transaksi Susulan jika memang ada penyerahan tambahan.`
      );
    }
  }

  const tanggalTransaksi =
    input.tanggalTransaksi && /^\d{4}-\d{2}-\d{2}$/.test(input.tanggalTransaksi)
      ? input.tanggalTransaksi
      : getJakartaTodayIso();
  const ts = nowIso();

  const tx: SiarTransactionRecord = {
    id: makeUid("siartx"),
    idempotencyKey,
    generusId: generus.id,
    kelompokId: generus.kelompokId,
    desaId,
    periodeId: period.id,
    mtUsername: actor.username,
    mtDisplayName: actor.username,
    nominal,
    tanggalTransaksi,
    waktuTransaksi: ts,
    isSusulan,
    alasanSusulan,
    keterangan: (input.keterangan || "").trim(),
    depositStatus: "TERKUMPUL_MT",
    setoranId: null,
    statusRecord: "ACTIVE",
    createdBy: actor.username,
    updatedBy: actor.username,
    createdAt: ts,
    updatedAt: ts,
  };

  store.siarTransactions = [tx, ...store.siarTransactions];

  // Separate visit tracking update: recording money implies visited & contributed unless explicitly set
  upsertVisitStatusInStore(store, actor, {
    generusId: generus.id,
    periodeId: period.id,
    statusKunjungan: input.statusKunjungan || "DIKUNJUNGI_MEMBERI",
    tanggalKunjungan: tanggalTransaksi,
    catatan: tx.keterangan,
  });

  appendAuditEntry(store, {
    entityType: "SIAR_TX",
    entityId: tx.id,
    action: isSusulan ? "CREATE_SIAR_SUSULAN" : "CREATE_SIAR_TX",
    actorUsername: actor.username,
    actorRole: actor.role,
    kelompokId: tx.kelompokId,
    desaId: tx.desaId,
    reason: isSusulan ? alasanSusulan : tx.keterangan,
    afterSnapshot: tx,
  });

  return { transaction: tx, deduplicated: false };
}

export function recordBatchSiarInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  periodeId: string,
  rows: BatchSiarRowInput[]
): BatchSiarResult {
  if (!actor.canRecordSiar) {
    throw new Error("FORBIDDEN: Peran Anda tidak berwenang mencatat Siar-Siar massal.");
  }

  const succeededTransactions: SiarTransactionRecord[] = [];
  const updatedKunjungan: SiarKunjunganRecord[] = [];
  const rowErrors: BatchSiarResult["rowErrors"] = [];
  const jStore = getJamaahStore();

  for (const row of rows) {
    const g = jStore.jamaah.find((item) => item.id === row.generusId);
    const generusName = g?.namaLengkap || row.generusId;
    try {
      const hasNominal = row.nominal !== undefined && row.nominal !== null && Number(row.nominal) !== 0;

      // Reject negative nominal cleanly per row without discarding valid rows
      if (row.nominal !== undefined && row.nominal !== null && Number(row.nominal) < 0) {
        throw new Error("Nominal tidak boleh negatif.");
      }

      if (hasNominal) {
        if (row.statusKunjungan && row.statusKunjungan !== "DIKUNJUNGI_MEMBERI") {
          throw new Error(
            "Status kunjungan tidak sesuai dengan nominal (jika memberi uang, status harus Sudah dikunjungi & memberi Siar-Siar)."
          );
        }
        const { transaction } = recordIndividualSiarInStore(store, actor, {
          generusId: row.generusId,
          periodeId,
          nominal: Number(row.nominal),
          tanggalTransaksi: row.tanggalTransaksi,
          keterangan: row.keterangan,
          isSusulan: row.isSusulan,
          alasanSusulan: row.alasanSusulan,
          idempotencyKey: row.idempotencyKey,
          statusKunjungan: "DIKUNJUNGI_MEMBERI",
        });
        succeededTransactions.push(transaction);
      } else if (row.statusKunjungan && row.statusKunjungan !== "BELUM_DIKUNJUNGI") {
        // Explicit visit-only update (no financial transaction created!)
        if (row.statusKunjungan === "DIKUNJUNGI_MEMBERI") {
          throw new Error("Status 'Memberi Siar-Siar' wajib mengisi nominal lebih dari Rp 0.");
        }
        const visit = upsertVisitStatusInStore(store, actor, {
          generusId: row.generusId,
          periodeId,
          statusKunjungan: row.statusKunjungan,
          tanggalKunjungan: row.tanggalTransaksi,
          catatan: row.keterangan,
        });
        updatedKunjungan.push(visit);
      }
    } catch (err) {
      rowErrors.push({
        rowIndex: row.rowIndex,
        generusId: row.generusId,
        generusName,
        error: err instanceof Error ? err.message : "Baris tidak valid",
      });
    }
  }

  return {
    succeededCount: succeededTransactions.length + updatedKunjungan.length,
    failedCount: rowErrors.length,
    succeededTransactions,
    updatedKunjungan,
    rowErrors,
  };
}

export function createSetoranInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  input: {
    kelompokId: string;
    periodeId?: string | null;
    transactionIds: string[];
    catatanMt?: string;
    tanggalPengajuan?: string;
    idempotencyKey?: string;
  }
): { setoran: SiarSetoranRecord; deduplicated: boolean } {
  if (!actor.canSubmitSetoran) {
    throw new Error("FORBIDDEN: Peran Anda tidak berwenang mengajukan penyetoran Siar-Siar.");
  }
  if (!canActorOperateKelompok(actor, input.kelompokId)) {
    throw new Error("FORBIDDEN: Kelompok penyetoran di luar kewenangan Anda.");
  }

  const idempotencyKey = (
    input.idempotencyKey ||
    `setoran-${input.kelompokId}-${[...input.transactionIds].sort().join(",")}`
  ).trim();

  const existing = store.setorans.find((s) => s.idempotencyKey === idempotencyKey);
  if (existing) {
    return { setoran: existing, deduplicated: true };
  }

  const uniqueIds = Array.from(new Set(input.transactionIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    throw new Error("TX_IDS_EMPTY: Pilih minimal 1 transaksi Siar-Siar untuk disetorkan.");
  }

  const eligibleTxs = store.siarTransactions.filter(
    (tx) =>
      uniqueIds.includes(tx.id) &&
      tx.kelompokId === input.kelompokId &&
      tx.statusRecord === "ACTIVE" &&
      tx.depositStatus === "TERKUMPUL_MT"
  );

  if (eligibleTxs.length !== uniqueIds.length) {
    throw new Error(
      "INVALID_DEPOSIT_TRANSACTIONS: Sebagian transaksi sudah diajukan, diverifikasi masuk kas, atau bukan milik kelompok ini."
    );
  }

  const nominalSistem = eligibleTxs.reduce((acc, tx) => acc + tx.nominal, 0);
  if (nominalSistem <= 0) {
    throw new Error("INVALID_NOMINAL: Total nominal pengajuan setoran harus > Rp 0.");
  }

  const jStore = getJamaahStore();
  const klp = jStore.kelompoks.find((k) => k.id === input.kelompokId);
  const desaId = klp?.desaId || eligibleTxs[0]?.desaId || "";
  const tgl =
    input.tanggalPengajuan && /^\d{4}-\d{2}-\d{2}$/.test(input.tanggalPengajuan)
      ? input.tanggalPengajuan
      : getJakartaTodayIso();
  const seqNum = String(store.setorans.length + 1).padStart(4, "0");
  const dateCompact = tgl.replace(/-/g, "");
  const setoranId = makeUid("str");

  const setoran: SiarSetoranRecord = {
    id: setoranId,
    kodeSetoran: `STR-${dateCompact}-${seqNum}`,
    idempotencyKey,
    kelompokId: input.kelompokId,
    desaId,
    periodeId: input.periodeId || eligibleTxs[0]?.periodeId || null,
    mtUsername: actor.username,
    tanggalPengajuan: tgl,
    jumlahTransaksi: eligibleTxs.length,
    nominalSistem,
    nominalFisik: null,
    selisihNominal: 0,
    alasanSelisih: "",
    catatanMt: (input.catatanMt || "").trim(),
    catatanBendahara: "",
    status: "DIAJUKAN",
    submittedBy: actor.username,
    submittedAt: nowIso(),
  };

  store.setorans = [setoran, ...store.setorans];
  store.siarTransactions = store.siarTransactions.map((tx) =>
    uniqueIds.includes(tx.id)
      ? {
          ...tx,
          depositStatus: "DIAJUKAN_SETORAN",
          setoranId: setoran.id,
          updatedBy: actor.username,
          updatedAt: nowIso(),
        }
      : tx
  );

  appendAuditEntry(store, {
    entityType: "SIAR_SETORAN",
    entityId: setoran.id,
    action: "SUBMIT_SETORAN",
    actorUsername: actor.username,
    actorRole: actor.role,
    kelompokId: setoran.kelompokId,
    desaId: setoran.desaId,
    reason: setoran.catatanMt,
    afterSnapshot: setoran,
  });

  return { setoran, deduplicated: false };
}

export function verifySetoranToKasInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  input: {
    setoranId: string;
    nominalFisik?: number;
    alasanSelisih?: string;
    catatanBendahara?: string;
  }
): { setoran: SiarSetoranRecord; kasTransaction: KasPpgTransactionRecord } {
  if (!actor.canVerifySetoran) {
    throw new Error(
      "FORBIDDEN: Hanya Bendahara Kelompok (Admin Kelompok) atau Super Admin yang berwenang memverifikasi setoran masuk Kas PPG."
    );
  }

  const idx = store.setorans.findIndex((s) => s.id === input.setoranId);
  if (idx < 0) {
    throw new Error("SETORAN_NOT_FOUND: Data penyetoran tidak ditemukan.");
  }

  const target = store.setorans[idx];
  if (!canActorVerifyKelompokSetoran(actor, target.kelompokId)) {
    throw new Error("FORBIDDEN: Penyetoran ini berada di luar kelompok kewenangan Anda.");
  }

  if (target.status !== "DIAJUKAN") {
    throw new Error(
      `SETORAN_ALREADY_PROCESSED: Setoran ${target.kodeSetoran} berstatus '${target.status}' dan tidak dapat diverifikasi lebih dari satu kali.`
    );
  }

  // Additional duplicate Kas guard by setoranId
  const existingKas = store.kasTransactions.find(
    (k) => k.setoranId === target.id && k.status === "TERVERIFIKASI"
  );
  if (existingKas) {
    throw new Error(
      `DUPLICATE_KAS_ENTRY: Setoran ${target.kodeSetoran} sudah tercatat pada Kas PPG (${existingKas.kodeTransaksi}).`
    );
  }

  const nominalFisik =
    input.nominalFisik !== undefined && input.nominalFisik !== null
      ? Math.round(Number(input.nominalFisik))
      : target.nominalSistem;

  if (!Number.isFinite(nominalFisik) || nominalFisik <= 0) {
    throw new Error("INVALID_PHYSICAL_NOMINAL: Nominal fisik yang diterima bendahara harus lebih dari Rp 0.");
  }

  const selisihNominal = nominalFisik - target.nominalSistem;
  const alasanSelisih = (input.alasanSelisih || "").trim();
  if (selisihNominal !== 0 && alasanSelisih.length < 3) {
    throw new Error(
      "DIFF_REASON_REQUIRED: Nominal fisik berbeda dengan catatan aplikasi; wajib mengisi alasan selisih."
    );
  }

  const verifiedAt = nowIso();
  const todayIso = getJakartaTodayIso();
  const kasId = makeUid("kas");
  const kasSeq = String(store.kasTransactions.length + 1).padStart(4, "0");
  const kodeKas = `KAS-${todayIso.replace(/-/g, "")}-${kasSeq}`;

  const kasTx: KasPpgTransactionRecord = {
    id: kasId,
    kodeTransaksi: kodeKas,
    idempotencyKey: `kas-from-setoran:${target.id}`,
    kelompokId: target.kelompokId,
    desaId: target.desaId,
    tipe: "PEMASUKAN",
    kategori: "Pemasukan Siar-Siar",
    nominal: nominalFisik,
    tanggalTransaksi: todayIso,
    periodeId: target.periodeId || null,
    setoranId: target.id,
    sumberModul: "SIAR_SIAR",
    mtUsername: target.mtUsername,
    bendaharaUsername: actor.username,
    uraian: `Penyetoran Siar-Siar ${target.kodeSetoran} (MT: ${target.mtUsername}, ${target.jumlahTransaksi} jamaah)${
      selisihNominal !== 0 ? ` [Selisih ${formatRupiah(selisihNominal)}: ${alasanSelisih}]` : ""
    }`,
    metode: "Tunai",
    status: "TERVERIFIKASI",
    createdBy: actor.username,
    updatedBy: actor.username,
    createdAt: verifiedAt,
    updatedAt: verifiedAt,
  };

  const updatedSetoran: SiarSetoranRecord = {
    ...target,
    status: "DIVERIFIKASI",
    nominalFisik,
    selisihNominal,
    alasanSelisih,
    catatanBendahara: (input.catatanBendahara || "").trim(),
    verifiedBy: actor.username,
    verifiedByRole: actor.role,
    verifiedAt,
    kasTransactionId: kasTx.id,
  };

  store.setorans[idx] = updatedSetoran;
  store.kasTransactions = [kasTx, ...store.kasTransactions];
  store.siarTransactions = store.siarTransactions.map((tx) =>
    tx.setoranId === target.id && tx.statusRecord === "ACTIVE"
      ? {
          ...tx,
          depositStatus: "DITERIMA_KAS",
          updatedBy: actor.username,
          updatedAt: verifiedAt,
        }
      : tx
  );

  appendAuditEntry(store, {
    entityType: "SIAR_SETORAN",
    entityId: updatedSetoran.id,
    action: "VERIFY_SETORAN_TO_KAS",
    actorUsername: actor.username,
    actorRole: actor.role,
    kelompokId: target.kelompokId,
    desaId: target.desaId,
    reason: alasanSelisih || updatedSetoran.catatanBendahara,
    beforeSnapshot: target,
    afterSnapshot: { setoran: updatedSetoran, kasTransaction: kasTx },
  });

  return { setoran: updatedSetoran, kasTransaction: kasTx };
}

export function rejectSetoranInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  setoranId: string,
  reason: string
): SiarSetoranRecord {
  if (!actor.canVerifySetoran && !actor.canSubmitSetoran) {
    throw new Error("FORBIDDEN: Anda tidak berwenang membatalkan atau menolak penyetoran.");
  }
  const cleanReason = (reason || "").trim();
  if (cleanReason.length < 3) {
    throw new Error("REJECT_REASON_REQUIRED: Alasan penolakan atau pembatalan setoran wajib diisi.");
  }

  const idx = store.setorans.findIndex((s) => s.id === setoranId);
  if (idx < 0) throw new Error("SETORAN_NOT_FOUND: Data setoran tidak ditemukan.");
  const target = store.setorans[idx];

  if (!canActorVerifyKelompokSetoran(actor, target.kelompokId) && !canActorOperateKelompok(actor, target.kelompokId)) {
    throw new Error("FORBIDDEN: Penyetoran ini berada di luar kelompok kewenangan Anda.");
  }
  if (target.status !== "DIAJUKAN") {
    throw new Error("SETORAN_CANNOT_REJECT: Hanya pengajuan setoran berstatus DIAJUKAN yang dapat ditolak/dibatalkan.");
  }

  const isSubmitterCancel = actor.isMtOperator && target.submittedBy === actor.username;
  if (actor.isMtOperator && !isSubmitterCancel) {
    throw new Error("FORBIDDEN: MT hanya dapat membatalkan pengajuan miliknya sendiri.");
  }

  const ts = nowIso();
  const updated: SiarSetoranRecord = {
    ...target,
    status: isSubmitterCancel ? "DIBATALKAN" : "DITOLAK",
    catatanBendahara: cleanReason,
    cancelledBy: actor.username,
    cancelledAt: ts,
    cancelReason: cleanReason,
  };

  store.setorans[idx] = updated;
  store.siarTransactions = store.siarTransactions.map((tx) =>
    tx.setoranId === target.id && tx.statusRecord === "ACTIVE"
      ? {
          ...tx,
          depositStatus: "TERKUMPUL_MT",
          setoranId: null,
          updatedBy: actor.username,
          updatedAt: ts,
        }
      : tx
  );

  appendAuditEntry(store, {
    entityType: "SIAR_SETORAN",
    entityId: updated.id,
    action: isSubmitterCancel ? "CANCEL_SETORAN" : "REJECT_SETORAN",
    actorUsername: actor.username,
    actorRole: actor.role,
    kelompokId: target.kelompokId,
    desaId: target.desaId,
    reason: cleanReason,
    beforeSnapshot: target,
    afterSnapshot: updated,
  });

  return updated;
}

export function createManualKasTransactionInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  input: {
    kelompokId: string;
    tipe: KasPpgTransactionType;
    kategori: "Pemasukan lainnya" | "Pengeluaran kelompok";
    nominal: number;
    tanggalTransaksi?: string;
    uraian: string;
    metode?: string;
    idempotencyKey?: string;
  }
): { kasTransaction: KasPpgTransactionRecord; deduplicated: boolean } {
  if (!actor.canMutateKas) {
    throw new Error(
      "FORBIDDEN: Hanya Bendahara / Admin Kelompok atau Super Admin yang berwenang mencatat mutasi Kas PPG."
    );
  }
  if (!canActorOperateKelompok(actor, input.kelompokId)) {
    throw new Error("FORBIDDEN: Kelompok Kas PPG di luar kewenangan Anda.");
  }
  const nominal = Math.round(Number(input.nominal || 0));
  if (!Number.isFinite(nominal) || nominal <= 0) {
    throw new Error("INVALID_NOMINAL: Nominal transaksi Kas PPG harus lebih dari Rp 0.");
  }
  const uraian = (input.uraian || "").trim();
  if (uraian.length < 3) {
    throw new Error("INVALID_DESCRIPTION: Uraian/keterangan transaksi Kas PPG wajib diisi.");
  }
  if (input.tipe === "PEMASUKAN" && input.kategori !== "Pemasukan lainnya") {
    throw new Error("INVALID_CATEGORY: Pemasukan manual harus berkategori 'Pemasukan lainnya'.");
  }
  if (input.tipe === "PENGELUARAN" && input.kategori !== "Pengeluaran kelompok") {
    throw new Error("INVALID_CATEGORY: Pengeluaran harus berkategori 'Pengeluaran kelompok'.");
  }

  const idempotencyKey = (
    input.idempotencyKey ||
    `kasman-${input.kelompokId}-${input.tipe}-${nominal}-${uraian}-${input.tanggalTransaksi || getJakartaTodayIso()}`
  ).trim();
  const existing = store.kasTransactions.find((k) => k.idempotencyKey === idempotencyKey);
  if (existing) {
    return { kasTransaction: existing, deduplicated: true };
  }

  const jStore = getJamaahStore();
  const klp = jStore.kelompoks.find((k) => k.id === input.kelompokId);
  if (!klp) throw new Error("KELOMPOK_NOT_FOUND");

  const tgl =
    input.tanggalTransaksi && /^\d{4}-\d{2}-\d{2}$/.test(input.tanggalTransaksi)
      ? input.tanggalTransaksi
      : getJakartaTodayIso();
  const ts = nowIso();
  const kasSeq = String(store.kasTransactions.length + 1).padStart(4, "0");

  const kasTx: KasPpgTransactionRecord = {
    id: makeUid("kas"),
    kodeTransaksi: `KAS-${tgl.replace(/-/g, "")}-${kasSeq}`,
    idempotencyKey,
    kelompokId: klp.id,
    desaId: klp.desaId,
    tipe: input.tipe,
    kategori: input.kategori as KasPpgCategory,
    nominal,
    tanggalTransaksi: tgl,
    periodeId: null,
    setoranId: null,
    sumberModul: "KAS_MANUAL",
    mtUsername: null,
    bendaharaUsername: actor.username,
    uraian,
    metode: (input.metode || "Tunai").trim(),
    status: "TERVERIFIKASI",
    createdBy: actor.username,
    updatedBy: actor.username,
    createdAt: ts,
    updatedAt: ts,
  };

  store.kasTransactions = [kasTx, ...store.kasTransactions];

  appendAuditEntry(store, {
    entityType: "KAS_PPG",
    entityId: kasTx.id,
    action: "CREATE_KAS_MANUAL",
    actorUsername: actor.username,
    actorRole: actor.role,
    kelompokId: kasTx.kelompokId,
    desaId: kasTx.desaId,
    reason: uraian,
    afterSnapshot: kasTx,
  });

  return { kasTransaction: kasTx, deduplicated: false };
}

export function reverseKasTransactionInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  kasTransactionId: string,
  reason: string
): KasPpgTransactionRecord {
  if (!actor.canReverseFinance) {
    throw new Error("FORBIDDEN: Anda tidak berwenang melakukan pembatalan/reversal transaksi Kas PPG.");
  }
  const cleanReason = (reason || "").trim();
  if (cleanReason.length < 3) {
    throw new Error("REVERSAL_REASON_REQUIRED: Alasan pembatalan/reversal wajib diisi minimal 3 karakter.");
  }

  const idx = store.kasTransactions.findIndex((k) => k.id === kasTransactionId);
  if (idx < 0) throw new Error("KAS_NOT_FOUND: Transaksi Kas PPG tidak ditemukan.");
  const target = store.kasTransactions[idx];

  if (!canActorOperateKelompok(actor, target.kelompokId)) {
    throw new Error("FORBIDDEN: Transaksi Kas berada di luar kelompok kewenangan Anda.");
  }
  if (target.status === "REVERSED") {
    throw new Error("KAS_ALREADY_REVERSED: Transaksi Kas ini sudah berstatus REVERSED.");
  }

  const ts = nowIso();
  const updatedKas: KasPpgTransactionRecord = {
    ...target,
    status: "REVERSED",
    reversedBy: actor.username,
    reversedAt: ts,
    reversalReason: cleanReason,
    updatedBy: actor.username,
    updatedAt: ts,
  };
  store.kasTransactions[idx] = updatedKas;

  // If originated from Siar-Siar setoran, roll the setoran to DIBATALKAN and return linked Siar tx back to TERKUMPUL_MT
  if (target.setoranId) {
    const strIdx = store.setorans.findIndex((s) => s.id === target.setoranId);
    if (strIdx >= 0) {
      const prevStr = store.setorans[strIdx];
      store.setorans[strIdx] = {
        ...prevStr,
        status: "DIBATALKAN",
        cancelledBy: actor.username,
        cancelledAt: ts,
        cancelReason: `Reversal Kas (${target.kodeTransaksi}): ${cleanReason}`,
      };
      store.siarTransactions = store.siarTransactions.map((tx) =>
        tx.setoranId === prevStr.id && tx.statusRecord === "ACTIVE"
          ? {
              ...tx,
              depositStatus: "TERKUMPUL_MT",
              setoranId: null,
              updatedBy: actor.username,
              updatedAt: ts,
            }
          : tx
      );
    }
  }

  appendAuditEntry(store, {
    entityType: "KAS_PPG",
    entityId: updatedKas.id,
    action: "REVERSE_KAS_TRANSACTION",
    actorUsername: actor.username,
    actorRole: actor.role,
    kelompokId: target.kelompokId,
    desaId: target.desaId,
    reason: cleanReason,
    beforeSnapshot: target,
    afterSnapshot: updatedKas,
  });

  return updatedKas;
}

export function reverseSiarTransactionInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  siarTransactionId: string,
  reason: string
): SiarTransactionRecord {
  if (!actor.canRecordSiar) {
    throw new Error("FORBIDDEN: Anda tidak berwenang membatalkan transaksi Siar-Siar.");
  }
  const cleanReason = (reason || "").trim();
  if (cleanReason.length < 3) {
    throw new Error("REVERSAL_REASON_REQUIRED: Alasan koreksi/pembatalan wajib diisi.");
  }

  const idx = store.siarTransactions.findIndex((t) => t.id === siarTransactionId);
  if (idx < 0) throw new Error("SIAR_TX_NOT_FOUND");
  const target = store.siarTransactions[idx];

  if (!canActorOperateKelompok(actor, target.kelompokId)) {
    throw new Error("FORBIDDEN: Transaksi berada di luar kelompok kewenangan Anda.");
  }
  if (target.statusRecord === "REVERSED") {
    throw new Error("SIAR_TX_ALREADY_REVERSED: Transaksi sudah dibatalkan.");
  }
  if (target.depositStatus !== "TERKUMPUL_MT") {
    throw new Error(
      "SIAR_TX_LOCKED: Transaksi yang sudah diajukan atau masuk Kas PPG tidak dapat dibatalkan langsung. Lakukan penolakan/reversal penyetoran terlebih dahulu."
    );
  }

  const ts = nowIso();
  const reversed: SiarTransactionRecord = {
    ...target,
    statusRecord: "REVERSED",
    depositStatus: "DIBATALKAN",
    reversedBy: actor.username,
    reversedAt: ts,
    reversalReason: cleanReason,
    updatedBy: actor.username,
    updatedAt: ts,
  };
  store.siarTransactions[idx] = reversed;

  appendAuditEntry(store, {
    entityType: "SIAR_TX",
    entityId: reversed.id,
    action: "REVERSE_SIAR_TX",
    actorUsername: actor.username,
    actorRole: actor.role,
    kelompokId: target.kelompokId,
    desaId: target.desaId,
    reason: cleanReason,
    beforeSnapshot: target,
    afterSnapshot: reversed,
  });

  return reversed;
}

export function upsertDanaPpgMonthlyInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  input: {
    kelompokId: string;
    tahun?: number;
    bulanan: DanaPpgMonthlyMap;
  }
): DanaPpgPersistedRecord {
  if (!actor.canMutateKas && !actor.canRecordSiar) {
    throw new Error("FORBIDDEN: Anda tidak berwenang mengubah Dana PPG.");
  }
  if (!canActorOperateKelompok(actor, input.kelompokId)) {
    throw new Error("FORBIDDEN: Kelompok Dana PPG di luar kewenangan Anda.");
  }

  const jStore = getJamaahStore();
  const klp = jStore.kelompoks.find((k) => k.id === input.kelompokId);
  if (!klp) throw new Error("KELOMPOK_NOT_FOUND");

  const tahun = input.tahun || getJakartaDateParts().year;
  const idx = store.danaPpgRecords.findIndex(
    (d) => d.kelompokId === klp.id && d.tahun === tahun
  );
  const record: DanaPpgPersistedRecord = {
    id: idx >= 0 ? store.danaPpgRecords[idx].id : `dppg-${klp.id}-${tahun}`,
    kelompokId: klp.id,
    desaId: klp.desaId,
    tahun,
    bulanan: input.bulanan,
    updatedBy: actor.username,
    updatedAt: nowIso(),
  };

  if (idx >= 0) store.danaPpgRecords[idx] = record;
  else store.danaPpgRecords = [...store.danaPpgRecords, record];

  appendAuditEntry(store, {
    entityType: "DANA_PPG",
    entityId: record.id,
    action: "UPSERT_DANA_PPG",
    actorUsername: actor.username,
    actorRole: actor.role,
    kelompokId: klp.id,
    desaId: klp.desaId,
    reason: `Update Dana PPG ${tahun}`,
    afterSnapshot: record,
  });

  return record;
}

// ============================================================================
// SCOPED FILTERING, KPI METRICS & 8 REPORT BUILDERS
// ============================================================================

export interface ScopedPendanaanSnapshot {
  periods: SiarPeriod[];
  scopedJamaah: ScopedJamaahItem[];
  scopedKunjungan: SiarKunjunganRecord[];
  scopedSiarTransactions: SiarTransactionRecord[];
  scopedSetorans: SiarSetoranRecord[];
  scopedKasTransactions: KasPpgTransactionRecord[];
  indicators: SiarDashboardIndicators;
}

export function filterPendanaanSnapshot(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  filter: PendanaanDashboardFilter = {}
): ScopedPendanaanSnapshot {
  const jStore = getJamaahStore();
  const periodMap = new Map(store.periods.map((p) => [p.id, p]));
  const scopedJamaah = getScopedJamaahDirectory(actor, {
    desaId: filter.desaId,
    kelompokId: filter.kelompokId,
    includeInactiveOrDeleted: false,
  });

  const matchesGeoAndPeriod = (item: {
    kelompokId: string;
    desaId: string;
    periodeId?: string | null;
    tanggalTransaksi?: string;
    mtUsername?: string | null;
    depositStatus?: string;
  }) => {
    if (!canActorViewKelompok(actor, item.kelompokId, item.desaId)) return false;
    if (filter.desaId && filter.desaId !== "ALL" && item.desaId !== filter.desaId) return false;
    if (filter.kelompokId && filter.kelompokId !== "ALL" && item.kelompokId !== filter.kelompokId) {
      return false;
    }
    if (filter.periodeId && filter.periodeId !== "ALL" && item.periodeId !== filter.periodeId) {
      return false;
    }
    if (filter.bulanKey && filter.bulanKey !== "ALL") {
      const p = item.periodeId ? periodMap.get(item.periodeId) : undefined;
      const itemMonth = p
        ? `${p.tahun}-${String(p.bulan).padStart(2, "0")}`
        : (item.tanggalTransaksi || "").slice(0, 7);
      if (itemMonth !== filter.bulanKey) return false;
    }
    if (filter.mtUsername && filter.mtUsername !== "ALL" && item.mtUsername !== filter.mtUsername) {
      return false;
    }
    if (
      filter.depositStatus &&
      filter.depositStatus !== "ALL" &&
      item.depositStatus &&
      item.depositStatus !== filter.depositStatus
    ) {
      return false;
    }
    return true;
  };

  const scopedKunjungan = store.kunjunganStatuses.filter((k) =>
    matchesGeoAndPeriod({
      kelompokId: k.kelompokId,
      desaId: k.desaId,
      periodeId: k.periodeId,
      tanggalTransaksi: k.tanggalKunjungan,
      mtUsername: k.mtUsername,
    })
  );

  const scopedSiarTransactions = store.siarTransactions.filter(
    (tx) =>
      tx.statusRecord === "ACTIVE" &&
      matchesGeoAndPeriod({
        kelompokId: tx.kelompokId,
        desaId: tx.desaId,
        periodeId: tx.periodeId,
        tanggalTransaksi: tx.tanggalTransaksi,
        mtUsername: tx.mtUsername,
        depositStatus: tx.depositStatus,
      })
  );

  const scopedSetorans = store.setorans.filter((s) =>
    matchesGeoAndPeriod({
      kelompokId: s.kelompokId,
      desaId: s.desaId,
      periodeId: s.periodeId,
      tanggalTransaksi: s.tanggalPengajuan,
      mtUsername: s.mtUsername,
    })
  );

  // Kas PPG transactions filtered by geo/month (only TERVERIFIKASI counts toward official balance!)
  const scopedKasTransactions = store.kasTransactions.filter((k) => {
    if (!canActorViewKelompok(actor, k.kelompokId, k.desaId)) return false;
    if (filter.desaId && filter.desaId !== "ALL" && k.desaId !== filter.desaId) return false;
    if (filter.kelompokId && filter.kelompokId !== "ALL" && k.kelompokId !== filter.kelompokId) {
      return false;
    }
    if (filter.periodeId && filter.periodeId !== "ALL" && k.periodeId && k.periodeId !== filter.periodeId) {
      return false;
    }
    if (filter.bulanKey && filter.bulanKey !== "ALL" && !k.tanggalTransaksi.startsWith(filter.bulanKey)) {
      return false;
    }
    return true;
  });

  const activeJamaahIds = new Set(scopedJamaah.map((j) => j.id));
  const visitedIds = new Set<string>();
  const contributorIds = new Set<string>();

  for (const k of scopedKunjungan) {
    if (
      activeJamaahIds.has(k.generusId) &&
      k.statusKunjungan !== "BELUM_DIKUNJUNGI"
    ) {
      visitedIds.add(k.generusId);
    }
  }
  for (const tx of scopedSiarTransactions) {
    if (activeJamaahIds.has(tx.generusId)) {
      visitedIds.add(tx.generusId);
    }
    contributorIds.add(tx.generusId);
  }

  let totalPenerimaanSiar = 0;
  let totalDanaDipegangMt = 0;
  let totalDanaSudahDisetorkanMenunggu = 0;
  let totalDanaMasukKasPpg = 0;

  for (const tx of scopedSiarTransactions) {
    totalPenerimaanSiar += tx.nominal;
    if (tx.depositStatus === "TERKUMPUL_MT") totalDanaDipegangMt += tx.nominal;
    else if (tx.depositStatus === "DIAJUKAN_SETORAN") totalDanaSudahDisetorkanMenunggu += tx.nominal;
    else if (tx.depositStatus === "DITERIMA_KAS") totalDanaMasukKasPpg += tx.nominal;
  }

  // Official Kas PPG balance strictly uses verified rows (`status === 'TERVERIFIKASI'`)
  let kasTotalPemasukanResmi = 0;
  let kasTotalPengeluaranResmi = 0;
  for (const kas of scopedKasTransactions) {
    if (kas.status !== "TERVERIFIKASI") continue;
    if (kas.tipe === "PEMASUKAN") kasTotalPemasukanResmi += kas.nominal;
    else if (kas.tipe === "PENGELUARAN") kasTotalPengeluaranResmi += kas.nominal;
  }

  // Respect global village/group ordering cache cleanly
  void jStore;

  return {
    periods: store.periods,
    scopedJamaah,
    scopedKunjungan,
    scopedSiarTransactions,
    scopedSetorans,
    scopedKasTransactions,
    indicators: {
      totalJamaahKelompok: scopedJamaah.length,
      jumlahSudahDikunjungi: visitedIds.size,
      jumlahBelumDikunjungi: Math.max(0, scopedJamaah.length - visitedIds.size),
      jumlahMemberiSiar: contributorIds.size,
      totalPenerimaanSiar,
      totalDanaDipegangMt,
      totalDanaSudahDisetorkanMenunggu,
      totalDanaMasukKasPpg,
      kasTotalPemasukanResmi,
      kasTotalPengeluaranResmi,
      kasSaldoResmi: kasTotalPemasukanResmi - kasTotalPengeluaranResmi,
    },
  };
}

export type SiarReportType =
  | "PER_JAMAAH"
  | "PER_MT"
  | "PER_KELOMPOK"
  | "PER_DESA"
  | "MINGGUAN"
  | "BULANAN"
  | "RIWAYAT_PENYETORAN"
  | "INTEGRASI_KAS_PPG";

export interface GeneratedReportTable {
  type: SiarReportType;
  title: string;
  headers: string[];
  rows: Array<Array<string | number>>;
}

export function buildPendanaanReportTable(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  reportType: SiarReportType,
  filter: PendanaanDashboardFilter = {}
): GeneratedReportTable {
  const snap = filterPendanaanSnapshot(store, actor, filter);
  const jStore = getJamaahStore();
  const desasSorted = sortDesasByConfig(jStore.desas);
  const kelompoksSorted = sortKelompoksByDesaConfig(jStore.kelompoks, desasSorted);
  const desaMap = new Map(jStore.desas.map((d) => [d.id, d]));
  const klpMap = new Map(jStore.kelompoks.map((k) => [k.id, k]));
  const periodMap = new Map(store.periods.map((p) => [p.id, p]));
  const setoranMap = new Map(store.setorans.map((s) => [s.id, s]));

  if (reportType === "PER_JAMAAH") {
    const byJamaah = new Map<
      string,
      {
        generusId: string;
        count: number;
        total: number;
        terkumpul: number;
        diajukan: number;
        masukKas: number;
        lastDate: string;
      }
    >();
    for (const tx of snap.scopedSiarTransactions) {
      const cur = byJamaah.get(tx.generusId) || {
        generusId: tx.generusId,
        count: 0,
        total: 0,
        terkumpul: 0,
        diajukan: 0,
        masukKas: 0,
        lastDate: tx.tanggalTransaksi,
      };
      cur.count += 1;
      cur.total += tx.nominal;
      if (tx.depositStatus === "TERKUMPUL_MT") cur.terkumpul += tx.nominal;
      else if (tx.depositStatus === "DIAJUKAN_SETORAN") cur.diajukan += tx.nominal;
      else if (tx.depositStatus === "DITERIMA_KAS") cur.masukKas += tx.nominal;
      if (tx.tanggalTransaksi > cur.lastDate) cur.lastDate = tx.tanggalTransaksi;
      byJamaah.set(tx.generusId, cur);
    }

    const rows = Array.from(byJamaah.values())
      .map((r) => {
        const live = resolveLiveJamaahIdentity(r.generusId);
        return { r, live };
      })
      .sort((a, b) => b.r.total - a.r.total)
      .map((item, idx) => [
        idx + 1,
        item.live.nisInternal,
        item.live.namaLengkap + (item.live.statusJamaah !== "Aktif" ? ` [${item.live.statusJamaah}]` : ""),
        item.live.namaDesaDisplay,
        item.live.namaKelompokDisplay,
        item.r.count,
        item.r.total,
        item.r.terkumpul,
        item.r.diajukan,
        item.r.masukKas,
        formatDateDDMMYYYY(item.r.lastDate),
      ]);

    return {
      type: reportType,
      title: "Rekap Siar-Siar Per Jamaah",
      headers: [
        "No",
        "NIS Internal",
        "Nama Jamaah",
        "Desa",
        "Kelompok",
        "Jml Transaksi",
        "Total Siar-Siar (Rp)",
        "Dipegang MT (Rp)",
        "Diajukan Setoran (Rp)",
        "Masuk Kas PPG (Rp)",
        "Tanggal Terakhir",
      ],
      rows,
    };
  }

  if (reportType === "PER_MT") {
    const byMt = new Map<
      string,
      {
        mt: string;
        kelompokId: string;
        desaId: string;
        txCount: number;
        total: number;
        dipegangMt: number;
        diajukan: number;
        masukKas: number;
      }
    >();
    for (const tx of snap.scopedSiarTransactions) {
      const key = `${tx.mtUsername}::${tx.kelompokId}`;
      const cur = byMt.get(key) || {
        mt: tx.mtUsername,
        kelompokId: tx.kelompokId,
        desaId: tx.desaId,
        txCount: 0,
        total: 0,
        dipegangMt: 0,
        diajukan: 0,
        masukKas: 0,
      };
      cur.txCount += 1;
      cur.total += tx.nominal;
      if (tx.depositStatus === "TERKUMPUL_MT") cur.dipegangMt += tx.nominal;
      else if (tx.depositStatus === "DIAJUKAN_SETORAN") cur.diajukan += tx.nominal;
      else if (tx.depositStatus === "DITERIMA_KAS") cur.masukKas += tx.nominal;
      byMt.set(key, cur);
    }

    const rows = Array.from(byMt.values())
      .sort((a, b) => b.total - a.total)
      .map((item, idx) => [
        idx + 1,
        item.mt,
        formatDesaDisplayName(desaMap.get(item.desaId)?.nama || "-"),
        formatKelompokDisplayName(klpMap.get(item.kelompokId)?.namaKelompok || item.kelompokId),
        item.txCount,
        item.total,
        item.dipegangMt,
        item.diajukan,
        item.masukKas,
      ]);

    return {
      type: reportType,
      title: "Rekap Siar-Siar Per Mubaligh Tugasan (MT)",
      headers: [
        "No",
        "MT / Petugas",
        "Desa",
        "Kelompok",
        "Jml Transaksi",
        "Total Terkumpul (Rp)",
        "Belum Disetor (Rp)",
        "Menunggu Verifikasi (Rp)",
        "Sudah Masuk Kas (Rp)",
      ],
      rows,
    };
  }

  if (reportType === "PER_KELOMPOK") {
    const byKlp = new Map<
      string,
      { txCount: number; total: number; dipegang: number; diajukan: number; masukKas: number }
    >();
    for (const tx of snap.scopedSiarTransactions) {
      const cur = byKlp.get(tx.kelompokId) || {
        txCount: 0,
        total: 0,
        dipegang: 0,
        diajukan: 0,
        masukKas: 0,
      };
      cur.txCount += 1;
      cur.total += tx.nominal;
      if (tx.depositStatus === "TERKUMPUL_MT") cur.dipegang += tx.nominal;
      else if (tx.depositStatus === "DIAJUKAN_SETORAN") cur.diajukan += tx.nominal;
      else if (tx.depositStatus === "DITERIMA_KAS") cur.masukKas += tx.nominal;
      byKlp.set(tx.kelompokId, cur);
    }

    const visibleKlp = kelompoksSorted.filter((k) =>
      canActorViewKelompok(actor, k.id, k.desaId) &&
      (!filter.desaId || filter.desaId === "ALL" || k.desaId === filter.desaId) &&
      (!filter.kelompokId || filter.kelompokId === "ALL" || k.id === filter.kelompokId)
    );

    const rows = visibleKlp.map((k, idx) => {
      const agg = byKlp.get(k.id) || { txCount: 0, total: 0, dipegang: 0, diajukan: 0, masukKas: 0 };
      const jmlJamaah = snap.scopedJamaah.filter((j) => j.kelompokId === k.id).length;
      return [
        idx + 1,
        formatDesaDisplayName(desaMap.get(k.desaId)?.nama || "-"),
        formatKelompokDisplayName(k.namaKelompok),
        jmlJamaah,
        agg.txCount,
        agg.total,
        agg.dipegang,
        agg.diajukan,
        agg.masukKas,
      ];
    });

    return {
      type: reportType,
      title: "Rekap Siar-Siar Per Kelompok",
      headers: [
        "No",
        "Desa",
        "Kelompok",
        "Total Jamaah",
        "Jml Transaksi",
        "Total Penerimaan (Rp)",
        "Dipegang MT (Rp)",
        "Diajukan Setoran (Rp)",
        "Masuk Kas PPG (Rp)",
      ],
      rows,
    };
  }

  if (reportType === "PER_DESA") {
    const byDesa = new Map<
      string,
      { txCount: number; total: number; dipegang: number; diajukan: number; masukKas: number }
    >();
    for (const tx of snap.scopedSiarTransactions) {
      const cur = byDesa.get(tx.desaId) || {
        txCount: 0,
        total: 0,
        dipegang: 0,
        diajukan: 0,
        masukKas: 0,
      };
      cur.txCount += 1;
      cur.total += tx.nominal;
      if (tx.depositStatus === "TERKUMPUL_MT") cur.dipegang += tx.nominal;
      else if (tx.depositStatus === "DIAJUKAN_SETORAN") cur.diajukan += tx.nominal;
      else if (tx.depositStatus === "DITERIMA_KAS") cur.masukKas += tx.nominal;
      byDesa.set(tx.desaId, cur);
    }

    const visibleDesa = desasSorted.filter(
      (d) => canActorViewDesa(actor, d.id) && (!filter.desaId || filter.desaId === "ALL" || d.id === filter.desaId)
    );
    const rows = visibleDesa.map((d, idx) => {
      const agg = byDesa.get(d.id) || { txCount: 0, total: 0, dipegang: 0, diajukan: 0, masukKas: 0 };
      const jmlJamaah = snap.scopedJamaah.filter((j) => j.desaId === d.id).length;
      return [
        idx + 1,
        formatDesaDisplayName(d.nama),
        jmlJamaah,
        agg.txCount,
        agg.total,
        agg.dipegang,
        agg.diajukan,
        agg.masukKas,
      ];
    });

    return {
      type: reportType,
      title: "Rekap Siar-Siar Per Desa",
      headers: [
        "No",
        "Desa",
        "Total Jamaah",
        "Jml Transaksi",
        "Total Penerimaan (Rp)",
        "Dipegang MT (Rp)",
        "Diajukan Setoran (Rp)",
        "Masuk Kas PPG (Rp)",
      ],
      rows,
    };
  }

  if (reportType === "MINGGUAN") {
    const byPer = new Map<
      string,
      { txCount: number; total: number; dipegang: number; diajukan: number; masukKas: number }
    >();
    for (const tx of snap.scopedSiarTransactions) {
      const cur = byPer.get(tx.periodeId) || {
        txCount: 0,
        total: 0,
        dipegang: 0,
        diajukan: 0,
        masukKas: 0,
      };
      cur.txCount += 1;
      cur.total += tx.nominal;
      if (tx.depositStatus === "TERKUMPUL_MT") cur.dipegang += tx.nominal;
      else if (tx.depositStatus === "DIAJUKAN_SETORAN") cur.diajukan += tx.nominal;
      else if (tx.depositStatus === "DITERIMA_KAS") cur.masukKas += tx.nominal;
      byPer.set(tx.periodeId, cur);
    }

    const rows = snap.periods.map((p, idx) => {
      const agg = byPer.get(p.id) || { txCount: 0, total: 0, dipegang: 0, diajukan: 0, masukKas: 0 };
      return [
        idx + 1,
        p.kodePeriode,
        p.namaPeriode,
        formatDateDDMMYYYY(p.tanggalSabtu),
        agg.txCount,
        agg.total,
        agg.dipegang,
        agg.diajukan,
        agg.masukKas,
      ];
    });

    return {
      type: reportType,
      title: "Rekap Mingguan Siar-Siar (Periode Sabtu)",
      headers: [
        "No",
        "Kode Periode",
        "Nama Periode",
        "Tanggal Sabtu",
        "Jml Transaksi",
        "Total Penerimaan (Rp)",
        "Dipegang MT (Rp)",
        "Diajukan Setoran (Rp)",
        "Masuk Kas PPG (Rp)",
      ],
      rows,
    };
  }

  if (reportType === "BULANAN") {
    const byMonth = new Map<
      string,
      { txCount: number; total: number; dipegang: number; diajukan: number; masukKas: number }
    >();
    for (const tx of snap.scopedSiarTransactions) {
      const p = periodMap.get(tx.periodeId);
      const key = p ? `${p.tahun}-${String(p.bulan).padStart(2, "0")}` : tx.tanggalTransaksi.slice(0, 7);
      const cur = byMonth.get(key) || {
        txCount: 0,
        total: 0,
        dipegang: 0,
        diajukan: 0,
        masukKas: 0,
      };
      cur.txCount += 1;
      cur.total += tx.nominal;
      if (tx.depositStatus === "TERKUMPUL_MT") cur.dipegang += tx.nominal;
      else if (tx.depositStatus === "DIAJUKAN_SETORAN") cur.diajukan += tx.nominal;
      else if (tx.depositStatus === "DITERIMA_KAS") cur.masukKas += tx.nominal;
      byMonth.set(key, cur);
    }

    const rows = Array.from(byMonth.entries())
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([month, agg], idx) => [
        idx + 1,
        month,
        agg.txCount,
        agg.total,
        agg.dipegang,
        agg.diajukan,
        agg.masukKas,
      ]);

    return {
      type: reportType,
      title: "Rekap Bulanan Siar-Siar",
      headers: [
        "No",
        "Bulan (YYYY-MM)",
        "Jml Transaksi",
        "Total Penerimaan (Rp)",
        "Dipegang MT (Rp)",
        "Diajukan Setoran (Rp)",
        "Masuk Kas PPG (Rp)",
      ],
      rows,
    };
  }

  if (reportType === "RIWAYAT_PENYETORAN") {
    const rows = snap.scopedSetorans.map((s, idx) => [
      idx + 1,
      s.kodeSetoran,
      formatDateDDMMYYYY(s.tanggalPengajuan),
      formatDesaDisplayName(desaMap.get(s.desaId)?.nama || "-"),
      formatKelompokDisplayName(klpMap.get(s.kelompokId)?.namaKelompok || s.kelompokId),
      s.mtUsername,
      s.jumlahTransaksi,
      s.nominalSistem,
      s.nominalFisik ?? "-",
      s.selisihNominal,
      s.alasanSelisih || "-",
      s.status,
      s.verifiedBy || "-",
      s.kasTransactionId || "-",
    ]);

    return {
      type: reportType,
      title: "Riwayat Penyetoran MT ke Bendahara",
      headers: [
        "No",
        "Kode Setoran",
        "Tanggal",
        "Desa",
        "Kelompok",
        "MT Pengumpul",
        "Jml Tx",
        "Nominal Sistem (Rp)",
        "Nominal Fisik (Rp)",
        "Selisih (Rp)",
        "Alasan Selisih",
        "Status",
        "Bendahara",
        "ID Kas PPG",
      ],
      rows,
    };
  }

  // INTEGRASI_KAS_PPG
  const rows = snap.scopedKasTransactions.map((k, idx) => {
    const str = k.setoranId ? setoranMap.get(k.setoranId) : undefined;
    const per = k.periodeId ? periodMap.get(k.periodeId) : undefined;
    return [
      idx + 1,
      k.kodeTransaksi,
      formatDateDDMMYYYY(k.tanggalTransaksi),
      formatDesaDisplayName(desaMap.get(k.desaId)?.nama || "-"),
      formatKelompokDisplayName(klpMap.get(k.kelompokId)?.namaKelompok || k.kelompokId),
      k.tipe,
      k.kategori,
      k.nominal,
      str?.kodeSetoran || "-",
      k.mtUsername || "-",
      per?.namaPeriode || "-",
      k.bendaharaUsername,
      k.status,
      k.uraian,
    ];
  });

  return {
    type: "INTEGRASI_KAS_PPG",
    title: "Laporan Integrasi Kas PPG Resmi",
    headers: [
      "No",
      "Kode Kas",
      "Tanggal",
      "Desa",
      "Kelompok",
      "Tipe",
      "Kategori",
      "Nominal (Rp)",
      "Kode Setoran",
      "MT Pengumpul",
      "Periode",
      "Bendahara",
      "Status",
      "Uraian",
    ],
    rows,
  };
}
