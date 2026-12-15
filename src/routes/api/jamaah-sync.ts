// ============================================================================
// SERVER API ROUTE: /api/jamaah-sync
// Server-Side Authorization, Zod Input Validation, Supabase Sync & Archive
// ============================================================================

import { createFileRoute } from "@tanstack/react-router";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { resolveAuthenticatedRequestUser } from "@/lib/serverAuth";
import {
  addDesaInternal,
  addKelompok,
  canAccessDesa,
  canAccessKelompok,
  canMutateJamaah,
  changeJamaahStatus,
  createJamaahRecord,
  deleteJamaahRecord,
  generateNextUniqueNis,
  getJamaahStore,
  isGlobalOrDaerahAdmin,
  isSuperadminActor,
  mergeRemoteJamaahStore,
  removeJamaahFromStore,
  renameDesaInternal,
  resolveJamaahActor,
  restoreJamaahRecord,
  saveJamaahStore,
  setKelompokActiveStatus,
  transferJamaahGroup,
  updateJamaahBiodata,
  updateKelompokMaster,
  upsertSingleJamaahInStore,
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
  computeSha256Hex,
  deleteArchiveBySuperadmin,
  getInMemoryArchivePayload,
  getScopedReportArchives,
  publishAndArchiveReport,
  stripArchiveHeavyPayload,
} from "@/lib/jamaah/reportingEngine";
import { invalidateServerHydrationCache } from "@/lib/presensi/serverSupabaseHydrator";
import type { JamaahActorContext, JamaahFullStore, ReportArchiveRecord } from "@/lib/jamaah/types";

// Never hardcode service_role secrets in source code; read strictly from server env.
let cachedServiceClient: SupabaseClient | null = null;
let cachedServiceClientKey = "";

function getServerSupabaseClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL || process.env.MONEV_SUPABASE_URL || "";
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.MONEV_SUPABASE_SERVICE_ROLE_KEY || "";
  if (!url || !serviceKey) return null;
  const cacheKey = `${url}::${serviceKey}`;
  if (cachedServiceClient && cachedServiceClientKey === cacheKey) {
    return cachedServiceClient;
  }
  cachedServiceClient = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  cachedServiceClientKey = cacheKey;
  return cachedServiceClient;
}

type WaitUntilFn = (promise: Promise<unknown>) => void;
type RequestWithVercelContext = Request & {
  waitUntil?: WaitUntilFn;
  runtime?: { vercel?: { context?: { waitUntil?: WaitUntilFn } } };
};

/**
 * Schedules secondary audit/history work using Vercel waitUntil AFTER the
 * primary Generus write has already been confirmed by Supabase. Falls back to
 * awaiting synchronously when running outside Vercel (e.g. Node/tests).
 */
function schedulePostSaveWork(request: Request, promise: Promise<unknown>): boolean {
  const req = request as RequestWithVercelContext;
  const vercelReqCtx = (
    globalThis as Record<symbol, { get?: () => { waitUntil?: WaitUntilFn } } | undefined>
  )[Symbol.for("@vercel/request-context")]?.get?.();
  const waitUntil =
    req.waitUntil ||
    req.runtime?.vercel?.context?.waitUntil ||
    vercelReqCtx?.waitUntil;
  if (typeof waitUntil === "function") {
    waitUntil(promise.catch(() => undefined));
    return true;
  }
  return false;
}

let dbRetryAfterMs = 0;

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function authenticateServerActor(request: Request): JamaahActorContext {
  const details = resolveAuthenticatedRequestUser(request);
  if (!details) {
    throw new Error("UNAUTHORIZED: Sesi login tidak valid atau belum login.");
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
      pronunciationAlias: z.string().max(120).optional(),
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
      pronunciationAlias: z.string().max(120).optional(),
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
      kelompokId: z.string().min(1).optional(),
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
    action: z.literal("DELETE_JAMAAH"),
    username: z.string().min(1),
    generusId: z.string().min(1),
    reason: z.string().trim().min(3, "Alasan penghapusan minimal 3 karakter").max(300),
  }),
  z.object({
    action: z.literal("RESTORE_JAMAAH"),
    username: z.string().min(1),
    generusId: z.string().min(1),
    reason: z.string().trim().min(3, "Alasan pemulihan minimal 3 karakter").max(300),
    restoreBiometricsIfValid: z.boolean().optional(),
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
    recordBatchHistory: z.boolean().optional(),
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
  z.object({
    action: z.literal("FINALIZE_BULK_IMPORT"),
    username: z.string().min(1),
    idempotencyKey: z.string().min(8).max(120),
    fileName: z.string().min(1).max(260),
    fileType: z.enum(["EXCEL", "CSV", "PDF", "IMAGE"]),
    fileMime: z.string().max(120).optional(),
    fileSizeBytes: z.number().int().min(1).max(25 * 1024 * 1024),
    fileChecksumSha256: z.string().max(128).optional(),
    sourceInfo: z.record(z.unknown()).optional(),
    totalRowsRead: z.number().int().min(0),
    insertedCount: z.number().int().min(0),
    updatedCount: z.number().int().min(0),
    skippedCount: z.number().int().min(0),
    failedCount: z.number().int().min(0),
    durationMs: z.number().int().min(0).optional(),
    errorSummary: z.array(z.string()).max(100).optional(),
    items: z
      .array(
        z.object({
          rowIndex: z.number().int().min(1),
          sourcePageOrSheet: z.string().max(120).optional(),
          actionTaken: z.enum(["INSERTED", "UPDATED", "SKIPPED", "FAILED"]),
          generusId: z.string().nullable().optional(),
          namaLengkap: z.string().optional(),
          kelompokId: z.string().optional(),
          duplicateStatus: z.enum(["NEW", "POSSIBLE", "STRONG"]).optional(),
          errorMessage: z.string().optional(),
        })
      )
      .max(2000)
      .optional(),
  }),
]);

const SUPABASE_UPSERT_BATCH_SIZE = 100;
const SUPABASE_MAX_CONCURRENT_BATCHES = 2;
let lastSupabaseLoadAtMs = 0;

function withTimeout<T>(promise: PromiseLike<T>, ms = 5000): Promise<T> {
  return Promise.race([
    Promise.resolve(promise),
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error("DB Timeout")), ms)),
  ]);
}

function isTransientDbError(message: string, code?: string): boolean {
  if (code && ["23505", "23503", "23514", "22P02", "42501"].includes(code)) {
    return false;
  }
  return /timeout|network|fetch|econnreset|etimedout|502|503|504|429|temporar/i.test(message);
}

async function runWithTransientRetry<T>(
  fn: () => Promise<{ data?: T; error: { message: string; code?: string } | null }>,
  maxRetries = 2
): Promise<{ data?: T; error: { message: string; code?: string } | null }> {
  const delays = [150, 400];
  let lastRes: { data?: T; error: { message: string; code?: string } | null } = { error: null };
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fn();
      lastRes = res;
      if (!res.error) return res;
      if (!isTransientDbError(res.error.message, res.error.code) || attempt === maxRetries) {
        return res;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "DB request error";
      lastRes = { error: { message: msg } };
      if (!isTransientDbError(msg) || attempt === maxRetries) {
        return lastRes;
      }
    }
    await new Promise((r) => setTimeout(r, delays[attempt] ?? 400));
  }
  return lastRes;
}

function chunkArray<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

async function runBoundedParallel<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

const GENERUS_SELECT_COLUMNS =
  "id,nis_internal,kelompok_id,nama_lengkap,jenis_kelamin,tanggal_lahir,alamat,nama_orang_tua,whatsapp_orang_tua,nama_sekolah,kelas,status_jamaah,rfid_uid,catatan,foto_url,merged_into_id,is_merged,created_at,updated_at,created_by,updated_by";
const GENERUS_SELECT_WITH_SOFT_DELETE = `${GENERUS_SELECT_COLUMNS},is_deleted,deleted_at,deleted_by,delete_reason,pronunciation_alias`;
let generusSupportsSoftDeleteCols: boolean | null = null;

function isMissingSoftDeleteColError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return err.code === "42703" || /is_deleted|deleted_at|deleted_by|delete_reason|pronunciation_alias/i.test(String(err.message || ""));
}

function mapDbGenerusRowToRecord(g: Record<string, unknown>): JamaahFullStore["jamaah"][number] {
  return {
    id: String(g.id),
    nisInternal: String(g.nis_internal || ""),
    kelompokId: String(g.kelompok_id),
    namaLengkap: String(g.nama_lengkap),
    pronunciationAlias: g.pronunciation_alias ? String(g.pronunciation_alias) : undefined,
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
    isDeleted: Boolean(g.is_deleted),
    deletedAt: g.deleted_at ? String(g.deleted_at) : null,
    deletedBy: g.deleted_by ? String(g.deleted_by) : null,
    deleteReason: g.delete_reason ? String(g.delete_reason) : null,
    createdAt: String(g.created_at || new Date().toISOString()),
    updatedAt: String(g.updated_at || new Date().toISOString()),
    createdBy: g.created_by ? String(g.created_by) : undefined,
    updatedBy: g.updated_by ? String(g.updated_by) : undefined,
  };
}

let lastWilayahLoadAtMs = 0;
let inFlightWilayahLoad: Promise<void> | null = null;
let inFlightStoreLoad: Promise<{ synced: boolean; warning?: string }> | null = null;

async function loadOperationalWilayahFromSupabase(client: SupabaseClient | null): Promise<void> {
  if (!client || Date.now() < dbRetryAfterMs) return;
  if (Date.now() - lastWilayahLoadAtMs < 300_000) return;
  if (inFlightWilayahLoad) return inFlightWilayahLoad;

  inFlightWilayahLoad = (async () => {
    try {
      const [desaRes, klpRes] = await Promise.all([
        withTimeout(client.from("desa_internal").select("id,daerah_id,nama,kode,urutan,is_active,created_at,updated_at").limit(100), 4000),
        withTimeout(client.from("tpq_kelompok").select("id,desa_id,nama_kelompok,kode,alamat,koordinat_maps,is_active,archived_at,archived_by,created_at,updated_at").limit(500), 4000),
      ]);
      const partial: Partial<JamaahFullStore> = {};
      if (!desaRes.error && Array.isArray(desaRes.data) && desaRes.data.length > 0) {
        partial.desas = desaRes.data.map((d: Record<string, unknown>) => ({
          id: String(d.id),
          daerahId: String(d.daerah_id || "daerah-magtim"),
          nama: String(d.nama),
          kode: String(d.kode || d.id),
          urutan: Number(d.urutan || 0),
          isActive: d.is_active !== false,
          createdAt: String(d.created_at || new Date().toISOString()),
          updatedAt: String(d.updated_at || new Date().toISOString()),
        }));
      }
      if (!klpRes.error && Array.isArray(klpRes.data) && klpRes.data.length > 0) {
        partial.kelompoks = klpRes.data.map((k: Record<string, unknown>) => ({
          id: String(k.id),
          desaId: String(k.desa_id),
          namaKelompok: String(k.nama_kelompok),
          kode: String(k.kode || k.id),
          alamat: String(k.alamat || ""),
          koordinatMaps: String(k.koordinat_maps || ""),
          isActive: k.is_active !== false,
          archivedAt: k.archived_at ? String(k.archived_at) : null,
          archivedBy: k.archived_by ? String(k.archived_by) : null,
          createdAt: String(k.created_at || new Date().toISOString()),
          updatedAt: String(k.updated_at || new Date().toISOString()),
        }));
      }
      if (partial.desas || partial.kelompoks) {
        mergeRemoteJamaahStore(partial);
      }
      lastWilayahLoadAtMs = Date.now();
    } catch {
      // Keep local seed/cache wilayah
    } finally {
      inFlightWilayahLoad = null;
    }
  })();

  return inFlightWilayahLoad;
}

async function fetchSingleGenerusFromSupabase(client: SupabaseClient | null, generusId: string): Promise<void> {
  if (!client || !generusId) return;
  try {
    const cols: string =
      generusSupportsSoftDeleteCols === false ? GENERUS_SELECT_COLUMNS : GENERUS_SELECT_WITH_SOFT_DELETE;
    let res: { data: unknown; error: { code?: string; message?: string } | null } = await withTimeout(
      client.from("generus").select(cols).eq("id", generusId).maybeSingle(),
      4000
    );
    if (res.error && isMissingSoftDeleteColError(res.error)) {
      generusSupportsSoftDeleteCols = false;
      res = await withTimeout(
        client.from("generus").select(GENERUS_SELECT_COLUMNS).eq("id", generusId).maybeSingle(),
        4000
      );
    } else if (!res.error && generusSupportsSoftDeleteCols === null) {
      generusSupportsSoftDeleteCols = true;
    }
    if (!res.error && res.data) {
      upsertSingleJamaahInStore(mapDbGenerusRowToRecord(res.data as Record<string, unknown>));
    }
  } catch {
    // Fallback to store cache
  }
}

async function fetchAllGenerusFromSupabase(client: SupabaseClient): Promise<Record<string, unknown>[]> {
  const pageSize = 1000;
  const allRows: Record<string, unknown>[] = [];
  for (let from = 0; from < 20000; from += pageSize) {
    const cols: string =
      generusSupportsSoftDeleteCols === false ? GENERUS_SELECT_COLUMNS : GENERUS_SELECT_WITH_SOFT_DELETE;
    let query = client.from("generus").select(cols);
    if (generusSupportsSoftDeleteCols !== false) {
      query = query.eq("is_deleted", false);
    }
    let res: { data: unknown; error: { code?: string; message?: string } | null } = await withTimeout(
      query.order("id", { ascending: true }).range(from, from + pageSize - 1),
      6000
    );
    if (res.error && isMissingSoftDeleteColError(res.error)) {
      generusSupportsSoftDeleteCols = false;
      res = await withTimeout(
        client
          .from("generus")
          .select(GENERUS_SELECT_COLUMNS)
          .order("id", { ascending: true })
          .range(from, from + pageSize - 1),
        6000
      );
    } else if (!res.error && generusSupportsSoftDeleteCols === null) {
      generusSupportsSoftDeleteCols = true;
    }
    const { data, error } = res;
    if (error || !Array.isArray(data) || data.length === 0) break;
    allRows.push(...(data as Record<string, unknown>[]));
    if (data.length < pageSize) break;
  }
  return allRows;
}

async function checkGenerusRelationsInSupabase(
  client: SupabaseClient,
  generusId: string
): Promise<{ hasRelations: boolean; relatedTables: string[] }> {
  const checks: Array<{ table: string; col: string }> = [
    { table: "presensi", col: "generus_id" },
    { table: "kegiatan_peserta", col: "generus_id" },
    { table: "jamaah_mutation_history", col: "generus_id" },
    { table: "jamaah_id_aliases", col: "primary_generus_id" },
    { table: "data_quality_issues", col: "primary_generus_id" },
    { table: "rfid_scan_logs", col: "generus_id" },
    { table: "face_enrollments", col: "generus_id" },
    { table: "face_templates", col: "generus_id" },
  ];
  const results = await Promise.all(
    checks.map(async ({ table, col }) => {
      try {
        const res = await withTimeout(client.from(table).select("id").eq(col, generusId).limit(1), 3000);
        if (!res.error && Array.isArray(res.data) && res.data.length > 0) {
          return table;
        }
        return null;
      } catch {
        return null;
      }
    })
  );
  const relatedTables = results.filter((t): t is string => Boolean(t));
  return { hasRelations: relatedTables.length > 0, relatedTables };
}

async function allocateNextUniqueNisOnServer(
  client: SupabaseClient | null,
  targetYear = new Date().getFullYear(),
): Promise<{ nisInternal: string; source: "sequence_rpc" | "db_scan" | "store_scan" }> {
  const store = getJamaahStore();
  if (!client) {
    return {
      nisInternal: generateNextUniqueNis(store.jamaah, targetYear),
      source: "store_scan",
    };
  }

  let dbUsedNis: string[] = [];
  try {
    const { data: nisRows } = await withTimeout(
      client.from("generus").select("nis_internal").limit(5000),
      4000,
    );
    if (Array.isArray(nisRows)) {
      dbUsedNis = nisRows
        .map((r: { nis_internal?: unknown }) => String(r.nis_internal || "").trim())
        .filter(Boolean);
    }
  } catch {
    // non-fatal, fallback below
  }

  try {
    const { data: rpcNis, error: rpcErr } = await withTimeout(
      client.rpc("next_generus_nis", { target_year: targetYear }),
      3000,
    );
    if (!rpcErr && typeof rpcNis === "string" && rpcNis.trim()) {
      const candidate = rpcNis.trim();
      const usedSet = new Set(dbUsedNis.map((n) => n.toUpperCase()));
      if (!usedSet.has(candidate.toUpperCase())) {
        return { nisInternal: candidate, source: "sequence_rpc" };
      }
    }
  } catch {
    // RPC optional until SQL migration runs
  }

  return {
    nisInternal: generateNextUniqueNis(store.jamaah, targetYear, dbUsedNis),
    source: "db_scan",
  };
}

async function cleanupGenerusBiometricsInSupabase(
  client: SupabaseClient,
  generusId: string,
  mode: "soft_delete" | "hard_delete",
  nowIso: string,
  reason: string,
): Promise<{ cleaned: boolean; mode: "soft_delete" | "hard_delete" }> {
  try {
    if (mode === "hard_delete") {
      await Promise.allSettled([
        withTimeout(client.from("face_templates").delete().eq("generus_id", generusId), 4000),
        withTimeout(
          client
            .from("face_enrollments")
            .update({ status: "revoked", updated_at: nowIso })
            .eq("generus_id", generusId),
          4000,
        ),
        withTimeout(client.from("face_profiles").delete().eq("generus_id", generusId), 4000),
        withTimeout(
          client
            .from("biometric_consents")
            .update({
              status: "REVOKED",
              consent_given: false,
              revoked_at: nowIso,
              revoked_reason: reason.slice(0, 290),
            })
            .eq("generus_id", generusId),
          4000,
        ),
      ]);
      return { cleaned: true, mode };
    }

    await Promise.allSettled([
      withTimeout(
        client.from("face_templates").update({ is_active: false }).eq("generus_id", generusId),
        4000,
      ),
      withTimeout(
        client
          .from("face_enrollments")
          .update({ status: "inactive", updated_at: nowIso })
          .eq("generus_id", generusId)
          .eq("status", "active"),
        4000,
      ),
      withTimeout(
        client
          .from("face_profiles")
          .update({ registration_status: "BELUM_TERDAFTAR", updated_at: nowIso })
          .eq("generus_id", generusId),
        4000,
      ),
    ]);
    return { cleaned: true, mode };
  } catch {
    return { cleaned: false, mode };
  }
}

function toGenerusDbRow(j: JamaahFullStore["jamaah"][number]) {
  return {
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
  };
}

async function writeMutationHistoryAndAuditLog(
  client: SupabaseClient | null,
  params: {
    actor: JamaahActorContext;
    mutations?: JamaahFullStore["mutations"];
    auditAction: string;
    auditEntityId?: string;
    auditDetails: Record<string, unknown>;
  }
): Promise<void> {
  if (!client) return;
  try {
    const tasks: Promise<unknown>[] = [];
    if (params.mutations && params.mutations.length > 0) {
      const chunks = chunkArray(params.mutations, 200);
      for (const ch of chunks) {
        tasks.push(
          withTimeout(
            client.from("jamaah_mutation_history").insert(
              ch.map((m) => ({
                generus_id: m.generusId,
                mutation_type: m.mutationType,
                previous_kelompok_id: m.previousKelompokId || null,
                previous_kelompok_name: m.previousKelompokName || null,
                target_kelompok_id: m.targetKelompokId || null,
                target_kelompok_name: m.targetKelompokName || null,
                previous_desa_id: m.previousDesaId || null,
                previous_desa_name: m.previousDesaName || null,
                target_desa_id: m.targetDesaId || null,
                target_desa_name: m.targetDesaName || null,
                previous_status: m.previousStatus || null,
                target_status: m.targetStatus || null,
                changed_fields: m.changedFields || {},
                effective_date: m.effectiveDate,
                reason: m.reason || null,
                changed_by: m.changedBy,
                changed_by_role: m.changedByRole || null,
                created_at: m.createdAt,
              }))
            ),
            4000
          )
        );
      }
    }
    tasks.push(
      withTimeout(
        client.from("audit_logs").insert({
          actor_username: params.actor.username,
          actor_role: params.actor.role,
          entity_type: "generus",
          entity_id: params.auditEntityId || null,
          action: params.auditAction,
          details: params.auditDetails,
        }),
        3000
      )
    );
    await Promise.allSettled(tasks);
  } catch {
    // Audit logging is best-effort if audit tables are not yet migrated
  }
}

function buildLightweightStorePayload(store: JamaahFullStore): JamaahFullStore {
  return {
    ...store,
    archives: Array.isArray(store.archives) ? store.archives.map(stripArchiveHeavyPayload) : [],
    importBatches: Array.isArray(store.importBatches)
      ? store.importBatches.map((b) => ({ ...b, items: undefined }))
      : [],
  };
}

function uint8ToBase64Server(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function mapReportArchiveDbRow(row: Record<string, unknown>): ReportArchiveRecord {
  const format = (String(row.format_file || "PDF").toUpperCase() as ReportArchiveRecord["formatFile"]);
  const filterSnap =
    row.filter_snapshot && typeof row.filter_snapshot === "object"
      ? (row.filter_snapshot as ReportArchiveRecord["filterSnapshot"])
      : ({} as ReportArchiveRecord["filterSnapshot"]);
  const colsSnap = Array.isArray(row.columns_snapshot)
    ? (row.columns_snapshot as { key: string; label: string }[])
    : [];
  const summarySnap =
    row.summary_snapshot && typeof row.summary_snapshot === "object"
      ? (row.summary_snapshot as Record<string, string | number>)
      : undefined;
  return {
    id: String(row.id),
    namaLaporan: String(row.nama_laporan || ""),
    jenisLaporan: String(row.jenis_laporan || "DAFTAR_INDUK") as ReportArchiveRecord["jenisLaporan"],
    formatFile: format,
    periodeLabel: String(row.periode_label || row.periode_preset || "-"),
    periodePreset: String(row.periode_preset || "THIS_YEAR") as ReportArchiveRecord["periodePreset"],
    periodeMulai: row.periode_mulai ? String(row.periode_mulai).slice(0, 10) : "",
    periodeSelesai: row.periode_selesai ? String(row.periode_selesai).slice(0, 10) : "",
    filterSnapshot: filterSnap,
    columnsSnapshot: colsSnap,
    dataSnapshot: [],
    summarySnapshot: summarySnap,
    rowCount: Number(row.row_count || 0),
    storageBucket: String(row.storage_bucket || "report-archives"),
    storagePath: row.storage_path ? String(row.storage_path) : undefined,
    fileName: row.file_name ? String(row.file_name) : undefined,
    mimeType: row.mime_type ? String(row.mime_type) : undefined,
    hasSnapshot: row.has_snapshot !== false,
    fileSizeBytes: Number(row.file_size_bytes || 0),
    fileChecksumSha256: String(row.file_checksum_sha256 || ""),
    publisherUsername: String(row.publisher_username || ""),
    publisherName: String(row.publisher_name || ""),
    publisherRole: String(row.publisher_role || ""),
    publisherScope: String(row.publisher_scope || "Semua"),
    statusProses: (String(row.status_proses || "ARCHIVED") as ReportArchiveRecord["statusProses"]),
    errorMessage: row.error_message ? String(row.error_message) : undefined,
    isDeleted: Boolean(row.is_deleted),
    deletedBy: row.deleted_by ? String(row.deleted_by) : undefined,
    deletedAt: row.deleted_at ? String(row.deleted_at) : undefined,
    deleteReason: row.delete_reason ? String(row.delete_reason) : undefined,
    createdAt: String(row.created_at || new Date().toISOString()),
  };
}

function canAccessReportArchive(actor: JamaahActorContext, arc: ReportArchiveRecord): boolean {
  if (isGlobalOrDaerahAdmin(actor)) return true;
  return (
    (arc.publisherScope || "").toLowerCase() === (actor.scope || "").toLowerCase() ||
    arc.publisherUsername === actor.username
  );
}

async function loadStoreFromSupabaseIfConfigured(force = false): Promise<{ synced: boolean; warning?: string }> {
  if (Date.now() < dbRetryAfterMs) {
    return { synced: false, warning: "Database backoff active; using cached store." };
  }
  const client = getServerSupabaseClient();
  if (!client) {
    return { synced: false, warning: "SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi di server." };
  }
  if (!force && Date.now() - lastSupabaseLoadAtMs < 15_000) {
    return { synced: true };
  }
  if (!force && inFlightStoreLoad) {
    return inFlightStoreLoad;
  }

  inFlightStoreLoad = (async () => {
    try {
      // Run state store, targeted-column generus, import batch metadata, and archive metadata in parallel
      const [stateRes, genRows, batchRes, archiveMetaRes] = await Promise.all([
        withTimeout(
          client
            .from("jamaah_state_store")
            .select("payload, updated_at")
            .eq("key", "jamaah_main_state")
            .maybeSingle(),
          6000
        ),
        fetchAllGenerusFromSupabase(client).catch(() => []),
        withTimeout(
          client
            .from("jamaah_import_batches")
            .select(
              "id,idempotency_key,file_name,file_type,file_mime,file_size_bytes,file_checksum_sha256,storage_bucket,storage_path,imported_by,imported_by_role,imported_by_scope,total_rows_read,inserted_count,updated_count,skipped_count,failed_count,status,error_summary,created_at,completed_at"
            )
            .order("created_at", { ascending: false })
            .limit(50),
          5000
        ).catch(() => ({ data: null, error: null })),
        withTimeout(
          client
            .from("report_archives")
            .select(
              "id, nama_laporan, jenis_laporan, format_file, periode_preset, periode_mulai, periode_selesai, filter_snapshot, row_count, storage_bucket, storage_path, file_size_bytes, file_checksum_sha256, publisher_username, publisher_name, publisher_role, publisher_scope, status_proses, error_message, is_deleted, deleted_by, deleted_at, delete_reason, created_at"
            )
            .order("created_at", { ascending: false })
            .limit(200),
          4000
        ).catch(() => ({ data: null, error: null })),
      ]);

      if (stateRes.error) {
        dbRetryAfterMs = Date.now() + 10_000;
        return { synced: false, warning: stateRes.error.message };
      }

      const combinedPartial: Partial<JamaahFullStore> = {};

      if (stateRes.data && stateRes.data.payload && typeof stateRes.data.payload === "object") {
        const rawPayload = stateRes.data.payload as Partial<JamaahFullStore>;
        Object.assign(combinedPartial, {
          ...rawPayload,
          archives: Array.isArray(rawPayload.archives)
            ? rawPayload.archives.map(stripArchiveHeavyPayload)
            : undefined,
          importBatches: Array.isArray(rawPayload.importBatches)
            ? rawPayload.importBatches.map((b) => ({ ...b, items: undefined }))
            : undefined,
        });
      }

      if (archiveMetaRes && !archiveMetaRes.error && Array.isArray(archiveMetaRes.data) && archiveMetaRes.data.length > 0) {
        combinedPartial.archives = archiveMetaRes.data.map((r) =>
          mapReportArchiveDbRow(r as Record<string, unknown>)
        );
      }

      if (Array.isArray(genRows)) {
        combinedPartial.jamaah = genRows
          .map(mapDbGenerusRowToRecord)
          .filter((r) => !r.isDeleted && r.createdBy !== "system_seed");
      }

      if (batchRes && !batchRes.error && Array.isArray(batchRes.data) && batchRes.data.length > 0) {
        combinedPartial.importBatches = batchRes.data.map((b: Record<string, unknown>) => ({
          id: String(b.id),
          idempotencyKey: b.idempotency_key ? String(b.idempotency_key) : undefined,
          fileName: String(b.file_name),
          fileType: String(b.file_type) as NonNullable<JamaahFullStore["importBatches"]>[number]["fileType"],
          fileMime: b.file_mime ? String(b.file_mime) : undefined,
          fileSizeBytes: Number(b.file_size_bytes || 0),
          fileChecksumSha256: b.file_checksum_sha256 ? String(b.file_checksum_sha256) : undefined,
          storageBucket: b.storage_bucket ? String(b.storage_bucket) : undefined,
          storagePath: b.storage_path ? String(b.storage_path) : undefined,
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
        }));
      }

      if (Object.keys(combinedPartial).length > 0) {
        mergeRemoteJamaahStore(combinedPartial, {
          authoritativeJamaah: Array.isArray(combinedPartial.jamaah),
        });
      }

      const now = Date.now();
      lastSupabaseLoadAtMs = now;
      lastWilayahLoadAtMs = now;
      return { synced: true };
    } catch (err) {
      dbRetryAfterMs = Date.now() + 10_000;
      return { synced: false, warning: err instanceof Error ? err.message : "Load from Supabase failed" };
    } finally {
      inFlightStoreLoad = null;
    }
  })();

  return inFlightStoreLoad;
}

async function persistStoreToSupabaseIfConfigured(
  store: JamaahFullStore,
  actor: JamaahActorContext,
  options?: { skipRelationalMirror?: boolean }
): Promise<{ synced: boolean; warning?: string }> {
  if (Date.now() < dbRetryAfterMs) {
    return { synced: false, warning: "Database backoff active; saved in server store." };
  }
  const client = getServerSupabaseClient();
  if (!client) {
    return { synced: false, warning: "Server SUPABASE_SERVICE_ROLE_KEY not configured; using local/server store." };
  }
  try {
    const lightweightPayload = buildLightweightStorePayload(store);
    const { error } = await withTimeout(
      client.from("jamaah_state_store").upsert(
        {
          key: "jamaah_main_state",
          payload: lightweightPayload,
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

    if (!options?.skipRelationalMirror) {
      try {
        await Promise.all([
          store.daerah.length > 0
            ? client.from("daerah").upsert(
                store.daerah.map((d) => ({
                  id: d.id,
                  nama: d.nama,
                  kode: d.kode,
                  is_active: d.isActive,
                  updated_at: d.updatedAt,
                })),
                { onConflict: "id" }
              )
            : Promise.resolve(),
          store.desas.length > 0
            ? client.from("desa_internal").upsert(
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
              )
            : Promise.resolve(),
          store.kelompoks.length > 0
            ? client.from("tpq_kelompok").upsert(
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
              )
            : Promise.resolve(),
        ]);

        if (store.jamaah.length > 0) {
          const chunks = chunkArray(store.jamaah, SUPABASE_UPSERT_BATCH_SIZE);
          await runBoundedParallel(chunks, SUPABASE_MAX_CONCURRENT_BATCHES, (chunk) =>
            Promise.resolve(client.from("generus").upsert(chunk.map(toGenerusDbRow), { onConflict: "id" }))
          );
        }
      } catch {
        // Non-blocking: jamaah_state_store already persisted
      }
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
          let actor: JamaahActorContext;
          try {
            actor = authenticateServerActor(request);
          } catch (err) {
            return jsonResponse(
              { success: false, error: err instanceof Error ? err.message : "Unauthorized" },
              401
            );
          }

          const url = new URL(request.url);
          const queryAction = url.searchParams.get("action") || "";
          const archiveIdParam = url.searchParams.get("archiveId") || "";

          const dbSync = await loadStoreFromSupabaseIfConfigured();
          const store = getJamaahStore();

          if (queryAction === "NEXT_NIS") {
            const client = getServerSupabaseClient();
            const allocated = await allocateNextUniqueNisOnServer(client, new Date().getFullYear());
            return jsonResponse({
              success: true,
              nisInternal: allocated.nisInternal,
              source: allocated.source,
            });
          }

          if (queryAction === "DELETED_ARCHIVE") {
            const client = getServerSupabaseClient();
            const scopedKelompoks = store.kelompoks.filter((k) => canAccessKelompok(actor, k, store.desas));
            const allowedKlpIds = new Set(scopedKelompoks.map((k) => k.id));

            if (!client) {
              return jsonResponse({
                success: true,
                deletedRecords: store.jamaah.filter(
                  (j) => j.isDeleted && !j.isMerged && allowedKlpIds.has(j.kelompokId),
                ),
                softDeleteSupported: true,
              });
            }

            const { data: delRows, error: delErr } = await withTimeout(
              client
                .from("generus")
                .select(GENERUS_SELECT_WITH_SOFT_DELETE)
                .eq("is_deleted", true)
                .eq("is_merged", false)
                .order("deleted_at", { ascending: false })
                .limit(500),
              5000,
            );
            if (delErr && isMissingSoftDeleteColError(delErr)) {
              return jsonResponse({
                success: true,
                deletedRecords: [],
                softDeleteSupported: false,
                warning: "Kolom soft delete belum dimigrasikan pada tabel generus.",
              });
            }
            if (delErr) {
              return jsonResponse({ success: false, error: delErr.message }, 500);
            }
            const deletedRecords = (Array.isArray(delRows) ? delRows : [])
              .map((r) => mapDbGenerusRowToRecord(r as Record<string, unknown>))
              .filter((j) => allowedKlpIds.has(j.kelompokId));

            return jsonResponse({
              success: true,
              deletedRecords,
              softDeleteSupported: true,
            });
          }

          if (queryAction === "ARCHIVE_DETAIL" && archiveIdParam) {
            const arc = (store.archives || []).find((a) => a.id === archiveIdParam && !a.isDeleted);
            if (!arc) {
              return jsonResponse({ success: false, error: "Arsip laporan tidak ditemukan." }, 404);
            }
            if (!canAccessReportArchive(actor, arc)) {
              return jsonResponse({ success: false, error: "DENY: Anda tidak berwenang mengakses arsip ini." }, 403);
            }

            let dataSnapshot: Record<string, string | number>[] = [];
            let columnsSnapshot = arc.columnsSnapshot || [];
            let summarySnapshot = arc.summarySnapshot;
            const client = getServerSupabaseClient();

            if (client) {
              try {
                const { data: snapRow } = await withTimeout(
                  client
                    .from("report_archive_snapshots")
                    .select("columns_snapshot, data_snapshot, summary_snapshot")
                    .eq("archive_id", archiveIdParam)
                    .maybeSingle(),
                  4000
                );
                if (snapRow && Array.isArray(snapRow.data_snapshot)) {
                  dataSnapshot = snapRow.data_snapshot as Record<string, string | number>[];
                  if (Array.isArray(snapRow.columns_snapshot) && snapRow.columns_snapshot.length > 0) {
                    columnsSnapshot = snapRow.columns_snapshot as { key: string; label: string }[];
                  }
                  if (snapRow.summary_snapshot && typeof snapRow.summary_snapshot === "object") {
                    summarySnapshot = snapRow.summary_snapshot as Record<string, string | number>;
                  }
                }
              } catch {
                // Table may not exist yet before SQL migration; fall back below
              }

              if (dataSnapshot.length === 0) {
                try {
                  const { data: relRow } = await withTimeout(
                    client
                      .from("report_archives")
                      .select("data_snapshot")
                      .eq("id", archiveIdParam)
                      .maybeSingle(),
                    4000
                  );
                  if (relRow && Array.isArray(relRow.data_snapshot)) {
                    dataSnapshot = relRow.data_snapshot as Record<string, string | number>[];
                  }
                } catch {
                  // ignore
                }
              }

              if (dataSnapshot.length === 0) {
                try {
                  const { data: stateRow } = await withTimeout(
                    client
                      .from("jamaah_state_store")
                      .select("payload")
                      .eq("key", "jamaah_main_state")
                      .maybeSingle(),
                    4000
                  );
                  const legacyArcs = (stateRow?.payload as Partial<JamaahFullStore> | undefined)?.archives;
                  const legacyMatch = Array.isArray(legacyArcs)
                    ? legacyArcs.find((a) => a.id === archiveIdParam)
                    : undefined;
                  if (legacyMatch && Array.isArray(legacyMatch.dataSnapshot)) {
                    dataSnapshot = legacyMatch.dataSnapshot;
                    if (Array.isArray(legacyMatch.columnsSnapshot) && legacyMatch.columnsSnapshot.length > 0) {
                      columnsSnapshot = legacyMatch.columnsSnapshot;
                    }
                  }
                } catch {
                  // ignore
                }
              }
            }

            if (dataSnapshot.length === 0) {
              const memPayload = getInMemoryArchivePayload(archiveIdParam);
              if (memPayload?.dataSnapshot) dataSnapshot = memPayload.dataSnapshot;
            }

            return jsonResponse({
              success: true,
              archive: stripArchiveHeavyPayload(arc),
              dataSnapshot,
              columnsSnapshot,
              summarySnapshot,
            });
          }

          if (queryAction === "ARCHIVE_DOWNLOAD" && archiveIdParam) {
            const arc = (store.archives || []).find((a) => a.id === archiveIdParam && !a.isDeleted);
            if (!arc) {
              return jsonResponse({ success: false, error: "Arsip laporan tidak ditemukan." }, 404);
            }
            if (!canAccessReportArchive(actor, arc)) {
              return jsonResponse({ success: false, error: "DENY: Anda tidak berwenang mengunduh arsip ini." }, 403);
            }

            let fileBase64Content: string | undefined;
            const client = getServerSupabaseClient();

            if (client && arc.storagePath) {
              try {
                const { data: blobData, error: dlErr } = await withTimeout(
                  client.storage.from(arc.storageBucket || "report-archives").download(arc.storagePath),
                  8000
                );
                if (!dlErr && blobData) {
                  const buf = new Uint8Array(await blobData.arrayBuffer());
                  fileBase64Content = uint8ToBase64Server(buf);
                }
              } catch {
                // fallback below
              }
            }

            if (!fileBase64Content && client) {
              try {
                const { data: stateRow } = await withTimeout(
                  client
                    .from("jamaah_state_store")
                    .select("payload")
                    .eq("key", "jamaah_main_state")
                    .maybeSingle(),
                  4000
                );
                const legacyArcs = (stateRow?.payload as Partial<JamaahFullStore> | undefined)?.archives;
                const legacyMatch = Array.isArray(legacyArcs)
                  ? legacyArcs.find((a) => a.id === archiveIdParam)
                  : undefined;
                if (legacyMatch?.fileBase64Content) {
                  fileBase64Content = legacyMatch.fileBase64Content;
                }
              } catch {
                // ignore
              }
            }

            if (!fileBase64Content) {
              fileBase64Content = getInMemoryArchivePayload(archiveIdParam)?.fileBase64Content;
            }

            if (!fileBase64Content) {
              return jsonResponse({ success: false, error: "Berkas biner arsip tidak ditemukan di Storage." }, 404);
            }

            const bytes = base64ToUint8(fileBase64Content);
            const checksum = await computeSha256Hex(bytes);
            if (arc.fileChecksumSha256 && checksum !== arc.fileChecksumSha256) {
              return jsonResponse(
                { success: false, error: "Checksum file arsip tidak sesuai dengan catatan integritas." },
                500
              );
            }

            const ext = arc.formatFile.toLowerCase();
            const mimeType =
              arc.mimeType ||
              (arc.formatFile === "PDF"
                ? "application/pdf"
                : arc.formatFile === "XLSX"
                  ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  : "text/csv;charset=utf-8;");
            return jsonResponse({
              success: true,
              archiveId: arc.id,
              fileName: arc.fileName || `${arc.id}_${arc.jenisLaporan.toLowerCase()}.${ext}`,
              mimeType,
              fileBase64Content,
              fileSizeBytes: bytes.byteLength,
              fileChecksumSha256: checksum,
            });
          }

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
          const scopedArchives = getScopedReportArchives(actor).map(stripArchiveHeavyPayload);
          const scopedImportBatches = getScopedImportBatches(actor).map((b) => ({
            ...b,
            items: undefined,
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
            actor = authenticateServerActor(request);
          } catch (err) {
            return jsonResponse(
              { success: false, error: err instanceof Error ? err.message : "Unauthorized" },
              401
            );
          }

          const serverClient = getServerSupabaseClient();
          let createDupNisRow: { id: string; namaLengkap: string; isDeleted: boolean; isMerged: boolean } | null = null;
          if (input.action === "CREATE_JAMAAH") {
            const requestedNis = input.data.nisInternal?.trim();
            const [, dupCheckRes] = await Promise.all([
              loadOperationalWilayahFromSupabase(serverClient),
              serverClient && requestedNis
                ? withTimeout(
                    serverClient
                      .from("generus")
                      .select("id, nama_lengkap, is_deleted, is_merged")
                      .ilike("nis_internal", requestedNis)
                      .limit(1),
                    3000
                  ).catch(() => ({ data: null }))
                : Promise.resolve({ data: null }),
            ]);
            if (Array.isArray(dupCheckRes?.data) && dupCheckRes.data.length > 0) {
              const r = dupCheckRes.data[0] as Record<string, unknown>;
              createDupNisRow = {
                id: String(r.id),
                namaLengkap: String(r.nama_lengkap || ""),
                isDeleted: Boolean(r.is_deleted),
                isMerged: Boolean(r.is_merged),
              };
            }
          } else if (
            input.action === "UPDATE_JAMAAH" ||
            input.action === "CHANGE_STATUS" ||
            input.action === "TRANSFER_GROUP" ||
            input.action === "DELETE_JAMAAH"
          ) {
            await Promise.all([
              loadOperationalWilayahFromSupabase(serverClient),
              fetchSingleGenerusFromSupabase(serverClient, input.generusId),
            ]);
          } else {
            await loadStoreFromSupabaseIfConfigured();
          }

          let result: unknown = null;
          let skipRelationalMirror = false;
          let skipStateBlobPersist = false;
          let actionPersistedToSupabase = false;

          switch (input.action) {
            case "SYNC_SNAPSHOT": {
              result = { ok: true };
              actionPersistedToSupabase = Boolean(serverClient);
              break;
            }
            case "CREATE_JAMAAH": {
              const client = serverClient;
              const requestedNis = input.data.nisInternal?.trim();
              if (client && requestedNis && createDupNisRow) {
                if (createDupNisRow.isDeleted) {
                  throw new Error(
                    `NIS Internal '${requestedNis}' masih tercatat pada arsip biodata terhapus atas nama '${createDupNisRow.namaLengkap}'. Pulihkan data lama melalui Arsip Terhapus untuk mempertahankan NIS tersebut, atau kosongkan NIS agar sistem menerbitkan NIS baru yang unik.`,
                  );
                }
                throw new Error(`NIS Internal '${requestedNis}' sudah digunakan oleh jama'ah lain.`);
              }

              const createPayload = { ...input.data };
              if (!requestedNis) {
                const allocated = await allocateNextUniqueNisOnServer(client, new Date().getFullYear());
                createPayload.nisInternal = allocated.nisInternal;
              }

              const created = createJamaahRecord(actor, createPayload);
              const latestStore = getJamaahStore();
              const latestMutation = latestStore.mutations.find((m) => m.generusId === created.id);
              if (client) {
                const doUpsert = (nisVal: string) =>
                  runWithTransientRetry(() =>
                    withTimeout(
                      client
                        .from("generus")
                        .upsert(
                          {
                            id: created.id,
                            nis_internal: nisVal,
                            kelompok_id: created.kelompokId,
                            nama_lengkap: created.namaLengkap,
                            pronunciation_alias: created.pronunciationAlias || null,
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
                        )
                        .select("id"),
                      5000
                    )
                  );

                let { data: upserted, error: upsertErr } = await doUpsert(created.nisInternal);
                if (upsertErr && upsertErr.code === "23505" && !requestedNis) {
                  // Handle concurrent auto-NIS collision cleanly by allocating next sequence once
                  const retryAlloc = await allocateNextUniqueNisOnServer(client, new Date().getFullYear());
                  if (retryAlloc.nisInternal !== created.nisInternal) {
                    created.nisInternal = retryAlloc.nisInternal;
                    upsertSingleJamaahInStore(created);
                    const retryRes = await doUpsert(created.nisInternal);
                    upserted = retryRes.data;
                    upsertErr = retryRes.error;
                  }
                }
                if (upsertErr || !upserted || upserted.length === 0) {
                  // Roll back local store so cache never diverges from Supabase
                  latestStore.jamaah = latestStore.jamaah.filter((j) => j.id !== created.id);
                  latestStore.mutations = latestStore.mutations.filter((m) => m.generusId !== created.id);
                  saveJamaahStore(latestStore, { skipNormalize: true });
                  throw new Error(`Gagal menyimpan Generus ke Supabase: ${upsertErr?.message || "Tidak ada konfirmasi DB"}`);
                }
                invalidateServerHydrationCache();
                actionPersistedToSupabase = true;
                skipStateBlobPersist = true;
                const postSaveAudit = writeMutationHistoryAndAuditLog(client, {
                  actor,
                  mutations: latestMutation ? [latestMutation] : [],
                  auditAction: "MANUAL_CREATE",
                  auditEntityId: created.id,
                  auditDetails: {
                    source: "MANUAL",
                    generusId: created.id,
                    namaLengkap: created.namaLengkap,
                    kelompokId: created.kelompokId,
                    insertedCount: 1,
                    updatedCount: 0,
                    failedCount: 0,
                    scope: actor.scope,
                    persistedToSupabase: true,
                  },
                });
                if (!schedulePostSaveWork(request, postSaveAudit)) {
                  await postSaveAudit;
                }
              }
              skipRelationalMirror = true;
              result = created;
              break;
            }
            case "UPDATE_JAMAAH": {
              const client = serverClient;
              const { kelompokId: nextKelompokId, statusJamaah: nextStatus, ...biodataUpdates } = input.updates;
              const mutCountBefore = getJamaahStore().mutations.length;
              let updated = updateJamaahBiodata(actor, input.generusId, biodataUpdates, input.reason);
              if (nextKelompokId && nextKelompokId !== updated.kelompokId) {
                updated = transferJamaahGroup(actor, {
                  generusId: input.generusId,
                  targetKelompokId: nextKelompokId,
                  reason: input.reason || "Pembaruan wilayah/kelompok melalui form edit biodata",
                });
              }
              if (nextStatus && nextStatus !== updated.statusJamaah) {
                updated = changeJamaahStatus(actor, {
                  generusId: input.generusId,
                  newStatus: nextStatus,
                  reason: input.reason || "Pembaruan status keaktifan melalui form edit biodata",
                });
              }

              const latestStore = getJamaahStore();
              const newMutCount = Math.max(0, latestStore.mutations.length - mutCountBefore);
              const newMutations = latestStore.mutations
                .slice(0, Math.max(1, newMutCount))
                .filter((m) => m.generusId === updated.id);
              if (client) {
                const { data: upserted, error: upsertErr } = await runWithTransientRetry(() =>
                  withTimeout(
                    client
                      .from("generus")
                      .upsert(
                        {
                          id: updated.id,
                          nis_internal: updated.nisInternal,
                          kelompok_id: updated.kelompokId,
                          nama_lengkap: updated.namaLengkap,
                          pronunciation_alias: updated.pronunciationAlias || null,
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
                      )
                      .select("id"),
                    5000
                  )
                );
                if (upsertErr || !upserted || upserted.length === 0) {
                  throw new Error(`Gagal memperbarui Generus di Supabase: ${upsertErr?.message || "Tidak ada konfirmasi DB"}`);
                }
                actionPersistedToSupabase = true;
                skipStateBlobPersist = true;
                const postSaveAudit = writeMutationHistoryAndAuditLog(client, {
                  actor,
                  mutations: newMutations,
                  auditAction: "MANUAL_UPDATE",
                  auditEntityId: updated.id,
                  auditDetails: {
                    source: "MANUAL",
                    generusId: updated.id,
                    namaLengkap: updated.namaLengkap,
                    kelompokId: updated.kelompokId,
                    insertedCount: 0,
                    updatedCount: 1,
                    failedCount: 0,
                    reason: input.reason || null,
                    scope: actor.scope,
                    persistedToSupabase: true,
                  },
                });
                if (!schedulePostSaveWork(request, postSaveAudit)) {
                  await postSaveAudit;
                }
              }
              skipRelationalMirror = true;
              result = updated;
              break;
            }
            case "CHANGE_STATUS": {
              const client = serverClient;
              const changed = changeJamaahStatus(actor, {
                generusId: input.generusId,
                newStatus: input.newStatus,
                effectiveDate: input.effectiveDate,
                reason: input.reason,
              });
              if (client) {
                const latestStore = getJamaahStore();
                const latestMut = latestStore.mutations[0];
                const { error: stErr } = await withTimeout(
                  client.from("generus").update({ status_jamaah: changed.statusJamaah, updated_at: changed.updatedAt, updated_by: actor.username }).eq("id", changed.id),
                  4000
                );
                if (stErr) {
                  throw new Error(`Gagal mengubah status Generus di Supabase: ${stErr.message}`);
                }
                actionPersistedToSupabase = true;
                skipStateBlobPersist = true;
                const postSaveAudit = writeMutationHistoryAndAuditLog(client, {
                  actor,
                  mutations: latestMut?.generusId === changed.id ? [latestMut] : [],
                  auditAction: "STATUS_CHANGE",
                  auditEntityId: changed.id,
                  auditDetails: { source: "MANUAL", generusId: changed.id, newStatus: changed.statusJamaah, scope: actor.scope },
                });
                if (!schedulePostSaveWork(request, postSaveAudit)) {
                  await postSaveAudit;
                }
              }
              skipRelationalMirror = true;
              result = changed;
              break;
            }
            case "TRANSFER_GROUP": {
              const client = serverClient;
              const transferred = transferJamaahGroup(actor, {
                generusId: input.generusId,
                targetKelompokId: input.targetKelompokId,
                effectiveDate: input.effectiveDate,
                reason: input.reason,
              });
              if (client) {
                const latestStore = getJamaahStore();
                const latestMut = latestStore.mutations[0];
                const { error: trErr } = await withTimeout(
                  client.from("generus").update({ kelompok_id: transferred.kelompokId, updated_at: transferred.updatedAt, updated_by: actor.username }).eq("id", transferred.id),
                  4000
                );
                if (trErr) {
                  throw new Error(`Gagal memindahkan kelompok Generus di Supabase: ${trErr.message}`);
                }
                actionPersistedToSupabase = true;
                skipStateBlobPersist = true;
                const postSaveAudit = writeMutationHistoryAndAuditLog(client, {
                  actor,
                  mutations: latestMut?.generusId === transferred.id ? [latestMut] : [],
                  auditAction: "GROUP_TRANSFER",
                  auditEntityId: transferred.id,
                  auditDetails: { source: "MANUAL", generusId: transferred.id, targetKelompokId: transferred.kelompokId, scope: actor.scope },
                });
                if (!schedulePostSaveWork(request, postSaveAudit)) {
                  await postSaveAudit;
                }
              }
              skipRelationalMirror = true;
              result = transferred;
              break;
            }
            case "DELETE_JAMAAH": {
              const client = serverClient;
              const { deletedRecord, mutation } = deleteJamaahRecord(actor, {
                generusId: input.generusId,
                reason: input.reason,
              });

              let deletionMode: "soft_delete" | "hard_delete" = "soft_delete";
              let relatedTables: string[] = [];

              if (client) {
                const rel = await checkGenerusRelationsInSupabase(client, input.generusId);
                relatedTables = rel.relatedTables;
                const nowIso = deletedRecord.deletedAt || new Date().toISOString();

                const softUpdate = await withTimeout(
                  client
                    .from("generus")
                    .update({
                      is_deleted: true,
                      deleted_at: nowIso,
                      deleted_by: actor.username,
                      delete_reason: input.reason.trim(),
                      updated_at: nowIso,
                      updated_by: actor.username,
                    })
                    .eq("id", input.generusId)
                    .select("id"),
                  5000
                );

                if (softUpdate.error && isMissingSoftDeleteColError(softUpdate.error)) {
                  generusSupportsSoftDeleteCols = false;
                  if (rel.hasRelations) {
                    // Roll back local store removal if soft-delete column hasn't been migrated yet
                    upsertSingleJamaahInStore({ ...deletedRecord, isDeleted: false });
                    throw new Error(
                      `Data memiliki relasi pada tabel (${rel.relatedTables.join(", ")}). Jalankan migrasi SQL 20261206_generus_soft_delete.sql terlebih dahulu agar soft delete dapat menjaga integritas riwayat.`
                    );
                  }
                  const { error: delErr } = await withTimeout(
                    client.from("generus").delete().eq("id", input.generusId),
                    5000
                  );
                  if (delErr) {
                    upsertSingleJamaahInStore({ ...deletedRecord, isDeleted: false });
                    throw new Error(`Gagal menghapus data Generus di Supabase: ${delErr.message}`);
                  }
                  deletionMode = "hard_delete";
                } else if (softUpdate.error) {
                  upsertSingleJamaahInStore({ ...deletedRecord, isDeleted: false });
                  throw new Error(`Gagal menghapus data Generus di Supabase: ${softUpdate.error.message}`);
                } else {
                  generusSupportsSoftDeleteCols = true;
                  deletionMode = "soft_delete";
                }

                actionPersistedToSupabase = true;
                skipStateBlobPersist = true;

                // WAJIB: Nonaktifkan / bersihkan seluruh template biometrik milik Generus yang dihapus
                // agar wajahnya tidak pernah lagi terbaca aktif saat pendaftaran ulang atau presensi,
                // sambil tetap mempertahankan riwayat presensi historis.
                const bioCleanup = await cleanupGenerusBiometricsInSupabase(
                  client,
                  input.generusId,
                  deletionMode,
                  nowIso,
                  input.reason.trim(),
                );
                invalidateServerHydrationCache();

                const postDeleteAudit = writeMutationHistoryAndAuditLog(client, {
                  actor,
                  mutations: [mutation],
                  auditAction: "DELETE_GENERUS",
                  auditEntityId: input.generusId,
                  auditDetails: {
                    generusId: input.generusId,
                    nisInternal: deletedRecord.nisInternal,
                    namaLengkap: deletedRecord.namaLengkap,
                    kelompokId: deletedRecord.kelompokId,
                    deletionMode,
                    biometricCleaned: bioCleanup.cleaned,
                    relatedTables,
                    reason: input.reason.trim(),
                    scope: actor.scope,
                  },
                });
                if (!schedulePostSaveWork(request, postDeleteAudit)) {
                  await postDeleteAudit;
                }
              }

              removeJamaahFromStore(input.generusId, mutation);
              skipRelationalMirror = true;
              result = {
                id: input.generusId,
                namaLengkap: deletedRecord.namaLengkap,
                nisInternal: deletedRecord.nisInternal,
                deletionMode,
                biometricCleaned: true,
                relatedTables,
              };
              break;
            }
            case "RESTORE_JAMAAH": {
              if (!canMutateJamaah(actor)) {
                return jsonResponse(
                  { success: false, error: "DENY: Akun Viewer tidak dapat memulihkan data." },
                  403,
                );
              }
              const client = serverClient;
              const nowIso = new Date().toISOString();
              const storeNow = getJamaahStore();
              let targetRow = storeNow.jamaah.find((j) => j.id === input.generusId);

              if (client) {
                const { data: dbRow, error: fetchErr } = await withTimeout(
                  client
                    .from("generus")
                    .select(GENERUS_SELECT_WITH_SOFT_DELETE)
                    .eq("id", input.generusId)
                    .maybeSingle(),
                  4000,
                );
                if (fetchErr) {
                  throw new Error(`Gagal memeriksa arsip Generus: ${fetchErr.message}`);
                }
                if (dbRow) {
                  targetRow = mapDbGenerusRowToRecord(dbRow as Record<string, unknown>);
                }
              }

              if (!targetRow) {
                return jsonResponse(
                  { success: false, error: "Biodata arsip tidak ditemukan untuk dipulihkan." },
                  404,
                );
              }
              if (targetRow.isMerged) {
                throw new Error("Data yang sudah digabung (merge) tidak dapat dipulihkan.");
              }
              const targetKlp = storeNow.kelompoks.find((k) => k.id === targetRow!.kelompokId);
              if (!targetKlp || !canAccessKelompok(actor, targetKlp, storeNow.desas)) {
                return jsonResponse(
                  {
                    success: false,
                    error: "DENY: Anda tidak berwenang memulihkan data lintas kelompok/desa.",
                  },
                  403,
                );
              }

              let biometricStatus: "RESTORED" | "REQUIRES_REENROLL" = "REQUIRES_REENROLL";
              if (client) {
                const { error: restoreErr } = await withTimeout(
                  client
                    .from("generus")
                    .update({
                      is_deleted: false,
                      deleted_at: null,
                      deleted_by: null,
                      delete_reason: null,
                      updated_at: nowIso,
                      updated_by: actor.username,
                    })
                    .eq("id", input.generusId)
                    .select("id")
                    .single(),
                  5000,
                );
                if (restoreErr) {
                  throw new Error(`Gagal memulihkan biodata di Supabase: ${restoreErr.message}`);
                }

                // Pulihkan relasi biometrik HANYA bila persetujuan aktif & template 128-D valid masih tersedia
                if (input.restoreBiometricsIfValid) {
                  const [consentRes, tplRes] = await Promise.all([
                    withTimeout(
                      client
                        .from("biometric_consents")
                        .select("consent_given, status")
                        .eq("generus_id", input.generusId)
                        .maybeSingle(),
                      3000,
                    ),
                    withTimeout(
                      client
                        .from("face_templates")
                        .select("id, embedding")
                        .eq("generus_id", input.generusId)
                        .limit(1)
                        .maybeSingle(),
                      3000,
                    ),
                  ]);
                  const consentValid =
                    !consentRes.error &&
                    consentRes.data?.consent_given === true &&
                    consentRes.data?.status === "ACTIVE";
                  const tplData = tplRes.data as { id?: unknown; embedding?: unknown } | null;
                  const tplValid =
                    !tplRes.error &&
                    Boolean(tplData?.id) &&
                    Array.isArray(tplData?.embedding) &&
                    tplData.embedding.length === 128;

                  if (consentValid && tplValid && tplData?.id) {
                    await Promise.allSettled([
                      withTimeout(
                        client
                          .from("face_templates")
                          .update({ is_active: true })
                          .eq("id", tplData.id),
                        3000,
                      ),
                      withTimeout(
                        client
                          .from("face_enrollments")
                          .update({ status: "active", updated_at: nowIso })
                          .eq("generus_id", input.generusId),
                        3000,
                      ),
                      withTimeout(
                        client
                          .from("face_profiles")
                          .update({
                            registration_status: "BERHASIL_TERDAFTAR",
                            updated_at: nowIso,
                          })
                          .eq("generus_id", input.generusId),
                        3000,
                      ),
                    ]);
                    biometricStatus = "RESTORED";
                  }
                }
                invalidateServerHydrationCache();
                actionPersistedToSupabase = true;
                skipStateBlobPersist = true;
              }

              const restoredOut = restoreJamaahRecord(actor, {
                restoredRecord: targetRow,
                reason: input.reason.trim(),
              });

              if (client) {
                const postRestoreAudit = writeMutationHistoryAndAuditLog(client, {
                  actor,
                  mutations: [restoredOut.mutation],
                  auditAction: "RESTORE_GENERUS",
                  auditEntityId: input.generusId,
                  auditDetails: {
                    generusId: input.generusId,
                    nisInternal: restoredOut.restoredRecord.nisInternal,
                    namaLengkap: restoredOut.restoredRecord.namaLengkap,
                    biometricStatus,
                    reason: input.reason.trim(),
                  },
                });
                if (!schedulePostSaveWork(request, postRestoreAudit)) {
                  await postRestoreAudit;
                }
              }

              skipRelationalMirror = true;
              result = {
                record: restoredOut.restoredRecord,
                biometricStatus,
              };
              break;
            }
            case "WILAYAH_OP": {
              if (!isSuperadminActor(actor)) {
                return jsonResponse({ success: false, error: "Forbidden (403): Hanya Superadmin." }, 403);
              }
              lastWilayahLoadAtMs = 0;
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

              // Upload binary to Supabase Storage + relational metadata + separate snapshot table
              const client = getServerSupabaseClient();
              if (client && published.archive.storagePath) {
                try {
                  await withTimeout(
                    client.storage
                      .from("report-archives")
                      .upload(published.archive.storagePath, published.bytes, {
                        contentType: published.mimeType,
                        upsert: true,
                      }),
                    8000
                  );
                } catch {
                  // Non-blocking fallback
                }
                try {
                  const arc = published.archive;
                  await withTimeout(
                    client.from("report_archives").upsert(
                      {
                        id: arc.id,
                        nama_laporan: arc.namaLaporan,
                        jenis_laporan: arc.jenisLaporan,
                        format_file: arc.formatFile,
                        periode_preset: arc.periodePreset,
                        periode_mulai: arc.periodeMulai || null,
                        periode_selesai: arc.periodeSelesai || null,
                        filter_snapshot: arc.filterSnapshot || {},
                        data_snapshot: [],
                        row_count: arc.rowCount,
                        storage_bucket: arc.storageBucket || "report-archives",
                        storage_path: arc.storagePath || null,
                        file_size_bytes: arc.fileSizeBytes,
                        file_checksum_sha256: arc.fileChecksumSha256,
                        publisher_username: arc.publisherUsername,
                        publisher_name: arc.publisherName,
                        publisher_role: arc.publisherRole,
                        publisher_scope: arc.publisherScope,
                        status_proses: arc.statusProses,
                        is_deleted: false,
                        created_at: arc.createdAt,
                      },
                      { onConflict: "id" }
                    ),
                    4000
                  );
                  await withTimeout(
                    client.from("report_archive_snapshots").upsert(
                      {
                        archive_id: arc.id,
                        columns_snapshot: arc.columnsSnapshot || [],
                        data_snapshot: arc.dataSnapshot || [],
                        summary_snapshot: arc.summarySnapshot || {},
                        filter_snapshot: arc.filterSnapshot || {},
                      },
                      { onConflict: "archive_id" }
                    ),
                    4000
                  );
                } catch {
                  // Graceful if snapshot table not yet migrated
                }
              }
              skipRelationalMirror = true;
              result = { archiveId: published.archive.id, checksum: published.archive.fileChecksumSha256 };
              break;
            }
            case "DELETE_ARCHIVE": {
              deleteArchiveBySuperadmin(actor, input.archiveId, input.confirmationText, input.reason);
              const client = getServerSupabaseClient();
              if (client) {
                try {
                  await withTimeout(
                    client
                      .from("report_archives")
                      .update({
                        is_deleted: true,
                        deleted_by: actor.username,
                        deleted_at: new Date().toISOString(),
                        delete_reason: input.reason.trim(),
                      })
                      .eq("id", input.archiveId),
                    4000
                  );
                  await writeMutationHistoryAndAuditLog(client, {
                    actor,
                    auditAction: "DELETE_ARCHIVE",
                    auditEntityId: input.archiveId,
                    auditDetails: { reason: input.reason.trim() },
                  });
                } catch {
                  // Non-blocking
                }
              }
              skipRelationalMirror = true;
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

              const importStartMs = Date.now();
              const client = getServerSupabaseClient();
              let persistedToSupabase = false;
              let supabaseWarning: string | undefined;
              let dbRequestCount = 0;

              // Check idempotency directly in Supabase first when configured
              if (client) {
                try {
                  dbRequestCount++;
                  const { data: existingBatchRow } = await withTimeout(
                    client
                      .from("jamaah_import_batches")
                      .select("*")
                      .eq("idempotency_key", input.idempotencyKey)
                      .maybeSingle(),
                    2500
                  );
                  if (
                    existingBatchRow &&
                    (existingBatchRow.status === "BERHASIL" || existingBatchRow.status === "BERHASIL_SEBAGIAN") &&
                    (isGlobalOrDaerahAdmin(actor) || existingBatchRow.imported_by === actor.username)
                  ) {
                    return jsonResponse({
                      success: true,
                      result: {
                        isDuplicateRetry: true,
                        persistedToSupabase: true,
                        dbRequestCount,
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
                recordBatchHistory: input.recordBatchHistory,
              });

              if (client && !exec.isDuplicateRetry) {
                try {
                  const storeNow = getJamaahStore();
                  const recordMap = new Map(storeNow.jamaah.map((j) => [j.id, j]));
                  const targetRecords = exec.persistedRecords
                    .map((p) => ({
                      meta: p,
                      rec: recordMap.get(p.generusId),
                    }))
                    .filter(
                      (x): x is {
                        meta: { rowIndex: number; generusId: string; action: "INSERTED" | "UPDATED" };
                        rec: NonNullable<typeof x.rec>;
                      } => Boolean(x.rec)
                    );

                  // 1. Ensure wilayah reference rows exist in parallel before generus FK writes (1 RTT)
                  if (targetRecords.length > 0) {
                    const refPromises: Promise<unknown>[] = [];
                    if (storeNow.daerah.length > 0) {
                      dbRequestCount++;
                      refPromises.push(
                        withTimeout(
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
                          4000
                        )
                      );
                    }
                    if (storeNow.desas.length > 0) {
                      dbRequestCount++;
                      refPromises.push(
                        withTimeout(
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
                          4000
                        )
                      );
                    }
                    if (storeNow.kelompoks.length > 0) {
                      dbRequestCount++;
                      refPromises.push(
                        withTimeout(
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
                          4000
                        )
                      );
                    }
                    await Promise.all(refPromises);
                  }

                  // 2. Chunked Batch Upsert to public.generus (size=100, bounded concurrency=2, transient retry, sub-batch isolation)
                  const verifiedIds = new Set<string>();
                  const failedRowSet = new Set<number>();

                  const markRowDbFailed = (
                    t: (typeof targetRecords)[number],
                    errMsg: string
                  ) => {
                    failedRowSet.add(t.meta.rowIndex);
                    if (t.meta.action === "INSERTED") {
                      storeNow.jamaah = storeNow.jamaah.filter((j) => j.id !== t.rec.id);
                      exec.batch.insertedCount = Math.max(0, exec.batch.insertedCount - 1);
                    } else {
                      exec.batch.updatedCount = Math.max(0, exec.batch.updatedCount - 1);
                    }
                    exec.batch.failedCount += 1;
                    exec.batch.errorSummary.push(
                      `Baris #${t.meta.rowIndex} (${t.rec.namaLengkap}): Gagal DB (${errMsg})`
                    );
                    const itemRef = exec.batch.items?.find((it) => it.rowIndex === t.meta.rowIndex);
                    if (itemRef) {
                      itemRef.actionTaken = "FAILED";
                      itemRef.generusId = null;
                      itemRef.errorMessage = errMsg;
                    }
                  };

                  if (targetRecords.length > 0) {
                    const chunks = chunkArray(targetRecords, SUPABASE_UPSERT_BATCH_SIZE);
                    await runBoundedParallel(chunks, SUPABASE_MAX_CONCURRENT_BATCHES, async (chunk) => {
                      dbRequestCount++;
                      const upsertChunkRes = await runWithTransientRetry(() =>
                        withTimeout(
                          client
                            .from("generus")
                            .upsert(
                              chunk.map((t) => toGenerusDbRow(t.rec)),
                              { onConflict: "id" }
                            )
                            .select("id"),
                          8000
                        )
                      );

                      if (!upsertChunkRes.error && Array.isArray(upsertChunkRes.data)) {
                        for (const r of upsertChunkRes.data as Array<{ id: string }>) {
                          verifiedIds.add(r.id);
                        }
                        return;
                      }

                      // Bisect failed 100-row chunk into 10-row sub-chunks so valid rows persist fast
                      const subChunks = chunkArray(chunk, 10);
                      for (const sub of subChunks) {
                        dbRequestCount++;
                        const subRes = await runWithTransientRetry(() =>
                          withTimeout(
                            client
                              .from("generus")
                              .upsert(
                                sub.map((t) => toGenerusDbRow(t.rec)),
                                { onConflict: "id" }
                              )
                              .select("id"),
                            5000
                          )
                        );
                        if (!subRes.error && Array.isArray(subRes.data)) {
                          for (const r of subRes.data as Array<{ id: string }>) {
                            verifiedIds.add(r.id);
                          }
                          continue;
                        }

                        // Only inspect single rows in the failing <=10-row sub-chunk
                        for (const t of sub) {
                          dbRequestCount++;
                          const rowRes = await runWithTransientRetry(
                            () =>
                              withTimeout(
                                client
                                  .from("generus")
                                  .upsert(toGenerusDbRow(t.rec), { onConflict: "id" })
                                  .select("id"),
                                3000
                              ),
                            1
                          );
                          if (!rowRes.error && Array.isArray(rowRes.data) && rowRes.data.length > 0) {
                            verifiedIds.add(t.rec.id);
                          } else {
                            markRowDbFailed(t, rowRes.error?.message || "Tidak ada konfirmasi DB");
                          }
                        }
                      }
                    });

                    persistedToSupabase = verifiedIds.size > 0;
                    if (failedRowSet.size > 0) {
                      exec.batch.status =
                        exec.batch.insertedCount + exec.batch.updatedCount > 0
                          ? "BERHASIL_SEBAGIAN"
                          : "GAGAL";
                      saveJamaahStore(storeNow);
                    }
                  } else {
                    persistedToSupabase = true;
                  }

                  // 3. Optional private source document upload (never public)
                  let storagePath: string | undefined;
                  if (input.sourceFileBase64 && persistedToSupabase && input.recordBatchHistory !== false) {
                    try {
                      dbRequestCount++;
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

                  // 4. Persist mutation history & audit log (for verified rows only)
                  const verifiedMutations = exec.createdMutations.filter((m) => verifiedIds.has(m.generusId));
                  await writeMutationHistoryAndAuditLog(client, {
                    actor,
                    mutations: verifiedMutations,
                    auditAction: input.recordBatchHistory === false ? "BULK_IMPORT_CHUNK" : "BULK_IMPORT",
                    auditEntityId: exec.batch.id,
                    auditDetails: {
                      source: "FILE_IMPORT",
                      fileName: exec.batch.fileName,
                      fileType: exec.batch.fileType,
                      batchId: exec.batch.id,
                      insertedCount: exec.batch.insertedCount,
                      updatedCount: exec.batch.updatedCount,
                      skippedCount: exec.batch.skippedCount,
                      failedCount: exec.batch.failedCount,
                      durationMs: Date.now() - importStartMs,
                      dbRequestCount,
                      scope: actor.scope,
                      persistedToSupabase,
                    },
                  });

                  // 5. Record batch & items in Supabase import history tables (unless deferred to FINALIZE_BULK_IMPORT)
                  if (input.recordBatchHistory !== false) {
                    dbRequestCount++;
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
                        source_info: {
                          ...(exec.batch.sourceInfo || {}),
                          durationMs: Date.now() - importStartMs,
                          dbRequestCount,
                        },
                        imported_by: exec.batch.importedBy,
                        imported_by_role: exec.batch.importedByRole,
                        imported_by_scope: exec.batch.importedByScope,
                        total_rows_read: exec.batch.totalRowsRead,
                        inserted_count: exec.batch.insertedCount,
                        updated_count: exec.batch.updatedCount,
                        skipped_count: exec.batch.skippedCount,
                        failed_count: exec.batch.failedCount,
                        status: exec.batch.status,
                        error_summary: exec.batch.errorSummary.slice(0, 50),
                        created_at: exec.batch.createdAt,
                        completed_at: exec.batch.completedAt,
                      }),
                      4000
                    );

                    if (batchInsertErr) {
                      supabaseWarning = `Data jama'ah tersimpan, namun tabel riwayat impor belum tersedia di Supabase (${batchInsertErr.message}).`;
                    } else if (exec.batch.items && exec.batch.items.length > 0) {
                      const itemChunks = chunkArray(exec.batch.items, 200);
                      await runBoundedParallel(itemChunks, 2, async (itChunk) => {
                        dbRequestCount++;
                        await withTimeout(
                          client.from("jamaah_import_batch_items").insert(
                            itChunk.map((it) => ({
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
                          4000
                        );
                      });
                    }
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

              actionPersistedToSupabase = persistedToSupabase;
              skipRelationalMirror = true;
              result = {
                ...exec,
                persistedToSupabase,
                supabaseWarning,
                dbRequestCount,
                durationMs: Date.now() - importStartMs,
              };
              break;
            }
            case "FINALIZE_BULK_IMPORT": {
              if (!canMutateJamaah(actor)) {
                return jsonResponse(
                  { success: false, error: "DENY: Akun Viewer tidak berwenang mengimpor data." },
                  403
                );
              }
              const storeNow = getJamaahStore();
              if (!Array.isArray(storeNow.importBatches)) storeNow.importBatches = [];
              const existing = storeNow.importBatches.find((b) => b.idempotencyKey === input.idempotencyKey);
              if (existing) {
                result = {
                  batch: existing,
                  isDuplicateRetry: true,
                  persistedToSupabase: Boolean(getServerSupabaseClient()),
                };
                skipRelationalMirror = true;
                actionPersistedToSupabase = Boolean(getServerSupabaseClient());
                break;
              }

              const todayIso = new Date().toISOString().slice(0, 10);
              const nowIso = new Date().toISOString();
              let status: "BERHASIL" | "BERHASIL_SEBAGIAN" | "GAGAL" = "BERHASIL";
              if (input.failedCount > 0 && input.insertedCount + input.updatedCount === 0) {
                status = "GAGAL";
              } else if (input.failedCount > 0) {
                status = "BERHASIL_SEBAGIAN";
              }

              const batch = {
                id: `IMP-${todayIso.replace(/-/g, "")}-${Date.now().toString().slice(-5)}`,
                idempotencyKey: input.idempotencyKey,
                fileName: input.fileName,
                fileType: input.fileType,
                fileMime: input.fileMime,
                fileSizeBytes: input.fileSizeBytes,
                fileChecksumSha256: input.fileChecksumSha256,
                sourceInfo: { ...(input.sourceInfo || {}), durationMs: input.durationMs },
                importedBy: actor.username,
                importedByRole: actor.role,
                importedByScope: actor.scope,
                totalRowsRead: input.totalRowsRead,
                insertedCount: input.insertedCount,
                updatedCount: input.updatedCount,
                skippedCount: input.skippedCount,
                failedCount: input.failedCount,
                status,
                errorSummary: (input.errorSummary || []).slice(0, 50),
                items: input.items || [],
                createdAt: nowIso,
                completedAt: nowIso,
                updatedAt: nowIso,
              };

              storeNow.importBatches.unshift(batch);
              if (storeNow.importBatches.length > 100) {
                storeNow.importBatches = storeNow.importBatches.slice(0, 100);
              }
              storeNow.notifications.unshift({
                id: `ntf-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
                targetUsername: actor.username,
                targetRole: actor.role,
                targetScope: actor.scope,
                category: "DATA_QUALITY",
                severity: status === "GAGAL" ? "error" : status === "BERHASIL_SEBAGIAN" ? "warning" : "success",
                title: `Impor Data Generus (${status})`,
                message: `File ${input.fileName}: ${input.insertedCount} baru, ${input.updatedCount} diperbarui, ${input.skippedCount} dilewati, ${input.failedCount} gagal.`,
                isRead: false,
                createdAt: nowIso,
              });
              saveJamaahStore(storeNow);

              const client = getServerSupabaseClient();
              let persistedToSupabase = false;
              let supabaseWarning: string | undefined;
              if (client) {
                try {
                  const { error: batchErr } = await withTimeout(
                    client.from("jamaah_import_batches").insert({
                      id: batch.id,
                      idempotency_key: batch.idempotencyKey,
                      file_name: batch.fileName,
                      file_type: batch.fileType,
                      file_mime: batch.fileMime || null,
                      file_size_bytes: batch.fileSizeBytes,
                      file_checksum_sha256: batch.fileChecksumSha256 || null,
                      storage_bucket: "jamaah-import-files",
                      source_info: batch.sourceInfo || {},
                      imported_by: batch.importedBy,
                      imported_by_role: batch.importedByRole,
                      imported_by_scope: batch.importedByScope,
                      total_rows_read: batch.totalRowsRead,
                      inserted_count: batch.insertedCount,
                      updated_count: batch.updatedCount,
                      skipped_count: batch.skippedCount,
                      failed_count: batch.failedCount,
                      status: batch.status,
                      error_summary: batch.errorSummary,
                      created_at: batch.createdAt,
                      completed_at: batch.completedAt,
                    }),
                    4000
                  );
                  if (!batchErr && batch.items.length > 0) {
                    const itemChunks = chunkArray(batch.items, 200);
                    await runBoundedParallel(itemChunks, 2, (itChunk) =>
                      withTimeout(
                        client.from("jamaah_import_batch_items").insert(
                          itChunk.map((it) => ({
                            batch_id: batch.id,
                            row_index: it.rowIndex,
                            source_page_or_sheet: it.sourcePageOrSheet || null,
                            action_taken: it.actionTaken,
                            generus_id: it.generusId || null,
                            nama_lengkap: it.namaLengkap || null,
                            kelompok_id: it.kelompokId || null,
                            duplicate_status: it.duplicateStatus || null,
                            error_message: it.errorMessage || null,
                          }))
                        ),
                        4000
                      )
                    );
                  } else if (batchErr) {
                    supabaseWarning = batchErr.message;
                  }
                  await writeMutationHistoryAndAuditLog(client, {
                    actor,
                    auditAction: "BULK_IMPORT",
                    auditEntityId: batch.id,
                    auditDetails: {
                      source: "FILE_IMPORT",
                      fileName: batch.fileName,
                      fileType: batch.fileType,
                      batchId: batch.id,
                      insertedCount: batch.insertedCount,
                      updatedCount: batch.updatedCount,
                      skippedCount: batch.skippedCount,
                      failedCount: batch.failedCount,
                      durationMs: input.durationMs,
                      scope: actor.scope,
                      persistedToSupabase: true,
                    },
                  });
                  persistedToSupabase = input.insertedCount + input.updatedCount > 0 || !batchErr;
                } catch (err) {
                  supabaseWarning = err instanceof Error ? err.message : "Gagal mencatat ringkasan batch.";
                }
              }

              actionPersistedToSupabase = persistedToSupabase;
              skipRelationalMirror = true;
              result = {
                batch,
                isDuplicateRetry: false,
                persistedToSupabase,
                supabaseWarning,
              };
              break;
            }
          }

          let dbSync: { synced: boolean; warning?: string };
          if (skipStateBlobPersist && actionPersistedToSupabase) {
            // Fast single-record relational path already persisted & updated local server store
            dbSync = { synced: true };
            invalidateServerHydrationCache();
          } else {
            const latestStore = getJamaahStore();
            saveJamaahStore(latestStore);
            dbSync = await persistStoreToSupabaseIfConfigured(latestStore, actor, {
              skipRelationalMirror,
            });
            lastSupabaseLoadAtMs = 0;
            invalidateServerHydrationCache();
          }

          return jsonResponse({
            success: true,
            result,
            dbSync: {
              ...dbSync,
              persistedToSupabase: actionPersistedToSupabase,
            },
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
