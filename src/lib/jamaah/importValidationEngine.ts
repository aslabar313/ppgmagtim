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
  possibleDuplicateCount: number;
  strongDuplicateCount: number;
  emptyOptionalCount: number;
  readyToImportCount: number;
}

function matchDesaReference(
  rawDesa: string,
  desas: DesaInternalMaster[]
): DesaInternalMaster | undefined {
  const clean = (rawDesa || "").trim();
  if (!clean) return undefined;
  const lower = clean.toLowerCase();
  const norm = normalizeDesaNameStr(clean).toLowerCase();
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
  preferredDesaId?: string
): KelompokMaster | undefined {
  const clean = (rawKelompok || "").trim();
  if (!clean) return undefined;
  const lower = clean.toLowerCase();
  const norm = normalizeGroupName(clean).toLowerCase();

  const matches = kelompoks.filter(
    (k) =>
      k.id.toLowerCase() === lower ||
      k.namaKelompok.toLowerCase() === lower ||
      k.namaKelompok.toLowerCase() === norm ||
      (k.kode && k.kode.toLowerCase() === lower)
  );
  if (matches.length === 0) return undefined;
  if (preferredDesaId) {
    return matches.find((m) => m.desaId === preferredDesaId) || matches[0];
  }
  return matches[0];
}

function getCell(cells: string[], colIdx?: number): string {
  if (colIdx === undefined || colIdx < 0 || colIdx >= cells.length) return "";
  return (cells[colIdx] || "").replace(/<[^>]*>/g, "").trim();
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
  const refDate = params.referenceDateIso || getJakartaTodayIso();
  const desaMap = new Map(params.desas.map((d) => [d.id, d]));
  const klpMap = new Map(params.kelompoks.map((k) => [k.id, k]));
  const activeExisting = params.existingJamaah.filter((j) => !j.isMerged);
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
    const matchedDesa = rawDesa ? matchDesaReference(rawDesa, params.desas) : undefined;
    let matchedKelompok = rawKelompok
      ? matchKelompokReference(rawKelompok, params.kelompoks, matchedDesa?.id)
      : undefined;

    if (!rawKelompok && params.defaultKelompokId) {
      matchedKelompok = klpMap.get(params.defaultKelompokId);
    }

    if (matchedDesa) {
      prepared.desaId = matchedDesa.id;
      prepared.namaDesa = matchedDesa.nama;
    }
    if (matchedKelompok) {
      prepared.kelompokId = matchedKelompok.id;
      prepared.namaKelompok = matchedKelompok.namaKelompok;
      const parentDesa = desaMap.get(matchedKelompok.desaId);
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
      activeExisting,
      rows,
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
  }

  return {
    rows,
    summary: computeImportValidationSummary(rows),
  };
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
  const phoneNorm = normalizePhoneValue(params.row.whatsappOrangTua);
  const dobParsed = parseFlexibleDateToIso(params.row.tanggalLahir, refDate);
  const updated = revalidatePreparedRow(
    { ...params.row },
    params.actor,
    params.desas,
    params.kelompoks,
    params.existingJamaah.filter((j) => !j.isMerged),
    others,
    refDate,
    params.row.jenisKelamin,
    params.row.statusJamaah,
    phoneNorm,
    dobParsed
  );
  return updated;
}

function revalidatePreparedRow(
  row: ImportPreparedRow,
  actor: JamaahActorContext,
  desas: DesaInternalMaster[],
  kelompoks: KelompokMaster[],
  activeExisting: JamaahRecord[],
  priorRows: ImportPreparedRow[],
  refDate: string,
  rawGenderText?: string,
  rawStatusText?: string,
  phoneNorm?: ReturnType<typeof normalizePhoneValue>,
  dobParsed?: ReturnType<typeof parseFlexibleDateToIso>
): ImportPreparedRow {
  const errors: string[] = [];
  const warnings: string[] = [];
  const desaMap = new Map(desas.map((d) => [d.id, d]));
  const klpMap = new Map(kelompoks.map((k) => [k.id, k]));

  // 1. Nama Lengkap wajib
  const cleanName = (row.namaLengkap || "").trim();
  row.namaLengkap = cleanName;
  if (!cleanName) {
    errors.push("Nama lengkap wajib diisi (tidak boleh kosong).");
  } else if (cleanName.length < 2) {
    errors.push("Nama lengkap minimal 2 karakter.");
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
  let matchedDesa = row.desaId ? desaMap.get(row.desaId) : undefined;
  if (!matchedDesa && row.rawDesa) {
    matchedDesa = matchDesaReference(row.rawDesa, desas);
    if (matchedDesa) {
      row.desaId = matchedDesa.id;
      row.namaDesa = matchedDesa.nama;
    }
  }

  if (row.rawDesa && !matchedDesa) {
    errors.push(`Desa internal '${row.rawDesa}' tidak ditemukan di master database.`);
  }

  let matchedKlp = row.kelompokId ? klpMap.get(row.kelompokId) : undefined;
  if (!matchedKlp && row.rawKelompok) {
    matchedKlp = matchKelompokReference(row.rawKelompok, kelompoks, matchedDesa?.id);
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
    const actualDesa = desaMap.get(matchedKlp.desaId);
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

  // 9. Duplicate detection against existing DB (multi-indicator, never name-only!)
  let bestMatch: DuplicateMatchSummary | null = null;
  let dupClass: ImportDuplicateClass = "NEW";

  if (cleanName) {
    for (const ex of activeExisting) {
      const nameSim = computeNameSimilarity(cleanName, ex.namaLengkap);
      const sameDob = Boolean(row.tanggalLahir && ex.tanggalLahir && row.tanggalLahir === ex.tanggalLahir);
      const sameGender = Boolean(row.jenisKelamin && row.jenisKelamin === ex.jenisKelamin);
      const sameKelompok = Boolean(row.kelompokId && row.kelompokId === ex.kelompokId);
      const cleanPhone = (row.whatsappOrangTua || "").replace(/\D/g, "");
      const exPhone = (ex.whatsappOrangTua || "").replace(/\D/g, "");
      const samePhone = Boolean(cleanPhone.length >= 8 && exPhone.length >= 8 && cleanPhone === exPhone);
      const sameNis = Boolean(
        row.nisInternal &&
          ex.nisInternal &&
          row.nisInternal.trim().toLowerCase() === ex.nisInternal.trim().toLowerCase()
      );
      const sameParent = Boolean(
        row.namaOrangTua &&
          ex.namaOrangTua &&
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

      // Strong duplicate criteria:
      // 1) Exact NIS match, OR
      // 2) Identical name + same DOB + (same gender OR same kelompok), OR
      // 3) Name >= 90% + same DOB + same phone
      const isStrong =
        sameNis ||
        (nameSim === 1 && sameDob && (sameGender || sameKelompok)) ||
        (nameSim >= 0.9 && sameDob && samePhone);

      // Possible duplicate criteria (never name-only!):
      const isPossible =
        !isStrong &&
        nameSim >= 0.8 &&
        (sameDob || samePhone || (sameKelompok && sameGender) || sameParent) &&
        score >= 58;

      if (!isStrong && !isPossible) continue;

      const candidateScore = Math.min(100, score);
      if (!bestMatch || candidateScore > bestMatch.similarityScore) {
        const exKlp = klpMap.get(ex.kelompokId);
        const exDesa = exKlp ? desaMap.get(exKlp.desaId) : undefined;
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

  // Also detect intra-file duplicates
  let intraDupIdx: number | undefined;
  if (cleanName) {
    const intra = priorRows.find((p) => {
      const nSim = computeNameSimilarity(cleanName, p.namaLengkap);
      const sameDob = Boolean(row.tanggalLahir && p.tanggalLahir && row.tanggalLahir === p.tanggalLahir);
      const sameNis = Boolean(
        row.nisInternal &&
          p.nisInternal &&
          row.nisInternal.trim().toLowerCase() === p.nisInternal.trim().toLowerCase()
      );
      return sameNis || (nSim >= 0.92 && (sameDob || (row.kelompokId && row.kelompokId === p.kelompokId)));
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
    possibleDuplicateCount,
    strongDuplicateCount,
    emptyOptionalCount,
    readyToImportCount,
  };
}
