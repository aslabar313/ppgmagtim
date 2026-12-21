// ============================================================================
// SERVER-ONLY SUPABASE HYDRATION & RELATIONAL SYNC HELPERS
// Never import this file from client components (reads service_role env vars).
// ============================================================================

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  getJamaahStore,
  mergeRemoteJamaahStore,
  normalizeDesaNameStr,
  normalizeGroupName,
} from "../jamaah/jamaahService";
import { stripArchiveHeavyPayload } from "../jamaah/reportingEngine";
import type { JamaahFullStore, JamaahRecord } from "../jamaah/types";
import type { PresensiActor } from "./rbac";
import type { AttendanceEvent, AttendanceStatus } from "./types";

const SERVER_HYDRATION_TTL_MS = 15_000;
const MASTER_WILAYAH_TTL_MS = 60_000;
let lastOperationalHydrationAtMs = 0;
let lastFullHydrationAtMs = 0;
let lastMasterWilayahAtMs = 0;
let inFlightOperationalHydration: Promise<void> | null = null;
let inFlightFullHydration: Promise<void> | null = null;
let inFlightMasterWilayah: Promise<void> | null = null;
const scopedHydrationAtMs = new Map<string, number>();
const inFlightScopedHydration = new Map<string, Promise<void>>();

export function invalidateServerHydrationCache(): void {
  lastOperationalHydrationAtMs = 0;
  lastFullHydrationAtMs = 0;
  lastMasterWilayahAtMs = 0;
  scopedHydrationAtMs.clear();
}

let cachedHydratorClient: SupabaseClient | null = null;
let cachedHydratorClientKey = "";

export function getServerSupabaseClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL || process.env.MONEV_SUPABASE_URL || "";
  const serviceKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.MONEV_SUPABASE_SERVICE_ROLE_KEY || "";
  if (!url || !serviceKey) return null;
  const cacheKey = `${url}::${serviceKey}`;
  if (cachedHydratorClient && cachedHydratorClientKey === cacheKey) {
    return cachedHydratorClient;
  }
  cachedHydratorClient = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  cachedHydratorClientKey = cacheKey;
  return cachedHydratorClient;
}

const GENERUS_OPERATIONAL_COLS =
  "id,nis_internal,kelompok_id,nama_lengkap,pronunciation_alias,jenis_kelamin,tanggal_lahir,alamat,nama_orang_tua,whatsapp_orang_tua,nama_sekolah,kelas,status_jamaah,rfid_uid,catatan,foto_url,is_merged,merged_into_id,is_deleted,created_at,updated_at,created_by,updated_by";

async function fetchPaginatedGenerusRows(db: SupabaseClient): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  const pageSize = 1000;
  for (let page = 0; page < 50; page++) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    const { data, error } = await db
      .from("generus")
      .select(GENERUS_OPERATIONAL_COLS)
      .order("id", { ascending: true })
      .range(from, to);
    if (error && /is_deleted/i.test(error.message || "")) {
      const fb = await db
        .from("generus")
        .select("*")
        .order("id", { ascending: true })
        .range(from, to);
      if (fb.error || !Array.isArray(fb.data) || fb.data.length === 0) break;
      rows.push(...(fb.data as Record<string, unknown>[]));
      if (fb.data.length < pageSize) break;
      continue;
    }
    if (error || !Array.isArray(data) || data.length === 0) break;
    rows.push(...(data as Record<string, unknown>[]));
    if (data.length < pageSize) break;
  }
  return rows;
}

function mapGenerusRowsToRecords(rows: Record<string, unknown>[]): JamaahRecord[] {
  return rows.map((g) => ({
    id: String(g.id),
    nisInternal: String(g.nis_internal || g.id),
    kelompokId: String(g.kelompok_id),
    namaLengkap: String(g.nama_lengkap),
    pronunciationAlias: g.pronunciation_alias ? String(g.pronunciation_alias) : undefined,
    jenisKelamin: g.jenis_kelamin === "Perempuan" ? "Perempuan" : "Laki-laki",
    tanggalLahir: g.tanggal_lahir ? String(g.tanggal_lahir).slice(0, 10) : "",
    alamat: String(g.alamat || ""),
    namaOrangTua: String(g.nama_orang_tua || ""),
    whatsappOrangTua: String(g.whatsapp_orang_tua || ""),
    namaSekolah: g.nama_sekolah ? String(g.nama_sekolah) : undefined,
    kelas: g.kelas ? String(g.kelas) : undefined,
    statusJamaah: (g.status_jamaah as JamaahRecord["statusJamaah"]) || "Aktif",
    rfidUid: g.rfid_uid ? String(g.rfid_uid) : undefined,
    catatan: String(g.catatan || ""),
    fotoUrl: g.foto_url ? String(g.foto_url) : undefined,
    isMerged: Boolean(g.is_merged),
    isDeleted: Boolean(g.is_deleted),
    mergedIntoId: g.merged_into_id ? String(g.merged_into_id) : null,
    createdAt: String(g.created_at || new Date().toISOString()),
    updatedAt: String(g.updated_at || new Date().toISOString()),
    createdBy: g.created_by ? String(g.created_by) : undefined,
    updatedBy: g.updated_by ? String(g.updated_by) : undefined,
  }));
}

/**
 * Hydrates Jama'ah data from Supabase with shared 15s TTL cache & in-flight
 * deduplication. By default (for presensi-sync & face-sync) loads ONLY
 * operational identity tables (desa_internal, tpq_kelompok, generus) and NEVER
 * downloads archives, mutations, or jamaah_state_store blobs.
 */
export async function hydrateJamaahStoreFromSupabase(
  db: SupabaseClient | null,
  options?: { force?: boolean; includeFullState?: boolean }
): Promise<void> {
  if (!db) return;
  const includeFull = Boolean(options?.includeFullState);
  const now = Date.now();

  if (!options?.force) {
    if (!includeFull && now - lastOperationalHydrationAtMs < SERVER_HYDRATION_TTL_MS) {
      return;
    }
    if (includeFull && now - lastFullHydrationAtMs < SERVER_HYDRATION_TTL_MS) {
      return;
    }
  }

  if (!includeFull && inFlightOperationalHydration) {
    return inFlightOperationalHydration;
  }
  if (includeFull && inFlightFullHydration) {
    return inFlightFullHydration;
  }

  const task = (async () => {
    try {
      const [generusRows, klpRes, desaRes, blobRes] = await Promise.all([
        fetchPaginatedGenerusRows(db),
        db.from("tpq_kelompok").select("*").limit(500),
        db.from("desa_internal").select("*").limit(100),
        includeFull
          ? db.from("jamaah_state_store").select("payload").eq("key", "jamaah_main_state").maybeSingle()
          : Promise.resolve({ data: null, error: null }),
      ]);

      const partial: Partial<JamaahFullStore> = {};

      if (includeFull && !blobRes.error && blobRes.data?.payload && typeof blobRes.data.payload === "object") {
        const rawPayload = blobRes.data.payload as Partial<JamaahFullStore>;
        Object.assign(partial, {
          ...rawPayload,
          archives: Array.isArray(rawPayload.archives)
            ? rawPayload.archives.map(stripArchiveHeavyPayload)
            : undefined,
          importBatches: Array.isArray(rawPayload.importBatches)
            ? rawPayload.importBatches.map((b) => ({ ...b, items: undefined }))
            : undefined,
        });
      }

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

      if (generusRows.length > 0) {
        partial.jamaah = mapGenerusRowsToRecords(generusRows);
      }

      // Legacy fallback: only fetch jamaah_state_store if operational tables are completely empty
      if (!includeFull && generusRows.length === 0 && (!klpRes.data || klpRes.data.length === 0)) {
        const legacyRes = await db
          .from("jamaah_state_store")
          .select("payload")
          .eq("key", "jamaah_main_state")
          .maybeSingle();
        if (!legacyRes.error && legacyRes.data?.payload && typeof legacyRes.data.payload === "object") {
          const p = legacyRes.data.payload as Partial<JamaahFullStore>;
          if (Array.isArray(p.desas)) partial.desas = p.desas;
          if (Array.isArray(p.kelompoks)) partial.kelompoks = p.kelompoks;
          if (Array.isArray(p.jamaah)) partial.jamaah = p.jamaah;
        }
      }

      if (Object.keys(partial).length > 0) {
        mergeRemoteJamaahStore(partial);
      }
      const ts = Date.now();
      lastOperationalHydrationAtMs = ts;
      if (includeFull) lastFullHydrationAtMs = ts;
    } catch {
      // Keep existing store if hydration fails
    } finally {
      if (includeFull) inFlightFullHydration = null;
      else inFlightOperationalHydration = null;
    }
  })();

  if (includeFull) inFlightFullHydration = task;
  else inFlightOperationalHydration = task;
  return task;
}

export async function ensureMasterWilayahLoaded(
  db: SupabaseClient | null,
  options?: { force?: boolean },
): Promise<void> {
  if (!db) return;
  const now = Date.now();
  if (!options?.force && now - lastMasterWilayahAtMs < MASTER_WILAYAH_TTL_MS) {
    return;
  }
  if (inFlightMasterWilayah) {
    return inFlightMasterWilayah;
  }
  inFlightMasterWilayah = (async () => {
    try {
      const [desaRes, klpRes] = await Promise.all([
        db.from("desa_internal").select("*").limit(100),
        db.from("tpq_kelompok").select("*").limit(500),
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
      if (Object.keys(partial).length > 0) {
        mergeRemoteJamaahStore(partial);
      }
      lastMasterWilayahAtMs = Date.now();
    } catch {
      // Keep cached wilayah store
    } finally {
      inFlightMasterWilayah = null;
    }
  })();
  return inFlightMasterWilayah;
}

export function resolveActorWilayahIds(
  actor: PresensiActor,
  filter?: { kelompokId?: string; desaId?: string },
): {
  isDaerahWide: boolean;
  desaId?: string;
  kelompokId?: string;
  kelompokIds: string[];
} {
  const store = getJamaahStore();

  if (actor.scopeType === "KELOMPOK" && actor.kelompokName) {
    const normKlp = normalizeGroupName(actor.kelompokName).toLowerCase();
    const klp = store.kelompoks.find((k) => k.namaKelompok.toLowerCase() === normKlp);
    return {
      isDaerahWide: false,
      desaId: klp?.desaId,
      kelompokId: klp?.id,
      kelompokIds: klp ? [klp.id] : [],
    };
  }

  if (actor.scopeType === "DESA" && actor.desaName) {
    const normDesa = normalizeDesaNameStr(actor.desaName).toLowerCase();
    const desa = store.desas.find((d) => d.nama.toLowerCase() === normDesa);
    const desaKlps = desa ? store.kelompoks.filter((k) => k.desaId === desa.id) : [];
    const requestedKlp =
      filter?.kelompokId && desaKlps.some((k) => k.id === filter.kelompokId)
        ? filter.kelompokId
        : undefined;
    return {
      isDaerahWide: false,
      desaId: desa?.id,
      kelompokId: requestedKlp,
      kelompokIds: requestedKlp ? [requestedKlp] : desaKlps.map((k) => k.id),
    };
  }

  // Daerah / Superadmin (optionally narrowed by query param)
  if (filter?.kelompokId) {
    const klp = store.kelompoks.find((k) => k.id === filter.kelompokId);
    return {
      isDaerahWide: false,
      desaId: klp?.desaId,
      kelompokId: klp?.id || filter.kelompokId,
      kelompokIds: [klp?.id || filter.kelompokId],
    };
  }
  if (filter?.desaId) {
    const desaKlps = store.kelompoks.filter((k) => k.desaId === filter.desaId);
    return {
      isDaerahWide: false,
      desaId: filter.desaId,
      kelompokIds: desaKlps.map((k) => k.id),
    };
  }

  return {
    isDaerahWide: true,
    kelompokIds: [],
  };
}

/**
 * Hydrates ONLY the actor's scoped Generus records from Supabase (e.g. ~35 rows for
 * Admin Kelompok instead of loading all 950+ rows every 15 seconds).
 */
export async function hydrateScopedJamaahForActor(
  db: SupabaseClient | null,
  actor: PresensiActor,
  options?: { kelompokId?: string; desaId?: string; force?: boolean },
): Promise<ReturnType<typeof resolveActorWilayahIds>> {
  await ensureMasterWilayahLoaded(db, { force: options?.force });
  const scope = resolveActorWilayahIds(actor, options);
  if (!db) return scope;

  if (scope.isDaerahWide) {
    await hydrateJamaahStoreFromSupabase(db, { force: options?.force });
    return scope;
  }

  if (scope.kelompokIds.length === 0) {
    return scope;
  }

  const scopeKey = scope.kelompokId
    ? `klp:${scope.kelompokId}`
    : `desa:${scope.desaId || scope.kelompokIds.join(",")}`;
  const now = Date.now();
  const lastAt = scopedHydrationAtMs.get(scopeKey) || 0;
  if (!options?.force && now - lastAt < SERVER_HYDRATION_TTL_MS) {
    return scope;
  }

  const existingFlight = inFlightScopedHydration.get(scopeKey);
  if (existingFlight) {
    await existingFlight;
    return scope;
  }

  const task = (async () => {
    try {
      const query =
        scope.kelompokIds.length === 1
          ? db.from("generus").select(GENERUS_OPERATIONAL_COLS).eq("kelompok_id", scope.kelompokIds[0]).limit(1000)
          : db.from("generus").select(GENERUS_OPERATIONAL_COLS).in("kelompok_id", scope.kelompokIds).limit(2000);
      const { data, error } = await query;
      if (!error && Array.isArray(data) && data.length > 0) {
        mergeRemoteJamaahStore({
          jamaah: mapGenerusRowsToRecords(data as Record<string, unknown>[]),
        });
      }
      scopedHydrationAtMs.set(scopeKey, Date.now());
    } catch {
      // Retain existing store on transient errors
    } finally {
      inFlightScopedHydration.delete(scopeKey);
    }
  })();

  inFlightScopedHydration.set(scopeKey, task);
  await task;
  return scope;
}

const ENTITY_CACHE_TTL_MS = 60_000;
const verifiedGenerusCache = new Map<string, number>();
const verifiedEventCache = new Map<string, { updatedAt: string; expiresAt: number }>();

export function invalidateEventSyncCache(eventId?: string): void {
  if (!eventId) {
    verifiedEventCache.clear();
    return;
  }
  verifiedEventCache.delete(eventId);
}

export async function ensureGenerusExistsInSupabase(
  db: SupabaseClient,
  generusId: string,
): Promise<{ ok: boolean; error?: string }> {
  const cachedExp = verifiedGenerusCache.get(generusId) || 0;
  if (cachedExp > Date.now()) {
    return { ok: true };
  }

  const existing = await db
    .from("generus")
    .select("id")
    .eq("id", generusId)
    .maybeSingle();

  if (!existing.error && existing.data?.id) {
    verifiedGenerusCache.set(generusId, Date.now() + ENTITY_CACHE_TTL_MS);
    return { ok: true };
  }

  const localRecord = getJamaahStore().jamaah.find((j) => j.id === generusId);
  if (!localRecord) {
    return {
      ok: false,
      error: `ID Generus '${generusId}' tidak ditemukan di database utama.`,
    };
  }

  const { error } = await db.from("generus").upsert(
    {
      id: localRecord.id,
      nis_internal: localRecord.nisInternal,
      kelompok_id: localRecord.kelompokId,
      nama_lengkap: localRecord.namaLengkap,
      jenis_kelamin: localRecord.jenisKelamin,
      tanggal_lahir: localRecord.tanggalLahir || null,
      alamat: localRecord.alamat || "",
      nama_orang_tua: localRecord.namaOrangTua || "",
      whatsapp_orang_tua: localRecord.whatsappOrangTua || "",
      nama_sekolah: localRecord.namaSekolah || null,
      kelas: localRecord.kelas || null,
      status_jamaah: localRecord.statusJamaah || "Aktif",
      rfid_uid: localRecord.rfidUid || null,
      catatan: localRecord.catatan || "",
      foto_url: localRecord.fotoUrl || "",
      merged_into_id: localRecord.mergedIntoId || null,
      is_merged: Boolean(localRecord.isMerged),
      created_at: localRecord.createdAt,
      updated_at: localRecord.updatedAt,
      created_by: localRecord.createdBy || null,
      updated_by: localRecord.updatedBy || null,
    },
    { onConflict: "id" },
  );

  if (error) {
    return { ok: false, error: `Gagal menyinkronkan Generus ke Supabase: ${error.message}` };
  }
  verifiedGenerusCache.set(generusId, Date.now() + ENTITY_CACHE_TTL_MS);
  return { ok: true };
}

function mapEventStatusToDb(
  status: AttendanceEvent["status"],
): "Terjadwal" | "Berjalan" | "Selesai" | "Batal" {
  if (status === "ACTIVE" || status === "IN_PROGRESS" || status === "OPEN") return "Berjalan";
  if (status === "COMPLETED") return "Selesai";
  if (status === "CANCELLED") return "Batal";
  return "Terjadwal";
}

function mapEventJenisToDb(
  evt: AttendanceEvent,
):
  | "Pengajian rutin"
  | "Pengajian kelompok"
  | "Pengajian tingkat desa internal"
  | "Pengajian tingkat daerah"
  | "Kegiatan khusus atau insidental" {
  if (evt.cakupan === "DAERAH") return "Pengajian tingkat daerah";
  if (evt.cakupan === "DESA") return "Pengajian tingkat desa internal";
  if (evt.kategori === "PENGAJIAN") return "Pengajian kelompok";
  return "Kegiatan khusus atau insidental";
}

export async function ensureEventExistsInSupabase(
  db: SupabaseClient,
  evt: AttendanceEvent,
  options?: { force?: boolean },
): Promise<{ ok: boolean; error?: string }> {
  const stamp = evt.updatedAt || evt.status || "";
  if (!options?.force) {
    const cached = verifiedEventCache.get(evt.id);
    if (cached && cached.expiresAt > Date.now() && cached.updatedAt === stamp) {
      return { ok: true };
    }
  }
  const basePayload = {
    id: evt.id,
    nama_kegiatan: evt.namaKegiatan,
    jenis_kegiatan: mapEventJenisToDb(evt),
    tanggal: evt.tanggal,
    waktu_mulai: evt.waktuMulai || null,
    waktu_selesai: evt.waktuSelesai || null,
    toleransi_menit: evt.toleransiMenit ?? 10,
    lokasi: evt.lokasi || "",
    penyelenggara: evt.penyelenggara || "",
    desa_id: evt.desaId || null,
    kelompok_id: evt.kelompokId || null,
    sasaran_kategori: evt.sasaranKategori || [],
    status: mapEventStatusToDb(evt.status),
    cakupan: evt.cakupan || "KELOMPOK",
    deskripsi: evt.deskripsi || "",
    penanggung_jawab: evt.penanggungJawab || "",
    petugas_usernames: evt.petugasUsernames || [],
    method_preset: evt.methodPreset || "MANUAL_RFID",
    enabled_methods: evt.enabledMethods || ["MANUAL", "RFID"],
    face_recognition_approved: Boolean(evt.faceRecognitionApproved),
    allowed_device_ids: evt.allowedDeviceIds || [],
    created_by: evt.createdBy || null,
    updated_by: evt.updatedBy || null,
    created_at: evt.createdAt,
    updated_at: evt.updatedAt || new Date().toISOString(),
  };

  const extended = await db.from("kegiatan").upsert(
    {
      ...basePayload,
      activity_type_id: evt.activityTypeId || null,
      catalog_snapshot_nama: evt.catalogSnapshotNama || evt.jenisKegiatanNama || evt.namaKegiatan,
      tanggal_selesai: evt.tanggalSelesai || evt.tanggal,
      is_overnight: Boolean(evt.isOvernight),
      requires_approval: Boolean(evt.requiresApproval),
      approval_status: evt.approvalStatus || "NOT_REQUIRED",
    },
    { onConflict: "id" },
  );

  if (!extended.error) {
    verifiedEventCache.set(evt.id, { updatedAt: stamp, expiresAt: Date.now() + ENTITY_CACHE_TTL_MS });
    return { ok: true };
  }

  // Fallback for pre-20261203 schema if new columns aren't migrated yet
  const { error } = await db.from("kegiatan").upsert(basePayload, { onConflict: "id" });

  if (error) {
    return { ok: false, error: `Gagal menyinkronkan kegiatan ke Supabase: ${error.message}` };
  }
  verifiedEventCache.set(evt.id, { updatedAt: stamp, expiresAt: Date.now() + ENTITY_CACHE_TTL_MS });
  return { ok: true };
}

export function mapStatusToDbStatus(
  status: AttendanceStatus,
): "Hadir" | "Terlambat" | "Izin" | "Sakit" | "Alfa" | "Belum Ada Keterangan" {
  if (status === "HADIR") return "Hadir";
  if (status === "TERLAMBAT") return "Terlambat";
  if (status === "IZIN") return "Izin";
  if (status === "SAKIT") return "Sakit";
  if (status === "BELUM_ADA_KETERANGAN") return "Belum Ada Keterangan";
  return "Alfa";
}

export function mapStatusToLegacy4ValueDbStatus(
  status: AttendanceStatus,
): "Hadir" | "Izin" | "Sakit" | "Alfa" {
  if (status === "HADIR" || status === "TERLAMBAT") return "Hadir";
  if (status === "IZIN") return "Izin";
  if (status === "SAKIT") return "Sakit";
  return "Alfa";
}
