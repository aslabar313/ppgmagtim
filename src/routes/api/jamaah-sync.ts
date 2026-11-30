// ============================================================================
// SERVER API ROUTE: /api/jamaah-sync
// Server-Side Authorization, Zod Input Validation, Supabase Sync & Archive
// ============================================================================

import { createFileRoute } from "@tanstack/react-router";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { getUserDetails } from "@/lib/mockData";
import {
  addDesaInternal,
  addKelompok,
  canAccessDesa,
  canAccessKelompok,
  changeJamaahStatus,
  createJamaahRecord,
  getJamaahStore,
  isGlobalOrDaerahAdmin,
  isSuperadminActor,
  mergeRemoteJamaahStore,
  renameDesaInternal,
  resolveJamaahActor,
  saveJamaahStore,
  setKelompokActiveStatus,
  transferJamaahGroup,
  updateJamaahBiodata,
  updateKelompokMaster,
} from "@/lib/jamaah/jamaahService";
import {
  dismissDuplicateCandidate,
  mergeDuplicateJamaah,
} from "@/lib/jamaah/dataQualityEngine";
import {
  base64ToUint8,
  deleteArchiveBySuperadmin,
  getScopedReportArchives,
  publishAndArchiveReport,
} from "@/lib/jamaah/reportingEngine";
import type { JamaahActorContext, JamaahFullStore } from "@/lib/jamaah/types";

// Never hardcode service_role secrets in source code; read strictly from server env.
function getServerSupabaseClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL || process.env.MONEV_SUPABASE_URL || "";
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.MONEV_SUPABASE_SERVICE_ROLE_KEY || "";
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

let dbRetryAfterMs = 0;

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function authenticateServerActor(username?: string | null): JamaahActorContext {
  const clean = (username || "").trim();
  if (!clean) {
    throw new Error("UNAUTHORIZED: Identitas pengguna wajib disertakan.");
  }
  const details = getUserDetails(clean);
  if (!details) {
    throw new Error(`UNAUTHORIZED: Pengguna '${clean}' tidak terdaftar pada sistem.`);
  }
  return resolveJamaahActor(details.username, details.role, details.scope);
}

const syncActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("SYNC_SNAPSHOT"),
    username: z.string().min(1),
  }),
  z.object({
    action: z.literal("CREATE_JAMAAH"),
    username: z.string().min(1),
    data: z.object({
      namaLengkap: z.string().min(2).max(120),
      nisInternal: z.string().max(40).optional(),
      kelompokId: z.string().min(1),
      jenisKelamin: z.enum(["Laki-laki", "Perempuan"]),
      tanggalLahir: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      alamat: z.string().max(500).optional(),
      namaOrangTua: z.string().max(120).optional(),
      whatsappOrangTua: z.string().max(25).optional(),
      namaSekolah: z.string().max(150).optional(),
      kelas: z.string().max(50).optional(),
      statusJamaah: z
        .enum([
          "Aktif",
          "Tidak aktif",
          "Pindah kelompok",
          "Pindah wilayah",
          "Meninggal dunia",
          "Keluar dari organisasi",
        ])
        .optional(),
      rfidUid: z.string().max(50).optional(),
      catatan: z.string().max(1000).optional(),
    }),
  }),
  z.object({
    action: z.literal("UPDATE_JAMAAH"),
    username: z.string().min(1),
    generusId: z.string().min(1),
    reason: z.string().max(300).optional(),
    updates: z.object({
      namaLengkap: z.string().min(2).max(120).optional(),
      nisInternal: z.string().max(40).optional(),
      jenisKelamin: z.enum(["Laki-laki", "Perempuan"]).optional(),
      tanggalLahir: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      alamat: z.string().max(500).optional(),
      namaOrangTua: z.string().max(120).optional(),
      whatsappOrangTua: z.string().max(25).optional(),
      namaSekolah: z.string().max(150).optional(),
      kelas: z.string().max(50).optional(),
      rfidUid: z.string().max(50).optional(),
      catatan: z.string().max(1000).optional(),
    }),
  }),
  z.object({
    action: z.literal("CHANGE_STATUS"),
    username: z.string().min(1),
    generusId: z.string().min(1),
    newStatus: z.enum([
      "Aktif",
      "Tidak aktif",
      "Pindah kelompok",
      "Pindah wilayah",
      "Meninggal dunia",
      "Keluar dari organisasi",
    ]),
    effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    reason: z.string().max(300).optional(),
  }),
  z.object({
    action: z.literal("TRANSFER_GROUP"),
    username: z.string().min(1),
    generusId: z.string().min(1),
    targetKelompokId: z.string().min(1),
    effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    reason: z.string().max(300).optional(),
  }),
  z.object({
    action: z.literal("WILAYAH_OP"),
    username: z.string().min(1),
    op: z.enum(["ADD_DESA", "RENAME_DESA", "ADD_KELOMPOK", "UPDATE_KELOMPOK", "TOGGLE_KELOMPOK"]),
    desaId: z.string().optional(),
    kelompokId: z.string().optional(),
    nama: z.string().max(120).optional(),
    kode: z.string().max(20).optional(),
    isActive: z.boolean().optional(),
    reason: z.string().max(300).optional(),
  }),
  z.object({
    action: z.literal("PUBLISH_ARCHIVE"),
    username: z.string().min(1),
    reportType: z.enum([
      "DAFTAR_INDUK",
      "DAFTAR_PER_KELOMPOK",
      "BIODATA_INDIVIDU",
      "DAFTAR_USIA",
      "DAFTAR_PENDIDIKAN",
      "REKAPITULASI_JUMLAH",
      "LAPORAN_PERUBAHAN",
      "DATA_BELUM_LENGKAP",
    ]),
    format: z.enum(["PDF", "XLSX", "CSV"]),
    filter: z.any(),
    templateId: z.string().optional(),
    customTitle: z.string().max(200).optional(),
  }),
  z.object({
    action: z.literal("DELETE_ARCHIVE"),
    username: z.string().min(1),
    archiveId: z.string().min(1),
    confirmationText: z.string().min(1),
    reason: z.string().min(5).max(500),
  }),
  z.object({
    action: z.literal("MERGE_DUPLICATE"),
    username: z.string().min(1),
    issueId: z.string().min(1),
    primaryId: z.string().min(1),
    secondaryId: z.string().min(1),
    reason: z.string().max(400).optional(),
  }),
  z.object({
    action: z.literal("DISMISS_DUPLICATE"),
    username: z.string().min(1),
    issueId: z.string().min(1),
    notes: z.string().max(400).optional(),
  }),
]);

function withTimeout<T>(promise: PromiseLike<T>, ms = 3000): Promise<T> {
  return Promise.race([
    Promise.resolve(promise),
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error("DB Timeout")), ms)),
  ]);
}

async function loadStoreFromSupabaseIfConfigured(): Promise<{ synced: boolean; warning?: string }> {
  if (Date.now() < dbRetryAfterMs) {
    return { synced: false, warning: "Database backoff active; using cached store." };
  }
  const client = getServerSupabaseClient();
  if (!client) {
    return { synced: false, warning: "SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi di server." };
  }
  try {
    const { data, error } = await withTimeout(
      client
        .from("jamaah_state_store")
        .select("payload, updated_at")
        .eq("key", "jamaah_main_state")
        .maybeSingle(),
      2500
    );
    if (error) {
      dbRetryAfterMs = Date.now() + 60_000;
      return { synced: false, warning: error.message };
    }
    if (data && data.payload && typeof data.payload === "object") {
      mergeRemoteJamaahStore(data.payload as Partial<JamaahFullStore>);
    }
    return { synced: true };
  } catch (err) {
    dbRetryAfterMs = Date.now() + 60_000;
    return { synced: false, warning: err instanceof Error ? err.message : "Load from Supabase failed" };
  }
}

async function persistStoreToSupabaseIfConfigured(
  store: JamaahFullStore,
  actor: JamaahActorContext
): Promise<{ synced: boolean; warning?: string }> {
  if (Date.now() < dbRetryAfterMs) {
    return { synced: false, warning: "Database backoff active; saved in server store." };
  }
  const client = getServerSupabaseClient();
  if (!client) {
    return { synced: false, warning: "Server SUPABASE_SERVICE_ROLE_KEY not configured; using local/server store." };
  }
  try {
    const { error } = await withTimeout(
      client.from("jamaah_state_store").upsert(
        {
          key: "jamaah_main_state",
          payload: store,
          updated_by: actor.username,
          updated_role: actor.role,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "key" }
      ),
      3000
    );
    if (error) {
      dbRetryAfterMs = Date.now() + 60_000;
      return { synced: false, warning: error.message };
    }

    // Best-effort relational mirror to normalized tables (non-blocking)
    try {
      if (store.daerah.length > 0) {
        await client.from("daerah").upsert(
          store.daerah.map((d) => ({
            id: d.id,
            nama: d.nama,
            kode: d.kode,
            is_active: d.isActive,
            updated_at: d.updatedAt,
          })),
          { onConflict: "id" }
        );
      }
      if (store.desas.length > 0) {
        await client.from("desa_internal").upsert(
          store.desas.map((d) => ({
            id: d.id,
            daerah_id: d.daerahId,
            nama: d.nama,
            kode: d.kode,
            urutan: d.urutan,
            is_active: d.isActive,
            updated_at: d.updatedAt,
          })),
          { onConflict: "id" }
        );
      }
      if (store.kelompoks.length > 0) {
        await client.from("tpq_kelompok").upsert(
          store.kelompoks.map((k) => ({
            id: k.id,
            desa_id: k.desaId,
            nama_kelompok: k.namaKelompok,
            kode: k.kode,
            alamat: k.alamat,
            koordinat_maps: k.koordinatMaps,
            is_active: k.isActive,
            archived_at: k.archivedAt,
            archived_by: k.archivedBy,
            updated_at: k.updatedAt,
          })),
          { onConflict: "id" }
        );
      }
      if (store.jamaah.length > 0) {
        await client.from("generus").upsert(
          store.jamaah.map((j) => ({
            id: j.id,
            nis_internal: j.nisInternal,
            kelompok_id: j.kelompokId,
            nama_lengkap: j.namaLengkap,
            jenis_kelamin: j.jenisKelamin,
            tanggal_lahir: j.tanggalLahir || null,
            alamat: j.alamat || "",
            nama_orang_tua: j.namaOrangTua || "",
            whatsapp_orang_tua: j.whatsappOrangTua || "",
            nama_sekolah: j.namaSekolah || null,
            kelas: j.kelas || null,
            status_jamaah: j.statusJamaah,
            rfid_uid: j.rfidUid || null,
            catatan: j.catatan || "",
            foto_url: j.fotoUrl || "",
            merged_into_id: j.mergedIntoId || null,
            is_merged: Boolean(j.isMerged),
            updated_at: j.updatedAt,
            created_by: j.createdBy || null,
            updated_by: j.updatedBy || null,
          })),
          { onConflict: "id" }
        );
      }
    } catch {
      // Non-blocking: jamaah_state_store already persisted
    }

    return { synced: true };
  } catch (err) {
    dbRetryAfterMs = Date.now() + 60_000;
    return { synced: false, warning: err instanceof Error ? err.message : "Sync failed" };
  }
}

export const Route = createFileRoute("/api/jamaah-sync")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const url = new URL(request.url);
          const username = url.searchParams.get("username");
          let actor: JamaahActorContext;
          try {
            actor = authenticateServerActor(username);
          } catch (err) {
            return jsonResponse(
              { success: false, error: err instanceof Error ? err.message : "Unauthorized" },
              401
            );
          }

          const dbSync = await loadStoreFromSupabaseIfConfigured();
          const store = getJamaahStore();
          const scopedDesas = store.desas.filter((d) => canAccessDesa(actor, d));
          const scopedKelompoks = store.kelompoks.filter((k) => canAccessKelompok(actor, k, store.desas));
          const allowedKlpIds = new Set(scopedKelompoks.map((k) => k.id));
          const scopedJamaah = store.jamaah.filter((j) => !j.isMerged && allowedKlpIds.has(j.kelompokId));
          const scopedMutations = isGlobalOrDaerahAdmin(actor)
            ? store.mutations
            : store.mutations.filter(
                (m) =>
                  (m.previousKelompokId && allowedKlpIds.has(m.previousKelompokId)) ||
                  (m.targetKelompokId && allowedKlpIds.has(m.targetKelompokId))
              );
          const scopedArchives = getScopedReportArchives(actor).map((a) => ({
            ...a,
            fileBase64Content: undefined, // avoid large payload on list
          }));

          return jsonResponse({
            success: true,
            actor: {
              username: actor.username,
              role: actor.role,
              scope: actor.scope,
              level: actor.level,
            },
            dbSync,
            data: {
              desas: scopedDesas,
              kelompoks: scopedKelompoks,
              jamaah: scopedJamaah,
              mutations: scopedMutations,
              archives: scopedArchives,
              updatedAt: store.updatedAt,
            },
          });
        } catch (err) {
          return jsonResponse(
            { success: false, error: err instanceof Error ? err.message : "Internal Server Error" },
            500
          );
        }
      },

      POST: async ({ request }) => {
        try {
          const rawBody = await request.json();
          const parsed = syncActionSchema.safeParse(rawBody);
          if (!parsed.success) {
            return jsonResponse(
              {
                success: false,
                error: parsed.error.errors[0]?.message || "Payload tidak valid",
              },
              400
            );
          }

          const input = parsed.data;
          let actor: JamaahActorContext;
          try {
            actor = authenticateServerActor(input.username);
          } catch (err) {
            return jsonResponse(
              { success: false, error: err instanceof Error ? err.message : "Unauthorized" },
              401
            );
          }

          await loadStoreFromSupabaseIfConfigured();
          let result: unknown = null;

          switch (input.action) {
            case "SYNC_SNAPSHOT": {
              result = { ok: true };
              break;
            }
            case "CREATE_JAMAAH": {
              result = createJamaahRecord(actor, input.data);
              break;
            }
            case "UPDATE_JAMAAH": {
              result = updateJamaahBiodata(actor, input.generusId, input.updates, input.reason);
              break;
            }
            case "CHANGE_STATUS": {
              result = changeJamaahStatus(actor, {
                generusId: input.generusId,
                newStatus: input.newStatus,
                effectiveDate: input.effectiveDate,
                reason: input.reason,
              });
              break;
            }
            case "TRANSFER_GROUP": {
              result = transferJamaahGroup(actor, {
                generusId: input.generusId,
                targetKelompokId: input.targetKelompokId,
                effectiveDate: input.effectiveDate,
                reason: input.reason,
              });
              break;
            }
            case "WILAYAH_OP": {
              if (!isSuperadminActor(actor)) {
                return jsonResponse({ success: false, error: "Forbidden (403): Hanya Superadmin." }, 403);
              }
              if (input.op === "ADD_DESA") result = addDesaInternal(actor, { nama: input.nama || "", kode: input.kode });
              else if (input.op === "RENAME_DESA") result = renameDesaInternal(actor, input.desaId || "", input.nama || "");
              else if (input.op === "ADD_KELOMPOK") result = addKelompok(actor, { desaId: input.desaId || "", namaKelompok: input.nama || "", kode: input.kode });
              else if (input.op === "UPDATE_KELOMPOK") result = updateKelompokMaster(actor, input.kelompokId || "", { namaKelompok: input.nama, desaId: input.desaId, reason: input.reason });
              else if (input.op === "TOGGLE_KELOMPOK") result = setKelompokActiveStatus(actor, input.kelompokId || "", Boolean(input.isActive), input.reason);
              break;
            }
            case "PUBLISH_ARCHIVE": {
              const published = await publishAndArchiveReport(actor, {
                reportType: input.reportType,
                format: input.format,
                filter: input.filter,
                templateId: input.templateId,
                customTitle: input.customTitle,
              });

              // Upload binary to Supabase Storage bucket when configured
              const client = getServerSupabaseClient();
              if (client && published.archive.storagePath) {
                try {
                  await client.storage
                    .from("report-archives")
                    .upload(published.archive.storagePath, base64ToUint8(published.archive.fileBase64Content || ""), {
                      contentType: published.mimeType,
                      upsert: false,
                    });
                } catch {
                  // Non-blocking fallback: snapshot & base64 are already safely stored
                }
              }
              result = { archiveId: published.archive.id, checksum: published.archive.fileChecksumSha256 };
              break;
            }
            case "DELETE_ARCHIVE": {
              deleteArchiveBySuperadmin(actor, input.archiveId, input.confirmationText, input.reason);
              result = { deleted: input.archiveId };
              break;
            }
            case "MERGE_DUPLICATE": {
              result = mergeDuplicateJamaah(actor, {
                issueId: input.issueId,
                primaryId: input.primaryId,
                secondaryId: input.secondaryId,
                reason: input.reason,
              });
              break;
            }
            case "DISMISS_DUPLICATE": {
              dismissDuplicateCandidate(actor, input.issueId, input.notes);
              result = { dismissed: input.issueId };
              break;
            }
          }

          const latestStore = getJamaahStore();
          saveJamaahStore(latestStore);
          const dbSync = await persistStoreToSupabaseIfConfigured(latestStore, actor);

          return jsonResponse({
            success: true,
            result,
            dbSync,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Bad Request";
          const status = msg.startsWith("DENY:") ? 403 : msg.startsWith("UNAUTHORIZED:") ? 401 : 400;
          return jsonResponse({ success: false, error: msg }, status);
        }
      },
    },
  },
});
