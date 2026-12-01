// ============================================================================
// SERVER API ROUTE: /api/presensi-sync
// Server-Side RBAC Verification, Zod Validation, Anti-Duplication & Supabase Sync
// Never exposes service_role_key to frontend.
// ============================================================================

import { createFileRoute } from "@tanstack/react-router";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { getUserDetails } from "@/lib/mockData";
import {
  getJamaahStore,
  normalizeDesaNameStr,
  normalizeGroupName,
} from "@/lib/jamaah/jamaahService";
import {
  getPresensiStore,
  mergeRemotePresensiStore,
  savePresensiStore,
} from "@/lib/presensi/presensiService";
import {
  canActorAccessEvent,
  canActorAccessKelompok,
  isDaerahLevelActor,
  resolvePresensiActor,
  type PresensiActor,
} from "@/lib/presensi/rbac";
import type { PresensiUnifiedStore } from "@/lib/presensi/types";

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
    username: z.string().min(1),
    transaction: transactionSchema,
  }),
  z.object({
    action: z.literal("SYNC_BATCH"),
    username: z.string().min(1),
    transactions: z.array(transactionSchema).min(1).max(200),
  }),
  z.object({
    action: z.literal("SYNC_CORRECTION"),
    username: z.string().min(1),
    correction: correctionSchema,
    transaction: transactionSchema.optional(),
  }),
  z.object({
    action: z.literal("SYNC_STATE"),
    username: z.string().min(1),
    store: z.object({
      activityTypes: z.array(z.any()).optional(),
      events: z.array(z.any()).optional(),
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

function getServerSupabaseClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL || process.env.MONEV_SUPABASE_URL || "";
  const serviceKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.MONEV_SUPABASE_SERVICE_ROLE_KEY || "";
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function authenticateActor(username?: string | null): PresensiActor {
  const clean = (username || "").trim();
  if (!clean) {
    throw new Error("UNAUTHORIZED: Identitas petugas wajib disertakan.");
  }
  const details = getUserDetails(clean);
  if (!details) {
    throw new Error(`UNAUTHORIZED: Pengguna '${clean}' tidak terdaftar.`);
  }
  return resolvePresensiActor(details.username, details.role, details.scope);
}

function mapStatusToLegacyDbStatus(
  status: z.infer<typeof transactionSchema>["statusKehadiran"],
): "Hadir" | "Izin" | "Sakit" | "Alfa" {
  if (status === "HADIR" || status === "TERLAMBAT") return "Hadir";
  if (status === "IZIN") return "Izin";
  if (status === "SAKIT") return "Sakit";
  return "Alfa";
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

  return {
    activityTypes: store.activityTypes,
    events: scopedEvents,
    transactions: scopedTransactions,
    corrections: scopedCorrections,
    devices: store.devices,
    rfidCards: scopedCards,
    rfidScanLogs: store.rfidScanLogs.slice(0, 150),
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
        const url = new URL(request.url);
        const username = url.searchParams.get("username");
        if (!username) {
          return jsonResponse({
            status: "active",
            supabaseConfigured: Boolean(db),
          });
        }

        let actor: PresensiActor;
        try {
          actor = authenticateActor(username);
        } catch (authErr) {
          return jsonResponse(
            { success: false, error: authErr instanceof Error ? authErr.message : "Unauthorized" },
            401,
          );
        }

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
            actor = authenticateActor(parsed.data.username);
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
          await loadPresensiStateFromSupabase(db);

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
            const filteredIncoming: Partial<PresensiUnifiedStore> = {
              activityTypes: actor.permissions.canManageMasterActivities
                ? incoming.activityTypes
                : undefined,
              events: Array.isArray(incoming.events)
                ? incoming.events.filter((e) => canActorAccessEvent(actor, e))
                : undefined,
              transactions: Array.isArray(incoming.transactions)
                ? incoming.transactions.filter((t) =>
                    canActorAccessKelompok(actor, t.namaKelompokAtTime || "", t.namaDesaAtTime),
                  )
                : undefined,
              corrections: incoming.corrections,
              devices: actor.permissions.canManageDevices ? incoming.devices : undefined,
              rfidCards: actor.permissions.canManageRfidCards ? incoming.rfidCards : undefined,
              rfidScanLogs: incoming.rfidScanLogs,
              auditLogs: incoming.auditLogs,
              biometricPrivacy: incoming.biometricPrivacy,
              config: actor.permissions.canManageFaceConfig ? incoming.config : undefined,
            };

            const merged = mergeRemotePresensiStore(filteredIncoming);
            savePresensiStore(merged);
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
            if (
              transaction &&
              !canActorAccessKelompok(
                actor,
                transaction.namaKelompokAtTime,
                transaction.namaDesaAtTime,
              )
            ) {
              return jsonResponse(
                {
                  success: false,
                  error: `FORBIDDEN: Akses lintas wilayah ditolak untuk '${transaction.namaKelompokAtTime}'.`,
                },
                403,
              );
            }

            const store = getPresensiStore();
            const merged = mergeRemotePresensiStore({
              corrections: [correction as PresensiUnifiedStore["corrections"][number]],
              transactions: transaction
                ? ([
                    { ...transaction, syncStatus: "SYNCED" },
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
              await db.from("presensi").upsert(
                {
                  id: transaction.id,
                  generus_id: transaction.participantId,
                  kegiatan_id: null,
                  kelompok_id_at_time: ids.kelompokId,
                  desa_id_at_time: ids.desaId,
                  tanggal: transaction.tanggal,
                  jenis_pengajian: transaction.eventId,
                  status_kehadiran: mapStatusToLegacyDbStatus(transaction.statusKehadiran),
                  is_terlambat: transaction.isTerlambat,
                  menit_terlambat: transaction.menitTerlambat,
                  waktu_tap: transaction.waktuTap || null,
                  sumber_presensi: transaction.attendanceMethod,
                  keterangan: transaction.keterangan,
                  recorded_by: actor.username,
                },
                { onConflict: "generus_id,tanggal,jenis_pengajian" },
              );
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

          // Server-side scope verification per participant location
          for (const row of rows) {
            if (!canActorAccessKelompok(actor, row.namaKelompokAtTime, row.namaDesaAtTime)) {
              return jsonResponse(
                {
                  success: false,
                  error: `FORBIDDEN: Akses lintas wilayah ditolak untuk '${row.namaKelompokAtTime}'.`,
                },
                403,
              );
            }
          }

          const merged = mergeRemotePresensiStore({
            transactions: rows.map((r) => ({
              ...r,
              syncStatus: "SYNCED",
            })) as PresensiUnifiedStore["transactions"],
          });
          savePresensiStore(merged);

          if (!db) {
            return jsonResponse({
              success: true,
              dbSynced: false,
              syncedKeys: [],
              warning:
                "SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi di server; transaksi tetap aman di penyimpanan lokal terverifikasi.",
            });
          }

          const dbRows = rows
            .filter((r) => r.statusKehadiran !== "BELUM_ADA_KETERANGAN")
            .map((r) => {
              const ids = resolveValidWilayahIds(r);
              return {
                id: r.id,
                generus_id: r.participantId,
                kegiatan_id: null as string | null,
                kelompok_id_at_time: ids.kelompokId,
                desa_id_at_time: ids.desaId,
                tanggal: r.tanggal,
                jenis_pengajian: r.eventId,
                status_kehadiran: mapStatusToLegacyDbStatus(r.statusKehadiran),
                is_terlambat: r.isTerlambat,
                menit_terlambat: r.menitTerlambat,
                waktu_tap: r.waktuTap || null,
                sumber_presensi: r.attendanceMethod,
                keterangan: r.keterangan,
                recorded_by: actor.username,
              };
            });

          if (dbRows.length > 0) {
            const { error } = await db
              .from("presensi")
              .upsert(dbRows, { onConflict: "generus_id,tanggal,jenis_pengajian" });
            if (error) {
              const stateSync = await persistPresensiStateToSupabase(db, merged, actor);
              return jsonResponse({
                success: true,
                dbSynced: stateSync.synced,
                syncedKeys: stateSync.synced ? rows.map((r) => r.idempotencyKey) : [],
                warning: `Sinkronisasi tabel relasional presensi tertunda (${error.message}).`,
              });
            }
          }

          await persistPresensiStateToSupabase(db, merged, actor);

          return jsonResponse({
            success: true,
            dbSynced: true,
            idempotencyKey: rows[0]?.idempotencyKey,
            syncedKeys: rows.map((r) => r.idempotencyKey),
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
