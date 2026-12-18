// ============================================================================
// MODULE: FESTIVAL GENERUS v2.0 — CSPRNG DIGITAL RANDOM DRAW, LOCKING,
// PUBLICATION & COMPETITION QUEUE SYNCHRONIZATION ENGINE
// ============================================================================

import type {
  CompetitionRound,
  DrawEntityType,
  DrawScopeLevel,
  FestivalStoreState,
  FgArenaQueue,
  FgDrawEntry,
  FgDrawSession,
  FgDrawSnapshotItem,
} from "./types";
import {
  assertFestivalOrgAccess,
  CANONICAL_REGION_NAME,
  type CanonicalFestivalActor,
  canAccessFestivalOrg,
  canManageDrawSession,
  canPublishDrawResult,
  normalizeGroupCanonical,
  normalizeVillageCanonical,
} from "./festivalAuth";
import { getFestivalStore, recordFestivalAudit, saveFestivalStore } from "./festivalService";

// ----------------------------------------------------------------------------
// 1. PURE SYNCHRONOUS SHA-256 & CSPRNG CRYPTOGRAPHIC PRIMITIVES
//    (Zero Math.random(); guaranteed identical output in Browser + Node SSR)
// ----------------------------------------------------------------------------

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256HexSync(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const W = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      W[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }

  return Array.from(H)
    .map((val) => val.toString(16).padStart(8, "0"))
    .join("");
}

/**
 * Generates an unbiased cryptographically secure integer in [0, maxExclusive - 1]
 * using rejection sampling over WebCrypto / OS CSPRNG (NEVER Math.random()).
 */
export function csprngRandomInt(maxExclusive: number): number {
  if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
    throw new Error(`Invalid CSPRNG upper bound: ${maxExclusive}`);
  }
  if (maxExclusive === 1) return 0;

  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== "function") {
    throw new Error(
      "SECURITY ERROR: WebCrypto CSPRNG tidak tersedia pada runtime ini; pengundian dibatalkan."
    );
  }

  const maxUint32 = 0xffffffff;
  const limit = maxUint32 - ((maxUint32 + 1) % maxExclusive);
  const buf = new Uint32Array(1);

  while (true) {
    cryptoObj.getRandomValues(buf);
    if (buf[0] <= limit) {
      return buf[0] % maxExclusive;
    }
  }
}

/**
 * Cryptographically Secure Fisher-Yates Shuffle (in-place on copy).
 */
export function csprngFisherYatesShuffle<T>(items: readonly T[]): T[] {
  const arr = items.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = csprngRandomInt(i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export function computeCanonicalParticipantSnapshotHash(snapshot: FgDrawSnapshotItem[]): string {
  const normalized = snapshot
    .slice()
    .sort((a, b) => a.registrationId.localeCompare(b.registrationId))
    .map((item) => ({
      registrationId: item.registrationId,
      participantId: item.participantId,
      teamId: item.teamId,
      generusId: item.generusId,
      displayName: item.displayName,
      groupName: item.groupName,
      villageName: item.villageName,
    }));
  return sha256HexSync(JSON.stringify(normalized));
}

export function computeDrawResultHash(params: {
  sessionId: string;
  participantSnapshotHash: string;
  entries: Array<{ registrationId: string; drawSequenceNumber: number }>;
}): string {
  const ordered = params.entries
    .slice()
    .sort((a, b) => a.drawSequenceNumber - b.drawSequenceNumber)
    .map((e) => `${e.drawSequenceNumber}:${e.registrationId}`);
  return sha256HexSync(
    JSON.stringify({
      sessionId: params.sessionId,
      participantSnapshotHash: params.participantSnapshotHash,
      ordered,
    })
  );
}

// ----------------------------------------------------------------------------
// 2. PRE-DRAW VALIDATION & SESSION PREPARATION (DRAFT -> READY)
// ----------------------------------------------------------------------------

function resolveStageIdForRound(store: FestivalStoreState, roundLabel: CompetitionRound): string {
  const mapCode: Record<CompetitionRound, string> = {
    PRELIMINARY: "PENYISIHAN",
    SEMIFINAL: "SEMIFINAL",
    FINAL: "FINAL",
  };
  const stage = store.stages.find((s) => s.stageCode === mapCode[roundLabel]);
  return stage?.id || "stg-penyisihan";
}

function buildEligibleSnapshotForDraw(
  store: FestivalStoreState,
  params: {
    competitionId: string;
    drawScopeLevel: DrawScopeLevel;
    scopeVillageName: string;
    scopeGroupName: string;
  }
): {
  entityType: DrawEntityType;
  snapshot: FgDrawSnapshotItem[];
} {
  const comp = store.competitions.find((c) => c.id === params.competitionId);
  if (!comp) {
    throw new Error(`Kategori lomba '${params.competitionId}' tidak ditemukan.`);
  }

  const entityType: DrawEntityType = comp.competitionType === "INDIVIDUAL" ? "INDIVIDUAL" : "TEAM";
  const excludedStatuses = new Set(["WITHDRAWN", "REJECTED", "DISQUALIFIED"]);

  const candidateRegs = store.registrations.filter((r) => {
    if (r.competitionId !== comp.id) return false;
    if (excludedStatuses.has(r.status)) return false;
    if (
      r.eligibilityVerificationStatus === "PENDING_AGE_VERIFICATION" ||
      r.eligibilityVerificationStatus === "PENDING_REQUIREMENT_VERIFICATION" ||
      r.eligibilityVerificationStatus === "NOT_ELIGIBLE"
    ) {
      return false;
    }
    if (params.drawScopeLevel === "DESA" && params.scopeVillageName !== "Semua") {
      if (normalizeVillageCanonical(r.villageName) !== normalizeVillageCanonical(params.scopeVillageName)) {
        return false;
      }
    }
    if (params.drawScopeLevel === "KELOMPOK" && params.scopeGroupName !== "Semua") {
      if (normalizeGroupCanonical(r.groupName) !== normalizeGroupCanonical(params.scopeGroupName)) {
        return false;
      }
    }
    if (entityType === "INDIVIDUAL") return Boolean(r.participantId);
    return Boolean(r.teamId);
  });

  if (candidateRegs.length === 0) {
    const pendingAgeCount = store.registrations.filter(
      (r) =>
        r.competitionId === comp.id &&
        !excludedStatuses.has(r.status) &&
        (r.eligibilityVerificationStatus === "PENDING_AGE_VERIFICATION" ||
          r.eligibilityVerificationStatus === "PENDING_REQUIREMENT_VERIFICATION")
    ).length;
    if (pendingAgeCount > 0) {
      throw new Error(
        `Pre-Draw Validation Gagal: ${pendingAgeCount} peserta pada '${comp.name}' berstatus MENUNGGU VERIFIKASI USIA / SYARAT. Lengkapi tanggal lahir atau verifikasi syarat peserta terlebih dahulu sebelum pengundian.`
      );
    }
    throw new Error(
      `Pre-Draw Validation Gagal: Belum ada peserta/regu terdaftar & layak untuk '${comp.name}' pada cakupan '${params.drawScopeLevel}'.`
    );
  }

  // Prevent duplicate participant/team entities
  const seenEntities = new Set<string>();
  const rawItems: FgDrawSnapshotItem[] = [];

  for (const reg of candidateRegs) {
    if (entityType === "INDIVIDUAL") {
      const part = store.participants.find((p) => p.id === reg.participantId);
      if (!part) continue;
      if (seenEntities.has(part.generusId)) {
        throw new Error(
          `Pre-Draw Validation Gagal: Duplikasi peserta '${part.snapshotFullName}' terdeteksi pada '${comp.name}'.`
        );
      }
      seenEntities.add(part.generusId);
      rawItems.push({
        registrationId: reg.id,
        participantId: part.id,
        teamId: null,
        generusId: part.generusId,
        nis: part.snapshotNis,
        displayName: part.snapshotFullName,
        groupName: reg.groupName,
        villageName: reg.villageName,
        gender: part.snapshotGender,
        age: part.snapshotAge ?? undefined,
        initialOrder: rawItems.length + 1,
        registrationStatus: reg.status,
      });
    } else {
      const team = store.teams.find((t) => t.id === reg.teamId);
      if (!team) continue;
      if (seenEntities.has(team.id)) {
        throw new Error(
          `Pre-Draw Validation Gagal: Duplikasi tim '${team.teamName}' terdeteksi pada '${comp.name}'.`
        );
      }
      seenEntities.add(team.id);
      const memberNames = team.memberParticipantIds
        .map((pid) => store.participants.find((p) => p.id === pid)?.snapshotFullName || pid)
        .filter(Boolean);
      rawItems.push({
        registrationId: reg.id,
        participantId: null,
        teamId: team.id,
        generusId: null,
        nis: team.teamCode,
        displayName: team.teamName,
        groupName: reg.groupName,
        villageName: reg.villageName,
        gender: "Regu",
        teamMemberNames: memberNames,
        initialOrder: rawItems.length + 1,
        registrationStatus: reg.status,
      });
    }
  }

  // Deterministic canonical initial ordering by registrationId before CSPRNG draw
  const sorted = rawItems.sort((a, b) => a.registrationId.localeCompare(b.registrationId));
  sorted.forEach((item, idx) => {
    item.initialOrder = idx + 1;
  });

  return { entityType, snapshot: sorted };
}

export function createOrPrepareDrawSession(
  actor: CanonicalFestivalActor,
  params: {
    competitionId: string;
    roundLabel?: CompetitionRound;
    drawScopeLevel?: DrawScopeLevel;
    scopeVillageName?: string;
    scopeGroupName?: string;
    markReady?: boolean;
  }
): FgDrawSession {
  if (!canManageDrawSession(actor)) {
    throw new Error(
      `DENY: Peran '${actor.role}' tidak berwenang membuat atau menyiapkan sesi pengundian.`
    );
  }

  const drawScopeLevel: DrawScopeLevel = params.drawScopeLevel || "DAERAH";
  const scopeVillageName =
    drawScopeLevel === "DAERAH"
      ? "Semua"
      : normalizeVillageCanonical(params.scopeVillageName || actor.villageName || "Semua");
  const scopeGroupName =
    drawScopeLevel === "KELOMPOK"
      ? normalizeGroupCanonical(params.scopeGroupName || actor.groupName || "Semua")
      : "Semua";

  if (drawScopeLevel !== "DAERAH") {
    assertFestivalOrgAccess(
      actor,
      CANONICAL_REGION_NAME,
      scopeVillageName === "Semua" ? undefined : scopeVillageName,
      scopeGroupName === "Semua" ? undefined : scopeGroupName
    );
  }

  const store = getFestivalStore();
  store.drawSessions = store.drawSessions || [];
  store.drawEntries = store.drawEntries || [];

  const roundLabel: CompetitionRound = params.roundLabel || "PRELIMINARY";
  const stageId = resolveStageIdForRound(store, roundLabel);
  const comp = store.competitions.find((c) => c.id === params.competitionId);
  if (!comp) {
    throw new Error(`Kategori lomba '${params.competitionId}' tidak ditemukan.`);
  }

  const existingActive = store.drawSessions.find(
    (s) =>
      s.competitionId === comp.id &&
      s.roundLabel === roundLabel &&
      s.drawScopeLevel === drawScopeLevel &&
      s.scopeVillageName === scopeVillageName &&
      s.scopeGroupName === scopeGroupName &&
      s.status !== "CANCELLED"
  );
  if (existingActive) {
    throw new Error(
      `Sesi pengundian aktif sudah ada untuk '${comp.name}' (${roundLabel}, status: ${existingActive.status}). Batalkan sesi aktif oleh Superadmin jika ingin mengulang.`
    );
  }

  const { entityType, snapshot } = buildEligibleSnapshotForDraw(store, {
    competitionId: comp.id,
    drawScopeLevel,
    scopeVillageName,
    scopeGroupName,
  });

  const now = new Date().toISOString();
  const snapshotHash = computeCanonicalParticipantSnapshotHash(snapshot);
  const session: FgDrawSession = {
    id: `fg-draw-${Date.now()}-${csprngRandomInt(0xffffff).toString(36).padStart(4, "0")}`,
    eventId: comp.eventId,
    competitionId: comp.id,
    competitionCode: comp.code,
    competitionName: comp.name,
    stageId,
    roundLabel,
    drawScopeLevel,
    scopeVillageName,
    scopeGroupName,
    entityType,
    status: params.markReady === false ? "DRAFT" : "READY",
    participantSnapshot: snapshot,
    participantSnapshotHash: snapshotHash,
    resultHash: null,
    algorithm: "CSPRNG_FISHER_YATES_SHA256",
    totalParticipants: snapshot.length,
    createdBy: actor.username,
    createdAt: now,
    updatedAt: now,
  };

  store.drawSessions.unshift(session);
  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "DATA_CREATE",
    entityTable: "fg_draw_sessions",
    entityId: session.id,
    actor,
    regionName: CANONICAL_REGION_NAME,
    villageName: scopeVillageName,
    groupName: scopeGroupName,
    newValues: {
      competitionId: comp.id,
      roundLabel,
      entityType,
      totalParticipants: snapshot.length,
      participantSnapshotHash: snapshotHash,
      status: session.status,
    },
    description: `Persiapan sesi pengundian '${comp.name}' (${roundLabel}, ${snapshot.length} peserta, status ${session.status}).`,
  });

  return session;
}

// ----------------------------------------------------------------------------
// 3. LOCK PARTICIPANT LIST (READY -> LOCKED WITH FROZEN SHA-256 SNAPSHOT)
// ----------------------------------------------------------------------------

export function lockDrawParticipantList(
  actor: CanonicalFestivalActor,
  sessionId: string
): FgDrawSession {
  if (!canManageDrawSession(actor)) {
    throw new Error(
      `DENY: Peran '${actor.role}' tidak berwenang mengunci daftar peserta pengundian.`
    );
  }

  const store = getFestivalStore();
  store.drawSessions = store.drawSessions || [];
  const session = store.drawSessions.find((s) => s.id === sessionId);
  if (!session) {
    throw new Error(`Sesi pengundian '${sessionId}' tidak ditemukan.`);
  }
  if (!["DRAFT", "READY"].includes(session.status)) {
    throw new Error(
      `Kunci Peserta Ditolak: Status sesi saat ini '${session.status}' (hanya DRAFT atau READY yang dapat dikunci).`
    );
  }

  // Re-validate active participant list right at lock time and freeze snapshot
  const { snapshot } = buildEligibleSnapshotForDraw(store, {
    competitionId: session.competitionId,
    drawScopeLevel: session.drawScopeLevel,
    scopeVillageName: session.scopeVillageName,
    scopeGroupName: session.scopeGroupName,
  });

  const now = new Date().toISOString();
  const snapshotHash = computeCanonicalParticipantSnapshotHash(snapshot);

  session.participantSnapshot = snapshot;
  session.totalParticipants = snapshot.length;
  session.participantSnapshotHash = snapshotHash;
  session.status = "LOCKED";
  session.lockedBy = actor.username;
  session.lockedAt = now;
  session.updatedAt = now;

  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "DATA_UPDATE",
    entityTable: "fg_draw_sessions",
    entityId: session.id,
    actor,
    regionName: CANONICAL_REGION_NAME,
    villageName: session.scopeVillageName,
    groupName: session.scopeGroupName,
    newValues: {
      status: "LOCKED",
      lockedBy: actor.username,
      lockedAt: now,
      totalParticipants: snapshot.length,
      participantSnapshotHash: snapshotHash,
    },
    description: `Daftar peserta pengundian '${session.competitionName}' (${session.roundLabel}) DIKUNCI (${snapshot.length} peserta, SHA-256: ${snapshotHash.slice(0, 12)}...).`,
  });

  return session;
}

// ----------------------------------------------------------------------------
// 4. EXECUTE SERVER-AUTHORITATIVE CSPRNG DRAW (LOCKED -> DRAWING -> COMPLETED)
// ----------------------------------------------------------------------------

export function executeRandomDraw(
  actor: CanonicalFestivalActor,
  sessionId: string
): { session: FgDrawSession; entries: FgDrawEntry[] } {
  if (!canManageDrawSession(actor)) {
    throw new Error(
      `DENY: Peran '${actor.role}' tidak berwenang mengeksekusi pengundian acak.`
    );
  }

  const store = getFestivalStore();
  store.drawSessions = store.drawSessions || [];
  store.drawEntries = store.drawEntries || [];

  const session = store.drawSessions.find((s) => s.id === sessionId);
  if (!session) {
    throw new Error(`Sesi pengundian '${sessionId}' tidak ditemukan.`);
  }
  if (session.status !== "LOCKED") {
    throw new Error(
      `PENGUNDIAN DITOLAK: Daftar peserta wajib dikunci (LOCKED) sebelum pengundian dimulai. Status saat ini: '${session.status}'.`
    );
  }
  if (session.participantSnapshot.length === 0) {
    throw new Error("PENGUNDIAN DITOLAK: Snapshot peserta kosong.");
  }

  // Tamper-evidence verification before drawing
  const verifiedHash = computeCanonicalParticipantSnapshotHash(session.participantSnapshot);
  if (verifiedHash !== session.participantSnapshotHash) {
    throw new Error(
      "SECURITY ALERT: Hash integritas snapshot peserta tidak cocok sebelum pengundian! Sesi dibatalkan demi keamanan audit."
    );
  }

  // Guard against duplicate execution if entries already exist
  const existingEntries = store.drawEntries.filter((e) => e.drawSessionId === session.id);
  if (existingEntries.length > 0) {
    throw new Error(
      `PENGUNDIAN DITOLAK: Sesi '${session.id}' sudah memiliki hasil undian (${existingEntries.length} entri).`
    );
  }

  const roundPrefix: Record<CompetitionRound, string> = {
    PRELIMINARY: "P",
    SEMIFINAL: "SF",
    FINAL: "FN",
  };

  session.status = "DRAWING";
  session.updatedAt = new Date().toISOString();

  // Cryptographically Secure Fisher-Yates Permutation
  const shuffled = csprngFisherYatesShuffle(session.participantSnapshot);
  const now = new Date().toISOString();

  const entries: FgDrawEntry[] = shuffled.map((item, idx) => {
    const seqNum = idx + 1;
    const displayNumber = `${session.competitionCode}-${roundPrefix[session.roundLabel]}-${String(
      seqNum
    ).padStart(3, "0")}`;

    return {
      id: `fg-de-${session.id.slice(-8)}-${String(seqNum).padStart(3, "0")}`,
      drawSessionId: session.id,
      eventId: session.eventId,
      competitionId: session.competitionId,
      stageId: session.stageId,
      roundLabel: session.roundLabel,
      registrationId: item.registrationId,
      participantId: item.participantId,
      teamId: item.teamId,
      generusId: item.generusId,
      nis: item.nis,
      displayName: item.displayName,
      villageName: item.villageName,
      groupName: item.groupName,
      gender: item.gender,
      teamMemberNames: item.teamMemberNames,
      initialOrder: item.initialOrder,
      drawSequenceNumber: seqNum,
      displayNumber,
      drawnAt: now,
    };
  });

  const resultHash = computeDrawResultHash({
    sessionId: session.id,
    participantSnapshotHash: session.participantSnapshotHash,
    entries: entries.map((e) => ({
      registrationId: e.registrationId,
      drawSequenceNumber: e.drawSequenceNumber,
    })),
  });

  store.drawEntries.push(...entries);
  session.status = "COMPLETED";
  session.resultHash = resultHash;
  session.drawnBy = actor.username;
  session.drawnAt = now;
  session.updatedAt = now;

  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "DATA_UPDATE",
    entityTable: "fg_draw_sessions",
    entityId: session.id,
    actor,
    regionName: CANONICAL_REGION_NAME,
    villageName: session.scopeVillageName,
    groupName: session.scopeGroupName,
    newValues: {
      status: "COMPLETED",
      algorithm: session.algorithm,
      totalEntries: entries.length,
      participantSnapshotHash: session.participantSnapshotHash,
      resultHash,
    },
    description: `Eksekusi pengundian CSPRNG selesai untuk '${session.competitionName}' (${session.roundLabel}, ${entries.length} urutan tampil). Status: COMPLETED (Menunggu Publikasi Superadmin).`,
  });

  return { session, entries };
}

// ----------------------------------------------------------------------------
// 5. OFFICIAL PUBLICATION & QUEUE SYNCHRONIZATION (COMPLETED -> PUBLISHED)
//    Strictly Superadmin-only! Separate from Save/Execute.
// ----------------------------------------------------------------------------

export function publishDrawResults(
  actor: CanonicalFestivalActor,
  sessionId: string
): { session: FgDrawSession; syncedQueueCount: number } {
  if (!canPublishDrawResult(actor)) {
    throw new Error(
      `DENY: Publikasi resmi hasil pengundian HANYA dapat dilakukan oleh Superadmin (peran Anda: '${actor.role}').`
    );
  }

  const store = getFestivalStore();
  store.drawSessions = store.drawSessions || [];
  store.drawEntries = store.drawEntries || [];

  const session = store.drawSessions.find((s) => s.id === sessionId);
  if (!session) {
    throw new Error(`Sesi pengundian '${sessionId}' tidak ditemukan.`);
  }
  if (session.status !== "COMPLETED") {
    throw new Error(
      `PUBLIKASI DITOLAK: Hanya sesi berstatus 'COMPLETED' yang dapat dipublikasikan secara resmi (status saat ini: '${session.status}').`
    );
  }

  const entries = store.drawEntries
    .filter((e) => e.drawSessionId === session.id)
    .sort((a, b) => a.drawSequenceNumber - b.drawSequenceNumber);
  if (entries.length === 0) {
    throw new Error("PUBLIKASI DITOLAK: Tidak ditemukan entri urutan hasil pengundian.");
  }

  // Re-verify integrity hash before publishing
  const expectedResultHash = computeDrawResultHash({
    sessionId: session.id,
    participantSnapshotHash: session.participantSnapshotHash,
    entries,
  });
  if (expectedResultHash !== session.resultHash) {
    throw new Error(
      "SECURITY ALERT: Hash hasil undian gagal verifikasi saat publikasi!"
    );
  }

  const comp = store.competitions.find((c) => c.id === session.competitionId);
  const arenaId = comp?.arenaId || "arn-01";
  const defaultDuration = (comp?.timerDurationMinutes || 10) * 60;
  const now = new Date().toISOString();

  // Synchronize authoritative competition order cleanly into registrations & fg_arena_queues
  let syncedQueueCount = 0;
  for (const entry of entries) {
    const reg = store.registrations.find((r) => r.id === entry.registrationId);
    if (reg) {
      reg.turnOrder = entry.drawSequenceNumber;
      reg.displayNumber = entry.displayNumber;
      reg.updatedAt = now;
    }

    const existingQueue = store.arenaQueues.find(
      (q) =>
        q.registrationId === entry.registrationId &&
        q.competitionId === session.competitionId &&
        (q.roundLabel || "PRELIMINARY") === session.roundLabel
    );

    if (existingQueue) {
      existingQueue.queueNumber = entry.drawSequenceNumber;
      existingQueue.displayNumber = entry.displayNumber;
      existingQueue.drawSessionId = session.id;
      existingQueue.roundLabel = session.roundLabel;
      existingQueue.entryType = session.entityType;
      existingQueue.teamMemberNames = entry.teamMemberNames;
      existingQueue.updatedBy = actor.username;
      existingQueue.updatedAt = now;
    } else {
      const qItem: FgArenaQueue = {
        id: `aq-${session.id.slice(-8)}-${String(entry.drawSequenceNumber).padStart(3, "0")}`,
        eventId: session.eventId,
        arenaId,
        competitionId: session.competitionId,
        registrationId: entry.registrationId,
        drawSessionId: session.id,
        roundLabel: session.roundLabel,
        entryType: session.entityType,
        teamMemberNames: entry.teamMemberNames,
        displayNumber: entry.displayNumber,
        entryName: entry.displayName,
        groupName: entry.groupName,
        villageName: entry.villageName,
        queueNumber: entry.drawSequenceNumber,
        callStatus: "WAITING",
        attendanceStatus: reg?.checkinStatus || "PENDING",
        timerDurationSeconds: defaultDuration,
        elapsedSeconds: 0,
        isOvertime: false,
        updatedBy: actor.username,
        updatedAt: now,
      };
      store.arenaQueues.push(qItem);
    }
    syncedQueueCount += 1;
  }

  session.status = "PUBLISHED";
  session.publishedBy = actor.username;
  session.publishedAt = now;
  session.queueSyncedAt = now;
  session.updatedAt = now;

  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "RESULT_PUBLISH",
    entityTable: "fg_draw_sessions",
    entityId: session.id,
    actor,
    regionName: CANONICAL_REGION_NAME,
    villageName: session.scopeVillageName,
    groupName: session.scopeGroupName,
    newValues: {
      status: "PUBLISHED",
      publishedBy: actor.username,
      publishedAt: now,
      syncedQueueCount,
      resultHash: session.resultHash,
    },
    description: `Publikasi resmi hasil pengundian '${session.competitionName}' (${session.roundLabel}) disahkan oleh ${actor.username}. ${syncedQueueCount} nomor urut disinkronkan ke Jadwal & Antrean Juri.`,
  });

  return { session, syncedQueueCount };
}

// ----------------------------------------------------------------------------
// 6. CANCELLATION & RE-DRAW WORKFLOW (PRESERVES FULL AUDIT HISTORY)
// ----------------------------------------------------------------------------

export function cancelDrawSession(
  actor: CanonicalFestivalActor,
  params: { sessionId: string; reason: string }
): { cancelledSession: FgDrawSession; historicalEntriesCount: number } {
  if (!canPublishDrawResult(actor)) {
    throw new Error(
      `DENY: Hanya Superadmin yang berwenang membatalkan atau mengulang sesi pengundian.`
    );
  }
  const cleanReason = (params.reason || "").trim();
  if (cleanReason.length < 5) {
    throw new Error("Pembatalan / pengulangan undian wajib menyertakan alasan minimal 5 karakter.");
  }

  const store = getFestivalStore();
  store.drawSessions = store.drawSessions || [];
  store.drawEntries = store.drawEntries || [];

  const session = store.drawSessions.find((s) => s.id === params.sessionId);
  if (!session) {
    throw new Error(`Sesi pengundian '${params.sessionId}' tidak ditemukan.`);
  }
  if (session.status === "CANCELLED") {
    throw new Error("Sesi pengundian ini sudah berstatus CANCELLED.");
  }

  const prevStatus = session.status;
  const now = new Date().toISOString();
  session.status = "CANCELLED";
  session.cancelledBy = actor.username;
  session.cancelledAt = now;
  session.cancellationReason = cleanReason;
  session.updatedAt = now;

  // Remove any unstarted queue items generated exclusively by this cancelled session
  store.arenaQueues = store.arenaQueues.filter(
    (q) => !(q.drawSessionId === session.id && q.callStatus === "WAITING")
  );

  const historicalEntriesCount = store.drawEntries.filter(
    (e) => e.drawSessionId === session.id
  ).length;

  saveFestivalStore(store);

  recordFestivalAudit({
    actionCategory: "DATA_UPDATE",
    entityTable: "fg_draw_sessions",
    entityId: session.id,
    actor,
    regionName: CANONICAL_REGION_NAME,
    villageName: session.scopeVillageName,
    groupName: session.scopeGroupName,
    oldValues: { status: prevStatus },
    newValues: { status: "CANCELLED", cancellationReason: cleanReason, historicalEntriesCount },
    description: `Pembatalan sesi pengundian '${session.competitionName}' (${session.roundLabel}) dari ${prevStatus} -> CANCELLED oleh ${actor.username}. Riwayat ${historicalEntriesCount} entri tetap tersimpan. Alasan: ${cleanReason}`,
  });

  return { cancelledSession: session, historicalEntriesCount };
}

// ----------------------------------------------------------------------------
// 7. QUERIES FOR DRAW RESULTS & COMPETITION QUEUE ORDER
// ----------------------------------------------------------------------------

export function getDrawSessionsView(
  actor: CanonicalFestivalActor,
  options?: {
    competitionId?: string;
    roundLabel?: CompetitionRound;
    includeCancelled?: boolean;
    onlyPublished?: boolean;
  }
): Array<{ session: FgDrawSession; entries: FgDrawEntry[] }> {
  const store = getFestivalStore();
  const sessions = (store.drawSessions || []).filter((s) => {
    if (!options?.includeCancelled && s.status === "CANCELLED") return false;
    if (options?.onlyPublished && s.status !== "PUBLISHED") return false;
    if (options?.competitionId && s.competitionId !== options.competitionId) return false;
    if (options?.roundLabel && s.roundLabel !== options.roundLabel) return false;

    // Non-global roles only see COMPLETED/PUBLISHED/DRAWING/LOCKED or their own org scope
    if (!canManageDrawSession(actor)) {
      if (s.status === "DRAFT") return false;
      if (s.drawScopeLevel !== "DAERAH") {
        return canAccessFestivalOrg(
          actor,
          CANONICAL_REGION_NAME,
          s.scopeVillageName === "Semua" ? undefined : s.scopeVillageName,
          s.scopeGroupName === "Semua" ? undefined : s.scopeGroupName
        ).allowed;
      }
    }
    return true;
  });

  return sessions.map((session) => ({
    session,
    entries: (store.drawEntries || [])
      .filter((e) => e.drawSessionId === session.id)
      .sort((a, b) => a.drawSequenceNumber - b.drawSequenceNumber),
  }));
}

export function getOfficialCompetitionQueue(
  actor: CanonicalFestivalActor,
  options?: {
    competitionId?: string;
    roundLabel?: CompetitionRound;
  }
): {
  queues: FgArenaQueue[];
  publishedDrawSession: FgDrawSession | null;
  currentPerformer: FgArenaQueue | null;
  nextUpPerformer: FgArenaQueue | null;
} {
  const store = getFestivalStore();
  const roundLabel = options?.roundLabel || "PRELIMINARY";

  const publishedSession =
    (store.drawSessions || []).find(
      (s) =>
        s.status === "PUBLISHED" &&
        (!options?.competitionId || s.competitionId === options.competitionId) &&
        s.roundLabel === roundLabel
    ) || null;

  const queues = store.arenaQueues
    .filter((q) => {
      if (options?.competitionId && q.competitionId !== options.competitionId) return false;
      if (options?.roundLabel && (q.roundLabel || "PRELIMINARY") !== options.roundLabel) {
        return false;
      }
      if (actor.role === "Admin Desa" || actor.role === "Admin Kelompok" || actor.role === "Pendamping") {
        // Admin Desa / Kelompok can monitor all official published competition order read-only,
        // or filtered if requested by component. Return full ordered schedule for coordination visibility.
        return true;
      }
      return true;
    })
    .slice()
    .sort((a, b) => a.queueNumber - b.queueNumber);

  const currentPerformer =
    queues.find((q) => q.callStatus === "PERFORMING") ||
    queues.find((q) => q.callStatus === "READY" || q.callStatus === "CALLED") ||
    null;

  const nextUpPerformer =
    queues.find((q) => q.callStatus === "WAITING") || null;

  return {
    queues,
    publishedDrawSession: publishedSession,
    currentPerformer,
    nextUpPerformer,
  };
}
