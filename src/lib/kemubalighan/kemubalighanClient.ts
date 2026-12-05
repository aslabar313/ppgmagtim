// ============================================================================
// BROWSER API CLIENT: /api/kemubalighan-sync
// Cached snapshot fetching (15s TTL) + strict cache invalidation after writes
// ============================================================================

import {
  activateMtPlacementFromNeedInStore,
  assignCalonMtNeedInStore,
  createMtApplicationInStore,
  createMtAssignmentInStore,
  createOrUpdateMsAssignmentInStore,
  decideMtApplicationInStore,
  getKemubalighanStore,
  mergeRemoteKemubalighanStore,
  registerOrUpdateMubalighProfileInStore,
  resolveKemubalighanActor,
  saveKemubalighanStore,
  scanAndEmitDeadlineAlertsInStore,
  transferOrExtendMtAssignmentInStore,
  updateKemubalighanConfigInStore,
  verifyPurnaMtAssignmentInStore,
} from "./kemubalighanService";
import {
  recordKemubalighanEvaluationInStore,
  upsertKemubalighanMonevPeriodInStore,
} from "./monevAndReportsEngine";
import type {
  EvaluationStatus,
  KemubalighanActorContext,
  KemubalighanMonevKategori,
  KemubalighanStore,
  MtApplicationStatus,
  MtAssignmentStatus,
} from "./types";

export interface KemubalighanSyncResponse<T = KemubalighanStore> {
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
let lastResponse: KemubalighanSyncResponse<KemubalighanStore> | null = null;
let inFlightPromise: Promise<KemubalighanSyncResponse<KemubalighanStore>> | null = null;

export function invalidateClientKemubalighanCache(): void {
  lastFetchedAtMs = 0;
  lastResponse = null;
}

export function getBrowserKemubalighanActor(userRole?: string): KemubalighanActorContext {
  if (typeof window === "undefined") {
    return resolveKemubalighanActor("viewer", userRole || "Viewer", "Semua");
  }
  const username = localStorage.getItem("sim_tpq_logged_user") || "";
  const storedRole = userRole || localStorage.getItem("sim_tpq_logged_role") || "Viewer";
  const scope = localStorage.getItem("sim_tpq_active_scope") || "Semua";
  return resolveKemubalighanActor(username || "viewer", storedRole, scope);
}

export async function fetchKemubalighanSnapshot(options?: {
  force?: boolean;
}): Promise<KemubalighanSyncResponse<KemubalighanStore>> {
  if (typeof window === "undefined") {
    return { ok: true, result: getKemubalighanStore(), persistedToSupabase: false };
  }

  const username = localStorage.getItem("sim_tpq_logged_user") || "";
  if (!username) {
    return {
      ok: false,
      persistedToSupabase: false,
      error: "Belum login.",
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
      const res = await fetch("/api/kemubalighan-sync", {
        method: "GET",
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const local = getKemubalighanStore();
        scanAndEmitDeadlineAlertsInStore(local);
        saveKemubalighanStore(local);
        return {
          ok: false,
          httpStatus: res.status,
          persistedToSupabase: false,
          result: local,
          error: data.error || "Gagal mengambil snapshot Kemubalighan.",
        };
      }
      const merged = data.store
        ? mergeRemoteKemubalighanStore(data.store)
        : getKemubalighanStore();
      scanAndEmitDeadlineAlertsInStore(merged);
      saveKemubalighanStore(merged);
      const out: KemubalighanSyncResponse<KemubalighanStore> = {
        ok: true,
        httpStatus: res.status,
        persistedToSupabase: Boolean(data.persistedToSupabase),
        sqlMigrationRequired: Boolean(data.sqlMigrationRequired),
        warning: data.warning,
        result: merged,
      };
      lastResponse = out;
      lastFetchedAtMs = Date.now();
      return out;
    } catch {
      const local = getKemubalighanStore();
      scanAndEmitDeadlineAlertsInStore(local);
      return {
        ok: false,
        persistedToSupabase: false,
        result: local,
        error: "Jaringan tidak tersedia; menggunakan cache lokal Kemubalighan.",
      };
    } finally {
      inFlightPromise = null;
    }
  })();

  return inFlightPromise;
}

async function postKemubalighanAction(
  payload: Record<string, unknown>,
  localMutator: (store: KemubalighanStore, actor: KemubalighanActorContext) => void
): Promise<KemubalighanSyncResponse<KemubalighanStore>> {
  const actor = getBrowserKemubalighanActor();
  const localStore = getKemubalighanStore();

  try {
    const res = await fetch("/api/kemubalighan-sync", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.success) {
      const merged = data.store
        ? mergeRemoteKemubalighanStore(data.store)
        : getKemubalighanStore();
      invalidateClientKemubalighanCache();
      return {
        ok: true,
        httpStatus: res.status,
        persistedToSupabase: Boolean(data.persistedToSupabase),
        sqlMigrationRequired: Boolean(data.sqlMigrationRequired),
        warning: data.warning,
        result: merged,
      };
    }
    if (res.status >= 400 && res.status < 500 && res.status !== 401) {
      return {
        ok: false,
        httpStatus: res.status,
        persistedToSupabase: false,
        error: data.error || "Permintaan ditolak oleh server.",
      };
    }
    // 401 or 5xx fallback for offline/local-session mode: execute domain check locally
    localMutator(localStore, actor);
    saveKemubalighanStore(localStore);
    invalidateClientKemubalighanCache();
    return {
      ok: true,
      httpStatus: res.status,
      persistedToSupabase: false,
      warning:
        "Perubahan disimpan ke penyimpanan lokal (pastikan sesi login server & tabel SQL Supabase aktif).",
      result: localStore,
    };
  } catch (err) {
    try {
      localMutator(localStore, actor);
      saveKemubalighanStore(localStore);
      invalidateClientKemubalighanCache();
      return {
        ok: true,
        persistedToSupabase: false,
        warning: "Mode offline: perubahan disimpan secara lokal.",
        result: localStore,
      };
    } catch (domErr) {
      return {
        ok: false,
        error:
          domErr instanceof Error
            ? domErr.message
            : err instanceof Error
            ? err.message
            : "Gagal menyimpan data Kemubalighan.",
      };
    }
  }
}

export const kemubalighanClient = {
  updateConfig: (input: {
    mtDurationMonths: number;
    requestWindowBeforeMonths?: number;
    reason: string;
  }) =>
    postKemubalighanAction({ action: "UPDATE_CONFIG", ...input }, (s, a) => {
      updateKemubalighanConfigInStore(s, a, input);
    }),

  upsertProfile: (input: {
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
    isActive?: boolean;
    reason?: string;
  }) =>
    postKemubalighanAction({ action: "UPSERT_PROFILE", ...input }, (s, a) => {
      registerOrUpdateMubalighProfileInStore(s, a, input);
    }),

  createMtAssignment: (input: {
    mubalighId: string;
    desaId?: string;
    kelompokId: string;
    tanggalMulai: string;
    durasiBulan?: number;
    isPerpanjangan?: boolean;
    previousAssignmentId?: string | null;
    sourceApplicationId?: string | null;
    catatan?: string;
    statusPenugasan?: MtAssignmentStatus;
  }) =>
    postKemubalighanAction({ action: "CREATE_MT_ASSIGNMENT", ...input }, (s, a) => {
      createMtAssignmentInStore(s, a, input);
    }),

  transferOrExtendMt: (input: {
    assignmentId: string;
    mode: "MOVE_KELOMPOK" | "EXTEND";
    targetKelompokId?: string;
    newStartDate?: string;
    reason: string;
  }) =>
    postKemubalighanAction({ action: "TRANSFER_OR_EXTEND_MT", ...input }, (s, a) => {
      transferOrExtendMtAssignmentInStore(s, a, input);
    }),

  verifyPurnaMt: (input: {
    assignmentId: string;
    tanggalPurnaAktual: string;
    reason: string;
    catatan?: string;
  }) =>
    postKemubalighanAction({ action: "VERIFY_PURNA_MT", ...input }, (s, a) => {
      verifyPurnaMtAssignmentInStore(s, a, input);
    }),

  upsertMsAssignment: (input: {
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
  }) =>
    postKemubalighanAction({ action: "UPSERT_MS_ASSIGNMENT", ...input }, (s, a) => {
      const resolvedName =
        input.namaLengkap ||
        (input.mubalighId
          ? s.profiles.find((p) => p.id === input.mubalighId)?.namaLengkap
          : "") ||
        "";
      createOrUpdateMsAssignmentInStore(s, a, {
        ...input,
        namaLengkap: resolvedName,
      });
    }),

  createMtApplication: (input: {
    kelompokId: string;
    referensiMtAssignmentId?: string | null;
    jumlahKebutuhan: number;
    alasanPermohonan: string;
    kriteriaKebutuhan?: string;
    catatanTambahan?: string;
    needsKriteria?: string[];
    status?: "DRAFT" | "DIAJUKAN";
    idempotencyKey?: string;
    bypassWindowByDaerahReason?: string;
  }) =>
    postKemubalighanAction({ action: "CREATE_MT_APPLICATION", ...input }, (s, a) => {
      createMtApplicationInStore(s, a, input);
    }),

  decideMtApplication: (input: {
    applicationId: string;
    decision: "DALAM_PEMERIKSAAN" | "PERLU_REVISI" | "DISETUJUI" | "DITOLAK" | "DIBATALKAN";
    note: string;
  }) =>
    postKemubalighanAction({ action: "DECIDE_MT_APPLICATION", ...input }, (s, a) => {
      decideMtApplicationInStore(s, a, input);
    }),

  assignCalonMt: (input: {
    applicationId: string;
    needId: string;
    calonMubalighId: string;
    catatan?: string;
  }) =>
    postKemubalighanAction({ action: "ASSIGN_CALON_MT", ...input }, (s, a) => {
      assignCalonMtNeedInStore(s, a, input);
    }),

  activateMtPlacement: (input: {
    applicationId: string;
    needId: string;
    tanggalMulai: string;
    mubalighId?: string;
    catatan?: string;
  }) =>
    postKemubalighanAction({ action: "ACTIVATE_MT_PLACEMENT", ...input }, (s, a) => {
      activateMtPlacementFromNeedInStore(s, a, input);
    }),

  upsertMonevPeriod: (input: {
    id?: string;
    bulan: number;
    tahun: number;
    namaPeriode?: string;
    tanggalMulai: string;
    tanggalSelesai: string;
    status?: "AKTIF" | "DITUTUP";
  }) =>
    postKemubalighanAction({ action: "UPSERT_MONEV_PERIOD", ...input }, (s, a) => {
      upsertKemubalighanMonevPeriodInStore(s, a, input);
    }),

  recordEvaluation: (input: {
    id?: string;
    idempotencyKey?: string;
    periodeId: string;
    kategori: KemubalighanMonevKategori;
    assignmentId: string;
    tanggalEvaluasi: string;
    indikatorScores: Record<string, number>;
    kendala?: string;
    tindakLanjut?: string;
    perluPerhatian?: boolean;
    perluTindakLanjut?: boolean;
    statusEvaluasi?: EvaluationStatus;
    lampiranUrls?: string[];
    legacyDailyReportId?: string | null;
  }) =>
    postKemubalighanAction({ action: "RECORD_EVALUATION", ...input }, (s, a) => {
      recordKemubalighanEvaluationInStore(s, a, input);
    }),

  markNotificationRead: (notificationId: string) =>
    postKemubalighanAction({ action: "MARK_NOTIFICATION_READ", notificationId }, (s, a) => {
      const notif = s.notifications.find((n) => n.id === notificationId);
      if (notif && !notif.readByUsernames.includes(a.username)) {
        notif.readByUsernames = [...notif.readByUsernames, a.username];
      }
    }),
};
