// ============================================================================
// IMPORT ROW BUILDER, 10-POINT VALIDATOR & MULTI-INDICATOR DUPLICATE ENGINE
// ============================================================================

import {
  calculateDynamicAge,
  getAgeCategoryFromAge,
  getJakartaTodayIso,
  validateOptionalDateOfBirth,
} from "./ageAndPeriod";
import { computeNameSimilarity } from "./dataQualityEngine";
import {
  normalizeGenderValue,
  normalizePhoneValue,
  normalizeStatusValue,
  parseFlexibleDateToIso,
  type ColumnMappingMap,
} from "./importColumnMapper";
import {
  canAccessKelompok,
  normalizeDesaNameStr,
  normalizeGroupName,
} from "./jamaahService";
import type {
  AgeCategory,
  DesaInternalMaster,
  ImportDuplicateAction,
  ImportDuplicateClass,
  JamaahActorContext,
  JamaahRecord,
  JamaahStatus,
  KelompokMaster,
} from "./types";

export interface RawExtractedRow {
  rowIndex: number; // 1-based row number in worksheet/document
  sourcePageOrSheet?: string;
  cells: string[];
}

export interface DuplicateMatchSummary {
  existingId: string;
  nisInternal: string;
  namaLengkap: string;
  jenisKelamin: "Laki-laki" | "Perempuan";
  tanggalLahir: string;
  kelompokId: string;
  namaKelompok: string;
  namaDesa: string;
  whatsappOrangTua: string;
  statusJamaah: JamaahStatus;
  similarityScore: number;
  reasons: string[];
}

export interface ImportPreparedRow {
  rowId: string;
  rowIndex: number;
  sourcePageOrSheet?: string;
  included: boolean;

  // Mapped & normalized fields
  namaLengkap: string;
  jenisKelamin: "Laki-laki" | "Perempuan" | "";
  tanggalLahir: string; // YYYY-MM-DD or ""
  rawTanggalLahir: string;
  usiaPreview: number | null;
  kategoriUsiaPreview: AgeCategory | "Belum Diisi";

  rawDesa: string;
  desaId: string;
  namaDesa: string;

  rawKelompok: string;
  kelompokId: string;
  namaKelompok: string;

  namaSekolah: string;
  pendidikan: string;
  kelas: string;
  statusJamaah: JamaahStatus | "";
  whatsappOrangTua: string;
  alamat: string;
  namaOrangTua: string;
  nisInternal: string;
  rfidUid: string;
  catatan: string;

  // Validation & Duplicate status
  errors: string[];
  warnings: string[];
  isValid: boolean;

  duplicateClass: ImportDuplicateClass;
  duplicateMatch: DuplicateMatchSummary | null;
  intraFileDuplicateRowIndex?: number;
  duplicateAction: ImportDuplicateAction;
}

export interface ImportValidationSummary {
  totalRead: number;
  validCount: number;
  invalidCount: number;
  newCount: number;
  updateExistingCount: number;
  possibleDuplicateCount: number;
  strongDuplicateCount: number;
  emptyOptionalCount: number;
  readyToImportCount: number;
  validationDurationMs?: number;
}

interface ValidationIndexContext {
  desaMap: Map<string, DesaInternalMaster>;
  klpMap: Map<string, KelompokMaster>;
  desaByKey: Map<string, DesaInternalMaster>;
  klpByKey: Map<string, KelompokMaster[]>;
  existingByNis: Map<string, JamaahRecord>;
  existingByDob: Map<string, JamaahRecord[]>;
  existingByPhone: Map<string, JamaahRecord[]>;
  existingByToken: Map<string, JamaahRecord[]>;
}

function normalizeWhitespace(val: string): string {
  return (val || "").replace(/\s+/g, " ").trim();
}

function extractNameIndexTokens(name: string): string[] {
  const norm = (name || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!norm) return [];
  const tokens = new Set<string>();
  for (const word of norm.split(" ")) {
    if (!word) continue;
    if (word.length <= 3) {
      tokens.add(`w:${word}`);
    } else {
      tokens.add(`p:${word.slice(0, 3)}`);
      tokens.add(`s:${word.slice(-3)}`);
    }
  }
  return Array.from(tokens);
}

function pushMapArray<K, V>(map: Map<K, V[]>, key: K, item: V): void {
  const arr = map.get(key);
  if (arr) arr.push(item);
  else map.set(key, [item]);
}

function buildValidationIndexContext(
  desas: DesaInternalMaster[],
  kelompoks: KelompokMaster[],
  activeExisting: JamaahRecord[]
): ValidationIndexContext {
  const desaMap = new Map(desas.map((d) => [d.id, d]));
  const klpMap = new Map(kelompoks.map((k) => [k.id, k]));

  const desaByKey = new Map<string, DesaInternalMaster>();
  for (const d of desas) {
    desaByKey.set(d.id.toLowerCase(), d);
    desaByKey.set(d.nama.toLowerCase(), d);
    desaByKey.set(normalizeDesaNameStr(d.nama).toLowerCase(), d);
    if (d.kode) desaByKey.set(d.kode.toLowerCase(), d);
  }

  const klpByKey = new Map<string, KelompokMaster[]>();
  for (const k of kelompoks) {
    const keys = new Set<string>([
      k.id.toLowerCase(),
      k.namaKelompok.toLowerCase(),
      normalizeGroupName(k.namaKelompok).toLowerCase(),
    ]);
    if (k.kode) keys.add(k.kode.toLowerCase());
    for (const key of keys) {
      pushMapArray(klpByKey, key, k);
    }
  }

  const existingByNis = new Map<string, JamaahRecord>();
  const existingByDob = new Map<string, JamaahRecord[]>();
  const existingByPhone = new Map<string, JamaahRecord[]>();
  const existingByToken = new Map<string, JamaahRecord[]>();

  for (const ex of activeExisting) {
    if (ex.nisInternal) {
      existingByNis.set(ex.nisInternal.trim().toLowerCase(), ex);
    }
    if (ex.tanggalLahir) {
      pushMapArray(existingByDob, ex.tanggalLahir, ex);
    }
    const exPhone = (ex.whatsappOrangTua || "").replace(/\D/g, "");
    if (exPhone.length >= 8) {
      pushMapArray(existingByPhone, exPhone, ex);
    }
    for (const tok of extractNameIndexTokens(ex.namaLengkap)) {
      pushMapArray(existingByToken, tok, ex);
    }
  }

  return {
    desaMap,
    klpMap,
    desaByKey,
    klpByKey,
    existingByNis,
    existingByDob,
    existingByPhone,
    existingByToken,
  };
}

function matchDesaReference(
  rawDesa: string,
  desas: DesaInternalMaster[],
  ctx?: ValidationIndexContext
): DesaInternalMaster | undefined {
  const clean = normalizeWhitespace(rawDesa);
  if (!clean) return undefined;
  const lower = clean.toLowerCase();
  const norm = normalizeDesaNameStr(clean).toLowerCase();
  if (ctx) {
    return ctx.desaByKey.get(lower) || ctx.desaByKey.get(norm);
  }
  return desas.find(
    (d) =>
      d.id.toLowerCase() === lower ||
      d.nama.toLowerCase() === lower ||
      d.nama.toLowerCase() === norm ||
      d.kode.toLowerCase() === lower
  );
}

function matchKelompokReference(
  rawKelompok: string,
  kelompoks: KelompokMaster[],
  preferredDesaId?: string,
  ctx?: ValidationIndexContext
): KelompokMaster | undefined {
  const clean = normalizeWhitespace(rawKelompok);
  if (!clean) return undefined;
  const lower = clean.toLowerCase();
  const norm = normalizeGroupName(clean).toLowerCase();

  let matches: KelompokMaster[];
  if (ctx) {
    matches = ctx.klpByKey.get(lower) || ctx.klpByKey.get(norm) || [];
  } else {
    matches = kelompoks.filter(
      (k) =>
        k.id.toLowerCase() === lower ||
        k.namaKelompok.toLowerCase() === lower ||
        k.namaKelompok.toLowerCase() === norm ||
        (k.kode && k.kode.toLowerCase() === lower)
    );
  }
  if (matches.length === 0) return undefined;
  if (preferredDesaId) {
    return matches.find((m) => m.desaId === preferredDesaId) || matches[0];
  }
  return matches[0];
}

function getCell(cells: string[], colIdx?: number): string {
  if (colIdx === undefined || colIdx < 0 || colIdx >= cells.length) return "";
  return (cells[colIdx] || "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
}

function canReachNameSimilarity(a: string, b: string, minSim: number): boolean {
  const la = a.length;
  const lb = b.length;
  const maxLen = la > lb ? la : lb;
  if (maxLen === 0) return false;
  const maxEdits = Math.floor(maxLen * (1 - minSim) + 1e-6);
  if (Math.abs(la - lb) > maxEdits) return false;
  // Fast ASCII lowercase alphanumeric frequency L1 lower bound on edit distance
  const counts = new Int16Array(36);
  for (let i = 0; i < la; i++) {
    const c = a.charCodeAt(i);
    if (c >= 97 && c <= 122) counts[c - 97]++;
    else if (c >= 65 && c <= 90) counts[c - 65]++;
    else if (c >= 48 && c <= 57) counts[26 + (c - 48)]++;
  }
  for (let i = 0; i < lb; i++) {
    const c = b.charCodeAt(i);
    if (c >= 97 && c <= 122) counts[c - 97]--;
    else if (c >= 65 && c <= 90) counts[c - 65]--;
    else if (c >= 48 && c <= 57) counts[26 + (c - 48)]--;
  }
  let l1 = 0;
  for (let i = 0; i < 36; i++) {
    l1 += counts[i] < 0 ? -counts[i] : counts[i];
  }
  return Math.ceil(l1 / 2) <= maxEdits;
}

interface IntraFileIndex {
  byNis: Map<string, ImportPreparedRow>;
  byDob: Map<string, ImportPreparedRow[]>;
  byToken: Map<string, ImportPreparedRow[]>;
  hasRowsWithoutNis: boolean;
}

function createIntraFileIndex(rows: ImportPreparedRow[] = []): IntraFileIndex {
  const idx: IntraFileIndex = {
    byNis: new Map(),
    byDob: new Map(),
    byToken: new Map(),
    hasRowsWithoutNis: false,
  };
  for (const r of rows) {
    addRowToIntraFileIndex(idx, r);
  }
  return idx;
}

function addRowToIntraFileIndex(idx: IntraFileIndex, row: ImportPreparedRow): void {
  if (row.nisInternal) {
    const k = row.nisInternal.trim().toLowerCase();
    if (!idx.byNis.has(k)) idx.byNis.set(k, row);
  } else {
    idx.hasRowsWithoutNis = true;
  }
  if (row.tanggalLahir) {
    pushMapArray(idx.byDob, row.tanggalLahir, row);
  }
  for (const tok of extractNameIndexTokens(row.namaLengkap)) {
    pushMapArray(idx.byToken, tok, row);
  }
}

function collectFromRarestTokenBuckets<T>(
  name: string,
  tokenMap: Map<string, T[]>,
  seen: Set<T>
): void {
  const tokens = extractNameIndexTokens(name);
  if (tokens.length === 0) return;
  const buckets: T[][] = [];
  for (const tok of tokens) {
    const b = tokenMap.get(tok);
    if (b && b.length > 0) buckets.push(b);
  }
  if (buckets.length === 0) return;
  buckets.sort((a, b) => a.length - b.length);
  const limit = buckets.length >= 4 ? Math.max(2, Math.ceil(buckets.length * 0.5)) : buckets.length;
  for (let i = 0; i < limit; i++) {
    const b = buckets[i];
    for (let j = 0; j < b.length; j++) {
      seen.add(b[j]);
    }
  }
}

function collectExistingCandidates(
  row: ImportPreparedRow,
  ctx: ValidationIndexContext
): JamaahRecord[] {
  const seen = new Set<JamaahRecord>();
  if (row.nisInternal) {
    const byNis = ctx.existingByNis.get(row.nisInternal.trim().toLowerCase());
    if (byNis) seen.add(byNis);
  }
  if (row.tanggalLahir) {
    const byDob = ctx.existingByDob.get(row.tanggalLahir);
    if (byDob) byDob.forEach((r) => seen.add(r));
  }
  const cleanPhone = (row.whatsappOrangTua || "").replace(/\D/g, "");
  if (cleanPhone.length >= 8) {
    const byPhone = ctx.existingByPhone.get(cleanPhone);
    if (byPhone) byPhone.forEach((r) => seen.add(r));
  }
  collectFromRarestTokenBuckets(row.namaLengkap, ctx.existingByToken, seen);
  return Array.from(seen);
}

function collectIntraFileCandidates(
  row: ImportPreparedRow,
  intraIdx: IntraFileIndex
): ImportPreparedRow[] {
  const seen = new Set<ImportPreparedRow>();
  if (row.nisInternal) {
    const byNis = intraIdx.byNis.get(row.nisInternal.trim().toLowerCase());
    if (byNis && byNis.rowId !== row.rowId) seen.add(byNis);
    if (!intraIdx.hasRowsWithoutNis) {
      return Array.from(seen);
    }
  }
  if (row.tanggalLahir) {
    const byDob = intraIdx.byDob.get(row.tanggalLahir);
    if (byDob) byDob.forEach((r) => { if (r.rowId !== row.rowId) seen.add(r); });
  }
  collectFromRarestTokenBuckets(row.namaLengkap, intraIdx.byToken, seen);
  seen.delete(row);
  return Array.from(seen);
}

export function buildAndValidateImportRows(params: {
  rawRows: RawExtractedRow[];
  mapping: ColumnMappingMap;
  actor: JamaahActorContext;
  desas: DesaInternalMaster[];
  kelompoks: KelompokMaster[];
  existingJamaah: JamaahRecord[];
  defaultKelompokId?: string;
  previousRows?: ImportPreparedRow[];
  referenceDateIso?: string;
}): { rows: ImportPreparedRow[]; summary: ImportValidationSummary } {
  const startMs = typeof performance !== "undefined" ? performance.now() : Date.now();
  const refDate = params.referenceDateIso || getJakartaTodayIso();
  const activeExisting = params.existingJamaah.filter((j) => !j.isMerged);
  const ctx = buildValidationIndexContext(params.desas, params.kelompoks, activeExisting);
  const intraIdx = createIntraFileIndex();
  const prevByRowId = new Map((params.previousRows || []).map((r) => [r.rowId, r]));

  const rows: ImportPreparedRow[] = [];

  for (const raw of params.rawRows) {
    const rowId = `imp-row-${raw.rowIndex}`;
    const prev = prevByRowId.get(rowId);

    const namaLengkap = getCell(raw.cells, params.mapping.namaLengkap);
    const rawGender = getCell(raw.cells, params.mapping.jenisKelamin);
    const rawTgl = getCell(raw.cells, params.mapping.tanggalLahir);
    const rawDesa = getCell(raw.cells, params.mapping.desaInternal);
    const rawKelompok = getCell(raw.cells, params.mapping.kelompok);
    const namaSekolah = getCell(raw.cells, params.mapping.namaSekolah);
    const pendidikan = getCell(raw.cells, params.mapping.pendidikan);
    const kelas = getCell(raw.cells, params.mapping.kelas);
    const rawStatus = getCell(raw.cells, params.mapping.statusJamaah);
    const rawHp = getCell(raw.cells, params.mapping.whatsappOrangTua);
    const alamat = getCell(raw.cells, params.mapping.alamat);
    const namaOrangTua = getCell(raw.cells, params.mapping.namaOrangTua);
    const nisInternal = getCell(raw.cells, params.mapping.nisInternal);
    const rfidUid = getCell(raw.cells, params.mapping.rfidUid);
    const catatan = getCell(raw.cells, params.mapping.catatan);

    const prepared: ImportPreparedRow = {
      rowId,
      rowIndex: raw.rowIndex,
      sourcePageOrSheet: raw.sourcePageOrSheet,
      included: prev ? prev.included : true,
      namaLengkap,
      jenisKelamin: normalizeGenderValue(rawGender),
      tanggalLahir: "",
      rawTanggalLahir: rawTgl,
      usiaPreview: null,
      kategoriUsiaPreview: "Belum Diisi",
      rawDesa,
      desaId: "",
      namaDesa: "",
      rawKelompok,
      kelompokId: "",
      namaKelompok: "",
      namaSekolah,
      pendidikan,
      kelas,
      statusJamaah: "Aktif",
      whatsappOrangTua: "",
      alamat,
      namaOrangTua,
      nisInternal,
      rfidUid,
      catatan,
      errors: [],
      warnings: [],
      isValid: false,
      duplicateClass: "NEW",
      duplicateMatch: null,
      duplicateAction: "IMPORT_AS_NEW",
    };

    const dobParsed = parseFlexibleDateToIso(rawTgl, refDate);
    prepared.tanggalLahir = dobParsed.iso;

    const statusNorm = normalizeStatusValue(rawStatus);
    prepared.statusJamaah = statusNorm.status;

    const phoneNorm = normalizePhoneValue(rawHp);
    prepared.whatsappOrangTua = phoneNorm.value;

    // Resolve Desa & Kelompok strictly against reference DB (never auto-create)
    const matchedDesa = rawDesa ? matchDesaReference(rawDesa, params.desas, ctx) : undefined;
    let matchedKelompok = rawKelompok
      ? matchKelompokReference(rawKelompok, params.kelompoks, matchedDesa?.id, ctx)
      : undefined;

    if (!rawKelompok && params.defaultKelompokId) {
      matchedKelompok = ctx.klpMap.get(params.defaultKelompokId);
    }

    if (matchedDesa) {
      prepared.desaId = matchedDesa.id;
      prepared.namaDesa = matchedDesa.nama;
    }
    if (matchedKelompok) {
      prepared.kelompokId = matchedKelompok.id;
      prepared.namaKelompok = matchedKelompok.namaKelompok;
      const parentDesa = ctx.desaMap.get(matchedKelompok.desaId);
      if (parentDesa && !matchedDesa) {
        prepared.desaId = parentDesa.id;
        prepared.namaDesa = parentDesa.nama;
      }
    }

    const revalidated = revalidatePreparedRow(
      prepared,
      params.actor,
      params.desas,
      params.kelompoks,
      ctx,
      intraIdx,
      refDate,
      rawGender,
      rawStatus,
      phoneNorm,
      dobParsed
    );

    if (prev) {
      revalidated.duplicateAction = prev.duplicateAction;
    }

    rows.push(revalidated);
    addRowToIntraFileIndex(intraIdx, revalidated);
  }

  const summary = computeImportValidationSummary(rows);
  summary.validationDurationMs = Math.round(
    (typeof performance !== "undefined" ? performance.now() : Date.now()) - startMs
  );

  return { rows, summary };
}

export function revalidateSinglePreparedRow(params: {
  row: ImportPreparedRow;
  allRows: ImportPreparedRow[];
  actor: JamaahActorContext;
  desas: DesaInternalMaster[];
  kelompoks: KelompokMaster[];
  existingJamaah: JamaahRecord[];
  referenceDateIso?: string;
}): ImportPreparedRow {
  const refDate = params.referenceDateIso || getJakartaTodayIso();
  const others = params.allRows.filter((r) => r.rowId !== params.row.rowId);
  const ctx = buildValidationIndexContext(
    params.desas,
    params.kelompoks,
    params.existingJamaah.filter((j) => !j.isMerged)
  );
  const intraIdx = createIntraFileIndex(others);
  const phoneNorm = normalizePhoneValue(params.row.whatsappOrangTua);
  const dobParsed = parseFlexibleDateToIso(params.row.tanggalLahir, refDate);
  return revalidatePreparedRow(
    { ...params.row },
    params.actor,
    params.desas,
    params.kelompoks,
    ctx,
    intraIdx,
    refDate,
    params.row.jenisKelamin,
    params.row.statusJamaah,
    phoneNorm,
    dobParsed
  );
}

function revalidatePreparedRow(
  row: ImportPreparedRow,
  actor: JamaahActorContext,
  desas: DesaInternalMaster[],
  kelompoks: KelompokMaster[],
  ctx: ValidationIndexContext,
  intraIdx: IntraFileIndex,
  refDate: string,
  rawGenderText?: string,
  rawStatusText?: string,
  phoneNorm?: ReturnType<typeof normalizePhoneValue>,
  dobParsed?: ReturnType<typeof parseFlexibleDateToIso>
): ImportPreparedRow {
  const errors: string[] = [];
  const warnings: string[] = [];

  // 1. Nama Lengkap wajib (normalize whitespace & strip HTML)
  const cleanName = normalizeWhitespace((row.namaLengkap || "").replace(/<[^>]*>/g, ""));
  row.namaLengkap = cleanName;
  if (!cleanName) {
    errors.push("Nama lengkap wajib diisi (tidak boleh kosong).");
  } else if (cleanName.length < 2) {
    errors.push("Nama lengkap minimal 2 karakter.");
  } else if (cleanName.length > 120) {
    errors.push("Nama lengkap maksimal 120 karakter.");
  }

  // Optional NIS format check
  row.nisInternal = normalizeWhitespace((row.nisInternal || "").replace(/<[^>]*>/g, ""));
  if (row.nisInternal.length > 40) {
    errors.push("NIS Internal maksimal 40 karakter.");
  }

  // 2. Jenis Kelamin wajib & valid
  if (row.jenisKelamin !== "Laki-laki" && row.jenisKelamin !== "Perempuan") {
    errors.push(
      rawGenderText
        ? `Jenis kelamin '${rawGenderText}' tidak valid (gunakan Laki-laki / Perempuan).`
        : "Jenis kelamin belum diisi atau tidak dikenali."
    );
  }

  // 3 & 4 & 8. Tanggal Lahir OPSIONAL (boleh kosong -> null; jika terisi wajib valid & tidak di masa depan)
  const dob = dobParsed ?? parseFlexibleDateToIso(row.tanggalLahir, refDate);
  row.tanggalLahir = dob.iso;
  if (dob.isEmpty) {
    row.usiaPreview = null;
    row.kategoriUsiaPreview = "Belum Diisi";
    warnings.push("Tanggal lahir kosong (opsional — dapat dilengkapi nanti)");
  } else if (!dob.valid) {
    errors.push(dob.reason || "Tanggal lahir tidak valid.");
    row.usiaPreview = null;
    row.kategoriUsiaPreview = "Belum Diisi";
  } else {
    const dobCheck = validateOptionalDateOfBirth(row.tanggalLahir, refDate);
    if (!dobCheck.valid) {
      errors.push(dobCheck.reason || "Tanggal lahir tidak valid.");
      row.usiaPreview = null;
      row.kategoriUsiaPreview = "Belum Diisi";
    } else {
      const age = calculateDynamicAge(row.tanggalLahir, refDate);
      row.usiaPreview = age;
      row.kategoriUsiaPreview = getAgeCategoryFromAge(age);
    }
  }

  // 5, 6, 7. Desa internal & Kelompok referensi + relasi + scope RBAC
  let matchedDesa = row.desaId ? ctx.desaMap.get(row.desaId) : undefined;
  if (!matchedDesa && row.rawDesa) {
    matchedDesa = matchDesaReference(row.rawDesa, desas, ctx);
    if (matchedDesa) {
      row.desaId = matchedDesa.id;
      row.namaDesa = matchedDesa.nama;
    }
  }

  if (row.rawDesa && !matchedDesa) {
    errors.push(`Desa internal '${row.rawDesa}' tidak ditemukan di master database.`);
  }

  let matchedKlp = row.kelompokId ? ctx.klpMap.get(row.kelompokId) : undefined;
  if (!matchedKlp && row.rawKelompok) {
    matchedKlp = matchKelompokReference(row.rawKelompok, kelompoks, matchedDesa?.id, ctx);
    if (matchedKlp) {
      row.kelompokId = matchedKlp.id;
      row.namaKelompok = matchedKlp.namaKelompok;
    }
  }

  if (!matchedKlp) {
    if (row.rawKelompok) {
      errors.push(`Kelompok '${row.rawKelompok}' tidak terdaftar di database (tidak dibuat otomatis).`);
    } else {
      errors.push("Kelompok wajib dipilih atau dipetakan dari file.");
    }
  } else {
    const actualDesa = ctx.desaMap.get(matchedKlp.desaId);
    if (matchedDesa && matchedKlp.desaId !== matchedDesa.id) {
      errors.push(
        `Relasi wilayah tidak cocok: ${matchedKlp.namaKelompok} berada di ${actualDesa?.nama || matchedKlp.desaId}, bukan ${matchedDesa.nama}.`
      );
    } else if (actualDesa) {
      row.desaId = actualDesa.id;
      row.namaDesa = actualDesa.nama;
    }

    if (!matchedKlp.isActive) {
      errors.push(`Kelompok '${matchedKlp.namaKelompok}' berstatus nonaktif.`);
    }

    if (!canAccessKelompok(actor, matchedKlp, desas)) {
      errors.push(
        `Akses ditolak: Anda (${actor.role} - ${actor.scope}) tidak berwenang mengimpor ke ${matchedKlp.namaKelompok}.`
      );
    }
  }

  // Status check
  const stNorm = normalizeStatusValue(row.statusJamaah || rawStatusText);
  if (!stNorm.valid || !stNorm.status) {
    errors.push(`Status Jama'ah '${rawStatusText || row.statusJamaah}' tidak sesuai 6 status resmi.`);
  } else {
    row.statusJamaah = stNorm.status;
  }

  // Phone check (optional, but must be valid if present)
  const pCheck = phoneNorm ?? normalizePhoneValue(row.whatsappOrangTua);
  row.whatsappOrangTua = pCheck.value;
  if (!pCheck.valid) {
    errors.push(pCheck.reason || "Format nomor HP tidak valid.");
  }

  // 9. Duplicate detection against indexed existing DB candidates (multi-indicator, never name-only!)
  let bestMatch: DuplicateMatchSummary | null = null;
  let dupClass: ImportDuplicateClass = "NEW";

  if (cleanName) {
    const candidates = collectExistingCandidates(row, ctx);
    const cleanPhone = (row.whatsappOrangTua || "").replace(/\D/g, "");
    const cleanNisLower = row.nisInternal ? row.nisInternal.toLowerCase() : "";

    for (const ex of candidates) {
      const sameNis = Boolean(
        cleanNisLower && ex.nisInternal && cleanNisLower === ex.nisInternal.trim().toLowerCase()
      );
      const sameDob = Boolean(row.tanggalLahir && ex.tanggalLahir && row.tanggalLahir === ex.tanggalLahir);
      const distinctDob = Boolean(row.tanggalLahir && ex.tanggalLahir && row.tanggalLahir !== ex.tanggalLahir);
      if (!sameNis && distinctDob) continue;
      if (!sameNis && !canReachNameSimilarity(cleanName, ex.namaLengkap, 0.8)) continue;

      const nameSim = computeNameSimilarity(cleanName, ex.namaLengkap);
      const sameGender = Boolean(row.jenisKelamin && row.jenisKelamin === ex.jenisKelamin);
      const sameKelompok = Boolean(row.kelompokId && row.kelompokId === ex.kelompokId);
      const exPhone = (ex.whatsappOrangTua || "").replace(/\D/g, "");
      const samePhone = Boolean(cleanPhone.length >= 8 && exPhone.length >= 8 && cleanPhone === exPhone);
      const sameParent = Boolean(
        row.namaOrangTua &&
          ex.namaOrangTua &&
          canReachNameSimilarity(row.namaOrangTua, ex.namaOrangTua, 0.85) &&
          computeNameSimilarity(row.namaOrangTua, ex.namaOrangTua) >= 0.85
      );

      let score = 0;
      const reasons: string[] = [];

      if (sameNis) {
        score = Math.max(score, 98);
        reasons.push("NIS Internal identik");
      }
      if (nameSim === 1) {
        score += 40;
        reasons.push("Nama lengkap identik");
      } else if (nameSim >= 0.8) {
        score += Math.round(nameSim * 35);
        reasons.push(`Kemiripan nama ${Math.round(nameSim * 100)}%`);
      }
      if (sameDob) {
        score += 30;
        reasons.push("Tanggal lahir sama");
      }
      if (sameGender) score += 8;
      if (sameKelompok) {
        score += 12;
        reasons.push("Kelompok sama");
      }
      if (samePhone) {
        score += 20;
        reasons.push("Nomor HP/WA sama");
      }
      if (sameParent) {
        score += 10;
        reasons.push("Nama orang tua mirip");
      }

      const isStrong =
        sameNis ||
        (nameSim === 1 && sameDob && (sameGender || sameKelompok)) ||
        (nameSim >= 0.9 && sameDob && samePhone);

      const isPossible =
        !isStrong &&
        !distinctDob &&
        nameSim >= 0.8 &&
        (sameDob || samePhone || (sameKelompok && sameGender) || sameParent) &&
        score >= 58;

      if (!isStrong && !isPossible) continue;

      const candidateScore = Math.min(100, score);
      if (!bestMatch || candidateScore > bestMatch.similarityScore) {
        const exKlp = ctx.klpMap.get(ex.kelompokId);
        const exDesa = exKlp ? ctx.desaMap.get(exKlp.desaId) : undefined;
        dupClass = isStrong ? "STRONG" : "POSSIBLE";
        bestMatch = {
          existingId: ex.id,
          nisInternal: ex.nisInternal,
          namaLengkap: ex.namaLengkap,
          jenisKelamin: ex.jenisKelamin,
          tanggalLahir: ex.tanggalLahir,
          kelompokId: ex.kelompokId,
          namaKelompok: exKlp?.namaKelompok || ex.kelompokId,
          namaDesa: exDesa?.nama || "-",
          whatsappOrangTua: ex.whatsappOrangTua,
          statusJamaah: ex.statusJamaah,
          similarityScore: candidateScore,
          reasons,
        };
      }
    }
  }

  // Also detect intra-file duplicates via indexed lookup
  let intraDupIdx: number | undefined;
  if (cleanName) {
    const intraCandidates = collectIntraFileCandidates(row, intraIdx);
    const cleanNisLower = row.nisInternal ? row.nisInternal.toLowerCase() : "";
    const intra = intraCandidates.find((p) => {
      const pNisLower = p.nisInternal ? p.nisInternal.trim().toLowerCase() : "";
      if (cleanNisLower && pNisLower) {
        return cleanNisLower === pNisLower;
      }
      if (row.tanggalLahir && p.tanggalLahir && row.tanggalLahir !== p.tanggalLahir) {
        return false;
      }
      if (!canReachNameSimilarity(cleanName, p.namaLengkap, 0.92)) {
        return false;
      }
      const nSim = computeNameSimilarity(cleanName, p.namaLengkap);
      const sameDob = Boolean(row.tanggalLahir && p.tanggalLahir && row.tanggalLahir === p.tanggalLahir);
      return nSim >= 0.92 && (sameDob || (row.kelompokId && row.kelompokId === p.kelompokId));
    });
    if (intra) {
      intraDupIdx = intra.rowIndex;
      warnings.push(`Kemungkinan duplikat internal dengan baris #${intra.rowIndex} (${intra.namaLengkap}).`);
      if (dupClass === "NEW") dupClass = "POSSIBLE";
    }
  }

  row.duplicateClass = dupClass;
  row.duplicateMatch = bestMatch;
  row.intraFileDuplicateRowIndex = intraDupIdx;

  // Set safe default duplicate action (never auto-overwrite!)
  if (dupClass === "STRONG" && row.duplicateAction === "IMPORT_AS_NEW") {
    row.duplicateAction = "SKIP";
  } else if (dupClass === "POSSIBLE" && row.duplicateAction === "IMPORT_AS_NEW") {
    row.duplicateAction = "SKIP";
  }

  row.errors = errors;
  row.warnings = warnings;
  row.isValid = errors.length === 0;

  return row;
}

export function computeImportValidationSummary(rows: ImportPreparedRow[]): ImportValidationSummary {
  let validCount = 0;
  let invalidCount = 0;
  let newCount = 0;
  let updateExistingCount = 0;
  let possibleDuplicateCount = 0;
  let strongDuplicateCount = 0;
  let emptyOptionalCount = 0;
  let readyToImportCount = 0;

  for (const r of rows) {
    if (r.isValid) validCount++;
    else invalidCount++;

    if (r.duplicateClass === "NEW") newCount++;
    else if (r.duplicateClass === "POSSIBLE") possibleDuplicateCount++;
    else strongDuplicateCount++;

    if (r.included && r.isValid && r.duplicateAction === "UPDATE_EXISTING") {
      updateExistingCount++;
    }

    if (
      !r.tanggalLahir?.trim() ||
      !r.namaOrangTua?.trim() ||
      !r.whatsappOrangTua?.trim() ||
      !r.alamat?.trim() ||
      !r.namaSekolah?.trim() ||
      !r.kelas?.trim()
    ) {
      emptyOptionalCount++;
    }

    if (r.included && r.isValid && r.duplicateAction !== "SKIP") {
      readyToImportCount++;
    }
  }

  return {
    totalRead: rows.length,
    validCount,
    invalidCount,
    newCount,
    updateExistingCount,
    possibleDuplicateCount,
    strongDuplicateCount,
    emptyOptionalCount,
    readyToImportCount,
  };
}
