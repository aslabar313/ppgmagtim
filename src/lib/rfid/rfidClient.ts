// ============================================================================
// BROWSER CLIENT HELPERS FOR ATOMIC /api/rfid-cards OPERATIONS
// ============================================================================

import type { RfidCardRecord } from "@/lib/presensi/types";
import type { CardFrequencyBand, RfidReaderType } from "./uidNormalizer";

export interface CheckRfidUidResult {
  ok: boolean;
  status: "AVAILABLE" | "SAME_OWNER" | "OTHER_OWNER" | "INACTIVE" | "INVALID" | "ERROR";
  uidNormalized?: string;
  uidFormat?: string;
  cardFrequency?: CardFrequencyBand;
  ownerLabel?: string;
  message?: string;
  timingMs?: number;
}

export async function checkRfidUidOnServer(
  uid: string,
  generusId?: string,
): Promise<CheckRfidUidResult> {
  if (typeof window === "undefined") return { ok: false, status: "ERROR", message: "Client only" };
  try {
    const qs = new URLSearchParams({ action: "CHECK_UID", uid });
    if (generusId) qs.set("generusId", generusId);
    const res = await fetch(`/api/rfid-cards?${qs.toString()}`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    const json = (await res.json().catch(() => null)) as {
      success?: boolean;
      status?: CheckRfidUidResult["status"];
      uidNormalized?: string;
      uidFormat?: string;
      cardFrequency?: CardFrequencyBand;
      ownerLabel?: string;
      message?: string;
      error?: string;
      timingMs?: number;
    } | null;
    if (!res.ok || !json?.success) {
      return { ok: false, status: "ERROR", message: json?.error || `HTTP ${res.status}` };
    }
    return {
      ok: true,
      status: json.status || "AVAILABLE",
      uidNormalized: json.uidNormalized,
      uidFormat: json.uidFormat,
      cardFrequency: json.cardFrequency,
      ownerLabel: json.ownerLabel,
      message: json.message || json.error,
      timingMs: json.timingMs,
    };
  } catch (err) {
    return {
      ok: false,
      status: "ERROR",
      message: err instanceof Error ? err.message : "Gagal memeriksa kartu ke server.",
    };
  }
}

export async function fetchRfidCardsFromServer(): Promise<{
  ok: boolean;
  cards: RfidCardRecord[];
  error?: string;
}> {
  if (typeof window === "undefined") return { ok: false, cards: [] };
  try {
    const res = await fetch("/api/rfid-cards?action=LIST", {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    const json = (await res.json().catch(() => null)) as {
      success?: boolean;
      cards?: RfidCardRecord[];
      error?: string;
    } | null;
    if (!res.ok || !json?.success) {
      return { ok: false, cards: [], error: json?.error || `HTTP ${res.status}` };
    }
    return { ok: true, cards: Array.isArray(json.cards) ? json.cards : [] };
  } catch (err) {
    return {
      ok: false,
      cards: [],
      error: err instanceof Error ? err.message : "Gagal memuat kartu RFID dari server.",
    };
  }
}

export async function registerRfidCardOnServer(input: {
  generusId: string;
  cardUid: string;
  cardFrequency?: CardFrequencyBand;
  cardType?: string;
  readerType?: RfidReaderType;
  notes?: string;
}): Promise<{ ok: boolean; card?: RfidCardRecord; alreadyRegistered?: boolean; error?: string; timingMs?: number }> {
  try {
    const res = await fetch("/api/rfid-cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "REGISTER_CARD", ...input }),
    });
    const json = (await res.json().catch(() => null)) as {
      success?: boolean;
      card?: RfidCardRecord;
      alreadyRegistered?: boolean;
      error?: string;
      timingMs?: number;
    } | null;
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || `HTTP ${res.status}` };
    }
    return {
      ok: true,
      card: json.card,
      alreadyRegistered: json.alreadyRegistered,
      timingMs: json.timingMs,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Koneksi terputus saat menyimpan kartu.",
    };
  }
}

export async function replaceRfidCardOnServer(input: {
  generusId: string;
  oldCardId?: string;
  newCardUid: string;
  markOldAsLost?: boolean;
  cardFrequency?: CardFrequencyBand;
  cardType?: string;
  readerType?: RfidReaderType;
  reason?: string;
}): Promise<{ ok: boolean; card?: RfidCardRecord; error?: string; timingMs?: number }> {
  try {
    const res = await fetch("/api/rfid-cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "REPLACE_CARD", ...input }),
    });
    const json = (await res.json().catch(() => null)) as {
      success?: boolean;
      card?: RfidCardRecord;
      error?: string;
      timingMs?: number;
    } | null;
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || `HTTP ${res.status}` };
    }
    return { ok: true, card: json.card, timingMs: json.timingMs };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Koneksi terputus saat mengganti kartu.",
    };
  }
}

export async function revokeRfidCardOnServer(input: {
  generusId: string;
  cardId?: string;
  status: "LOST" | "REVOKED";
  reason: string;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch("/api/rfid-cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "REVOKE_CARD", ...input }),
    });
    const json = (await res.json().catch(() => null)) as {
      success?: boolean;
      error?: string;
    } | null;
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || `HTTP ${res.status}` };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Gagal menonaktifkan kartu di server.",
    };
  }
}

export function logRfidScanOnServer(input: {
  cardUid: string;
  generusId?: string;
  eventId?: string;
  deviceId?: string;
  resultStatus: string;
  message: string;
}): void {
  if (typeof window === "undefined") return;
  void fetch("/api/rfid-cards", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "LOG_SCAN", ...input }),
  }).catch(() => {});
}

export async function saveDeviceOnServer(input: {
  id?: string;
  deviceCode: string;
  namaPerangkat: string;
  jenisPerangkat:
    | "RFID_USB"
    | "RFID_NETWORK"
    | "RFID_GATEWAY"
    | "WEB_NFC"
    | "CAMERA_LOCAL"
    | "CAMERA_EXTERNAL"
    | "FACE_TERMINAL";
  lokasi: string;
  cakupan: "DAERAH" | "DESA" | "KELOMPOK";
  isActive?: boolean;
}): Promise<{ ok: boolean; device?: { id: string; device_code: string }; error?: string }> {
  try {
    const res = await fetch("/api/rfid-cards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "SAVE_DEVICE", ...input }),
    });
    const json = (await res.json().catch(() => null)) as {
      success?: boolean;
      device?: { id: string; device_code: string };
      error?: string;
    } | null;
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || `HTTP ${res.status}` };
    }
    return { ok: true, device: json.device };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Gagal menyimpan perangkat ke database.",
    };
  }
}
