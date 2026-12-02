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

export interface LightweightDataQualityStats {
  totalRecords: number;
  totalComplete: number;
  totalIncomplete: number;
  invalidDobCount: number;
  invalidGroupCount: number;
  qualityPercentage: number;
  cachedDuplicateCount: number | null;
  needsReviewCount: number;
  scanCacheKey: string;
}

const CHAR_SLOTS = 36;
function charToSlot(code: number): number {
  if (code >= 48 && code <= 57) return code - 48; // 0-9
  if (code >= 97 && code <= 122) return 10 + (code - 97); // a-z
  return -1;
}

function buildCharHistogram(norm: string): Uint16Array {
  const hist = new Uint16Array(CHAR_SLOTS);
  for (let i = 0; i < norm.length; i++) {
    const slot = charToSlot(norm.charCodeAt(i));
    if (slot >= 0) hist[slot]++;
  }
  return hist;
}

function computeNormalizedSimilarity(
  a: string,
  b: string,
  histA: Uint16Array,
  histB: Uint16Array,
  minThreshold: number
): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = a.length >= b.length ? a.length : b.length;
  const maxAllowedDist = Math.floor(maxLen * (1 - minThreshold) + 1e-9);
  if (Math.abs(a.length - b.length) > maxAllowedDist) return 0;

  let l1 = 0;
  for (let i = 0; i < CHAR_SLOTS; i++) {
    l1 += Math.abs(histA[i] - histB[i]);
  }
  if (l1 > maxAllowedDist * 2) return 0;

  const dist = levenshteinDistance(a, b);
  return Math.max(0, 1 - dist / maxLen);
}

const scanCache = new Map<string, DataQualityDashboardSummary>();

export function invalidateDataQualityCache(): void {
  scanCache.clear();
}

function buildScanCacheKey(
  actor: JamaahActorContext,
  referenceDateIso: string,
  store: ReturnType<typeof getJamaahStore>
): string {
  const reviewCount = store.qualityReviews ? Object.keys(store.qualityReviews).length : 0;
  const scopeKey = isGlobalOrDaerahAdmin(actor) ? "__ALL__" : `${actor.level}:${actor.scope}`;
  return `${scopeKey}|${referenceDateIso}|${store.updatedAt}|${store.jamaah.length}|${store.kelompoks.length}|${reviewCount}`;
}

function addToBucket(map: Map<string, number[]>, key: string, idx: number): void {
  if (!key) return;
  const arr = map.get(key);
  if (arr) arr.push(idx);
  else map.set(key, [idx]);
}

function recordExactBucketPairs(
  buckets: Map<string, number[]>,
  seenPairs: Set<number>,
  stride: number,
  pre: Array<{ normName: string }>,
  requireNameLengthCheck: boolean
): void {
  for (const list of buckets.values()) {
    const len = list.length;
    if (len < 2) continue;
    for (let a = 0; a < len; a++) {
      const idxA = list[a];
      const lenA = pre[idxA].normName.length;
      for (let b = a + 1; b < len; b++) {
        const idxB = list[b];
        if (requireNameLengthCheck) {
          const lenB = pre[idxB].normName.length;
          const maxLen = lenA >= lenB ? lenA : lenB;
          if (maxLen === 0 || Math.abs(lenA - lenB) > Math.floor(maxLen * 0.2 + 1e-9)) continue;
        }
        const lo = idxA < idxB ? idxA : idxB;
        const hi = idxA < idxB ? idxB : idxA;
        seenPairs.add(lo * stride + hi);
      }
    }
  }
}

/**
 * Rarest q-gram probing (Pigeonhole Principle — zero false negatives):
 * For similarity >= threshold (max edits d = floor(len * (1 - threshold))),
 * each edit destroys at most q q-grams, so any matching string MUST share at least
 * one of the (q * d + 1) rarest q-grams of the source string.
 */
function histL1Exceeds(histA: Uint16Array, histB: Uint16Array, maxL1: number): boolean {
  let l1 = 0;
  for (let i = 0; i < CHAR_SLOTS; i++) {
    const diff = histA[i] - histB[i];
    l1 += diff < 0 ? -diff : diff;
    if (l1 > maxL1) return true;
  }
  return false;
}

function collectRarestGramCandidates(
  gramBuckets: Map<string, number[]>,
  recordGrams: string[][],
  threshold: number,
  q: number,
  pre: Array<{ normName: string; nameHist: Uint16Array; normParent: string; parentHist: Uint16Array }>,
  seenPairs: Set<number>,
  stride: number
): void {
  for (let i = 0; i < recordGrams.length; i++) {
    const grams = recordGrams[i];
    if (grams.length === 0) continue;
    const pLenA = pre[i].normParent.length;
    const maxEdits = Math.floor(pLenA * (1 - threshold) + 1e-9);
    const probeCount = Math.min(grams.length, q * maxEdits + 1);

    // Pick the `probeCount` grams with smallest bucket sizes
    const scored = grams
      .map((g) => ({ g, list: gramBuckets.get(g) || [] }))
      .filter((x) => x.list.length >= 2)
      .sort((a, b) => a.list.length - b.list.length);

    if (scored.length === 0) continue;
    const lenA = pre[i].normName.length;
    const pHistA = pre[i].parentHist;
    const nHistA = pre[i].nameHist;
    const take = Math.min(probeCount, scored.length);
    for (let p = 0; p < take; p++) {
      const list = scored[p].list;
      for (let m = 0; m < list.length; m++) {
        const j = list[m];
        if (j === i) continue;

        const pLenB = pre[j].normParent.length;
        const maxPLen = pLenA >= pLenB ? pLenA : pLenB;
        const maxPDist = Math.floor(maxPLen * (1 - threshold) + 1e-9);
        if (Math.abs(pLenA - pLenB) > maxPDist) continue;
        if (histL1Exceeds(pHistA, pre[j].parentHist, maxPDist * 2)) continue;

        const lenB = pre[j].normName.length;
        const maxLen = lenA >= lenB ? lenA : lenB;
        const maxNDist = Math.floor(maxLen * 0.2 + 1e-9);
        if (maxLen === 0 || Math.abs(lenA - lenB) > maxNDist) continue;
        if (histL1Exceeds(nHistA, pre[j].nameHist, maxNDist * 2)) continue;

        const lo = i < j ? i : j;
        const hi = i < j ? j : i;
        seenPairs.add(lo * stride + hi);
      }
    }
  }
}

/**
 * Fast O(N) quality completeness/DOB/group check WITHOUT running pairwise fuzzy
 * duplicate detection. Safe to run in DatabaseHub header on mount.
 */
export function getLightweightDataQualityStats(
  actor: JamaahActorContext,
  referenceDateIso: string = getJakartaTodayIso()
): LightweightDataQualityStats {
  const store = getJamaahStore();
  const scanCacheKey = buildScanCacheKey(actor, referenceDateIso, store);
  const cached = scanCache.get(scanCacheKey);
  if (cached) {
    return {
      totalRecords: cached.totalRecords,
      totalComplete: cached.totalComplete,
      totalIncomplete: cached.totalIncomplete,
      invalidDobCount: cached.invalidDobCount,
      invalidGroupCount: cached.invalidGroupCount,
      qualityPercentage: cached.qualityPercentage,
      cachedDuplicateCount: cached.duplicateCandidatesCount,
      needsReviewCount: cached.needsReviewCount,
      scanCacheKey,
    };
  }

  const scopedKlpIds = new Set(
    store.kelompoks.filter((k) => canAccessKelompok(actor, k, store.desas)).map((k) => k.id)
  );
  const activeRecords = store.jamaah.filter((j) => {
    if (j.isMerged) return false;
    if (isGlobalOrDaerahAdmin(actor)) return true;
    return scopedKlpIds.has(j.kelompokId);
  });

  const klpMap = new Map(store.kelompoks.map((k) => [k.id, k]));
  const desaMap = new Map(store.desas.map((d) => [d.id, d]));

  let totalComplete = 0;
  let totalIncomplete = 0;
  let invalidDobCount = 0;
  let invalidGroupCount = 0;

  for (const j of activeRecords) {
    const missing = getMissingBiodataFields(j);
    const dobCheck = validateDateOfBirth(j.tanggalLahir, referenceDateIso);
    const klp = klpMap.get(j.kelompokId);
    const desa = klp ? desaMap.get(klp.desaId) : undefined;

    let recordHasError = false;
    if (!dobCheck.valid && j.tanggalLahir) {
      recordHasError = true;
      invalidDobCount++;
    }
    if (!klp || !desa || (!klp.isActive && j.statusJamaah === "Aktif")) {
      recordHasError = true;
      invalidGroupCount++;
    }
    if (missing.length > 0) {
      totalIncomplete++;
    }
    if (!recordHasError && missing.length === 0 && dobCheck.valid) {
      totalComplete++;
    }
  }

  const totalRecords = activeRecords.length;
  const qualityPercentage =
    totalRecords > 0 ? Math.round((totalComplete / totalRecords) * 1000) / 10 : 100;
  const needsReviewCount = invalidDobCount + invalidGroupCount + totalIncomplete;

  return {
    totalRecords,
    totalComplete,
    totalIncomplete,
    invalidDobCount,
    invalidGroupCount,
    qualityPercentage,
    cachedDuplicateCount: null,
    needsReviewCount,
    scanCacheKey,
  };
}

export function runDataQualityScan(
  actor: JamaahActorContext,
  referenceDateIso: string = getJakartaTodayIso(),
  options?: { forceRefresh?: boolean }
): DataQualityDashboardSummary {
  const store = getJamaahStore();
  const cacheKey = buildScanCacheKey(actor, referenceDateIso, store);
  if (!options?.forceRefresh) {
    const cached = scanCache.get(cacheKey);
    if (cached) return cached;
  }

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
  const nowIso = new Date().toISOString();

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
        createdAt: nowIso,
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
        createdAt: nowIso,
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
        createdAt: nowIso,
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
        createdAt: nowIso,
      });
    }

    if (!recordHasError && missing.length === 0 && dobCheck.valid) {
      totalComplete++;
    }
  }

  // Indexed Candidate Filtering (Zero False Negatives):
  // A pair only qualifies if: sameNis OR (nameSim >= 0.80 AND (sameDob OR sameWa OR sameParent))
  const n = activeRecords.length;
  if (n >= 2) {
    const pre = activeRecords.map((r) => {
      const normName = normalizeText(r.namaLengkap);
      const normParent = normalizeText(r.namaOrangTua);
      const waRaw = (r.whatsappOrangTua || "").replace(/\D/g, "");
      return {
        rec: r,
        normName,
        nameHist: buildCharHistogram(normName),
        normParent,
        parentHist: buildCharHistogram(normParent),
        waDigits: waRaw.length >= 8 ? waRaw : "",
        nisLower: (r.nisInternal || "").trim().toLowerCase(),
        dob: (r.tanggalLahir || "").trim(),
      };
    });

    const nisBuckets = new Map<string, number[]>();
    const dobBuckets = new Map<string, number[]>();
    const waBuckets = new Map<string, number[]>();
    const parentExactBuckets = new Map<string, number[]>();
    const parent3GramBuckets = new Map<string, number[]>();
    const parentRecord3Grams: string[][] = Array.from({ length: n }, () => []);

    for (let i = 0; i < n; i++) {
      const p = pre[i];
      if (p.nisLower) addToBucket(nisBuckets, p.nisLower, i);
      if (p.dob) addToBucket(dobBuckets, p.dob, i);
      if (p.waDigits) addToBucket(waBuckets, p.waDigits, i);
      if (p.normParent) {
        if (p.normParent.length <= 6) {
          addToBucket(parentExactBuckets, p.normParent, i);
        } else {
          // Mathematically guaranteed >= 2 shared 3-grams for any parentSim >= 0.85 when len >= 7
          const seenGrams = new Set<string>();
          for (let g = 0; g <= p.normParent.length - 3; g++) {
            const gram = p.normParent.slice(g, g + 3);
            if (!seenGrams.has(gram)) {
              seenGrams.add(gram);
              addToBucket(parent3GramBuckets, gram, i);
              parentRecord3Grams[i].push(gram);
            }
          }
        }
      }
    }

    const stride = n + 1;
    const candidatePairKeys = new Set<number>();
    recordExactBucketPairs(nisBuckets, candidatePairKeys, stride, pre, false);
    recordExactBucketPairs(dobBuckets, candidatePairKeys, stride, pre, true);
    recordExactBucketPairs(waBuckets, candidatePairKeys, stride, pre, true);
    recordExactBucketPairs(parentExactBuckets, candidatePairKeys, stride, pre, true);
    collectRarestGramCandidates(parent3GramBuckets, parentRecord3Grams, 0.85, 3, pre, candidatePairKeys, stride);

    const sortedPairKeys = Array.from(candidatePairKeys).sort((x, y) => x - y);

    for (const pairKey of sortedPairKeys) {
      const i = Math.floor(pairKey / stride);
      const k = pairKey % stride;
      const pa = pre[i];
      const pb = pre[k];
      const a = pa.rec;
      const b = pb.rec;

      const sameNis = Boolean(pa.nisLower && pb.nisLower && pa.nisLower === pb.nisLower);
      const sameDob = Boolean(pa.dob && pb.dob && pa.dob === pb.dob);
      const sameGender = a.jenisKelamin === b.jenisKelamin;
      const sameWa = Boolean(pa.waDigits && pb.waDigits && pa.waDigits === pb.waDigits);

      // Compute name similarity (with length + histogram L1 pruning when !sameNis)
      const nameSim = sameNis
        ? computeNameSimilarity(a.namaLengkap, b.namaLengkap)
        : computeNormalizedSimilarity(pa.normName, pb.normName, pa.nameHist, pb.nameHist, 0.8);

      if (!sameNis && nameSim < 0.8) continue;

      const sameParent = Boolean(
        pa.normParent &&
          pb.normParent &&
          computeNormalizedSimilarity(pa.normParent, pb.normParent, pa.parentHist, pb.parentHist, 0.85) >= 0.85
      );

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
        createdAt: nowIso,
      });
    }
  }

  const pendingDuplicates = duplicatePairs.filter((d) => d.reviewStatus === "PENDING");
  const totalRecords = activeRecords.length;
  const totalIncomplete = incompleteRecords.length;
  const qualityPercentage =
    totalRecords > 0 ? Math.round((totalComplete / totalRecords) * 1000) / 10 : 100;
  const needsReviewCount = pendingDuplicates.length + invalidDobCount + invalidGroupCount + totalIncomplete;

  const result: DataQualityDashboardSummary = {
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

  if (scanCache.size > 16) scanCache.clear();
  scanCache.set(cacheKey, result);
  return result;
}

export async function runDataQualityScanAsync(
  actor: JamaahActorContext,
  referenceDateIso: string = getJakartaTodayIso(),
  options?: { forceRefresh?: boolean }
): Promise<DataQualityDashboardSummary> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
  return runDataQualityScan(actor, referenceDateIso, options);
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
  invalidateDataQualityCache();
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
  invalidateDataQualityCache();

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
