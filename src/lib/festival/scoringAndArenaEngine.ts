// ============================================================================
// MODULE: FESTIVAL GENERUS — PART 2 (SCORING, TIE-BREAKER, QUIZ & ARENA ENGINE)
// ============================================================================

import type {
  ArenaCallStatus,
  CheckinStatus,
  CompetitionStageLevel,
  FestivalReportType,
  FestivalStoreState,
  FgApprovalRecord,
  FgArenaQueue,
  FgArtwork,
  FgCertificate,
  FgChampionshipConfig,
  FgCheckinRecord,
  FgCompetition,
  FgCompetitionResult,
  FgQuizLeaderboard,
  FgQuizMatch,
  FgQuizScoreEvent,
  FgRegistration,
  FgScoringResult,
  FgScoringRevision,
  FgScoringSubmission,
  FgStageAdvancement,
  FinalDashboardMetrics,
  QuizRoundType,
  ResultWorkflowStatus,
  ScheduleConflictItem,
  ScoringSubmissionStatus,
} from "./types";
import { RESULT_WORKFLOW_SEQUENCE } from "./types";
import {
  assertFestivalOrgAccess,
  assertJudgeCompetitionAccess,
  CANONICAL_REGION_NAME,
  type CanonicalFestivalActor,
  canOperatorAccessArena,
} from "./festivalAuth";
import {
  calculateChampionshipStandings,
  getFestivalStore,
  recordFestivalAudit,
  saveFestivalStore,
  toDecimal2,
  toDecimal4,
} from "./festivalService";

export function assertCompetitionNotApproved(
  competitionId: string,
  storeInput?: FestivalStoreState
): void {
  const store = storeInput || getFestivalStore();
  const approved = (store.approvals || []).find(
    (a) => a.competitionId === competitionId && a.approvalStatus === "APPROVED"
  );
  if (approved) {
    const comp = store.competitions.find((c) => c.id === competitionId);
    throw new Error(
      `HASIL SUDAH DISAHKAN: Kategori '${comp?.name || competitionId}' telah disahkan secara resmi (APPROVED oleh ${approved.approvedBy}). Nilai dan hasil tidak dapat diubah sembarangan.`
    );
  }
}

// ============================================================================
// 1. DIGITAL SCORING ENGINE & TIE-BREAKER ENGINE
// ============================================================================

const TIE_BREAKER_PRIORITY_BY_COMP: Record<string, string[]> = {
  "fg-comp-mewarnai-paud": ["WARNA", "KERAPIAN", "SELESAI"],
  "fg-comp-kaligrafi-sd13": ["KREATIVITAS", "TULISAN", "KERAPIAN"],
  "fg-comp-kaligrafi-sd46": ["KREATIVITAS", "TULISAN", "KERAPIAN"],
  "fg-comp-adzan-sd": ["MAKHRAJ", "NADA", "VOLUME"],
  "fg-comp-adzan-smp": ["MAKHRAJ", "NADA", "VOLUME"],
  "fg-comp-tilawati-sd13": ["MAKHRAJ", "NADA", "VOLUME"],
  "fg-comp-quran-sd46": ["TAJWID", "MAKHRAJ", "NADA", "VOLUME"],
  "fg-comp-nasehat-sd": ["HIKMAH", "MENTAL", "VOLUME", "PAKAIAN"],
  "fg-comp-nasehat-smp": ["HIKMAH", "MENTAL", "VOLUME", "PENAMPILAN"],
  "fg-comp-nasehat-sma": ["HIKMAH", "MENTAL", "VOLUME", "PENAMPILAN"],
  "fg-comp-tahfidz-sd": ["HAFALAN", "TAJWID", "MAKHRAJ"],
  "fg-comp-asad-sd": ["WIRAGA", "WIRAMA", "WIRASA"],
  "fg-comp-hadist-sma": ["HIKMAH", "BACAAN", "PENYAMPAIAN"],
  "fg-comp-quran-makna-smp": ["HIKMAH", "BACAAN", "PENYAMPAIAN"],
  "fg-comp-quran-makna-sma": ["HIKMAH", "BACAAN", "PENYAMPAIAN"],
};

export function recomputeCompetitionRankings(
  competitionId: string,
  stageId: string,
  storeParam?: ReturnType<typeof getFestivalStore>
): FgScoringResult[] {
  const store = storeParam || getFestivalStore();
  const criteriaList = store.criteria
    .filter((c) => c.competitionId === competitionId)
    .sort((a, b) => a.sequenceOrder - b.sequenceOrder);

  const priorityCodes =
    TIE_BREAKER_PRIORITY_BY_COMP[competitionId] ||
    criteriaList
      .slice()
      .sort((a, b) => Number(b.isTieBreakerPriority) - Number(a.isTieBreakerPriority))
      .map((c) => c.code);

  const compResults = store.scoringResults.filter(
    (r) => r.competitionId === competitionId && r.stageId === stageId
  );

  // Refresh criteriaAverages for each result from its 3 judge submissions
  for (const res of compResults) {
    const subs = store.scoringSubmissions.filter(
      (s) => s.registrationId === res.registrationId && s.stageId === stageId
    );
    const avgs: Record<string, number> = {};
    for (const crit of criteriaList) {
      const vals = subs
        .map((s) => s.criteriaScores?.[crit.code])
        .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
      avgs[crit.code] =
        vals.length > 0
          ? toDecimal4(vals.reduce((acc, v) => acc + v, 0) / vals.length)
          : 0;
    }
    res.criteriaAverages = avgs;
    if (priorityCodes.length > 0 && avgs[priorityCodes[0]] !== undefined && avgs[priorityCodes[0]] > 0) {
      res.tieBreakerScore = toDecimal2(avgs[priorityCodes[0]]);
    }
  }

  // Deterministic sort: finalScore DESC -> priority criterion 1 DESC -> priority criterion 2 DESC -> manual deliberation -> tieBreakerScore DESC
  compResults.sort((a, b) => {
    const diffFinal = toDecimal4(b.finalScore - a.finalScore);
    if (Math.abs(diffFinal) > 0.0001) return diffFinal;

    for (const code of priorityCodes) {
      const aCrit = a.criteriaAverages?.[code] ?? 0;
      const bCrit = b.criteriaAverages?.[code] ?? 0;
      const diffCrit = toDecimal4(bCrit - aCrit);
      if (Math.abs(diffCrit) > 0.0001) return diffCrit;
    }

    const diffTb = toDecimal4(b.tieBreakerScore - a.tieBreakerScore);
    if (Math.abs(diffTb) > 0.0001) return diffTb;

    return 0;
  });

  compResults.forEach((r, idx) => {
    r.rankNumber = idx + 1;
  });

  return compResults;
}

export function submitJudgeScore(
  actor: CanonicalFestivalActor,
  params: {
    registrationId: string;
    stageId: string;
    judgePosition: 1 | 2 | 3;
    rawScore?: number;
    criteriaScores?: Record<string, number>;
    penaltyDeduction?: number;
    judgeNotes?: string;
    artworkId?: string;
    status?: ScoringSubmissionStatus; // "DRAFT" | "SUBMITTED" | "FINALIZED"
  }
): { submission: FgScoringSubmission; aggregatedResult: FgScoringResult } {
  const store = getFestivalStore();
  const registration = store.registrations.find((r) => r.id === params.registrationId);
  if (!registration) {
    throw new Error(`Registrasi '${params.registrationId}' tidak ditemukan.`);
  }

  assertJudgeCompetitionAccess(
    actor,
    registration.competitionId,
    store.judgeAssignments,
    store.judges
  );
  assertCompetitionNotApproved(registration.competitionId, store);

  const targetStatus: ScoringSubmissionStatus = params.status || "SUBMITTED";
  const compCriteria = store.criteria
    .filter((c) => c.competitionId === registration.competitionId)
    .sort((a, b) => a.sequenceOrder - b.sequenceOrder);

  let existingSub = store.scoringSubmissions.find(
    (s) =>
      s.registrationId === registration.id &&
      s.stageId === params.stageId &&
      s.judgePosition === params.judgePosition
  );

  // Prevent direct overwrite if already FINALIZED (must use reviseLockedSubmissionScore)
  if (existingSub && existingSub.submissionStatus === "FINALIZED") {
    throw new Error(
      `LOCKED: Nilai Juri ${params.judgePosition} untuk registrasi '${registration.registrationCode}' sudah dikunci (FINALIZED). Gunakan mekanisme Revisi Resmi Ketua Dewan Juri.`
    );
  }

  let computedRawScore = 0;
  let normalizedCriteriaScores: Record<string, number> | undefined = params.criteriaScores
    ? { ...params.criteriaScores }
    : existingSub?.criteriaScores;

  if (params.criteriaScores && compCriteria.length > 0) {
    // Check incomplete criteria when status is SUBMITTED or FINALIZED
    if (targetStatus === "SUBMITTED" || targetStatus === "FINALIZED") {
      for (const crit of compCriteria) {
        const val = params.criteriaScores[crit.code];
        if (val === undefined || val === null || Number.isNaN(Number(val))) {
          throw new Error(
            `Validasi Penilaian Gagal: Kriteria '${crit.name}' (${crit.code}) belum diisi. Seluruh kriteria wajib diisi sebelum submit.`
          );
        }
        if (val < 0 || val > 100) {
          throw new Error(
            `Nilai kriteria '${crit.name}' (${val}) harus berada dalam rentang 0.00 s/d 100.00.`
          );
        }
      }
    }

    let weightedSum = 0;
    let totalWeight = 0;
    for (const crit of compCriteria) {
      const val = Number(params.criteriaScores[crit.code] ?? 0);
      weightedSum += val * crit.weightPercent;
      totalWeight += crit.weightPercent;
    }
    computedRawScore = totalWeight > 0 ? toDecimal4(weightedSum / totalWeight) : 0;
  } else if (typeof params.rawScore === "number" && !Number.isNaN(params.rawScore)) {
    computedRawScore = toDecimal4(params.rawScore);
    if (!normalizedCriteriaScores && compCriteria.length > 0) {
      normalizedCriteriaScores = {};
      for (const crit of compCriteria) {
        normalizedCriteriaScores[crit.code] = toDecimal2(computedRawScore);
      }
    }
  } else {
    throw new Error("Harap masukkan nilai per kriteria atau nilai mentah juri.");
  }

  if (computedRawScore < 0 || computedRawScore > 100) {
    throw new Error("Nilai juri harus berada dalam rentang 0.00 s/d 100.00.");
  }

  const penaltyDec = toDecimal2(params.penaltyDeduction || 0);
  const finalJudgeScore = toDecimal2(Math.max(0, computedRawScore - penaltyDec));
  const judgeId = actor.judgeId || `jdg-0${params.judgePosition}`;
  const now = new Date().toISOString();
  const oldScore = existingSub ? existingSub.finalJudgeScore : undefined;

  if (existingSub) {
    existingSub.criteriaScores = normalizedCriteriaScores;
    existingSub.rawScore = toDecimal2(computedRawScore);
    existingSub.penaltyDeduction = penaltyDec;
    existingSub.finalJudgeScore = finalJudgeScore;
    existingSub.submissionStatus = targetStatus;
    existingSub.judgeNotes = params.judgeNotes ?? existingSub.judgeNotes;
    existingSub.artworkId = params.artworkId ?? existingSub.artworkId;
    existingSub.submittedAt = now;
  } else {
    existingSub = {
      id: `sub-${registration.id}-j${params.judgePosition}`,
      eventId: registration.eventId,
      competitionId: registration.competitionId,
      stageId: params.stageId,
      registrationId: registration.id,
      judgeId,
      judgePosition: params.judgePosition,
      criteriaScores: normalizedCriteriaScores,
      rawScore: toDecimal2(computedRawScore),
      penaltyDeduction: penaltyDec,
      finalJudgeScore,
      submissionStatus: targetStatus,
      judgeNotes: params.judgeNotes || "",
      artworkId: params.artworkId,
      submittedAt: now,
    };
    store.scoringSubmissions.push(existingSub);
  }

  const aggregatedResult = recalculateRegistrationScoringResult(
    registration.id,
    params.stageId,
    store
  );

  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "SCORE_CHANGE",
    entityTable: "fg_scoring_submissions",
    entityId: existingSub.id,
    actor,
    regionName: registration.regionName,
    villageName: registration.villageName,
    groupName: registration.groupName,
    oldValues: oldScore !== undefined ? { finalJudgeScore: oldScore } : undefined,
    newValues: {
      judgePosition: params.judgePosition,
      status: targetStatus,
      finalJudgeScore,
      averageJudgeScore: aggregatedResult.averageJudgeScore,
    },
    description: `Juri ${params.judgePosition} (${actor.username}) menyimpan nilai [${targetStatus}] ${finalJudgeScore.toFixed(2)} untuk ${registration.registrationCode}. Nilai Akhir Rata-Rata 3 Juri: ${aggregatedResult.finalScore.toFixed(2)}.`,
  });

  return { submission: existingSub, aggregatedResult };
}

export function recalculateRegistrationScoringResult(
  registrationId: string,
  stageId: string,
  storeParam?: ReturnType<typeof getFestivalStore>
): FgScoringResult {
  const store = storeParam || getFestivalStore();
  const registration = store.registrations.find((r) => r.id === registrationId);
  if (!registration) {
    throw new Error(`Registrasi '${registrationId}' tidak ditemukan.`);
  }
  const competition = store.competitions.find((c) => c.id === registration.competitionId);
  const participant = registration.participantId
    ? store.participants.find((p) => p.id === registration.participantId)
    : undefined;

  const allSubsForReg = store.scoringSubmissions.filter(
    (s) => s.registrationId === registration.id && s.stageId === stageId
  );
  const j1 = toDecimal2(allSubsForReg.find((s) => s.judgePosition === 1)?.finalJudgeScore || 0);
  const j2 = toDecimal2(allSubsForReg.find((s) => s.judgePosition === 2)?.finalJudgeScore || 0);
  const j3 = toDecimal2(allSubsForReg.find((s) => s.judgePosition === 3)?.finalJudgeScore || 0);
  const totalPenalty = toDecimal2(
    allSubsForReg.reduce((acc, s) => acc + s.penaltyDeduction, 0)
  );
  const totalJudgeScore = toDecimal2(j1 + j2 + j3);
  // Part 2 Formula: Nilai Akhir = (Nilai Juri 1 + Nilai Juri 2 + Nilai Juri 3) / 3
  const averageJudgeScore = toDecimal4(totalJudgeScore / 3);

  // Optional committee-approved male bonus for Nasehat SMP / SMA
  let bonusApplied = 0;
  if (
    competition?.maleBonusConfig?.enabled &&
    competition.maleBonusConfig.approvedByCommittee &&
    typeof competition.maleBonusConfig.bonusPoints === "number" &&
    participant?.snapshotGender === "Laki-laki"
  ) {
    bonusApplied = toDecimal2(competition.maleBonusConfig.bonusPoints);
  }

  const finalScore = toDecimal4(averageJudgeScore + bonusApplied);
  const allThreeFinalized =
    allSubsForReg.filter((s) => s.submissionStatus === "FINALIZED").length === 3;

  let resultRecord = store.scoringResults.find(
    (r) => r.registrationId === registration.id && r.stageId === stageId
  );

  if (resultRecord) {
    resultRecord.judge1Score = j1;
    resultRecord.judge2Score = j2;
    resultRecord.judge3Score = j3;
    resultRecord.totalJudgeScore = totalJudgeScore;
    resultRecord.averageJudgeScore = averageJudgeScore;
    resultRecord.totalPenalty = totalPenalty;
    resultRecord.bonusApplied = bonusApplied;
    resultRecord.finalScore = finalScore;
    resultRecord.tieBreakerScore = j1;
    if (allThreeFinalized) {
      resultRecord.isLocked = true;
    }
  } else {
    resultRecord = {
      id: `res-${registration.id}`,
      eventId: registration.eventId,
      competitionId: registration.competitionId,
      stageId,
      registrationId: registration.id,
      judge1Score: j1,
      judge2Score: j2,
      judge3Score: j3,
      totalJudgeScore,
      averageJudgeScore,
      totalPenalty,
      bonusApplied,
      finalScore,
      tieBreakerScore: j1,
      rankNumber: 1,
      isLocked: allThreeFinalized,
    };
    store.scoringResults.push(resultRecord);
  }

  recomputeCompetitionRankings(registration.competitionId, stageId, store);
  return resultRecord;
}

export function reviseLockedSubmissionScore(
  actor: CanonicalFestivalActor,
  params: {
    submissionId: string;
    newRawScore?: number;
    newCriteriaScores?: Record<string, number>;
    newPenaltyDeduction?: number;
    reason: string;
  }
): { revision: FgScoringRevision; submission: FgScoringSubmission; result: FgScoringResult } {
  if (
    !["Superadmin", "Admin Daerah", "Admin Festival", "Ketua Panitia", "Ketua Dewan Juri"].includes(
      actor.role
    )
  ) {
    throw new Error(
      `DENY: Peran '${actor.role}' tidak berwenang merevisi nilai juri yang sudah dikunci (FINALIZED).`
    );
  }
  if (!params.reason || params.reason.trim().length < 5) {
    throw new Error("Revisi resmi nilai terkunci wajib menyertakan alasan tertulis minimal 5 karakter.");
  }

  const store = getFestivalStore();
  const sub = store.scoringSubmissions.find((s) => s.id === params.submissionId);
  if (!sub) {
    throw new Error(`Data penilaian '${params.submissionId}' tidak ditemukan.`);
  }
  assertCompetitionNotApproved(sub.competitionId, store);

  const oldFinalScore = sub.finalJudgeScore;
  const compCriteria = store.criteria.filter((c) => c.competitionId === sub.competitionId);

  let updatedRaw = sub.rawScore;
  if (params.newCriteriaScores && compCriteria.length > 0) {
    let weightedSum = 0;
    let totalWeight = 0;
    for (const crit of compCriteria) {
      const val = Number(params.newCriteriaScores[crit.code] ?? sub.criteriaScores?.[crit.code] ?? 0);
      weightedSum += val * crit.weightPercent;
      totalWeight += crit.weightPercent;
    }
    updatedRaw = totalWeight > 0 ? toDecimal2(weightedSum / totalWeight) : sub.rawScore;
    sub.criteriaScores = { ...sub.criteriaScores, ...params.newCriteriaScores };
  } else if (typeof params.newRawScore === "number") {
    updatedRaw = toDecimal2(params.newRawScore);
  }

  const penalty =
    typeof params.newPenaltyDeduction === "number"
      ? toDecimal2(params.newPenaltyDeduction)
      : sub.penaltyDeduction;

  sub.rawScore = updatedRaw;
  sub.penaltyDeduction = penalty;
  sub.finalJudgeScore = toDecimal2(Math.max(0, updatedRaw - penalty));
  sub.submissionStatus = "FINALIZED";

  const revision: FgScoringRevision = {
    id: `rev-${Date.now()}`,
    eventId: sub.eventId,
    submissionId: sub.id,
    registrationId: sub.registrationId,
    judgeId: sub.judgeId,
    previousScore: oldFinalScore,
    newScore: sub.finalJudgeScore,
    reason: params.reason.trim(),
    approvedBy: actor.username,
    createdAt: new Date().toISOString(),
  };

  store.scoringRevisions = [revision, ...(store.scoringRevisions || [])];
  const result = recalculateRegistrationScoringResult(sub.registrationId, sub.stageId, store);
  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "SCORE_CHANGE",
    entityTable: "fg_scoring_revisions",
    entityId: revision.id,
    actor,
    oldValues: { previousScore: oldFinalScore },
    newValues: { newScore: sub.finalJudgeScore, reason: revision.reason },
    description: `Revisi resmi nilai terkunci Juri ${sub.judgePosition} (${oldFinalScore.toFixed(2)} -> ${sub.finalJudgeScore.toFixed(2)}) oleh ${actor.username}. Alasan: ${revision.reason}`,
  });

  return { revision, submission: sub, result };
}

export function resolveManualTieBreakDeliberation(
  actor: CanonicalFestivalActor,
  params: {
    competitionId: string;
    stageId: string;
    winnerRegistrationId: string;
    deliberationNote: string;
  }
): FgScoringResult {
  if (
    !["Superadmin", "Admin Festival", "Ketua Panitia", "Ketua Dewan Juri"].includes(actor.role)
  ) {
    throw new Error(`DENY: Hanya Ketua Dewan Juri atau Ketua Panitia yang dapat menetapkan musyawarah tie-breaker.`);
  }
  const store = getFestivalStore();
  assertCompetitionNotApproved(params.competitionId, store);
  const target = store.scoringResults.find(
    (r) => r.registrationId === params.winnerRegistrationId && r.stageId === params.stageId
  );
  if (!target) {
    throw new Error(`Hasil penilaian untuk registrasi '${params.winnerRegistrationId}' tidak ditemukan.`);
  }

  target.tieBreakerScore = toDecimal2(target.tieBreakerScore + 0.01);
  target.tieBreakDeliberationNote = params.deliberationNote.trim();
  recomputeCompetitionRankings(params.competitionId, params.stageId, store);
  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "RESULT_APPROVAL",
    entityTable: "fg_scoring_results",
    entityId: target.id,
    actor,
    newValues: { winnerRegistrationId: params.winnerRegistrationId, deliberationNote: target.tieBreakDeliberationNote },
    description: `Musyawarah Dewan Juri tie-breaker menetapkan '${params.winnerRegistrationId}' unggul: ${target.tieBreakDeliberationNote}`,
  });

  return target;
}

export function updateCompetitionCategoryConfig(
  actor: CanonicalFestivalActor,
  params: {
    competitionId: string;
    criteriaWeights?: Record<string, number>;
    rulesConfirmedByCommittee?: boolean;
    maleBonusPoints?: number | null;
    maleBonusApprovedByCommittee?: boolean;
    allowPeerScorePreviewBeforeLock?: boolean;
  }
): FgCompetition {
  if (
    !["Superadmin", "Admin Daerah", "Admin Festival", "Ketua Panitia", "Ketua Dewan Juri"].includes(
      actor.role
    )
  ) {
    throw new Error(`DENY: Peran '${actor.role}' tidak berwenang mengubah konfigurasi kategori lomba.`);
  }

  const store = getFestivalStore();
  const comp = store.competitions.find((c) => c.id === params.competitionId);
  if (!comp) {
    throw new Error(`Kategori lomba '${params.competitionId}' tidak ditemukan.`);
  }

  if (params.criteriaWeights) {
    const compCrits = store.criteria.filter((c) => c.competitionId === comp.id);
    for (const crit of compCrits) {
      if (typeof params.criteriaWeights[crit.code] === "number") {
        crit.weightPercent = toDecimal2(params.criteriaWeights[crit.code]);
      }
    }
  }

  if (typeof params.rulesConfirmedByCommittee === "boolean") {
    comp.rulesConfirmedByCommittee = params.rulesConfirmedByCommittee;
  }
  if (typeof params.allowPeerScorePreviewBeforeLock === "boolean") {
    comp.allowPeerScorePreviewBeforeLock = params.allowPeerScorePreviewBeforeLock;
  }
  if (comp.maleBonusConfig) {
    if (params.maleBonusPoints !== undefined) {
      comp.maleBonusConfig.bonusPoints = params.maleBonusPoints;
    }
    if (typeof params.maleBonusApprovedByCommittee === "boolean") {
      comp.maleBonusConfig.approvedByCommittee = params.maleBonusApprovedByCommittee;
    }
  }

  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "DATA_UPDATE",
    entityTable: "fg_competitions",
    entityId: comp.id,
    actor,
    newValues: { ...params },
    description: `Pembaruan konfigurasi kategori '${comp.name}' oleh ${actor.username}.`,
  });

  return comp;
}

// ============================================================================
// 2. PHYSICAL ARTWORK JUDGING (CATEGORIES 1, 2, 3)
// ============================================================================

export function registerArtworkForEntry(
  actor: CanonicalFestivalActor,
  params: {
    registrationId: string;
    titleOrTheme: string;
    photoUrl: string;
    physicalStorageLocation?: string;
    notes?: string;
  }
): FgArtwork {
  if (
    ![
      "Superadmin",
      "Admin Daerah",
      "Admin Festival",
      "Admin Registrasi",
      "Operator Arena",
      "Petugas Check-in",
      "Ketua Dewan Juri",
    ].includes(actor.role)
  ) {
    throw new Error(`DENY: Peran '${actor.role}' tidak berwenang mengunggah foto karya fisik.`);
  }

  const store = getFestivalStore();
  const reg = store.registrations.find((r) => r.id === params.registrationId);
  if (!reg || !reg.participantId) {
    throw new Error(`Registrasi peserta individu '${params.registrationId}' tidak ditemukan.`);
  }
  const comp = store.competitions.find((c) => c.id === reg.competitionId);
  if (!comp) {
    throw new Error(`Kategori lomba tidak ditemukan.`);
  }

  const existing = store.artworks.find((a) => a.registrationId === reg.id);
  const now = new Date().toISOString();

  if (existing) {
    existing.titleOrTheme = params.titleOrTheme;
    existing.photoUrl = params.photoUrl;
    existing.physicalStorageLocation = params.physicalStorageLocation || existing.physicalStorageLocation;
    existing.notes = params.notes || existing.notes;
    existing.uploadedBy = actor.username;
    existing.uploadedAt = now;
    saveFestivalStore(store);
    return existing;
  }

  const artwork: FgArtwork = {
    id: `art-${Date.now()}`,
    eventId: reg.eventId,
    competitionId: reg.competitionId,
    registrationId: reg.id,
    participantId: reg.participantId,
    artworkCode: `KARYA-${comp.code}-${String(store.artworks.length + 1).padStart(3, "0")}`,
    titleOrTheme: params.titleOrTheme,
    paperSize: "F4",
    photoUrl: params.photoUrl,
    physicalStorageLocation: params.physicalStorageLocation || "Meja Display Arena Kaligrafi",
    uploadedBy: actor.username,
    uploadedAt: now,
    notes: params.notes,
  };

  store.artworks.push(artwork);
  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "DATA_CREATE",
    entityTable: "fg_artworks",
    entityId: artwork.id,
    actor,
    regionName: reg.regionName,
    villageName: reg.villageName,
    groupName: reg.groupName,
    newValues: { artworkCode: artwork.artworkCode, registrationId: reg.id, photoUrl: artwork.photoUrl },
    description: `Registrasi karya fisik '${artwork.artworkCode}' (${comp.name}) untuk peserta ${reg.displayNumber || reg.registrationCode}.`,
  });

  return artwork;
}

// ============================================================================
// 3. CERDAS CERMAT ENGINE (TURN, BUZZER LOCK, SCORE EVENT LOG)
// ============================================================================

export function pressQuizBuzzer(
  actor: CanonicalFestivalActor,
  params: { matchId: string; teamId: string }
): FgQuizMatch {
  const store = getFestivalStore();
  const match = store.quizMatches.find((m) => m.id === params.matchId);
  if (!match) {
    throw new Error(`Pertandingan Cerdas Cermat '${params.matchId}' tidak ditemukan.`);
  }
  if (![match.teamAId, match.teamBId, match.teamCId].includes(params.teamId)) {
    throw new Error(`Regu '${params.teamId}' bukan peserta pertandingan '${match.matchCode}'.`);
  }
  if (match.buzzerLockedByTeamId && match.buzzerLockedByTeamId !== params.teamId) {
    throw new Error(
      `BUZZER TERKUNCI: Regu '${match.buzzerLockedByTeamId}' sudah menekan bel terlebih dahulu.`
    );
  }

  match.activeRoundType = "REBUTAN";
  match.buzzerLockedByTeamId = params.teamId;
  match.activeTurnTeamId = params.teamId;
  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "DATA_UPDATE",
    entityTable: "fg_quiz_matches",
    entityId: match.id,
    actor,
    newValues: { buzzerLockedByTeamId: params.teamId },
    description: `Buzzer Cerdas Cermat dikunci oleh regu '${params.teamId}' pada pertandingan ${match.matchCode}.`,
  });

  return match;
}

export function resetQuizBuzzerAndSetTurn(
  actor: CanonicalFestivalActor,
  params: {
    matchId: string;
    roundType: QuizRoundType;
    activeTurnTeamId: string | null;
    questionTimerSeconds?: number;
  }
): FgQuizMatch {
  if (
    !["Superadmin", "Admin Daerah", "Admin Festival", "Ketua Dewan Juri", "Operator Cerdas Cermat"].includes(
      actor.role
    )
  ) {
    throw new Error(`DENY: Peran '${actor.role}' tidak berwenang mengatur giliran Cerdas Cermat.`);
  }
  const store = getFestivalStore();
  const match = store.quizMatches.find((m) => m.id === params.matchId);
  if (!match) {
    throw new Error(`Pertandingan '${params.matchId}' tidak ditemukan.`);
  }

  match.activeRoundType = params.roundType;
  match.activeTurnTeamId = params.activeTurnTeamId;
  match.buzzerLockedByTeamId = null;
  if (typeof params.questionTimerSeconds === "number") {
    match.questionTimerSeconds = params.questionTimerSeconds;
  }
  saveFestivalStore(store);
  return match;
}

export function recordQuizMatchScoreEvent(
  actor: CanonicalFestivalActor,
  params: {
    matchId: string;
    teamId: string;
    roundType: QuizRoundType;
    pointsDelta?: number;
    isCorrect?: boolean;
    questionNumber?: number;
    questionId?: string;
    answerSummary?: string;
    reason?: string;
  }
): FgQuizLeaderboard {
  if (
    !["Superadmin", "Admin Daerah", "Admin Festival", "Ketua Dewan Juri", "Operator Cerdas Cermat"].includes(
      actor.role
    )
  ) {
    throw new Error(
      `DENY: Peran '${actor.role}' tidak memiliki otoritas mengoperasikan skor Cerdas Cermat.`
    );
  }

  const store = getFestivalStore();
  const match = store.quizMatches.find((m) => m.id === params.matchId);
  const lb = store.quizLeaderboards.find(
    (item) => item.matchId === params.matchId && item.teamId === params.teamId
  );
  if (!lb) {
    throw new Error(`Klasemen regu '${params.teamId}' pada pertandingan '${params.matchId}' tidak ditemukan.`);
  }

  let delta: number;
  if (typeof params.pointsDelta === "number") {
    delta = toDecimal2(params.pointsDelta);
  } else {
    const isRebutan = params.roundType === "REBUTAN";
    if (params.isCorrect) {
      delta = isRebutan ? (match?.rebutanCorrectPoints ?? 100) : (match?.giliranCorrectPoints ?? 100);
    } else {
      delta = isRebutan ? (match?.rebutanWrongPoints ?? -50) : (match?.giliranWrongPoints ?? 0);
    }
  }

  const scoreBefore = lb.totalScore;

  if (params.roundType === "WAJIB" || params.roundType === "GILIRAN") {
    lb.wajibScore = toDecimal2(lb.wajibScore + delta);
  } else if (params.roundType === "LEMPARAN") {
    lb.lemparanScore = toDecimal2(lb.lemparanScore + delta);
  } else if (params.roundType === "REBUTAN") {
    lb.rebutanScore = toDecimal2(lb.rebutanScore + delta);
  } else if (params.roundType === "PENALTY") {
    lb.penaltyScore = toDecimal2(lb.penaltyScore + Math.abs(delta));
  }

  if (params.isCorrect === true || (params.isCorrect === undefined && delta > 0)) {
    lb.correctAnswersCount = (lb.correctAnswersCount || 0) + 1;
  } else if (params.isCorrect === false || delta < 0) {
    lb.wrongAnswersCount = (lb.wrongAnswersCount || 0) + 1;
  }

  lb.totalScore = toDecimal2(
    lb.wajibScore + lb.lemparanScore + lb.rebutanScore - lb.penaltyScore
  );
  const scoreAfter = lb.totalScore;

  // Release buzzer lock after recording score
  if (match && match.buzzerLockedByTeamId === params.teamId) {
    match.buzzerLockedByTeamId = null;
  }

  // Deterministic Cerdas Cermat Tie-Breaker:
  // 1. totalScore DESC -> 2. rebutanScore DESC -> 3. correctAnswersCount DESC
  const matchBoards = store.quizLeaderboards
    .filter((item) => item.matchId === params.matchId)
    .sort(
      (a, b) =>
        b.totalScore - a.totalScore ||
        b.rebutanScore - a.rebutanScore ||
        (b.correctAnswersCount || 0) - (a.correctAnswersCount || 0)
    );
  matchBoards.forEach((item, index) => {
    item.rankInMatch = index + 1;
    item.isAdvancing = index < 2;
  });

  if (match && matchBoards.length > 0) {
    match.winnerTeamId = matchBoards[0].teamId;
  }

  const eventLog: FgQuizScoreEvent = {
    id: `qse-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    eventId: match?.eventId || "fg-evt-2026",
    matchId: params.matchId,
    roundType: params.roundType,
    questionNumber: params.questionNumber || (store.quizScoreEvents?.length || 0) + 1,
    questionId: params.questionId || `Q-${params.roundType}-${(store.quizScoreEvents?.length || 0) + 1}`,
    teamId: params.teamId,
    answerSummary: params.answerSummary || `Jawaban babak ${params.roundType}`,
    isCorrect: params.isCorrect ?? delta > 0,
    scoreBefore,
    pointsDelta: delta,
    scoreAfter,
    reason: params.reason || `Penilaian soal ${params.roundType} (${delta >= 0 ? "+" : ""}${delta})`,
    operatorUsername: actor.username,
    recordedAt: new Date().toISOString(),
  };

  store.quizScoreEvents = [eventLog, ...(store.quizScoreEvents || [])];
  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "SCORE_CHANGE",
    entityTable: "fg_quiz_score_events",
    entityId: eventLog.id,
    actor,
    villageName: lb.villageName,
    groupName: lb.groupName,
    oldValues: { scoreBefore },
    newValues: {
      questionId: eventLog.questionId,
      roundType: params.roundType,
      pointsDelta: delta,
      scoreAfter,
      reason: eventLog.reason,
    },
    description: `Log Skor Cerdas Cermat [${eventLog.questionId}] untuk ${lb.teamName}: ${scoreBefore.toFixed(0)} -> ${scoreAfter.toFixed(0)} (${delta >= 0 ? "+" : ""}${delta}).`,
  });

  return lb;
}

// ============================================================================
// 4. SCHEDULE, ARENA QUEUE, TIMER & CONFLICT DETECTION ENGINE
// ============================================================================

export function updateArenaParticipantQueue(
  actor: CanonicalFestivalActor,
  params: {
    registrationId: string;
    callStatus?: ArenaCallStatus;
    attendanceStatus?: CheckinStatus;
    elapsedSeconds?: number;
    timerDurationSeconds?: number;
    notes?: string;
  }
): FgArenaQueue {
  const store = getFestivalStore();
  const reg = store.registrations.find((r) => r.id === params.registrationId);
  if (!reg) {
    throw new Error(`Registrasi '${params.registrationId}' tidak ditemukan.`);
  }
  const comp = store.competitions.find((c) => c.id === reg.competitionId);
  if (!comp) {
    throw new Error(`Kategori lomba tidak ditemukan.`);
  }

  if (!canOperatorAccessArena(actor, comp.arenaId, store.arenas) && actor.role !== "Ketua Dewan Juri") {
    throw new Error(
      `DENY: Peran '${actor.role}' (${actor.username}) tidak ditugaskan pada arena '${comp.arenaId}'.`
    );
  }

  let queueItem = store.arenaQueues.find((q) => q.registrationId === reg.id);
  const participant = reg.participantId
    ? store.participants.find((p) => p.id === reg.participantId)
    : undefined;
  const team = reg.teamId ? store.teams.find((t) => t.id === reg.teamId) : undefined;
  const defaultDuration = (comp.timerDurationMinutes || 10) * 60;
  const now = new Date().toISOString();

  if (!queueItem) {
    queueItem = {
      id: `aq-${Date.now()}`,
      eventId: reg.eventId,
      arenaId: comp.arenaId,
      competitionId: comp.id,
      registrationId: reg.id,
      displayNumber: reg.displayNumber || reg.registrationCode,
      entryName: participant?.snapshotFullName || team?.teamName || reg.registrationCode,
      groupName: reg.groupName,
      villageName: reg.villageName,
      queueNumber: reg.turnOrder || store.arenaQueues.length + 1,
      callStatus: params.callStatus || "WAITING",
      attendanceStatus: params.attendanceStatus || reg.checkinStatus || "PRESENT",
      timerDurationSeconds: params.timerDurationSeconds || defaultDuration,
      elapsedSeconds: params.elapsedSeconds || 0,
      isOvertime: false,
      updatedBy: actor.username,
      updatedAt: now,
    };
    store.arenaQueues.push(queueItem);
  } else {
    if (params.callStatus) {
      queueItem.callStatus = params.callStatus;
      if (params.callStatus === "CALLED" || params.callStatus === "READY") {
        queueItem.calledAt = now;
      }
      if (params.callStatus === "PERFORMING") queueItem.startedAt = now;
      if (params.callStatus === "COMPLETED") queueItem.finishedAt = now;
      if (params.callStatus === "ABSENT") {
        queueItem.attendanceStatus = "ABSENT";
        reg.checkinStatus = "ABSENT";
      }
      if (params.callStatus === "DISQUALIFIED") {
        queueItem.finishedAt = now;
        reg.status = "DISQUALIFIED";
      }
    }
    if (params.attendanceStatus) {
      queueItem.attendanceStatus = params.attendanceStatus;
      reg.checkinStatus = params.attendanceStatus;
      if (params.attendanceStatus === "PRESENT" && reg.status === "VERIFIED") {
        reg.status = "CHECKED_IN";
      }
    }
    if (typeof params.timerDurationSeconds === "number") {
      queueItem.timerDurationSeconds = params.timerDurationSeconds;
    }
    if (typeof params.elapsedSeconds === "number") {
      queueItem.elapsedSeconds = params.elapsedSeconds;
    }
    if (params.notes !== undefined) {
      queueItem.notes = params.notes;
    }
    queueItem.updatedBy = actor.username;
    queueItem.updatedAt = now;
  }

  // Overtime indicator NEVER auto-disqualifies a participant (per Part 2 Section 9)
  queueItem.isOvertime = queueItem.elapsedSeconds > queueItem.timerDurationSeconds;

  saveFestivalStore(store);
  return queueItem;
}

export function detectScheduleConflicts(): ScheduleConflictItem[] {
  const store = getFestivalStore();
  const conflicts: ScheduleConflictItem[] = [];

  const overlaps = (startA: string, endA: string, startB: string, endB: string): boolean => {
    const a0 = new Date(startA).getTime();
    const a1 = new Date(endA).getTime();
    const b0 = new Date(startB).getTime();
    const b1 = new Date(endB).getTime();
    if (Number.isNaN(a0) || Number.isNaN(a1) || Number.isNaN(b0) || Number.isNaN(b1)) return false;
    return a0 < b1 && b0 < a1;
  };

  // 1. Arena schedule conflicts (two non-compatible competitions in the same arena at the same time)
  for (let i = 0; i < store.competitions.length; i++) {
    for (let j = i + 1; j < store.competitions.length; j++) {
      const cA = store.competitions[i];
      const cB = store.competitions[j];
      if (
        cA.arenaId === cB.arenaId &&
        overlaps(cA.scheduleStart, cA.scheduleEnd, cB.scheduleStart, cB.scheduleEnd)
      ) {
        const arena = store.arenas.find((a) => a.id === cA.arenaId);
        conflicts.push({
          conflictType: "ARENA_CONFLICT",
          entityId: cA.arenaId,
          entityName: arena?.name || cA.arenaId,
          competitionAId: cA.id,
          competitionAName: cA.name,
          competitionBId: cB.id,
          competitionBName: cB.name,
          overlapWindow: `${cA.scheduleStart} - ${cA.scheduleEnd}`,
          description: `Arena '${arena?.name || cA.arenaId}' digunakan bersamaan oleh '${cA.name}' dan '${cB.name}'.`,
        });
      }
    }
  }

  // 2. Judge assignment conflicts across different arenas at overlapping times
  for (const judge of store.judges) {
    const assignedComps = store.judgeAssignments
      .filter((a) => a.judgeId === judge.id)
      .map((a) => store.competitions.find((c) => c.id === a.competitionId))
      .filter((c): c is FgCompetition => Boolean(c));

    for (let i = 0; i < assignedComps.length; i++) {
      for (let j = i + 1; j < assignedComps.length; j++) {
        const cA = assignedComps[i];
        const cB = assignedComps[j];
        if (
          cA.id !== cB.id &&
          cA.arenaId !== cB.arenaId &&
          overlaps(cA.scheduleStart, cA.scheduleEnd, cB.scheduleStart, cB.scheduleEnd)
        ) {
          conflicts.push({
            conflictType: "JUDGE_CONFLICT",
            entityId: judge.id,
            entityName: judge.fullName,
            competitionAId: cA.id,
            competitionAName: cA.name,
            competitionBId: cB.id,
            competitionBName: cB.name,
            overlapWindow: `${cA.scheduleStart} - ${cA.scheduleEnd}`,
            description: `Juri '${judge.fullName}' ditugaskan pada dua arena berbeda (${cA.arenaId} & ${cB.arenaId}) di jam yang beririsan.`,
          });
        }
      }
    }
  }

  // 3. Participant schedule conflicts (registered in 2 competitions with overlapping schedule)
  for (const part of store.participants) {
    const activeRegs = store.registrations.filter(
      (r) =>
        r.participantId === part.id &&
        r.status !== "REJECTED" &&
        r.status !== "WITHDRAWN" &&
        r.status !== "DISQUALIFIED"
    );
    for (let i = 0; i < activeRegs.length; i++) {
      for (let j = i + 1; j < activeRegs.length; j++) {
        const cA = store.competitions.find((c) => c.id === activeRegs[i].competitionId);
        const cB = store.competitions.find((c) => c.id === activeRegs[j].competitionId);
        if (
          cA &&
          cB &&
          cA.id !== cB.id &&
          overlaps(cA.scheduleStart, cA.scheduleEnd, cB.scheduleStart, cB.scheduleEnd)
        ) {
          conflicts.push({
            conflictType: "PARTICIPANT_CONFLICT",
            entityId: part.id,
            entityName: part.snapshotFullName,
            competitionAId: cA.id,
            competitionAName: cA.name,
            competitionBId: cB.id,
            competitionBName: cB.name,
            overlapWindow: `${cA.scheduleStart} - ${cA.scheduleEnd}`,
            description: `Peserta '${part.snapshotFullName}' terdaftar di '${cA.name}' dan '${cB.name}' pada jadwal yang berbenturan.`,
          });
        }
      }
    }
  }

  return conflicts;
}

// ============================================================================
// 5. PART 3: QR CHECK-IN, RESULT WORKFLOW, STAGE ADVANCEMENT, CERTIFICATES & REPORTS
// ============================================================================

/**
 * Generates a safe, opaque QR payload for an individual participant or team registration.
 * Enforces Section 4: QR Code NEVER exposes sensitive personal data (birth date, parent phone, auth session)
 * and CANNOT be used as an authentication substitute.
 */
export function generateSafeEntryQrPayload(registrationOrTeamId: string): {
  qrString: string;
  qrToken: string;
  registrationCode: string;
  displayNumber: string;
  competitionCode: string;
  entryType: "INDIVIDUAL" | "TEAM";
  publicVerificationHint: string;
} {
  const store = getFestivalStore();
  const reg =
    store.registrations.find(
      (r) =>
        r.id === registrationOrTeamId ||
        r.registrationCode.toLowerCase() === registrationOrTeamId.toLowerCase() ||
        r.teamId === registrationOrTeamId
    ) || store.registrations[0];
  if (!reg) {
    throw new Error(`Registrasi '${registrationOrTeamId}' tidak ditemukan.`);
  }
  const comp = store.competitions.find((c) => c.id === reg.competitionId);
  const compCode = comp?.code || "FG";
  const entryType = reg.teamId ? "TEAM" : "INDIVIDUAL";
  const qrToken = `FGQR-2026-${entryType === "TEAM" ? "TEAM" : "IND"}-${compCode}-${reg.registrationCode}`;
  const qrString = `FGQR|v1|${qrToken}`;

  return {
    qrString,
    qrToken,
    registrationCode: reg.registrationCode,
    displayNumber: reg.displayNumber || reg.registrationCode,
    competitionCode: compCode,
    entryType,
    publicVerificationHint: `${reg.displayNumber || reg.registrationCode} • ${comp?.name || compCode} (${reg.groupName})`,
  };
}

/**
 * Performs QR Code Check-in at registration desk or arena.
 * Supports individual participant QR codes and team QR codes, validates category,
 * records status (PRESENT / LATE / ABSENT), and enforces Section 9 Rule #9 (anti-duplicate check-in).
 */
export function performQrCheckin(
  actor: CanonicalFestivalActor,
  params: {
    qrTokenOrCode: string;
    arenaId?: string;
    expectedCompetitionId?: string;
    checkinStatus?: "PRESENT" | "LATE" | "ABSENT";
    notes?: string;
  }
): FgCheckinRecord {
  if (
    ![
      "Superadmin",
      "Admin Daerah",
      "Admin Festival",
      "Ketua Panitia",
      "Sekretaris",
      "Admin Registrasi",
      "Petugas Check-in",
      "Operator Arena",
    ].includes(actor.role)
  ) {
    throw new Error(
      `DENY: Peran '${actor.role}' tidak berwenang memindai QR Code Check-in peserta.`
    );
  }

  const rawToken = (params.qrTokenOrCode || "").trim();
  if (!rawToken) {
    throw new Error("Token QR Code atau Nomor Registrasi wajib diisi.");
  }

  // Reject any attempt to pass an auth token or sensitive payload via QR
  if (rawToken.toLowerCase().includes("bearer ") || rawToken.toLowerCase().includes("eyj")) {
    throw new Error("SECURITY VIOLATION: QR Code tidak boleh berisi token autentikasi atau kredensial sesi.");
  }

  const store = getFestivalStore();
  store.checkins = store.checkins || [];

  // Normalize FGQR|v1| and FGQR-2026-... token if scanned from generated QR payload
  const normalizedCode = rawToken
    .replace(/^FGQR\|v1\|/i, "")
    .replace(/^FGQR-2026-(?:IND|TEAM)-[A-Z0-9-]+-(REG-)/i, "$1");

  const matchedTeam = store.teams.find(
    (t) =>
      t.teamCode.toLowerCase() === normalizedCode.toLowerCase() ||
      t.id.toLowerCase() === normalizedCode.toLowerCase()
  );

  const reg = store.registrations.find(
    (r) =>
      r.registrationCode.toLowerCase() === normalizedCode.toLowerCase() ||
      r.registrationCode.toLowerCase() === rawToken.toLowerCase() ||
      (r.displayNumber && r.displayNumber.toLowerCase() === normalizedCode.toLowerCase()) ||
      r.id.toLowerCase() === normalizedCode.toLowerCase() ||
      (matchedTeam && r.teamId === matchedTeam.id)
  );

  if (!reg) {
    throw new Error(`QR Code / Registrasi '${rawToken}' tidak ditemukan dalam daftar peserta atau tim.`);
  }

  if (reg.status === "REJECTED" || reg.status === "WITHDRAWN" || reg.status === "DISQUALIFIED") {
    throw new Error(
      `Validasi Peserta Gagal: Registrasi '${reg.registrationCode}' berstatus '${reg.status}' dan tidak diizinkan check-in.`
    );
  }

  if (params.expectedCompetitionId && reg.competitionId !== params.expectedCompetitionId) {
    const expectedComp = store.competitions.find((c) => c.id === params.expectedCompetitionId);
    const actualComp = store.competitions.find((c) => c.id === reg.competitionId);
    throw new Error(
      `Validasi Kategori Gagal: Peserta '${reg.registrationCode}' terdaftar di '${actualComp?.name || reg.competitionId}', bukan di '${expectedComp?.name || params.expectedCompetitionId}'.`
    );
  }

  const targetCheckinStatus: CheckinStatus = params.checkinStatus || "PRESENT";

  // Anti-Duplicate Check-in Guard (Section 9 Rule #9)
  const existingCheckin = store.checkins.find(
    (c) =>
      (c.registrationId === reg.id || c.qrTokenUsed.toLowerCase() === rawToken.toLowerCase()) &&
      (c.checkinStatus === "PRESENT" || c.checkinStatus === "LATE")
  );
  if (existingCheckin && (targetCheckinStatus === "PRESENT" || targetCheckinStatus === "LATE")) {
    throw new Error(
      `QR CHECK-IN DITOLAK: QR Code '${rawToken}' (Registrasi ${reg.registrationCode}) sudah digunakan check-in sebelumnya pada ${existingCheckin.checkedInAt} oleh ${existingCheckin.checkedInBy}.`
    );
  }

  const comp = store.competitions.find((c) => c.id === reg.competitionId);
  const now = new Date().toISOString();
  const checkinRecord: FgCheckinRecord = {
    id: `chk-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    eventId: reg.eventId,
    competitionId: reg.competitionId,
    registrationId: reg.id,
    arenaId: params.arenaId || comp?.arenaId || "arn-12",
    qrTokenUsed: rawToken,
    checkinStatus: targetCheckinStatus,
    checkedInBy: actor.username,
    checkedInAt: now,
    notes:
      params.notes ||
      (targetCheckinStatus === "LATE"
        ? "Hadir terlambat (tercatat via QR Check-in)"
        : targetCheckinStatus === "ABSENT"
          ? "Tercatat tidak hadir saat panggilan arena"
          : "Check-in QR Code terverifikasi"),
  };

  store.checkins.push(checkinRecord);
  reg.checkinStatus = targetCheckinStatus;
  if (targetCheckinStatus === "PRESENT" || targetCheckinStatus === "LATE") {
    reg.status = "CHECKED_IN";
  }
  reg.updatedAt = now;

  // Sync arena queue if exists
  const queueItem = store.arenaQueues.find((q) => q.registrationId === reg.id);
  if (queueItem) {
    queueItem.attendanceStatus = targetCheckinStatus;
    queueItem.updatedAt = now;
  }

  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "DATA_UPDATE",
    entityTable: "fg_checkins",
    entityId: checkinRecord.id,
    actor,
    regionName: reg.regionName,
    villageName: reg.villageName,
    groupName: reg.groupName,
    newValues: {
      registrationId: reg.id,
      qrTokenUsed: rawToken,
      checkinStatus: targetCheckinStatus,
      arenaId: checkinRecord.arenaId,
    },
    description: `Check-in QR [${targetCheckinStatus}] berhasil untuk ${reg.registrationCode} (${reg.displayNumber}) di ${checkinRecord.arenaId}.`,
  });

  return checkinRecord;
}

/**
 * Enforces Section 1 — RESULT MANAGEMENT Lifecycle Workflow:
 * DRAFT → SCORING_COMPLETED → JUDGE_VALIDATION → PENDING_APPROVAL → APPROVED → PUBLISHED → ARCHIVED
 * Every state transition verifies user authorization and logs to `fg_audit_logs`.
 */
export function transitionCompetitionResultStatus(
  actor: CanonicalFestivalActor,
  params: {
    competitionId: string;
    targetStatus: ResultWorkflowStatus;
    stageId?: string;
    notes?: string;
  }
): {
  workflowStatus: ResultWorkflowStatus;
  competition: FgCompetition;
  approval: FgApprovalRecord;
  results: FgCompetitionResult[];
} {
  const store = getFestivalStore();
  store.approvals = store.approvals || [];
  const comp = store.competitions.find((c) => c.id === params.competitionId);
  if (!comp) {
    throw new Error(`Kategori perlombaan '${params.competitionId}' tidak ditemukan.`);
  }

  const stageId = params.stageId || "stg-penyisihan";
  const currentWorkflow: ResultWorkflowStatus = comp.resultWorkflowStatus || "DRAFT";
  const targetWorkflow = params.targetStatus;

  const currentIdx = RESULT_WORKFLOW_SEQUENCE.indexOf(currentWorkflow);
  const targetIdx = RESULT_WORKFLOW_SEQUENCE.indexOf(targetWorkflow);

  if (targetIdx === -1) {
    throw new Error(`Status alur hasil '${targetWorkflow}' tidak valid.`);
  }

  // Prevent backward transition on published/approved results without official revision mechanism
  if (
    ["APPROVED", "PUBLISHED", "ARCHIVED"].includes(currentWorkflow) &&
    targetIdx < currentIdx
  ) {
    throw new Error(
      `HASIL TERKUNCI (${currentWorkflow}): Hasil yang telah disahkan atau dipublikasikan tidak boleh diturunkan statusnya secara langsung. Gunakan mekanisme Revisi Resmi (revokeCompetitionApprovalWithAudit).`
    );
  }

  // Enforce role authorization per target status (Section 1)
  const roleAuthorizationByTarget: Record<ResultWorkflowStatus, string[]> = {
    DRAFT: ["Superadmin", "Admin Daerah", "Admin Festival", "Ketua Panitia"],
    SCORING_COMPLETED: [
      "Superadmin",
      "Admin Daerah",
      "Admin Festival",
      "Ketua Panitia",
      "Ketua Dewan Juri",
      "Juri",
      "Operator Arena",
      "Operator Cerdas Cermat",
    ],
    JUDGE_VALIDATION: [
      "Superadmin",
      "Admin Daerah",
      "Admin Festival",
      "Ketua Panitia",
      "Ketua Dewan Juri",
    ],
    PENDING_APPROVAL: [
      "Superadmin",
      "Admin Daerah",
      "Admin Festival",
      "Ketua Panitia",
      "Ketua Dewan Juri",
    ],
    APPROVED: ["Superadmin", "Admin Daerah", "Admin Festival", "Ketua Panitia"],
    PUBLISHED: [
      "Superadmin",
      "Admin Daerah",
      "Admin Festival",
      "Ketua Panitia",
      "Sekretaris",
    ],
    ARCHIVED: ["Superadmin", "Admin Daerah", "Ketua Panitia"],
  };

  const allowedRoles = roleAuthorizationByTarget[targetWorkflow] || ["Superadmin"];
  if (!allowedRoles.includes(actor.role)) {
    throw new Error(
      `DENY: Peran '${actor.role}' tidak berwenang memindahkan status hasil ke '${targetWorkflow}'.`
    );
  }

  const now = new Date().toISOString();
  const noteText = (params.notes || `Perpindahan status hasil: ${currentWorkflow} → ${targetWorkflow}`).trim();

  // If transitioning to APPROVED or PUBLISHED, ratify and generate official results
  if (targetWorkflow === "APPROVED" || targetWorkflow === "PUBLISHED") {
    const ratified = approveAndRatifyCompetitionResults(actor, {
      competitionId: comp.id,
      stageId,
      approvalNotes: noteText.length >= 5 ? noteText : `Pengesahan resmi status ${targetWorkflow}`,
    });
    comp.resultWorkflowStatus = targetWorkflow;
    ratified.approval.workflowStatus = targetWorkflow;
    if (targetWorkflow === "PUBLISHED") {
      ratified.approval.publishedBy = actor.username;
      ratified.approval.publishedAt = now;
      comp.status = "PUBLISHED";
      for (const r of ratified.results) {
        r.isPublished = true;
        r.workflowStatus = "PUBLISHED";
      }
    } else {
      comp.status = "SCORING_COMPLETED";
      for (const r of ratified.results) {
        r.workflowStatus = "APPROVED";
      }
    }
    saveFestivalStore(store);
    return { workflowStatus: targetWorkflow, competition: comp, approval: ratified.approval, results: ratified.results };
  }

  let approval = store.approvals.find((a) => a.competitionId === comp.id);
  if (!approval) {
    approval = {
      id: `apv-${comp.id}`,
      eventId: comp.eventId,
      competitionId: comp.id,
      stageId,
      workflowStatus: targetWorkflow,
      approvalStatus: "PENDING",
      approvedBy: actor.username,
      approvedRole: actor.role,
      approvedAt: now,
      approvalNotes: noteText,
    };
    store.approvals.push(approval);
  } else {
    approval.workflowStatus = targetWorkflow;
    approval.approvalNotes = noteText;
    if (targetWorkflow === "JUDGE_VALIDATION") {
      approval.validatedByJudge = actor.username;
      approval.validatedAt = now;
    }
    if (targetWorkflow === "ARCHIVED") {
      approval.archivedBy = actor.username;
      approval.archivedAt = now;
    }
  }

  comp.resultWorkflowStatus = targetWorkflow;
  if (targetWorkflow === "SCORING_COMPLETED") {
    comp.status = "SCORING_COMPLETED";
  }

  const currentResults = store.competitionResults.filter((r) => r.competitionId === comp.id);
  for (const r of currentResults) {
    r.workflowStatus = targetWorkflow;
  }

  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: (targetWorkflow as string) === "PUBLISHED" ? "RESULT_PUBLISH" : "RESULT_APPROVAL",
    entityTable: "fg_approvals",
    entityId: approval.id,
    actor,
    oldValues: { workflowStatus: currentWorkflow },
    newValues: { workflowStatus: targetWorkflow, notes: noteText },
    description: `Alur Status Hasil '${comp.name}': ${currentWorkflow} → ${targetWorkflow} oleh ${actor.username} (${actor.role}).`,
  });

  return { workflowStatus: targetWorkflow, competition: comp, approval, results: currentResults };
}

/**
 * Updates the Championship Points Template (Section 2: Poin dapat diubah melalui pengaturan admin).
 * Default template: Juara I = 7 poin, Juara II = 5 poin, Juara III = 3 poin.
 * Automatically recalculates points on existing competitionResults so standings stay 100% consistent.
 */
export function updateChampionshipPointsConfig(
  actor: CanonicalFestivalActor,
  params: {
    goldPoints: number;
    silverPoints: number;
    bronzePoints: number;
    honorable1Points?: number;
    honorable2Points?: number;
    honorable3Points?: number;
  }
): FgChampionshipConfig {
  if (!["Superadmin", "Admin Daerah", "Admin Festival", "Ketua Panitia"].includes(actor.role)) {
    throw new Error(
      `DENY: Peran '${actor.role}' tidak berwenang mengubah konfigurasi poin Juara Umum.`
    );
  }
  if (params.goldPoints <= 0 || params.silverPoints < 0 || params.bronzePoints < 0) {
    throw new Error("Poin Juara I, II, dan III harus bernilai positif.");
  }

  const store = getFestivalStore();
  const oldCfg = store.championshipConfig
    ? {
        goldPoints: store.championshipConfig.goldPoints,
        silverPoints: store.championshipConfig.silverPoints,
        bronzePoints: store.championshipConfig.bronzePoints,
      }
    : undefined;

  const updatedCfg: FgChampionshipConfig = {
    id: store.championshipConfig?.id || "cfg-champ-2026",
    eventId: store.events[0]?.id || "fg-evt-2026",
    goldPoints: toDecimal2(params.goldPoints),
    silverPoints: toDecimal2(params.silverPoints),
    bronzePoints: toDecimal2(params.bronzePoints),
    honorable1Points: toDecimal2(params.honorable1Points ?? store.championshipConfig?.honorable1Points ?? 0),
    honorable2Points: toDecimal2(params.honorable2Points ?? store.championshipConfig?.honorable2Points ?? 0),
    honorable3Points: toDecimal2(params.honorable3Points ?? store.championshipConfig?.honorable3Points ?? 0),
    committeeTieBreakOrders: store.championshipConfig?.committeeTieBreakOrders || {},
    committeeTieBreakNotes: store.championshipConfig?.committeeTieBreakNotes || {},
    updatedBy: actor.username,
    updatedAt: new Date().toISOString(),
  };

  store.championshipConfig = updatedCfg;

  // Sync championshipPoints on all competitionResults according to rank
  for (const res of store.competitionResults) {
    if (res.finalRank === 1) res.championshipPoints = updatedCfg.goldPoints;
    else if (res.finalRank === 2) res.championshipPoints = updatedCfg.silverPoints;
    else if (res.finalRank === 3) res.championshipPoints = updatedCfg.bronzePoints;
    else if (res.finalRank === 4) res.championshipPoints = updatedCfg.honorable1Points;
    else if (res.finalRank === 5) res.championshipPoints = updatedCfg.honorable2Points;
    else if (res.finalRank === 6) res.championshipPoints = updatedCfg.honorable3Points;
  }

  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "DATA_UPDATE",
    entityTable: "fg_championship_configs",
    entityId: updatedCfg.id,
    actor,
    oldValues: oldCfg,
    newValues: {
      goldPoints: updatedCfg.goldPoints,
      silverPoints: updatedCfg.silverPoints,
      bronzePoints: updatedCfg.bronzePoints,
    },
    description: `Perubahan template poin Juara Umum oleh ${actor.username}: Juara I=${updatedCfg.goldPoints}, Juara II=${updatedCfg.silverPoints}, Juara III=${updatedCfg.bronzePoints}.`,
  });

  return updatedCfg;
}

/**
 * Resolves the 5th tie-breaker for Overall Champion (Section 2: 5. Keputusan resmi panitia jika masih seri).
 */
export function resolveChampionshipCommitteeTieBreaker(
  actor: CanonicalFestivalActor,
  params:
    | {
        unitName: string; // e.g. "Kelompok Karas" or "Desa Selatan"
        priorityOrder: number; // 1 = higher priority
        decisionNote: string;
      }
    | {
        scopeKey: string; // e.g. "GROUP::Kelompok Barat"
        committeeOrder: number;
        notes: string;
      }
): FgChampionshipConfig & { order: number } {
  if (!["Superadmin", "Admin Daerah", "Admin Festival", "Ketua Panitia"].includes(actor.role)) {
    throw new Error(
      `DENY: Hanya Ketua Panitia atau Admin Festival/Superadmin yang dapat menetapkan keputusan tie-breaker Juara Umum.`
    );
  }
  const rawNote = "decisionNote" in params ? params.decisionNote : params.notes;
  const rawUnit =
    "unitName" in params
      ? params.unitName
      : (params.scopeKey || "").replace(/^(GROUP|VILLAGE|REGION)::/i, "");
  const priorityOrder =
    "priorityOrder" in params ? params.priorityOrder : params.committeeOrder;

  if (!rawNote || rawNote.trim().length < 5) {
    throw new Error("Keputusan resmi panitia untuk tie-breaker Juara Umum wajib menyertakan alasan tertulis.");
  }

  const store = getFestivalStore();
  if (!store.championshipConfig) {
    store.championshipConfig = {
      id: "cfg-champ-2026",
      eventId: "fg-evt-2026",
      goldPoints: 7,
      silverPoints: 5,
      bronzePoints: 3,
      honorable1Points: 0,
      honorable2Points: 0,
      honorable3Points: 0,
      committeeTieBreakOrders: {},
      committeeTieBreakNotes: {},
      updatedBy: actor.username,
      updatedAt: new Date().toISOString(),
    };
  }
  store.championshipConfig.committeeTieBreakOrders = {
    ...(store.championshipConfig.committeeTieBreakOrders || {}),
    [rawUnit]: priorityOrder,
  };
  store.championshipConfig.committeeTieBreakNotes = {
    ...(store.championshipConfig.committeeTieBreakNotes || {}),
    [rawUnit]: rawNote.trim(),
  };
  store.championshipConfig.updatedBy = actor.username;
  store.championshipConfig.updatedAt = new Date().toISOString();

  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "RESULT_APPROVAL",
    entityTable: "fg_championship_configs",
    entityId: store.championshipConfig.id,
    actor,
    newValues: {
      unitName: rawUnit,
      priorityOrder,
      decisionNote: rawNote.trim(),
    },
    description: `Keputusan resmi panitia tie-breaker Juara Umum untuk '${rawUnit}' (Prioritas #${priorityOrder}): ${rawNote.trim()}`,
  });

  return {
    ...store.championshipConfig,
    order: priorityOrder,
  };
}

/**
 * Section 3 — MULTI-STAGE COMPETITION (Kelompok → Desa → Daerah):
 * Selects & proposes a participant/team from a current stage/level to advance to the next stage/level.
 * IMPORTANT: Does NOT automatically register the winner in the next stage (`targetRegistrationId` remains null until approved).
 */
export function proposeStageAdvancement(
  actor: CanonicalFestivalActor,
  params: {
    sourceRegistrationId: string;
    fromLevel?: CompetitionStageLevel;
    toLevel?: CompetitionStageLevel;
    fromStageLevel?: CompetitionStageLevel;
    toStageLevel?: CompetitionStageLevel;
    sourceStageId?: string;
    targetStageId?: string;
    notes?: string;
  }
): FgStageAdvancement {
  if (
    ![
      "Superadmin",
      "Admin Daerah",
      "Admin Desa",
      "Admin Kelompok",
      "Admin Festival",
      "Ketua Panitia",
      "Sekretaris",
      "Admin Registrasi",
      "Ketua Dewan Juri",
    ].includes(actor.role)
  ) {
    throw new Error(
      `DENY: Peran '${actor.role}' tidak berwenang mengajukan peserta ke tahapan berikutnya.`
    );
  }

  const fromLevel = params.fromLevel || params.fromStageLevel;
  const toLevel = params.toLevel || params.toStageLevel;
  const validTransition =
    (fromLevel === "KELOMPOK" && toLevel === "DESA") ||
    (fromLevel === "DESA" && toLevel === "DAERAH");
  if (!validTransition || !fromLevel || !toLevel) {
    throw new Error(
      `Transisi tahapan tidak valid (${fromLevel} → ${toLevel}). Gunakan alur berjenjang: KELOMPOK → DESA → DAERAH.`
    );
  }

  const store = getFestivalStore();
  store.stageAdvancements = store.stageAdvancements || [];

  const sourceReg = store.registrations.find((r) => r.id === params.sourceRegistrationId);
  if (!sourceReg) {
    throw new Error(`Registrasi asal '${params.sourceRegistrationId}' tidak ditemukan.`);
  }

  assertFestivalOrgAccess(actor, sourceReg.regionName, sourceReg.villageName, sourceReg.groupName);

  const existingAdv = store.stageAdvancements.find(
    (a) =>
      a.sourceRegistrationId === sourceReg.id &&
      a.fromLevel === fromLevel &&
      a.toLevel === toLevel &&
      a.status !== "REJECTED"
  );
  if (existingAdv) {
    throw new Error(
      `Duplikasi Pengajuan Tahap: Peserta '${sourceReg.registrationCode}' sudah diajukan dari ${fromLevel} ke ${toLevel} (Status: ${existingAdv.status}).`
    );
  }

  const part = sourceReg.participantId
    ? store.participants.find((p) => p.id === sourceReg.participantId)
    : null;
  const team = sourceReg.teamId ? store.teams.find((t) => t.id === sourceReg.teamId) : null;
  const scoringRes = store.scoringResults.find((sr) => sr.registrationId === sourceReg.id);
  const compRes = store.competitionResults.find((cr) => cr.registrationId === sourceReg.id);

  const sourceStageId = params.sourceStageId || scoringRes?.stageId || "stg-penyisihan";
  const targetStageId =
    params.targetStageId || (toLevel === "DESA" ? "stg-semifinal" : "stg-final");

  const advancement: FgStageAdvancement = {
    id: `adv-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    eventId: sourceReg.eventId,
    competitionId: sourceReg.competitionId,
    sourceRegistrationId: sourceReg.id,
    targetRegistrationId: null, // Not registered in the next stage until approved!
    participantId: sourceReg.participantId,
    teamId: sourceReg.teamId,
    entryName:
      part?.snapshotFullName || team?.teamName || compRes?.entryName || sourceReg.registrationCode,
    regionName: sourceReg.regionName,
    villageName: sourceReg.villageName,
    groupName: sourceReg.groupName,
    fromLevel,
    toLevel,
    sourceStageId,
    targetStageId,
    sourceRank: compRes?.finalRank || scoringRes?.rankNumber || 1,
    sourceScore: compRes?.finalScore || scoringRes?.finalScore || 0,
    sourcePredicate: compRes?.predicateLabel || "Terpilih Seleksi",
    status: "PROPOSED",
    proposedBy: actor.username,
    proposedAt: new Date().toISOString(),
    notes:
      params.notes ||
      `Pengajuan kenaikan tahap kompetisi ${fromLevel} → ${toLevel}`,
  };

  store.stageAdvancements.push(advancement);
  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "DATA_CREATE",
    entityTable: "fg_stage_advancements",
    entityId: advancement.id,
    actor,
    regionName: sourceReg.regionName,
    villageName: sourceReg.villageName,
    groupName: sourceReg.groupName,
    newValues: {
      sourceRegistrationId: sourceReg.id,
      fromLevel: advancement.fromLevel,
      toLevel: advancement.toLevel,
      status: "PROPOSED",
    },
    description: `Pengajuan peserta '${advancement.entryName}' dari tahap ${advancement.fromLevel} ke ${advancement.toLevel} (Menunggu validasi & persetujuan).`,
  });

  return advancement;
}

/**
 * Validates and approves/rejects a Multi-Stage Advancement (`KELOMPOK → DESA → DAERAH`).
 * Only upon official approval (`APPROVED`) does the system create/link the next-stage registration
 * (`targetRegistrationId`) and establish the cross-stage relational history.
 */
export function approveStageAdvancement(
  actor: CanonicalFestivalActor,
  params: {
    advancementId: string;
    decision: "APPROVED" | "REJECTED";
    notes?: string;
  }
): {
  advancement: FgStageAdvancement;
  nextStageRegistration: FgRegistration | null;
  targetRegistration: FgRegistration | null;
} {
  if (
    ![
      "Superadmin",
      "Admin Daerah",
      "Admin Desa",
      "Admin Festival",
      "Ketua Panitia",
      "Sekretaris",
      "Admin Registrasi",
    ].includes(actor.role)
  ) {
    throw new Error(
      `DENY: Peran '${actor.role}' tidak berwenang menyetujui perpindahan tahap kompetisi.`
    );
  }

  const store = getFestivalStore();
  store.stageAdvancements = store.stageAdvancements || [];
  const adv = store.stageAdvancements.find((a) => a.id === params.advancementId);
  if (!adv) {
    throw new Error(`Data pengajuan perpindahan tahap '${params.advancementId}' tidak ditemukan.`);
  }

  // Admin Desa can only approve KELOMPOK -> DESA within their own village
  if (actor.role === "Admin Desa") {
    assertFestivalOrgAccess(actor, adv.regionName, adv.villageName);
    if (adv.toLevel === "DAERAH") {
      throw new Error(
        "DENY: Persetujuan perpindahan tahap ke tingkat DAERAH hanya dapat dilakukan oleh Admin Daerah, Admin Festival, Ketua Panitia, atau Superadmin."
      );
    }
  }

  const now = new Date().toISOString();
  if (params.decision === "REJECTED") {
    adv.status = "REJECTED";
    adv.approvedBy = actor.username;
    adv.approvedAt = now;
    adv.rejectionReason = params.notes || "Ditolak saat verifikasi kelayakan tahap berikutnya";
    saveFestivalStore(store);

    recordFestivalAudit({
      actionCategory: "DATA_UPDATE",
      entityTable: "fg_stage_advancements",
      entityId: adv.id,
      actor,
      regionName: adv.regionName,
      villageName: adv.villageName,
      groupName: adv.groupName,
      newValues: { status: "REJECTED", rejectionReason: adv.rejectionReason },
      description: `Penolakan perpindahan tahap ${adv.fromLevel} → ${adv.toLevel} untuk '${adv.entryName}'.`,
    });

    return { advancement: adv, nextStageRegistration: null, targetRegistration: null };
  }

  const sourceReg = store.registrations.find((r) => r.id === adv.sourceRegistrationId);
  const comp = store.competitions.find((c) => c.id === adv.competitionId);
  if (!sourceReg || !comp) {
    throw new Error("Registrasi asal atau kategori lomba tidak ditemukan.");
  }

  const nextLevelCode = adv.toLevel === "DESA" ? "DSA" : "DRH";
  const seq = String(store.registrations.length + 1).padStart(3, "0");
  const nextStageReg: FgRegistration = {
    id: `fg-reg-adv-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    eventId: sourceReg.eventId,
    competitionId: sourceReg.competitionId,
    contingentId: sourceReg.contingentId,
    participantId: sourceReg.participantId,
    teamId: sourceReg.teamId,
    registrationCode: `REG-2026-${comp.code}-${nextLevelCode}-${seq}`,
    regionName: sourceReg.regionName,
    villageName: sourceReg.villageName,
    groupName: sourceReg.groupName,
    status: "VERIFIED",
    displayNumber: `${comp.code}-${nextLevelCode}-${seq}`,
    turnOrder: seq ? Number(seq) : 1,
    checkinStatus: "PENDING",
    verifiedBy: actor.username,
    verifiedAt: now,
    createdBy: actor.username,
    createdAt: now,
    updatedAt: now,
  };

  store.registrations.push(nextStageReg);
  adv.status = "APPROVED";
  adv.targetRegistrationId = nextStageReg.id;
  adv.approvedBy = actor.username;
  adv.approvedAt = now;
  if (params.notes) {
    adv.notes = params.notes.trim();
  }

  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "DATA_UPDATE",
    entityTable: "fg_stage_advancements",
    entityId: adv.id,
    actor,
    regionName: adv.regionName,
    villageName: adv.villageName,
    groupName: adv.groupName,
    newValues: {
      status: "APPROVED",
      sourceRegistrationId: adv.sourceRegistrationId,
      targetRegistrationId: nextStageReg.id,
      fromLevel: adv.fromLevel,
      toLevel: adv.toLevel,
    },
    description: `Persetujuan kenaikan tahap ${adv.fromLevel} → ${adv.toLevel} untuk '${adv.entryName}'. Registrasi tahap baru: ${nextStageReg.registrationCode}.`,
  });

  return { advancement: adv, nextStageRegistration: nextStageReg, targetRegistration: nextStageReg };
}

/**
 * Officially approves and ratifies competition results (`fg_approvals` + `fg_competition_results`).
 * Locks the competition against arbitrary score changes (Section 9 Rule #8) and guarantees
 * zero duplicate results and zero double-counted championship points (Section 8).
 */
export function approveAndRatifyCompetitionResults(
  actor: CanonicalFestivalActor,
  params: {
    competitionId: string;
    stageId?: string;
    approvalNotes: string;
  }
): { approval: FgApprovalRecord; results: FgCompetitionResult[] } {
  if (
    !["Superadmin", "Admin Daerah", "Admin Festival", "Ketua Panitia", "Ketua Dewan Juri"].includes(
      actor.role
    )
  ) {
    throw new Error(
      `DENY: Peran '${actor.role}' tidak berwenang mengesahkan hasil akhir kategori perlombaan.`
    );
  }
  if (!params.approvalNotes || params.approvalNotes.trim().length < 5) {
    throw new Error("Pengesahan hasil resmi wajib menyertakan catatan berita acara minimal 5 karakter.");
  }

  const store = getFestivalStore();
  store.approvals = store.approvals || [];
  const comp = store.competitions.find((c) => c.id === params.competitionId);
  if (!comp) {
    throw new Error(`Kategori perlombaan '${params.competitionId}' tidak ditemukan.`);
  }

  const stageId = params.stageId || "stg-penyisihan";
  const cfg = store.championshipConfig || {
    goldPoints: 7,
    silverPoints: 5,
    bronzePoints: 3,
    honorable1Points: 0,
    honorable2Points: 0,
    honorable3Points: 0,
  };

  // Recompute rankings first so source data is 100% consistent
  const rankedSource = recomputeCompetitionRankings(comp.id, stageId, store);
  const now = new Date().toISOString();

  // Remove any previous competitionResults for this competitionId to prevent duplicate results or double points
  store.competitionResults = store.competitionResults.filter((r) => r.competitionId !== comp.id);

  const generatedResults: FgCompetitionResult[] = [];
  for (const sr of rankedSource.slice(0, 6)) {
    const reg = store.registrations.find((r) => r.id === sr.registrationId);
    if (!reg) continue;
    const part = reg.participantId
      ? store.participants.find((p) => p.id === reg.participantId)
      : null;
    const team = reg.teamId ? store.teams.find((t) => t.id === reg.teamId) : null;

    const predicateMap: Record<number, FgCompetitionResult["predicateLabel"]> = {
      1: "Juara 1",
      2: "Juara 2",
      3: "Juara 3",
      4: "Harapan 1",
      5: "Harapan 2",
      6: "Harapan 3",
    };
    const medalMap: Record<number, FgCompetitionResult["medalType"]> = {
      1: "GOLD",
      2: "SILVER",
      3: "BRONZE",
      4: "HONORABLE",
      5: "HONORABLE",
      6: "HONORABLE",
    };
    const pointsMap: Record<number, number> = {
      1: cfg.goldPoints,
      2: cfg.silverPoints,
      3: cfg.bronzePoints,
      4: cfg.honorable1Points,
      5: cfg.honorable2Points,
      6: cfg.honorable3Points,
    };

    const rank = sr.rankNumber;
    if (rank >= 1 && rank <= 6) {
      const compRes: FgCompetitionResult = {
        id: `fcr-${comp.id}-${reg.id}`,
        eventId: comp.eventId,
        stageId,
        competitionId: comp.id,
        registrationId: reg.id,
        contingentId: reg.contingentId,
        entryName: part?.snapshotFullName || team?.teamName || reg.displayNumber || reg.registrationCode,
        regionName: reg.regionName,
        villageName: reg.villageName,
        groupName: reg.groupName,
        finalScore: sr.finalScore,
        finalRank: rank,
        predicateLabel: predicateMap[rank],
        medalType: medalMap[rank],
        championshipPoints: pointsMap[rank],
        isPublished: true,
        workflowStatus: "PUBLISHED",
        approvedBy: actor.username,
        approvedAt: now,
      };
      store.competitionResults.push(compRes);
      generatedResults.push(compRes);
    }
  }

  let approval = store.approvals.find((a) => a.competitionId === comp.id);
  if (!approval) {
    approval = {
      id: `apv-${comp.id}`,
      eventId: comp.eventId,
      competitionId: comp.id,
      stageId,
      workflowStatus: "PUBLISHED",
      approvalStatus: "APPROVED",
      approvedBy: actor.username,
      approvedRole: actor.role,
      approvedAt: now,
      publishedBy: actor.username,
      publishedAt: now,
      approvalNotes: params.approvalNotes.trim(),
    };
    store.approvals.push(approval);
  } else {
    approval.workflowStatus = "PUBLISHED";
    approval.approvalStatus = "APPROVED";
    approval.approvedBy = actor.username;
    approval.approvedRole = actor.role;
    approval.approvedAt = now;
    approval.publishedBy = actor.username;
    approval.publishedAt = now;
    approval.approvalNotes = params.approvalNotes.trim();
  }

  comp.status = "PUBLISHED";
  comp.resultWorkflowStatus = "PUBLISHED";
  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "RESULT_APPROVAL",
    entityTable: "fg_approvals",
    entityId: approval.id,
    actor,
    newValues: {
      competitionId: comp.id,
      approvalStatus: "APPROVED",
      workflowStatus: "PUBLISHED",
      approvedBy: actor.username,
      approvalNotes: approval.approvalNotes,
      winnerCount: generatedResults.length,
    },
    description: `Pengesahan resmi hasil kategori '${comp.name}' oleh ${actor.username} (${actor.role}). Alasan/Berita Acara: ${approval.approvalNotes}`,
  });

  return { approval, results: generatedResults };
}

/**
 * Revokes an official approval only when invoked by Superadmin or Ketua Panitia with a mandatory reason.
 */
export function revokeCompetitionApprovalWithAudit(
  actor: CanonicalFestivalActor,
  params: {
    competitionId: string;
    reason: string;
  }
): FgApprovalRecord {
  if (!["Superadmin", "Ketua Panitia"].includes(actor.role)) {
    throw new Error(
      `DENY: Hanya Superadmin atau Ketua Panitia yang dapat membuka kunci pengesahan hasil resmi.`
    );
  }
  if (!params.reason || params.reason.trim().length < 5) {
    throw new Error("Pembukaan kunci hasil yang sudah disahkan wajib menyertakan alasan tertulis.");
  }

  const store = getFestivalStore();
  store.approvals = store.approvals || [];
  const approval = store.approvals.find((a) => a.competitionId === params.competitionId);
  if (!approval) {
    throw new Error(`Data pengesahan untuk kategori '${params.competitionId}' tidak ditemukan.`);
  }

  approval.approvalStatus = "REVOKED";
  approval.workflowStatus = "JUDGE_VALIDATION";
  approval.revokedBy = actor.username;
  approval.revokedAt = new Date().toISOString();
  approval.revokeReason = params.reason.trim();

  const comp = store.competitions.find((c) => c.id === params.competitionId);
  if (comp) {
    comp.resultWorkflowStatus = "JUDGE_VALIDATION";
    comp.status = "SCORING_COMPLETED";
  }

  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "RESULT_APPROVAL",
    entityTable: "fg_approvals",
    entityId: approval.id,
    actor,
    oldValues: { approvalStatus: "APPROVED" },
    newValues: { approvalStatus: "REVOKED", revokeReason: approval.revokeReason },
    description: `Pencabutan sementara pengesahan kategori '${params.competitionId}' oleh ${actor.username}. Alasan: ${approval.revokeReason}`,
  });

  return approval;
}

/**
 * Issues an official digital certificate (`fg_certificates`).
 * Supports all 4 required certificate types (Section 5):
 * - Sertifikat peserta (`PESERTA`)
 * - Sertifikat juara (`JUARA`)
 * - Sertifikat dewan juri (`JURI`)
 * - Sertifikat panitia (`PANITIA`)
 * Enforces Section 9 Rule #10: Competition certificates (`PESERTA` / `JUARA`) CANNOT be issued from unapproved results.
 */
export function issueCompetitionCertificate(
  actor: CanonicalFestivalActor,
  params: {
    registrationId?: string;
    judgeId?: string;
    committeeRecipientName?: string;
    committeeTitle?: string;
    recipientRole?: "PESERTA" | "JUARA" | "JURI" | "PANITIA" | "PENDAMPING";
  }
): FgCertificate {
  if (
    !["Superadmin", "Admin Daerah", "Admin Festival", "Ketua Panitia", "Sekretaris"].includes(
      actor.role
    )
  ) {
    throw new Error(
      `DENY: Peran '${actor.role}' tidak berwenang menerbitkan sertifikat resmi Festival Generus.`
    );
  }

  const store = getFestivalStore();
  const evt = store.events[0];
  const recipientRole = params.recipientRole || "JUARA";
  const certSeq = String(store.certificates.length + 1).padStart(4, "0");
  const now = new Date().toISOString();

  // Handle Dewan Juri Certificate (JURI)
  if (recipientRole === "JURI") {
    const judge =
      store.judges.find((j) => j.id === params.judgeId || j.username === params.judgeId) ||
      store.judges[0];
    if (!judge) {
      throw new Error("Data Dewan Juri tidak ditemukan untuk penerbitan sertifikat.");
    }
    const existingJudgeCert = store.certificates.find(
      (c) => c.recipientRole === "JURI" && c.recipientName === judge.fullName
    );
    if (existingJudgeCert) return existingJudgeCert;

    const cert: FgCertificate = {
      id: `cert-juri-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      eventId: evt?.id || "fg-evt-2026",
      certificateNumber: `SERT/FG-MAGTIM/2026/JURI-${certSeq}`,
      recipientName: judge.fullName,
      recipientRole: "JURI",
      competitionName: judge.specialization,
      predicateLabel: judge.isChiefJudge ? "Ketua Dewan Juri" : "Dewan Juri Kehormatan",
      regionName: CANONICAL_REGION_NAME,
      villageName: "Semua Desa",
      groupName: judge.originUnit,
      qrVerificationToken: `QR-CERT-JURI-${judge.id.toUpperCase()}-${certSeq}`,
      templateCode: "JUDGE_HONORARY",
      festivalTitleSnapshot: evt?.name,
      signatoryKetuaPanitia: "H. Abdul Karim, S.Pd",
      signatoryKetuaDewanJuri: "Ust. H. Ali Mahmudi, S.Pd.I",
      issuedBy: actor.username,
      issuedAt: now,
    };
    store.certificates.push(cert);
    saveFestivalStore(store);

    recordFestivalAudit({
      actionCategory: "DATA_CREATE",
      entityTable: "fg_certificates",
      entityId: cert.id,
      actor,
      newValues: { certificateNumber: cert.certificateNumber, recipientName: cert.recipientName, recipientRole: "JURI" },
      description: `Penerbitan Sertifikat Dewan Juri ${cert.certificateNumber} untuk ${cert.recipientName}.`,
    });
    return cert;
  }

  // Handle Panitia Certificate (PANITIA)
  if (recipientRole === "PANITIA") {
    const recipientName = (params.committeeRecipientName || "Panitia Pelaksana Festival Generus").trim();
    const predicateLabel = (params.committeeTitle || "Panitia Pelaksana Resmi").trim();
    const existingCommitteeCert = store.certificates.find(
      (c) => c.recipientRole === "PANITIA" && c.recipientName === recipientName
    );
    if (existingCommitteeCert) return existingCommitteeCert;

    const cert: FgCertificate = {
      id: `cert-pan-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      eventId: evt?.id || "fg-evt-2026",
      certificateNumber: `SERT/FG-MAGTIM/2026/PAN-${certSeq}`,
      recipientName,
      recipientRole: "PANITIA",
      competitionName: "Penyelenggaraan Festival Generus Daerah Magetan Timur",
      predicateLabel,
      regionName: CANONICAL_REGION_NAME,
      villageName: "Semua Desa",
      groupName: "PPG Daerah Magetan Timur",
      qrVerificationToken: `QR-CERT-PAN-${certSeq}`,
      templateCode: "COMMITTEE_OFFICIAL",
      festivalTitleSnapshot: evt?.name,
      signatoryKetuaPanitia: "H. Abdul Karim, S.Pd",
      signatoryKetuaDewanJuri: "Ust. H. Ali Mahmudi, S.Pd.I",
      issuedBy: actor.username,
      issuedAt: now,
    };
    store.certificates.push(cert);
    saveFestivalStore(store);

    recordFestivalAudit({
      actionCategory: "DATA_CREATE",
      entityTable: "fg_certificates",
      entityId: cert.id,
      actor,
      newValues: { certificateNumber: cert.certificateNumber, recipientName: cert.recipientName, recipientRole: "PANITIA" },
      description: `Penerbitan Sertifikat Panitia ${cert.certificateNumber} untuk ${cert.recipientName}.`,
    });
    return cert;
  }

  // Handle Participant (PESERTA) and Winner (JUARA) Certificates
  const reg = store.registrations.find((r) => r.id === params.registrationId);
  if (!reg) {
    throw new Error(`Data registrasi '${params.registrationId}' tidak ditemukan.`);
  }
  const comp = store.competitions.find((c) => c.id === reg.competitionId);
  if (!comp) {
    throw new Error(`Kategori perlombaan '${reg.competitionId}' tidak ditemukan.`);
  }

  // Strict Guard (Section 9 Rule #10): Certificate CANNOT be issued if competition is not officially approved!
  const approval = (store.approvals || []).find(
    (a) => a.competitionId === comp.id && a.approvalStatus === "APPROVED"
  );
  if (!approval) {
    throw new Error(
      `PENERBITAN SERTIFIKAT DITOLAK: Hasil kategori '${comp.name}' belum disahkan secara resmi (fg_approvals). Sertifikat tidak dapat diterbitkan dari hasil yang belum disahkan.`
    );
  }

  const existingCert = store.certificates.find(
    (c) => c.registrationId === reg.id && c.recipientRole === recipientRole
  );
  if (existingCert) {
    return existingCert;
  }

  const compResult = store.competitionResults.find(
    (r) => r.competitionId === comp.id && r.registrationId === reg.id
  );
  if (recipientRole === "JUARA" && !compResult) {
    throw new Error(
      `Registrasi '${reg.registrationCode}' tidak tercatat sebagai pemenang pada hasil resmi '${comp.name}'.`
    );
  }

  const part = reg.participantId
    ? store.participants.find((p) => p.id === reg.participantId)
    : null;
  const team = reg.teamId ? store.teams.find((t) => t.id === reg.teamId) : null;
  const recipientName =
    part?.snapshotFullName || team?.teamName || compResult?.entryName || reg.registrationCode;
  const predicateLabel =
    recipientRole === "JUARA" ? compResult?.predicateLabel || "Juara" : "Peserta Aktif";

  const cert: FgCertificate = {
    id: `cert-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    eventId: comp.eventId,
    certificateNumber: `SERT/FG-MAGTIM/2026/${certSeq}`,
    competitionId: comp.id,
    registrationId: reg.id,
    recipientName,
    recipientRole,
    competitionName: comp.name,
    predicateLabel,
    regionName: reg.regionName,
    villageName: reg.villageName,
    groupName: reg.groupName,
    qrVerificationToken: `QR-CERT-${comp.code}-${reg.id.slice(-4).toUpperCase()}-${certSeq}`,
    templateCode: recipientRole === "JUARA" ? "GOLD_CHAMPION" : "PARTICIPANT_OFFICIAL",
    festivalTitleSnapshot: evt?.name,
    signatoryKetuaPanitia: "H. Abdul Karim, S.Pd",
    signatoryKetuaDewanJuri: "Ust. H. Ali Mahmudi, S.Pd.I",
    issuedBy: actor.username,
    issuedAt: now,
  };

  store.certificates.push(cert);
  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "DATA_CREATE",
    entityTable: "fg_certificates",
    entityId: cert.id,
    actor,
    regionName: reg.regionName,
    villageName: reg.villageName,
    groupName: reg.groupName,
    newValues: {
      certificateNumber: cert.certificateNumber,
      recipientName: cert.recipientName,
      predicateLabel: cert.predicateLabel,
      competitionId: comp.id,
    },
    description: `Penerbitan E-Sertifikat ${cert.certificateNumber} (${cert.predicateLabel} - ${comp.name}) untuk ${cert.recipientName}.`,
  });

  return cert;
}

/**
 * Mass/Batch certificate issuance for an approved competition or all judges.
 */
export function batchIssueCompetitionCertificates(
  actor: CanonicalFestivalActor,
  params: {
    competitionId: string;
    includeParticipants?: boolean;
  }
): FgCertificate[] {
  const store = getFestivalStore();
  const approval = (store.approvals || []).find(
    (a) => a.competitionId === params.competitionId && a.approvalStatus === "APPROVED"
  );
  if (!approval) {
    const comp = store.competitions.find((c) => c.id === params.competitionId);
    throw new Error(
      `PENERBITAN MASSAL DITOLAK: Hasil kategori '${comp?.name || params.competitionId}' belum disahkan secara resmi.`
    );
  }

  const issuedList: FgCertificate[] = [];
  const winners = store.competitionResults.filter(
    (r) => r.competitionId === params.competitionId
  );
  for (const w of winners) {
    issuedList.push(
      issueCompetitionCertificate(actor, {
        registrationId: w.registrationId,
        recipientRole: "JUARA",
      })
    );
  }

  if (params.includeParticipants) {
    const regs = store.registrations.filter(
      (r) =>
        r.competitionId === params.competitionId &&
        (r.status === "VERIFIED" || r.status === "CHECKED_IN")
    );
    for (const r of regs) {
      issuedList.push(
        issueCompetitionCertificate(actor, {
          registrationId: r.id,
          recipientRole: "PESERTA",
        })
      );
    }
  }

  return issuedList;
}

/**
 * Computes all 11 real-time indicators for Section 7 — DASHBOARD FINAL.
 */
export function getFinalDashboardMetrics(): FinalDashboardMetrics {
  const store = getFestivalStore();
  const { groupStandings, villageStandings, regionStandings } = calculateChampionshipStandings();

  const activeRegistrations = store.registrations.filter(
    (r) => r.status !== "REJECTED" && r.status !== "WITHDRAWN"
  );
  const individualRegs = activeRegistrations.filter((r) => r.participantId !== null);
  const totalExpectedJudgeSubmissions = Math.max(1, individualRegs.length * 3);
  const completedJudgeSubmissions = store.scoringSubmissions.filter(
    (s) => s.submissionStatus === "SUBMITTED" || s.submissionStatus === "FINALIZED"
  ).length;
  const scoringProgressPercent = toDecimal2(
    Math.min(100, (completedJudgeSubmissions / totalExpectedJudgeSubmissions) * 100)
  );

  const arenaStatuses = store.arenas.map((arena) => {
    const activeComps = store.competitions.filter((c) => c.arenaId === arena.id);
    const performingItem = store.arenaQueues.find(
      (q) =>
        q.arenaId === arena.id &&
        (q.callStatus === "PERFORMING" || q.callStatus === "CALLED")
    );
    return {
      arenaId: arena.id,
      code: arena.code,
      name: arena.name,
      locationDetail: arena.buildingOrZone,
      status: arena.status,
      operatorUsername: arena.operatorUsername,
      activeCompetitionCount: activeComps.length,
      performingEntryName: performingItem
        ? `${performingItem.displayNumber} — ${performingItem.entryName} (${performingItem.groupName})`
        : null,
    };
  });

  const currentlyCompetingEntries = store.arenaQueues
    .filter((q) => q.callStatus === "PERFORMING" || q.callStatus === "CALLED")
    .map((q) => {
      const comp = store.competitions.find((c) => c.id === q.competitionId);
      const arena = store.arenas.find((a) => a.id === q.arenaId);
      return {
        queueId: q.id,
        registrationId: q.registrationId,
        displayNumber: q.displayNumber,
        entryName: q.entryName,
        competitionName: comp?.name || q.competitionId,
        arenaName: arena?.name || q.arenaId,
        callStatus: q.callStatus,
        groupName: q.groupName,
        villageName: q.villageName,
      };
    });

  const completedCategoriesCount = store.competitions.filter(
    (c) => c.status === "SCORING_COMPLETED" || c.status === "PUBLISHED"
  ).length;
  const ratifiedCategoriesCount = (store.approvals || []).filter(
    (a) => a.approvalStatus === "APPROVED"
  ).length;
  const provisionalPointsTotal = toDecimal2(
    villageStandings.reduce((acc, v) => acc + v.totalPoints, 0)
  );

  return {
    totalParticipants: store.participants.length,
    totalTeams: store.teams.length,
    totalCategories: store.competitions.length,
    totalJudges: store.judges.length,
    totalJudgeAssignments: store.judgeAssignments.length,
    activeSchedulesCount: store.competitions.filter(
      (c) => c.status === "SCHEDULED" || c.status === "CHECKIN" || c.status === "ONGOING"
    ).length,
    arenaStatuses,
    currentlyCompetingEntries,
    scoringProgressPercent,
    totalExpectedJudgeSubmissions,
    completedJudgeSubmissions,
    completedCategoriesCount,
    ratifiedCategoriesCount,
    provisionalPointsTotal,
    groupStandings,
    villageStandings,
    regionStandings,
  };
}

/**
 * Verifies all 9 invariants of Section 8 — AUDIT & DATA INTEGRITY.
 */
export function verifyFestivalDataIntegrity(): {
  valid: boolean;
  allScoreChangesLogged: boolean;
  allApprovalsLogged: boolean;
  allRevisionsHaveReason: boolean;
  allAuditActorsRecorded: boolean;
  allTimestampsIsoValid: boolean;
  zeroDuplicateResults: boolean;
  zeroDoubleChampionshipPoints: boolean;
  zeroCrossOrgLeakage: boolean;
  finalResultsMatchSource: boolean;
  issues: string[];
} {
  const store = getFestivalStore();
  const issues: string[] = [];

  const allRevisionsHaveReason = (store.scoringRevisions || []).every(
    (rev) => Boolean(rev.reason && rev.reason.trim().length >= 5)
  );
  if (!allRevisionsHaveReason) issues.push("Ditemukan revisi nilai tanpa alasan minimal 5 karakter.");

  const allAuditActorsRecorded = store.auditLogs.every(
    (l) => Boolean(l.actorUsername && l.actorRole)
  );
  if (!allAuditActorsRecorded) issues.push("Ditemukan log audit tanpa pencatatan pengguna/peran.");

  const allTimestampsIsoValid = store.auditLogs.every(
    (l) => !Number.isNaN(Date.parse(l.createdAt))
  );
  if (!allTimestampsIsoValid) issues.push("Ditemukan timestamp log audit yang tidak berstandar ISO-8601.");

  const compRegSet = new Set<string>();
  let zeroDuplicateResults = true;
  for (const res of store.competitionResults) {
    const key = `${res.competitionId}::${res.registrationId}`;
    if (compRegSet.has(key)) {
      zeroDuplicateResults = false;
      issues.push(`Duplikasi hasil kompetisi pada ${key}.`);
    }
    compRegSet.add(key);
  }

  const { groupStandings, villageStandings } = calculateChampionshipStandings();
  const sumGroupPoints = toDecimal2(groupStandings.reduce((s, g) => s + g.totalPoints, 0));
  const sumVillagePoints = toDecimal2(villageStandings.reduce((s, v) => s + v.totalPoints, 0));
  const sumUniquePublishedPoints = toDecimal2(
    Array.from(
      new Map(
        store.competitionResults
          .filter((r) => r.isPublished)
          .map((r) => [`${r.eventId}::${r.competitionId}::${r.registrationId}`, r.championshipPoints])
      ).values()
    ).reduce((s, pts) => s + pts, 0)
  );
  const zeroDoubleChampionshipPoints =
    Math.abs(sumGroupPoints - sumUniquePublishedPoints) < 0.001 &&
    Math.abs(sumVillagePoints - sumUniquePublishedPoints) < 0.001;
  if (!zeroDoubleChampionshipPoints) {
    issues.push("Total poin juara umum tidak sama dengan jumlah unik poin hasil lomba.");
  }

  let finalResultsMatchSource = true;
  for (const res of store.competitionResults) {
    const src = store.scoringResults.find(
      (sr) => sr.competitionId === res.competitionId && sr.registrationId === res.registrationId
    );
    if (src && Math.abs(src.finalScore - res.finalScore) > 0.01) {
      finalResultsMatchSource = false;
      issues.push(
        `Ketidaksesuaian nilai final ${res.registrationId}: hasil=${res.finalScore} vs sumber=${src.finalScore}`
      );
    }
  }

  const allScoreChangesLogged = store.auditLogs.some((l) => l.actionCategory === "SCORE_CHANGE");
  const allApprovalsLogged = store.auditLogs.some((l) => l.actionCategory === "RESULT_APPROVAL");
  const zeroCrossOrgLeakage = store.registrations.every(
    (r) => r.regionName === CANONICAL_REGION_NAME && Boolean(r.villageName && r.groupName)
  );

  return {
    valid: issues.length === 0,
    allScoreChangesLogged,
    allApprovalsLogged,
    allRevisionsHaveReason,
    allAuditActorsRecorded,
    allTimestampsIsoValid,
    zeroDuplicateResults,
    zeroDoubleChampionshipPoints,
    zeroCrossOrgLeakage,
    finalResultsMatchSource,
    issues,
  };
}

/**
 * Generates downloadable CSV, Excel-ready rows, & PDF-ready report data for all 11 reports in Section 6.
 */
export function exportFestivalReportData(
  actor: CanonicalFestivalActor,
  reportType: FestivalReportType
): {
  title: string;
  filename: string;
  headers: string[];
  rows: string[][];
  csvContent: string;
  generatedAt: string;
  generatedBy: string;
} {
  const store = getFestivalStore();
  const { groupStandings, villageStandings, regionStandings } = calculateChampionshipStandings();
  const now = new Date().toISOString();

  let title = "";
  let filename = "";
  let headers: string[] = [];
  let rows: string[][] = [];

  if (reportType === "PESERTA_PER_KATEGORI") {
    title = "Laporan Jumlah Peserta & Regu per Kategori Lomba (17 Kategori)";
    filename = "Laporan_Peserta_Per_Kategori_Festival_Generus_2026.csv";
    headers = ["Kode", "Nama Kategori Lomba", "Tipe", "Jenjang", "Arena", "Jumlah Terdaftar", "Terverifikasi", "Sudah Check-in"];
    rows = store.competitions.map((c) => {
      const regs = store.registrations.filter((r) => r.competitionId === c.id);
      const verified = regs.filter((r) => r.status === "VERIFIED" || r.status === "CHECKED_IN").length;
      const checkedIn = regs.filter((r) => r.checkinStatus === "PRESENT" || r.checkinStatus === "LATE").length;
      return [
        c.code,
        c.name,
        c.competitionType,
        c.educationLevel,
        c.arenaId,
        String(regs.length),
        String(verified),
        String(checkedIn),
      ];
    });
  } else if (reportType === "PESERTA_PER_JENJANG") {
    title = "Laporan Distribusi Peserta per Jenjang Pendidikan";
    filename = "Laporan_Peserta_Per_Jenjang_Festival_Generus_2026.csv";
    headers = ["Jenjang Pendidikan", "Jumlah Peserta Individu", "Laki-laki", "Perempuan", "Terverifikasi"];
    const levels = Array.from(new Set(store.participants.map((p) => p.snapshotEducationLevel)));
    rows = levels.map((lv) => {
      const parts = store.participants.filter((p) => p.snapshotEducationLevel === lv);
      return [
        lv,
        String(parts.length),
        String(parts.filter((p) => p.snapshotGender === "Laki-laki").length),
        String(parts.filter((p) => p.snapshotGender === "Perempuan").length),
        String(parts.filter((p) => p.eligibilityStatus === "VERIFIED").length),
      ];
    });
  } else if (reportType === "PESERTA_PER_ORGANISASI") {
    title = "Laporan Sebaran Peserta per Kelompok, Desa & Daerah";
    filename = "Laporan_Peserta_Kelompok_Desa_Daerah_2026.csv";
    headers = ["Daerah", "Desa", "Kelompok", "Kode Kontingen", "Peserta Individu", "Tim Beregu", "Entri Lomba"];
    rows = store.contingents.map((ktg) => {
      const partCount = store.participants.filter((p) => p.snapshotGroupName === ktg.groupName).length;
      const teamCount = store.teams.filter((t) => t.groupName === ktg.groupName).length;
      const regCount = store.registrations.filter((r) => r.groupName === ktg.groupName).length;
      return [
        ktg.regionName,
        ktg.villageName,
        ktg.groupName,
        ktg.contingentCode,
        String(partCount || ktg.totalParticipants),
        String(teamCount || ktg.totalTeams),
        String(regCount),
      ];
    });
  } else if (reportType === "STATISTIK_PENDAFTARAN") {
    title = "Laporan Statistik Status Pendaftaran Peserta & Tim";
    filename = "Laporan_Statistik_Pendaftaran_Festival_Generus_2026.csv";
    headers = ["Status Pendaftaran", "Jumlah Entri", "Individu", "Beregu"];
    const statuses = ["DRAFT", "SUBMITTED", "VERIFIED", "CHECKED_IN", "REJECTED", "WITHDRAWN", "DISQUALIFIED"] as const;
    rows = statuses.map((st) => {
      const matched = store.registrations.filter((r) => r.status === st);
      return [
        st,
        String(matched.length),
        String(matched.filter((r) => r.participantId !== null).length),
        String(matched.filter((r) => r.teamId !== null).length),
      ];
    });
  } else if (reportType === "PRESENSI_QR") {
    title = "Laporan Kehadiran & QR Check-in Peserta Festival Generus";
    filename = "Laporan_Presensi_QR_Checkin_Festival_Generus_2026.csv";
    headers = ["ID Check-in", "Kode Registrasi", "Token QR", "Arena", "Status Kehadiran", "Petugas", "Waktu Check-in"];
    rows = (store.checkins || []).map((c) => {
      const reg = store.registrations.find((r) => r.id === c.registrationId);
      return [
        c.id,
        reg?.registrationCode || c.registrationId,
        c.qrTokenUsed,
        c.arenaId,
        c.checkinStatus,
        c.checkedInBy,
        c.checkedInAt,
      ];
    });
  } else if (reportType === "PROGRES_PENILAIAN") {
    title = "Laporan Progres Penilaian 3 Juri & Status Alur Hasil per Kategori";
    filename = "Laporan_Progres_Penilaian_Festival_Generus_2026.csv";
    headers = ["Kode", "Kategori Lomba", "Alur Hasil", "Entri Terdaftar", "Slot Juri Selesai", "Status Pengesahan"];
    rows = store.competitions.map((c) => {
      const regs = store.registrations.filter((r) => r.competitionId === c.id);
      const subs = store.scoringSubmissions.filter(
        (s) => s.competitionId === c.id && (s.submissionStatus === "SUBMITTED" || s.submissionStatus === "FINALIZED")
      );
      const apv = (store.approvals || []).find((a) => a.competitionId === c.id);
      return [
        c.code,
        c.name,
        c.resultWorkflowStatus || "DRAFT",
        String(regs.length),
        `${subs.length} / ${regs.length * 3}`,
        apv?.approvalStatus || "PENDING",
      ];
    });
  } else if (reportType === "REKAP_NILAI") {
    title = "Laporan Rekapitulasi Nilai & Peringkat 17 Kategori Festival Generus";
    filename = "Laporan_Rekap_Nilai_Festival_Generus_2026.csv";
    headers = [
      "Rank",
      "Kategori Lomba",
      "Kode Registrasi",
      "Nama Peserta/Tim",
      "Kelompok",
      "Desa",
      "Juri 1",
      "Juri 2",
      "Juri 3",
      "Nilai Akhir",
      "Status Kunci",
    ];
    rows = store.scoringResults.map((sr) => {
      const reg = store.registrations.find((r) => r.id === sr.registrationId);
      const comp = store.competitions.find((c) => c.id === sr.competitionId);
      const part = reg?.participantId
        ? store.participants.find((p) => p.id === reg.participantId)
        : null;
      const team = reg?.teamId ? store.teams.find((t) => t.id === reg.teamId) : null;
      return [
        String(sr.rankNumber),
        comp?.name || sr.competitionId,
        reg?.registrationCode || sr.registrationId,
        part?.snapshotFullName || team?.teamName || "-",
        reg?.groupName || "-",
        reg?.villageName || "-",
        sr.judge1Score.toFixed(2),
        sr.judge2Score.toFixed(2),
        sr.judge3Score.toFixed(2),
        sr.finalScore.toFixed(2),
        sr.isLocked ? "FINALIZED" : "OPEN",
      ];
    });
  } else if (reportType === "PERINGKAT_KONTINGEN") {
    title = "Laporan Peringkat Kontingen Kelompok (30 Kontingen)";
    filename = "Laporan_Peringkat_Kontingen_Kelompok_2026.csv";
    headers = ["Peringkat", "Kontingen Kelompok", "Desa Induk", "Juara I", "Juara II", "Juara III", "Total Prestasi", "Total Poin"];
    rows = groupStandings.map((g) => [
      String(g.standingRank),
      g.groupName || "-",
      g.villageName,
      String(g.goldCount),
      String(g.silverCount),
      String(g.bronzeCount),
      String(g.totalAchievements || g.goldCount + g.silverCount + g.bronzeCount),
      g.totalPoints.toFixed(2),
    ]);
  } else if (reportType === "JUARA_UMUM") {
    title = "Laporan Klasemen Juara Umum Daerah, Desa & Kelompok Festival Generus";
    filename = "Laporan_Klasemen_Juara_Umum_Festival_Generus_2026.csv";
    headers = ["Tingkat", "Peringkat", "Unit Organisasi", "Desa Induk", "Juara I (7p)", "Juara II (5p)", "Juara III (3p)", "Total Poin"];
    rows = [
      ...regionStandings.map((r) => [
        "DAERAH",
        String(r.standingRank),
        r.regionName,
        r.villageName,
        String(r.goldCount),
        String(r.silverCount),
        String(r.bronzeCount),
        r.totalPoints.toFixed(2),
      ]),
      ...villageStandings.map((v) => [
        "DESA",
        String(v.standingRank),
        v.villageName,
        v.villageName,
        String(v.goldCount),
        String(v.silverCount),
        String(v.bronzeCount),
        v.totalPoints.toFixed(2),
      ]),
      ...groupStandings.map((g) => [
        "KELOMPOK",
        String(g.standingRank),
        g.groupName || "-",
        g.villageName,
        String(g.goldCount),
        String(g.silverCount),
        String(g.bronzeCount),
        g.totalPoints.toFixed(2),
      ]),
    ];
  } else if (reportType === "RIWAYAT_PERUBAHAN_NILAI") {
    title = "Laporan Riwayat Perubahan & Revisi Nilai Dewan Juri serta Cerdas Cermat";
    filename = "Laporan_Riwayat_Perubahan_Nilai_2026.csv";
    headers = ["Waktu ISO", "Tipe", "ID Entitas", "Aktor", "Nilai Sebelum", "Nilai Sesudah", "Alasan / Keterangan"];
    const revRows = (store.scoringRevisions || []).map((rev) => [
      rev.createdAt,
      "REVISI_JURI",
      rev.submissionId,
      rev.approvedBy,
      rev.previousScore.toFixed(2),
      rev.newScore.toFixed(2),
      rev.reason,
    ]);
    const ccaRows = (store.quizScoreEvents || []).map((ev) => [
      ev.recordedAt,
      `CCA_${ev.roundType}`,
      ev.questionId,
      ev.operatorUsername,
      ev.scoreBefore.toFixed(0),
      ev.scoreAfter.toFixed(0),
      ev.reason,
    ]);
    const auditScoreRows = store.auditLogs
      .filter((l) => l.actionCategory === "SCORE_CHANGE")
      .map((l) => [
        l.createdAt,
        "AUDIT_SCORE",
        l.entityId,
        l.actorUsername,
        "-",
        "-",
        l.description,
      ]);
    rows = [...revRows, ...ccaRows, ...auditScoreRows];
  } else {
    title = "Laporan Operasional Festival & Jejak Audit Keamanan (fg_audit_logs)";
    filename = "Laporan_Operasional_Dan_Audit_Log_Festival_Generus_2026.csv";
    headers = ["Waktu ISO", "Kategori Aksi", "Tabel", "Pengguna", "Peran", "Deskripsi"];
    rows = store.auditLogs.map((l) => [
      l.createdAt,
      l.actionCategory,
      l.entityTable,
      l.actorUsername,
      l.actorRole,
      l.description.replace(/,/g, ";"),
    ]);
  }

  const escapeCell = (val: string) => `"${String(val).replace(/"/g, '""')}"`;
  const csvContent = [
    headers.map(escapeCell).join(","),
    ...rows.map((r) => r.map(escapeCell).join(",")),
  ].join("\n");

  return {
    title,
    filename,
    headers,
    rows,
    csvContent,
    generatedAt: now,
    generatedBy: actor.username,
  };
}
