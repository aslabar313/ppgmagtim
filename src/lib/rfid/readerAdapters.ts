// ============================================================================
// RFID / NFC READER ADAPTERS (Decoupled from Business Logic)
//   1. WebNfcAdapter          -> Android Chrome NFC 13.56 MHz (NDEFReader API)
//   2. UsbHidAdapter helpers  -> Deteksi input cepat keyboard-emulation reader
//   3. Device capability info -> Pesan jujur untuk iPhone Safari / Desktop / 125 kHz
// ============================================================================

import {
  normalizeRfidUid,
  type CardFrequencyBand,
  type CardUidFormat,
  type RfidReaderType,
} from "./uidNormalizer";

export interface RfidReadEvent {
  rawUid: string;
  normalizedUid: string;
  uidFormat: CardUidFormat;
  cardFrequency: CardFrequencyBand;
  readerType: RfidReaderType;
  cardType?: string;
  readLatencyMs?: number;
  readAt: string;
}

export interface WebNfcCapability {
  supported: boolean;
  isAndroid: boolean;
  isIos: boolean;
  isSecureContext: boolean;
  reason: string;
}

interface NdefReadingEventLike {
  serialNumber?: string;
  message?: { records?: Array<{ recordType?: string }> };
}

interface NdefReaderLike {
  scan: (options?: { signal?: AbortSignal }) => Promise<void>;
  onreading: ((ev: NdefReadingEventLike) => void) | null;
  onreadingerror: (() => void) | null;
}

type NdefReaderConstructor = new () => NdefReaderLike;

export function detectWebNfcCapability(): WebNfcCapability {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return {
      supported: false,
      isAndroid: false,
      isIos: false,
      isSecureContext: false,
      reason: "Pembacaan NFC hanya tersedia di browser perangkat.",
    };
  }

  const ua = navigator.userAgent || "";
  const isAndroid = /Android/i.test(ua);
  const isIos = /iPhone|iPad|iPod/i.test(ua);
  const isSecureContext = Boolean(window.isSecureContext);
  const hasNdef = "NDEFReader" in window;

  if (isIos) {
    return {
      supported: false,
      isAndroid,
      isIos,
      isSecureContext,
      reason:
        "Safari/iPhone tidak mendukung Web NFC di browser. Gunakan USB RFID Reader, Gateway ESP32 (/api/rfid-scan), atau input UID manual sesuai kewenangan.",
    };
  }

  if (!isSecureContext) {
    return {
      supported: false,
      isAndroid,
      isIos,
      isSecureContext,
      reason: "Web NFC memerlukan koneksi HTTPS agar dapat membaca kartu.",
    };
  }

  if (!hasNdef) {
    return {
      supported: false,
      isAndroid,
      isIos,
      isSecureContext,
      reason: isAndroid
        ? "Browser ini belum mendukung Web NFC. Gunakan Chrome terbaru di Android atau gunakan USB RFID Reader / Gateway IoT."
        : "Perangkat/desktop tidak memiliki Web NFC. Gunakan USB RFID Reader (125 kHz / 13.56 MHz) atau Gateway IoT.",
    };
  }

  return {
    supported: true,
    isAndroid,
    isIos,
    isSecureContext,
    reason:
      "Web NFC aktif untuk kartu 13.56 MHz (MIFARE/NTAG). Kartu 125 kHz tetap memerlukan USB/IoT Reader.",
  };
}

export interface ActiveNfcScanSession {
  stop: () => void;
}

/**
 * Memulai sesi pemindaian NFC 13.56 MHz melalui Web NFC API (Android Chrome).
 * Wajib dipanggil dari event klik pengguna dan dihentikan saat keluar halaman.
 */
export async function startWebNfcScanSession(handlers: {
  onRead: (ev: RfidReadEvent) => void;
  onError: (message: string, code: "UNSUPPORTED" | "PERMISSION_DENIED" | "READ_ERROR" | "ABORTED") => void;
}): Promise<ActiveNfcScanSession | null> {
  const cap = detectWebNfcCapability();
  if (!cap.supported) {
    handlers.onError(cap.reason, "UNSUPPORTED");
    return null;
  }

  const NDEFReaderCtor = (window as unknown as { NDEFReader?: NdefReaderConstructor }).NDEFReader;
  if (!NDEFReaderCtor) {
    handlers.onError("API NDEFReader tidak ditemukan pada browser ini.", "UNSUPPORTED");
    return null;
  }

  const controller = new AbortController();
  const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  let stopped = false;

  try {
    const reader = new NDEFReaderCtor();
    reader.onreadingerror = () => {
      if (stopped) return;
      handlers.onError(
        "Kartu tidak terbaca. Pastikan kartu 13.56 MHz ditempelkan tepat di area NFC belakang HP lalu coba lagi.",
        "READ_ERROR",
      );
    };
    reader.onreading = (event) => {
      if (stopped) return;
      const serial = String(event?.serialNumber || "").trim();
      const norm = normalizeRfidUid(serial, {
        frequencyHint: "13.56MHZ",
        readerType: "WEB_NFC",
      });
      if (!norm.ok) {
        handlers.onError(
          norm.error || "UID kartu tidak dapat dibaca. Silakan tempelkan ulang kartu.",
          "READ_ERROR",
        );
        return;
      }
      const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
      const recCount = event?.message?.records?.length || 0;
      handlers.onRead({
        rawUid: serial,
        normalizedUid: norm.normalized,
        uidFormat: norm.uidFormat,
        cardFrequency: "13.56MHZ",
        readerType: "WEB_NFC",
        cardType: recCount > 0 ? "NFC-NDEF" : "ISO14443-A/B (UID)",
        readLatencyMs: Math.max(1, Math.round(nowMs - startedAt)),
        readAt: new Date().toISOString(),
      });
    };

    await reader.scan({ signal: controller.signal });

    return {
      stop: () => {
        if (stopped) return;
        stopped = true;
        try {
          controller.abort();
        } catch {
          // ignore abort error
        }
      },
    };
  } catch (err) {
    if (controller.signal.aborted) {
      handlers.onError("Pemindaian NFC dihentikan.", "ABORTED");
      return null;
    }
    const isDenied =
      err instanceof Error &&
      (err.name === "NotAllowedError" || err.name === "SecurityError");
    handlers.onError(
      isDenied
        ? "Izin NFC ditolak atau fitur NFC HP belum diaktifkan. Nyalakan NFC di Pengaturan HP lalu coba lagi."
        : err instanceof Error
          ? `Gagal memulai scan NFC: ${err.message}`
          : "Gagal mengaktifkan NFC pada perangkat ini.",
      isDenied ? "PERMISSION_DENIED" : "READ_ERROR",
    );
    return null;
  }
}

/**
 * Tracker cooldown/deduplikasi tap kartu untuk mencegah 1 kali tempel tercatat ganda,
 * sambil tetap memproses dua kartu berbeda yang ditempelkan berurutan dengan cepat.
 */
export class RfidTapDeduplicator {
  private lastByKey = new Map<string, number>();

  public shouldAccept(uidNormalized: string, eventId: string, cooldownMs = 2500): boolean {
    const key = `${eventId}::${uidNormalized}`;
    const now = Date.now();
    const prev = this.lastByKey.get(key) || 0;
    if (now - prev < cooldownMs) {
      return false;
    }
    this.lastByKey.set(key, now);
    if (this.lastByKey.size > 200) {
      const oldestKey = this.lastByKey.keys().next().value;
      if (oldestKey) this.lastByKey.delete(oldestKey);
    }
    return true;
  }

  public clear(): void {
    this.lastByKey.clear();
  }
}
