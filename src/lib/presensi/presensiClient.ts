// ============================================================================
// PRESENSI KEHADIRAN — BROWSER SYNC & OFFLINE-RESILIENT API CLIENT
// Tidak pernah mengklaim data tersimpan ke server ketika offline.
// Memakai idempotencyKey agar sinkronisasi ulang bebas duplikasi.
// ============================================================================

import { supabase } from "@/integrations/supabase/client";
import {
  createOrUpdateEvent,
  deleteActivityType,
  getPendingSyncTransactions,
  getPresensiStore,
  markTransactionsFailed,
  markTransactionsSynced,
  mergeRemotePresensiStore,
  saveActivityType,
  savePresensiStore,
  startOrResumeLocalSession,
  updateLocalSessionStatus,
} from "./presensiService";
import type { PresensiActor } from "./rbac";
import type {
  AttendanceCorrectionRecord,
  AttendanceEvent,
  AttendanceMethod,
  AttendanceMethodPreset,
  AttendanceSessionRecord,
  AttendanceSessionStatus,
  AttendanceTransaction,
  EventScope,
  EventStatus,
  MasterActivityType,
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

export async function saveEventOnServer(
  actor: PresensiActor,
  eventInput: {
    id?: string;
    namaKegiatan?: string;
    activityTypeId: string;
    deskripsi?: string;
    tanggal: string;
    tanggalSelesai?: string;
    waktuMulai: string;
    waktuSelesai: string;
    isOvernight?: boolean;
    allowOvernight?: boolean;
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
    alasanPermohonan?: string;
  },
): Promise<{ ok: boolean; dbSynced: boolean; data?: AttendanceEvent; error?: string }> {
  const localRes = createOrUpdateEvent(actor, eventInput);
  if (!localRes.ok || !localRes.data) {
    return { ok: false, dbSynced: false, error: localRes.error || "Gagal menyimpan kegiatan." };
  }
  if (typeof window === "undefined" || !isBrowserOnline()) {
    return { ok: true, dbSynced: false, data: localRes.data };
  }
  try {
    const res = await fetch("/api/presensi-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "SAVE_EVENT",
        username: actor.username,
        eventInput: { ...eventInput, id: localRes.data.id },
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      dbSynced?: boolean;
      data?: AttendanceEvent;
      error?: string;
    };
    if (!res.ok || !json.success) {
      return {
        ok: false,
        dbSynced: false,
        error: json.error || `Gagal menyimpan kegiatan ke server (HTTP ${res.status}).`,
      };
    }
    if (json.data) {
      mergeRemotePresensiStore({ events: [json.data] });
    }
    return { ok: true, dbSynced: Boolean(json.dbSynced), data: json.data || localRes.data };
  } catch {
    return { ok: true, dbSynced: false, data: localRes.data };
  }
}

export async function saveMasterActivityOnServer(
  actor: PresensiActor,
  activityInput: {
    id?: string;
    kode: string;
    nama: string;
    tingkatOrganisasi?: EventScope;
    allowedScopes?: EventScope[];
    isAdditional?: boolean;
    kategori: MasterActivityType["kategori"];
    butuhPresensi: boolean;
    allowedMethods: AttendanceMethod[];
    defaultToleransiMenit: number;
    urutan?: number;
    requiresSpecialApproval?: boolean;
    isActive: boolean;
    deskripsi?: string;
  },
): Promise<{ ok: boolean; dbSynced: boolean; data?: MasterActivityType; error?: string }> {
  const localRes = saveActivityType(actor, activityInput);
  if (!localRes.ok || !localRes.data) {
    return { ok: false, dbSynced: false, error: localRes.error || "Gagal menyimpan master kegiatan." };
  }
  if (typeof window === "undefined" || !isBrowserOnline()) {
    return { ok: true, dbSynced: false, data: localRes.data };
  }
  try {
    const res = await fetch("/api/presensi-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "SAVE_MASTER_ACTIVITY",
        username: actor.username,
        activityInput: { ...activityInput, id: activityInput.id },
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      dbSynced?: boolean;
      data?: MasterActivityType;
      error?: string;
    };
    if (!res.ok || !json.success) {
      return {
        ok: false,
        dbSynced: false,
        error: json.error || `Gagal menyinkronkan master kegiatan (HTTP ${res.status}).`,
      };
    }
    if (json.data) {
      mergeRemotePresensiStore({ activityTypes: [json.data] });
    }
    return { ok: true, dbSynced: Boolean(json.dbSynced), data: json.data || localRes.data };
  } catch {
    return { ok: true, dbSynced: false, data: localRes.data };
  }
}

export async function toggleMasterActivityOnServer(
  actor: PresensiActor,
  activityTypeId: string,
  isActive: boolean,
): Promise<{ ok: boolean; dbSynced: boolean; data?: MasterActivityType; error?: string }> {
  const current = getPresensiStore().activityTypes.find((a) => a.id === activityTypeId);
  if (!current) {
    return { ok: false, dbSynced: false, error: "Master kegiatan tidak ditemukan." };
  }
  const localRes = saveActivityType(actor, { ...current, isActive });
  if (!localRes.ok || !localRes.data) {
    return { ok: false, dbSynced: false, error: localRes.error || "Gagal memperbarui status." };
  }
  if (typeof window === "undefined" || !isBrowserOnline()) {
    return { ok: true, dbSynced: false, data: localRes.data };
  }
  try {
    const res = await fetch("/api/presensi-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "TOGGLE_MASTER_ACTIVITY",
        username: actor.username,
        activityTypeId,
        isActive,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      dbSynced?: boolean;
      data?: MasterActivityType;
      error?: string;
    };
    if (!res.ok || !json.success) {
      return { ok: false, dbSynced: false, error: json.error || `HTTP ${res.status}` };
    }
    if (json.data) mergeRemotePresensiStore({ activityTypes: [json.data] });
    return { ok: true, dbSynced: Boolean(json.dbSynced), data: json.data || localRes.data };
  } catch {
    return { ok: true, dbSynced: false, data: localRes.data };
  }
}

export async function deleteMasterActivityOnServer(
  actor: PresensiActor,
  activityTypeId: string,
): Promise<{ ok: boolean; dbSynced: boolean; softDeleted?: boolean; error?: string }> {
  const localRes = deleteActivityType(actor, activityTypeId);
  if (!localRes.ok) {
    return { ok: false, dbSynced: false, error: localRes.error || "Gagal menghapus." };
  }
  if (typeof window === "undefined" || !isBrowserOnline()) {
    return { ok: true, dbSynced: false, softDeleted: localRes.softDeleted };
  }
  try {
    const res = await fetch("/api/presensi-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "DELETE_MASTER_ACTIVITY",
        username: actor.username,
        activityTypeId,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      dbSynced?: boolean;
      softDeleted?: boolean;
      error?: string;
    };
    if (!res.ok || !json.success) {
      return { ok: false, dbSynced: false, error: json.error || `HTTP ${res.status}` };
    }
    return { ok: true, dbSynced: Boolean(json.dbSynced), softDeleted: json.softDeleted };
  } catch {
    return { ok: true, dbSynced: false, softDeleted: localRes.softDeleted };
  }
}

export async function startAttendanceSessionOnServer(
  actor: PresensiActor,
  input: {
    eventId: string;
    method?: AttendanceMethod;
    deviceId?: string;
    deviceLabel?: string;
    initialStatus?: "PREPARATION" | "ACTIVE";
  },
): Promise<{
  ok: boolean;
  dbSynced: boolean;
  offline?: boolean;
  resumed?: boolean;
  session: AttendanceSessionRecord;
}> {
  const buildLocalFallback = (): { session: AttendanceSessionRecord; resumed: boolean } => {
    const store = getPresensiStore();
    const evt = store.events.find((e) => e.id === input.eventId);
    if (evt) {
      const res = startOrResumeLocalSession(actor, evt, {
        method: input.method || "FACE_RECOGNITION",
        deviceId: input.deviceId,
        deviceLabel: input.deviceLabel || "Perangkat Presensi Web",
        initialStatus: input.initialStatus || "ACTIVE",
      });
      if (res.ok && res.session) {
        return { session: res.session, resumed: Boolean(res.resumed) };
      }
    }
    const now = new Date().toISOString();
    const fallbackSession: AttendanceSessionRecord = {
      id: `ses-local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kegiatanId: input.eventId,
      activityTypeId: evt?.activityTypeId,
      namaKegiatanSnapshot: evt?.catalogSnapshotNama || evt?.namaKegiatan,
      tanggalKegiatan: evt?.tanggal,
      tanggalSelesai: evt?.tanggalSelesai || evt?.tanggal,
      jamMulai: evt?.waktuMulai,
      jamSelesai: evt?.waktuSelesai,
      isOvernight: Boolean(evt?.isOvernight),
      cakupan: evt?.cakupan || "KELOMPOK",
      desaId: evt?.desaId,
      kelompokId: evt?.kelompokId,
      method: input.method || "FACE_RECOGNITION",
      status: input.initialStatus || "ACTIVE",
      deviceId: input.deviceId,
      deviceLabel: input.deviceLabel || "Perangkat Presensi Web",
      startedBy: actor.username,
      startedAt: now,
      actualStartedAt: input.initialStatus === "PREPARATION" ? undefined : now,
      unrecognizedCount: 0,
      lastHeartbeatAt: now,
      createdAt: now,
      updatedAt: now,
    };
    store.sessions = [fallbackSession, ...(store.sessions || [])].slice(0, 200);
    savePresensiStore(store);
    return { session: fallbackSession, resumed: false };
  };

  if (typeof window === "undefined" || !isBrowserOnline()) {
    const fb = buildLocalFallback();
    return { ok: true, dbSynced: false, offline: true, resumed: fb.resumed, session: fb.session };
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
        initialStatus: input.initialStatus,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      dbSynced?: boolean;
      resumed?: boolean;
      session?: AttendanceSessionRecord;
    };
    if (res.ok && json.success && json.session) {
      const store = getPresensiStore();
      store.sessions = [
        json.session,
        ...(store.sessions || []).filter((s) => s.id !== json.session!.id),
      ].slice(0, 200);
      savePresensiStore(store);
      return {
        ok: true,
        dbSynced: Boolean(json.dbSynced),
        resumed: Boolean(json.resumed),
        session: json.session,
      };
    }
    const fb = buildLocalFallback();
    return { ok: true, dbSynced: false, resumed: fb.resumed, session: fb.session };
  } catch {
    const fb = buildLocalFallback();
    return { ok: true, dbSynced: false, offline: true, resumed: fb.resumed, session: fb.session };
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
  updateLocalSessionStatus(actor, input.sessionId, input.status, input.unrecognizedCount);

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
