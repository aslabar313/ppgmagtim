// ============================================================================
// BROWSER CLIENT HELPERS FOR DATABASE JAMA'AH
// ============================================================================

import {
  mergeRemoteJamaahStore,
  removeJamaahFromStore,
  resolveJamaahActor,
  upsertSingleJamaahInStore,
} from "./jamaahService";
import type { JamaahActorContext, JamaahFullStore, JamaahRecord, ReportArchiveRecord } from "./types";
import { purgeLocalBiometricsForGenerus } from "@/lib/faceStorage";

export interface ServerSyncStatus<T = unknown> {
  ok: boolean;
  synced: boolean;
  persistedToSupabase?: boolean;
  networkError?: boolean;
  httpStatus?: number;
  result?: T;
  warning?: string;
  error?: string;
}

export function getBrowserJamaahActor(userRole?: string): JamaahActorContext {
  if (typeof window === "undefined") {
    return resolveJamaahActor("viewer", userRole || "Viewer", "Semua");
  }
  const username = localStorage.getItem("sim_tpq_logged_user") || "";
  const storedRole = userRole || localStorage.getItem("sim_tpq_logged_role") || "Viewer";
  const scope = localStorage.getItem("sim_tpq_active_scope") || "Semua";
  return resolveJamaahActor(username, storedRole, scope);
}

export function triggerBrowserDownload(
  bytes: Uint8Array,
  filename: string,
  mimeType: string
): void {
  if (typeof window === "undefined") return;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const CLIENT_SNAPSHOT_TTL_MS = 15_000;
let lastSnapshotFetchedAtMs = 0;
let lastSnapshotUsername = "";
let lastSnapshotResult: ServerSyncStatus | null = null;
let inFlightSnapshotPromise: Promise<ServerSyncStatus> | null = null;

export function invalidateClientJamaahCache(): void {
  lastSnapshotFetchedAtMs = 0;
  lastSnapshotResult = null;
}

export async function fetchJamaahSnapshotFromServer(options?: {
  force?: boolean;
}): Promise<ServerSyncStatus> {
  if (typeof window === "undefined") {
    return { ok: false, synced: false };
  }
  const username = localStorage.getItem("sim_tpq_logged_user") || "";
  if (!username) {
    return { ok: false, synced: false, error: "User belum login." };
  }

  const now = Date.now();
  if (
    !options?.force &&
    lastSnapshotResult &&
    lastSnapshotUsername === username &&
    now - lastSnapshotFetchedAtMs < CLIENT_SNAPSHOT_TTL_MS
  ) {
    return lastSnapshotResult;
  }

  if (inFlightSnapshotPromise && lastSnapshotUsername === username && !options?.force) {
    return inFlightSnapshotPromise;
  }

  lastSnapshotUsername = username;
  inFlightSnapshotPromise = (async () => {
    try {
      const res = await fetch(`/api/jamaah-sync?username=${encodeURIComponent(username)}`, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        return { ok: false, synced: false, error: `HTTP ${res.status}` };
      }
      const json = (await res.json()) as {
        success?: boolean;
        data?: Partial<JamaahFullStore>;
        dbSync?: { synced?: boolean; warning?: string };
      };
      if (json.success && json.data) {
        mergeRemoteJamaahStore(json.data, {
          authoritativeJamaah: Boolean(json.dbSync?.synced),
        });
      }
      const status: ServerSyncStatus = {
        ok: Boolean(json.success),
        synced: Boolean(json.dbSync?.synced),
        warning: json.dbSync?.warning,
      };
      if (status.ok) {
        lastSnapshotFetchedAtMs = Date.now();
        lastSnapshotResult = status;
      }
      return status;
    } catch (err) {
      return {
        ok: false,
        synced: false,
        warning: err instanceof Error ? err.message : "Gagal menghubungi server sync",
      };
    } finally {
      inFlightSnapshotPromise = null;
    }
  })();

  return inFlightSnapshotPromise;
}

export async function syncJamaahActionToServer<T = unknown>(
  payload: Record<string, unknown>
): Promise<ServerSyncStatus<T>> {
  if (typeof window === "undefined") return { ok: false, synced: false };
  const username = localStorage.getItem("sim_tpq_logged_user") || "";
  if (!username) return { ok: false, synced: false };
  try {
    const res = await fetch("/api/jamaah-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, username }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      error?: string;
      result?: T;
      dbSync?: { synced?: boolean; persistedToSupabase?: boolean; warning?: string };
    };
    if (!res.ok || !json.success) {
      return {
        ok: false,
        synced: false,
        httpStatus: res.status,
        error: json.error || `HTTP ${res.status}`,
      };
    }
    const actionStr = String(payload.action || "");
    const singleRowActions = new Set([
      "CREATE_JAMAAH",
      "UPDATE_JAMAAH",
      "CHANGE_STATUS",
      "TRANSFER_GROUP",
    ]);
    if (actionStr === "DELETE_JAMAAH" && payload.generusId) {
      const deletedId = String(payload.generusId);
      removeJamaahFromStore(deletedId);
      purgeLocalBiometricsForGenerus(
        deletedId,
        String(payload.reason || "Biodata Generus dihapus"),
      );
      if (lastSnapshotUsername === username && lastSnapshotResult) {
        lastSnapshotFetchedAtMs = Date.now();
      }
    } else if (actionStr === "RESTORE_JAMAAH") {
      invalidateClientJamaahCache();
      if (json.result && typeof json.result === "object" && "record" in json.result) {
        const rec = (json.result as { record?: JamaahRecord }).record;
        if (rec) upsertSingleJamaahInStore(rec);
      }
    } else if (singleRowActions.has(actionStr) && json.result && typeof json.result === "object") {
      upsertSingleJamaahInStore(json.result as unknown as JamaahRecord);
      if (lastSnapshotUsername === username && lastSnapshotResult) {
        lastSnapshotFetchedAtMs = Date.now();
      }
    } else {
      invalidateClientJamaahCache();
    }
    return {
      ok: true,
      synced: Boolean(json.dbSync?.synced),
      persistedToSupabase: Boolean(json.dbSync?.persistedToSupabase ?? json.dbSync?.synced),
      httpStatus: res.status,
      result: json.result,
      warning: json.dbSync?.warning,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Koneksi terputus saat menghubungi server";
    return {
      ok: false,
      synced: false,
      networkError: true,
      error: msg,
      warning: msg,
    };
  }
}

export async function fetchArchiveDetailFromServer(archiveId: string): Promise<{
  ok: boolean;
  archive?: ReportArchiveRecord;
  dataSnapshot?: Record<string, string | number>[];
  columnsSnapshot?: { key: string; label: string }[];
  summarySnapshot?: Record<string, string | number>;
  error?: string;
}> {
  if (typeof window === "undefined") return { ok: false, error: "Client only" };
  const username = localStorage.getItem("sim_tpq_logged_user") || "";
  if (!username) return { ok: false, error: "User belum login." };
  try {
    const res = await fetch(
      `/api/jamaah-sync?username=${encodeURIComponent(username)}&action=ARCHIVE_DETAIL&archiveId=${encodeURIComponent(archiveId)}`,
      { method: "GET", headers: { Accept: "application/json" } }
    );
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.success) {
      return { ok: false, error: json.error || `HTTP ${res.status}` };
    }
    return {
      ok: true,
      archive: json.archive,
      dataSnapshot: Array.isArray(json.dataSnapshot) ? json.dataSnapshot : [],
      columnsSnapshot: Array.isArray(json.columnsSnapshot) ? json.columnsSnapshot : undefined,
      summarySnapshot: json.summarySnapshot,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Gagal memuat detail arsip." };
  }
}

export async function fetchArchiveDownloadFromServer(archiveId: string): Promise<{
  ok: boolean;
  fileBase64Content?: string;
  fileName?: string;
  mimeType?: string;
  fileSizeBytes?: number;
  fileChecksumSha256?: string;
  error?: string;
}> {
  if (typeof window === "undefined") return { ok: false, error: "Client only" };
  const username = localStorage.getItem("sim_tpq_logged_user") || "";
  if (!username) return { ok: false, error: "User belum login." };
  try {
    const res = await fetch(
      `/api/jamaah-sync?username=${encodeURIComponent(username)}&action=ARCHIVE_DOWNLOAD&archiveId=${encodeURIComponent(archiveId)}`,
      { method: "GET", headers: { Accept: "application/json" } }
    );
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.success) {
      return { ok: false, error: json.error || `HTTP ${res.status}` };
    }
    return {
      ok: true,
      fileBase64Content: json.fileBase64Content,
      fileName: json.fileName,
      mimeType: json.mimeType,
      fileSizeBytes: json.fileSizeBytes,
      fileChecksumSha256: json.fileChecksumSha256,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Gagal mengunduh arsip dari server." };
  }
}

export async function fetchNextNisFromServer(): Promise<{
  ok: boolean;
  nisInternal?: string;
  source?: string;
}> {
  if (typeof window === "undefined") return { ok: false };
  const username = localStorage.getItem("sim_tpq_logged_user") || "";
  if (!username) return { ok: false };
  try {
    const res = await fetch(
      `/api/jamaah-sync?username=${encodeURIComponent(username)}&action=NEXT_NIS`,
      { method: "GET", headers: { Accept: "application/json" } },
    );
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.success || !json.nisInternal) return { ok: false };
    return { ok: true, nisInternal: String(json.nisInternal), source: String(json.source || "") };
  } catch {
    return { ok: false };
  }
}

export async function fetchDeletedJamaahFromServer(): Promise<{
  ok: boolean;
  deletedRecords?: JamaahRecord[];
  softDeleteSupported?: boolean;
  error?: string;
}> {
  if (typeof window === "undefined") return { ok: false, error: "Client only" };
  const username = localStorage.getItem("sim_tpq_logged_user") || "";
  if (!username) return { ok: false, error: "User belum login." };
  try {
    const res = await fetch(
      `/api/jamaah-sync?username=${encodeURIComponent(username)}&action=DELETED_ARCHIVE`,
      { method: "GET", headers: { Accept: "application/json" } },
    );
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.success) {
      return { ok: false, error: json.error || `HTTP ${res.status}` };
    }
    return {
      ok: true,
      deletedRecords: Array.isArray(json.deletedRecords) ? json.deletedRecords : [],
      softDeleteSupported: Boolean(json.softDeleteSupported),
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Gagal memuat arsip terhapus." };
  }
}

export async function restoreDeletedJamaahOnServer(input: {
  generusId: string;
  reason: string;
  restoreBiometricsIfValid?: boolean;
}): Promise<ServerSyncStatus<{ record: JamaahRecord; biometricStatus: "RESTORED" | "REQUIRES_REENROLL" }>> {
  return syncJamaahActionToServer<{ record: JamaahRecord; biometricStatus: "RESTORED" | "REQUIRES_REENROLL" }>({
    action: "RESTORE_JAMAAH",
    generusId: input.generusId,
    reason: input.reason,
    restoreBiometricsIfValid: Boolean(input.restoreBiometricsIfValid),
  });
}
