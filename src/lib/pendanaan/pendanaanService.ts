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
  DanaPpgKunjunganRecord,
  DanaPpgMonthlyMap,
  DanaPpgPeriod,
  DanaPpgPersistedRecord,
  DanaPpgTransactionRecord,
  FinanceAuditLogRecord,
  HouseholdEnriched,
  HouseholdHistoryRecord,
  HouseholdMemberRecord,
  HouseholdRecord,
  JenisPendanaanSetoran,
  KasPpgCategory,
  KasPpgTransactionRecord,
  KasPpgTransactionType,
  PendanaanActorContext,
  PendanaanDashboardFilter,
  PendanaanIntegratedStore,
  SiarAllocationRecord,
  SiarDashboardIndicators,
  SiarKunjunganRecord,
  SiarPeriod,
  SiarSetoranRecord,
  SiarTransactionRecord,
  VisitStatus,
} from "./types";
import {
  addMemberToHouseholdInStore,
  changeHouseholdHeadInStore,
  createHouseholdInStore,
  generateHouseholdSuggestions,
  getActiveHouseholdForGenerus,
  getScopedHouseholds,
  migrateLegacyIndividualSiarToKkInStore,
  moveOrRemoveHouseholdMemberInStore,
  recordDanaPpgReceiptInStore,
  resolveHouseholdSummary,
  upsertDanaPpgKunjunganInStore,
  upsertDanaPpgPeriodInStore,
} from "./householdAndDanaPpgService";

export {
  addMemberToHouseholdInStore,
  changeHouseholdHeadInStore,
  createHouseholdInStore,
  generateHouseholdSuggestions,
  getActiveHouseholdForGenerus,
  getScopedHouseholds,
  migrateLegacyIndividualSiarToKkInStore,
  moveOrRemoveHouseholdMemberInStore,
  recordDanaPpgReceiptInStore,
  resolveHouseholdSummary,
  upsertDanaPpgKunjunganInStore,
  upsertDanaPpgPeriodInStore,
};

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
    version: 2,
    households: [],
    householdMembers: [],
    householdHistory: [],
    periods: generateSaturdayPeriodsForWindow(getJakartaTodayIso(), 8, 2),
    kunjunganStatuses: [],
    siarTransactions: [],
    siarAllocations: [],
    danaPpgPeriods: [],
    danaPpgKunjungan: [],
    danaPpgTransactions: [],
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
    version: typeof raw.version === "number" ? Math.max(2, raw.version) : 2,
    households: Array.isArray(raw.households) ? raw.households : [],
    householdMembers: Array.isArray(raw.householdMembers) ? raw.householdMembers : [],
    householdHistory: Array.isArray(raw.householdHistory) ? raw.householdHistory : [],
    periods: Array.from(periodMap.values()).sort((a, b) =>
      b.tanggalSabtu.localeCompare(a.tanggalSabtu)
    ),
    kunjunganStatuses: Array.isArray(raw.kunjunganStatuses) ? raw.kunjunganStatuses : [],
    siarTransactions: Array.isArray(raw.siarTransactions) ? raw.siarTransactions : [],
    siarAllocations: Array.isArray(raw.siarAllocations) ? raw.siarAllocations : [],
    danaPpgPeriods: Array.isArray(raw.danaPpgPeriods) ? raw.danaPpgPeriods : [],
    danaPpgKunjungan: Array.isArray(raw.danaPpgKunjungan) ? raw.danaPpgKunjungan : [],
    danaPpgTransactions: Array.isArray(raw.danaPpgTransactions) ? raw.danaPpgTransactions : [],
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
    version: Math.max(local.version, remote.version || 2),
    households: Array.isArray(remote.households) ? remote.households : local.households,
    householdMembers: Array.isArray(remote.householdMembers)
      ? remote.householdMembers
      : local.householdMembers,
    householdHistory: mergeById(local.householdHistory, remote.householdHistory)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 500),
    periods: mergeById(local.periods, remote.periods),
    kunjunganStatuses: Array.isArray(remote.kunjunganStatuses)
      ? remote.kunjunganStatuses
      : local.kunjunganStatuses,
    siarTransactions: Array.isArray(remote.siarTransactions)
      ? remote.siarTransactions
      : local.siarTransactions,
    siarAllocations: Array.isArray(remote.siarAllocations)
      ? remote.siarAllocations
      : local.siarAllocations,
    danaPpgPeriods: Array.isArray(remote.danaPpgPeriods)
      ? remote.danaPpgPeriods
      : local.danaPpgPeriods,
    danaPpgKunjungan: Array.isArray(remote.danaPpgKunjungan)
      ? remote.danaPpgKunjungan
      : local.danaPpgKunjungan,
    danaPpgTransactions: Array.isArray(remote.danaPpgTransactions)
      ? remote.danaPpgTransactions
      : local.danaPpgTransactions,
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
  const isDanaPpgAdmin =
    roleLowerRaw === "admin_dana_ppg" || roleLowerRaw === "admin dana ppg";
  const scope =
    isDaerahTreasurer || isDanaPpgAdmin
      ? "Daerah Magetan Timur"
      : (details?.scope || scopeOverride || "Semua").trim();
  const level = details?.level || (
    role === "Admin Daerah" || isDaerahTreasurer || isDanaPpgAdmin ? "daerah"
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
    (!isGlobalAdmin &&
      !isDaerahTreasurer &&
      !isDanaPpgAdmin &&
      !isDesaAdmin &&
      !isKelompokAdmin &&
      !isMtOperator);

  return {
    username: details?.username || username || "viewer",
    role: isDaerahTreasurer
      ? "bendahara_daerah"
      : isDanaPpgAdmin
      ? "admin_dana_ppg"
      : role,
    level,
    scope,
    desaId,
    kelompokId,
    isGlobalAdmin,
    isSuperAdmin,
    isDaerahTreasurer,
    isDanaPpgAdmin,
    isDesaAdmin,
    isKelompokAdmin,
    isMtOperator,
    isReadOnly,
    canManageKk: isSuperAdmin || isKelompokAdmin,
    canManageDanaPpgPeriods: isSuperAdmin || isDanaPpgAdmin,
    canRecordSiar: isSuperAdmin || isKelompokAdmin || isMtOperator,
    canRecordDanaPpg: isSuperAdmin || isKelompokAdmin || isMtOperator,
    canSubmitSetoran: isSuperAdmin || isKelompokAdmin || isMtOperator,
    // Separation of duties: Pengajar (MT) submits; Admin Kelompok, Bendahara Daerah, or Super Admin verifies
    canVerifySetoran: isSuperAdmin || isDaerahTreasurer || isKelompokAdmin,
    canMutateKas: isSuperAdmin || isKelompokAdmin,
    canReverseFinance: isSuperAdmin || isKelompokAdmin,
    canExportReports:
      isGlobalAdmin ||
      isDaerahTreasurer ||
      isDanaPpgAdmin ||
      isDesaAdmin ||
      isKelompokAdmin ||
      isMtOperator,
  };
}

export function canActorViewDesa(actor: PendanaanActorContext, desaId?: string): boolean {
  if (
    actor.isGlobalAdmin ||
    actor.isDaerahTreasurer ||
    actor.isDanaPpgAdmin ||
    actor.role.toLowerCase() === "viewer"
  ) {
    return true;
  }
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
  if (
    actor.isGlobalAdmin ||
    actor.isDaerahTreasurer ||
    actor.isDanaPpgAdmin ||
    actor.role.toLowerCase() === "viewer"
  ) {
    return true;
  }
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
  if (actor.isReadOnly || actor.isDaerahTreasurer || actor.isDanaPpgAdmin) return false;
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
    householdId?: string;
    generusId?: string;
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
  let householdId: string | null = input.householdId || null;
  let generusId: string | null = input.generusId || null;
  let kelompokId = "";
  let desaId = "";

  if (householdId) {
    const hh = store.households.find((h) => h.id === householdId && h.status === "AKTIF");
    if (!hh) throw new Error("HOUSEHOLD_NOT_FOUND: Data KK tidak ditemukan atau tidak aktif.");
    kelompokId = hh.kelompokId;
    desaId = hh.desaId;
    if (!generusId && hh.kepalaKeluargaId) generusId = hh.kepalaKeluargaId;
  } else if (generusId) {
    const generus = jStore.jamaah.find((g) => g.id === generusId && !g.isMerged && !g.isDeleted);
    if (!generus) {
      throw new Error("JAMAAH_NOT_FOUND: Identitas jamaah tidak ditemukan pada Database Jamaah.");
    }
    kelompokId = generus.kelompokId;
    desaId = jStore.kelompoks.find((k) => k.id === generus.kelompokId)?.desaId || "";
    const linkedHh = getActiveHouseholdForGenerus(store, generus.id);
    if (linkedHh) householdId = linkedHh.id;
  } else {
    throw new Error("TARGET_REQUIRED: Pilih KK atau Jamaah untuk pencatatan kunjungan.");
  }

  if (!canActorOperateKelompok(actor, kelompokId)) {
    throw new Error("FORBIDDEN: Kunjungan ini berada di luar kelompok kewenangan Anda.");
  }

  const period = ensurePeriodInStore(store, input.periodeId, actor.username);
  const tgl = input.tanggalKunjungan && /^\d{4}-\d{2}-\d{2}$/.test(input.tanggalKunjungan)
    ? input.tanggalKunjungan
    : getJakartaTodayIso();

  const existingIdx = store.kunjunganStatuses.findIndex((k) =>
    householdId
      ? k.householdId === householdId && k.periodeId === period.id
      : k.generusId === generusId && k.periodeId === period.id
  );
  const prevSnapshot = existingIdx >= 0 ? { ...store.kunjunganStatuses[existingIdx] } : null;

  const record: SiarKunjunganRecord = {
    id:
      existingIdx >= 0
        ? store.kunjunganStatuses[existingIdx].id
        : `kunj-${period.id}-${householdId || generusId}`,
    periodeId: period.id,
    householdId,
    generusId,
    kelompokId,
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
    kelompokId,
    desaId,
    reason: record.catatan,
    beforeSnapshot: prevSnapshot,
    afterSnapshot: record,
  });

  return record;
}

export interface SiarAllocationInput {
  periodeId: string;
  nominalAlokasi: number;
  catatan?: string;
}

export function recordIndividualSiarInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  input: {
    householdId?: string;
    generusId?: string;
    periodeId: string;
    nominal: number;
    tanggalTransaksi?: string;
    keterangan?: string;
    isSusulan?: boolean;
    alasanSusulan?: string;
    idempotencyKey?: string;
    statusKunjungan?: VisitStatus;
    allowMultipleInPeriod?: boolean;
    allocations?: SiarAllocationInput[];
  }
): {
  transaction: SiarTransactionRecord;
  allocations: SiarAllocationRecord[];
  deduplicated: boolean;
} {
  if (!actor.canRecordSiar) {
    throw new Error("FORBIDDEN: Peran Anda tidak berwenang mencatat transaksi Siar-Siar.");
  }

  const nominal = Math.round(Number(input.nominal || 0));
  if (!Number.isFinite(nominal) || nominal <= 0) {
    throw new Error("INVALID_NOMINAL: Nominal Siar-Siar harus lebih besar dari Rp 0.");
  }

  const targetKeyPart = input.householdId || input.generusId || "unknown";
  const idempotencyKey = (
    input.idempotencyKey ||
    `siar-${input.periodeId}-${targetKeyPart}-${input.isSusulan ? Date.now() : "reg"}-${actor.username}`
  ).trim();

  // Strict idempotency check
  const existingByKey = store.siarTransactions.find(
    (tx) => tx.idempotencyKey === idempotencyKey
  );
  if (existingByKey) {
    return {
      transaction: existingByKey,
      allocations: store.siarAllocations.filter((a) => a.receiptId === existingByKey.id),
      deduplicated: true,
    };
  }

  const jStore = getJamaahStore();
  let householdId: string | null = input.householdId || null;
  let generusId: string | null = input.generusId || null;
  let kelompokId = "";
  let desaId = "";
  let subjectDisplay = "";

  if (householdId) {
    const hh = store.households.find((h) => h.id === householdId && h.status === "AKTIF");
    if (!hh) {
      throw new Error("HOUSEHOLD_NOT_FOUND: Kartu Keluarga (KK) tidak ditemukan atau tidak aktif.");
    }
    kelompokId = hh.kelompokId;
    desaId = hh.desaId;
    subjectDisplay = hh.namaKepalaDisplay;
    if (!generusId && hh.kepalaKeluargaId) generusId = hh.kepalaKeluargaId;
  } else if (generusId) {
    const generus = jStore.jamaah.find(
      (g) => g.id === generusId && !g.isMerged && !g.isDeleted
    );
    if (!generus) {
      throw new Error("JAMAAH_NOT_FOUND: Identitas jamaah tidak ditemukan pada Database Jamaah.");
    }
    kelompokId = generus.kelompokId;
    desaId = jStore.kelompoks.find((k) => k.id === generus.kelompokId)?.desaId || "";
    subjectDisplay = generus.namaLengkap;
    const linkedHh = getActiveHouseholdForGenerus(store, generus.id);
    if (linkedHh) householdId = linkedHh.id;
  } else {
    throw new Error("TARGET_REQUIRED: Pilih Kartu Keluarga (KK) atau Jamaah.");
  }

  if (!canActorOperateKelompok(actor, kelompokId)) {
    throw new Error("FORBIDDEN: Tidak dapat mencatat Siar-Siar di luar kelompok Anda.");
  }

  const period = ensurePeriodInStore(store, input.periodeId, actor.username);
  const isSusulan = Boolean(input.isSusulan);
  const alasanSusulan = (input.alasanSusulan || "").trim();

  if (isSusulan && alasanSusulan.length < 3) {
    throw new Error("SUSULAN_REASON_REQUIRED: Transaksi susulan wajib menyertakan alasan minimal 3 karakter.");
  }

  // Validate allocations atomically: SUM(allocations) MUST equal Receipt nominal
  const rawAllocations: SiarAllocationInput[] =
    Array.isArray(input.allocations) && input.allocations.length > 0
      ? input.allocations
      : [{ periodeId: period.id, nominalAlokasi: nominal, catatan: input.keterangan }];

  let allocSum = 0;
  for (const a of rawAllocations) {
    const amt = Math.round(Number(a.nominalAlokasi || 0));
    if (!Number.isFinite(amt) || amt <= 0) {
      throw new Error("INVALID_ALLOCATION_NOMINAL: Setiap nominal alokasi periode wajib lebih dari Rp 0.");
    }
    allocSum += amt;
  }
  if (allocSum !== nominal) {
    throw new Error(
      `ALLOCATION_MISMATCH: Total alokasi (${formatRupiah(allocSum)}) harus sama persis dengan nominal penerimaan (${formatRupiah(nominal)}).`
    );
  }

  // Legacy single-individual regular period guard only when caller did NOT specify KK/allocations/multi-payment
  const isLegacySingleIndividualCall =
    !input.householdId && !input.allocations && !input.allowMultipleInPeriod;
  if (isLegacySingleIndividualCall && !isSusulan) {
    const duplicateInPeriod = store.siarTransactions.find(
      (tx) =>
        tx.generusId === generusId &&
        tx.periodeId === period.id &&
        tx.statusRecord === "ACTIVE" &&
        !tx.isSusulan
    );
    if (duplicateInPeriod) {
      throw new Error(
        `DUPLICATE_PERIOD_TX: ${subjectDisplay} sudah memiliki transaksi reguler pada periode ${period.namaPeriode}. Gunakan opsi Transaksi Susulan jika memang ada penyerahan tambahan.`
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
    householdId,
    generusId,
    kelompokId,
    desaId,
    periodeId: ensurePeriodInStore(store, rawAllocations[0].periodeId, actor.username).id,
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
    isKkMigrated: Boolean(householdId),
    migrationNeedsReview: false,
    statusRecord: "ACTIVE",
    createdBy: actor.username,
    updatedBy: actor.username,
    createdAt: ts,
    updatedAt: ts,
  };

  const createdAllocations: SiarAllocationRecord[] = rawAllocations.map((a) => {
    const targetPer = ensurePeriodInStore(store, a.periodeId, actor.username);
    return {
      id: makeUid("alloc"),
      receiptId: tx.id,
      householdId,
      kelompokId,
      desaId,
      periodeId: targetPer.id,
      nominalAlokasi: Math.round(Number(a.nominalAlokasi)),
      catatan: (a.catatan || tx.keterangan || "").trim(),
      createdBy: actor.username,
      createdAt: ts,
    };
  });

  store.siarTransactions = [tx, ...store.siarTransactions];
  store.siarAllocations = [...createdAllocations, ...store.siarAllocations];

  // Separate visit tracking update on primary period
  upsertVisitStatusInStore(store, actor, {
    householdId: householdId || undefined,
    generusId: generusId || undefined,
    periodeId: period.id,
    statusKunjungan: input.statusKunjungan || "DIKUNJUNGI_MEMBERI",
    tanggalKunjungan: tanggalTransaksi,
    catatan: tx.keterangan,
  });

  appendAuditEntry(store, {
    entityType: "SIAR_TX",
    entityId: tx.id,
    action: isSusulan ? "CREATE_SIAR_SUSULAN" : "CREATE_SIAR_RECEIPT",
    actorUsername: actor.username,
    actorRole: actor.role,
    kelompokId: tx.kelompokId,
    desaId: tx.desaId,
    reason: isSusulan ? alasanSusulan : tx.keterangan,
    afterSnapshot: { receipt: tx, allocations: createdAllocations },
  });

  return { transaction: tx, allocations: createdAllocations, deduplicated: false };
}

export function recordSiarReceiptWithAllocationsInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  input: {
    householdId: string;
    nominal: number;
    tanggalTransaksi?: string;
    keterangan?: string;
    idempotencyKey?: string;
    allocations: SiarAllocationInput[];
  }
): {
  receipt: SiarTransactionRecord;
  allocations: SiarAllocationRecord[];
  deduplicated: boolean;
} {
  if (!input.householdId) {
    throw new Error("HOUSEHOLD_REQUIRED: Pilih KK untuk mencatat penerimaan Siar-Siar.");
  }
  if (!Array.isArray(input.allocations) || input.allocations.length === 0) {
    throw new Error("ALLOCATIONS_REQUIRED: Minimal satu alokasi periode wajib diisi.");
  }
  const res = recordIndividualSiarInStore(store, actor, {
    householdId: input.householdId,
    periodeId: input.allocations[0].periodeId,
    nominal: input.nominal,
    tanggalTransaksi: input.tanggalTransaksi,
    keterangan: input.keterangan,
    idempotencyKey: input.idempotencyKey,
    allowMultipleInPeriod: true,
    allocations: input.allocations,
  });
  return {
    receipt: res.transaction,
    allocations: res.allocations,
    deduplicated: res.deduplicated,
  };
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
    const hh = row.householdId
      ? store.households.find((h) => h.id === row.householdId)
      : undefined;
    const g = row.generusId
      ? jStore.jamaah.find((item) => item.id === row.generusId)
      : undefined;
    const subjectId = row.householdId || row.generusId || "";
    const subjectName = hh?.namaKepalaDisplay || g?.namaLengkap || subjectId;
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
          householdId: row.householdId,
          generusId: row.generusId,
          periodeId,
          nominal: Number(row.nominal),
          tanggalTransaksi: row.tanggalTransaksi,
          keterangan: row.keterangan,
          isSusulan: row.isSusulan,
          alasanSusulan: row.alasanSusulan,
          idempotencyKey: row.idempotencyKey,
          statusKunjungan: "DIKUNJUNGI_MEMBERI",
          allowMultipleInPeriod: Boolean(row.householdId),
        });
        succeededTransactions.push(transaction);
      } else if (row.statusKunjungan && row.statusKunjungan !== "BELUM_DIKUNJUNGI") {
        // Explicit visit-only update (no financial transaction created!)
        if (row.statusKunjungan === "DIKUNJUNGI_MEMBERI") {
          throw new Error("Status 'Memberi Siar-Siar' wajib mengisi nominal lebih dari Rp 0.");
        }
        const visit = upsertVisitStatusInStore(store, actor, {
          householdId: row.householdId,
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
        generusId: subjectId,
        generusName: subjectName,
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
    danaPeriodeId?: string | null;
    jenisPendanaan?: JenisPendanaanSetoran;
    transactionIds?: string[];
    danaTransactionIds?: string[];
    catatanMt?: string;
    tanggalPengajuan?: string;
    idempotencyKey?: string;
  }
): { setoran: SiarSetoranRecord; deduplicated: boolean } {
  if (!actor.canSubmitSetoran) {
    throw new Error("FORBIDDEN: Peran Anda tidak berwenang mengajukan penyetoran.");
  }
  if (!canActorOperateKelompok(actor, input.kelompokId)) {
    throw new Error("FORBIDDEN: Kelompok penyetoran di luar kewenangan Anda.");
  }

  const uniqueSiarIds = Array.from(new Set((input.transactionIds || []).filter(Boolean)));
  const uniqueDanaIds = Array.from(new Set((input.danaTransactionIds || []).filter(Boolean)));
  if (uniqueSiarIds.length === 0 && uniqueDanaIds.length === 0) {
    throw new Error("TX_IDS_EMPTY: Pilih minimal 1 transaksi Siar-Siar atau Dana PPG untuk disetorkan.");
  }

  const idempotencyKey = (
    input.idempotencyKey ||
    `setoran-${input.kelompokId}-${[...uniqueSiarIds, ...uniqueDanaIds].sort().join(",")}`
  ).trim();

  const existing = store.setorans.find((s) => s.idempotencyKey === idempotencyKey);
  if (existing) {
    return { setoran: existing, deduplicated: true };
  }

  const eligibleSiar = store.siarTransactions.filter(
    (tx) =>
      uniqueSiarIds.includes(tx.id) &&
      tx.kelompokId === input.kelompokId &&
      tx.statusRecord === "ACTIVE" &&
      tx.depositStatus === "TERKUMPUL_MT"
  );
  const eligibleDana = store.danaPpgTransactions.filter(
    (tx) =>
      uniqueDanaIds.includes(tx.id) &&
      tx.kelompokId === input.kelompokId &&
      tx.statusRecord === "ACTIVE" &&
      tx.depositStatus === "TERKUMPUL_MT"
  );

  if (eligibleSiar.length !== uniqueSiarIds.length || eligibleDana.length !== uniqueDanaIds.length) {
    throw new Error(
      "INVALID_DEPOSIT_TRANSACTIONS: Sebagian transaksi sudah diajukan, diverifikasi masuk kas, atau bukan milik kelompok ini."
    );
  }

  const nominalSistem =
    eligibleSiar.reduce((acc, tx) => acc + tx.nominal, 0) +
    eligibleDana.reduce((acc, tx) => acc + tx.nominal, 0);
  if (nominalSistem <= 0) {
    throw new Error("INVALID_NOMINAL: Total nominal pengajuan setoran harus > Rp 0.");
  }

  const jenisPendanaan: JenisPendanaanSetoran =
    input.jenisPendanaan ||
    (eligibleDana.length > 0 && eligibleSiar.length > 0
      ? "CAMPURAN"
      : eligibleDana.length > 0
      ? "DANA_PPG"
      : "SIAR_SIAR");

  const jStore = getJamaahStore();
  const klp = jStore.kelompoks.find((k) => k.id === input.kelompokId);
  const desaId = klp?.desaId || eligibleSiar[0]?.desaId || eligibleDana[0]?.desaId || "";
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
    jenisPendanaan,
    kelompokId: input.kelompokId,
    desaId,
    periodeId: input.periodeId || eligibleSiar[0]?.periodeId || null,
    danaPeriodeId: input.danaPeriodeId || eligibleDana[0]?.danaPeriodeId || null,
    mtUsername: actor.username,
    tanggalPengajuan: tgl,
    jumlahTransaksi: eligibleSiar.length + eligibleDana.length,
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
  if (uniqueSiarIds.length > 0) {
    store.siarTransactions = store.siarTransactions.map((tx) =>
      uniqueSiarIds.includes(tx.id)
        ? {
            ...tx,
            depositStatus: "DIAJUKAN_SETORAN",
            setoranId: setoran.id,
            updatedBy: actor.username,
            updatedAt: nowIso(),
          }
        : tx
    );
  }
  if (uniqueDanaIds.length > 0) {
    store.danaPpgTransactions = store.danaPpgTransactions.map((tx) =>
      uniqueDanaIds.includes(tx.id)
        ? {
            ...tx,
            depositStatus: "DIAJUKAN_SETORAN",
            setoranId: setoran.id,
            updatedBy: actor.username,
            updatedAt: nowIso(),
          }
        : tx
    );
  }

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

  const isDanaPpgOnly = target.jenisPendanaan === "DANA_PPG";
  const kasTx: KasPpgTransactionRecord = {
    id: kasId,
    kodeTransaksi: kodeKas,
    idempotencyKey: `kas-from-setoran:${target.id}`,
    kelompokId: target.kelompokId,
    desaId: target.desaId,
    tipe: "PEMASUKAN",
    kategori: isDanaPpgOnly ? "Pemasukan Dana PPG" : "Pemasukan Siar-Siar",
    nominal: nominalFisik,
    tanggalTransaksi: todayIso,
    periodeId: target.periodeId || null,
    setoranId: target.id,
    sumberModul: isDanaPpgOnly ? "DANA_PPG" : "SIAR_SIAR",
    mtUsername: target.mtUsername,
    bendaharaUsername: actor.username,
    uraian: `Penyetoran ${isDanaPpgOnly ? "Dana PPG" : "Siar-Siar"} ${target.kodeSetoran} (MT: ${target.mtUsername}, ${target.jumlahTransaksi} transaksi)${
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
  store.danaPpgTransactions = store.danaPpgTransactions.map((tx) =>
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
  reason: string,
  targetStatus: "DITOLAK" | "PERLU_KOREKSI" = "DITOLAK"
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
    status: isSubmitterCancel ? "DIBATALKAN" : targetStatus,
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
  store.danaPpgTransactions = store.danaPpgTransactions.map((tx) =>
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
      store.danaPpgTransactions = store.danaPpgTransactions.map((tx) =>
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
  danaPpgPeriods: DanaPpgPeriod[];
  scopedHouseholds: HouseholdEnriched[];
  scopedJamaah: ScopedJamaahItem[];
  scopedKunjungan: SiarKunjunganRecord[];
  scopedSiarTransactions: SiarTransactionRecord[];
  scopedSiarAllocations: SiarAllocationRecord[];
  scopedDanaPpgKunjungan: DanaPpgKunjunganRecord[];
  scopedDanaPpgTransactions: DanaPpgTransactionRecord[];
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
  const scopedHouseholds = getScopedHouseholds(store, actor, {
    desaId: filter.desaId,
    kelompokId: filter.kelompokId,
  });

  const matchesGeoAndPeriod = (
    item: {
      kelompokId: string;
      desaId: string;
      periodeId?: string | null;
      tanggalTransaksi?: string;
      mtUsername?: string | null;
      depositStatus?: string;
    },
    skipPeriodeFilter = false
  ) => {
    if (!canActorViewKelompok(actor, item.kelompokId, item.desaId)) return false;
    if (filter.desaId && filter.desaId !== "ALL" && item.desaId !== filter.desaId) return false;
    if (filter.kelompokId && filter.kelompokId !== "ALL" && item.kelompokId !== filter.kelompokId) {
      return false;
    }
    if (!skipPeriodeFilter && filter.periodeId && filter.periodeId !== "ALL" && item.periodeId !== filter.periodeId) {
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

  // Include receipts either directly on periodeId OR carrying an allocation in periodeId
  const receiptIdsInPeriode = new Set<string>();
  if (filter.periodeId && filter.periodeId !== "ALL") {
    for (const alloc of store.siarAllocations) {
      if (alloc.periodeId === filter.periodeId) receiptIdsInPeriode.add(alloc.receiptId);
    }
  }

  const scopedSiarTransactions = store.siarTransactions.filter((tx) => {
    if (tx.statusRecord !== "ACTIVE") return false;
    const matchesNoPeriod = matchesGeoAndPeriod(
      {
        kelompokId: tx.kelompokId,
        desaId: tx.desaId,
        periodeId: tx.periodeId,
        tanggalTransaksi: tx.tanggalTransaksi,
        mtUsername: tx.mtUsername,
        depositStatus: tx.depositStatus,
      },
      true
    );
    if (!matchesNoPeriod) return false;
    if (filter.periodeId && filter.periodeId !== "ALL") {
      return tx.periodeId === filter.periodeId || receiptIdsInPeriode.has(tx.id);
    }
    return true;
  });

  const scopedReceiptMap = new Map(scopedSiarTransactions.map((t) => [t.id, t]));
  const scopedSiarAllocations = store.siarAllocations.filter((a) => {
    const parent = scopedReceiptMap.get(a.receiptId);
    if (!parent || parent.statusRecord !== "ACTIVE") return false;
    if (filter.periodeId && filter.periodeId !== "ALL" && a.periodeId !== filter.periodeId) {
      return false;
    }
    return matchesGeoAndPeriod({
      kelompokId: a.kelompokId,
      desaId: a.desaId,
      periodeId: a.periodeId,
      tanggalTransaksi: parent.tanggalTransaksi,
      mtUsername: parent.mtUsername,
      depositStatus: parent.depositStatus,
    });
  });

  const scopedDanaPpgKunjungan = store.danaPpgKunjungan.filter((k) => {
    if (!canActorViewKelompok(actor, k.kelompokId, k.desaId)) return false;
    if (filter.desaId && filter.desaId !== "ALL" && k.desaId !== filter.desaId) return false;
    if (filter.kelompokId && filter.kelompokId !== "ALL" && k.kelompokId !== filter.kelompokId) return false;
    if (filter.danaPeriodeId && filter.danaPeriodeId !== "ALL" && k.danaPeriodeId !== filter.danaPeriodeId) {
      return false;
    }
    if (filter.mtUsername && filter.mtUsername !== "ALL" && k.mtUsername !== filter.mtUsername) return false;
    return true;
  });

  const scopedDanaPpgTransactions = store.danaPpgTransactions.filter((tx) => {
    if (tx.statusRecord !== "ACTIVE") return false;
    if (!canActorViewKelompok(actor, tx.kelompokId, tx.desaId)) return false;
    if (filter.desaId && filter.desaId !== "ALL" && tx.desaId !== filter.desaId) return false;
    if (filter.kelompokId && filter.kelompokId !== "ALL" && tx.kelompokId !== filter.kelompokId) return false;
    if (filter.danaPeriodeId && filter.danaPeriodeId !== "ALL" && tx.danaPeriodeId !== filter.danaPeriodeId) {
      return false;
    }
    if (filter.mtUsername && filter.mtUsername !== "ALL" && tx.mtUsername !== filter.mtUsername) return false;
    if (filter.depositStatus && filter.depositStatus !== "ALL" && tx.depositStatus !== filter.depositStatus) {
      return false;
    }
    return true;
  });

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
  const activeHhIds = new Set(scopedHouseholds.map((h) => h.id));
  const visitedUnitIds = new Set<string>();
  const contributorUnitIds = new Set<string>();
  const unitTxCount = new Map<string, number>();

  for (const k of scopedKunjungan) {
    if (k.statusKunjungan === "BELUM_DIKUNJUNGI") continue;
    if (k.householdId && activeHhIds.has(k.householdId)) {
      visitedUnitIds.add(k.householdId);
    } else if (k.generusId && activeJamaahIds.has(k.generusId)) {
      visitedUnitIds.add(k.generusId);
    }
  }
  for (const tx of scopedSiarTransactions) {
    const unitKey = tx.householdId || tx.generusId || tx.id;
    if (tx.householdId && activeHhIds.has(tx.householdId)) {
      visitedUnitIds.add(tx.householdId);
    } else if (tx.generusId && activeJamaahIds.has(tx.generusId)) {
      visitedUnitIds.add(tx.generusId);
    }
    contributorUnitIds.add(unitKey);
    unitTxCount.set(unitKey, (unitTxCount.get(unitKey) || 0) + 1);
  }
  const jumlahKkMultiTransaksi = Array.from(unitTxCount.values()).filter((c) => c >= 2).length;

  let totalPenerimaanSiar = 0;
  let totalDanaDipegangMt = 0;
  let totalDanaSudahDisetorkanMenunggu = 0;
  let totalDanaMasukKasPpg = 0;

  if (filter.periodeId && filter.periodeId !== "ALL") {
    // When filtered to a specific week, reflect allocated amounts without duplicating receipts
    const receiptWithAlloc = new Set(scopedSiarAllocations.map((a) => a.receiptId));
    for (const a of scopedSiarAllocations) {
      const parent = scopedReceiptMap.get(a.receiptId);
      if (!parent) continue;
      totalPenerimaanSiar += a.nominalAlokasi;
      if (parent.depositStatus === "TERKUMPUL_MT") totalDanaDipegangMt += a.nominalAlokasi;
      else if (parent.depositStatus === "DIAJUKAN_SETORAN") totalDanaSudahDisetorkanMenunggu += a.nominalAlokasi;
      else if (parent.depositStatus === "DITERIMA_KAS") totalDanaMasukKasPpg += a.nominalAlokasi;
    }
    for (const tx of scopedSiarTransactions) {
      if (receiptWithAlloc.has(tx.id)) continue;
      totalPenerimaanSiar += tx.nominal;
      if (tx.depositStatus === "TERKUMPUL_MT") totalDanaDipegangMt += tx.nominal;
      else if (tx.depositStatus === "DIAJUKAN_SETORAN") totalDanaSudahDisetorkanMenunggu += tx.nominal;
      else if (tx.depositStatus === "DITERIMA_KAS") totalDanaMasukKasPpg += tx.nominal;
    }
  } else {
    for (const tx of scopedSiarTransactions) {
      totalPenerimaanSiar += tx.nominal;
      if (tx.depositStatus === "TERKUMPUL_MT") totalDanaDipegangMt += tx.nominal;
      else if (tx.depositStatus === "DIAJUKAN_SETORAN") totalDanaSudahDisetorkanMenunggu += tx.nominal;
      else if (tx.depositStatus === "DITERIMA_KAS") totalDanaMasukKasPpg += tx.nominal;
    }
  }

  let danaPpgTotalPenerimaan = 0;
  const danaVisitedHh = new Set<string>();
  const danaGiverHh = new Set<string>();
  const danaNonGiverHh = new Set<string>();
  for (const dk of scopedDanaPpgKunjungan) {
    if (dk.statusKunjungan !== "BELUM_DIKUNJUNGI") danaVisitedHh.add(dk.householdId);
    if (dk.statusKunjungan === "DIKUNJUNGI_MEMBERI") danaGiverHh.add(dk.householdId);
    if (dk.statusKunjungan === "DIKUNJUNGI_TIDAK_MEMBERI") danaNonGiverHh.add(dk.householdId);
  }
  for (const dtx of scopedDanaPpgTransactions) {
    danaPpgTotalPenerimaan += dtx.nominal;
    danaVisitedHh.add(dtx.householdId);
    danaGiverHh.add(dtx.householdId);
    if (dtx.depositStatus === "TERKUMPUL_MT") totalDanaDipegangMt += dtx.nominal;
    else if (dtx.depositStatus === "DIAJUKAN_SETORAN") totalDanaSudahDisetorkanMenunggu += dtx.nominal;
    else if (dtx.depositStatus === "DITERIMA_KAS") totalDanaMasukKasPpg += dtx.nominal;
  }

  // Official Kas PPG balance strictly uses verified rows (`status === 'TERVERIFIKASI'`)
  let kasTotalPemasukanResmi = 0;
  let kasTotalPengeluaranResmi = 0;
  for (const kas of scopedKasTransactions) {
    if (kas.status !== "TERVERIFIKASI") continue;
    if (kas.tipe === "PEMASUKAN") kasTotalPemasukanResmi += kas.nominal;
    else if (kas.tipe === "PENGELUARAN") kasTotalPengeluaranResmi += kas.nominal;
  }

  const unitDenominator =
    scopedHouseholds.length > 0 ? scopedHouseholds.length : scopedJamaah.length;

  void jStore;

  return {
    periods: store.periods,
    danaPpgPeriods: store.danaPpgPeriods,
    scopedHouseholds,
    scopedJamaah,
    scopedKunjungan,
    scopedSiarTransactions,
    scopedSiarAllocations,
    scopedDanaPpgKunjungan,
    scopedDanaPpgTransactions,
    scopedSetorans,
    scopedKasTransactions,
    indicators: {
      totalJamaahKelompok: scopedJamaah.length,
      totalKkKelompok: scopedHouseholds.length,
      jumlahSudahDikunjungi: visitedUnitIds.size,
      jumlahBelumDikunjungi: Math.max(0, unitDenominator - visitedUnitIds.size),
      jumlahMemberiSiar: contributorUnitIds.size,
      jumlahKkMultiTransaksi,
      totalPenerimaanSiar,
      totalDanaDipegangMt,
      totalDanaSudahDisetorkanMenunggu,
      totalDanaMasukKasPpg,
      danaPpgTotalPenerimaan,
      danaPpgKkSudahDikunjungi: danaVisitedHh.size,
      danaPpgKkBelumDikunjungi: Math.max(0, scopedHouseholds.length - danaVisitedHh.size),
      danaPpgKkMemberi: danaGiverHh.size,
      danaPpgKkTidakMemberi: danaNonGiverHh.size,
      kasTotalPemasukanResmi,
      kasTotalPengeluaranResmi,
      kasSaldoResmi: kasTotalPemasukanResmi - kasTotalPengeluaranResmi,
    },
  };
}

export type SiarReportType =
  | "PER_KK"
  | "PER_JAMAAH"
  | "PER_MT"
  | "PER_KELOMPOK"
  | "PER_DESA"
  | "MINGGUAN"
  | "BULANAN"
  | "RIWAYAT_PENYETORAN"
  | "INTEGRASI_KAS_PPG"
  | "DANA_PPG_PER_KK"
  | "DANA_PPG_PER_PERIODE";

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

  if (reportType === "PER_KK") {
    const byHh = new Map<
      string,
      { key: string; hhId?: string | null; genId?: string | null; count: number; total: number; terkumpul: number; diajukan: number; masukKas: number; lastDate: string }
    >();
    for (const tx of snap.scopedSiarTransactions) {
      const key = tx.householdId || tx.generusId || tx.id;
      const cur = byHh.get(key) || {
        key,
        hhId: tx.householdId,
        genId: tx.generusId,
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
      byHh.set(key, cur);
    }

    const rows = Array.from(byHh.values())
      .sort((a, b) => b.total - a.total)
      .map((item, idx) => {
        const hhSummary = item.hhId ? resolveHouseholdSummary(store, item.hhId) : null;
        const genLive = item.genId ? resolveLiveJamaahIdentity(item.genId) : null;
        const desaDisp = hhSummary
          ? formatDesaDisplayName(desaMap.get(hhSummary.desaId)?.nama || "-")
          : genLive?.namaDesaDisplay || "-";
        const klpDisp = hhSummary
          ? formatKelompokDisplayName(klpMap.get(hhSummary.kelompokId)?.namaKelompok || hhSummary.kelompokId)
          : genLive?.namaKelompokDisplay || "-";
        return [
          idx + 1,
          hhSummary ? hhSummary.kodeKk : genLive?.nisInternal || "-",
          hhSummary ? hhSummary.namaKepalaLive : genLive?.namaLengkap || item.key,
          hhSummary ? `${hhSummary.memberCount} jiwa` : "1 (Legacy)",
          desaDisp,
          klpDisp,
          item.count,
          item.total,
          item.terkumpul,
          item.diajukan,
          item.masukKas,
          formatDateDDMMYYYY(item.lastDate),
        ];
      });

    return {
      type: "PER_KK",
      title: "Rekap Siar-Siar Per Kartu Keluarga (KK)",
      headers: [
        "No",
        "Kode KK",
        "Kepala Keluarga",
        "Jml Anggota",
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

  if (reportType === "DANA_PPG_PER_KK") {
    const byHh = new Map<
      string,
      { hhId: string; count: number; total: number; terkumpul: number; diajukan: number; masukKas: number; lastDate: string }
    >();
    for (const tx of snap.scopedDanaPpgTransactions) {
      const cur = byHh.get(tx.householdId) || {
        hhId: tx.householdId,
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
      byHh.set(tx.householdId, cur);
    }

    const rows = snap.scopedHouseholds.map((hh, idx) => {
      const agg = byHh.get(hh.id);
      const visit = snap.scopedDanaPpgKunjungan.find((k) => k.householdId === hh.id);
      return [
        idx + 1,
        hh.kodeKk,
        hh.namaKepalaLive,
        hh.memberCount,
        formatDesaDisplayName(desaMap.get(hh.desaId)?.nama || "-"),
        formatKelompokDisplayName(klpMap.get(hh.kelompokId)?.namaKelompok || hh.kelompokId),
        visit?.statusKunjungan || "BELUM_DIKUNJUNGI",
        agg?.count || 0,
        agg?.total || 0,
        agg?.terkumpul || 0,
        agg?.diajukan || 0,
        agg?.masukKas || 0,
      ];
    });

    return {
      type: "DANA_PPG_PER_KK",
      title: "Rekap Dana PPG Bulanan Per KK (Sukarela)",
      headers: [
        "No",
        "Kode KK",
        "Kepala Keluarga",
        "Anggota",
        "Desa",
        "Kelompok",
        "Status Kunjungan",
        "Jml Pemberian",
        "Total Sodakoh (Rp)",
        "Dipegang MT (Rp)",
        "Diajukan Setoran (Rp)",
        "Masuk Kas PPG (Rp)",
      ],
      rows,
    };
  }

  if (reportType === "DANA_PPG_PER_PERIODE") {
    const byPer = new Map<string, { count: number; total: number; dipegang: number; diajukan: number; masukKas: number }>();
    for (const tx of snap.scopedDanaPpgTransactions) {
      const cur = byPer.get(tx.danaPeriodeId) || { count: 0, total: 0, dipegang: 0, diajukan: 0, masukKas: 0 };
      cur.count += 1;
      cur.total += tx.nominal;
      if (tx.depositStatus === "TERKUMPUL_MT") cur.dipegang += tx.nominal;
      else if (tx.depositStatus === "DIAJUKAN_SETORAN") cur.diajukan += tx.nominal;
      else if (tx.depositStatus === "DITERIMA_KAS") cur.masukKas += tx.nominal;
      byPer.set(tx.danaPeriodeId, cur);
    }

    const rows = store.danaPpgPeriods.map((p, idx) => {
      const agg = byPer.get(p.id) || { count: 0, total: 0, dipegang: 0, diajukan: 0, masukKas: 0 };
      return [
        idx + 1,
        p.kodePeriode,
        p.namaPeriode,
        formatDateDDMMYYYY(p.tanggalMulai),
        formatDateDDMMYYYY(p.deadline),
        p.status,
        agg.count,
        agg.total,
        agg.dipegang,
        agg.diajukan,
        agg.masukKas,
      ];
    });

    return {
      type: "DANA_PPG_PER_PERIODE",
      title: "Rekap Dana PPG Bulanan Per Periode",
      headers: [
        "No",
        "Kode Periode",
        "Nama Periode",
        "Tanggal Mulai",
        "Batas Pengumpulan",
        "Status",
        "Jml Transaksi",
        "Total Sodakoh (Rp)",
        "Dipegang MT (Rp)",
        "Diajukan Setoran (Rp)",
        "Masuk Kas PPG (Rp)",
      ],
      rows,
    };
  }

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
      const unitId = tx.generusId || tx.householdId || tx.id;
      const cur = byJamaah.get(unitId) || {
        generusId: unitId,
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
      byJamaah.set(unitId, cur);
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
    const receiptMap = new Map(snap.scopedSiarTransactions.map((t) => [t.id, t]));
    const receiptWithAlloc = new Set(snap.scopedSiarAllocations.map((a) => a.receiptId));

    // Use Allocation records so multi-week receipts distribute accurately without duplicating receipts
    for (const a of snap.scopedSiarAllocations) {
      const parent = receiptMap.get(a.receiptId);
      if (!parent) continue;
      const cur = byPer.get(a.periodeId) || {
        txCount: 0,
        total: 0,
        dipegang: 0,
        diajukan: 0,
        masukKas: 0,
      };
      cur.txCount += 1;
      cur.total += a.nominalAlokasi;
      if (parent.depositStatus === "TERKUMPUL_MT") cur.dipegang += a.nominalAlokasi;
      else if (parent.depositStatus === "DIAJUKAN_SETORAN") cur.diajukan += a.nominalAlokasi;
      else if (parent.depositStatus === "DITERIMA_KAS") cur.masukKas += a.nominalAlokasi;
      byPer.set(a.periodeId, cur);
    }

    for (const tx of snap.scopedSiarTransactions) {
      if (receiptWithAlloc.has(tx.id)) continue;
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
