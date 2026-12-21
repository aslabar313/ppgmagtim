// ============================================================================
// NAME PRONUNCIATION HANDLER & OPTIONAL SUPERADMIN PRONUNCIATION DICTIONARY
// For PPG MaGTIm RFID Attendance (V7)
// - Preserves official database names intact (NEVER mutates generus.nama_lengkap).
// - Handles spaces, hyphens, standard Indonesian dotted abbreviations, and
//   stray special characters safely without deleting or merging syllables.
// - Never reads UIDs, DB IDs, or group codes.
// - Exact V7 gender gratitude phrasing (strictly from DB jenisKelamin):
//     * Laki-laki  : "Jazakallahu khairan."
//     * Perempuan  : "Jazakillahu khairan."
// ============================================================================

import { normalizeGenderForVoice, type VoiceGender } from "@/lib/voiceQueue";

export const PRONUNCIATION_DICT_STORAGE_KEY = "ppg_magtim_rfid_pronunciation_dict_v1";
export const RFID_AUDIO_PREFS_STORAGE_KEY = "ppg_magtim_rfid_audio_prefs_v1";

export interface PronunciationDictionaryEntry {
  key: string; // generusId or lowercase normalized name
  originalName: string;
  spokenAs: string;
  updatedBy: string;
  updatedAt: string;
}

export interface RfidAudioPreferences {
  enabled: boolean;
  volume: number;
  rate: number;
  preferredVoiceName: string;
}

export const DEFAULT_RFID_AUDIO_PREFS: RfidAudioPreferences = {
  enabled: true,
  volume: 1,
  rate: 0.96,
  preferredVoiceName: "",
};

const SAFE_ABBREVIATION_MAP: Record<string, string> = {
  "m.": "Muhammad",
  "muh.": "Muhammad",
  "moh.": "Mohammad",
  "mocham.": "Mochammad",
  "moch.": "Mochammad",
  "abd.": "Abdul",
  "h.": "Haji",
  "hj.": "Hajjah",
};

/**
 * Normalisasi aman nama Generus untuk input TTS tanpa mengubah nama asli di aplikasi/database.
 */
export function normalizeNameForTts(
  rawName: string,
  options?: {
    generusId?: string;
    pronunciationAlias?: string;
    dictionary?: Record<string, PronunciationDictionaryEntry>;
  },
): string {
  const original = String(rawName || "").trim();
  if (!original) return "";

  const dict = options?.dictionary ?? loadPronunciationDictionary();

  // 1. Cek kamus pelafalan Superadmin berdasarkan generusId atau nama exact (case-insensitive)
  if (options?.generusId && dict[options.generusId]?.spokenAs?.trim()) {
    return cleanSpokenText(dict[options.generusId].spokenAs);
  }
  const lowerOriginal = original.toLowerCase();
  if (dict[lowerOriginal]?.spokenAs?.trim()) {
    return cleanSpokenText(dict[lowerOriginal].spokenAs);
  }

  // 2. Gunakan pronunciationAlias resmi dari tabel generus bila tersedia
  const alias = String(options?.pronunciationAlias || "").trim();
  if (alias) {
    return cleanSpokenText(alias);
  }

  // 3. Normalisasi teknis aman pada nama asli (tanpa menghapus suku kata atau menggabung kata)
  return cleanSpokenText(original);
}

function cleanSpokenText(input: string): string {
  let out = input
    // Hapus karakter teknis non-ucapan (JANGAN hapus spasi atau apostrof wajar)
    .replace(/[#|/_\\[\]{}<>~`^*@+=]+/g, " ")
    // Ganti tanda hubung menjadi spasi agar TTS membaca kedua kata secara jernih (Al-Fatih -> Al Fatih)
    .replace(/[-–—]+/g, " ")
    // Rapikan spasi ganda
    .replace(/\s+/g, " ")
    .trim();

  // Perluas singkatan nama Indonesia yang jelas bertanda titik (M. / Muh. / Abd. / H. / Hj.)
  const tokens = out.split(" ").map((tok) => {
    const cleanLower = tok.toLowerCase();
    if (SAFE_ABBREVIATION_MAP[cleanLower]) {
      return SAFE_ABBREVIATION_MAP[cleanLower];
    }
    return tok.replace(/[.,;:"!?()]+$/g, "").replace(/^[.,;:"!?()]+/g, "");
  });

  out = tokens.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  return out;
}

/**
 * Ucapan syukur resmi V7 khusus notifikasi Presensi RFID.
 * STRICT: Jenis kelamin wajib berasal dari database Generus (tidak pernah ditebak dari nama!).
 */
export function buildRfidGenderGratitude(jenisKelamin?: VoiceGender): string {
  const g = normalizeGenderForVoice(jenisKelamin);
  if (g === "L") return "Jazakallahu khairan.";
  if (g === "P") return "Jazakillahu khairan.";
  return "";
}

/**
 * Format lengkap notifikasi suara keberhasilan Presensi RFID (V7):
 *   - Laki-laki : "Alhamdulillah, [NAMA GENERUS] berhasil melakukan presensi. Jazakallahu khairan."
 *   - Perempuan : "Alhamdulillah, [NAMA GENERUS] berhasil melakukan presensi. Jazakillahu khairan."
 */
export function buildRfidSuccessVoiceText(params: {
  namaLengkap: string;
  generusId?: string;
  pronunciationAlias?: string;
  jenisKelamin?: VoiceGender;
  dictionary?: Record<string, PronunciationDictionaryEntry>;
}): string {
  const parts = buildRfidSuccessSpeechParts(params);
  return parts.join(" ");
}

/**
 * Mengembalikan potongan kalimat berjeda alami agar Web Speech API membaca nama
 * secara utuh dan jelas tanpa memotong suku kata pada frasa penutup.
 */
export function buildRfidSuccessSpeechParts(params: {
  namaLengkap: string;
  generusId?: string;
  pronunciationAlias?: string;
  jenisKelamin?: VoiceGender;
  dictionary?: Record<string, PronunciationDictionaryEntry>;
}): string[] {
  const spokenName = normalizeNameForTts(params.namaLengkap, {
    generusId: params.generusId,
    pronunciationAlias: params.pronunciationAlias,
    dictionary: params.dictionary,
  });

  const mainLine = spokenName
    ? `Alhamdulillah, ${spokenName} berhasil melakukan presensi.`
    : "Alhamdulillah, presensi berhasil.";
  const thanks = buildRfidGenderGratitude(params.jenisKelamin);
  return thanks ? [mainLine, thanks] : [mainLine];
}

// ============================================================================
// PENYIMPANAN KAMUS PELAFALAN & PREFERENSI AUDIO RFID (SUPERADMIN)
// Tidak mengubah skema database utama & tidak mengubah identitas Generus.
// ============================================================================

export function loadPronunciationDictionary(): Record<string, PronunciationDictionaryEntry> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(PRONUNCIATION_DICT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, PronunciationDictionaryEntry>)
      : {};
  } catch {
    return {};
  }
}

export function savePronunciationEntry(params: {
  key: string;
  originalName: string;
  spokenAs: string;
  updatedBy: string;
}): Record<string, PronunciationDictionaryEntry> {
  const dict = loadPronunciationDictionary();
  const cleanKey = params.key.trim().toLowerCase();
  const cleanSpoken = params.spokenAs.trim();
  if (!cleanKey) return dict;
  if (!cleanSpoken) {
    delete dict[cleanKey];
  } else {
    dict[cleanKey] = {
      key: cleanKey,
      originalName: params.originalName.trim(),
      spokenAs: cleanSpoken,
      updatedBy: params.updatedBy,
      updatedAt: new Date().toISOString(),
    };
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(PRONUNCIATION_DICT_STORAGE_KEY, JSON.stringify(dict));
    } catch {
      // Ignore storage quota error
    }
  }
  return dict;
}

export function deletePronunciationEntry(
  key: string,
): Record<string, PronunciationDictionaryEntry> {
  const dict = loadPronunciationDictionary();
  delete dict[key.trim().toLowerCase()];
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(PRONUNCIATION_DICT_STORAGE_KEY, JSON.stringify(dict));
    } catch {
      // Ignore
    }
  }
  return dict;
}

export function loadRfidAudioPreferences(): RfidAudioPreferences {
  if (typeof window === "undefined") return { ...DEFAULT_RFID_AUDIO_PREFS };
  try {
    const raw = window.localStorage.getItem(RFID_AUDIO_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_RFID_AUDIO_PREFS };
    const parsed = JSON.parse(raw) as Partial<RfidAudioPreferences>;
    return {
      enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : true,
      volume:
        typeof parsed.volume === "number" && Number.isFinite(parsed.volume)
          ? Math.max(0, Math.min(1, parsed.volume))
          : 1,
      rate:
        typeof parsed.rate === "number" && Number.isFinite(parsed.rate)
          ? Math.max(0.8, Math.min(1.15, parsed.rate))
          : 0.96,
      preferredVoiceName: String(parsed.preferredVoiceName || ""),
    };
  } catch {
    return { ...DEFAULT_RFID_AUDIO_PREFS };
  }
}

export function saveRfidAudioPreferences(next: RfidAudioPreferences): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      RFID_AUDIO_PREFS_STORAGE_KEY,
      JSON.stringify({
        enabled: Boolean(next.enabled),
        volume: Math.max(0, Math.min(1, next.volume)),
        rate: Math.max(0.8, Math.min(1.15, next.rate)),
        preferredVoiceName: String(next.preferredVoiceName || ""),
      }),
    );
  } catch {
    // Ignore
  }
}
