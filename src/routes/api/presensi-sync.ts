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
  canActorAccessKelompok,
  resolvePresensiActor,
  type PresensiActor,
} from "@/lib/presensi/rbac";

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
  statusKehadiran: z.enum([
    "HADIR",
    "TERLAMBAT",
    "IZIN",
    "SAKIT",
    "ALPA",
    "BELUM_ADA_KETERANGAN",
  ]),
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
]);

function getServerSupabaseClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL || process.env.MONEV_SUPABASE_URL || "";
  const serviceKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.MONEV_SUPABASE_SERVICE_ROLE_KEY ||
    "";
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
  status: z.infer<typeof transactionSchema>["statusKehadiran"]
): "Hadir" | "Izin" | "Sakit" | "Alfa" {
  if (status === "HADIR" || status === "TERLAMBAT") return "Hadir";
  if (status === "IZIN") return "Izin";
  if (status === "SAKIT") return "Sakit";
  return "Alfa";
}

export const Route = createFileRoute("/api/presensi-sync")({
  server: {
    handlers: {
      GET: async () => {
        const db = getServerSupabaseClient();
        return jsonResponse({
          status: "active",
          supabaseConfigured: Boolean(db),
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
              400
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
              401
            );
          }

          if (!actor.permissions.canOperateAttendance) {
            return jsonResponse(
              {
                success: false,
                error: "FORBIDDEN: Peran Anda tidak memiliki hak mencatat presensi.",
              },
              403
            );
          }

          const rows =
            parsed.data.action === "UPSERT_ATTENDANCE"
              ? [parsed.data.transaction]
              : parsed.data.transactions;

          // Server-side scope verification per participant location
          for (const row of rows) {
            if (
              !canActorAccessKelompok(
                actor,
                row.namaKelompokAtTime,
                row.namaDesaAtTime
              )
            ) {
              return jsonResponse(
                {
                  success: false,
                  error: `FORBIDDEN: Akses lintas wilayah ditolak untuk '${row.namaKelompokAtTime}'.`,
                },
                403
              );
            }
          }

          const db = getServerSupabaseClient();
          if (!db) {
            return jsonResponse({
              success: true,
              dbSynced: false,
              syncedKeys: [],
              warning:
                "SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi di server; transaksi tetap aman di penyimpanan lokal terverifikasi.",
            });
          }

          // Map to Agent 1's public.presensi schema
          const dbRows = rows
            .filter((r) => r.statusKehadiran !== "BELUM_ADA_KETERANGAN")
            .map((r) => ({
              id: r.id,
              generus_id: r.participantId,
              kegiatan_id: null as string | null,
              kelompok_id_at_time: r.kelompokIdAtTime,
              desa_id_at_time: r.desaIdAtTime,
              tanggal: r.tanggal,
              jenis_pengajian: r.eventId,
              status_kehadiran: mapStatusToLegacyDbStatus(r.statusKehadiran),
              is_terlambat: r.isTerlambat,
              menit_terlambat: r.menitTerlambat,
              waktu_tap: r.waktuTap || null,
              sumber_presensi: r.attendanceMethod,
              keterangan: r.keterangan,
              recorded_by: actor.username,
            }));

          if (dbRows.length === 0) {
            return jsonResponse({
              success: true,
              dbSynced: true,
              syncedKeys: rows.map((r) => r.idempotencyKey),
            });
          }

          const { error } = await db
            .from("presensi")
            .upsert(dbRows, { onConflict: "generus_id,tanggal,jenis_pengajian" });

          if (error) {
            return jsonResponse({
              success: true,
              dbSynced: false,
              syncedKeys: [],
              warning: `Sinkronisasi Supabase tertunda (${error.message}). Pastikan migrasi DB Agent 1 telah dijalankan.`,
            });
          }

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
            500
          );
        }
      },
    },
  },
});
