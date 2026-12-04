// ============================================================================
// BROWSER API CLIENT: /api/pendanaan-sync
// Uses cached snapshot fetching (15s TTL) + strict invalidation after writes
// ============================================================================

import {
  addMemberToHouseholdInStore,
  changeHouseholdHeadInStore,
  createHouseholdInStore,
  createManualKasTransactionInStore,
  createSetoranInStore,
  getPendanaanStore,
  mergeRemotePendanaanStore,
  migrateLegacyIndividualSiarToKkInStore,
  moveOrRemoveHouseholdMemberInStore,
  recordBatchSiarInStore,
  recordDanaPpgReceiptInStore,
  recordIndividualSiarInStore,
  recordSiarReceiptWithAllocationsInStore,
  rejectSetoranInStore,
  resolvePendanaanActor,
  reverseKasTransactionInStore,
  reverseSiarTransactionInStore,
  savePendanaanStore,
  upsertDanaPpgKunjunganInStore,
  upsertDanaPpgMonthlyInStore,
  upsertDanaPpgPeriodInStore,
  upsertVisitStatusInStore,
  verifySetoranToKasInStore,
} from "./pendanaanService";
import type {
  BatchSiarRowInput,
  DanaPpgMonthlyMap,
  DanaPpgVisitStatus,
  HouseholdMemberRelation,
  JenisPendanaanSetoran,
  KasPpgTransactionType,
  PendanaanActorContext,
  PendanaanIntegratedStore,
  VisitStatus,
} from "./types";

export interface PendanaanSyncResponse<T = unknown> {
  ok: boolean;
  persistedToSupabase?: boolean;
  sqlMigrationRequired?: boolean;
  httpStatus?: number;
  result?: T;
  warning?: string;
  error?: string;
}

const SNAPSHOT_TTL_MS = 15_000;
let lastFetchedAtMs = 0;
let lastUsername = "";
let lastResponse: PendanaanSyncResponse<PendanaanIntegratedStore> | null = null;
let inFlightPromise: Promise<PendanaanSyncResponse<PendanaanIntegratedStore>> | null = null;

export function invalidateClientPendanaanCache(): void {
  lastFetchedAtMs = 0;
  lastResponse = null;
}

export function getBrowserPendanaanActor(userRole?: string): PendanaanActorContext {
  if (typeof window === "undefined") {
    return resolvePendanaanActor("viewer", userRole || "Viewer", "Semua");
  }
  const username = localStorage.getItem("sim_tpq_logged_user") || "";
  const storedRole = userRole || localStorage.getItem("sim_tpq_logged_role") || "Viewer";
  const scope = localStorage.getItem("sim_tpq_active_scope") || "Semua";
  return resolvePendanaanActor(username || "viewer", storedRole, scope);
}

export async function fetchPendanaanSnapshot(options?: {
  force?: boolean;
}): Promise<PendanaanSyncResponse<PendanaanIntegratedStore>> {
  if (typeof window === "undefined") {
    return { ok: true, result: getPendanaanStore(), persistedToSupabase: false };
  }

  const username = localStorage.getItem("sim_tpq_logged_user") || "";
  if (!username) {
    return {
      ok: false,
      persistedToSupabase: false,
      error: "Belum login — mode pratinjau publik.",
    };
  }

  const now = Date.now();
  if (
    !options?.force &&
    lastResponse &&
    lastUsername === username &&
    now - lastFetchedAtMs < SNAPSHOT_TTL_MS
  ) {
    return lastResponse;
  }

  if (inFlightPromise && lastUsername === username && !options?.force) {
    return inFlightPromise;
  }

  lastUsername = username;
  inFlightPromise = (async () => {
    try {
      const res = await fetch(`/api/pendanaan-sync?username=${encodeURIComponent(username)}`, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      const json = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        store?: Partial<PendanaanIntegratedStore>;
        persistedToSupabase?: boolean;
        sqlMigrationRequired?: boolean;
        warning?: string;
        error?: string;
      };
      if (!res.ok || !json.success) {
        return {
          ok: false,
          httpStatus: res.status,
          persistedToSupabase: false,
          result: getPendanaanStore(),
          error: json.error || `HTTP ${res.status}`,
        };
      }
      const merged = json.store ? mergeRemotePendanaanStore(json.store) : getPendanaanStore();
      const out: PendanaanSyncResponse<PendanaanIntegratedStore> = {
        ok: true,
        httpStatus: res.status,
        persistedToSupabase: Boolean(json.persistedToSupabase),
        sqlMigrationRequired: Boolean(json.sqlMigrationRequired),
        warning: json.warning,
        result: merged,
      };
      lastFetchedAtMs = Date.now();
      lastResponse = out;
      return out;
    } catch (err) {
      return {
        ok: false,
        persistedToSupabase: false,
        result: getPendanaanStore(),
        error: err instanceof Error ? err.message : "Koneksi server terganggu",
      };
    } finally {
      inFlightPromise = null;
    }
  })();

  return inFlightPromise;
}

async function postPendanaanAction<T = unknown>(
  payload: Record<string, unknown>,
  localFallbackFn?: (store: PendanaanIntegratedStore, actor: PendanaanActorContext) => T
): Promise<PendanaanSyncResponse<T>> {
  const actor = getBrowserPendanaanActor();
  const username = typeof window !== "undefined" ? localStorage.getItem("sim_tpq_logged_user") || "" : "";

  try {
    const res = await fetch("/api/pendanaan-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, username }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      result?: T;
      store?: Partial<PendanaanIntegratedStore>;
      persistedToSupabase?: boolean;
      sqlMigrationRequired?: boolean;
      warning?: string;
      error?: string;
    };

    if (!res.ok || !json.success) {
      return {
        ok: false,
        httpStatus: res.status,
        persistedToSupabase: false,
        sqlMigrationRequired: Boolean(json.sqlMigrationRequired),
        error: json.error || `Gagal sinkronisasi (HTTP ${res.status})`,
      };
    }

    if (json.store) {
      mergeRemotePendanaanStore(json.store);
    } else if (localFallbackFn) {
      const store = getPendanaanStore();
      localFallbackFn(store, actor);
      savePendanaanStore(store);
    }
    invalidateClientPendanaanCache();

    return {
      ok: true,
      httpStatus: res.status,
      persistedToSupabase: Boolean(json.persistedToSupabase),
      sqlMigrationRequired: Boolean(json.sqlMigrationRequired),
      warning: json.warning,
      result: json.result,
    };
  } catch (err) {
    return {
      ok: false,
      persistedToSupabase: false,
      error: err instanceof Error ? err.message : "Koneksi ke server gagal.",
    };
  }
}

export const clientSaveVisitStatus = (input: {
  householdId?: string;
  generusId?: string;
  periodeId: string;
  statusKunjungan: VisitStatus;
  tanggalKunjungan?: string;
  catatan?: string;
}) =>
  postPendanaanAction(
    { action: "SAVE_VISIT_STATUS", ...input },
    (store, actor) => upsertVisitStatusInStore(store, actor, input)
  );

export const clientRecordIndividualSiar = (input: {
  householdId?: string;
  generusId?: string;
  periodeId: string;
  nominal: number;
  tanggalTransaksi?: string;
  keterangan?: string;
  isSusulan?: boolean;
  alasanSusulan?: string;
  idempotencyKey: string;
  allowMultipleInPeriod?: boolean;
  allocations?: Array<{ periodeId: string; nominalAlokasi: number; catatan?: string }>;
}) =>
  postPendanaanAction(
    { action: "RECORD_SIAR_INDIVIDUAL", ...input },
    (store, actor) => recordIndividualSiarInStore(store, actor, input)
  );

export const clientRecordSiarReceiptWithAllocations = (input: {
  householdId: string;
  nominal: number;
  tanggalTransaksi?: string;
  keterangan?: string;
  idempotencyKey: string;
  allocations: Array<{ periodeId: string; nominalAlokasi: number; catatan?: string }>;
}) =>
  postPendanaanAction(
    { action: "RECORD_SIAR_RECEIPT_ALLOCATIONS", ...input },
    (store, actor) => recordSiarReceiptWithAllocationsInStore(store, actor, input)
  );

export const clientCreateHousehold = (input: {
  kelompokId: string;
  kepalaKeluargaId: string;
  alamat?: string;
  catatan?: string;
  members?: Array<{ generusId: string; hubungan?: HouseholdMemberRelation }>;
  reason?: string;
}) =>
  postPendanaanAction(
    { action: "CREATE_HOUSEHOLD", ...input },
    (store, actor) => createHouseholdInStore(store, actor, input)
  );

export const clientAddHouseholdMember = (input: {
  householdId: string;
  generusId: string;
  hubungan?: HouseholdMemberRelation;
  reason?: string;
}) =>
  postPendanaanAction(
    { action: "ADD_HOUSEHOLD_MEMBER", ...input },
    (store, actor) => addMemberToHouseholdInStore(store, actor, input)
  );

export const clientMoveRemoveHouseholdMember = (input: {
  sourceHouseholdId: string;
  targetHouseholdId?: string | null;
  generusId: string;
  hubunganDiTarget?: HouseholdMemberRelation;
  reason: string;
}) =>
  postPendanaanAction(
    { action: "MOVE_REMOVE_HOUSEHOLD_MEMBER", ...input },
    (store, actor) => moveOrRemoveHouseholdMemberInStore(store, actor, input)
  );

export const clientChangeHouseholdHead = (input: {
  householdId: string;
  newHeadGenerusId: string;
  reason: string;
}) =>
  postPendanaanAction(
    { action: "CHANGE_HOUSEHOLD_HEAD", ...input },
    (store, actor) => changeHouseholdHeadInStore(store, actor, input)
  );

export const clientMigrateLegacySiarToKk = () =>
  postPendanaanAction(
    { action: "MIGRATE_LEGACY_SIAR_TO_KK" },
    (store, actor) => migrateLegacyIndividualSiarToKkInStore(store, actor)
  );

export const clientUpsertDanaPpgPeriod = (input: {
  id?: string;
  namaPeriode: string;
  bulan: number;
  tahun: number;
  tanggalMulai: string;
  deadline: string;
  status?: "AKTIF" | "DITUTUP";
  keterangan?: string;
}) =>
  postPendanaanAction(
    { action: "UPSERT_DANA_PPG_PERIOD", ...input },
    (store, actor) => upsertDanaPpgPeriodInStore(store, actor, input)
  );

export const clientSaveDanaPpgKunjungan = (input: {
  danaPeriodeId: string;
  householdId: string;
  statusKunjungan: DanaPpgVisitStatus;
  tanggalKunjungan?: string;
  catatan?: string;
}) =>
  postPendanaanAction(
    { action: "SAVE_DANA_PPG_KUNJUNGAN", ...input },
    (store, actor) => upsertDanaPpgKunjunganInStore(store, actor, input)
  );

export const clientRecordDanaPpgReceipt = (input: {
  danaPeriodeId: string;
  householdId: string;
  nominal: number;
  tanggalTransaksi?: string;
  keterangan?: string;
  idempotencyKey: string;
}) =>
  postPendanaanAction(
    { action: "RECORD_DANA_PPG_RECEIPT", ...input },
    (store, actor) => recordDanaPpgReceiptInStore(store, actor, input)
  );

export const clientRecordBatchSiar = (input: {
  periodeId: string;
  rows: BatchSiarRowInput[];
}) =>
  postPendanaanAction(
    { action: "RECORD_SIAR_BATCH", ...input },
    (store, actor) => recordBatchSiarInStore(store, actor, input.periodeId, input.rows)
  );

export const clientCreateSetoran = (input: {
  kelompokId: string;
  periodeId?: string | null;
  danaPeriodeId?: string | null;
  jenisPendanaan?: JenisPendanaanSetoran;
  transactionIds?: string[];
  danaTransactionIds?: string[];
  catatanMt?: string;
  tanggalPengajuan?: string;
  idempotencyKey: string;
}) =>
  postPendanaanAction(
    { action: "CREATE_SETORAN", ...input },
    (store, actor) => createSetoranInStore(store, actor, input)
  );

export const clientVerifySetoran = (input: {
  setoranId: string;
  nominalFisik?: number;
  alasanSelisih?: string;
  catatanBendahara?: string;
}) =>
  postPendanaanAction(
    { action: "VERIFY_SETORAN", ...input },
    (store, actor) => verifySetoranToKasInStore(store, actor, input)
  );

export const clientRejectSetoran = (input: {
  setoranId: string;
  reason: string;
  targetStatus?: "DITOLAK" | "PERLU_KOREKSI";
}) =>
  postPendanaanAction(
    { action: "REJECT_SETORAN", ...input },
    (store, actor) =>
      rejectSetoranInStore(store, actor, input.setoranId, input.reason, input.targetStatus)
  );

export const clientCreateKasTransaction = (input: {
  kelompokId: string;
  tipe: KasPpgTransactionType;
  kategori: "Pemasukan lainnya" | "Pengeluaran kelompok";
  nominal: number;
  tanggalTransaksi?: string;
  uraian: string;
  metode?: string;
  idempotencyKey: string;
}) =>
  postPendanaanAction(
    { action: "CREATE_KAS_TRANSACTION", ...input },
    (store, actor) => createManualKasTransactionInStore(store, actor, input)
  );

export const clientReverseFinance = (input: {
  targetType: "KAS_PPG" | "SIAR_TX";
  targetId: string;
  reason: string;
}) =>
  postPendanaanAction(
    { action: "REVERSE_FINANCE", ...input },
    (store, actor) =>
      input.targetType === "KAS_PPG"
        ? reverseKasTransactionInStore(store, actor, input.targetId, input.reason)
        : reverseSiarTransactionInStore(store, actor, input.targetId, input.reason)
  );

export const clientSaveDanaPpg = (input: {
  kelompokId: string;
  tahun: number;
  bulanan: DanaPpgMonthlyMap;
}) =>
  postPendanaanAction(
    { action: "SAVE_DANA_PPG", ...input },
    (store, actor) => upsertDanaPpgMonthlyInStore(store, actor, input)
  );
