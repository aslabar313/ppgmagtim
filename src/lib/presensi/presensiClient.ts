// ============================================================================
// PRESENSI KEHADIRAN — BROWSER SYNC & OFFLINE-RESILIENT API CLIENT
// Tidak pernah mengklaim data tersimpan ke server ketika offline.
// Memakai idempotencyKey agar sinkronisasi ulang bebas duplikasi.
// ============================================================================

import {
  getPendingSyncTransactions,
  getPresensiStore,
  markTransactionsSynced,
  mergeRemotePresensiStore,
} from "./presensiService";
import type { PresensiActor } from "./rbac";
import type {
  AttendanceCorrectionRecord,
  AttendanceTransaction,
  PresensiUnifiedStore,
} from "./types";

export interface PresensiSyncResponse {
  ok: boolean;
  syncedToServer: boolean;
  offline?: boolean;
  message?: string;
  syncedKeys?: string[];
  error?: string;
}

export function isBrowserOnline(): boolean {
  if (typeof navigator === "undefined") return true;
  return navigator.onLine !== false;
}

export async function fetchPresensiSnapshotFromServer(
  actor: PresensiActor,
): Promise<PresensiSyncResponse> {
  if (typeof window === "undefined" || !actor.username) {
    return { ok: false, syncedToServer: false };
  }
  if (!isBrowserOnline()) {
    return { ok: true, syncedToServer: false, offline: true };
  }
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
    return {
      ok: Boolean(json.success),
      syncedToServer: Boolean(json.dbSync?.synced),
      message: json.dbSync?.warning,
    };
  } catch (err) {
    return {
      ok: false,
      syncedToServer: false,
      offline: true,
      message: err instanceof Error ? err.message : "Gagal memuat snapshot presensi.",
    };
  }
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
      warning?: string;
      error?: string;
      idempotencyKey?: string;
    };

    if (!res.ok || !json.success) {
      return {
        ok: false,
        syncedToServer: false,
        error: json.error || `HTTP ${res.status}`,
      };
    }

    if (json.dbSynced) {
      markTransactionsSynced(actor, [json.idempotencyKey || transaction.idempotencyKey]);
    }

    return {
      ok: true,
      syncedToServer: Boolean(json.dbSynced),
      message:
        json.warning ||
        (json.dbSynced
          ? "Tersinkron ke database utama."
          : "Tersimpan di server lokal; menunggu aktivasi tabel DB."),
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
      warning?: string;
      error?: string;
    };

    if (!res.ok || !json.success) {
      return {
        ok: false,
        syncedToServer: false,
        flushedCount: 0,
        error: json.error || `HTTP ${res.status}`,
      };
    }

    const keys = json.syncedKeys || pending.map((p) => p.idempotencyKey);
    const flushedCount = json.dbSynced ? markTransactionsSynced(actor, keys) : 0;

    return {
      ok: true,
      syncedToServer: Boolean(json.dbSynced),
      flushedCount,
      syncedKeys: keys,
      message:
        json.warning ||
        (json.dbSynced
          ? `${flushedCount} transaksi berhasil disinkronkan ke database utama.`
          : "Server merespons, namun sinkronisasi SQL menunggu migrasi tabel Agent 1."),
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
