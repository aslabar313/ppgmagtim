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
  deleteActivityType,
  getActivityTypeAllowedScopes,
  getPresensiStore,
  mergeRemotePresensiStore,
  reviewApprovalRequest,
  saveActivityType,
  savePresensiStore,
  startOrResumeLocalSession,
  updateLocalSessionStatus,
} from "@/lib/presensi/presensiService";
import {
  canActorAccessDesa,
  canActorAccessEvent,
  canActorAccessKelompok,
  canActorManageEvent,
  canActorOperateEventAttendance,
  isDaerahLevelActor,
  isSuperadminAldi,
  resolvePresensiActor,
  type PresensiActor,
} from "@/lib/presensi/rbac";
import {
  ensureEventExistsInSupabase,
  ensureGenerusExistsInSupabase,
  getServerSupabaseClient,
  hydrateScopedJamaahForActor,
  mapStatusToDbStatus,
  mapStatusToLegacy4ValueDbStatus,
  resolveActorWilayahIds,
} from "@/lib/presensi/serverSupabaseHydrator";
import {
  deleteOrSoftDeleteMasterActivityRelational,
  insertAttendanceTransactionRelational,
  resolveValidAttendanceDeviceId,
  loadScopedPresensiRelational,
  persistPresensiConfigToSupabase,
  upsertAttendanceSessionRelational,
  upsertMasterActivityRelational,
} from "@/lib/presensi/relationalPresensiSync";
import {
  normalizeEventStatus,
  type AttendanceEvent,
  type AttendanceSessionRecord,
  type EventScope,
  type MasterActivityType,
  type PresensiUnifiedStore,
} from "@/lib/presensi/types";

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
  sessionId: z.string().optional(),
  deviceInfo: z.string().optional(),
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
      tanggalSelesai: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      waktuMulai: z.string().min(1),
      waktuSelesai: z.string().min(1),
      isOvernight: z.boolean().optional(),
      allowOvernight: z.boolean().optional(),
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
    action: z.literal("START_SESSION"),
    username: z.string().optional(),
    eventId: z.string().min(1),
    method: z.enum(["MANUAL", "RFID", "FACE_RECOGNITION"]).default("FACE_RECOGNITION"),
    deviceId: z.string().optional(),
    deviceLabel: z.string().max(160).optional(),
    initialStatus: z.enum(["PREPARATION", "ACTIVE"]).optional(),
  }),
  z.object({
    action: z.literal("UPDATE_SESSION_STATUS"),
    username: z.string().optional(),
    sessionId: z.string().min(1),
    status: z.enum(["PREPARATION", "ACTIVE", "PAUSED", "ENDED"]),
    unrecognizedCount: z.number().int().min(0).optional(),
  }),
  z.object({
    action: z.literal("SAVE_MASTER_ACTIVITY"),
    username: z.string().optional(),
    activityInput: z.object({
      id: z.string().optional(),
      kode: z.string().min(1),
      nama: z.string().min(3),
      tingkatOrganisasi: z.enum(["DAERAH", "DESA", "KELOMPOK"]).optional(),
      allowedScopes: z.array(z.enum(["DAERAH", "DESA", "KELOMPOK"])).min(1).optional(),
      isAdditional: z.boolean().optional(),
      kategori: z.enum(["PENGAJIAN", "ORGANISASI", "KEGIATAN_LAINNYA"]).default("PENGAJIAN"),
      butuhPresensi: z.boolean().default(true),
      allowedMethods: z
        .array(z.enum(["MANUAL", "RFID", "FACE_RECOGNITION"]))
        .default(["MANUAL", "RFID", "FACE_RECOGNITION"]),
      defaultToleransiMenit: z.number().int().min(0).default(15),
      urutan: z.number().int().min(1).optional(),
      requiresSpecialApproval: z.boolean().optional(),
      isActive: z.boolean().default(true),
      deskripsi: z.string().optional(),
    }),
  }),
  z.object({
    action: z.literal("TOGGLE_MASTER_ACTIVITY"),
    username: z.string().optional(),
    activityTypeId: z.string().min(1),
    isActive: z.boolean(),
  }),
  z.object({
    action: z.literal("DELETE_MASTER_ACTIVITY"),
    username: z.string().optional(),
    activityTypeId: z.string().min(1),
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

function getScopedStoreFromSnapshot(
  actor: PresensiActor,
  relationalData?: Partial<PresensiUnifiedStore>,
): Partial<PresensiUnifiedStore> {
  const store = getPresensiStore();
  if (!relationalData) return buildScopedPresensiData(actor, store);
  const merged = mergeRemotePresensiStore(relationalData);
  return buildScopedPresensiData(actor, merged);
}

/**
 * Siarkan notifikasi ringan perubahan presensi/sesi ke channel Supabase Realtime
 * (tanpa data biometrik atau identitas mentah sensitif) agar dashboard wilayah & kiosk
 * langsung sinkron secara real-time.
 */
async function broadcastPresensiRealtimeUpdate(payload: {
  eventId?: string;
  kelompokId?: string;
  desaId?: string;
  sessionId?: string;
  action: string;
}): Promise<void> {
  const supabaseUrl =
    process.env.SUPABASE_URL ||
    process.env.MONEV_SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    "";
  const token =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.MONEV_SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    "";
  if (!supabaseUrl || !token) return;
  try {
    await fetch(`${supabaseUrl}/realtime/v1/api/broadcast`, {
      method: "POST",
      headers: {
        apikey: token,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messages: [
          {
            topic: "presensi-updates",
            event: "update",
            payload: { ...payload, at: new Date().toISOString() },
          },
          {
            topic: "realtime:presensi-updates",
            event: "update",
            payload: { ...payload, at: new Date().toISOString() },
          },
        ],
      }),
    });
  } catch {
    // Non-blocking best-effort realtime broadcast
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
    sessions: (store.sessions || []).filter((s) =>
      isDaerahLevelActor(actor) ||
      (s.kelompokId && canActorAccessKelompok(actor, undefined, undefined)) ||
      scopedEvents.some((e) => e.id === s.kegiatanId),
    ),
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

        const url = new URL(request.url);
        const eventId = url.searchParams.get("eventId") || undefined;
        const kelompokId = url.searchParams.get("kelompokId") || undefined;
        const desaId = url.searchParams.get("desaId") || undefined;

        await hydrateScopedJamaahForActor(db, actor, { kelompokId, desaId });
        const rel = await loadScopedPresensiRelational(db, actor, {
          eventId,
          kelompokId,
          desaId,
        });
        return jsonResponse({
          success: true,
          status: "active",
          supabaseConfigured: Boolean(db),
          dbSync: { synced: rel.synced, warning: rel.warning },
          data: getScopedStoreFromSnapshot(actor, rel.data),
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
          const scopedEventHint =
            parsed.data.action === "UPSERT_ATTENDANCE"
              ? parsed.data.transaction.eventId
              : parsed.data.action === "START_SESSION"
                ? parsed.data.eventId
                : undefined;
          const scopedKlpHint =
            parsed.data.action === "UPSERT_ATTENDANCE"
              ? parsed.data.transaction.kelompokIdAtTime
              : undefined;

          await hydrateScopedJamaahForActor(db, actor, { kelompokId: scopedKlpHint });
          if (parsed.data.action !== "SYNC_STATE") {
            const rel = await loadScopedPresensiRelational(db, actor, {
              eventId: scopedEventHint,
              kelompokId: scopedKlpHint,
            });
            mergeRemotePresensiStore(rel.data);
          }

          if (parsed.data.action === "SAVE_MASTER_ACTIVITY") {
            if (!isSuperadminAldi(actor)) {
              return jsonResponse(
                {
                  success: false,
                  error:
                    "FORBIDDEN: Hanya Super Admin Aldi yang berwenang menambahkan atau mengubah Master Kegiatan.",
                },
                403,
              );
            }
            const res = saveActivityType(actor, parsed.data.activityInput);
            if (!res.ok || !res.data) {
              return jsonResponse({ success: false, error: res.error || "Gagal menyimpan." }, 400);
            }
            let dbSynced = false;
            let warning: string | undefined;
            if (db) {
              const dbRes = await upsertMasterActivityRelational(db, res.data);
              dbSynced = dbRes.ok;
              if (!dbRes.ok) warning = dbRes.error;
              try {
                await db.from("audit_logs").insert({
                  actor_username: actor.username,
                  actor_role: actor.rawRole,
                  action: parsed.data.activityInput.id ? "UPDATE_MASTER_ACTIVITY" : "CREATE_MASTER_ACTIVITY",
                  entity: "master_jenis_kegiatan",
                  entity_id: res.data.id,
                  details: {
                    nama: res.data.nama,
                    kode: res.data.kode,
                    allowedScopes: res.data.allowedScopes,
                    isAdditional: res.data.isAdditional,
                    isActive: res.data.isActive,
                  },
                });
              } catch {
                // Non-blocking audit log
              }
            }
            void broadcastPresensiRealtimeUpdate({
              action: "SAVE_MASTER_ACTIVITY",
              sessionId: res.data.id,
            });
            return jsonResponse({ success: true, dbSynced, warning, data: res.data });
          }

          if (parsed.data.action === "TOGGLE_MASTER_ACTIVITY") {
            const toggleInput = parsed.data;
            if (!isSuperadminAldi(actor)) {
              return jsonResponse(
                {
                  success: false,
                  error:
                    "FORBIDDEN: Hanya Super Admin Aldi yang berwenang mengaktifkan/menonaktifkan Master Kegiatan.",
                },
                403,
              );
            }
            const current = getPresensiStore().activityTypes.find(
              (a) => a.id === toggleInput.activityTypeId,
            );
            if (!current) {
              return jsonResponse({ success: false, error: "Master kegiatan tidak ditemukan." }, 404);
            }
            const res = saveActivityType(actor, {
              ...current,
              isActive: toggleInput.isActive,
            });
            if (!res.ok || !res.data) {
              return jsonResponse({ success: false, error: res.error || "Gagal memperbarui." }, 400);
            }
            let dbSynced = false;
            if (db) {
              const dbRes = await upsertMasterActivityRelational(db, res.data);
              dbSynced = dbRes.ok;
              try {
                await db.from("audit_logs").insert({
                  actor_username: actor.username,
                  actor_role: actor.rawRole,
                  action: "TOGGLE_MASTER_ACTIVITY",
                  entity: "master_jenis_kegiatan",
                  entity_id: res.data.id,
                  details: { isActive: res.data.isActive, nama: res.data.nama },
                });
              } catch {
                // Non-blocking
              }
            }
            void broadcastPresensiRealtimeUpdate({
              action: "TOGGLE_MASTER_ACTIVITY",
              sessionId: res.data.id,
            });
            return jsonResponse({ success: true, dbSynced, data: res.data });
          }

          if (parsed.data.action === "DELETE_MASTER_ACTIVITY") {
            if (!isSuperadminAldi(actor)) {
              return jsonResponse(
                {
                  success: false,
                  error:
                    "FORBIDDEN: Hanya Super Admin Aldi yang berwenang menghapus Master Kegiatan.",
                },
                403,
              );
            }
            const res = deleteActivityType(actor, parsed.data.activityTypeId);
            if (!res.ok) {
              return jsonResponse({ success: false, error: res.error || "Gagal menghapus." }, 400);
            }
            let dbSynced = false;
            if (db) {
              const dbRes = await deleteOrSoftDeleteMasterActivityRelational(
                db,
                parsed.data.activityTypeId,
                Boolean(res.softDeleted),
                res.data,
              );
              dbSynced = dbRes.ok;
              try {
                await db.from("audit_logs").insert({
                  actor_username: actor.username,
                  actor_role: actor.rawRole,
                  action: res.softDeleted ? "SOFT_DELETE_MASTER_ACTIVITY" : "DELETE_MASTER_ACTIVITY",
                  entity: "master_jenis_kegiatan",
                  entity_id: parsed.data.activityTypeId,
                  details: { softDeleted: Boolean(res.softDeleted) },
                });
              } catch {
                // Non-blocking
              }
            }
            void broadcastPresensiRealtimeUpdate({
              action: "DELETE_MASTER_ACTIVITY",
              sessionId: parsed.data.activityTypeId,
            });
            return jsonResponse({
              success: true,
              dbSynced,
              softDeleted: Boolean(res.softDeleted),
              data: res.data,
            });
          }

          if (parsed.data.action === "SAVE_EVENT") {
            const res = createOrUpdateEvent(actor, parsed.data.eventInput);
            if (!res.ok || !res.data) {
              const isPermErr = (res.error || "").toLowerCase().includes("berwenang") ||
                (res.error || "").toLowerCase().includes("izin") ||
                (res.error || "").toLowerCase().includes("tidak boleh");
              return jsonResponse({ success: false, error: res.error || "Gagal menyimpan kegiatan." }, isPermErr ? 403 : 400);
            }
            let dbSynced = !db ? false : true;
            if (db) {
              const evtRes = await ensureEventExistsInSupabase(db, res.data, { force: true });
              dbSynced = evtRes.ok;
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
            return jsonResponse({
              success: true,
              dbSynced,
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
            let dbSynced = Boolean(db);
            if (db) {
              const appUpsert = await db.from("kegiatan_permohonan").upsert({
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
              dbSynced = !appUpsert.error;
              if (res.data.eventId) {
                const evt = getPresensiStore().events.find((e) => e.id === res.data?.eventId);
                if (evt) await ensureEventExistsInSupabase(db, evt);
              }
            }
            return jsonResponse({ success: true, dbSynced, data: res.data });
          }

          if (parsed.data.action === "START_SESSION") {
            const startInput = parsed.data;
            if (!actor.permissions.canOperateAttendance) {
              return jsonResponse(
                { success: false, error: "FORBIDDEN: Anda tidak berwenang memulai sesi presensi." },
                403,
              );
            }
            const evt = getPresensiStore().events.find((e) => e.id === startInput.eventId);
            if (!evt || !canActorOperateEventAttendance(actor, evt)) {
              return jsonResponse(
                { success: false, error: "FORBIDDEN: Kegiatan tidak ditemukan atau di luar wilayah Anda." },
                403,
              );
            }
            const wilayah = resolveActorWilayahIds(actor, {
              kelompokId: evt.kelompokId,
              desaId: evt.desaId,
            });
            const eventWithWilayah: AttendanceEvent = {
              ...evt,
              desaId: evt.desaId || wilayah.desaId,
              kelompokId: evt.kelompokId || wilayah.kelompokId,
            };
            const sesStartRes = startOrResumeLocalSession(actor, eventWithWilayah, {
              method: parsed.data.method,
              deviceId: parsed.data.deviceId,
              deviceLabel: parsed.data.deviceLabel || "Perangkat Presensi Web",
              initialStatus: parsed.data.initialStatus || "ACTIVE",
            });
            if (!sesStartRes.ok || !sesStartRes.session) {
              return jsonResponse(
                { success: false, error: sesStartRes.error || "Gagal memulai sesi presensi." },
                403,
              );
            }
            const session = sesStartRes.session;

            let dbSynced = false;
            let warning: string | undefined;
            if (db) {
              await ensureEventExistsInSupabase(db, eventWithWilayah);
              const sesRes = await upsertAttendanceSessionRelational(db, session);
              dbSynced = sesRes.ok;
              if (!sesRes.ok && !sesRes.tableMissing) warning = sesRes.error;
            }
            void broadcastPresensiRealtimeUpdate({
              action: "START_SESSION",
              eventId: evt.id,
              kelompokId: session.kelompokId,
              desaId: session.desaId,
              sessionId: session.id,
            });
            return jsonResponse({
              success: true,
              dbSynced,
              warning,
              resumed: Boolean(sesStartRes.resumed),
              session,
            });
          }

          if (parsed.data.action === "UPDATE_SESSION_STATUS") {
            const statusInput = parsed.data;
            if (!actor.permissions.canOperateAttendance) {
              return jsonResponse(
                { success: false, error: "FORBIDDEN: Anda tidak berwenang mengubah sesi presensi." },
                403,
              );
            }
            const updRes = updateLocalSessionStatus(
              actor,
              statusInput.sessionId,
              parsed.data.status,
              parsed.data.unrecognizedCount,
            );
            if (!updRes.ok || !updRes.session) {
              const code = (updRes.error || "").includes("tidak ditemukan") ? 404 : 403;
              return jsonResponse(
                { success: false, error: updRes.error || "Gagal memperbarui sesi." },
                code,
              );
            }
            const updated = updRes.session;

            let dbSynced = false;
            if (db) {
              const sesRes = await upsertAttendanceSessionRelational(db, updated);
              dbSynced = sesRes.ok;
            }
            void broadcastPresensiRealtimeUpdate({
              action: "UPDATE_SESSION_STATUS",
              eventId: updated.kegiatanId,
              kelompokId: updated.kelompokId,
              desaId: updated.desaId,
              sessionId: updated.id,
            });
            return jsonResponse({ success: true, dbSynced, session: updated });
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
                  if (cat && !getActivityTypeAllowedScopes(cat).includes(e.cakupan)) return false;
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

            let stateSync: { synced: boolean; warning?: string } = { synced: Boolean(db) };
            if (db && actor.permissions.canManageFaceConfig && filteredIncoming.config) {
              stateSync = await persistPresensiConfigToSupabase(db, merged.config, actor);
            }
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
              const corrDevCheck = await resolveValidAttendanceDeviceId(db, transaction.deviceId);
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
                device_id: corrDevCheck.ok ? corrDevCheck.resolvedDeviceId : null,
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

            return jsonResponse({
              success: true,
              dbSynced: true,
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
            const ids = resolveValidWilayahIds(r);
            const insertRes = await insertAttendanceTransactionRelational(
              db,
              actor,
              r,
              hasKegiatanRow,
              ids,
            );

            if (insertRes.duplicate) {
              if (parsed.data.action === "UPSERT_ATTENDANCE") {
                return jsonResponse(
                  {
                    success: false,
                    duplicate: true,
                    dbSynced: false,
                    existingInfo: insertRes.existingInfo,
                    error: insertRes.error,
                  },
                  409,
                );
              }
              // In batch/offline flush, an already-recorded attendance is safely skipped as resolved
              syncedKeys.push(r.idempotencyKey);
              continue;
            }

            if (!insertRes.ok) {
              failedKeys.push(r.idempotencyKey);
              lastErrorMsg = insertRes.error || "Gagal menyimpan presensi ke Supabase.";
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

          if (syncedKeys.length > 0) {
            const firstRow = rows[0];
            const firstIds = firstRow ? resolveValidWilayahIds(firstRow) : undefined;
            void broadcastPresensiRealtimeUpdate({
              action: parsed.data.action,
              eventId: firstRow?.eventId,
              kelompokId: firstIds?.kelompokId,
              desaId: firstIds?.desaId,
              sessionId: firstRow?.sessionId,
            });
          }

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
