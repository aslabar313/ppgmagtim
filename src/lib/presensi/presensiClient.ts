// ============================================================================
// PRESENSI KEHADIRAN — BROWSER SYNC & OFFLINE-RESILIENT API CLIENT
// Tidak pernah mengklaim data tersimpan ke server ketika offline.
// Memakai idempotencyKey agar sinkronisasi ulang bebas duplikasi.
// ============================================================================

import { supabase } from "@/integrations/supabase/client";
import {
  getPendingSyncTransactions,
  getPresensiStore,
  markTransactionsFailed,
  markTransactionsSynced,
  mergeRemotePresensiStore,
  savePresensiStore,
} from "./presensiService";
import type { PresensiActor } from "./rbac";
import type {
  AttendanceCorrectionRecord,
  AttendanceMethod,
  AttendanceSessionRecord,
  AttendanceSessionStatus,
  AttendanceTransaction,
  PresensiUnifiedStore,
} from "./types";

export interface PresensiSyncResponse {
  ok: boolean;
  syncedToServer: boolean;
  offline?: boolean;
  duplicate?: boolean;
  message?: string;
  syncedKeys?: string[];
  error?: string;
}

export function isBrowserOnline(): boolean {
  if (typeof navigator === "undefined") return true;
  return navigator.onLine !== false;
}

const PRESENSI_SNAPSHOT_TTL_MS = 10_000;
let lastPresensiFetchAtMs = 0;
let lastPresensiActorKey = "";
let lastPresensiResponse: PresensiSyncResponse | null = null;
let inFlightPresensiFetch: Promise<PresensiSyncResponse> | null = null;

export function invalidatePresensiClientCache(): void {
  lastPresensiFetchAtMs = 0;
  lastPresensiResponse = null;
}

export async function fetchPresensiSnapshotFromServer(
  actor: PresensiActor,
  options?: { force?: boolean }
): Promise<PresensiSyncResponse> {
  if (typeof window === "undefined" || !actor.username) {
    return { ok: false, syncedToServer: false };
  }
  if (!isBrowserOnline()) {
    return { ok: true, syncedToServer: false, offline: true };
  }
  const actorKey = `${actor.username}|${actor.rawRole}|${actor.scopeLabel}`;
  if (
    !options?.force &&
    lastPresensiResponse &&
    lastPresensiActorKey === actorKey &&
    Date.now() - lastPresensiFetchAtMs < PRESENSI_SNAPSHOT_TTL_MS
  ) {
    return lastPresensiResponse;
  }
  if (inFlightPresensiFetch && lastPresensiActorKey === actorKey && !options?.force) {
    return inFlightPresensiFetch;
  }

  lastPresensiActorKey = actorKey;
  inFlightPresensiFetch = (async () => {
    try {
      const res = await fetch(`/api/presensi-sync?username=${encodeURIComponent(actor.username)}`, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        return { ok: false, syncedToServer: false, error: `HTTP ${res.status}` };
      }
      const json = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        dbSync?: { synced?: boolean; warning?: string };
        data?: Partial<PresensiUnifiedStore>;
      };
      if (json.success && json.data) {
        mergeRemotePresensiStore(json.data);
      }
      const response: PresensiSyncResponse = {
        ok: Boolean(json.success),
        syncedToServer: Boolean(json.dbSync?.synced),
        message: json.dbSync?.warning,
      };
      if (response.ok) {
        lastPresensiFetchAtMs = Date.now();
        lastPresensiResponse = response;
      }
      return response;
    } catch (err) {
      return {
        ok: false,
        syncedToServer: false,
        offline: true,
        message: err instanceof Error ? err.message : "Gagal memuat snapshot presensi.",
      };
    } finally {
      inFlightPresensiFetch = null;
    }
  })();

  return inFlightPresensiFetch;
}

export async function syncPresensiStateToServer(
  actor: PresensiActor,
): Promise<PresensiSyncResponse> {
  if (typeof window === "undefined" || !actor.username) {
    return { ok: false, syncedToServer: false };
  }
  if (!isBrowserOnline()) {
    return { ok: true, syncedToServer: false, offline: true };
  }
  try {
    const res = await fetch("/api/presensi-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "SYNC_STATE",
        username: actor.username,
        store: getPresensiStore(),
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      dbSynced?: boolean;
      warning?: string;
      error?: string;
    };
    if (!res.ok || !json.success) {
      return { ok: false, syncedToServer: false, error: json.error || `HTTP ${res.status}` };
    }
    return {
      ok: true,
      syncedToServer: Boolean(json.dbSynced),
      message: json.warning,
    };
  } catch (err) {
    return {
      ok: true,
      syncedToServer: false,
      offline: true,
      message: err instanceof Error ? err.message : "Offline mode",
    };
  }
}

export async function syncAttendanceCorrectionToServer(
  actor: PresensiActor,
  correction: AttendanceCorrectionRecord,
  transaction?: AttendanceTransaction,
): Promise<PresensiSyncResponse> {
  if (typeof window === "undefined" || !actor.username) {
    return { ok: false, syncedToServer: false };
  }
  if (!isBrowserOnline()) {
    return {
      ok: true,
      syncedToServer: false,
      offline: true,
      message: "Mode Offline: koreksi tersimpan di antrean lokal.",
    };
  }
  try {
    const res = await fetch("/api/presensi-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "SYNC_CORRECTION",
        username: actor.username,
        correction,
        transaction,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      dbSynced?: boolean;
      warning?: string;
      error?: string;
    };
    if (!res.ok || !json.success) {
      return { ok: false, syncedToServer: false, error: json.error || `HTTP ${res.status}` };
    }
    return {
      ok: true,
      syncedToServer: Boolean(json.dbSynced),
      message: json.warning || "Koreksi tersinkron ke server.",
    };
  } catch (err) {
    return {
      ok: true,
      syncedToServer: false,
      offline: true,
      message: err instanceof Error ? err.message : "Koneksi terputus.",
    };
  }
}

export async function syncAttendanceTransactionToServer(
  actor: PresensiActor,
  transaction: AttendanceTransaction,
): Promise<PresensiSyncResponse> {
  if (typeof window === "undefined") {
    return { ok: false, syncedToServer: false, error: "SSR context" };
  }
  if (!isBrowserOnline()) {
    return {
      ok: true,
      syncedToServer: false,
      offline: true,
      message: "Mode Offline: tersimpan di antrean lokal dan menunggu koneksi internet.",
    };
  }

  try {
    const res = await fetch("/api/presensi-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "UPSERT_ATTENDANCE",
        username: actor.username,
        transaction,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      dbSynced?: boolean;
      duplicate?: boolean;
      warning?: string;
      error?: string;
      idempotencyKey?: string;
    };

    if (!res.ok || !json.success || !json.dbSynced) {
      const errMsg = json.error || json.warning || `Gagal sinkronisasi ke database (HTTP ${res.status}).`;
      markTransactionsFailed(actor, [transaction.idempotencyKey], errMsg);
      return {
        ok: false,
        syncedToServer: false,
        duplicate: Boolean(json.duplicate),
        error: errMsg,
      };
    }

    markTransactionsSynced(actor, [json.idempotencyKey || transaction.idempotencyKey]);

    return {
      ok: true,
      syncedToServer: true,
      message: json.warning || "Tersinkron ke database utama.",
    };
  } catch (err) {
    return {
      ok: true,
      syncedToServer: false,
      offline: true,
      message: err instanceof Error ? err.message : "Koneksi server terputus.",
    };
  }
}

export async function flushPendingAttendanceQueue(
  actor: PresensiActor,
): Promise<PresensiSyncResponse & { flushedCount: number }> {
  const pending = getPendingSyncTransactions();
  if (pending.length === 0) {
    return {
      ok: true,
      syncedToServer: true,
      flushedCount: 0,
      message: "Semua transaksi sudah tersinkron.",
    };
  }
  if (!isBrowserOnline()) {
    return {
      ok: false,
      syncedToServer: false,
      offline: true,
      flushedCount: 0,
      message: `Koneksi offline (${pending.length} transaksi masih dalam antrean).`,
    };
  }

  try {
    const res = await fetch("/api/presensi-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "SYNC_BATCH",
        username: actor.username,
        transactions: pending,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      dbSynced?: boolean;
      syncedKeys?: string[];
      failedKeys?: string[];
      warning?: string;
      error?: string;
    };

    if (!res.ok || !json.success) {
      const errMsg = json.error || `HTTP ${res.status}`;
      markTransactionsFailed(actor, pending.map((p) => p.idempotencyKey), errMsg);
      return {
        ok: false,
        syncedToServer: false,
        flushedCount: 0,
        error: errMsg,
      };
    }

    const keys = json.syncedKeys || [];
    const failedKeys = json.failedKeys || [];
    const flushedCount = keys.length > 0 ? markTransactionsSynced(actor, keys) : 0;
    if (failedKeys.length > 0) {
      markTransactionsFailed(actor, failedKeys, json.warning || "Sebagian transaksi gagal disimpan.");
    }

    return {
      ok: failedKeys.length === 0,
      syncedToServer: Boolean(json.dbSynced) && failedKeys.length === 0,
      flushedCount,
      syncedKeys: keys,
      message:
        json.warning ||
        (json.dbSynced
          ? `${flushedCount} transaksi berhasil disinkronkan ke database utama.`
          : "Sinkronisasi database belum terkonfirmasi."),
    };
  } catch (err) {
    return {
      ok: false,
      syncedToServer: false,
      offline: true,
      flushedCount: 0,
      message: err instanceof Error ? err.message : "Koneksi terputus saat sinkronisasi.",
    };
  }
}

export async function startAttendanceSessionOnServer(
  actor: PresensiActor,
  input: {
    eventId: string;
    method?: AttendanceMethod;
    deviceId?: string;
    deviceLabel?: string;
  },
): Promise<{
  ok: boolean;
  dbSynced: boolean;
  offline?: boolean;
  session: AttendanceSessionRecord;
}> {
  const now = new Date().toISOString();
  const buildLocalFallback = (): AttendanceSessionRecord => {
    const store = getPresensiStore();
    const evt = store.events.find((e) => e.id === input.eventId);
    const localSession: AttendanceSessionRecord = {
      id: `ses-local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kegiatanId: input.eventId,
      cakupan: evt?.cakupan || "KELOMPOK",
      desaId: evt?.desaId,
      kelompokId: evt?.kelompokId,
      method: input.method || "FACE_RECOGNITION",
      status: "ACTIVE",
      deviceId: input.deviceId,
      deviceLabel: input.deviceLabel || "Perangkat Presensi Web",
      startedBy: actor.username,
      startedAt: now,
      unrecognizedCount: 0,
      lastHeartbeatAt: now,
      createdAt: now,
      updatedAt: now,
    };
    store.sessions = [localSession, ...(store.sessions || [])].slice(0, 200);
    savePresensiStore(store);
    return localSession;
  };

  if (typeof window === "undefined" || !isBrowserOnline()) {
    return { ok: true, dbSynced: false, offline: true, session: buildLocalFallback() };
  }

  try {
    const res = await fetch("/api/presensi-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "START_SESSION",
        username: actor.username,
        eventId: input.eventId,
        method: input.method || "FACE_RECOGNITION",
        deviceId: input.deviceId,
        deviceLabel: input.deviceLabel,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      dbSynced?: boolean;
      session?: AttendanceSessionRecord;
    };
    if (res.ok && json.success && json.session) {
      const store = getPresensiStore();
      store.sessions = [
        json.session,
        ...(store.sessions || []).filter((s) => s.id !== json.session!.id),
      ].slice(0, 200);
      savePresensiStore(store);
      return { ok: true, dbSynced: Boolean(json.dbSynced), session: json.session };
    }
    return { ok: true, dbSynced: false, session: buildLocalFallback() };
  } catch {
    return { ok: true, dbSynced: false, offline: true, session: buildLocalFallback() };
  }
}

export async function updateAttendanceSessionOnServer(
  actor: PresensiActor,
  input: {
    sessionId: string;
    status: AttendanceSessionStatus;
    unrecognizedCount?: number;
  },
): Promise<{ ok: boolean; dbSynced: boolean }> {
  const store = getPresensiStore();
  const now = new Date().toISOString();
  store.sessions = (store.sessions || []).map((s) =>
    s.id === input.sessionId
      ? {
          ...s,
          status: input.status,
          pausedAt: input.status === "PAUSED" ? now : s.pausedAt,
          endedAt: input.status === "ENDED" ? now : s.endedAt,
          endedBy: input.status === "ENDED" ? actor.username : s.endedBy,
          unrecognizedCount:
            typeof input.unrecognizedCount === "number"
              ? input.unrecognizedCount
              : s.unrecognizedCount,
          lastHeartbeatAt: now,
          updatedAt: now,
        }
      : s,
  );
  savePresensiStore(store);

  if (typeof window === "undefined" || !isBrowserOnline() || input.sessionId.startsWith("ses-local-")) {
    return { ok: true, dbSynced: false };
  }

  try {
    const res = await fetch("/api/presensi-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "UPDATE_SESSION_STATUS",
        username: actor.username,
        sessionId: input.sessionId,
        status: input.status,
        unrecognizedCount: input.unrecognizedCount,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      dbSynced?: boolean;
    };
    return { ok: Boolean(res.ok && json.success), dbSynced: Boolean(json.dbSynced) };
  } catch {
    return { ok: true, dbSynced: false };
  }
}

/**
 * Berlangganan pembaruan Supabase Realtime (`presensi-updates`) dengan debounce 500ms
 * agar Kiosk dan Dashboard wilayah diperbarui otomatis tanpa membebani server.
 */
export function subscribePresensiRealtime(
  actor: PresensiActor,
  options: {
    eventId?: string;
    onUpdate: () => void;
  },
): () => void {
  if (typeof window === "undefined") return () => {};
  let channel: ReturnType<typeof supabase.channel> | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let active = true;

  try {
    channel = supabase
      .channel("presensi-updates")
      .on("broadcast", { event: "update" }, ({ payload }) => {
        if (!active) return;
        const p = payload as { eventId?: string } | undefined;
        if (options.eventId && p?.eventId && p.eventId !== options.eventId) {
          return;
        }
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          void fetchPresensiSnapshotFromServer(actor, { force: true }).then((res) => {
            if (active && res.ok) {
              options.onUpdate();
            }
          });
        }, 450);
      })
      .subscribe();
  } catch {
    // Optional when offline or unconfigured
  }

  return () => {
    active = false;
    if (debounceTimer) clearTimeout(debounceTimer);
    if (channel) {
      supabase.removeChannel(channel).catch(() => undefined);
    }
  };
}
