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
  canMutateJamaah,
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
  executeJamaahBulkImport,
  getScopedImportBatches,
} from "@/lib/jamaah/importService";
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
      id: z.string().max(80).optional(),
      namaLengkap: z.string().min(2).max(120),
      nisInternal: z.string().max(40).optional(),
      kelompokId: z.string().min(1),
      jenisKelamin: z.enum(["Laki-laki", "Perempuan"]),
      tanggalLahir: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal(""), z.null()]).optional(),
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
      tanggalLahir: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal(""), z.null()]).optional(),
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
  z.object({
    action: z.literal("BULK_IMPORT_JAMAAH"),
    username: z.string().min(1),
    idempotencyKey: z.string().min(8).max(120),
    fileName: z.string().min(1).max(260),
    fileType: z.enum(["EXCEL", "CSV", "PDF", "IMAGE"]),
    fileMime: z.string().max(120).optional(),
    fileSizeBytes: z.number().int().min(1).max(25 * 1024 * 1024),
    fileChecksumSha256: z.string().max(128).optional(),
    sourceInfo: z.record(z.unknown()).optional(),
    totalRowsRead: z.number().int().min(0),
    allowInactiveGroupOverride: z.boolean().optional(),
    sourceFileBase64: z.string().max(10 * 1024 * 1024).optional(),
    rows: z
      .array(
        z.object({
          rowIndex: z.number().int().min(1),
          sourcePageOrSheet: z.string().max(120).optional(),
          included: z.boolean().optional(),
          duplicateClass: z.enum(["NEW", "POSSIBLE", "STRONG"]).optional(),
          duplicateAction: z.enum(["IMPORT_AS_NEW", "SKIP", "UPDATE_EXISTING"]).optional(),
          targetExistingId: z.string().nullable().optional(),
          namaLengkap: z.string().max(160),
          jenisKelamin: z.string().max(30),
          tanggalLahir: z.string().max(30).optional().default(""),
          desaId: z.string().max(80).optional(),
          kelompokId: z.string().max(80),
          namaSekolah: z.string().max(150).optional(),
          pendidikan: z.string().max(60).optional(),
          kelas: z.string().max(50).optional(),
          statusJamaah: z.string().max(40).optional(),
          whatsappOrangTua: z.string().max(30).optional(),
          alamat: z.string().max(500).optional(),
          namaOrangTua: z.string().max(120).optional(),
          nisInternal: z.string().max(40).optional(),
          rfidUid: z.string().max(50).optional(),
          catatan: z.string().max(1000).optional(),
        })
      )
      .min(1)
      .max(2000),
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
      6000
    );
    if (error) {
      dbRetryAfterMs = Date.now() + 10_000;
      return { synced: false, warning: error.message };
    }
    if (data && data.payload && typeof data.payload === "object") {
      mergeRemoteJamaahStore(data.payload as Partial<JamaahFullStore>);
    }

    // Also pull authoritative relational rows from public.generus & import batches
    try {
      const { data: genRows, error: genErr } = await withTimeout(
        client.from("generus").select("*").limit(5000),
        6000
      );
      if (!genErr && Array.isArray(genRows) && genRows.length > 0) {
        mergeRemoteJamaahStore({
          jamaah: genRows.map((g: Record<string, unknown>) => ({
            id: String(g.id),
            nisInternal: String(g.nis_internal || ""),
            kelompokId: String(g.kelompok_id),
            namaLengkap: String(g.nama_lengkap),
            jenisKelamin: (g.jenis_kelamin === "Perempuan" ? "Perempuan" : "Laki-laki") as "Laki-laki" | "Perempuan",
            tanggalLahir: g.tanggal_lahir ? String(g.tanggal_lahir).slice(0, 10) : "",
            alamat: String(g.alamat || ""),
            namaOrangTua: String(g.nama_orang_tua || ""),
            whatsappOrangTua: String(g.whatsapp_orang_tua || ""),
            namaSekolah: g.nama_sekolah ? String(g.nama_sekolah) : undefined,
            kelas: g.kelas ? String(g.kelas) : undefined,
            statusJamaah: String(g.status_jamaah || "Aktif") as JamaahFullStore["jamaah"][number]["statusJamaah"],
            rfidUid: g.rfid_uid ? String(g.rfid_uid) : undefined,
            catatan: String(g.catatan || ""),
            fotoUrl: String(g.foto_url || ""),
            mergedIntoId: g.merged_into_id ? String(g.merged_into_id) : null,
            isMerged: Boolean(g.is_merged),
            createdAt: String(g.created_at || new Date().toISOString()),
            updatedAt: String(g.updated_at || new Date().toISOString()),
            createdBy: g.created_by ? String(g.created_by) : undefined,
            updatedBy: g.updated_by ? String(g.updated_by) : undefined,
          })),
        });
      }

      const { data: batchRows, error: batchErr } = await withTimeout(
        client.from("jamaah_import_batches").select("*").order("created_at", { ascending: false }).limit(50),
        5000
      );
      if (!batchErr && Array.isArray(batchRows) && batchRows.length > 0) {
        mergeRemoteJamaahStore({
          importBatches: batchRows.map((b: Record<string, unknown>) => ({
            id: String(b.id),
            idempotencyKey: b.idempotency_key ? String(b.idempotency_key) : undefined,
            fileName: String(b.file_name),
            fileType: String(b.file_type) as NonNullable<JamaahFullStore["importBatches"]>[number]["fileType"],
            fileMime: b.file_mime ? String(b.file_mime) : undefined,
            fileSizeBytes: Number(b.file_size_bytes || 0),
            fileChecksumSha256: b.file_checksum_sha256 ? String(b.file_checksum_sha256) : undefined,
            storageBucket: b.storage_bucket ? String(b.storage_bucket) : undefined,
            storagePath: b.storage_path ? String(b.storage_path) : undefined,
            sourceInfo: (b.source_info as Record<string, unknown>) || undefined,
            importedBy: String(b.imported_by),
            importedByRole: String(b.imported_by_role),
            importedByScope: String(b.imported_by_scope),
            totalRowsRead: Number(b.total_rows_read || 0),
            insertedCount: Number(b.inserted_count || 0),
            updatedCount: Number(b.updated_count || 0),
            skippedCount: Number(b.skipped_count || 0),
            failedCount: Number(b.failed_count || 0),
            status: String(b.status) as NonNullable<JamaahFullStore["importBatches"]>[number]["status"],
            errorSummary: Array.isArray(b.error_summary) ? b.error_summary.map(String) : [],
            createdAt: String(b.created_at),
            completedAt: b.completed_at ? String(b.completed_at) : undefined,
            updatedAt: String(b.completed_at || b.created_at),
          })),
        });
      }
    } catch {
      // Non-blocking fallback when relational tables are not yet migrated
    }

    return { synced: true };
  } catch (err) {
    dbRetryAfterMs = Date.now() + 10_000;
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
      6000
    );
    if (error) {
      dbRetryAfterMs = Date.now() + 10_000;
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
          const scopedImportBatches = getScopedImportBatches(actor);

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
              importBatches: scopedImportBatches,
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
              const created = createJamaahRecord(actor, input.data);
              const client = getServerSupabaseClient();
              if (client) {
                const { error: upsertErr } = await withTimeout(
                  client.from("generus").upsert(
                    {
                      id: created.id,
                      nis_internal: created.nisInternal,
                      kelompok_id: created.kelompokId,
                      nama_lengkap: created.namaLengkap,
                      jenis_kelamin: created.jenisKelamin,
                      tanggal_lahir: created.tanggalLahir || null,
                      alamat: created.alamat || "",
                      nama_orang_tua: created.namaOrangTua || "",
                      whatsapp_orang_tua: created.whatsappOrangTua || "",
                      nama_sekolah: created.namaSekolah || null,
                      kelas: created.kelas || null,
                      status_jamaah: created.statusJamaah,
                      rfid_uid: created.rfidUid || null,
                      catatan: created.catatan || "",
                      foto_url: created.fotoUrl || "",
                      merged_into_id: null,
                      is_merged: false,
                      created_at: created.createdAt,
                      updated_at: created.updatedAt,
                      created_by: created.createdBy || actor.username,
                      updated_by: created.updatedBy || actor.username,
                    },
                    { onConflict: "id" }
                  ),
                  5000
                );
                if (upsertErr) {
                  throw new Error(`Gagal menyimpan Generus ke Supabase: ${upsertErr.message}`);
                }
              }
              result = created;
              break;
            }
            case "UPDATE_JAMAAH": {
              const updated = updateJamaahBiodata(actor, input.generusId, input.updates, input.reason);
              const client = getServerSupabaseClient();
              if (client) {
                const { error: upsertErr } = await withTimeout(
                  client.from("generus").upsert(
                    {
                      id: updated.id,
                      nis_internal: updated.nisInternal,
                      kelompok_id: updated.kelompokId,
                      nama_lengkap: updated.namaLengkap,
                      jenis_kelamin: updated.jenisKelamin,
                      tanggal_lahir: updated.tanggalLahir || null,
                      alamat: updated.alamat || "",
                      nama_orang_tua: updated.namaOrangTua || "",
                      whatsapp_orang_tua: updated.whatsappOrangTua || "",
                      nama_sekolah: updated.namaSekolah || null,
                      kelas: updated.kelas || null,
                      status_jamaah: updated.statusJamaah,
                      rfid_uid: updated.rfidUid || null,
                      catatan: updated.catatan || "",
                      foto_url: updated.fotoUrl || "",
                      merged_into_id: updated.mergedIntoId || null,
                      is_merged: Boolean(updated.isMerged),
                      updated_at: updated.updatedAt,
                      updated_by: updated.updatedBy || actor.username,
                    },
                    { onConflict: "id" }
                  ),
                  5000
                );
                if (upsertErr) {
                  throw new Error(`Gagal memperbarui Generus di Supabase: ${upsertErr.message}`);
                }
              }
              result = updated;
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
            case "BULK_IMPORT_JAMAAH": {
              if (!canMutateJamaah(actor)) {
                return jsonResponse(
                  { success: false, error: "DENY: Akun Viewer tidak berwenang mengimpor data." },
                  403
                );
              }

              const client = getServerSupabaseClient();
              let persistedToSupabase = false;
              let supabaseWarning: string | undefined;

              // Check idempotency directly in Supabase first when configured
              if (client) {
                try {
                  const { data: existingBatchRow } = await withTimeout(
                    client
                      .from("jamaah_import_batches")
                      .select("*")
                      .eq("idempotency_key", input.idempotencyKey)
                      .maybeSingle(),
                    2500
                  );
                  if (existingBatchRow && (existingBatchRow.status === "BERHASIL" || existingBatchRow.status === "BERHASIL_SEBAGIAN")) {
                    return jsonResponse({
                      success: true,
                      result: {
                        isDuplicateRetry: true,
                        persistedToSupabase: true,
                        batch: {
                          id: existingBatchRow.id,
                          idempotencyKey: existingBatchRow.idempotency_key,
                          fileName: existingBatchRow.file_name,
                          fileType: existingBatchRow.file_type,
                          fileSizeBytes: existingBatchRow.file_size_bytes,
                          importedBy: existingBatchRow.imported_by,
                          importedByRole: existingBatchRow.imported_by_role,
                          importedByScope: existingBatchRow.imported_by_scope,
                          totalRowsRead: existingBatchRow.total_rows_read,
                          insertedCount: existingBatchRow.inserted_count,
                          updatedCount: existingBatchRow.updated_count,
                          skippedCount: existingBatchRow.skipped_count,
                          failedCount: existingBatchRow.failed_count,
                          status: existingBatchRow.status,
                          errorSummary: existingBatchRow.error_summary || [],
                          createdAt: existingBatchRow.created_at,
                          completedAt: existingBatchRow.completed_at,
                        },
                      },
                      dbSync: { synced: true, persistedToSupabase: true },
                    });
                  }
                } catch {
                  // Table may not exist yet before Phase 2 SQL migration is applied
                }
              }

              const exec = executeJamaahBulkImport(actor, {
                idempotencyKey: input.idempotencyKey,
                fileName: input.fileName,
                fileType: input.fileType,
                fileMime: input.fileMime,
                fileSizeBytes: input.fileSizeBytes,
                fileChecksumSha256: input.fileChecksumSha256,
                sourceInfo: input.sourceInfo,
                totalRowsRead: input.totalRowsRead,
                rows: input.rows,
                allowInactiveGroupOverride: input.allowInactiveGroupOverride,
              });

              if (client && !exec.isDuplicateRetry) {
                try {
                  const storeNow = getJamaahStore();
                  // 1. Ensure wilayah reference rows exist in Supabase before generus FK writes
                  if (storeNow.daerah.length > 0) {
                    await withTimeout(
                      client.from("daerah").upsert(
                        storeNow.daerah.map((d) => ({
                          id: d.id,
                          nama: d.nama,
                          kode: d.kode,
                          is_active: d.isActive,
                          updated_at: d.updatedAt,
                        })),
                        { onConflict: "id" }
                      ),
                      3000
                    );
                  }
                  if (storeNow.desas.length > 0) {
                    await withTimeout(
                      client.from("desa_internal").upsert(
                        storeNow.desas.map((d) => ({
                          id: d.id,
                          daerah_id: d.daerahId,
                          nama: d.nama,
                          kode: d.kode,
                          urutan: d.urutan,
                          is_active: d.isActive,
                          updated_at: d.updatedAt,
                        })),
                        { onConflict: "id" }
                      ),
                      3000
                    );
                  }
                  if (storeNow.kelompoks.length > 0) {
                    await withTimeout(
                      client.from("tpq_kelompok").upsert(
                        storeNow.kelompoks.map((k) => ({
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
                      ),
                      3000
                    );
                  }

                  // 2. Persist each inserted/updated generus row directly to public.generus and verify DB response
                  const targetRecords = exec.persistedRecords
                    .map((p) => ({
                      meta: p,
                      rec: storeNow.jamaah.find((j) => j.id === p.generusId),
                    }))
                    .filter((x): x is { meta: { rowIndex: number; generusId: string; action: "INSERTED" | "UPDATED" }; rec: NonNullable<typeof x.rec> } => Boolean(x.rec));

                  const toDbRow = (j: (typeof targetRecords)[number]["rec"]) => ({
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
                    created_at: j.createdAt,
                    updated_at: j.updatedAt,
                    created_by: j.createdBy || null,
                    updated_by: j.updatedBy || null,
                  });

                  const verifiedIds = new Set<string>();
                  if (targetRecords.length > 0) {
                    const { error: bulkUpsertErr } = await withTimeout(
                      client.from("generus").upsert(
                        targetRecords.map((t) => toDbRow(t.rec)),
                        { onConflict: "id" }
                      ),
                      5000
                    );

                    if (!bulkUpsertErr) {
                      targetRecords.forEach((t) => verifiedIds.add(t.rec.id));
                      persistedToSupabase = true;
                    } else {
                      // Per-row fallback so valid rows persist and DB constraint failures are reported per row
                      for (const t of targetRecords) {
                        const { error: rowErr } = await withTimeout(
                          client.from("generus").upsert(toDbRow(t.rec), { onConflict: "id" }),
                          2500
                        );
                        if (!rowErr) {
                          verifiedIds.add(t.rec.id);
                          persistedToSupabase = true;
                        } else {
                          // Roll back non-persisted INSERTED row from store so UI never lies about DB state
                          if (t.meta.action === "INSERTED") {
                            storeNow.jamaah = storeNow.jamaah.filter((j) => j.id !== t.rec.id);
                            exec.batch.insertedCount = Math.max(0, exec.batch.insertedCount - 1);
                          } else {
                            exec.batch.updatedCount = Math.max(0, exec.batch.updatedCount - 1);
                          }
                          exec.batch.failedCount += 1;
                          exec.batch.errorSummary.push(
                            `Baris #${t.meta.rowIndex} (${t.rec.namaLengkap}): Gagal DB (${rowErr.message})`
                          );
                          const itemRef = exec.batch.items?.find((it) => it.rowIndex === t.meta.rowIndex);
                          if (itemRef) {
                            itemRef.actionTaken = "FAILED";
                            itemRef.generusId = null;
                            itemRef.errorMessage = rowErr.message;
                          }
                        }
                      }
                      if (exec.batch.failedCount > 0) {
                        exec.batch.status =
                          exec.batch.insertedCount + exec.batch.updatedCount > 0
                            ? "BERHASIL_SEBAGIAN"
                            : "GAGAL";
                      }
                      saveJamaahStore(storeNow);
                    }
                  } else {
                    persistedToSupabase = true;
                  }

                  // 3. Optional private source document upload (never public)
                  let storagePath: string | undefined;
                  if (input.sourceFileBase64 && persistedToSupabase) {
                    try {
                      const safeName = input.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
                      storagePath = `${actor.username}/${exec.batch.id}_${safeName}`;
                      await withTimeout(
                        client.storage
                          .from("jamaah-import-files")
                          .upload(storagePath, base64ToUint8(input.sourceFileBase64), {
                            contentType: input.fileMime || "application/octet-stream",
                            upsert: false,
                          }),
                        4000
                      );
                      exec.batch.storageBucket = "jamaah-import-files";
                      exec.batch.storagePath = storagePath;
                    } catch {
                      storagePath = undefined;
                    }
                  }

                  // 4. Record batch & items in Supabase import history tables
                  const { error: batchInsertErr } = await withTimeout(
                    client.from("jamaah_import_batches").insert({
                      id: exec.batch.id,
                      idempotency_key: exec.batch.idempotencyKey,
                      file_name: exec.batch.fileName,
                      file_type: exec.batch.fileType,
                      file_mime: exec.batch.fileMime || null,
                      file_size_bytes: exec.batch.fileSizeBytes,
                      file_checksum_sha256: exec.batch.fileChecksumSha256 || null,
                      storage_bucket: exec.batch.storageBucket || "jamaah-import-files",
                      storage_path: storagePath || null,
                      source_info: exec.batch.sourceInfo || {},
                      imported_by: exec.batch.importedBy,
                      imported_by_role: exec.batch.importedByRole,
                      imported_by_scope: exec.batch.importedByScope,
                      total_rows_read: exec.batch.totalRowsRead,
                      inserted_count: exec.batch.insertedCount,
                      updated_count: exec.batch.updatedCount,
                      skipped_count: exec.batch.skippedCount,
                      failed_count: exec.batch.failedCount,
                      status: exec.batch.status,
                      error_summary: exec.batch.errorSummary,
                      created_at: exec.batch.createdAt,
                      completed_at: exec.batch.completedAt,
                    }),
                    3000
                  );

                  if (batchInsertErr) {
                    supabaseWarning = `Data jama'ah tersimpan, namun tabel riwayat impor belum tersedia di Supabase (${batchInsertErr.message}).`;
                  } else if (exec.batch.items && exec.batch.items.length > 0) {
                    await withTimeout(
                      client.from("jamaah_import_batch_items").insert(
                        exec.batch.items.map((it) => ({
                          batch_id: exec.batch.id,
                          row_index: it.rowIndex,
                          source_page_or_sheet: it.sourcePageOrSheet || null,
                          action_taken: it.actionTaken,
                          generus_id: it.generusId && verifiedIds.has(it.generusId) ? it.generusId : null,
                          nama_lengkap: it.namaLengkap || null,
                          kelompok_id: it.kelompokId || null,
                          duplicate_status: it.duplicateStatus || null,
                          error_message: it.errorMessage || null,
                        }))
                      ),
                      3000
                    );
                  }
                } catch (dbErr) {
                  persistedToSupabase = false;
                  supabaseWarning =
                    dbErr instanceof Error ? dbErr.message : "Gagal menyimpan langsung ke Supabase.";
                }
              } else if (!client) {
                supabaseWarning =
                  "SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi di server. Data hanya tersimpan di server/cache lokal, belum di Supabase PostgreSQL.";
              } else {
                persistedToSupabase = true;
              }

              result = {
                ...exec,
                persistedToSupabase,
                supabaseWarning,
              };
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
