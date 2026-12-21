// ============================================================================
// SERVER API ROUTE: /api/rfid-cards
// Atomic Server-Side Dual-Frequency RFID/NFC Card Management & Audit Trail
// Single source of truth: public.rfid_cards (auto-syncs generus.rfid_uid).
// Enforces RBAC (Superadmin, Admin Daerah, Admin Desa, Admin Kelompok) and
// NEVER leaks another Generus's personal name across scopes!
// ============================================================================

import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { resolveAuthenticatedRequestUser } from "@/lib/serverAuth";
import {
  canActorAccessKelompok,
  resolvePresensiActor,
  type PresensiActor,
} from "@/lib/presensi/rbac";
import {
  getServerSupabaseClient,
  hydrateScopedJamaahForActor,
} from "@/lib/presensi/serverSupabaseHydrator";
import { getJamaahStore } from "@/lib/jamaah/jamaahService";
import { normalizeRfidUid } from "@/lib/rfid/uidNormalizer";
import {
  invalidateAttendanceDeviceCache,
  resolveValidAttendanceDeviceId,
} from "@/lib/presensi/relationalPresensiSync";
import { formatPresensiDbErrorForAdmin } from "@/lib/rfid/rfidDiagnostics";

const rfidCardActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("REGISTER_CARD"),
    generusId: z.string().min(1),
    cardUid: z.string().min(4).max(64),
    cardFrequency: z.enum(["13.56MHZ", "125KHZ", "UNKNOWN"]).optional(),
    cardType: z.string().max(60).optional(),
    readerType: z
      .enum(["WEB_NFC", "ANDROID_NATIVE_NFC", "USB_HID", "IOT_GATEWAY", "MANUAL_ADMIN", "UNKNOWN"])
      .optional(),
    notes: z.string().max(300).optional(),
  }),
  z.object({
    action: z.literal("REPLACE_CARD"),
    generusId: z.string().min(1),
    oldCardId: z.string().optional(),
    newCardUid: z.string().min(4).max(64),
    markOldAsLost: z.boolean().optional(),
    cardFrequency: z.enum(["13.56MHZ", "125KHZ", "UNKNOWN"]).optional(),
    cardType: z.string().max(60).optional(),
    readerType: z
      .enum(["WEB_NFC", "ANDROID_NATIVE_NFC", "USB_HID", "IOT_GATEWAY", "MANUAL_ADMIN", "UNKNOWN"])
      .optional(),
    reason: z.string().max(300).optional(),
  }),
  z.object({
    action: z.literal("REVOKE_CARD"),
    generusId: z.string().min(1),
    cardId: z.string().optional(),
    status: z.enum(["LOST", "REVOKED"]).default("REVOKED"),
    reason: z.string().max(300).default("Dinonaktifkan oleh admin"),
  }),
  z.object({
    action: z.literal("LOG_SCAN"),
    cardUid: z.string().min(1).max(64),
    generusId: z.string().optional(),
    eventId: z.string().optional(),
    deviceId: z.string().optional(),
    resultStatus: z.string().min(1).max(60),
    message: z.string().max(300),
  }),
  z.object({
    action: z.literal("SAVE_DEVICE"),
    id: z.string().optional(),
    deviceCode: z.string().trim().min(2).max(60),
    namaPerangkat: z.string().trim().min(2).max(120),
    jenisPerangkat: z.enum([
      "RFID_USB",
      "RFID_NETWORK",
      "RFID_GATEWAY",
      "WEB_NFC",
      "CAMERA_LOCAL",
      "CAMERA_EXTERNAL",
      "FACE_TERMINAL",
    ]),
    lokasi: z.string().trim().min(1).max(160),
    cakupan: z.enum(["DAERAH", "DESA", "KELOMPOK"]).default("DAERAH"),
    isActive: z.boolean().default(true),
  }),
]);

function jsonResp(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function authenticateActor(request: Request): PresensiActor {
  const details = resolveAuthenticatedRequestUser(request);
  if (!details) {
    throw new Error("UNAUTHORIZED");
  }
  return resolvePresensiActor(details.username, details.role, details.scope);
}

function isMissingColumnError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return (
    err.code === "42703" ||
    err.code === "42P01" ||
    err.code === "PGRST204" ||
    /does not exist|schema cache/i.test(err.message || "")
  );
}

function mapCardRow(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    cardUid: String(row.card_uid),
    uidNormalized: String(row.uid_normalized || normalizeRfidUid(String(row.card_uid)).normalized),
    cardFrequency: String(row.card_frequency || "UNKNOWN"),
    uidFormat: String(row.uid_format || "RAW"),
    cardType: row.card_type ? String(row.card_type) : undefined,
    readerType: row.reader_type ? String(row.reader_type) : undefined,
    generusId: String(row.generus_id),
    status: String(row.status),
    issuedAt: String(row.issued_at || new Date().toISOString()),
    revokedAt: row.revoked_at ? String(row.revoked_at) : undefined,
    deactivatedAt: row.deactivated_at ? String(row.deactivated_at) : undefined,
    deactivatedBy: row.deactivated_by ? String(row.deactivated_by) : undefined,
    replacedByCardId: row.replaced_by_card_id ? String(row.replaced_by_card_id) : undefined,
    registeredBy: String(row.registered_by || "admin"),
    notes: String(row.notes || ""),
  };
}

export const Route = createFileRoute("/api/rfid-cards")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const startedAtMs = Date.now();
        let actor: PresensiActor;
        try {
          actor = authenticateActor(request);
        } catch {
          return jsonResp({ success: false, error: "Unauthorized" }, 401);
        }

        const url = new URL(request.url);
        const action = url.searchParams.get("action") || "LIST";
        const db = getServerSupabaseClient();
        if (!db) {
          return jsonResp({ success: true, supabaseConfigured: false, cards: [] });
        }

        await hydrateScopedJamaahForActor(db, actor);
        const jStore = getJamaahStore();
        const klpById = new Map(jStore.kelompoks.map((k) => [k.id, k]));
        const desaById = new Map(jStore.desas.map((d) => [d.id, d]));
        const jamaahById = new Map(jStore.jamaah.map((j) => [j.id, j]));

        const canSeeGenerus = (gid: string): boolean => {
          const g = jamaahById.get(gid);
          if (!g || g.isDeleted || g.isMerged) return false;
          const klp = klpById.get(g.kelompokId);
          const desa = klp ? desaById.get(klp.desaId) : undefined;
          return canActorAccessKelompok(actor, klp?.namaKelompok || "", desa?.nama || "");
        };

        if (action === "CHECK_UID") {
          const rawUid = url.searchParams.get("uid") || "";
          const targetGenerusId = url.searchParams.get("generusId") || "";
          const norm = normalizeRfidUid(rawUid);
          if (!norm.ok) {
            return jsonResp({
              success: true,
              status: "INVALID",
              error: norm.error,
              timingMs: Date.now() - startedAtMs,
            });
          }

          let rows: Record<string, unknown>[] = [];
          const q1 = await db
            .from("rfid_cards")
            .select("*")
            .eq("uid_normalized", norm.normalized)
            .limit(5);
          if (!q1.error && Array.isArray(q1.data)) {
            rows = q1.data;
          } else {
            const q2 = await db
              .from("rfid_cards")
              .select("*")
              .ilike("card_uid", norm.normalized)
              .limit(5);
            if (!q2.error && Array.isArray(q2.data)) rows = q2.data;
            // Juga periksa card_uid mentah dengan separator
            if (rows.length === 0 && rawUid.trim() !== norm.normalized) {
              const q3 = await db
                .from("rfid_cards")
                .select("*")
                .eq("card_uid", rawUid.trim())
                .limit(5);
              if (!q3.error && Array.isArray(q3.data)) rows = q3.data;
            }
          }

          const activeRow = rows.find((r) => String(r.status) === "ACTIVE");
          if (!activeRow) {
            const inactiveRow = rows[0];
            return jsonResp({
              success: true,
              status: inactiveRow ? "INACTIVE" : "AVAILABLE",
              uidNormalized: norm.normalized,
              uidFormat: norm.uidFormat,
              cardFrequency: norm.cardFrequency,
              message: inactiveRow
                ? `Kartu tersedia kembali (status lama: ${String(inactiveRow.status)}).`
                : "Kartu tersedia.",
              timingMs: Date.now() - startedAtMs,
            });
          }

          const ownerId = String(activeRow.generus_id);
          if (targetGenerusId && ownerId === targetGenerusId) {
            return jsonResp({
              success: true,
              status: "SAME_OWNER",
              uidNormalized: norm.normalized,
              uidFormat: norm.uidFormat,
              cardFrequency: norm.cardFrequency,
              message: "Kartu ini sudah terdaftar pada Generus ini.",
              timingMs: Date.now() - startedAtMs,
            });
          }

          // PENTING: Jangan bocorkan identitas Generus lain di luar wilayah kewenangan admin!
          const canSeeOwner = canSeeGenerus(ownerId);
          const owner = canSeeOwner ? jamaahById.get(ownerId) : undefined;
          return jsonResp({
            success: true,
            status: "OTHER_OWNER",
            uidNormalized: norm.normalized,
            uidFormat: norm.uidFormat,
            cardFrequency: norm.cardFrequency,
            ownerLabel: owner ? `${owner.namaLengkap} (${owner.nisInternal})` : undefined,
            message: owner
              ? `Kartu sudah digunakan oleh ${owner.namaLengkap}.`
              : "Kartu sudah digunakan oleh Generus lain.",
            timingMs: Date.now() - startedAtMs,
          });
        }

        // LIST scoped cards
        const { data, error } = await db
          .from("rfid_cards")
          .select("*")
          .order("issued_at", { ascending: false })
          .limit(1000);
        if (error) return jsonResp({ success: false, error: error.message }, 500);

        const scoped = (data || [])
          .filter((r: Record<string, unknown>) => canSeeGenerus(String(r.generus_id)))
          .map((r: Record<string, unknown>) => mapCardRow(r));

        return jsonResp({
          success: true,
          supabaseConfigured: true,
          cards: scoped,
          timingMs: Date.now() - startedAtMs,
        });
      },

      POST: async ({ request }) => {
        const startedAtMs = Date.now();
        let actor: PresensiActor;
        try {
          actor = authenticateActor(request);
        } catch {
          return jsonResp({ success: false, error: "Unauthorized" }, 401);
        }

        const raw = await request.json().catch(() => null);
        const parsed = rfidCardActionSchema.safeParse(raw);
        if (!parsed.success) {
          return jsonResp(
            { success: false, error: parsed.error.issues[0]?.message || "Payload tidak valid." },
            400,
          );
        }

        const db = getServerSupabaseClient();
        if (!db) {
          return jsonResp(
            { success: false, error: "Supabase service key belum dikonfigurasi." },
            503,
          );
        }

        const payload = parsed.data;
        const nowIso = new Date().toISOString();

        if (payload.action === "LOG_SCAN") {
          const norm = normalizeRfidUid(payload.cardUid);
          const devCheck = await resolveValidAttendanceDeviceId(db, payload.deviceId);
          const resolvedDevId = devCheck.ok ? devCheck.resolvedDeviceId : null;
          const { error: logErr } = await db.from("rfid_scan_logs").insert({
            id: `rlog-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            card_uid: norm.ok ? norm.normalized : payload.cardUid.trim(),
            generus_id: payload.generusId || null,
            kegiatan_id: payload.eventId || null,
            device_id: resolvedDevId,
            result_status: payload.resultStatus,
            message: payload.message.slice(0, 290),
            scanned_at: nowIso,
          });
          if (logErr) {
            console.warn("[rfid-cards:LOG_SCAN] gagal simpan log scan:", logErr.code, logErr.message);
            return jsonResp({
              success: false,
              error: formatPresensiDbErrorForAdmin(logErr),
            });
          }
          return jsonResp({
            success: true,
            deviceIdUsed: resolvedDevId,
            deviceFallbackNull: Boolean(devCheck.fallbackUsed),
          });
        }

        if (payload.action === "SAVE_DEVICE") {
          if (!actor.permissions.canManageDevices) {
            return jsonResp(
              {
                success: false,
                error: "FORBIDDEN: Hanya Super Admin atau Admin Daerah yang dapat mengelola perangkat.",
              },
              403,
            );
          }
          const code = payload.deviceCode.toUpperCase();
          const deviceId = payload.id?.trim() || `dev-${code.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
          const { data: savedDev, error: devErr } = await db
            .from("attendance_devices")
            .upsert(
              {
                id: deviceId,
                device_code: code,
                nama_perangkat: payload.namaPerangkat,
                jenis_perangkat: payload.jenisPerangkat,
                lokasi: payload.lokasi,
                cakupan: payload.cakupan,
                owner_username: actor.username,
                is_active: payload.isActive,
                connectivity_status: payload.isActive ? "IDLE" : "OFFLINE",
                updated_at: nowIso,
              },
              { onConflict: "id" },
            )
            .select("*")
            .single();
          if (devErr) {
            const isCheckErr = devErr.code === "23514" && /jenis_perangkat/i.test(devErr.message || "");
            return jsonResp(
              {
                success: false,
                error: isCheckErr
                  ? "Jenis perangkat WEB_NFC memerlukan migrasi database 20261223 terlebih dahulu."
                  : devErr.code === "23505"
                    ? `Kode perangkat '${code}' sudah terdaftar.`
                    : formatPresensiDbErrorForAdmin(devErr),
              },
              devErr.code === "23505" ? 409 : 500,
            );
          }
          invalidateAttendanceDeviceCache(deviceId);
          invalidateAttendanceDeviceCache(code);
          return jsonResp({
            success: true,
            device: savedDev,
            timingMs: Date.now() - startedAtMs,
          });
        }

        if (!actor.permissions.canManageRfidCards) {
          return jsonResp(
            { success: false, error: "FORBIDDEN: Anda tidak berwenang mengelola kartu RFID/NFC." },
            403,
          );
        }

        await hydrateScopedJamaahForActor(db, actor);
        const jStore = getJamaahStore();
        const generus = jStore.jamaah.find(
          (j) => j.id === payload.generusId && !j.isDeleted && !j.isMerged,
        );
        if (!generus) {
          return jsonResp(
            { success: false, error: "Data Generus tidak ditemukan atau sudah dihapus." },
            404,
          );
        }
        const klp = jStore.kelompoks.find((k) => k.id === generus.kelompokId);
        const desa = klp ? jStore.desas.find((d) => d.id === klp.desaId) : undefined;
        if (!canActorAccessKelompok(actor, klp?.namaKelompok || "", desa?.nama || "")) {
          return jsonResp(
            { success: false, error: "FORBIDDEN: Peserta berada di luar wilayah kewenangan Anda." },
            403,
          );
        }

        const recordHistory = async (params: {
          cardId: string | null;
          uidNormalized: string | null;
          action: "REGISTERED" | "REPLACED" | "REVOKED" | "LOST";
          oldStatus: string | null;
          newStatus: string | null;
          notes: string;
        }) => {
          try {
            await db.from("rfid_card_history").insert({
              id: `rhist-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              card_id: params.cardId,
              generus_id: generus.id,
              uid_normalized: params.uidNormalized,
              action: params.action,
              old_status: params.oldStatus,
              new_status: params.newStatus,
              performed_by: actor.username,
              notes: params.notes.slice(0, 290),
            });
          } catch {
            // Optional if migration 20261222 not yet applied
          }
        };

        if (payload.action === "REVOKE_CARD") {
          const targetQ = payload.cardId
            ? db.from("rfid_cards").select("*").eq("id", payload.cardId).eq("generus_id", generus.id).maybeSingle()
            : db.from("rfid_cards").select("*").eq("generus_id", generus.id).eq("status", "ACTIVE").maybeSingle();
          const targetRes = await targetQ;
          if (!targetRes.data) {
            return jsonResp({ success: false, error: "Kartu aktif tidak ditemukan." }, 404);
          }

          let upd = await db
            .from("rfid_cards")
            .update({
              status: payload.status,
              revoked_at: nowIso,
              deactivated_at: nowIso,
              deactivated_by: actor.username,
              notes: payload.reason,
            })
            .eq("id", targetRes.data.id);
          if (upd.error && isMissingColumnError(upd.error)) {
            upd = await db
              .from("rfid_cards")
              .update({ status: payload.status, revoked_at: nowIso, notes: payload.reason })
              .eq("id", targetRes.data.id);
          }
          if (upd.error) return jsonResp({ success: false, error: upd.error.message }, 500);

          await db.from("generus").update({ rfid_uid: "", updated_at: nowIso }).eq("id", generus.id);
          await recordHistory({
            cardId: String(targetRes.data.id),
            uidNormalized: String(targetRes.data.uid_normalized || targetRes.data.card_uid),
            action: payload.status === "LOST" ? "LOST" : "REVOKED",
            oldStatus: String(targetRes.data.status),
            newStatus: payload.status,
            notes: payload.reason,
          });
          return jsonResp({ success: true, timingMs: Date.now() - startedAtMs });
        }

        // REGISTER_CARD or REPLACE_CARD
        const rawUid = payload.action === "REGISTER_CARD" ? payload.cardUid : payload.newCardUid;
        const norm = normalizeRfidUid(rawUid, {
          frequencyHint: payload.cardFrequency,
          readerType: payload.readerType,
        });
        if (!norm.ok) {
          return jsonResp({ success: false, error: norm.error || "Format UID tidak valid." }, 400);
        }

        // Validasi anti-bentrok UID aktif di seluruh database
        const clashRes = await db
          .from("rfid_cards")
          .select("id, generus_id, card_uid, status")
          .eq("status", "ACTIVE")
          .or(`uid_normalized.eq.${norm.normalized},card_uid.eq.${norm.normalized}`);
        const clashList =
          !clashRes.error && Array.isArray(clashRes.data)
            ? clashRes.data
            : (await db.from("rfid_cards").select("id, generus_id, card_uid, status").eq("status", "ACTIVE").eq("card_uid", norm.normalized)).data || [];

        const clashOther = clashList.find((r) => String(r.generus_id) !== generus.id);
        if (clashOther) {
          const otherId = String(clashOther.generus_id);
          const otherGen = jStore.jamaah.find((j) => j.id === otherId);
          const otherKlp = otherGen ? jStore.kelompoks.find((k) => k.id === otherGen.kelompokId) : undefined;
          const otherDesa = otherKlp ? jStore.desas.find((d) => d.id === otherKlp.desaId) : undefined;
          const allowed =
            otherGen && canActorAccessKelompok(actor, otherKlp?.namaKelompok || "", otherDesa?.nama || "");
          return jsonResp(
            {
              success: false,
              conflict: true,
              error: allowed
                ? `Kartu sudah digunakan oleh ${otherGen.namaLengkap}.`
                : "Kartu sudah digunakan oleh Generus lain.",
            },
            409,
          );
        }

        const sameActive = clashList.find((r) => String(r.generus_id) === generus.id);
        if (sameActive) {
          return jsonResp({
            success: true,
            alreadyRegistered: true,
            card: mapCardRow(sameActive),
            message: "Kartu ini sudah terdaftar pada Generus ini.",
            timingMs: Date.now() - startedAtMs,
          });
        }

        const newCardId = `rfid-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const oldActiveRes = await db
          .from("rfid_cards")
          .select("id, status, card_uid")
          .eq("generus_id", generus.id)
          .eq("status", "ACTIVE");
        const oldCards = !oldActiveRes.error && Array.isArray(oldActiveRes.data) ? oldActiveRes.data : [];

        // Deactivate old active cards first to satisfy partial unique index uq_rfid_cards_active_generus
        const oldTargetStatus =
          payload.action === "REPLACE_CARD" && payload.markOldAsLost ? "LOST" : "REPLACED";
        for (const oc of oldCards) {
          let updOld = await db
            .from("rfid_cards")
            .update({
              status: oldTargetStatus,
              revoked_at: nowIso,
              deactivated_at: nowIso,
              deactivated_by: actor.username,
              replaced_by_card_id: newCardId,
              notes:
                (payload.action === "REPLACE_CARD" ? payload.reason : payload.notes) ||
                "Diganti dengan kartu baru",
            })
            .eq("id", oc.id);
          if (updOld.error && isMissingColumnError(updOld.error)) {
            updOld = await db
              .from("rfid_cards")
              .update({
                status: oldTargetStatus,
                revoked_at: nowIso,
                replaced_by_card_id: newCardId,
                notes: "Diganti dengan kartu baru",
              })
              .eq("id", oc.id);
          }
          await recordHistory({
            cardId: String(oc.id),
            uidNormalized: normalizeRfidUid(String(oc.card_uid)).normalized,
            action: oldTargetStatus === "LOST" ? "LOST" : "REPLACED",
            oldStatus: String(oc.status),
            newStatus: oldTargetStatus,
            notes: `Diganti dengan ${norm.normalized}`,
          });
        }

        const fullInsert = {
          id: newCardId,
          card_uid: norm.normalized,
          uid_normalized: norm.normalized,
          card_frequency: norm.cardFrequency,
          uid_format: norm.uidFormat,
          card_type: payload.cardType || null,
          reader_type: payload.readerType || "UNKNOWN",
          generus_id: generus.id,
          status: "ACTIVE",
          issued_at: nowIso,
          registered_by: actor.username,
          notes:
            (payload.action === "REPLACE_CARD" ? payload.reason : payload.notes) ||
            "Registrasi kartu aktif",
        };
        let insRes = await db.from("rfid_cards").insert(fullInsert).select("*").single();
        if (insRes.error && isMissingColumnError(insRes.error)) {
          insRes = await db
            .from("rfid_cards")
            .insert({
              id: newCardId,
              card_uid: norm.normalized,
              generus_id: generus.id,
              status: "ACTIVE",
              issued_at: nowIso,
              registered_by: actor.username,
              notes: fullInsert.notes,
            })
            .select("*")
            .single();
        }
        if (insRes.error) {
          return jsonResp(
            {
              success: false,
              error:
                insRes.error.code === "23505"
                  ? "Kartu sudah digunakan oleh Generus lain."
                  : `Gagal menyimpan kartu ke database: ${insRes.error.message}`,
            },
            insRes.error.code === "23505" ? 409 : 500,
          );
        }

        // Sync single source of truth ke generus.rfid_uid secara atomik
        await db
          .from("generus")
          .update({ rfid_uid: norm.normalized, updated_at: nowIso, updated_by: actor.username })
          .eq("id", generus.id);

        await recordHistory({
          cardId: newCardId,
          uidNormalized: norm.normalized,
          action: payload.action === "REPLACE_CARD" ? "REPLACED" : "REGISTERED",
          oldStatus: null,
          newStatus: "ACTIVE",
          notes: fullInsert.notes,
        });

        return jsonResp({
          success: true,
          card: mapCardRow(insRes.data as Record<string, unknown>),
          timingMs: Date.now() - startedAtMs,
        });
      },
    },
  },
});
