// ============================================================================
// SMART COLUMN MAPPER, NORMALIZER & FILE SECURITY VALIDATOR
// ============================================================================

import { validateDateOfBirth, getJakartaTodayIso } from "./ageAndPeriod";
import { ALL_JAMAAH_STATUSES, type ImportFileType, type JamaahImportTargetField, type JamaahStatus } from "./types";

export const MAX_IMPORT_FILE_BYTES = 20 * 1024 * 1024; // 20 MB configurable limit

export const IMPORT_TARGET_FIELDS: Array<{
  key: JamaahImportTargetField;
  label: string;
  required: boolean;
  description: string;
}> = [
  { key: "namaLengkap", label: "Nama Lengkap", required: true, description: "Wajib diisi" },
  { key: "jenisKelamin", label: "Jenis Kelamin", required: true, description: "Laki-laki / Perempuan" },
  { key: "tanggalLahir", label: "Tanggal Lahir", required: true, description: "Sumber perhitungan usia & kategori" },
  { key: "desaInternal", label: "Desa Internal", required: false, description: "Relasi ke master desa" },
  { key: "kelompok", label: "Kelompok", required: true, description: "Relasi ke master kelompok" },
  { key: "namaSekolah", label: "Nama Sekolah", required: false, description: "Opsional" },
  { key: "pendidikan", label: "Pendidikan", required: false, description: "Opsional (SD/SMP/SMA/dll)" },
  { key: "kelas", label: "Kelas", required: false, description: "Opsional" },
  { key: "statusJamaah", label: "Status Jama'ah", required: false, description: "Default Aktif jika kosong" },
  { key: "whatsappOrangTua", label: "Nomor HP / WhatsApp", required: false, description: "Opsional (08...)" },
  { key: "alamat", label: "Alamat", required: false, description: "Opsional" },
  { key: "namaOrangTua", label: "Nama Orang Tua / Wali", required: false, description: "Opsional" },
  { key: "nisInternal", label: "NIS Internal", required: false, description: "Dibuat otomatis jika kosong" },
  { key: "rfidUid", label: "UID RFID", required: false, description: "Opsional" },
  { key: "catatan", label: "Catatan", required: false, description: "Opsional" },
];

export type ColumnMappingMap = Partial<Record<JamaahImportTargetField, number>>;

export interface AutoColumnMappingResult {
  headerRowIndex: number;
  headers: string[];
  mapping: ColumnMappingMap;
  confidenceByField: Partial<Record<JamaahImportTargetField, number>>;
  ambiguousHeaders: Array<{ columnIndex: number; header: string; candidates: JamaahImportTargetField[] }>;
  missingRequiredFields: JamaahImportTargetField[];
}

export interface FileSecurityCheckResult {
  valid: boolean;
  fileType?: ImportFileType;
  extension?: string;
  error?: string;
}

const EXTENSION_TYPE_MAP: Record<string, ImportFileType> = {
  xlsx: "EXCEL",
  xls: "EXCEL",
  csv: "CSV",
  pdf: "PDF",
  jpg: "IMAGE",
  jpeg: "IMAGE",
  png: "IMAGE",
  webp: "IMAGE",
};

const ALLOWED_MIMES_BY_TYPE: Record<ImportFileType, string[]> = {
  EXCEL: [
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-excel",
    "application/octet-stream",
    "",
  ],
  CSV: ["text/csv", "application/csv", "text/plain", "application/vnd.ms-excel", ""],
  PDF: ["application/pdf", "application/x-pdf", "application/octet-stream", ""],
  IMAGE: ["image/jpeg", "image/jpg", "image/png", "image/webp", ""],
};

export function validateImportFileSecurity(params: {
  fileName: string;
  mimeType?: string;
  sizeBytes: number;
  headerBytes?: Uint8Array;
  maxBytes?: number;
}): FileSecurityCheckResult {
  const maxBytes = params.maxBytes ?? MAX_IMPORT_FILE_BYTES;
  const cleanName = (params.fileName || "").trim();
  const ext = cleanName.split(".").pop()?.toLowerCase() || "";
  const fileType = EXTENSION_TYPE_MAP[ext];

  if (!fileType) {
    return {
      valid: false,
      error: `Format file '.${ext || "unknown"}' tidak didukung. Gunakan .xlsx, .xls, .csv, .pdf, .jpg, .jpeg, .png, atau .webp.`,
    };
  }

  if (params.sizeBytes <= 0) {
    return { valid: false, error: "File kosong (0 byte) atau rusak." };
  }

  if (params.sizeBytes > maxBytes) {
    const mb = (maxBytes / (1024 * 1024)).toFixed(0);
    return { valid: false, error: `Ukuran file melebihi batas maksimal ${mb} MB.` };
  }

  const mime = (params.mimeType || "").toLowerCase().trim();
  const allowedMimes = ALLOWED_MIMES_BY_TYPE[fileType];
  if (mime && !allowedMimes.includes(mime)) {
    return {
      valid: false,
      error: `MIME type '${mime}' tidak sesuai dengan ekstensi '.${ext}'.`,
    };
  }

  if (params.headerBytes && params.headerBytes.length >= 4) {
    const b = params.headerBytes;
    if (ext === "pdf") {
      const sig = String.fromCharCode(b[0], b[1], b[2], b[3]);
      if (sig !== "%PDF") {
        return { valid: false, error: "Signature file bukan dokumen PDF yang valid (%PDF tidak ditemukan)." };
      }
    } else if (ext === "xlsx") {
      // ZIP header PK\x03\x04
      if (!(b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05))) {
        return { valid: false, error: "Signature file .xlsx tidak valid atau file rusak." };
      }
    } else if (ext === "png") {
      if (!(b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47)) {
        return { valid: false, error: "Signature gambar PNG tidak valid." };
      }
    } else if (ext === "jpg" || ext === "jpeg") {
      if (!(b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)) {
        return { valid: false, error: "Signature gambar JPEG tidak valid." };
      }
    } else if (ext === "webp" && b.length >= 12) {
      const riff = String.fromCharCode(b[0], b[1], b[2], b[3]);
      const webp = String.fromCharCode(b[8], b[9], b[10], b[11]);
      if (riff !== "RIFF" || webp !== "WEBP") {
        return { valid: false, error: "Signature gambar WebP tidak valid." };
      }
    }
  }

  return { valid: true, fileType, extension: ext };
}

function normalizeHeaderToken(h: string): string {
  return (h || "")
    .toLowerCase()
    .replace(/['"`]/g, "")
    .replace(/[^a-z0-9\s/]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const FIELD_HEADER_RULES: Array<{
  field: JamaahImportTargetField;
  exact: string[];
  includes: string[];
  excludes?: string[];
}> = [
  {
    field: "namaLengkap",
    exact: ["nama", "nama lengkap", "nama jamaah", "nama jama ah", "full name", "nama santri", "nama generus", "nama peserta"],
    includes: ["nama lengkap", "nama jama", "full name", "nama santri", "nama generus"],
    excludes: ["orang tua", "wali", "ortu", "ayah", "ibu", "sekolah", "kelompok", "desa"],
  },
  {
    field: "jenisKelamin",
    exact: ["jk", "j k", "l/p", "lp", "gender", "jenis kelamin", "kelamin", "sex"],
    includes: ["jenis kelamin", "gender", "kelamin"],
  },
  {
    field: "tanggalLahir",
    exact: ["ttl", "tanggal lahir", "tgl lahir", "dob", "birth date", "birthdate", "tgl lhr", "tgllahir"],
    includes: ["tanggal lahir", "tgl lahir", "birth", "ttl"],
  },
  {
    field: "desaInternal",
    exact: ["desa", "desa internal", "wilayah", "nama desa", "desa/wilayah"],
    includes: ["desa internal", "nama desa"],
  },
  {
    field: "kelompok",
    exact: ["kelompok", "grup", "group", "kelompok binaan", "nama kelompok", "tpq", "unit kelompok"],
    includes: ["kelompok", "group", "grup"],
    excludes: ["status"],
  },
  {
    field: "namaSekolah",
    exact: ["sekolah", "nama sekolah", "asal sekolah", "school"],
    includes: ["sekolah", "school"],
  },
  {
    field: "pendidikan",
    exact: ["pendidikan", "jenjang", "jenjang pendidikan", "pendidikan formal"],
    includes: ["pendidikan", "jenjang"],
  },
  {
    field: "kelas",
    exact: ["kelas", "kls", "class", "tingkat"],
    includes: ["kelas"],
  },
  {
    field: "statusJamaah",
    exact: ["status", "status jamaah", "status jama ah", "keaktifan", "status keaktifan"],
    includes: ["status jama", "keaktifan"],
  },
  {
    field: "whatsappOrangTua",
    exact: ["no hp", "nomor hp", "hp", "no wa", "nomor wa", "whatsapp", "wa", "telepon", "telp", "no telp", "handphone", "kontak"],
    includes: ["whatsapp", "telepon", "no hp", "nomor hp", "no wa", "nomor wa", "handphone"],
  },
  {
    field: "alamat",
    exact: ["alamat", "alamat lengkap", "domisili", "address", "tempat tinggal"],
    includes: ["alamat", "domisili", "address"],
  },
  {
    field: "namaOrangTua",
    exact: ["orang tua", "nama orang tua", "wali", "nama wali", "ortu", "nama ortu", "ayah", "ibu"],
    includes: ["orang tua", "nama wali", "ortu"],
    excludes: ["wa", "hp", "telepon", "telp", "nomor"],
  },
  {
    field: "nisInternal",
    exact: ["nis", "nis internal", "nomor induk", "no induk", "kode jamaah"],
    includes: ["nis"],
  },
  {
    field: "rfidUid",
    exact: ["rfid", "uid rfid", "rfid uid", "kartu rfid"],
    includes: ["rfid"],
  },
  {
    field: "catatan",
    exact: ["catatan", "note", "notes"],
    includes: ["catatan"],
  },
];

function scoreHeaderForField(header: string): Array<{ field: JamaahImportTargetField; score: number }> {
  const clean = normalizeHeaderToken(header);
  if (!clean) return [];
  const matches: Array<{ field: JamaahImportTargetField; score: number }> = [];

  for (const rule of FIELD_HEADER_RULES) {
    if (rule.excludes?.some((ex) => clean.includes(ex))) continue;
    if (rule.exact.includes(clean)) {
      matches.push({ field: rule.field, score: 1.0 });
      continue;
    }
    if (rule.includes.some((inc) => clean.includes(inc))) {
      matches.push({ field: rule.field, score: 0.85 });
      continue;
    }
  }

  // Fallback for exact "nama" if not already matched
  if (clean === "nama" && !matches.some((m) => m.field === "namaLengkap")) {
    matches.push({ field: "namaLengkap", score: 0.9 });
  }

  return matches.sort((a, b) => b.score - a.score);
}

/**
 * Automatically locates the most likely header row in raw extracted rows
 * (handles title banners above the actual table header).
 */
export function detectHeaderRowIndex(rawRows: string[][]): number {
  if (!rawRows.length) return 0;
  let bestIdx = 0;
  let bestScore = -1;
  const maxScan = Math.min(rawRows.length, 15);

  for (let r = 0; r < maxScan; r++) {
    const row = rawRows[r] || [];
    const nonEmptyCells = row.map((c) => (c || "").trim()).filter(Boolean);
    if (nonEmptyCells.length < 2) continue;

    let recognizedCount = 0;
    let totalScore = 0;
    const seenFields = new Set<JamaahImportTargetField>();

    for (const cell of row) {
      const candidates = scoreHeaderForField(cell || "");
      if (candidates.length > 0 && !seenFields.has(candidates[0].field)) {
        seenFields.add(candidates[0].field);
        recognizedCount++;
        totalScore += candidates[0].score;
      }
    }

    // Penalize rows that look like actual data (contain dates or phone numbers)
    const hasDataSignals = nonEmptyCells.some(
      (c) => /^\d{4}-\d{2}-\d{2}$/.test(c) || /^08\d{7,}$/.test(c.replace(/\D/g, ""))
    );
    const effectiveScore = recognizedCount * 2 + totalScore - (hasDataSignals ? 3 : 0);

    if (recognizedCount >= 2 && effectiveScore > bestScore) {
      bestScore = effectiveScore;
      bestIdx = r;
    }
  }

  return bestIdx;
}

export function autoMapColumns(rawRows: string[][], overrideHeaderRowIndex?: number): AutoColumnMappingResult {
  const headerRowIndex = overrideHeaderRowIndex ?? detectHeaderRowIndex(rawRows);
  const rawHeaders = rawRows[headerRowIndex] || [];
  const headers = rawHeaders.map((h, i) => (h || "").trim() || `Kolom ${i + 1}`);

  const mapping: ColumnMappingMap = {};
  const confidenceByField: Partial<Record<JamaahImportTargetField, number>> = {};
  const ambiguousHeaders: Array<{ columnIndex: number; header: string; candidates: JamaahImportTargetField[] }> = [];
  const usedCols = new Set<number>();

  // Pass 1: score every header
  const colCandidates = headers.map((h, colIdx) => ({
    colIdx,
    header: h,
    candidates: scoreHeaderForField(h),
  }));

  // Pass 2: assign unambiguous high-confidence matches first
  for (const item of colCandidates) {
    if (item.candidates.length === 0) continue;
    const top = item.candidates[0];
    const second = item.candidates[1];

    // If two different fields tie closely, do NOT force automatic mapping
    if (second && Math.abs(top.score - second.score) < 0.1) {
      ambiguousHeaders.push({
        columnIndex: item.colIdx,
        header: item.header,
        candidates: item.candidates.map((c) => c.field),
      });
      continue;
    }

    if (top.score >= 0.8 && mapping[top.field] === undefined && !usedCols.has(item.colIdx)) {
      mapping[top.field] = item.colIdx;
      confidenceByField[top.field] = top.score;
      usedCols.add(item.colIdx);
    }
  }

  const missingRequiredFields = IMPORT_TARGET_FIELDS.filter(
    (f) => f.required && mapping[f.key] === undefined
  ).map((f) => f.key);

  return {
    headerRowIndex,
    headers,
    mapping,
    confidenceByField,
    ambiguousHeaders,
    missingRequiredFields,
  };
}

const MONTH_MAP_ID_EN: Record<string, number> = {
  jan: 1, januari: 1, january: 1,
  feb: 2, peb: 2, februari: 2, pebruari: 2, february: 2,
  mar: 3, maret: 3, march: 3,
  apr: 4, april: 4,
  mei: 5, may: 5,
  jun: 6, juni: 6, june: 6,
  jul: 7, juli: 7, july: 7,
  agu: 8, agt: 8, agustus: 8, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  okt: 10, oktober: 10, oct: 10, october: 10,
  nov: 11, nop: 11, november: 11, nopember: 11,
  des: 12, dec: 12, desember: 12, december: 12,
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function buildValidatedIso(y: number, m: number, d: number, referenceDateIso: string): {
  iso: string;
  valid: boolean;
  reason?: string;
} {
  const iso = `${y}-${pad2(m)}-${pad2(d)}`;
  const check = validateDateOfBirth(iso, referenceDateIso);
  if (!check.valid) {
    return { iso, valid: false, reason: check.reason || "Tanggal lahir tidak valid" };
  }
  return { iso, valid: true };
}

/**
 * Normalizes Excel serial numbers, ISO strings, DD/MM/YYYY, DD-MM-YYYY,
 * Indonesian/English month names, and combined TTL strings ("Magetan, 15 Agustus 2012").
 * NEVER invents a fake fallback date when invalid.
 */
export function parseFlexibleDateToIso(
  rawInput: unknown,
  referenceDateIso: string = getJakartaTodayIso()
): { iso: string; valid: boolean; reason?: string } {
  if (rawInput === null || rawInput === undefined) {
    return { iso: "", valid: false, reason: "Tanggal lahir kosong" };
  }

  if (rawInput instanceof Date && !Number.isNaN(rawInput.getTime())) {
    const y = rawInput.getFullYear();
    const m = rawInput.getMonth() + 1;
    const d = rawInput.getDate();
    return buildValidatedIso(y, m, d, referenceDateIso);
  }

  // Excel serial number (days since 1899-12-30)
  if (typeof rawInput === "number" && Number.isFinite(rawInput) && rawInput > 1000 && rawInput < 100000) {
    const utcMs = Date.UTC(1899, 11, 30) + Math.round(rawInput) * 86400 * 1000;
    const dt = new Date(utcMs);
    return buildValidatedIso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate(), referenceDateIso);
  }

  let str = String(rawInput).trim();
  if (!str) return { iso: "", valid: false, reason: "Tanggal lahir kosong" };

  // Handle pure numeric Excel serial string e.g. "41136"
  if (/^\d{5}$/.test(str)) {
    const serial = Number(str);
    if (serial > 1000 && serial < 90000) {
      const utcMs = Date.UTC(1899, 11, 30) + serial * 86400 * 1000;
      const dt = new Date(utcMs);
      return buildValidatedIso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate(), referenceDateIso);
    }
  }

  // Strip birthplace prefix in TTL like "Magetan, 15-08-2012" or "Magetan / 15 Agustus 2012"
  if (str.includes(",")) {
    const parts = str.split(",");
    const candidate = parts[parts.length - 1].trim();
    if (/\d/.test(candidate)) str = candidate;
  } else if (/[a-zA-Z]+\s*\/\s*\d/.test(str)) {
    const idx = str.indexOf("/");
    str = str.slice(idx + 1).trim();
  }

  // ISO YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = str.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (isoMatch) {
    return buildValidatedIso(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]), referenceDateIso);
  }

  // DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY
  const dmyMatch = str.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (dmyMatch) {
    let day = Number(dmyMatch[1]);
    let month = Number(dmyMatch[2]);
    let year = Number(dmyMatch[3]);
    if (year < 100) year += year >= 30 ? 1900 : 2000;
    // If month > 12 and day <= 12, it was likely MM/DD/YYYY from US Excel locale
    if (month > 12 && day <= 12) {
      [day, month] = [month, day];
    }
    return buildValidatedIso(year, month, day, referenceDateIso);
  }

  // Named month: "15 Agustus 2012" or "15-Agu-2012"
  const namedMatch = str.match(/^(\d{1,2})[\s-]+([a-zA-Z]+)[\s,-]+(\d{2,4})$/);
  if (namedMatch) {
    const day = Number(namedMatch[1]);
    const monKey = namedMatch[2].toLowerCase();
    const month = MONTH_MAP_ID_EN[monKey];
    let year = Number(namedMatch[3]);
    if (year < 100) year += year >= 30 ? 1900 : 2000;
    if (month) {
      return buildValidatedIso(year, month, day, referenceDateIso);
    }
  }

  return { iso: "", valid: false, reason: `Format tanggal '${str}' tidak dikenali` };
}

export function normalizeGenderValue(raw?: string | null): "Laki-laki" | "Perempuan" | "" {
  const clean = (raw || "").trim().toLowerCase().replace(/[^a-z-]/g, "");
  if (!clean) return "";
  if (["l", "lk", "laki", "laki-laki", "lakilaki", "pria", "putra", "m", "male", "cowok"].includes(clean)) {
    return "Laki-laki";
  }
  if (["p", "pr", "perempuan", "wanita", "putri", "f", "female", "cewek"].includes(clean)) {
    return "Perempuan";
  }
  return "";
}

export function normalizeStatusValue(raw?: string | null): {
  status: JamaahStatus | "";
  valid: boolean;
  wasEmpty: boolean;
} {
  const clean = (raw || "").trim();
  if (!clean) return { status: "Aktif", valid: true, wasEmpty: true };
  const lower = clean.toLowerCase();
  const matched = ALL_JAMAAH_STATUSES.find((s) => s.toLowerCase() === lower);
  if (matched) return { status: matched, valid: true, wasEmpty: false };
  if (lower === "nonaktif" || lower === "non-aktif" || lower === "non aktif") {
    return { status: "Tidak aktif", valid: true, wasEmpty: false };
  }
  return { status: "", valid: false, wasEmpty: false };
}

export function normalizePhoneValue(raw?: string | null): {
  value: string;
  isScientificCorrupted: boolean;
  valid: boolean;
  reason?: string;
} {
  const str = (raw || "").trim();
  if (!str) return { value: "", isScientificCorrupted: false, valid: true };

  // Detect scientific notation corruption like 8.1234E+10
  if (/^\d+(\.\d+)?[eE][+-]?\d+$/.test(str)) {
    return {
      value: str,
      isScientificCorrupted: true,
      valid: false,
      reason: "Nomor HP terbaca dalam format ilmiah (E+), periksa keaslian digit.",
    };
  }

  let digits = str.replace(/[\s\-().+]/g, "");
  if (!/^\d+$/.test(digits)) {
    return {
      value: str,
      isScientificCorrupted: false,
      valid: false,
      reason: "Nomor HP mengandung karakter selain angka.",
    };
  }
  if (digits.startsWith("62") && digits.length >= 10) {
    digits = "0" + digits.slice(2);
  } else if (digits.startsWith("8") && digits.length >= 8 && digits.length <= 14) {
    // Excel stripped leading zero from 0812...
    digits = "0" + digits;
  }

  if (digits.length < 8 || digits.length > 16) {
    return {
      value: digits,
      isScientificCorrupted: false,
      valid: false,
      reason: "Nomor HP harus terdiri dari 8–16 digit.",
    };
  }

  return { value: digits, isScientificCorrupted: false, valid: true };
}
