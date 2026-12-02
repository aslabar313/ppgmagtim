// ============================================================================
// DATA QUALITY & VALIDATION CENTER ENGINE
// Duplicate Detection (Exact & Fuzzy), DOB/Wilayah/Completeness Validation,
// Manual Approval Merge Workflow (Never Auto-Deletes or Auto-Mutates).
// ============================================================================

import { getPresensi, savePresensi } from "../mockData";
import { getJakartaTodayIso, validateDateOfBirth } from "./ageAndPeriod";
import {
  addAppNotification,
  canAccessKelompok,
  enrichJamaahList,
  getJamaahStore,
  isGlobalOrDaerahAdmin,
  isSuperadminActor,
  saveJamaahStore,
} from "./jamaahService";
import type {
  DataQualityIssue,
  JamaahActorContext,
  JamaahEnriched,
  JamaahRecord,
} from "./types";

function normalizeText(val?: string | null): string {
  return (val || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  if (m < n) return levenshteinDistance(b, a);

  const prev = new Int32Array(n + 1);
  const curr = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const chA = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = chA === b.charCodeAt(j - 1) ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      curr[j] = del < ins ? (del < sub ? del : sub) : (ins < sub ? ins : sub);
    }
    prev.set(curr);
  }
  return prev[n];
}

export function computeNameSimilarity(nameA: string, nameB: string): number {
  const a = normalizeText(nameA);
  const b = normalizeText(nameB);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  const dist = levenshteinDistance(a, b);
  return Math.max(0, 1 - dist / maxLen);
}

export function getMissingBiodataFields(j: JamaahRecord): string[] {
  const missing: string[] = [];
  if (!j.namaLengkap?.trim()) missing.push("Nama Lengkap");
  if (!j.nisInternal?.trim()) missing.push("NIS Internal");
  if (!j.tanggalLahir?.trim()) missing.push("Tanggal Lahir");
  if (!j.jenisKelamin) missing.push("Jenis Kelamin");
  if (!j.kelompokId?.trim()) missing.push("Kelompok");
  if (!j.alamat?.trim()) missing.push("Alamat");
  if (!j.namaOrangTua?.trim()) missing.push("Nama Orang Tua / Wali");
  if (!j.whatsappOrangTua?.trim()) missing.push("Nomor WhatsApp");
  return missing;
}

export interface DuplicateCandidatePair {
  issueId: string;
  issueType: "DUPLICATE_EXACT" | "DUPLICATE_FUZZY";
  similarityScore: number; // 0..100
  reasons: string[];
  primary: JamaahEnriched;
  candidate: JamaahEnriched;
  reviewStatus: "PENDING" | "DISMISSED" | "CONFIRMED_MERGE";
}

export interface DataQualityDashboardSummary {
  totalRecords: number;
  totalComplete: number;
  totalIncomplete: number;
  duplicateCandidatesCount: number;
  invalidDobCount: number;
  invalidGroupCount: number;
  needsReviewCount: number;
  qualityPercentage: number;
  duplicatePairs: DuplicateCandidatePair[];
  issues: DataQualityIssue[];
  incompleteRecords: { jamaah: JamaahEnriched; missingFields: string[] }[];
}

export function runDataQualityScan(
  actor: JamaahActorContext,
  referenceDateIso: string = getJakartaTodayIso()
): DataQualityDashboardSummary {
  const store = getJamaahStore();
  const scopedKlpIds = new Set(
    store.kelompoks.filter((k) => canAccessKelompok(actor, k, store.desas)).map((k) => k.id)
  );
  const activeRecords = store.jamaah.filter((j) => {
    if (j.isMerged) return false;
    if (isGlobalOrDaerahAdmin(actor)) return true;
    return scopedKlpIds.has(j.kelompokId);
  });
  const enriched = enrichJamaahList(activeRecords, store.kelompoks, store.desas, referenceDateIso);
  const enrichedMap = new Map(enriched.map((e) => [e.id, e]));

  const klpMap = new Map(store.kelompoks.map((k) => [k.id, k]));
  const desaMap = new Map(store.desas.map((d) => [d.id, d]));

  const issues: DataQualityIssue[] = [];
  const duplicatePairs: DuplicateCandidatePair[] = [];
  const incompleteRecords: { jamaah: JamaahEnriched; missingFields: string[] }[] = [];

  let totalComplete = 0;
  let invalidDobCount = 0;
  let invalidGroupCount = 0;

  for (const j of activeRecords) {
    const enr = enrichedMap.get(j.id)!;
    const missing = getMissingBiodataFields(j);
    const dobCheck = validateDateOfBirth(j.tanggalLahir, referenceDateIso);
    const klp = klpMap.get(j.kelompokId);
    const desa = klp ? desaMap.get(klp.desaId) : undefined;

    let recordHasError = false;

    if (!dobCheck.valid && j.tanggalLahir) {
      recordHasError = true;
      invalidDobCount++;
      issues.push({
        id: `dq-dob-${j.id}`,
        issueType: "INVALID_DOB",
        primaryGenerusId: j.id,
        detectionReasons: [dobCheck.reason || "Tanggal lahir tidak valid"],
        recommendedAction: "Periksa dan perbaiki tanggal lahir pada formulir edit jama'ah.",
        reviewStatus: "PENDING",
        createdAt: new Date().toISOString(),
      });
    }

    if (!klp || !desa) {
      recordHasError = true;
      invalidGroupCount++;
      issues.push({
        id: `dq-grp-${j.id}`,
        issueType: "INVALID_GROUP",
        primaryGenerusId: j.id,
        detectionReasons: [
          !klp
            ? `Relasi kelompok (${j.kelompokId}) tidak ditemukan`
            : `Kelompok ${klp.namaKelompok} tidak memiliki relasi desa internal yang valid`,
        ],
        recommendedAction: "Tetapkan kelompok dan desa internal yang valid.",
        reviewStatus: "PENDING",
        createdAt: new Date().toISOString(),
      });
    } else if (!klp.isActive && j.statusJamaah === "Aktif") {
      recordHasError = true;
      invalidGroupCount++;
      issues.push({
        id: `dq-inactgrp-${j.id}`,
        issueType: "INACTIVE_GROUP_MEMBER",
        primaryGenerusId: j.id,
        detectionReasons: [
          `Jama'ah berstatus Aktif terdaftar pada kelompok nonaktif (${klp.namaKelompok})`,
        ],
        recommendedAction: "Pindahkan jama'ah ke kelompok aktif atau perbarui statusnya.",
        reviewStatus: "PENDING",
        createdAt: new Date().toISOString(),
      });
    }

    if (missing.length > 0) {
      incompleteRecords.push({ jamaah: enr, missingFields: missing });
      issues.push({
        id: `dq-miss-${j.id}`,
        issueType: "MISSING_FIELDS",
        primaryGenerusId: j.id,
        detectionReasons: [`Field kosong: ${missing.join(", ")}`],
        missingFields: missing,
        recommendedAction: "Lengkapi biodata jama'ah agar laporan administrasi valid.",
        reviewStatus: "PENDING",
        createdAt: new Date().toISOString(),
      });
    }

    if (!recordHasError && missing.length === 0 && dobCheck.valid) {
      totalComplete++;
    }
  }

  // Pairwise Duplicate Detection (Exact & Fuzzy) — carefully avoids false positives on name-only
  for (let i = 0; i < activeRecords.length; i++) {
    for (let k = i + 1; k < activeRecords.length; k++) {
      const a = activeRecords[i];
      const b = activeRecords[k];

      const nameSim = computeNameSimilarity(a.namaLengkap, b.namaLengkap);
      const sameDob = Boolean(a.tanggalLahir && b.tanggalLahir && a.tanggalLahir === b.tanggalLahir);
      const sameGender = a.jenisKelamin === b.jenisKelamin;
      const sameParent = Boolean(
        a.namaOrangTua &&
          b.namaOrangTua &&
          computeNameSimilarity(a.namaOrangTua, b.namaOrangTua) >= 0.85
      );
      const sameWa = Boolean(
        a.whatsappOrangTua &&
          b.whatsappOrangTua &&
          a.whatsappOrangTua.replace(/\D/g, "") === b.whatsappOrangTua.replace(/\D/g, "") &&
          a.whatsappOrangTua.replace(/\D/g, "").length >= 8
      );
      const sameNis = Boolean(
        a.nisInternal && b.nisInternal && a.nisInternal.trim().toLowerCase() === b.nisInternal.trim().toLowerCase()
      );

      // Weighted score (never flag solely because of similar name!)
      let score = 0;
      const reasons: string[] = [];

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
      if (sameGender) {
        score += 10;
      }
      if (sameParent) {
        score += 10;
        reasons.push("Nama orang tua/wali mirip");
      }
      if (sameWa) {
        score += 10;
        reasons.push("Nomor WhatsApp orang tua sama");
      }
      if (sameNis) {
        score = Math.max(score, 95);
        reasons.push("NIS Internal identik");
      }

      // Only qualify if either:
      // 1) Exact name + same DOB + same gender, OR
      // 2) Same NIS, OR
      // 3) Fuzzy name >= 80% AND (same DOB OR same WA OR same parent) with total score >= 70
      const qualifies =
        sameNis ||
        (nameSim === 1 && sameDob && sameGender) ||
        (nameSim >= 0.8 && (sameDob || sameWa || sameParent) && score >= 70);

      if (!qualifies) continue;

      const sortedIds = [a.id, b.id].sort();
      const issueId = `dup-${sortedIds[0]}__${sortedIds[1]}`;
      const reviewEntry = store.qualityReviews[issueId];
      const reviewStatus = reviewEntry?.status || "PENDING";
      const isExact = (nameSim === 1 && sameDob && sameGender) || sameNis;

      const enrA = enrichedMap.get(a.id)!;
      const enrB = enrichedMap.get(b.id)!;

      duplicatePairs.push({
        issueId,
        issueType: isExact ? "DUPLICATE_EXACT" : "DUPLICATE_FUZZY",
        similarityScore: Math.min(100, score),
        reasons,
        primary: enrA,
        candidate: enrB,
        reviewStatus,
      });

      issues.push({
        id: issueId,
        issueType: isExact ? "DUPLICATE_EXACT" : "DUPLICATE_FUZZY",
        primaryGenerusId: a.id,
        candidateGenerusId: b.id,
        similarityScore: Math.min(100, score),
        detectionReasons: reasons,
        recommendedAction:
          "Periksa detail kedua data secara manual. Jika benar orang yang sama, lakukan penggabungan (merge) dengan persetujuan pengurus berwenang.",
        reviewStatus,
        reviewedBy: reviewEntry?.reviewedBy,
        reviewedAt: reviewEntry?.reviewedAt,
        notes: reviewEntry?.notes,
        createdAt: new Date().toISOString(),
      });
    }
  }

  const pendingDuplicates = duplicatePairs.filter((d) => d.reviewStatus === "PENDING");
  const totalRecords = activeRecords.length;
  const totalIncomplete = incompleteRecords.length;
  const qualityPercentage =
    totalRecords > 0 ? Math.round((totalComplete / totalRecords) * 1000) / 10 : 100;
  const needsReviewCount = pendingDuplicates.length + invalidDobCount + invalidGroupCount + totalIncomplete;

  return {
    totalRecords,
    totalComplete,
    totalIncomplete,
    duplicateCandidatesCount: pendingDuplicates.length,
    invalidDobCount,
    invalidGroupCount,
    needsReviewCount,
    qualityPercentage,
    duplicatePairs,
    issues,
    incompleteRecords,
  };
}

export function dismissDuplicateCandidate(
  actor: JamaahActorContext,
  issueId: string,
  notes?: string
): void {
  if (!isGlobalOrDaerahAdmin(actor) && !actor.role.toLowerCase().includes("desa")) {
    throw new Error("DENY: Hanya pengurus berwenang (Daerah/Desa/Superadmin) yang dapat meninjau kandidat duplikat.");
  }
  const store = getJamaahStore();
  store.qualityReviews[issueId] = {
    status: "DISMISSED",
    reviewedBy: actor.username,
    reviewedAt: new Date().toISOString(),
    notes: notes || "Dinyatakan berbeda oleh pengurus",
  };
  saveJamaahStore(store);
}

/**
 * Manual-approved duplicate merge:
 * - Keeps primaryId intact
 * - Fills empty fields on primary from secondary (never overwrites non-empty valid data blindly)
 * - Re-points attendance rows from secondaryId to primaryId (retaining historical kelompok on presensi)
 * - Records secondaryId in jamaah_id_aliases
 * - Records MERGE mutation audit trail
 */
export function mergeDuplicateJamaah(
  actor: JamaahActorContext,
  params: {
    issueId: string;
    primaryId: string;
    secondaryId: string;
    reason?: string;
  }
): JamaahEnriched {
  if (!isSuperadminActor(actor) && !isGlobalOrDaerahAdmin(actor)) {
    throw new Error("DENY: Penggabungan data duplikat memerlukan otoritas Pengurus Daerah atau Superadmin.");
  }
  if (params.primaryId === params.secondaryId) {
    throw new Error("ID utama dan ID kandidat tidak boleh sama.");
  }

  const store = getJamaahStore();
  const primary = store.jamaah.find((j) => j.id === params.primaryId && !j.isMerged);
  const secondary = store.jamaah.find((j) => j.id === params.secondaryId && !j.isMerged);
  if (!primary || !secondary) {
    throw new Error("Salah satu data jama'ah untuk penggabungan tidak ditemukan atau sudah digabungkan.");
  }

  const now = new Date().toISOString();
  const snapshotSecondary = { ...secondary };

  // Merge missing optional/biodata fields non-destructively into primary
  if (!primary.tanggalLahir && secondary.tanggalLahir) primary.tanggalLahir = secondary.tanggalLahir;
  if (!primary.alamat && secondary.alamat) primary.alamat = secondary.alamat;
  if (!primary.namaOrangTua && secondary.namaOrangTua) primary.namaOrangTua = secondary.namaOrangTua;
  if (!primary.whatsappOrangTua && secondary.whatsappOrangTua) primary.whatsappOrangTua = secondary.whatsappOrangTua;
  if (!primary.namaSekolah && secondary.namaSekolah) primary.namaSekolah = secondary.namaSekolah;
  if (!primary.kelas && secondary.kelas) primary.kelas = secondary.kelas;
  if (!primary.rfidUid && secondary.rfidUid) primary.rfidUid = secondary.rfidUid;
  if (secondary.catatan && !primary.catatan.includes(secondary.catatan)) {
    primary.catatan = [primary.catatan, secondary.catatan].filter(Boolean).join(" | ");
  }
  primary.updatedAt = now;
  primary.updatedBy = actor.username;

  // Mark secondary as merged (NEVER hard-delete!)
  secondary.isMerged = true;
  secondary.mergedIntoId = primary.id;
  secondary.updatedAt = now;
  secondary.updatedBy = actor.username;

  // Record alias reference
  store.aliases.push({
    oldId: secondary.id,
    primaryGenerusId: primary.id,
    mergedBy: actor.username,
    mergeReason: params.reason || "Penggabungan duplikat terverifikasi",
    snapshotOldRecord: snapshotSecondary,
    mergedAt: now,
  });

  // Preserve attendance history by linking secondary.id -> primary.id while preserving historical kelompok!
  const presensiList = getPresensi();
  let presensiUpdated = false;
  const migratedPresensi = presensiList.map((p) => {
    if (p.generusId === secondary.id) {
      presensiUpdated = true;
      return {
        ...p,
        generusId: primary.id,
        namaLengkap: primary.namaLengkap,
      };
    }
    return p;
  });
  if (presensiUpdated) {
    savePresensi(migratedPresensi);
  }

  // Record audit trail
  store.mutations.unshift({
    id: `mut-merge-${Date.now()}`,
    generusId: primary.id,
    namaJamaahSnapshot: primary.namaLengkap,
    mutationType: "MERGE",
    changedFields: {
      mergedFromId: { oldValue: secondary.id, newValue: primary.id },
      mergedFromNis: { oldValue: secondary.nisInternal, newValue: primary.nisInternal },
    },
    effectiveDate: getJakartaTodayIso(),
    reason: params.reason || `Penggabungan dengan record ${secondary.id} (${secondary.namaLengkap})`,
    changedBy: actor.username,
    changedByRole: actor.role,
    createdAt: now,
  });

  store.qualityReviews[params.issueId] = {
    status: "CONFIRMED_MERGE",
    reviewedBy: actor.username,
    reviewedAt: now,
    notes: params.reason,
  };

  saveJamaahStore(store);

  addAppNotification({
    targetUsername: actor.username,
    targetRole: actor.role,
    targetScope: actor.scope,
    category: "DATA_QUALITY",
    severity: "success",
    title: "Penggabungan Data Duplikat Selesai",
    message: `Record ${secondary.namaLengkap} (${secondary.id}) telah digabungkan ke ${primary.namaLengkap} (${primary.id}) dengan riwayat presensi tetap terjaga.`,
  });

  return enrichJamaahList([primary], store.kelompoks, store.desas)[0];
}
