// ============================================================================
// MODULE: FESTIVAL GENERUS — PART 1 & 2 (CORE DOMAIN, REGISTRATION & JUDGE SERVICE)
// ============================================================================

import { loadData, saveData } from "../mockDataHelper";
import { getGenerus } from "../mockData";
import { getJamaahStore, saveJamaahStore } from "../jamaah/jamaahService";
import type {
  AuditActionCategory,
  BiodataCompletenessStatus,
  EducationLevel,
  EligibilityVerificationStatus,
  FestivalRole,
  FestivalStoreState,
  FgAuditLog,
  FgChampionshipStanding,
  FgCompetition,
  FgCompetitionResult,
  FgContingent,
  FgDrawEntry,
  FgDrawSession,
  FgJudgeAssignment,
  FgParticipant,
  FgRegistration,
  FgScoringSubmission,
  FgTeam,
  RegistrationStatus,
} from "./types";
import {
  assertFestivalOrgAccess,
  assertJudgeCompetitionAccess,
  CANONICAL_REGION_NAME,
  type CanonicalFestivalActor,
  canAccessFestivalOrg,
  canActorViewSubmissionDetail,
  canJudgeAccessCompetition,
  FESTIVAL_VILLAGE_GROUPS_MAP,
  findVillageForGroup,
  hasFestivalPermission,
  normalizeGroupCanonical,
  normalizeVillageCanonical,
  resolveCanonicalFestivalActor,
} from "./festivalAuth";
import { buildDefaultFestivalStore } from "./seedData";

const STORAGE_KEY_FESTIVAL = "sim_tpq_festival_generus_store_v3";

export function toDecimal2(value: number | string): number {
  const num = typeof value === "string" ? parseFloat(value) : value;
  if (!Number.isFinite(num)) return 0.0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

export function toDecimal4(value: number | string): number {
  const num = typeof value === "string" ? parseFloat(value) : value;
  if (!Number.isFinite(num)) return 0.0;
  return Math.round((num + Number.EPSILON) * 10000) / 10000;
}

export function deriveEducationLevelFromAge(age: number): EducationLevel {
  if (age <= 6) return "PAUD/TK";
  if (age <= 9) return "SD 1-3";
  if (age <= 12) return "SD 4-6";
  if (age <= 15) return "SMP";
  return "SMA/SMK";
}

export function calculateChronologicalAgeOrNull(birthDate?: string | null): number | null {
  const clean = (birthDate || "").trim();
  if (!clean || !/^\d{4}-\d{2}-\d{2}$/.test(clean)) return null;
  const dob = new Date(`${clean}T00:00:00Z`);
  if (Number.isNaN(dob.getTime())) return null;
  const now = new Date();
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const mDiff = now.getUTCMonth() - dob.getUTCMonth();
  if (mDiff < 0 || (mDiff === 0 && now.getUTCDate() < dob.getUTCDate())) {
    age -= 1;
  }
  return age >= 0 && age <= 120 ? age : null;
}

export function computeBiodataCompleteness(
  birthDate?: string | null,
  birthPlace?: string | null
): {
  status: BiodataCompletenessStatus;
  hasBirthDate: boolean;
  hasBirthPlace: boolean;
} {
  const hasBirthDate = Boolean(birthDate && /^\d{4}-\d{2}-\d{2}$/.test(birthDate.trim()));
  const hasBirthPlace = Boolean(birthPlace && birthPlace.trim().length > 0);
  if (!hasBirthDate) {
    return { status: "MENUNGGU_VERIFIKASI_USIA", hasBirthDate: false, hasBirthPlace };
  }
  if (!hasBirthPlace) {
    return { status: "BELUM_LENGKAP", hasBirthDate: true, hasBirthPlace: false };
  }
  return { status: "LENGKAP", hasBirthDate: true, hasBirthPlace: true };
}

export function evaluateCompetitionEligibilityStatus(params: {
  age: number | null;
  educationLevel: EducationLevel | "BELUM_TERVERIFIKASI";
  gender: "Laki-laki" | "Perempuan";
  competition: FgCompetition;
}): {
  status: EligibilityVerificationStatus;
  isEligibleNow: boolean;
  reason: string;
  hasAgeRequirement: boolean;
} {
  const hasAgeRequirement =
    params.competition.minAge > 0 || params.competition.maxAge < 99;

  if (params.competition.genderScope === "PUTRA" && params.gender !== "Laki-laki") {
    return {
      status: "NOT_ELIGIBLE",
      isEligibleNow: false,
      reason: "Kategori khusus Putra",
      hasAgeRequirement,
    };
  }
  if (params.competition.genderScope === "PUTRI" && params.gender !== "Perempuan") {
    return {
      status: "NOT_ELIGIBLE",
      isEligibleNow: false,
      reason: "Kategori khusus Putri",
      hasAgeRequirement,
    };
  }

  if (params.age === null) {
    if (!hasAgeRequirement) {
      return {
        status: "ELIGIBLE",
        isEligibleNow: true,
        reason: `Kategori tanpa batasan usia — layak mendaftar ${params.competition.name}`,
        hasAgeRequirement: false,
      };
    }
    return {
      status: "PENDING_AGE_VERIFICATION",
      isEligibleNow: false,
      reason: "Tanggal lahir belum tersedia — menunggu verifikasi usia",
      hasAgeRequirement: true,
    };
  }

  if (params.educationLevel === "BELUM_TERVERIFIKASI") {
    return {
      status: hasAgeRequirement ? "PENDING_AGE_VERIFICATION" : "ELIGIBLE",
      isEligibleNow: !hasAgeRequirement,
      reason: "Jenjang belum terverifikasi",
      hasAgeRequirement,
    };
  }

  if (!isEducationLevelCompatible(params.educationLevel, params.competition.educationLevel)) {
    return {
      status: "NOT_ELIGIBLE",
      isEligibleNow: false,
      reason: `Jenjang ${params.educationLevel} belum sesuai syarat (${params.competition.educationLevel})`,
      hasAgeRequirement,
    };
  }

  if (params.age < params.competition.minAge || params.age > params.competition.maxAge) {
    return {
      status: "NOT_ELIGIBLE",
      isEligibleNow: false,
      reason: `Rentang usia lomba ${params.competition.minAge}–${params.competition.maxAge} thn (peserta ${params.age} thn)`,
      hasAgeRequirement,
    };
  }

  return {
    status: "ELIGIBLE",
    isEligibleNow: true,
    reason: `Layak mendaftar ${params.competition.name}`,
    hasAgeRequirement,
  };
}

export function isEducationLevelCompatible(
  participantLevel: EducationLevel | "BELUM_TERVERIFIKASI",
  competitionLevel: EducationLevel
): boolean {
  if (participantLevel === "BELUM_TERVERIFIKASI") return false;
  if (participantLevel === competitionLevel) return true;
  if (competitionLevel === "SD" && ["SD", "SD 1-3", "SD 4-6"].includes(participantLevel)) {
    return true;
  }
  if (
    competitionLevel === "SMP-SMA" &&
    ["SMP", "SMA/SMK", "SMP-SMA"].includes(participantLevel)
  ) {
    return true;
  }
  return false;
}

export function getFestivalStore(): FestivalStoreState {
  const defaultStore = buildDefaultFestivalStore();
  const loaded = loadData<FestivalStoreState | null>(STORAGE_KEY_FESTIVAL, null);
  if (
    !loaded ||
    !Array.isArray(loaded.competitions) ||
    loaded.competitions.length < 17 ||
    !loaded.competitions.some((c) => c.id === "fg-comp-mewarnai-paud")
  ) {
    saveData(STORAGE_KEY_FESTIVAL, defaultStore);
    return defaultStore;
  }
  // Ensure Part 2, Part 3 & v2 arrays are initialized
  loaded.artworks = loaded.artworks || [];
  loaded.arenaQueues = loaded.arenaQueues || [];
  loaded.scoringRevisions = loaded.scoringRevisions || [];
  loaded.quizScoreEvents = loaded.quizScoreEvents || [];
  loaded.checkins = loaded.checkins || defaultStore.checkins || [];
  loaded.stageAdvancements = loaded.stageAdvancements || defaultStore.stageAdvancements || [];
  loaded.approvals = loaded.approvals || defaultStore.approvals || [];
  loaded.drawSessions = loaded.drawSessions || [];
  loaded.drawEntries = loaded.drawEntries || [];
  loaded.championshipConfig = loaded.championshipConfig || defaultStore.championshipConfig;
  if (!Array.isArray(loaded.arenas) || loaded.arenas.length < 12) {
    loaded.arenas = defaultStore.arenas;
  }
  return loaded;
}

export function mergeRemoteFestivalStore(
  remote: Partial<FestivalStoreState> | null | undefined
): FestivalStoreState {
  const local = getFestivalStore();
  if (!remote || typeof remote !== "object") return local;

  const mergeById = <T extends { id: string }>(loc: T[] = [], rem: T[] = []): T[] => {
    const map = new Map<string, T>();
    for (const item of loc) map.set(item.id, item);
    for (const item of rem) map.set(item.id, item);
    return Array.from(map.values());
  };

  const merged: FestivalStoreState = {
    ...local,
    events: Array.isArray(remote.events) && remote.events.length > 0 ? remote.events : local.events,
    stages: Array.isArray(remote.stages) && remote.stages.length > 0 ? remote.stages : local.stages,
    categories:
      Array.isArray(remote.categories) && remote.categories.length > 0
        ? remote.categories
        : local.categories,
    arenas: Array.isArray(remote.arenas) && remote.arenas.length > 0 ? remote.arenas : local.arenas,
    competitions:
      Array.isArray(remote.competitions) && remote.competitions.length > 0
        ? remote.competitions
        : local.competitions,
    rules: mergeById(local.rules, remote.rules || []),
    contingents: mergeById(local.contingents, remote.contingents || []),
    participants: mergeById(local.participants, remote.participants || []),
    teams: mergeById(local.teams, remote.teams || []),
    registrations: mergeById(local.registrations, remote.registrations || []),
    artworks: mergeById(local.artworks, remote.artworks || []),
    arenaQueues: mergeById(local.arenaQueues, remote.arenaQueues || []),
    checkins: mergeById(local.checkins || [], remote.checkins || []),
    stageAdvancements: mergeById(local.stageAdvancements || [], remote.stageAdvancements || []),
    drawSessions: mergeById(local.drawSessions || [], remote.drawSessions || []),
    drawEntries: mergeById(local.drawEntries || [], remote.drawEntries || []),
    judges: mergeById(local.judges, remote.judges || []),
    judgeAssignments: mergeById(local.judgeAssignments, remote.judgeAssignments || []),
    criteria: mergeById(local.criteria, remote.criteria || []),
    scoringSubmissions: mergeById(local.scoringSubmissions, remote.scoringSubmissions || []),
    scoringResults: mergeById(local.scoringResults, remote.scoringResults || []),
    scoringRevisions: mergeById(local.scoringRevisions, remote.scoringRevisions || []),
    quizMatches: mergeById(local.quizMatches, remote.quizMatches || []),
    quizScoreEvents: mergeById(local.quizScoreEvents, remote.quizScoreEvents || []),
    quizLeaderboards: mergeById(local.quizLeaderboards, remote.quizLeaderboards || []),
    competitionResults: mergeById(local.competitionResults, remote.competitionResults || []),
    approvals: mergeById(local.approvals || [], remote.approvals || []),
    championshipConfig: remote.championshipConfig || local.championshipConfig,
    certificates: mergeById(local.certificates, remote.certificates || []),
    auditLogs: mergeById(local.auditLogs, remote.auditLogs || []).slice(0, 1000),
    updatedAt: remote.updatedAt || new Date().toISOString(),
  };

  saveFestivalStore(merged);
  return merged;
}

export function saveFestivalStore(store: FestivalStoreState): void {
  store.updatedAt = new Date().toISOString();
  saveData(STORAGE_KEY_FESTIVAL, store);
}

export function resetFestivalStoreToSeed(): FestivalStoreState {
  const seeded = buildDefaultFestivalStore();
  saveFestivalStore(seeded);
  return seeded;
}

export function recordFestivalAudit(params: {
  actionCategory: AuditActionCategory;
  entityTable: string;
  entityId: string;
  actor: CanonicalFestivalActor;
  regionName?: string;
  villageName?: string;
  groupName?: string;
  oldValues?: Record<string, unknown>;
  newValues?: Record<string, unknown>;
  description: string;
}): FgAuditLog {
  const store = getFestivalStore();
  const logEntry: FgAuditLog = {
    id: `fga-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    eventId: store.events[0]?.id || "fg-evt-2026",
    actionCategory: params.actionCategory,
    entityTable: params.entityTable,
    entityId: params.entityId,
    actorUsername: params.actor.username,
    actorRole: params.actor.role,
    actorScope:
      params.actor.groupName !== "Semua"
        ? params.actor.groupName
        : params.actor.villageName !== "Semua"
          ? params.actor.villageName
          : params.actor.regionName,
    regionName: params.regionName || params.actor.regionName,
    villageName: params.villageName,
    groupName: params.groupName,
    oldValues: params.oldValues,
    newValues: params.newValues,
    description: params.description,
    createdAt: new Date().toISOString(),
  };

  store.auditLogs = [logEntry, ...store.auditLogs];
  saveFestivalStore(store);
  return logEntry;
}

// ============================================================================
// 1. SCOPED QUERIES & JUDGE BLIND-SCORING ISOLATION
// ============================================================================

export function getScopedContingents(
  actor: CanonicalFestivalActor,
  requestedRegion?: string,
  requestedVillage?: string,
  requestedGroup?: string
): FgContingent[] {
  if (requestedRegion || requestedVillage || requestedGroup) {
    assertFestivalOrgAccess(actor, requestedRegion, requestedVillage, requestedGroup);
  }
  const store = getFestivalStore();
  return store.contingents.filter((c) => {
    const check = canAccessFestivalOrg(actor, c.regionName, c.villageName, c.groupName);
    if (!check.allowed) return false;
    if (requestedVillage && requestedVillage !== "Semua" && c.villageName !== requestedVillage) {
      return false;
    }
    if (
      requestedGroup &&
      requestedGroup !== "Semua" &&
      normalizeGroupCanonical(c.groupName) !== normalizeGroupCanonical(requestedGroup)
    ) {
      return false;
    }
    return true;
  });
}

export function getScopedParticipants(
  actor: CanonicalFestivalActor,
  requestedRegion?: string,
  requestedVillage?: string,
  requestedGroup?: string
): FgParticipant[] {
  if (requestedRegion || requestedVillage || requestedGroup) {
    assertFestivalOrgAccess(actor, requestedRegion, requestedVillage, requestedGroup);
  }
  const store = getFestivalStore();
  return store.participants.filter((p) => {
    const check = canAccessFestivalOrg(
      actor,
      p.snapshotRegionName,
      p.snapshotVillageName,
      p.snapshotGroupName
    );
    if (!check.allowed) return false;
    if (
      requestedVillage &&
      requestedVillage !== "Semua" &&
      p.snapshotVillageName !== requestedVillage
    ) {
      return false;
    }
    if (
      requestedGroup &&
      requestedGroup !== "Semua" &&
      normalizeGroupCanonical(p.snapshotGroupName) !== normalizeGroupCanonical(requestedGroup)
    ) {
      return false;
    }
    return true;
  });
}

export function getScopedRegistrations(
  actor: CanonicalFestivalActor,
  options?: {
    competitionId?: string;
    regionName?: string;
    villageName?: string;
    groupName?: string;
  }
): FgRegistration[] {
  if (options?.regionName || options?.villageName || options?.groupName) {
    assertFestivalOrgAccess(
      actor,
      options.regionName,
      options.villageName,
      options.groupName
    );
  }
  const store = getFestivalStore();
  if (actor.role === "Juri" && options?.competitionId) {
    assertJudgeCompetitionAccess(
      actor,
      options.competitionId,
      store.judgeAssignments,
      store.judges
    );
  }

  return store.registrations.filter((r) => {
    if (options?.competitionId && r.competitionId !== options.competitionId) return false;
    if (actor.role === "Juri") {
      return canJudgeAccessCompetition(actor, r.competitionId, store.judgeAssignments, store.judges);
    }
    const check = canAccessFestivalOrg(actor, r.regionName, r.villageName, r.groupName);
    if (!check.allowed) return false;
    if (
      options?.villageName &&
      options.villageName !== "Semua" &&
      r.villageName !== options.villageName
    ) {
      return false;
    }
    if (
      options?.groupName &&
      options.groupName !== "Semua" &&
      normalizeGroupCanonical(r.groupName) !== normalizeGroupCanonical(options.groupName)
    ) {
      return false;
    }
    return true;
  });
}

export function getScopedCompetitions(actor: CanonicalFestivalActor): FgCompetition[] {
  const store = getFestivalStore();
  if (actor.role === "Juri") {
    return store.competitions.filter((c) =>
      canJudgeAccessCompetition(actor, c.id, store.judgeAssignments, store.judges)
    );
  }
  return store.competitions;
}

/**
 * Returns scoring submissions for a registration, enforcing blind-scoring isolation:
 * Peer judges' scores are hidden from a regular Juri until all 3 judges submit/finalize
 * (unless the competition explicitly enables `allowPeerScorePreviewBeforeLock`).
 */
export function getScopedSubmissionsForActor(
  actor: CanonicalFestivalActor,
  registrationId: string,
  stageId: string = "stg-penyisihan"
): FgScoringSubmission[] {
  const store = getFestivalStore();
  const reg = store.registrations.find((r) => r.id === registrationId);
  if (!reg) return [];
  const comp = store.competitions.find((c) => c.id === reg.competitionId);
  const allForReg = store.scoringSubmissions.filter(
    (s) => s.registrationId === registrationId && s.stageId === stageId
  );

  return allForReg.filter((s) =>
    canActorViewSubmissionDetail(actor, s, allForReg, comp)
  );
}

// ============================================================================
// 2. PARTICIPANT, TEAM & ENTRY REGISTRATION ENGINE (PART 2 SECTION 3)
// ============================================================================

interface UnifiedGenerusMaster {
  id: string;
  nisInternal: string;
  namaLengkap: string;
  jenisKelamin: "Laki-laki" | "Perempuan";
  birthDate: string | null;
  birthPlace: string | null;
  age: number | null;
  namaKelompok: string;
  namaOrangTua: string;
  whatsappOrangTua: string;
  statusJamaah: string;
  statusAktif: boolean;
}

function getAllUnifiedGenerusMaster(): UnifiedGenerusMaster[] {
  const map = new Map<string, UnifiedGenerusMaster>();
  const deletedIds = new Set<string>();

  for (const g of getGenerus()) {
    if (!isGenerusEligibleStatus(g.statusJamaah, g.statusAktif)) continue;
    const rawDob = (g.tanggalLahir || "").trim();
    const validDob = /^\d{4}-\d{2}-\d{2}$/.test(rawDob) ? rawDob : null;
    const birthPlace = ((g as { tempatLahir?: string }).tempatLahir || "").trim() || null;
    const age = calculateChronologicalAgeOrNull(validDob);
    map.set(g.id, {
      id: g.id,
      nisInternal: g.nisInternal || g.id,
      namaLengkap: g.namaLengkap,
      jenisKelamin: g.jenisKelamin,
      birthDate: validDob,
      birthPlace,
      age,
      namaKelompok: g.namaKelompok,
      namaOrangTua: g.namaOrangTua || "-",
      whatsappOrangTua: g.whatsappOrangTua || "-",
      statusJamaah: g.statusJamaah || "Aktif",
      statusAktif: true,
    });
  }

  try {
    const jStore = getJamaahStore();
    const klpById = new Map(jStore.kelompoks.map((k) => [k.id, k.namaKelompok]));
    for (const jr of jStore.jamaah) {
      if (jr.isDeleted || jr.isMerged || !isGenerusEligibleStatus(jr.statusJamaah, true)) {
        deletedIds.add(jr.id);
        map.delete(jr.id);
        continue;
      }
      const rawDob = (jr.tanggalLahir || "").trim();
      const validDob = /^\d{4}-\d{2}-\d{2}$/.test(rawDob) ? rawDob : null;
      const birthPlace = ((jr as { tempatLahir?: string }).tempatLahir || "").trim() || null;
      const age = calculateChronologicalAgeOrNull(validDob);
      map.set(jr.id, {
        id: jr.id,
        nisInternal: jr.nisInternal || jr.id,
        namaLengkap: jr.namaLengkap,
        jenisKelamin: jr.jenisKelamin,
        birthDate: validDob,
        birthPlace,
        age,
        namaKelompok: klpById.get(jr.kelompokId) || "Kelompok Karas",
        namaOrangTua: jr.namaOrangTua || "-",
        whatsappOrangTua: jr.whatsappOrangTua || "-",
        statusJamaah: jr.statusJamaah || "Aktif",
        statusAktif: true,
      });
    }
  } catch {
    // Fallback to mockData getGenerus only
  }

  return Array.from(map.values()).filter((g) => !deletedIds.has(g.id));
}

function ensureContingentForGroup(
  store: FestivalStoreState,
  villageCanonical: string,
  groupCanonical: string
): FgContingent {
  const existing = store.contingents.find(
    (c) => normalizeGroupCanonical(c.groupName).toLowerCase() === groupCanonical.toLowerCase()
  );
  if (existing) return existing;

  const shortName = groupCanonical.replace(/^Kelompok\s+/i, "").trim();
  const nextIndex = store.contingents.length + 1;
  const created: FgContingent = {
    id: `ktg-dyn-${nextIndex}`,
    eventId: store.events[0]?.id || "fg-evt-2026",
    regionName: CANONICAL_REGION_NAME,
    villageName: villageCanonical,
    groupId: `klp-dyn-${nextIndex}`,
    groupName: groupCanonical,
    contingentCode: `KTG-${String(nextIndex).padStart(2, "0")}`,
    leaderName: `Koordinator ${shortName}`,
    leaderWhatsapp: "-",
    pendampingUsername: `admin${shortName.toLowerCase().replace(/[^a-z0-9]/g, "")}1`,
    totalParticipants: 0,
    totalTeams: 0,
    verificationStatus: "VERIFIED",
    updatedAt: new Date().toISOString(),
  };
  store.contingents.push(created);
  return created;
}

export function enrollParticipantFromGenerus(
  actor: CanonicalFestivalActor,
  generusId: string,
  overrideTargetGroup?: string,
  overrideEducationLevel?: EducationLevel
): FgParticipant {
  if (
    ![
      "Superadmin",
      "Admin Daerah",
      "Admin Desa",
      "Admin Kelompok",
      "Admin Festival",
      "Admin Registrasi",
    ].includes(actor.role)
  ) {
    throw new Error(`DENY: Peran '${actor.role}' tidak berwenang mendaftarkan peserta baru.`);
  }

  const generus = getAllUnifiedGenerusMaster().find((g) => g.id === generusId);
  if (!generus) {
    throw new Error(`Data santri/generus dengan ID '${generusId}' tidak ditemukan.`);
  }

  const groupCanonical = normalizeGroupCanonical(overrideTargetGroup || generus.namaKelompok);
  const villageCanonical = findVillageForGroup(groupCanonical);
  if (!villageCanonical) {
    throw new Error(`Kelompok '${groupCanonical}' tidak terdaftar dalam struktur Desa Magetan Timur.`);
  }

  assertFestivalOrgAccess(actor, CANONICAL_REGION_NAME, villageCanonical, groupCanonical);

  const canRegisterWithoutDob = hasFestivalPermission(
    actor,
    "festival.participant.register_without_birth_date"
  );
  const biodataComp = computeBiodataCompleteness(generus.birthDate, generus.birthPlace);

  // Regular roles MUST have valid birth date & age within Festival limits; Superadmin overrides cleanly
  if (generus.age === null && !canRegisterWithoutDob) {
    throw new Error(
      `Validasi Biodata Gagal: Tanggal lahir '${generus.namaLengkap}' belum tersedia. Hanya Superadmin yang memiliki izin khusus untuk mendaftarkan peserta tanpa tanggal lahir.`
    );
  }
  if (generus.age !== null && generus.age > 19 && !canRegisterWithoutDob) {
    throw new Error(
      `Validasi jenjang gagal: Santri '${generus.namaLengkap}' berusia ${generus.age} tahun (melebihi batas usia jenjang SMA/SMK Festival Generus).`
    );
  }

  const store = getFestivalStore();
  const existing = store.participants.find((p) => p.generusId === generus.id);
  if (existing) {
    let changed = false;
    if (overrideEducationLevel && existing.snapshotEducationLevel !== overrideEducationLevel) {
      existing.snapshotEducationLevel = overrideEducationLevel;
      changed = true;
    }
    if (existing.snapshotBirthDate !== generus.birthDate) {
      existing.snapshotBirthDate = generus.birthDate;
      existing.snapshotAge = generus.age;
      changed = true;
    }
    if ((existing.snapshotBirthPlace || null) !== generus.birthPlace) {
      existing.snapshotBirthPlace = generus.birthPlace;
      changed = true;
    }
    if (existing.biodataCompletenessStatus !== biodataComp.status) {
      existing.biodataCompletenessStatus = biodataComp.status;
      changed = true;
    }
    if (changed) saveFestivalStore(store);
    return existing;
  }

  const contingent = ensureContingentForGroup(store, villageCanonical, groupCanonical);

  const educationLevel: EducationLevel | "BELUM_TERVERIFIKASI" =
    overrideEducationLevel ||
    (generus.age !== null ? deriveEducationLevelFromAge(generus.age) : "BELUM_TERVERIFIKASI");

  const overrideUsed = canRegisterWithoutDob && (!biodataComp.hasBirthDate || !biodataComp.hasBirthPlace);
  const newParticipant: FgParticipant = {
    id: `fg-part-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    eventId: store.events[0].id,
    contingentId: contingent.id,
    generusId: generus.id,
    snapshotFullName: generus.namaLengkap,
    snapshotNis: generus.nisInternal,
    snapshotGender: generus.jenisKelamin,
    snapshotBirthDate: generus.birthDate,
    snapshotBirthPlace: generus.birthPlace,
    snapshotAge: generus.age,
    snapshotCategory:
      generus.age === null
        ? "Belum Terverifikasi"
        : generus.age < 13
          ? "Caberawit"
          : generus.age <= 15
            ? "Pra-Remaja"
            : "Remaja",
    snapshotEducationLevel: educationLevel,
    snapshotParentName: generus.namaOrangTua,
    snapshotParentWhatsapp: generus.whatsappOrangTua,
    snapshotGroupId: contingent.groupId,
    snapshotGroupName: groupCanonical,
    snapshotVillageName: villageCanonical,
    snapshotRegionName: CANONICAL_REGION_NAME,
    eligibilityStatus: generus.age === null ? "PENDING" : "VERIFIED",
    biodataCompletenessStatus: biodataComp.status,
    eligibilityVerificationStatus:
      generus.age === null ? "PENDING_AGE_VERIFICATION" : "ELIGIBLE",
    superadminOverrideUsed: overrideUsed,
    overrideBy: overrideUsed ? actor.username : undefined,
    overrideReason: overrideUsed
      ? "Superadmin Registration Override (biodata tanggal/tempat lahir menyusul)"
      : undefined,
    createdBy: actor.username,
    createdAt: new Date().toISOString(),
  };

  store.participants.push(newParticipant);
  contingent.totalParticipants += 1;
  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "DATA_CREATE",
    entityTable: "fg_participants",
    entityId: newParticipant.id,
    actor,
    regionName: CANONICAL_REGION_NAME,
    villageName: villageCanonical,
    groupName: groupCanonical,
    newValues: {
      generusId: generus.id,
      snapshotFullName: newParticipant.snapshotFullName,
      snapshotBirthDate: newParticipant.snapshotBirthDate,
      snapshotBirthPlace: newParticipant.snapshotBirthPlace,
      biodataCompletenessStatus: newParticipant.biodataCompletenessStatus,
      superadminOverrideUsed: overrideUsed,
    },
    description: `Pendaftaran peserta '${newParticipant.snapshotFullName}' (${educationLevel}, ${groupCanonical} - ${villageCanonical})${overrideUsed ? " [Superadmin Override]" : ""}.`,
  });

  return newParticipant;
}

export function registerTeamForCompetition(
  actor: CanonicalFestivalActor,
  params: {
    competitionId: string;
    teamName: string;
    memberParticipantIds?: string[];
    memberGenerusIds?: string[];
    groupName?: string;
    allowCrossGroup?: boolean;
  }
): FgTeam {
  if (
    ![
      "Superadmin",
      "Admin Daerah",
      "Admin Desa",
      "Admin Kelompok",
      "Admin Festival",
      "Admin Registrasi",
    ].includes(actor.role)
  ) {
    throw new Error(`DENY: Peran '${actor.role}' tidak berwenang mendaftarkan tim beregu.`);
  }

  const store = getFestivalStore();
  const comp = store.competitions.find((c) => c.id === params.competitionId);
  if (!comp) {
    throw new Error(`Kategori lomba '${params.competitionId}' tidak ditemukan.`);
  }
  if (comp.competitionType === "INDIVIDUAL") {
    throw new Error(`Kategori '${comp.name}' adalah lomba individu, bukan beregu.`);
  }

  const canRegisterWithoutDob = hasFestivalPermission(
    actor,
    "festival.participant.register_without_birth_date"
  );

  // Resolve participantIds either directly OR by enrolling master Generus IDs
  const resolvedParticipantIds: string[] = [];
  for (const pid of params.memberParticipantIds || []) {
    if (pid) resolvedParticipantIds.push(pid);
  }
  for (const gid of params.memberGenerusIds || []) {
    if (!gid) continue;
    const p = enrollParticipantFromGenerus(actor, gid);
    resolvedParticipantIds.push(p.id);
  }

  const uniqueMemberIds = Array.from(new Set(resolvedParticipantIds));
  if (
    uniqueMemberIds.length < comp.minMembersPerTeam ||
    uniqueMemberIds.length > comp.maxMembersPerTeam
  ) {
    throw new Error(
      `Validasi Tim Beregu Gagal: Kategori '${comp.name}' mewajibkan ${comp.minMembersPerTeam} s/d ${comp.maxMembersPerTeam} peserta per tim (diterima: ${uniqueMemberIds.length} peserta).`
    );
  }

  const refreshedStore = getFestivalStore();
  const members = uniqueMemberIds.map((pid) => {
    const p = refreshedStore.participants.find((item) => item.id === pid);
    if (!p) {
      throw new Error(`Peserta anggota tim '${pid}' tidak ditemukan.`);
    }
    const check = evaluateCompetitionEligibilityStatus({
      age: p.snapshotAge,
      educationLevel: p.snapshotEducationLevel,
      gender: p.snapshotGender,
      competition: comp,
    });
    if (!check.isEligibleNow && !(canRegisterWithoutDob && p.snapshotAge === null)) {
      throw new Error(
        `Validasi Jenjang Gagal: Anggota tim '${p.snapshotFullName}' (${check.reason}).`
      );
    }
    return p;
  });

  const distinctGroups = new Set(members.map((m) => normalizeGroupCanonical(m.snapshotGroupName)));
  const isCrossGroup = distinctGroups.size > 1;
  if (isCrossGroup && actor.role !== "Superadmin") {
    throw new Error(
      "DENY: Hanya Superadmin yang dapat mendaftarkan tim beregu lintas kelompok."
    );
  }
  if (isCrossGroup && params.allowCrossGroup === false) {
    throw new Error("Anggota tim berasal dari kelompok berbeda sementara mode lintas kelompok tidak diaktifkan.");
  }

  const groupCanonical = normalizeGroupCanonical(
    params.groupName || members[0].snapshotGroupName
  );
  const villageCanonical = findVillageForGroup(groupCanonical) || members[0].snapshotVillageName;
  assertFestivalOrgAccess(actor, CANONICAL_REGION_NAME, villageCanonical, groupCanonical);

  const contingent = ensureContingentForGroup(refreshedStore, villageCanonical, groupCanonical);

  const newTeam: FgTeam = {
    id: `fg-team-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    eventId: comp.eventId,
    competitionId: comp.id,
    contingentId: contingent.id,
    teamCode: `REGU-${comp.code}-${String(refreshedStore.teams.length + 1).padStart(2, "0")}`,
    teamName: params.teamName.trim(),
    captainParticipantId: uniqueMemberIds[0],
    memberParticipantIds: uniqueMemberIds,
    regionName: CANONICAL_REGION_NAME,
    villageName: villageCanonical,
    groupName: groupCanonical,
    memberCount: uniqueMemberIds.length,
    isCrossGroup,
    status: "ACTIVE",
    createdBy: actor.username,
  };

  refreshedStore.teams.push(newTeam);
  contingent.totalTeams += 1;
  saveFestivalStore(refreshedStore);

  recordFestivalAudit({
    actionCategory: "DATA_CREATE",
    entityTable: "fg_teams",
    entityId: newTeam.id,
    actor,
    regionName: CANONICAL_REGION_NAME,
    villageName: villageCanonical,
    groupName: groupCanonical,
    newValues: {
      teamName: newTeam.teamName,
      memberCount: newTeam.memberCount,
      competitionId: comp.id,
      isCrossGroup,
    },
    description: `Pendaftaran tim beregu '${newTeam.teamName}' (${newTeam.memberCount} anggota${isCrossGroup ? ", Lintas Kelompok" : ""}) untuk '${comp.name}'.`,
  });

  return newTeam;
}

export function createCompetitionRegistration(
  actor: CanonicalFestivalActor,
  params: {
    competitionId: string;
    participantId: string | null;
    teamId: string | null;
    initialStatus?: "DRAFT" | "SUBMITTED";
    documentUrl?: string;
  }
): FgRegistration {
  if (
    ![
      "Superadmin",
      "Admin Daerah",
      "Admin Desa",
      "Admin Kelompok",
      "Admin Festival",
      "Admin Registrasi",
    ].includes(actor.role)
  ) {
    throw new Error(`DENY: Peran '${actor.role}' tidak berwenang membuat registrasi lomba.`);
  }

  const hasParticipant = Boolean(params.participantId && params.participantId.trim());
  const hasTeam = Boolean(params.teamId && params.teamId.trim());

  if ((hasParticipant && hasTeam) || (!hasParticipant && !hasTeam)) {
    throw new Error(
      "CONSTRAINT VIOLATION (chk_fg_registrations_exclusive_entry): Setiap registrasi wajib mengisi tepat satu antara participant_id ATAU team_id."
    );
  }

  const store = getFestivalStore();
  const competition = store.competitions.find((c) => c.id === params.competitionId);
  if (!competition) {
    throw new Error(`Cabang perlombaan '${params.competitionId}' tidak ditemukan.`);
  }

  let regionName = CANONICAL_REGION_NAME;
  let villageName = "";
  let groupName = "";
  let contingentId = "";
  let regBiodataStatus: BiodataCompletenessStatus = "LENGKAP";
  let regEligibilityStatus: EligibilityVerificationStatus = "ELIGIBLE";
  let overrideUsed = false;

  const canRegisterWithoutDob = hasFestivalPermission(
    actor,
    "festival.participant.register_without_birth_date"
  );

  if (hasParticipant) {
    if (competition.competitionType !== "INDIVIDUAL") {
      throw new Error(
        `Cabang '${competition.name}' adalah lomba beregu (${competition.competitionType}), wajib menggunakan team_id.`
      );
    }
    const participant = store.participants.find((p) => p.id === params.participantId);
    if (!participant) {
      throw new Error(`Peserta '${params.participantId}' tidak ditemukan.`);
    }

    const evalCheck = evaluateCompetitionEligibilityStatus({
      age: participant.snapshotAge,
      educationLevel: participant.snapshotEducationLevel,
      gender: participant.snapshotGender,
      competition,
    });

    if (!evalCheck.isEligibleNow) {
      if (canRegisterWithoutDob && participant.snapshotAge === null) {
        overrideUsed = true;
        regEligibilityStatus = "PENDING_AGE_VERIFICATION";
      } else {
        throw new Error(
          `Validasi Jenjang Pendidikan Gagal: Peserta '${participant.snapshotFullName}' (${evalCheck.reason}) pada '${competition.name}'.`
        );
      }
    } else {
      regEligibilityStatus = evalCheck.status;
    }

    regBiodataStatus =
      participant.biodataCompletenessStatus ||
      computeBiodataCompleteness(participant.snapshotBirthDate, participant.snapshotBirthPlace).status;

    // Duplicate Registration Prevention in the Same Category (always enforced even for Superadmin)
    const duplicate = store.registrations.find(
      (r) =>
        r.competitionId === competition.id &&
        r.participantId === participant.id &&
        r.status !== "WITHDRAWN" &&
        r.status !== "REJECTED"
    );
    if (duplicate) {
      throw new Error(
        `Duplikasi Pendaftaran Ditolak: Peserta '${participant.snapshotFullName}' sudah terdaftar pada kategori '${competition.name}' (${duplicate.registrationCode}).`
      );
    }

    regionName = participant.snapshotRegionName;
    villageName = participant.snapshotVillageName;
    groupName = participant.snapshotGroupName;
    contingentId = participant.contingentId;
  } else {
    if (competition.competitionType === "INDIVIDUAL") {
      throw new Error(
        `Cabang '${competition.name}' adalah lomba individu, wajib menggunakan participant_id.`
      );
    }
    const team = store.teams.find((t) => t.id === params.teamId);
    if (!team) {
      throw new Error(`Regu/Tim '${params.teamId}' tidak ditemukan.`);
    }
    if (
      team.memberCount < competition.minMembersPerTeam ||
      team.memberCount > competition.maxMembersPerTeam
    ) {
      throw new Error(
        `Jumlah anggota tim '${team.teamName}' (${team.memberCount}) tidak sesuai ketentuan ${competition.minMembersPerTeam}-${competition.maxMembersPerTeam} peserta.`
      );
    }

    const teamMembers = team.memberParticipantIds
      .map((pid) => store.participants.find((p) => p.id === pid))
      .filter((p): p is FgParticipant => Boolean(p));

    const hasMissingDobMember = teamMembers.some((m) => m.snapshotAge === null);
    const hasMissingPlaceMember = teamMembers.some((m) => !m.snapshotBirthPlace);
    const hasPendingMember = teamMembers.some(
      (m) =>
        !evaluateCompetitionEligibilityStatus({
          age: m.snapshotAge,
          educationLevel: m.snapshotEducationLevel,
          gender: m.snapshotGender,
          competition,
        }).isEligibleNow
    );

    if (hasMissingDobMember) {
      regBiodataStatus = "MENUNGGU_VERIFIKASI_USIA";
    } else if (hasMissingPlaceMember) {
      regBiodataStatus = "BELUM_LENGKAP";
    }

    if (hasPendingMember) {
      if (!canRegisterWithoutDob) {
        throw new Error(
          `Validasi Tim Gagal: Terdapat anggota tim '${team.teamName}' yang belum memenuhi syarat usia/jenjang kategori '${competition.name}'.`
        );
      }
      overrideUsed = true;
      regEligibilityStatus = hasMissingDobMember
        ? "PENDING_AGE_VERIFICATION"
        : "PENDING_REQUIREMENT_VERIFICATION";
    }

    const duplicateTeam = store.registrations.find(
      (r) =>
        r.competitionId === competition.id &&
        r.teamId === team.id &&
        r.status !== "WITHDRAWN" &&
        r.status !== "REJECTED"
    );
    if (duplicateTeam) {
      throw new Error(
        `Duplikasi Pendaftaran Tim Ditolak: Tim '${team.teamName}' sudah terdaftar pada '${competition.name}'.`
      );
    }

    regionName = team.regionName;
    villageName = team.villageName;
    groupName = team.groupName;
    contingentId = team.contingentId;
  }

  assertFestivalOrgAccess(actor, regionName, villageName, groupName);

  const compRegCount =
    store.registrations.filter((r) => r.competitionId === competition.id).length + 1;
  const autoDisplayNumber = `${competition.code}-${String(compRegCount).padStart(3, "0")}`;
  const now = new Date().toISOString();

  const newReg: FgRegistration = {
    id: `fg-reg-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    eventId: competition.eventId,
    competitionId: competition.id,
    contingentId,
    participantId: hasParticipant ? params.participantId : null,
    teamId: hasTeam ? params.teamId : null,
    registrationCode: `REG-2026-${competition.code}-${String(store.registrations.length + 1).padStart(3, "0")}`,
    regionName,
    villageName,
    groupName,
    status: params.initialStatus || "SUBMITTED",
    biodataCompletenessStatus: regBiodataStatus,
    eligibilityVerificationStatus: regEligibilityStatus,
    superadminOverrideUsed: overrideUsed,
    overrideBy: overrideUsed ? actor.username : undefined,
    displayNumber: autoDisplayNumber,
    turnOrder: compRegCount,
    checkinStatus: "PENDING",
    documentUrl: params.documentUrl,
    createdBy: actor.username,
    createdAt: now,
    updatedAt: now,
  };

  store.registrations.push(newReg);
  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "DATA_CREATE",
    entityTable: "fg_registrations",
    entityId: newReg.id,
    actor,
    regionName,
    villageName,
    groupName,
    newValues: {
      competitionId: newReg.competitionId,
      participantId: newReg.participantId,
      teamId: newReg.teamId,
      registrationCode: newReg.registrationCode,
      displayNumber: newReg.displayNumber,
      status: newReg.status,
    },
    description: `Registrasi lomba ${competition.name} (${newReg.registrationCode} / No. Peserta ${newReg.displayNumber}) oleh ${groupName}.`,
  });

  return newReg;
}

export function updateRegistrationStatus(
  actor: CanonicalFestivalActor,
  params: {
    registrationId: string;
    newStatus: RegistrationStatus;
    rejectionReason?: string;
    documentUrl?: string;
  }
): FgRegistration {
  const store = getFestivalStore();
  const reg = store.registrations.find((r) => r.id === params.registrationId);
  if (!reg) {
    throw new Error(`Data registrasi '${params.registrationId}' tidak ditemukan.`);
  }

  if (params.newStatus === "VERIFIED" || params.newStatus === "REJECTED") {
    if (
      !["Superadmin", "Admin Daerah", "Admin Festival", "Ketua Panitia", "Sekretaris", "Admin Registrasi"].includes(
        actor.role
      )
    ) {
      throw new Error(`DENY: Peran '${actor.role}' tidak berwenang memverifikasi atau menolak pendaftaran.`);
    }
  } else {
    assertFestivalOrgAccess(actor, reg.regionName, reg.villageName, reg.groupName);
  }

  const oldStatus = reg.status;
  reg.status = params.newStatus;
  if (params.rejectionReason !== undefined) reg.rejectionReason = params.rejectionReason;
  if (params.documentUrl !== undefined) reg.documentUrl = params.documentUrl;
  if (params.newStatus === "VERIFIED") {
    reg.verifiedBy = actor.username;
    reg.verifiedAt = new Date().toISOString();
  }
  reg.updatedAt = new Date().toISOString();
  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "DATA_UPDATE",
    entityTable: "fg_registrations",
    entityId: reg.id,
    actor,
    regionName: reg.regionName,
    villageName: reg.villageName,
    groupName: reg.groupName,
    oldValues: { status: oldStatus },
    newValues: { status: reg.status, rejectionReason: reg.rejectionReason },
    description: `Perubahan status registrasi ${reg.registrationCode}: ${oldStatus} -> ${reg.status}.`,
  });

  return reg;
}

// ============================================================================
// 3. JUDGE MANAGEMENT & REPLACEMENT WITH AUDIT LOG (PART 2 SECTION 4)
// ============================================================================

export function replaceAssignedJudgeWithAudit(
  actor: CanonicalFestivalActor,
  params: {
    competitionId: string;
    judgePosition: 1 | 2 | 3;
    newJudgeId: string;
    reason: string;
  }
): FgJudgeAssignment {
  if (
    !["Superadmin", "Admin Daerah", "Admin Festival", "Ketua Panitia", "Ketua Dewan Juri"].includes(
      actor.role
    )
  ) {
    throw new Error(`DENY: Peran '${actor.role}' tidak berwenang mengganti penugasan Dewan Juri.`);
  }
  if (!params.reason || params.reason.trim().length < 3) {
    throw new Error("Penggantian juri wajib menyertakan alasan pada audit log.");
  }

  const store = getFestivalStore();
  const newJudge = store.judges.find((j) => j.id === params.newJudgeId);
  if (!newJudge) {
    throw new Error(`Akun juri '${params.newJudgeId}' tidak ditemukan.`);
  }

  const assignment = store.judgeAssignments.find(
    (a) => a.competitionId === params.competitionId && a.judgePosition === params.judgePosition
  );
  if (!assignment) {
    throw new Error(
      `Penugasan Juri posisi ${params.judgePosition} pada kategori '${params.competitionId}' tidak ditemukan.`
    );
  }

  const previousJudgeId = assignment.judgeId;
  assignment.judgeId = newJudge.id;
  assignment.assignedBy = actor.username;
  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "ROLE_ASSIGNMENT",
    entityTable: "fg_judge_assignments",
    entityId: assignment.id,
    actor,
    oldValues: { judgeId: previousJudgeId, judgePosition: params.judgePosition },
    newValues: { judgeId: newJudge.id, judgePosition: params.judgePosition, reason: params.reason.trim() },
    description: `Penggantian Juri Posisi ${params.judgePosition} pada '${params.competitionId}': ${previousJudgeId} -> ${newJudge.id} (${newJudge.fullName}). Alasan: ${params.reason.trim()}`,
  });

  return assignment;
}

// ============================================================================
// 4. CHAMPIONSHIP STANDINGS (JUARA UMUM KELOMPOK, DESA & DAERAH)
// ============================================================================

export function calculateChampionshipStandings(): {
  groupStandings: FgChampionshipStanding[];
  villageStandings: FgChampionshipStanding[];
  regionStandings: FgChampionshipStanding[];
} {
  const store = getFestivalStore();
  const publishedResults = store.competitionResults.filter((r) => r.isPublished);
  const tieBreakOrders = store.championshipConfig?.committeeTieBreakOrders || {};
  const tieBreakNotes = store.championshipConfig?.committeeTieBreakNotes || {};

  const sortStandingsWith5StepTieBreaker = (list: FgChampionshipStanding[]) => {
    return list.sort((a, b) => {
      // 1. Total poin tertinggi
      if (Math.abs(b.totalPoints - a.totalPoints) > 0.0001) return b.totalPoints - a.totalPoints;
      // 2. Jumlah Juara I terbanyak
      if (b.goldCount !== a.goldCount) return b.goldCount - a.goldCount;
      // 3. Jumlah Juara II terbanyak
      if (b.silverCount !== a.silverCount) return b.silverCount - a.silverCount;
      // 4. Jumlah Juara III terbanyak
      if (b.bronzeCount !== a.bronzeCount) return b.bronzeCount - a.bronzeCount;
      // 5. Keputusan resmi panitia jika masih seri
      const orderA = a.committeeTieBreakOrder ?? 9999;
      const orderB = b.committeeTieBreakOrder ?? 9999;
      if (orderA !== orderB) return orderA - orderB;
      return 0;
    });
  };

  const groupMap = new Map<string, FgChampionshipStanding>();
  for (const c of store.contingents) {
    groupMap.set(c.groupName, {
      id: `std-klp-${c.id}`,
      eventId: c.eventId,
      standingLevel: "KELOMPOK",
      regionName: c.regionName,
      villageName: c.villageName,
      groupName: c.groupName,
      goldCount: 0,
      silverCount: 0,
      bronzeCount: 0,
      honorableCount: 0,
      totalAchievements: 0,
      totalPoints: 0,
      standingRank: 1,
      isOverallChampion: false,
      committeeTieBreakOrder: tieBreakOrders[c.groupName],
      committeeTieBreakNote: tieBreakNotes[c.groupName],
      categoryContributions: [],
      achievementHistory: [],
    });
  }

  // Anti-Double-Count Guard (Section 2 & Section 8):
  // Distinguishes each result by eventId + stageId + competitionId + registrationId,
  // and prevents counting the same (eventId, competitionId, registrationId) twice across stages/levels.
  const seenEventStageCompReg = new Set<string>();
  const seenEventCompEntry = new Set<string>();

  for (const res of publishedResults) {
    const stageKey = res.stageId || "stg-penyisihan";
    const exactStageIdentity = `${res.eventId}::${stageKey}::${res.competitionId}::${res.registrationId}`;
    const entryCompetitionIdentity = `${res.eventId}::${res.competitionId}::${res.registrationId}`;

    if (seenEventStageCompReg.has(exactStageIdentity) || seenEventCompEntry.has(entryCompetitionIdentity)) {
      continue;
    }
    seenEventStageCompReg.add(exactStageIdentity);
    seenEventCompEntry.add(entryCompetitionIdentity);

    const comp = store.competitions.find((c) => c.id === res.competitionId);
    const compName = comp?.name || res.competitionId;

    const gStanding = groupMap.get(res.groupName);
    if (gStanding) {
      if (res.medalType === "GOLD") gStanding.goldCount += 1;
      else if (res.medalType === "SILVER") gStanding.silverCount += 1;
      else if (res.medalType === "BRONZE") gStanding.bronzeCount += 1;
      else gStanding.honorableCount += 1;
      gStanding.totalAchievements = (gStanding.totalAchievements || 0) + 1;
      gStanding.totalPoints = toDecimal2(gStanding.totalPoints + res.championshipPoints);
      gStanding.categoryContributions?.push({
        competitionId: res.competitionId,
        competitionName: compName,
        stageId: stageKey,
        points: res.championshipPoints,
        predicateLabel: res.predicateLabel,
        entryName: res.entryName,
      });
      gStanding.achievementHistory?.push({
        resultId: res.id,
        eventId: res.eventId,
        stageId: stageKey,
        competitionId: res.competitionId,
        competitionName: compName,
        entryName: res.entryName,
        predicateLabel: res.predicateLabel,
        points: res.championshipPoints,
        approvedAt: res.approvedAt,
      });
    }
  }

  const groupStandings = sortStandingsWith5StepTieBreaker(Array.from(groupMap.values()));
  groupStandings.forEach((s, idx) => {
    s.standingRank = idx + 1;
    s.isOverallChampion = idx === 0 && s.totalPoints > 0;
  });

  const villageMap = new Map<string, FgChampionshipStanding>();
  for (const g of groupStandings) {
    const existing = villageMap.get(g.villageName) || {
      id: `std-desa-${g.villageName.toLowerCase().replace(/\s+/g, "-")}`,
      eventId: g.eventId,
      standingLevel: "DESA" as const,
      regionName: g.regionName,
      villageName: g.villageName,
      goldCount: 0,
      silverCount: 0,
      bronzeCount: 0,
      honorableCount: 0,
      totalAchievements: 0,
      totalPoints: 0,
      standingRank: 1,
      isOverallChampion: false,
      committeeTieBreakOrder: tieBreakOrders[g.villageName],
      committeeTieBreakNote: tieBreakNotes[g.villageName],
      categoryContributions: [],
      achievementHistory: [],
    };
    existing.goldCount += g.goldCount;
    existing.silverCount += g.silverCount;
    existing.bronzeCount += g.bronzeCount;
    existing.honorableCount += g.honorableCount;
    existing.totalAchievements = (existing.totalAchievements || 0) + (g.totalAchievements || 0);
    existing.totalPoints = toDecimal2(existing.totalPoints + g.totalPoints);
    existing.categoryContributions = [
      ...(existing.categoryContributions || []),
      ...(g.categoryContributions || []),
    ];
    existing.achievementHistory = [
      ...(existing.achievementHistory || []),
      ...(g.achievementHistory || []),
    ];
    villageMap.set(g.villageName, existing);
  }

  const villageStandings = sortStandingsWith5StepTieBreaker(Array.from(villageMap.values()));
  villageStandings.forEach((s, idx) => {
    s.standingRank = idx + 1;
    s.isOverallChampion = idx === 0 && s.totalPoints > 0;
  });

  const regionMap = new Map<string, FgChampionshipStanding>();
  for (const v of villageStandings) {
    const existing = regionMap.get(v.regionName) || {
      id: `std-daerah-${v.regionName.toLowerCase().replace(/\s+/g, "-")}`,
      eventId: v.eventId,
      standingLevel: "DAERAH" as const,
      regionName: v.regionName,
      villageName: "Semua Desa",
      goldCount: 0,
      silverCount: 0,
      bronzeCount: 0,
      honorableCount: 0,
      totalAchievements: 0,
      totalPoints: 0,
      standingRank: 1,
      isOverallChampion: false,
      committeeTieBreakOrder: tieBreakOrders[v.regionName],
      committeeTieBreakNote: tieBreakNotes[v.regionName],
      categoryContributions: [],
      achievementHistory: [],
    };
    existing.goldCount += v.goldCount;
    existing.silverCount += v.silverCount;
    existing.bronzeCount += v.bronzeCount;
    existing.honorableCount += v.honorableCount;
    existing.totalAchievements = (existing.totalAchievements || 0) + (v.totalAchievements || 0);
    existing.totalPoints = toDecimal2(existing.totalPoints + v.totalPoints);
    existing.categoryContributions = [
      ...(existing.categoryContributions || []),
      ...(v.categoryContributions || []),
    ];
    existing.achievementHistory = [
      ...(existing.achievementHistory || []),
      ...(v.achievementHistory || []),
    ];
    regionMap.set(v.regionName, existing);
  }

  const regionStandings = sortStandingsWith5StepTieBreaker(Array.from(regionMap.values()));
  regionStandings.forEach((s, idx) => {
    s.standingRank = idx + 1;
    s.isOverallChampion = idx === 0 && s.totalPoints > 0;
  });

  return { groupStandings, villageStandings, regionStandings };
}

export interface GenerusEligibilityDirectoryItem {
  generusId: string;
  nisInternal: string;
  fullName: string;
  gender: "Laki-laki" | "Perempuan";
  birthDate: string | null;
  birthPlace: string | null;
  age: number | null;
  educationLevel: EducationLevel | "BELUM_TERVERIFIKASI";
  villageName: string;
  groupName: string;
  parentName: string;
  parentWhatsapp: string;
  statusJamaah: string;
  enrolledParticipantId: string | null;
  hasBirthDate: boolean;
  hasBirthPlace: boolean;
  biodataCompletenessStatus: BiodataCompletenessStatus;
  eligibilityVerificationStatus: EligibilityVerificationStatus;
  eligibleForSelectedCompetition: boolean;
  canRegisterWithCurrentRole: boolean;
  eligibilityReason: string;
  alreadyRegisteredInSelected: boolean;
  existingRegistrations: Array<{
    registrationId: string;
    competitionId: string;
    competitionName: string;
    displayNumber: string;
    status: RegistrationStatus;
    eligibilityVerificationStatus?: EligibilityVerificationStatus;
  }>;
}

/**
 * Dynamic Village -> Group directory combining live database (desa_internal & tpq_kelompok)
 * with canonical Festival org structure, filtered strictly by actor scope.
 */
export function getFestivalVillageGroupDirectory(actor: CanonicalFestivalActor): Array<{
  villageName: string;
  groups: string[];
}> {
  const villageMap = new Map<string, Set<string>>();

  for (const [v, groups] of Object.entries(FESTIVAL_VILLAGE_GROUPS_MAP)) {
    const canonV = normalizeVillageCanonical(v);
    if (!villageMap.has(canonV)) villageMap.set(canonV, new Set());
    for (const g of groups) {
      villageMap.get(canonV)!.add(normalizeGroupCanonical(g));
    }
  }

  try {
    const jamaahStore = getJamaahStore();
    const desaById = new Map(
      jamaahStore.desas
        .filter((d) => d.isActive !== false && Boolean(d.nama))
        .map((d) => [d.id, normalizeVillageCanonical(d.nama)])
    );
    for (const klp of jamaahStore.kelompoks) {
      if (klp.isActive === false) continue;
      const vName = desaById.get(klp.desaId);
      if (!vName) continue;
      if (!villageMap.has(vName)) villageMap.set(vName, new Set());
      villageMap.get(vName)!.add(normalizeGroupCanonical(klp.namaKelompok));
    }
  } catch {
    // Fallback to FESTIVAL_VILLAGE_GROUPS_MAP
  }

  const out: Array<{ villageName: string; groups: string[] }> = [];
  for (const [villageName, groupSet] of villageMap.entries()) {
    const groups = Array.from(groupSet).filter(
      (groupName) => canAccessFestivalOrg(actor, CANONICAL_REGION_NAME, villageName, groupName).allowed
    );
    if (groups.length > 0) {
      out.push({ villageName, groups });
    }
  }
  return out;
}

function isGenerusEligibleStatus(statusJamaah?: string, statusAktif?: boolean): boolean {
  if (statusAktif === false) return false;
  const st = (statusJamaah || "Aktif").trim().toLowerCase();
  return !["nonaktif", "tidak aktif", "pindah", "wafat", "dihapus", "arsip"].includes(st);
}

/**
 * Single-Source-of-Truth Generus directory linked directly to existing `generus` records,
 * enforcing organizational hierarchy, search, gender, age & multi-category eligibility.
 */
export function getEligibleGenerusDirectory(
  actor: CanonicalFestivalActor,
  options?: {
    villageName?: string;
    groupName?: string;
    competitionId?: string;
    search?: string;
    gender?: "Semua" | "Laki-laki" | "Perempuan";
    minAge?: number;
    maxAge?: number;
    onlyEligible?: boolean;
  }
): GenerusEligibilityDirectoryItem[] {
  if (options?.villageName && options.villageName !== "Semua") {
    assertFestivalOrgAccess(
      actor,
      CANONICAL_REGION_NAME,
      options.villageName,
      options.groupName && options.groupName !== "Semua" ? options.groupName : undefined
    );
  } else if (options?.groupName && options.groupName !== "Semua") {
    assertFestivalOrgAccess(actor, CANONICAL_REGION_NAME, undefined, options.groupName);
  }

  const store = getFestivalStore();
  const competition = options?.competitionId
    ? store.competitions.find((c) => c.id === options.competitionId)
    : undefined;
  const canRegisterWithoutDob = hasFestivalPermission(
    actor,
    "festival.participant.register_without_birth_date"
  );

  const allGenerus = getAllUnifiedGenerusMaster();
  const searchLower = (options?.search || "").trim().toLowerCase();

  const items: GenerusEligibilityDirectoryItem[] = [];
  for (const g of allGenerus) {
    const groupCanonical = normalizeGroupCanonical(g.namaKelompok);
    const villageCanonical = findVillageForGroup(groupCanonical) || "Desa Selatan";
    if (!canAccessFestivalOrg(actor, CANONICAL_REGION_NAME, villageCanonical, groupCanonical).allowed) {
      continue;
    }

    if (options?.villageName && options.villageName !== "Semua") {
      if (normalizeVillageCanonical(options.villageName) !== villageCanonical) continue;
    }
    if (options?.groupName && options.groupName !== "Semua") {
      if (normalizeGroupCanonical(options.groupName) !== groupCanonical) continue;
    }
    if (options?.gender && options.gender !== "Semua" && g.jenisKelamin !== options.gender) {
      continue;
    }
    if (typeof options?.minAge === "number" && (g.age === null || g.age < options.minAge)) continue;
    if (typeof options?.maxAge === "number" && (g.age === null || g.age > options.maxAge)) continue;
    if (
      searchLower &&
      !g.namaLengkap.toLowerCase().includes(searchLower) &&
      !String(g.nisInternal || "").toLowerCase().includes(searchLower)
    ) {
      continue;
    }

    const participant = store.participants.find((p) => p.generusId === g.id);
    const eduLevel: EducationLevel | "BELUM_TERVERIFIKASI" =
      participant?.snapshotEducationLevel ||
      (g.age !== null ? deriveEducationLevelFromAge(g.age) : "BELUM_TERVERIFIKASI");
    const bioComp = computeBiodataCompleteness(g.birthDate, g.birthPlace);

    const partRegs = participant
      ? store.registrations
          .filter(
            (r) =>
              (r.participantId === participant.id ||
                (r.teamId &&
                  store.teams.some(
                    (t) => t.id === r.teamId && t.memberParticipantIds.includes(participant.id)
                  ))) &&
              r.status !== "WITHDRAWN" &&
              r.status !== "REJECTED"
          )
          .map((r) => {
            const comp = store.competitions.find((c) => c.id === r.competitionId);
            return {
              registrationId: r.id,
              competitionId: r.competitionId,
              competitionName: comp?.name || r.competitionId,
              displayNumber: r.displayNumber || r.registrationCode,
              status: r.status,
              eligibilityVerificationStatus: r.eligibilityVerificationStatus,
            };
          })
      : [];

    let eligibleForSelectedCompetition = g.age !== null ? g.age <= 19 : false;
    let eligibilityStatusOut: EligibilityVerificationStatus =
      g.age === null ? "PENDING_AGE_VERIFICATION" : g.age <= 19 ? "ELIGIBLE" : "NOT_ELIGIBLE";
    let eligibilityReason =
      g.age === null
        ? "Tanggal lahir belum tersedia — menunggu verifikasi usia"
        : g.age > 19
          ? `Usia ${g.age} thn melebihi batas maksimal Festival (19 thn)`
          : "Memenuhi syarat umum";
    let alreadyRegisteredInSelected = false;

    if (competition) {
      alreadyRegisteredInSelected = partRegs.some((r) => r.competitionId === competition.id);
      if (alreadyRegisteredInSelected) {
        eligibleForSelectedCompetition = false;
        eligibilityStatusOut = "ELIGIBLE";
        eligibilityReason = `Sudah terdaftar pada ${competition.name}`;
      } else {
        const evalCheck = evaluateCompetitionEligibilityStatus({
          age: g.age,
          educationLevel: eduLevel,
          gender: g.jenisKelamin,
          competition,
        });
        eligibleForSelectedCompetition = evalCheck.isEligibleNow;
        eligibilityStatusOut = evalCheck.status;
        eligibilityReason = evalCheck.reason;
      }
    }

    const canRegisterWithCurrentRole =
      !alreadyRegisteredInSelected &&
      (eligibleForSelectedCompetition ||
        (canRegisterWithoutDob &&
          g.age === null &&
          (!competition ||
            !((competition.genderScope === "PUTRA" && g.jenisKelamin !== "Laki-laki") ||
              (competition.genderScope === "PUTRI" && g.jenisKelamin !== "Perempuan")))));

    if (options?.onlyEligible && !eligibleForSelectedCompetition) continue;

    items.push({
      generusId: g.id,
      nisInternal: g.nisInternal,
      fullName: g.namaLengkap,
      gender: g.jenisKelamin,
      birthDate: g.birthDate,
      birthPlace: g.birthPlace,
      age: g.age,
      educationLevel: eduLevel,
      villageName: villageCanonical,
      groupName: groupCanonical,
      parentName: g.namaOrangTua,
      parentWhatsapp: g.whatsappOrangTua,
      statusJamaah: g.statusJamaah || "Aktif",
      enrolledParticipantId: participant?.id || null,
      hasBirthDate: bioComp.hasBirthDate,
      hasBirthPlace: bioComp.hasBirthPlace,
      biodataCompletenessStatus: bioComp.status,
      eligibilityVerificationStatus: eligibilityStatusOut,
      eligibleForSelectedCompetition,
      canRegisterWithCurrentRole,
      eligibilityReason,
      alreadyRegisteredInSelected,
      existingRegistrations: partRegs,
    });
  }

  return items.sort((a, b) => a.fullName.localeCompare(b.fullName));
}

/**
 * End-to-end hierarchical registration directly from existing Generus PK (`public.generus.id`):
 * enrolls participant snapshot if missing, separates enrollment vs category verification,
 * and allows Superadmin registration without birth date / birthplace.
 */
export function registerGenerusToCompetition(
  actor: CanonicalFestivalActor,
  params: {
    generusId: string;
    competitionId: string;
    overrideEducationLevel?: EducationLevel;
    initialStatus?: "DRAFT" | "SUBMITTED";
  }
): { participant: FgParticipant; registration: FgRegistration } {
  const store = getFestivalStore();
  const comp = store.competitions.find((c) => c.id === params.competitionId);
  if (!comp) {
    throw new Error(`Kategori lomba '${params.competitionId}' tidak ditemukan.`);
  }

  const gen = getAllUnifiedGenerusMaster().find((g) => g.id === params.generusId);
  if (!gen) {
    throw new Error(`Data Generus ID '${params.generusId}' tidak ditemukan.`);
  }
  if (comp.genderScope === "PUTRA" && gen.jenisKelamin !== "Laki-laki") {
    throw new Error(`Kategori '${comp.name}' hanya untuk peserta Putra.`);
  }
  if (comp.genderScope === "PUTRI" && gen.jenisKelamin !== "Perempuan") {
    throw new Error(`Kategori '${comp.name}' hanya untuk peserta Putri.`);
  }

  const participant = enrollParticipantFromGenerus(
    actor,
    params.generusId,
    undefined,
    params.overrideEducationLevel
  );

  const registration = createCompetitionRegistration(actor, {
    competitionId: params.competitionId,
    participantId: participant.id,
    teamId: null,
    initialStatus: params.initialStatus || "SUBMITTED",
  });

  return { participant, registration };
}

/**
 * Completes or updates participant biodata (birth date / birth place) after initial override
 * registration, recalculating age, biodata completeness, and category eligibility honestly
 * without altering Master Generus IDs or already-published draws.
 */
export function completeParticipantBiodata(
  actor: CanonicalFestivalActor,
  params: {
    participantId: string;
    birthDate?: string | null;
    birthPlace?: string | null;
  }
): FgParticipant {
  if (
    !["Superadmin", "Admin Daerah", "Admin Desa", "Admin Kelompok", "Admin Festival", "Admin Registrasi"].includes(
      actor.role
    )
  ) {
    throw new Error(`DENY: Peran '${actor.role}' tidak berwenang memperbarui biodata peserta.`);
  }

  const store = getFestivalStore();
  const participant = store.participants.find(
    (p) => p.id === params.participantId || p.generusId === params.participantId
  );
  if (!participant) {
    throw new Error(`Peserta '${params.participantId}' tidak ditemukan.`);
  }

  assertFestivalOrgAccess(
    actor,
    participant.snapshotRegionName,
    participant.snapshotVillageName,
    participant.snapshotGroupName
  );

  const nextDob =
    params.birthDate !== undefined
      ? params.birthDate && /^\d{4}-\d{2}-\d{2}$/.test(params.birthDate.trim())
        ? params.birthDate.trim()
        : null
      : participant.snapshotBirthDate;
  const nextPlace =
    params.birthPlace !== undefined
      ? (params.birthPlace || "").trim() || null
      : participant.snapshotBirthPlace || null;

  const nextAge = calculateChronologicalAgeOrNull(nextDob);
  const compBio = computeBiodataCompleteness(nextDob, nextPlace);

  const oldSnapshot = {
    snapshotBirthDate: participant.snapshotBirthDate,
    snapshotBirthPlace: participant.snapshotBirthPlace || null,
    snapshotAge: participant.snapshotAge,
    biodataCompletenessStatus: participant.biodataCompletenessStatus,
  };

  participant.snapshotBirthDate = nextDob;
  participant.snapshotBirthPlace = nextPlace;
  participant.snapshotAge = nextAge;
  if (nextAge !== null) {
    participant.snapshotEducationLevel = deriveEducationLevelFromAge(nextAge);
    participant.snapshotCategory =
      nextAge < 13 ? "Caberawit" : nextAge <= 15 ? "Pra-Remaja" : "Remaja";
    participant.eligibilityStatus = "VERIFIED";
  } else {
    participant.snapshotEducationLevel = "BELUM_TERVERIFIKASI";
    participant.snapshotCategory = "Belum Terverifikasi";
    participant.eligibilityStatus = "PENDING";
  }
  participant.biodataCompletenessStatus = compBio.status;
  participant.eligibilityVerificationStatus =
    nextAge === null ? "PENDING_AGE_VERIFICATION" : "ELIGIBLE";

  // Sync underlying registration verification statuses cleanly
  for (const reg of store.registrations) {
    if (reg.participantId === participant.id) {
      const comp = store.competitions.find((c) => c.id === reg.competitionId);
      reg.biodataCompletenessStatus = compBio.status;
      if (comp) {
        reg.eligibilityVerificationStatus = evaluateCompetitionEligibilityStatus({
          age: participant.snapshotAge,
          educationLevel: participant.snapshotEducationLevel,
          gender: participant.snapshotGender,
          competition: comp,
        }).status;
      }
      reg.updatedAt = new Date().toISOString();
    }
  }

  saveFestivalStore(store);

  // Sync Master Jamaah date of birth if stored locally and valid
  try {
    const jStore = getJamaahStore();
    const jr = jStore.jamaah.find((j) => j.id === participant.generusId);
    if (jr && nextDob !== null) {
      jr.tanggalLahir = nextDob;
      jr.updatedAt = new Date().toISOString();
      jr.updatedBy = actor.username;
      saveJamaahStore(jStore);
    }
  } catch {
    // Non-fatal
  }

  recordFestivalAudit({
    actionCategory: "DATA_UPDATE",
    entityTable: "fg_participants",
    entityId: participant.id,
    actor,
    regionName: participant.snapshotRegionName,
    villageName: participant.snapshotVillageName,
    groupName: participant.snapshotGroupName,
    oldValues: oldSnapshot,
    newValues: {
      snapshotBirthDate: participant.snapshotBirthDate,
      snapshotBirthPlace: participant.snapshotBirthPlace,
      snapshotAge: participant.snapshotAge,
      biodataCompletenessStatus: participant.biodataCompletenessStatus,
    },
    description: `Pembaruan kelengkapan biodata peserta '${participant.snapshotFullName}' (${compBio.status}).`,
  });

  return participant;
}

/**
 * Removes or withdraws a registration safely.
 * Blocks removal if the registration is already locked inside an active draw session.
 */
export function removeFestivalRegistration(
  actor: CanonicalFestivalActor,
  registrationId: string,
  reason: string = "Dibatalkan oleh admin pengelola"
): FgRegistration {
  const store = getFestivalStore();
  const reg = store.registrations.find((r) => r.id === registrationId);
  if (!reg) {
    throw new Error(`Data registrasi '${registrationId}' tidak ditemukan.`);
  }

  assertFestivalOrgAccess(actor, reg.regionName, reg.villageName, reg.groupName);

  const lockedDraw = (store.drawSessions || []).find(
    (s) =>
      s.status !== "CANCELLED" &&
      s.status !== "DRAFT" &&
      s.status !== "READY" &&
      s.participantSnapshot.some((item) => item.registrationId === reg.id)
  );
  if (lockedDraw) {
    throw new Error(
      `PERUBAHAN DITOLAK: Peserta sudah terkunci dalam sesi pengundian '${lockedDraw.id}' (${lockedDraw.status}). Batalkan sesi pengundian terlebih dahulu melalui Superadmin.`
    );
  }

  return updateRegistrationStatus(actor, {
    registrationId,
    newStatus: "WITHDRAWN",
    rejectionReason: reason,
  });
}

export * from "./scoringAndArenaEngine";
export { resolveCanonicalFestivalActor };
export type { FestivalRole, CanonicalFestivalActor, FgTeam, FgCompetitionResult };
