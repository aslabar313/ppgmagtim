// ============================================================================
// DATABASE KK & MODUL DANA PPG BULANAN (SUKARELA) SERVICE ENGINE
// Enforces:
//   * Only Admin Kelompok can mutate KK structure in their own kelompok.
//   * Single active KK per individual (anti-dual-membership guard).
//   * Suggestion engine never auto-merges by name/address similarity.
//   * Dana PPG Periods managed strictly by Super Admin & `admin_dana_ppg`.
//   * Zero compulsory nominal, zero debt/tunggakan, zero Rp0 fake receipts.
// ============================================================================

import { getJakartaTodayIso } from "../jamaah/ageAndPeriod";
import { getJamaahStore } from "../jamaah/jamaahService";
import type { JamaahRecord } from "../jamaah/types";
import type {
  DanaPpgKunjunganRecord,
  DanaPpgPeriod,
  DanaPpgTransactionRecord,
  DanaPpgVisitStatus,
  FinanceAuditLogRecord,
  HouseholdEnriched,
  HouseholdHistoryRecord,
  HouseholdMemberRecord,
  HouseholdMemberRelation,
  HouseholdRecord,
  HouseholdSuggestion,
  PendanaanActorContext,
  PendanaanIntegratedStore,
  SiarAllocationRecord,
} from "./types";

function nowIso(): string {
  return new Date().toISOString();
}

function makeUid(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function canOperateKelompokBasic(actor: PendanaanActorContext, kelompokId: string): boolean {
  if (actor.isReadOnly || actor.isDaerahTreasurer || actor.isDanaPpgAdmin) return false;
  if (actor.isSuperAdmin) return true;
  if (actor.isKelompokAdmin || actor.isMtOperator) {
    return Boolean(actor.kelompokId && actor.kelompokId === kelompokId);
  }
  return false;
}

function canViewKelompokBasic(
  actor: PendanaanActorContext,
  kelompokId: string,
  desaId?: string
): boolean {
  if (
    actor.isGlobalAdmin ||
    actor.isDaerahTreasurer ||
    actor.isDanaPpgAdmin ||
    actor.role.toLowerCase() === "viewer"
  ) {
    return true;
  }
  if (actor.isDesaAdmin) {
    if (actor.desaId && desaId) return actor.desaId === desaId;
    if (actor.desaId) {
      const klp = getJamaahStore().kelompoks.find((k) => k.id === kelompokId);
      return Boolean(klp && klp.desaId === actor.desaId);
    }
    return false;
  }
  if (actor.isKelompokAdmin || actor.isMtOperator) {
    return Boolean(actor.kelompokId && actor.kelompokId === kelompokId);
  }
  return false;
}

function appendAudit(
  store: PendanaanIntegratedStore,
  entry: Omit<FinanceAuditLogRecord, "id" | "createdAt">
): void {
  store.auditLogs = [
    {
      ...entry,
      id: makeUid("aud"),
      createdAt: nowIso(),
    },
    ...store.auditLogs,
  ].slice(0, 1000);
}

function appendHouseholdHistory(
  store: PendanaanIntegratedStore,
  entry: Omit<HouseholdHistoryRecord, "id" | "createdAt">
): void {
  store.householdHistory = [
    {
      ...entry,
      id: makeUid("hhhist"),
      createdAt: nowIso(),
    },
    ...store.householdHistory,
  ];
}

// ============================================================================
// HOUSEHOLD (KK) LOOKUPS & ENRICHMENT
// ============================================================================

export function getActiveHouseholdForGenerus(
  store: PendanaanIntegratedStore,
  generusId?: string | null
): HouseholdRecord | null {
  if (!generusId) return null;
  const activeMembership = store.householdMembers.find(
    (m) => m.generusId === generusId && m.isActive
  );
  if (!activeMembership) return null;
  return (
    store.households.find(
      (h) => h.id === activeMembership.householdId && h.status === "AKTIF"
    ) || null
  );
}

export function resolveHouseholdSummary(
  store: PendanaanIntegratedStore,
  householdId: string
): HouseholdEnriched | null {
  const hh = store.households.find((h) => h.id === householdId);
  if (!hh) return null;

  const jStore = getJamaahStore();
  const jamaahMap = new Map(jStore.jamaah.map((g) => [g.id, g]));
  const activeMembers = store.householdMembers.filter(
    (m) => m.householdId === hh.id && m.isActive
  );

  const memberIds = activeMembers.map((m) => m.generusId);
  const memberNames = activeMembers.map(
    (m) => jamaahMap.get(m.generusId)?.namaLengkap || m.generusId
  );

  const headLive = hh.kepalaKeluargaId
    ? jamaahMap.get(hh.kepalaKeluargaId)?.namaLengkap || hh.namaKepalaDisplay
    : hh.namaKepalaDisplay || memberNames[0] || hh.kodeKk;

  return {
    ...hh,
    namaKepalaLive: headLive,
    memberIds,
    memberNames,
    memberCount: activeMembers.length,
  };
}

export function getScopedHouseholds(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  filter: { desaId?: string; kelompokId?: string; search?: string; includeInactive?: boolean } = {}
): HouseholdEnriched[] {
  const q = (filter.search || "").trim().toLowerCase();
  const out: HouseholdEnriched[] = [];

  for (const hh of store.households) {
    if (!filter.includeInactive && hh.status !== "AKTIF") continue;
    if (!canViewKelompokBasic(actor, hh.kelompokId, hh.desaId)) continue;
    if (filter.desaId && filter.desaId !== "ALL" && hh.desaId !== filter.desaId) continue;
    if (filter.kelompokId && filter.kelompokId !== "ALL" && hh.kelompokId !== filter.kelompokId) {
      continue;
    }

    const enriched = resolveHouseholdSummary(store, hh.id);
    if (!enriched) continue;

    if (q) {
      const hay = `${enriched.kodeKk} ${enriched.namaKepalaLive} ${enriched.memberNames.join(" ")} ${enriched.alamat}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }

    out.push(enriched);
  }

  return out.sort((a, b) => a.namaKepalaLive.localeCompare(b.namaKepalaLive, "id"));
}

/**
 * Generates non-automatic KK grouping suggestions for ungrouped jamaah in a kelompok.
 * Strictly advisory: Admin Kelompok MUST review and explicitly confirm creation.
 */
export function generateHouseholdSuggestions(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  kelompokId: string
): HouseholdSuggestion[] {
  if (!canViewKelompokBasic(actor, kelompokId)) return [];

  const jStore = getJamaahStore();
  const activeGroupedIds = new Set(
    store.householdMembers.filter((m) => m.isActive).map((m) => m.generusId)
  );

  const ungrouped = jStore.jamaah.filter(
    (g) =>
      g.kelompokId === kelompokId &&
      !g.isMerged &&
      !g.isDeleted &&
      g.statusJamaah === "Aktif" &&
      !activeGroupedIds.has(g.id)
  );

  const byParentKey = new Map<string, JamaahRecord[]>();
  for (const g of ungrouped) {
    const parentNorm = (g.namaOrangTua || "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!parentNorm || parentNorm.length < 3) continue;
    const arr = byParentKey.get(parentNorm) || [];
    arr.push(g);
    byParentKey.set(parentNorm, arr);
  }

  const suggestions: HouseholdSuggestion[] = [];
  for (const [parentKey, members] of byParentKey.entries()) {
    if (members.length < 2) continue;
    const sorted = [...members].sort((a, b) => (a.tanggalLahir || "9999").localeCompare(b.tanggalLahir || "9999"));
    const head = sorted[0];
    suggestions.push({
      suggestionKey: `sug-${kelompokId}-${parentKey.replace(/\s+/g, "-")}`,
      kelompokId,
      suggestedHeadGenerusId: head.id,
      suggestedHeadName: head.namaLengkap,
      reason: `Kesamaan nama orang tua/wali ("${head.namaOrangTua}") — perlu konfirmasi Admin Kelompok`,
      candidateGenerusIds: sorted.map((m) => m.id),
      candidateNames: sorted.map((m) => m.namaLengkap),
    });
  }

  return suggestions;
}

// ============================================================================
// DATABASE KK MUTATIONS (STRICTLY ADMIN KELOMPOK WITHIN OWN KELOMPOK)
// ============================================================================

function assertCanMutateKk(actor: PendanaanActorContext, kelompokId: string): void {
  // Prompt 3D: Only Admin Kelompok can manage KK structure in their own kelompok.
  // Admin Desa, Admin Daerah, Admin Dana PPG, Bendahara Daerah, MT, Viewer are strictly blocked.
  if (!actor.canManageKk || !canOperateKelompokBasic(actor, kelompokId)) {
    throw new Error(
      "FORBIDDEN_KK_MUTATION: Hanya Admin Kelompok yang berwenang mengelola struktur Kartu Keluarga (KK) dalam kelompoknya."
    );
  }
}

export function createHouseholdInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  input: {
    id?: string;
    kelompokId: string;
    kepalaKeluargaId: string;
    alamat?: string;
    catatan?: string;
    members?: Array<{ generusId: string; hubungan?: HouseholdMemberRelation }>;
    reason?: string;
  }
): HouseholdEnriched {
  assertCanMutateKk(actor, input.kelompokId);

  const jStore = getJamaahStore();
  const klp = jStore.kelompoks.find((k) => k.id === input.kelompokId);
  if (!klp) {
    throw new Error("KELOMPOK_NOT_FOUND: Kelompok tidak ditemukan.");
  }

  const head = jStore.jamaah.find(
    (g) => g.id === input.kepalaKeluargaId && !g.isMerged && !g.isDeleted
  );
  if (!head) {
    throw new Error("HEAD_NOT_FOUND: Identitas Kepala Keluarga tidak ditemukan di Database Jamaah.");
  }
  if (head.kelompokId !== input.kelompokId) {
    throw new Error("CROSS_GROUP_MEMBER: Kepala Keluarga tidak terdaftar pada kelompok ini.");
  }

  const requestedMembers = new Map<string, HouseholdMemberRelation>();
  requestedMembers.set(head.id, "Kepala Keluarga");
  for (const m of input.members || []) {
    if (m.generusId && !requestedMembers.has(m.generusId)) {
      requestedMembers.set(m.generusId, m.hubungan || "Anggota");
    }
  }

  // Validate single active KK per individual + kelompok membership
  for (const gId of requestedMembers.keys()) {
    const g = jStore.jamaah.find((item) => item.id === gId && !item.isMerged && !item.isDeleted);
    if (!g) {
      throw new Error(`JAMAAH_NOT_FOUND: Anggota ${gId} tidak ditemukan.`);
    }
    if (g.kelompokId !== input.kelompokId) {
      throw new Error(`CROSS_GROUP_MEMBER: ${g.namaLengkap} terdaftar di kelompok lain.`);
    }
    const existingActive = getActiveHouseholdForGenerus(store, gId);
    if (existingActive) {
      throw new Error(
        `DUPLICATE_ACTIVE_KK: ${g.namaLengkap} sudah terdaftar aktif pada KK ${existingActive.kodeKk} (${existingActive.namaKepalaDisplay}). Satu individu tidak boleh aktif di dua KK sekaligus.`
      );
    }
  }

  const ts = nowIso();
  const hhId = input.id || makeUid("hh");
  const seq = String(store.households.length + 1).padStart(4, "0");
  const kodeKk = `KK-${(klp.kode || klp.id).toUpperCase()}-${seq}`;

  const hh: HouseholdRecord = {
    id: hhId,
    kodeKk,
    kelompokId: input.kelompokId,
    desaId: klp.desaId,
    kepalaKeluargaId: head.id,
    namaKepalaDisplay: head.namaLengkap,
    alamat: (input.alamat ?? head.alamat ?? "").trim(),
    catatan: (input.catatan || "").trim(),
    status: "AKTIF",
    createdBy: actor.username,
    updatedBy: actor.username,
    createdAt: ts,
    updatedAt: ts,
  };

  store.households = [hh, ...store.households];

  const newMembers: HouseholdMemberRecord[] = [];
  for (const [gId, hubungan] of requestedMembers.entries()) {
    newMembers.push({
      id: makeUid("hhm"),
      householdId: hh.id,
      generusId: gId,
      hubungan,
      isActive: true,
      joinedAt: ts,
      leftAt: null,
      createdBy: actor.username,
      updatedAt: ts,
    });
  }
  store.householdMembers = [...newMembers, ...store.householdMembers];

  appendHouseholdHistory(store, {
    householdId: hh.id,
    actionType: "CREATE_KK",
    generusId: head.id,
    newHeadId: head.id,
    reason: (input.reason || `Pembentukan KK baru (${newMembers.length} anggota)`).trim(),
    actorUsername: actor.username,
    actorRole: actor.role,
  });

  appendAudit(store, {
    entityType: "HOUSEHOLD",
    entityId: hh.id,
    action: "CREATE_HOUSEHOLD",
    actorUsername: actor.username,
    actorRole: actor.role,
    kelompokId: hh.kelompokId,
    desaId: hh.desaId,
    reason: input.reason || "Pembentukan KK baru",
    afterSnapshot: { household: hh, memberCount: newMembers.length },
  });

  return resolveHouseholdSummary(store, hh.id)!;
}

export function addMemberToHouseholdInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  input: {
    householdId: string;
    generusId: string;
    hubungan?: HouseholdMemberRelation;
    reason?: string;
  }
): HouseholdEnriched {
  const hh = store.households.find((h) => h.id === input.householdId && h.status === "AKTIF");
  if (!hh) {
    throw new Error("HOUSEHOLD_NOT_FOUND: KK tidak ditemukan atau tidak aktif.");
  }
  assertCanMutateKk(actor, hh.kelompokId);

  const jStore = getJamaahStore();
  const g = jStore.jamaah.find(
    (item) => item.id === input.generusId && !item.isMerged && !item.isDeleted
  );
  if (!g) {
    throw new Error("JAMAAH_NOT_FOUND: Anggota tidak ditemukan pada Database Jamaah.");
  }
  if (g.kelompokId !== hh.kelompokId) {
    throw new Error("CROSS_GROUP_MEMBER: Jamaah berada di kelompok berbeda.");
  }

  const existingActive = getActiveHouseholdForGenerus(store, g.id);
  if (existingActive) {
    throw new Error(
      `DUPLICATE_ACTIVE_KK: ${g.namaLengkap} masih terdaftar aktif di KK ${existingActive.kodeKk}. Gunakan fitur pindah KK jika ingin memindahkan.`
    );
  }

  const ts = nowIso();
  const rec: HouseholdMemberRecord = {
    id: makeUid("hhm"),
    householdId: hh.id,
    generusId: g.id,
    hubungan: input.hubungan || "Anggota",
    isActive: true,
    joinedAt: ts,
    leftAt: null,
    createdBy: actor.username,
    updatedAt: ts,
  };
  store.householdMembers = [rec, ...store.householdMembers];

  appendHouseholdHistory(store, {
    householdId: hh.id,
    actionType: "ADD_MEMBER",
    generusId: g.id,
    reason: (input.reason || `Menambahkan ${g.namaLengkap} sebagai ${rec.hubungan}`).trim(),
    actorUsername: actor.username,
    actorRole: actor.role,
  });

  appendAudit(store, {
    entityType: "HOUSEHOLD",
    entityId: hh.id,
    action: "ADD_HOUSEHOLD_MEMBER",
    actorUsername: actor.username,
    actorRole: actor.role,
    kelompokId: hh.kelompokId,
    desaId: hh.desaId,
    reason: input.reason || `Tambah anggota ${g.namaLengkap}`,
    afterSnapshot: rec,
  });

  return resolveHouseholdSummary(store, hh.id)!;
}

export function moveOrRemoveHouseholdMemberInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  input: {
    sourceHouseholdId: string;
    targetHouseholdId?: string | null;
    generusId: string;
    hubunganDiTarget?: HouseholdMemberRelation;
    reason: string;
  }
): { source: HouseholdEnriched; target?: HouseholdEnriched | null } {
  const sourceHh = store.households.find((h) => h.id === input.sourceHouseholdId);
  if (!sourceHh) throw new Error("HOUSEHOLD_NOT_FOUND: KK asal tidak ditemukan.");
  assertCanMutateKk(actor, sourceHh.kelompokId);

  const cleanReason = (input.reason || "").trim();
  if (cleanReason.length < 3) {
    throw new Error("REASON_REQUIRED: Alasan perubahan anggota KK wajib diisi (minimal 3 karakter).");
  }

  const activeIdx = store.householdMembers.findIndex(
    (m) =>
      m.householdId === sourceHh.id &&
      m.generusId === input.generusId &&
      m.isActive
  );
  if (activeIdx < 0) {
    throw new Error("MEMBER_NOT_IN_HOUSEHOLD: Anggota aktif tidak ditemukan di KK asal.");
  }

  const ts = nowIso();
  store.householdMembers[activeIdx] = {
    ...store.householdMembers[activeIdx],
    isActive: false,
    leftAt: ts,
    updatedAt: ts,
  };

  let targetSummary: HouseholdEnriched | null = null;
  if (input.targetHouseholdId) {
    const targetHh = store.households.find(
      (h) => h.id === input.targetHouseholdId && h.status === "AKTIF"
    );
    if (!targetHh) throw new Error("TARGET_HOUSEHOLD_NOT_FOUND: KK tujuan tidak ditemukan.");
    assertCanMutateKk(actor, targetHh.kelompokId);

    const movedMember: HouseholdMemberRecord = {
      id: makeUid("hhm"),
      householdId: targetHh.id,
      generusId: input.generusId,
      hubungan: input.hubunganDiTarget || "Anggota",
      isActive: true,
      joinedAt: ts,
      leftAt: null,
      createdBy: actor.username,
      updatedAt: ts,
    };
    store.householdMembers = [movedMember, ...store.householdMembers];

    appendHouseholdHistory(store, {
      householdId: sourceHh.id,
      actionType: "MOVE_MEMBER",
      generusId: input.generusId,
      previousHouseholdId: sourceHh.id,
      newHouseholdId: targetHh.id,
      reason: cleanReason,
      actorUsername: actor.username,
      actorRole: actor.role,
    });
    targetSummary = resolveHouseholdSummary(store, targetHh.id);
  } else {
    appendHouseholdHistory(store, {
      householdId: sourceHh.id,
      actionType: "REMOVE_MEMBER",
      generusId: input.generusId,
      previousHouseholdId: sourceHh.id,
      reason: cleanReason,
      actorUsername: actor.username,
      actorRole: actor.role,
    });
  }

  appendAudit(store, {
    entityType: "HOUSEHOLD",
    entityId: sourceHh.id,
    action: input.targetHouseholdId ? "MOVE_HOUSEHOLD_MEMBER" : "REMOVE_HOUSEHOLD_MEMBER",
    actorUsername: actor.username,
    actorRole: actor.role,
    kelompokId: sourceHh.kelompokId,
    desaId: sourceHh.desaId,
    reason: cleanReason,
    afterSnapshot: {
      generusId: input.generusId,
      targetHouseholdId: input.targetHouseholdId || null,
    },
  });

  return {
    source: resolveHouseholdSummary(store, sourceHh.id)!,
    target: targetSummary,
  };
}

export function changeHouseholdHeadInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  input: {
    householdId: string;
    newHeadGenerusId: string;
    reason: string;
  }
): HouseholdEnriched {
  const idx = store.households.findIndex((h) => h.id === input.householdId);
  if (idx < 0) throw new Error("HOUSEHOLD_NOT_FOUND: KK tidak ditemukan.");
  const hh = store.households[idx];
  assertCanMutateKk(actor, hh.kelompokId);

  const cleanReason = (input.reason || "").trim();
  if (cleanReason.length < 3) {
    throw new Error("REASON_REQUIRED: Alasan perubahan Kepala Keluarga wajib diisi.");
  }

  const jStore = getJamaahStore();
  const newHead = jStore.jamaah.find(
    (g) => g.id === input.newHeadGenerusId && !g.isMerged && !g.isDeleted
  );
  if (!newHead) throw new Error("HEAD_NOT_FOUND: Anggota calon Kepala Keluarga tidak ditemukan.");
  if (newHead.kelompokId !== hh.kelompokId) {
    throw new Error("CROSS_GROUP_MEMBER: Calon Kepala Keluarga berasal dari kelompok lain.");
  }

  const activeOther = getActiveHouseholdForGenerus(store, newHead.id);
  if (activeOther && activeOther.id !== hh.id) {
    throw new Error(
      `DUPLICATE_ACTIVE_KK: ${newHead.namaLengkap} masih aktif di KK ${activeOther.kodeKk}. Pindahkan terlebih dahulu.`
    );
  }

  const ts = nowIso();
  const isAlreadyMember = store.householdMembers.some(
    (m) => m.householdId === hh.id && m.generusId === newHead.id && m.isActive
  );
  if (!isAlreadyMember) {
    store.householdMembers = [
      {
        id: makeUid("hhm"),
        householdId: hh.id,
        generusId: newHead.id,
        hubungan: "Kepala Keluarga",
        isActive: true,
        joinedAt: ts,
        leftAt: null,
        createdBy: actor.username,
        updatedAt: ts,
      },
      ...store.householdMembers,
    ];
  } else {
    store.householdMembers = store.householdMembers.map((m) =>
      m.householdId === hh.id && m.generusId === newHead.id && m.isActive
        ? { ...m, hubungan: "Kepala Keluarga", updatedAt: ts }
        : m.householdId === hh.id && m.generusId === hh.kepalaKeluargaId && m.isActive
        ? { ...m, hubungan: "Anggota", updatedAt: ts }
        : m
    );
  }

  const prevHeadId = hh.kepalaKeluargaId || null;
  store.households[idx] = {
    ...hh,
    kepalaKeluargaId: newHead.id,
    namaKepalaDisplay: newHead.namaLengkap,
    updatedBy: actor.username,
    updatedAt: ts,
  };

  // household_id remains invariant -> zero historical transactions lost!
  appendHouseholdHistory(store, {
    householdId: hh.id,
    actionType: "CHANGE_HEAD",
    generusId: newHead.id,
    previousHeadId: prevHeadId,
    newHeadId: newHead.id,
    reason: cleanReason,
    actorUsername: actor.username,
    actorRole: actor.role,
  });

  appendAudit(store, {
    entityType: "HOUSEHOLD",
    entityId: hh.id,
    action: "CHANGE_HOUSEHOLD_HEAD",
    actorUsername: actor.username,
    actorRole: actor.role,
    kelompokId: hh.kelompokId,
    desaId: hh.desaId,
    reason: cleanReason,
    beforeSnapshot: { kepalaKeluargaId: prevHeadId, namaKepalaDisplay: hh.namaKepalaDisplay },
    afterSnapshot: { kepalaKeluargaId: newHead.id, namaKepalaDisplay: newHead.namaLengkap },
  });

  return resolveHouseholdSummary(store, hh.id)!;
}

// ============================================================================
// LEGACY INDIVIDUAL-TO-KK MIGRATION (CONSERVATIVE, ZERO DUPLICATION)
// ============================================================================

export function migrateLegacyIndividualSiarToKkInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext
): {
  migratedCount: number;
  flaggedReviewCount: number;
  allocationsBackfilled: number;
} {
  if (!actor.isSuperAdmin && !actor.isKelompokAdmin) {
    throw new Error("FORBIDDEN: Hanya Admin Kelompok atau Super Admin yang dapat menjalankan pemetaan migrasi KK.");
  }

  let migratedCount = 0;
  let flaggedReviewCount = 0;
  let allocationsBackfilled = 0;
  const ts = nowIso();

  store.siarTransactions = store.siarTransactions.map((tx) => {
    if (!canOperateKelompokBasic(actor, tx.kelompokId) && !actor.isSuperAdmin) {
      return tx;
    }
    if (tx.householdId) return tx;

    const hh = getActiveHouseholdForGenerus(store, tx.generusId);
    if (hh && hh.kelompokId === tx.kelompokId) {
      migratedCount += 1;
      appendHouseholdHistory(store, {
        householdId: hh.id,
        actionType: "MIGRATE_LEGACY",
        generusId: tx.generusId || null,
        reason: `Pemetaan transaksi legacy ${tx.id} ke KK ${hh.kodeKk}`,
        actorUsername: actor.username,
        actorRole: actor.role,
      });
      return {
        ...tx,
        householdId: hh.id,
        isKkMigrated: true,
        migrationNeedsReview: false,
        updatedBy: actor.username,
        updatedAt: ts,
      };
    }

    flaggedReviewCount += 1;
    return {
      ...tx,
      migrationNeedsReview: true,
      updatedAt: ts,
    };
  });

  // Backfill missing allocation records cleanly 1:1 (never duplicating receipts)
  const existingReceiptAllocSet = new Set(store.siarAllocations.map((a) => a.receiptId));
  const newAllocations: SiarAllocationRecord[] = [];
  for (const tx of store.siarTransactions) {
    if (!existingReceiptAllocSet.has(tx.id) && tx.periodeId) {
      newAllocations.push({
        id: `alloc-mig-${tx.id}`,
        receiptId: tx.id,
        householdId: tx.householdId || null,
        kelompokId: tx.kelompokId,
        desaId: tx.desaId,
        periodeId: tx.periodeId,
        nominalAlokasi: tx.nominal,
        catatan: tx.keterangan || "Alokasi migrasi 1:1",
        createdBy: tx.createdBy,
        createdAt: tx.createdAt,
      });
      allocationsBackfilled += 1;
    }
  }
  if (newAllocations.length > 0) {
    store.siarAllocations = [...newAllocations, ...store.siarAllocations];
  }

  return { migratedCount, flaggedReviewCount, allocationsBackfilled };
}

// ============================================================================
// MODUL DANA PPG BULANAN (VOLUNTARY, PERIOD/DEADLINE, KK VISITS & RECEIPTS)
// ============================================================================

export function upsertDanaPpgPeriodInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  input: {
    id?: string;
    namaPeriode: string;
    bulan: number;
    tahun: number;
    tanggalMulai: string;
    deadline: string;
    status?: "AKTIF" | "DITUTUP";
    keterangan?: string;
  }
): DanaPpgPeriod {
  if (!actor.canManageDanaPpgPeriods) {
    throw new Error(
      "FORBIDDEN_DANA_PPG_PERIOD: Hanya Superadmin atau Admin Dana PPG yang berwenang mengatur periode dan batas pengumpulan Dana PPG."
    );
  }
  if (!Number.isInteger(input.bulan) || input.bulan < 1 || input.bulan > 12) {
    throw new Error("INVALID_MONTH: Bulan periode harus antara 1 dan 12.");
  }
  if (!Number.isInteger(input.tahun) || input.tahun < 2024 || input.tahun > 2100) {
    throw new Error("INVALID_YEAR: Tahun periode tidak valid.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.tanggalMulai) || !/^\d{4}-\d{2}-\d{2}$/.test(input.deadline)) {
    throw new Error("INVALID_DATE: Tanggal mulai dan batas pengumpulan wajib format YYYY-MM-DD.");
  }

  const ts = nowIso();
  const bulanPad = String(input.bulan).padStart(2, "0");
  const periodId = input.id || `dppg-per-${input.tahun}-${bulanPad}`;
  const kodePeriode = `DPPG-${input.tahun}-${bulanPad}`;
  const idx = store.danaPpgPeriods.findIndex((p) => p.id === periodId);
  const prev = idx >= 0 ? { ...store.danaPpgPeriods[idx] } : null;

  const period: DanaPpgPeriod = {
    id: periodId,
    kodePeriode,
    namaPeriode: (input.namaPeriode || `Dana PPG Bulan ${bulanPad}/${input.tahun}`).trim(),
    bulan: input.bulan,
    tahun: input.tahun,
    tanggalMulai: input.tanggalMulai,
    deadline: input.deadline,
    status: input.status || "AKTIF",
    keterangan: (input.keterangan || "Batas administrasi pengumpulan sukarela (bukan tagihan)").trim(),
    createdBy: prev ? prev.createdBy : actor.username,
    updatedBy: actor.username,
    createdAt: prev ? prev.createdAt : ts,
    updatedAt: ts,
  };

  if (idx >= 0) {
    store.danaPpgPeriods[idx] = period;
  } else {
    store.danaPpgPeriods = [period, ...store.danaPpgPeriods];
  }

  appendAudit(store, {
    entityType: "DANA_PPG_PERIOD",
    entityId: period.id,
    action: prev ? "UPDATE_DANA_PPG_PERIOD" : "CREATE_DANA_PPG_PERIOD",
    actorUsername: actor.username,
    actorRole: actor.role,
    reason: period.namaPeriode,
    beforeSnapshot: prev,
    afterSnapshot: period,
  });

  return period;
}

export function upsertDanaPpgKunjunganInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  input: {
    danaPeriodeId: string;
    householdId: string;
    statusKunjungan: DanaPpgVisitStatus;
    tanggalKunjungan?: string;
    catatan?: string;
  }
): DanaPpgKunjunganRecord {
  if (!actor.canRecordDanaPpg) {
    throw new Error("FORBIDDEN: Peran Anda tidak berwenang mencatat kunjungan Dana PPG.");
  }
  const hh = store.households.find((h) => h.id === input.householdId && h.status === "AKTIF");
  if (!hh) throw new Error("HOUSEHOLD_NOT_FOUND: KK tidak ditemukan atau tidak aktif.");
  if (!canOperateKelompokBasic(actor, hh.kelompokId)) {
    throw new Error("FORBIDDEN: KK ini berada di luar kelompok kewenangan Anda.");
  }
  const period = store.danaPpgPeriods.find((p) => p.id === input.danaPeriodeId);
  if (!period) throw new Error("DANA_PERIOD_NOT_FOUND: Periode Dana PPG tidak ditemukan.");

  const idx = store.danaPpgKunjungan.findIndex(
    (k) => k.danaPeriodeId === period.id && k.householdId === hh.id
  );
  const prev = idx >= 0 ? { ...store.danaPpgKunjungan[idx] } : null;
  const ts = nowIso();
  const tgl =
    input.tanggalKunjungan && /^\d{4}-\d{2}-\d{2}$/.test(input.tanggalKunjungan)
      ? input.tanggalKunjungan
      : getJakartaTodayIso();

  const rec: DanaPpgKunjunganRecord = {
    id: prev ? prev.id : `dppgk-${period.id}-${hh.id}`,
    danaPeriodeId: period.id,
    householdId: hh.id,
    kelompokId: hh.kelompokId,
    desaId: hh.desaId,
    mtUsername: actor.username,
    statusKunjungan: input.statusKunjungan,
    tanggalKunjungan: tgl,
    catatan: (input.catatan || "").trim(),
    updatedBy: actor.username,
    updatedAt: ts,
  };

  if (idx >= 0) store.danaPpgKunjungan[idx] = rec;
  else store.danaPpgKunjungan = [rec, ...store.danaPpgKunjungan];

  // Note: Visiting with `DIKUNJUNGI_TIDAK_MEMBERI` strictly NEVER creates a Rp0 or debt transaction!
  appendAudit(store, {
    entityType: "DANA_PPG_KUNJUNGAN",
    entityId: rec.id,
    action: prev ? "UPDATE_DANA_PPG_VISIT" : "CREATE_DANA_PPG_VISIT",
    actorUsername: actor.username,
    actorRole: actor.role,
    kelompokId: hh.kelompokId,
    desaId: hh.desaId,
    reason: rec.catatan || rec.statusKunjungan,
    beforeSnapshot: prev,
    afterSnapshot: rec,
  });

  return rec;
}

export function recordDanaPpgReceiptInStore(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  input: {
    danaPeriodeId: string;
    householdId: string;
    nominal: number;
    tanggalTransaksi?: string;
    keterangan?: string;
    idempotencyKey?: string;
  }
): { transaction: DanaPpgTransactionRecord; deduplicated: boolean } {
  if (!actor.canRecordDanaPpg) {
    throw new Error("FORBIDDEN: Peran Anda tidak berwenang mencatat penerimaan Dana PPG.");
  }
  const nominal = Math.round(Number(input.nominal || 0));
  if (!Number.isFinite(nominal) || nominal <= 0) {
    throw new Error(
      "INVALID_NOMINAL: Transaksi Dana PPG wajib lebih dari Rp 0. Jika KK tidak memberi sodakoh, catat melalui Status Kunjungan tanpa nominal."
    );
  }

  const period = store.danaPpgPeriods.find((p) => p.id === input.danaPeriodeId);
  if (!period) throw new Error("DANA_PERIOD_NOT_FOUND: Periode Dana PPG belum tersedia.");
  if (period.status === "DITUTUP") {
    throw new Error(
      `DANA_PERIOD_CLOSED: Periode ${period.namaPeriode} sudah ditutup oleh Admin Dana PPG/Superadmin.`
    );
  }

  const hh = store.households.find((h) => h.id === input.householdId && h.status === "AKTIF");
  if (!hh) throw new Error("HOUSEHOLD_NOT_FOUND: KK tidak ditemukan.");
  if (!canOperateKelompokBasic(actor, hh.kelompokId)) {
    throw new Error("FORBIDDEN: KK ini berada di luar kelompok kewenangan Anda.");
  }

  const idempotencyKey = (
    input.idempotencyKey ||
    `dppg-${period.id}-${hh.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  ).trim();

  const existing = store.danaPpgTransactions.find(
    (tx) => tx.idempotencyKey === idempotencyKey
  );
  if (existing) {
    return { transaction: existing, deduplicated: true };
  }

  const ts = nowIso();
  const tgl =
    input.tanggalTransaksi && /^\d{4}-\d{2}-\d{2}$/.test(input.tanggalTransaksi)
      ? input.tanggalTransaksi
      : getJakartaTodayIso();

  const tx: DanaPpgTransactionRecord = {
    id: makeUid("dppgtx"),
    idempotencyKey,
    danaPeriodeId: period.id,
    householdId: hh.id,
    kelompokId: hh.kelompokId,
    desaId: hh.desaId,
    mtUsername: actor.username,
    mtDisplayName: actor.username,
    nominal,
    tanggalTransaksi: tgl,
    waktuTransaksi: ts,
    keterangan: (input.keterangan || "").trim(),
    depositStatus: "TERKUMPUL_MT",
    setoranId: null,
    statusRecord: "ACTIVE",
    createdBy: actor.username,
    updatedBy: actor.username,
    createdAt: ts,
    updatedAt: ts,
  };

  store.danaPpgTransactions = [tx, ...store.danaPpgTransactions];

  upsertDanaPpgKunjunganInStore(store, actor, {
    danaPeriodeId: period.id,
    householdId: hh.id,
    statusKunjungan: "DIKUNJUNGI_MEMBERI",
    tanggalKunjungan: tgl,
    catatan: tx.keterangan,
  });

  appendAudit(store, {
    entityType: "DANA_PPG_TX",
    entityId: tx.id,
    action: "CREATE_DANA_PPG_RECEIPT",
    actorUsername: actor.username,
    actorRole: actor.role,
    kelompokId: tx.kelompokId,
    desaId: tx.desaId,
    reason: tx.keterangan || `Sodakoh sukarela KK ${hh.kodeKk}`,
    afterSnapshot: tx,
  });

  return { transaction: tx, deduplicated: false };
}
