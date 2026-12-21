// ============================================================================
// SHARED RFID/NFC CONSTANTS, SAFE DIAGNOSTIC LOGGER & ERROR MAPPERS
// Never logs tokens, secrets, or personal data payloads.
// ============================================================================

export const WEB_NFC_DEVICE_ID = "dev-web-nfc-android";
export const WEB_NFC_DEVICE_CODE = "WEB-NFC-ANDROID";

export type RfidDiagnosticStage =
  | "NFC_SESSION_STARTED"
  | "CARD_DETECTED"
  | "UID_EXTRACTED"
  | "UID_NORMALIZED"
  | "UID_VALIDATED"
  | "UID_ALREADY_REGISTERED_CHECK"
  | "UID_READY_TO_SAVE"
  | "DATABASE_SAVE_STARTED"
  | "DATABASE_SAVE_SUCCESS"
  | "DATABASE_SAVE_FAILED"
  | "DEVICE_VALIDATION_FALLBACK"
  | "DEVICE_VALIDATION_FAILED";

export interface RfidDiagnosticEvent {
  stage: RfidDiagnosticStage;
  timestamp: string;
  context: "REGISTRATION" | "REPLACE" | "ATTENDANCE" | "QUICK_LINK" | "SERVER";
  readerType?: string;
  uidLength?: number;
  cardFrequency?: string;
  status?: string;
  latencyMs?: number;
  errorCode?: string;
}

const MAX_CLIENT_EVENTS = 60;
const recentEvents: RfidDiagnosticEvent[] = [];

/**
 * Mencatat tahapan alur RFID/NFC secara aman tanpa menyimpan token atau data pribadi.
 */
export function recordRfidDiagnostic(
  event: Omit<RfidDiagnosticEvent, "timestamp">,
): RfidDiagnosticEvent {
  const entry: RfidDiagnosticEvent = {
    ...event,
    timestamp: new Date().toISOString(),
  };
  recentEvents.unshift(entry);
  if (recentEvents.length > MAX_CLIENT_EVENTS) {
    recentEvents.length = MAX_CLIENT_EVENTS;
  }
  return entry;
}

export function getRecentRfidDiagnostics(limit = 20): RfidDiagnosticEvent[] {
  return recentEvents.slice(0, limit);
}

export function isWebNfcDeviceReference(deviceId?: string | null): boolean {
  const val = String(deviceId || "").trim().toUpperCase();
  return val === WEB_NFC_DEVICE_ID.toUpperCase() || val === WEB_NFC_DEVICE_CODE;
}

/**
 * Mengubah error teknis PostgreSQL menjadi pesan ramah admin.
 */
export function formatPresensiDbErrorForAdmin(
  error: { code?: string; message?: string } | null | undefined,
): string {
  if (!error) return "Terjadi kesalahan saat menyimpan presensi.";
  const msg = String(error.message || "");
  const code = String(error.code || "");

  if (
    code === "23503" &&
    /presensi_device_id_fk|device_id|attendance_devices/i.test(msg)
  ) {
    return "Perangkat presensi belum terdaftar atau tidak valid. Silakan hubungi administrator.";
  }
  if (/violates foreign key constraint/i.test(msg) && /device_id/i.test(msg)) {
    return "Perangkat presensi belum terdaftar atau tidak valid. Silakan hubungi administrator.";
  }
  if (code === "23505") {
    return "Data presensi sudah tercatat sebelumnya.";
  }
  if (/network|fetch failed|timeout/i.test(msg)) {
    return "Koneksi terganggu. Presensi belum tersimpan. Silakan coba kembali.";
  }
  return msg || "Gagal menyimpan presensi ke database.";
}

/**
 * Helper server/DB: validasi device_id terhadap tabel public.attendance_devices
 * sebelum insert ke presensi atau rfid_scan_logs.
 */
export interface DeviceResolutionResult {
  ok: boolean;
  resolvedDeviceId: string | null;
  fallbackUsed?: boolean;
  warning?: string;
  error?: string;
}

export function isPgDeviceFkError(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!error) return false;
  return (
    error.code === "23503" ||
    /presensi_device_id_fk|rfid_scan_logs_device_id_fkey/i.test(error.message || "")
  );
}
