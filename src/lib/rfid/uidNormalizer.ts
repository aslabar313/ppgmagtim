// ============================================================================
// RFID / NFC UID NORMALIZER & DUAL-FREQUENCY METADATA
// Mendukung kedua frekuensi kartu secara kanonis:
//   - 13.56 MHz (NFC / MIFARE Classic / NTAG / ISO 14443-A/B) -> umum format HEX
//   - 125 kHz   (EM4100 / TK4100 via USB HID / ESP32 RDM6300) -> umum 10-digit DEC
// PENTING:
//   - Tidak pernah membalik urutan byte (endianness) secara sembarangan.
//   - UID standar BUKAN bukti autentikasi kriptografis (rentan cloning pada chip tanpa auth).
// ============================================================================

export type CardFrequencyBand = "13.56MHZ" | "125KHZ" | "UNKNOWN";
export type CardUidFormat = "HEX" | "DEC" | "RAW";
export type RfidReaderType =
  | "WEB_NFC"
  | "ANDROID_NATIVE_NFC"
  | "USB_HID"
  | "IOT_GATEWAY"
  | "MANUAL_ADMIN"
  | "UNKNOWN";

export interface NormalizedRfidUid {
  ok: boolean;
  raw: string;
  normalized: string;
  uidFormat: CardUidFormat;
  cardFrequency: CardFrequencyBand;
  error?: string;
}

/**
 * Normalisasi UID kartu RFID/NFC secara konsisten:
 * - Menghapus spasi, titik dua (:), dan tanda hubung (-)
 * - Huruf kapital untuk representasi hexadecimal
 * - Mempertahankan leading zero untuk UID desimal (mis. 0012345678)
 * - Tidak mengubah urutan byte (endianness)
 */
export function normalizeRfidUid(
  rawInput: string | null | undefined,
  options?: {
    frequencyHint?: CardFrequencyBand;
    readerType?: RfidReaderType;
  },
): NormalizedRfidUid {
  const raw = String(rawInput ?? "").trim();
  if (!raw) {
    return {
      ok: false,
      raw: "",
      normalized: "",
      uidFormat: "RAW",
      cardFrequency: options?.frequencyHint || "UNKNOWN",
      error: "UID kartu tidak boleh kosong.",
    };
  }

  // Tolak karakter selain alfanumerik dan separator umum (:, -, spasi)
  if (!/^[A-Za-z0-9:\-\s]+$/.test(raw)) {
    return {
      ok: false,
      raw,
      normalized: "",
      uidFormat: "RAW",
      cardFrequency: options?.frequencyHint || "UNKNOWN",
      error: "UID kartu hanya boleh berisi huruf, angka, atau pemisah (: - spasi).",
    };
  }

  const normalized = raw.replace(/[:\-\s]+/g, "").toUpperCase();
  if (normalized.length < 4 || normalized.length > 32) {
    return {
      ok: false,
      raw,
      normalized,
      uidFormat: "RAW",
      cardFrequency: options?.frequencyHint || "UNKNOWN",
      error: "Panjang UID kartu harus antara 4 hingga 32 karakter.",
    };
  }

  const isOnlyDigits = /^\d+$/.test(normalized);
  const isHexChars = /^[0-9A-F]+$/.test(normalized);
  const hasColonHexHint = raw.includes(":") && isHexChars;

  let uidFormat: CardUidFormat = "RAW";
  if (hasColonHexHint) {
    uidFormat = "HEX";
  } else if (isOnlyDigits && normalized.length >= 8 && normalized.length <= 12 && options?.readerType !== "WEB_NFC" && options?.readerType !== "ANDROID_NATIVE_NFC") {
    uidFormat = "DEC";
  } else if (isHexChars) {
    uidFormat = "HEX";
  } else {
    uidFormat = "RAW";
  }

  let cardFrequency: CardFrequencyBand = options?.frequencyHint || "UNKNOWN";
  if (cardFrequency === "UNKNOWN") {
    if (options?.readerType === "WEB_NFC" || options?.readerType === "ANDROID_NATIVE_NFC") {
      cardFrequency = "13.56MHZ";
    } else if (hasColonHexHint || (/[A-F]/.test(normalized) && isHexChars)) {
      cardFrequency = "13.56MHZ";
    } else if (uidFormat === "DEC" && normalized.length === 10) {
      cardFrequency = "125KHZ";
    }
  }

  return {
    ok: true,
    raw,
    normalized,
    uidFormat,
    cardFrequency,
  };
}

export function formatCardFrequencyLabel(freq?: CardFrequencyBand | string | null): string {
  if (freq === "13.56MHZ") return "13.56 MHz (NFC)";
  if (freq === "125KHZ") return "125 kHz (RFID)";
  return "Belum Diketahui";
}

export function formatReaderTypeLabel(reader?: RfidReaderType | string | null): string {
  switch (reader) {
    case "WEB_NFC":
      return "NFC HP (Web NFC)";
    case "ANDROID_NATIVE_NFC":
      return "NFC Android Native";
    case "USB_HID":
      return "USB RFID Reader";
    case "IOT_GATEWAY":
      return "Gateway IoT (ESP32/MCU)";
    case "MANUAL_ADMIN":
      return "Input Manual Admin";
    default:
      return "Reader Standar";
  }
}

export function areRfidUidsEqual(a?: string | null, b?: string | null): boolean {
  const na = normalizeRfidUid(a);
  const nb = normalizeRfidUid(b);
  if (!na.ok || !nb.ok) return false;
  return na.normalized === nb.normalized;
}
