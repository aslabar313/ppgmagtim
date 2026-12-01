// ============================================================================
// SERVER API ROUTE: /api/presensi-sync
// Server-Side RBAC Verification, Zod Validation, Anti-Duplication & Supabase Sync
// Never exposes service_role_key to frontend.
// ============================================================================

import { createFileRoute } from "@tanstack/react-router";
import { type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { resolveAuthenticatedRequestUser } from "@/lib/serverAuth";
import {
  getJamaahStore,
  normalizeDesaNameStr,
  normalizeGroupName,
} from "@/lib/jamaah/jamaahService";
import {
  createOrUpdateEvent,
  getPresensiStore,
  mergeRemotePresensiStore,
  reviewApprovalRequest,
  savePresensiStore,
} from "@/lib/presensi/presensiService";
import {
  canActorAccessDesa,
  canActorAccessEvent,
  canActorAccessKelompok,
  canActorManageEvent,
  canActorOperateEventAttendance,
  isDaerahLevelActor,
  resolvePresensiActor,
  type PresensiActor,
} from "@/lib/presensi/rbac";
import {
  ensureEventExistsInSupabase,
  ensureGenerusExistsInSupabase,
  getServerSupabaseClient,
  hydrateJamaahStoreFromSupabase,
  mapStatusToDbStatus,
  mapStatusToLegacy4ValueDbStatus,
} from "@/lib/presensi/serverSupabaseHydrator";
import { normalizeEventStatus, type AttendanceEvent, type PresensiUnifiedStore } from "@/lib/presensi/types";

const transactionSchema = z.object({
  id: z.string().min(1),
  eventId: z.string().min(1),
  participantId: z.string().min(1),
  participantName: z.string().min(1),
  kelompokIdAtTime: z.string(),
  namaKelompokAtTime: z.string().min(1),
  desaIdAtTime: z.string(),
  namaDesaAtTime: z.string(),
  tanggal: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  statusKehadiran: z.enum(["HADIR", "TERLAMBAT", "IZIN", "SAKIT", "ALPA", "BELUM_ADA_KETERANGAN"]),
  attendanceMethod: z.enum(["MANUAL", "RFID", "FACE_RECOGNITION"]),
  transactionTime: z.string().min(1),
  waktuTap: z.string().optional(),
  isTerlambat: z.boolean(),
  menitTerlambat: z.number().int().min(0),
  petugasUserId: z.string().optional(),
  deviceId: z.string().optional(),
  validationMetadata: z.record(z.unknown()).optional(),
  idempotencyKey: z.string().min(1),
  keterangan: z.string(),
});

const correctionSchema = z.object({
  id: z.string().min(1),
  attendanceId: z.string().min(1),
  eventId: z.string().min(1),
  participantId: z.string().min(1),
  participantName: z.string().min(1),
  oldStatus: z.enum(["HADIR", "TERLAMBAT", "IZIN", "SAKIT", "ALPA", "BELUM_ADA_KETERANGAN"]),
  newStatus: z.enum(["HADIR", "TERLAMBAT", "IZIN", "SAKIT", "ALPA", "BELUM_ADA_KETERANGAN"]),
  oldKeterangan: z.string(),
  newKeterangan: z.string(),
  reason: z.string().min(3),
  changedBy: z.string().min(1),
  changedByRole: z.string().min(1),
  changedAt: z.string().min(1),
});

const syncPayloadSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("UPSERT_ATTENDANCE"),
    username: z.string().optional(),
    transaction: transactionSchema,
  }),
  z.object({
    action: z.literal("SYNC_BATCH"),
    username: z.string().optional(),
    transactions: z.array(transactionSchema).min(1).max(200),
  }),
  z.object({
    action: z.literal("SYNC_CORRECTION"),
    username: z.string().optional(),
    correction: correctionSchema,
    transaction: transactionSchema.optional(),
  }),
  z.object({
    action: z.literal("SAVE_EVENT"),
    username: z.string().optional(),
    eventInput: z.object({
      id: z.string().optional(),
      namaKegiatan: z.string().optional(),
      activityTypeId: z.string().min(1),
      deskripsi: z.string().optional(),
      tanggal: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      waktuMulai: z.string().min(1),
      waktuSelesai: z.string().min(1),
      toleransiMenit: z.number().int().min(0).optional(),
      lokasi: z.string().min(1),
      cakupan: z.enum(["DAERAH", "DESA", "KELOMPOK"]),
      desaName: z.string().optional(),
      kelompokName: z.string().optional(),
      penyelenggara: z.string().optional(),
      penanggungJawab: z.string().optional(),
      petugasUsernames: z.array(z.string()).optional(),
      sasaranKategori: z.array(z.string()),
      targetParticipantIds: z.array(z.string()).optional(),
      methodPreset: z.enum([
        "MANUAL_ONLY",
        "RFID_ONLY",
        "FACE_ONLY",
        "MANUAL_RFID",
        "MANUAL_FACE",
        "RFID_FACE",
        "ALL_METHODS",
      ]),
      allowedDeviceIds: z.array(z.string()).optional(),
      status: z.enum(["DRAFT", "READY", "ACTIVE", "COMPLETED", "CANCELLED", "SCHEDULED", "OPEN", "IN_PROGRESS"]).optional(),
      faceRecognitionApproved: z.boolean().optional(),
      alasanPermohonan: z.string().optional(),
    }),
  }),
  z.object({
    action: z.literal("REVIEW_APPROVAL"),
    username: z.string().optional(),
    requestId: z.string().min(1),
    decision: z.enum(["APPROVED", "REJECTED"]),
    catatanAdmin: z.string().optional(),
  }),
  z.object({
    action: z.literal("SYNC_STATE"),
    username: z.string().optional(),
    store: z.object({
      activityTypes: z.array(z.any()).optional(),
      events: z.array(z.any()).optional(),
      approvalRequests: z.array(z.any()).optional(),
      transactions: z.array(z.any()).optional(),
      corrections: z.array(z.any()).optional(),
      devices: z.array(z.any()).optional(),
      rfidCards: z.array(z.any()).optional(),
      rfidScanLogs: z.array(z.any()).optional(),
      auditLogs: z.array(z.any()).optional(),
      biometricPrivacy: z.array(z.any()).optional(),
      config: z.any().optional(),
    }),
  }),
]);

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function authenticateActor(request: Request): PresensiActor {
  const details = resolveAuthenticatedRequestUser(request);
  if (!details) {
    throw new Error("UNAUTHORIZED: Sesi login tidak valid atau belum login.");
  }
  return resolvePresensiActor(details.username, details.role, details.scope);
}

function resolveParticipantWilayah(
  participantId: string,
  fallbackKelompok?: string,
  fallbackDesa?: string,
): { found: boolean; kelompokName: string; desaName: string; kelompokId: string; desaId: string } {
  const jamaahStore = getJamaahStore();
  const participant = jamaahStore.jamaah.find((j) => j.id === participantId);
  if (!participant) {
    return {
      found: false,
      kelompokName: fallbackKelompok || "",
      desaName: fallbackDesa || "",
      kelompokId: "",
      desaId: "",
    };
  }
  const klp = jamaahStore.kelompoks.find((k) => k.id === participant.kelompokId);
  const desa = klp ? jamaahStore.desas.find((d) => d.id === klp.desaId) : undefined;
  return {
    found: true,
    kelompokName: klp?.namaKelompok || fallbackKelompok || "",
    desaName: desa?.nama || fallbackDesa || "",
    kelompokId: klp?.id || participant.kelompokId,
    desaId: desa?.id || "",
  };
}

function resolveValidWilayahIds(row: z.infer<typeof transactionSchema>): {
  kelompokId: string;
  desaId: string;
} {
  const jamaahStore = getJamaahStore();
  const normKlp = normalizeGroupName(row.namaKelompokAtTime).toLowerCase();
  const matchedKlp =
    jamaahStore.kelompoks.find((k) => k.id === row.kelompokIdAtTime) ||
    jamaahStore.kelompoks.find((k) => k.namaKelompok.toLowerCase() === normKlp);
  const normDesa = normalizeDesaNameStr(row.namaDesaAtTime).toLowerCase();
  const matchedDesa =
    (matchedKlp ? jamaahStore.desas.find((d) => d.id === matchedKlp.desaId) : undefined) ||
    jamaahStore.desas.find((d) => d.id === row.desaIdAtTime) ||
    jamaahStore.desas.find((d) => d.nama.toLowerCase() === normDesa);

  return {
    kelompokId: matchedKlp?.id || row.kelompokIdAtTime || jamaahStore.kelompoks[0]?.id || "klp-1",
    desaId: matchedDesa?.id || row.desaIdAtTime || jamaahStore.desas[0]?.id || "desa-selatan",
  };
}

async function loadPresensiStateFromSupabase(
  db: SupabaseClient | null,
): Promise<{ synced: boolean; warning?: string }> {
  if (!db) {
    return { synced: false, warning: "SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi di server." };
  }
  try {
    // Prefer presensi_state_store (post-migration), fall back to jamaah_state_store key "presensi_main_state"
    const primary = await db
      .from("presensi_state_store")
      .select("payload")
      .eq("key", "presensi_main_state")
      .maybeSingle();

    if (!primary.error && primary.data?.payload && typeof primary.data.payload === "object") {
      mergeRemotePresensiStore(primary.data.payload as Partial<PresensiUnifiedStore>);
      return { synced: true };
    }

    const fallback = await db
      .from("jamaah_state_store")
      .select("payload")
      .eq("key", "presensi_main_state")
      .maybeSingle();

    if (!fallback.error && fallback.data?.payload && typeof fallback.data.payload === "object") {
      mergeRemotePresensiStore(fallback.data.payload as Partial<PresensiUnifiedStore>);
      return { synced: true };
    }
    return { synced: !fallback.error, warning: fallback.error?.message };
  } catch (err) {
    return {
      synced: false,
      warning: err instanceof Error ? err.message : "Gagal memuat snapshot presensi.",
    };
  }
}

async function persistPresensiStateToSupabase(
  db: SupabaseClient | null,
  store: PresensiUnifiedStore,
  actor: PresensiActor,
): Promise<{ synced: boolean; warning?: string }> {
  if (!db) {
    return { synced: false, warning: "SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi di server." };
  }
  const rowPayload = {
    key: "presensi_main_state",
    payload: store,
    updated_by: actor.username,
    updated_role: actor.rawRole,
    updated_at: new Date().toISOString(),
  };
  try {
    const primary = await db.from("presensi_state_store").upsert(rowPayload, { onConflict: "key" });
    if (!primary.error) {
      return { synced: true };
    }
    const fallback = await db.from("jamaah_state_store").upsert(rowPayload, { onConflict: "key" });
    if (!fallback.error) {
      return { synced: true };
    }
    return { synced: false, warning: fallback.error.message };
  } catch (err) {
    return {
      synced: false,
      warning: err instanceof Error ? err.message : "Gagal menyimpan snapshot presensi.",
    };
  }
}

function buildScopedPresensiData(
  actor: PresensiActor,
  store: PresensiUnifiedStore,
): Partial<PresensiUnifiedStore> {
  const scopedEvents = store.events.filter((evt) => canActorAccessEvent(actor, evt));
  const scopedTransactions = store.transactions.filter((tx) =>
    canActorAccessKelompok(actor, tx.namaKelompokAtTime, tx.namaDesaAtTime),
  );
  const txIdSet = new Set(scopedTransactions.map((t) => t.id));
  const scopedCorrections = store.corrections.filter((c) => txIdSet.has(c.attendanceId));
  const jamaahById = new Map(getJamaahStore().jamaah.map((j) => [j.id, j]));
  const klpById = new Map(getJamaahStore().kelompoks.map((k) => [k.id, k.namaKelompok]));
  const scopedCards = store.rfidCards.filter((card) => {
    if (isDaerahLevelActor(actor)) return true;
    const j = jamaahById.get(card.generusId);
    const klpName = j ? klpById.get(j.kelompokId) || "" : "";
    return klpName ? canActorAccessKelompok(actor, klpName) : false;
  });
  const scopedBiometrics = store.biometricPrivacy.filter((b) => {
    if (isDaerahLevelActor(actor)) return true;
    const j = jamaahById.get(b.generusId);
    const klpName = j ? klpById.get(j.kelompokId) || "" : "";
    return klpName ? canActorAccessKelompok(actor, klpName) : false;
  });

  const scopedApprovals = (store.approvalRequests || []).filter((req) => {
    if (isDaerahLevelActor(actor)) return true;
    if (actor.roleLevel === "ADMIN_DESA") return canActorAccessDesa(actor, req.desaName);
    if (actor.roleLevel === "ADMIN_KELOMPOK") return canActorAccessKelompok(actor, req.kelompokName, req.desaName);
    return req.adminPengaju === actor.username;
  });
  const scopedDevices = store.devices.filter((d) => {
    if (isDaerahLevelActor(actor)) return true;
    if (d.cakupan === "DAERAH") return true;
    if (d.cakupan === "DESA") return canActorAccessDesa(actor, d.desaName);
    return canActorAccessKelompok(actor, d.kelompokName, d.desaName);
  });
  const scopedRfidScanLogs = store.rfidScanLogs
    .filter((l) => {
      if (isDaerahLevelActor(actor)) return true;
      if (!l.generusId) return false;
      const j = jamaahById.get(l.generusId);
      const klpName = j ? klpById.get(j.kelompokId) || "" : "";
      return klpName ? canActorAccessKelompok(actor, klpName) : false;
    })
    .slice(0, 150);

  return {
    activityTypes: store.activityTypes,
    events: scopedEvents,
    approvalRequests: scopedApprovals,
    transactions: scopedTransactions,
    corrections: scopedCorrections,
    devices: scopedDevices,
    rfidCards: scopedCards,
    rfidScanLogs: scopedRfidScanLogs,
    auditLogs: actor.permissions.canViewAuditTrail ? store.auditLogs.slice(0, 200) : [],
    biometricPrivacy: scopedBiometrics,
    config: store.config,
    lastSyncedAt: store.lastSyncedAt,
  };
}

export const Route = createFileRoute("/api/presensi-sync")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const db = getServerSupabaseClient();
        let actor: PresensiActor;
        try {
          actor = authenticateActor(request);
        } catch (authErr) {
          return jsonResponse(
            { success: false, error: authErr instanceof Error ? authErr.message : "Unauthorized" },
            401,
          );
        }

        await hydrateJamaahStoreFromSupabase(db);
        const dbSync = await loadPresensiStateFromSupabase(db);
        const store = getPresensiStore();
        return jsonResponse({
          success: true,
          status: "active",
          supabaseConfigured: Boolean(db),
          dbSync,
          data: buildScopedPresensiData(actor, store),
        });
      },
      POST: async ({ request }) => {
        try {
          const rawBody = await request.json().catch(() => null);
          const parsed = syncPayloadSchema.safeParse(rawBody);
          if (!parsed.success) {
            return jsonResponse(
              {
                success: false,
                error: "Payload presensi tidak valid.",
                issues: parsed.error.issues,
              },
              400,
            );
          }

          let actor: PresensiActor;
          try {
            actor = authenticateActor(request);
          } catch (authErr) {
            return jsonResponse(
              {
                success: false,
                error: authErr instanceof Error ? authErr.message : "Unauthorized",
              },
              401,
            );
          }

          const db = getServerSupabaseClient();
          await hydrateJamaahStoreFromSupabase(db);
          await loadPresensiStateFromSupabase(db);

          if (parsed.data.action === "SAVE_EVENT") {
            const res = createOrUpdateEvent(actor, parsed.data.eventInput);
            if (!res.ok || !res.data) {
              return jsonResponse({ success: false, error: res.error || "Forbidden" }, 403);
            }
            if (db) {
              await ensureEventExistsInSupabase(db, res.data);
              if (res.approvalRequest) {
                await db.from("kegiatan_permohonan").upsert({
                  id: res.approvalRequest.id,
                  kegiatan_id: res.approvalRequest.eventId || null,
                  activity_type_id: res.approvalRequest.activityTypeId,
                  nama_kegiatan: res.approvalRequest.namaKegiatan,
                  tingkat_organisasi: res.approvalRequest.tingkatOrganisasi,
                  desa_id: res.approvalRequest.desaId || null,
                  desa_name: res.approvalRequest.desaName || null,
                  kelompok_id: res.approvalRequest.kelompokId || null,
                  kelompok_name: res.approvalRequest.kelompokName || null,
                  tanggal_kegiatan: res.approvalRequest.tanggalKegiatan,
                  admin_pengaju: res.approvalRequest.adminPengaju,
                  role_pengaju: res.approvalRequest.rolePengaju,
                  alasan_permohonan: res.approvalRequest.alasanPermohonan,
                  jenis_akses: res.approvalRequest.jenisAkses,
                  status: res.approvalRequest.status,
                  catatan_admin: res.approvalRequest.catatanAdmin,
                  created_at: res.approvalRequest.createdAt,
                  updated_at: res.approvalRequest.updatedAt,
                }, { onConflict: "id" });
              }
            }
            const stateSync = await persistPresensiStateToSupabase(db, getPresensiStore(), actor);
            return jsonResponse({
              success: true,
              dbSynced: stateSync.synced,
              data: res.data,
              approvalRequest: res.approvalRequest,
            });
          }

          if (parsed.data.action === "REVIEW_APPROVAL") {
            const res = reviewApprovalRequest(
              actor,
              parsed.data.requestId,
              parsed.data.decision,
              parsed.data.catatanAdmin,
            );
            if (!res.ok || !res.data) {
              return jsonResponse({ success: false, error: res.error || "Forbidden" }, 403);
            }
            if (db) {
              await db.from("kegiatan_permohonan").upsert({
                id: res.data.id,
                kegiatan_id: res.data.eventId || null,
                activity_type_id: res.data.activityTypeId,
                nama_kegiatan: res.data.namaKegiatan,
                tingkat_organisasi: res.data.tingkatOrganisasi,
                desa_id: res.data.desaId || null,
                desa_name: res.data.desaName || null,
                kelompok_id: res.data.kelompokId || null,
                kelompok_name: res.data.kelompokName || null,
                tanggal_kegiatan: res.data.tanggalKegiatan,
                admin_pengaju: res.data.adminPengaju,
                role_pengaju: res.data.rolePengaju,
                alasan_permohonan: res.data.alasanPermohonan,
                jenis_akses: res.data.jenisAkses,
                status: res.data.status,
                catatan_admin: res.data.catatanAdmin,
                reviewed_by: res.data.reviewedBy || null,
                reviewed_at: res.data.reviewedAt || null,
                updated_at: res.data.updatedAt,
              }, { onConflict: "id" });
              if (res.data.eventId) {
                const evt = getPresensiStore().events.find((e) => e.id === res.data?.eventId);
                if (evt) await ensureEventExistsInSupabase(db, evt);
              }
            }
            const stateSync = await persistPresensiStateToSupabase(db, getPresensiStore(), actor);
            return jsonResponse({ success: true, dbSynced: stateSync.synced, data: res.data });
          }

          if (parsed.data.action === "SYNC_STATE") {
            const canMutateAny =
              actor.permissions.canOperateAttendance ||
              actor.permissions.canManageEvents ||
              actor.permissions.canManageRfidCards ||
              actor.permissions.canManageDevices ||
              actor.permissions.canManageMasterActivities ||
              actor.permissions.canManageFaceConfig;
            if (!canMutateAny) {
              return jsonResponse(
                { success: false, error: "FORBIDDEN: Peran Viewer hanya memiliki akses baca." },
                403,
              );
            }

            const incoming = parsed.data.store as Partial<PresensiUnifiedStore>;
            const currentCatalogMap = new Map(getPresensiStore().activityTypes.map((a) => [a.id, a]));
            const incomingEventsValidated = Array.isArray(incoming.events)
              ? incoming.events.filter((e: AttendanceEvent) => {
                  if (!canActorManageEvent(actor, e)) return false;
                  const cat = currentCatalogMap.get(e.activityTypeId);
                  if (cat && cat.tingkatOrganisasi !== e.cakupan) return false;
                  return true;
                })
              : undefined;

            const isParticipantInActorScope = (generusId?: string): boolean => {
              if (isDaerahLevelActor(actor)) return true;
              if (!generusId) return false;
              const w = resolveParticipantWilayah(generusId);
              return w.found && canActorAccessKelompok(actor, w.kelompokName, w.desaName);
            };

            const filteredIncoming: Partial<PresensiUnifiedStore> = {
              activityTypes: actor.permissions.canManageMasterActivities
                ? incoming.activityTypes
                : undefined,
              events: incomingEventsValidated,
              approvalRequests: Array.isArray(incoming.approvalRequests)
                ? incoming.approvalRequests.filter((r) => {
                    if (actor.roleLevel === "SUPERADMIN") return true;
                    return (
                      r.status === "PENDING" &&
                      r.adminPengaju === actor.username &&
                      (actor.roleLevel === "ADMIN_DAERAH" ||
                        (actor.roleLevel === "ADMIN_DESA" && canActorAccessDesa(actor, r.desaName)) ||
                        (actor.roleLevel === "ADMIN_KELOMPOK" &&
                          canActorAccessKelompok(actor, r.kelompokName, r.desaName)))
                    );
                  })
                : undefined,
              transactions: Array.isArray(incoming.transactions)
                ? incoming.transactions.filter((t) => isParticipantInActorScope(t.participantId))
                : undefined,
              corrections: Array.isArray(incoming.corrections)
                ? incoming.corrections.filter((c) => isParticipantInActorScope(c.participantId))
                : undefined,
              devices: actor.permissions.canManageDevices ? incoming.devices : undefined,
              rfidCards:
                actor.permissions.canManageRfidCards && Array.isArray(incoming.rfidCards)
                  ? incoming.rfidCards.filter((c) => isParticipantInActorScope(c.generusId))
                  : undefined,
              rfidScanLogs: Array.isArray(incoming.rfidScanLogs)
                ? incoming.rfidScanLogs.filter((l) => isParticipantInActorScope(l.generusId))
                : undefined,
              auditLogs: Array.isArray(incoming.auditLogs)
                ? incoming.auditLogs.map((a) => ({
                    ...a,
                    actorUsername: actor.username,
                    actorRole: actor.rawRole,
                    actorScope: actor.scopeLabel,
                  }))
                : undefined,
              biometricPrivacy: Array.isArray(incoming.biometricPrivacy)
                ? incoming.biometricPrivacy.filter((b) => isParticipantInActorScope(b.generusId))
                : undefined,
              config: actor.permissions.canManageFaceConfig ? incoming.config : undefined,
            };

            const merged = mergeRemotePresensiStore(filteredIncoming);
            savePresensiStore(merged);

            if (db && Array.isArray(filteredIncoming.activityTypes)) {
              for (const act of filteredIncoming.activityTypes) {
                try {
                  await db.from("master_jenis_kegiatan").upsert(
                    {
                      id: act.id,
                      kode: act.kode,
                      nama: act.nama,
                      tingkat_organisasi: act.tingkatOrganisasi || "KELOMPOK",
                      kategori: act.kategori,
                      butuh_presensi: Boolean(act.butuhPresensi),
                      allowed_methods: act.allowedMethods || ["MANUAL"],
                      default_toleransi_menit: act.defaultToleransiMenit ?? 15,
                      urutan: act.urutan ?? 100,
                      requires_special_approval: Boolean(act.requiresSpecialApproval),
                      is_active: act.isActive !== false,
                      deskripsi: act.deskripsi || "",
                      updated_at: act.updatedAt || new Date().toISOString(),
                    },
                    { onConflict: "id" },
                  );
                } catch {
                  // Ignore if migration 20261203 pending
                }
              }
            }
            if (db && Array.isArray(filteredIncoming.events)) {
              for (const evt of filteredIncoming.events) {
                await ensureEventExistsInSupabase(db, evt as AttendanceEvent);
              }
            }
            if (db && Array.isArray(filteredIncoming.rfidCards)) {
              for (const card of filteredIncoming.rfidCards) {
                const gRes = await ensureGenerusExistsInSupabase(db, card.generusId);
                if (gRes.ok) {
                  try {
                    await db.from("rfid_cards").upsert(
                      {
                        id: card.id,
                        card_uid: card.cardUid,
                        generus_id: card.generusId,
                        status: card.status,
                        issued_at: card.issuedAt,
                        revoked_at: card.revokedAt || null,
                        replaced_by_card_id: card.replacedByCardId || null,
                        registered_by: card.registeredBy || actor.username,
                        notes: card.notes || "",
                      },
                      { onConflict: "id" },
                    );
                  } catch {
                    // Ignore partial unique index conflicts safely
                  }
                }
              }
            }
            if (db && Array.isArray(filteredIncoming.devices)) {
              for (const dev of filteredIncoming.devices) {
                try {
                  await db.from("attendance_devices").upsert(
                    {
                      id: dev.id,
                      device_code: dev.deviceCode,
                      nama_perangkat: dev.namaPerangkat,
                      jenis_perangkat: dev.jenisPerangkat,
                      lokasi: dev.lokasi || "",
                      cakupan: dev.cakupan || "DAERAH",
                      owner_username: dev.ownerUsername || actor.username,
                      is_active: dev.isActive !== false,
                      connectivity_status: dev.connectivityStatus || "IDLE",
                      last_seen_at: dev.lastSeenAt || null,
                      updated_at: dev.updatedAt || new Date().toISOString(),
                    },
                    { onConflict: "id" },
                  );
                } catch {
                  // Ignore non-blocking device sync error
                }
              }
            }
            if (db && Array.isArray(filteredIncoming.biometricPrivacy)) {
              for (const b of filteredIncoming.biometricPrivacy) {
                const gRes = await ensureGenerusExistsInSupabase(db, b.generusId);
                if (gRes.ok) {
                  await db.from("biometric_consents").upsert(
                    {
                      generus_id: b.generusId,
                      consent_given: Boolean(b.consentGiven),
                      consent_purpose: b.consentPurpose,
                      consented_by: b.consentedBy,
                      recorded_by: b.recordedBy,
                      consented_at: b.consentedAt,
                      retention_until: b.retentionUntil,
                      status: b.status,
                      revoked_at: b.revokedAt || null,
                      revoked_reason: b.revokedReason || null,
                    },
                    { onConflict: "generus_id" },
                  );
                }
              }
            }

            const stateSync = await persistPresensiStateToSupabase(db, merged, actor);
            return jsonResponse({
              success: true,
              dbSynced: stateSync.synced,
              warning: stateSync.warning,
            });
          }

          if (parsed.data.action === "SYNC_CORRECTION") {
            if (
              !actor.permissions.canApplyDirectCorrection &&
              !actor.permissions.canRequestCorrection
            ) {
              return jsonResponse(
                {
                  success: false,
                  error: "FORBIDDEN: Peran Anda tidak berwenang mengoreksi presensi.",
                },
                403,
              );
            }
            const { correction, transaction } = parsed.data;
            const participantWilayah = resolveParticipantWilayah(
              correction.participantId,
              transaction?.namaKelompokAtTime,
              transaction?.namaDesaAtTime,
            );
            if (
              !participantWilayah.found ||
              !canActorAccessKelompok(actor, participantWilayah.kelompokName, participantWilayah.desaName)
            ) {
              return jsonResponse(
                {
                  success: false,
                  error: `FORBIDDEN: Akses koreksi lintas wilayah ditolak.`,
                },
                403,
              );
            }
            const verifiedCorrection = {
              ...correction,
              changedBy: actor.username,
              changedByRole: actor.rawRole,
            };

            const store = getPresensiStore();
            const merged = mergeRemotePresensiStore({
              corrections: [verifiedCorrection as PresensiUnifiedStore["corrections"][number]],
              transactions: transaction
                ? ([
                    {
                      ...transaction,
                      correctedBy: actor.username,
                      syncStatus: "SYNCED",
                    },
                  ] as PresensiUnifiedStore["transactions"])
                : undefined,
            });
            savePresensiStore(merged);

            if (!db) {
              return jsonResponse({
                success: true,
                dbSynced: false,
                warning: "SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi di server.",
              });
            }

            if (transaction) {
              const ids = resolveValidWilayahIds(transaction);
              const evt = store.events.find((e) => e.id === transaction.eventId);
              if (evt) {
                await ensureEventExistsInSupabase(db, evt);
              }
              await ensureGenerusExistsInSupabase(db, transaction.participantId);
              const corrRow = {
                id: transaction.id,
                generus_id: transaction.participantId,
                kegiatan_id: evt ? evt.id : null,
                kelompok_id_at_time: ids.kelompokId,
                desa_id_at_time: ids.desaId,
                tanggal: transaction.tanggal,
                jenis_pengajian: transaction.eventId,
                status_kehadiran: mapStatusToDbStatus(transaction.statusKehadiran),
                is_terlambat: transaction.isTerlambat,
                menit_terlambat: transaction.menitTerlambat,
                waktu_tap: transaction.waktuTap || null,
                sumber_presensi: transaction.attendanceMethod,
                device_id: transaction.deviceId || null,
                idempotency_key: transaction.idempotencyKey,
                sync_status: "SYNCED",
                validation_metadata: transaction.validationMetadata || {},
                correction_note: correction.reason,
                corrected_by: correction.changedBy,
                corrected_at: correction.changedAt,
                keterangan: transaction.keterangan,
                recorded_by: actor.username,
              };
              const corrUpsert = await db
                .from("presensi")
                .upsert(corrRow, { onConflict: "generus_id,tanggal,jenis_pengajian" });
              if (corrUpsert.error?.message.includes("presensi_status_kehadiran_check")) {
                await db.from("presensi").upsert(
                  {
                    ...corrRow,
                    status_kehadiran: mapStatusToLegacy4ValueDbStatus(transaction.statusKehadiran),
                  },
                  { onConflict: "generus_id,tanggal,jenis_pengajian" },
                );
              }
            }

            // Best-effort insert to attendance_corrections if relational table exists
            try {
              await db.from("attendance_corrections").insert({
                presensi_id: correction.attendanceId,
                generus_id: correction.participantId,
                old_status: correction.oldStatus,
                new_status: correction.newStatus,
                reason: correction.reason,
                corrected_by: correction.changedBy,
                created_at: correction.changedAt,
              });
            } catch {
              // Table pending SQL migration
            }

            const stateSync = await persistPresensiStateToSupabase(db, store, actor);
            return jsonResponse({
              success: true,
              dbSynced: stateSync.synced,
              warning: stateSync.warning,
            });
          }

          if (!actor.permissions.canOperateAttendance) {
            return jsonResponse(
              {
                success: false,
                error: "FORBIDDEN: Peran Anda tidak memiliki hak mencatat presensi.",
              },
              403,
            );
          }

          const rows =
            parsed.data.action === "UPSERT_ATTENDANCE"
              ? [parsed.data.transaction]
              : parsed.data.transactions;

          // Server-side scope verification strictly via participant's real DB/store location + event validation
          const currentStore = getPresensiStore();
          for (const row of rows) {
            const realWilayah = resolveParticipantWilayah(row.participantId);
            if (!realWilayah.found) {
              return jsonResponse(
                { success: false, error: `Peserta '${row.participantId}' tidak ditemukan.` },
                404,
              );
            }
            if (!canActorAccessKelompok(actor, realWilayah.kelompokName, realWilayah.desaName)) {
              return jsonResponse(
                {
                  success: false,
                  error: `FORBIDDEN: Akses lintas wilayah ditolak untuk '${realWilayah.kelompokName}'.`,
                },
                403,
              );
            }
            const evt = currentStore.events.find((e) => e.id === row.eventId);
            if (evt) {
              if (!canActorOperateEventAttendance(actor, evt)) {
                return jsonResponse(
                  { success: false, error: "FORBIDDEN: Petugas tidak berwenang pada kegiatan ini." },
                  403,
                );
              }
              const normStatus = normalizeEventStatus(evt.status);
              if (normStatus === "DRAFT" || normStatus === "CANCELLED") {
                return jsonResponse(
                  { success: false, error: `Kegiatan berstatus '${normStatus}' tidak menerima presensi.` },
                  400,
                );
              }
              if (evt.requiresApproval && evt.approvalStatus !== "APPROVED") {
                return jsonResponse(
                  { success: false, error: "Kegiatan khusus ini belum disetujui Superadmin." },
                  403,
                );
              }
            }
          }

          if (!db) {
            return jsonResponse(
              {
                success: false,
                dbSynced: false,
                syncedKeys: [],
                error: "SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi di server.",
              },
              503,
            );
          }

          const syncedKeys: string[] = [];
          const failedKeys: string[] = [];
          let lastErrorMsg = "";

          // Ensure referenced events exist in public.kegiatan before writing presensi
          const uniqueEventIds = Array.from(new Set(rows.map((r) => r.eventId)));
          const syncedEventSet = new Set<string>();
          for (const eventId of uniqueEventIds) {
            const evt = currentStore.events.find((e) => e.id === eventId);
            if (evt) {
              const evtSync = await ensureEventExistsInSupabase(db, evt);
              if (evtSync.ok) syncedEventSet.add(eventId);
            }
          }

          for (const r of rows) {
            if (r.statusKehadiran === "BELUM_ADA_KETERANGAN") {
              syncedKeys.push(r.idempotencyKey);
              continue;
            }

            const genSync = await ensureGenerusExistsInSupabase(db, r.participantId);
            if (!genSync.ok) {
              failedKeys.push(r.idempotencyKey);
              lastErrorMsg = genSync.error || "Generus tidak ditemukan di database.";
              continue;
            }

            const hasKegiatanRow = syncedEventSet.has(r.eventId);

            // Server-side anti-duplication guard (applies to BOTH single upsert and batch sync)
            const dupQuery = hasKegiatanRow
              ? await db
                  .from("presensi")
                  .select("id, sumber_presensi, waktu_tap")
                  .eq("generus_id", r.participantId)
                  .eq("kegiatan_id", r.eventId)
                  .maybeSingle()
              : await db
                  .from("presensi")
                  .select("id, sumber_presensi, waktu_tap")
                  .eq("generus_id", r.participantId)
                  .eq("tanggal", r.tanggal)
                  .eq("jenis_pengajian", r.eventId)
                  .maybeSingle();

            if (!dupQuery.error && dupQuery.data && dupQuery.data.id !== r.id) {
              if (parsed.data.action === "UPSERT_ATTENDANCE") {
                return jsonResponse(
                  {
                    success: false,
                    duplicate: true,
                    dbSynced: false,
                    error: `${r.participantName} sudah tercatat hadir di database (${dupQuery.data.sumber_presensi || "PRESENSI"} pukul ${dupQuery.data.waktu_tap || "-"}).`,
                  },
                  409,
                );
              }
              syncedKeys.push(r.idempotencyKey);
              continue;
            }

            const ids = resolveValidWilayahIds(r);
            const basePresensiRow = {
              id: r.id,
              generus_id: r.participantId,
              kegiatan_id: hasKegiatanRow ? r.eventId : null,
              kelompok_id_at_time: ids.kelompokId,
              desa_id_at_time: ids.desaId,
              tanggal: r.tanggal,
              jenis_pengajian: r.eventId,
              status_kehadiran: mapStatusToDbStatus(r.statusKehadiran),
              is_terlambat: r.isTerlambat,
              menit_terlambat: r.menitTerlambat,
              waktu_tap: r.waktuTap || null,
              sumber_presensi: r.attendanceMethod,
              device_id: r.deviceId || null,
              idempotency_key: r.idempotencyKey,
              sync_status: "SYNCED",
              validation_metadata: r.validationMetadata || {},
              keterangan: r.keterangan,
              recorded_by: actor.username,
            };
            let { error: upsertErr } = await db
              .from("presensi")
              .upsert(basePresensiRow, { onConflict: "generus_id,tanggal,jenis_pengajian" });

            if (upsertErr && upsertErr.message.includes("presensi_status_kehadiran_check")) {
              const retryRes = await db.from("presensi").upsert(
                {
                  ...basePresensiRow,
                  status_kehadiran: mapStatusToLegacy4ValueDbStatus(r.statusKehadiran),
                },
                { onConflict: "generus_id,tanggal,jenis_pengajian" },
              );
              upsertErr = retryRes.error;
            }

            if (upsertErr) {
              failedKeys.push(r.idempotencyKey);
              lastErrorMsg = upsertErr.message;
            } else {
              syncedKeys.push(r.idempotencyKey);
            }
          }

          const merged = mergeRemotePresensiStore({
            transactions: rows
              .filter((r) => syncedKeys.includes(r.idempotencyKey))
              .map((r) => ({
                ...r,
                syncStatus: "SYNCED" as const,
              })) as PresensiUnifiedStore["transactions"],
          });
          savePresensiStore(merged);
          await persistPresensiStateToSupabase(db, merged, actor);

          if (failedKeys.length > 0 && parsed.data.action === "UPSERT_ATTENDANCE") {
            return jsonResponse(
              {
                success: false,
                dbSynced: false,
                syncedKeys,
                failedKeys,
                error: `Gagal menyimpan presensi ke Supabase: ${lastErrorMsg}`,
              },
              500,
            );
          }

          return jsonResponse({
            success: failedKeys.length === 0 || syncedKeys.length > 0,
            dbSynced: failedKeys.length === 0,
            idempotencyKey: syncedKeys[0],
            syncedKeys,
            failedKeys,
            warning:
              failedKeys.length > 0
                ? `${failedKeys.length} transaksi gagal disimpan ke Supabase (${lastErrorMsg}).`
                : undefined,
          });
        } catch (err) {
          return jsonResponse(
            {
              success: false,
              error: err instanceof Error ? err.message : "Internal server error",
            },
            500,
          );
        }
      },
    },
  },
});
