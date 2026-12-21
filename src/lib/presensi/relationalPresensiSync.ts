// ============================================================================
// SERVER-ONLY RELATIONAL PRESENSI SYNC HELPERS
// Replaces the monolithic `presensi_main_state` JSONB blob with direct,
// scope-filtered PostgreSQL queries across `kegiatan`, `presensi`, and
// `attendance_sessions` so 30 concurrent kelompok admins never overwrite each other.
// ============================================================================

import type { SupabaseClient } from "@supabase/supabase-js";
import { getJamaahStore } from "../jamaah/jamaahService";
import { calculateDynamicAge, getAgeCategoryFromAge } from "../jamaah/ageAndPeriod";
import {
  DEFAULT_ACTIVITY_TYPES,
  getPresensiStore,
} from "./presensiService";
import {
  canActorAccessDesa,
  canActorAccessEvent,
  canActorAccessKelompok,
  isDaerahLevelActor,
  type PresensiActor,
} from "./rbac";
import {
  mapStatusToDbStatus,
  mapStatusToLegacy4ValueDbStatus,
  resolveActorWilayahIds,
} from "./serverSupabaseHydrator";
import type {
  ActivityApprovalRequest,
  AttendanceCorrectionRecord,
  AttendanceDevice,
  AttendanceEvent,
  AttendanceMethod,
  AttendanceMethodPreset,
  AttendanceSessionRecord,
  AttendanceSessionStatus,
  AttendanceStatus,
  AttendanceTransaction,
  BiometricPrivacyRecord,
  EventScope,
  EventStatus,
  MasterActivityType,
  PresensiSystemConfig,
  PresensiUnifiedStore,
  RfidCardRecord,
  RfidScanLog,
} from "./types";

const CONFIG_STORE_KEY = "presensi_system_config";

function toHHmm(val: unknown, fallback: string): string {
  if (typeof val !== "string" || !val.trim()) return fallback;
  const m = val.trim().match(/^(\d{1,2}:\d{2})/);
  return m ? m[1].padStart(5, "0") : fallback;
}

export function mapDbStatusToAttendanceStatus(dbStatus: unknown): AttendanceStatus {
  const s = String(dbStatus || "").trim().toLowerCase();
  if (s === "hadir") return "HADIR";
  if (s === "terlambat") return "TERLAMBAT";
  if (s === "izin") return "IZIN";
  if (s === "sakit") return "SAKIT";
  if (s === "belum ada keterangan" || s === "belum_ada_keterangan") return "BELUM_ADA_KETERANGAN";
  return "ALPA";
}

function mapDbMethodToAttendanceMethod(val: unknown): AttendanceMethod {
  const s = String(val || "").trim().toUpperCase();
  if (s === "RFID") return "RFID";
  if (s === "FACE_RECOGNITION" || s === "FACE") return "FACE_RECOGNITION";
  return "MANUAL";
}

function mapDbEventStatusToDomain(
  dbStatus: unknown,
  requiresApproval: boolean,
  approvalStatus: string,
): EventStatus {
  const s = String(dbStatus || "").trim();
  if (s === "Berjalan") return "ACTIVE";
  if (s === "Selesai") return "COMPLETED";
  if (s === "Batal") return "CANCELLED";
  if (requiresApproval && approvalStatus !== "APPROVED") return "DRAFT";
  return "READY";
}

function inferActivityCategory(
  jenisKegiatan: unknown,
  activityType?: MasterActivityType,
): MasterActivityType["kategori"] {
  if (activityType) return activityType.kategori;
  const s = String(jenisKegiatan || "").toLowerCase();
  if (s.includes("pengajian")) return "PENGAJIAN";
  if (s.includes("khusus")) return "KEGIATAN_LAINNYA";
  return "ORGANISASI";
}

function isPgUniqueViolation(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === "23505") return true;
  const msg = (error.message || "").toLowerCase();
  return (
    msg.includes("duplicate key") ||
    msg.includes("uq_presensi_generus_kegiatan") ||
    msg.includes("uq_presensi_idempotency") ||
    msg.includes("presensi_generus_id_tanggal_jenis_pengajian_key")
  );
}

export function isMissingColumnOrTableError(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "42703" || error.code === "PGRST204") return true;
  const msg = (error.message || "").toLowerCase();
  return (
    msg.includes("does not exist") ||
    msg.includes("could not find") ||
    msg.includes("schema cache")
  );
}

export async function persistPresensiConfigToSupabase(
  db: SupabaseClient | null,
  config: PresensiSystemConfig,
  actor: PresensiActor,
): Promise<{ synced: boolean; warning?: string }> {
  if (!db) return { synced: false, warning: "SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi." };
  const rowPayload = {
    key: CONFIG_STORE_KEY,
    payload: { config },
    updated_by: actor.username,
    updated_role: actor.rawRole,
    updated_at: new Date().toISOString(),
  };
  try {
    const res = await db.from("presensi_state_store").upsert(rowPayload, { onConflict: "key" });
    if (!res.error) return { synced: true };
    const fb = await db.from("jamaah_state_store").upsert(rowPayload, { onConflict: "key" });
    if (!fb.error) return { synced: true };
    return { synced: false, warning: fb.error.message };
  } catch (err) {
    return {
      synced: false,
      warning: err instanceof Error ? err.message : "Gagal menyimpan konfigurasi presensi.",
    };
  }
}

export async function loadScopedPresensiRelational(
  db: SupabaseClient | null,
  actor: PresensiActor,
  options?: { eventId?: string; kelompokId?: string; desaId?: string },
): Promise<{
  synced: boolean;
  warning?: string;
  data: Partial<PresensiUnifiedStore>;
}> {
  const localFallback = getPresensiStore();
  if (!db) {
    return {
      synced: false,
      warning: "SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi di server.",
      data: localFallback,
    };
  }

  const jamaahStore = getJamaahStore();
  const desaById = new Map(jamaahStore.desas.map((d) => [d.id, d]));
  const klpById = new Map(jamaahStore.kelompoks.map((k) => [k.id, k]));
  const jamaahById = new Map(jamaahStore.jamaah.map((j) => [j.id, j]));
  const scope = resolveActorWilayahIds(actor, {
    kelompokId: options?.kelompokId,
    desaId: options?.desaId,
  });

  // Build scope-filtered PostgreSQL queries (filters BEFORE order/limit for PostgrestFilterBuilder)
  let kegiatanQuery = db.from("kegiatan").select("*");
  if (actor.scopeType === "KELOMPOK" && scope.kelompokId) {
    if (scope.desaId) {
      kegiatanQuery = kegiatanQuery.or(
        `kelompok_id.eq.${scope.kelompokId},and(cakupan.eq.DESA,desa_id.eq.${scope.desaId}),cakupan.eq.DAERAH`,
      );
    } else {
      kegiatanQuery = kegiatanQuery.or(`kelompok_id.eq.${scope.kelompokId},cakupan.eq.DAERAH`);
    }
  } else if (actor.scopeType === "DESA" && scope.desaId) {
    kegiatanQuery = kegiatanQuery.or(`desa_id.eq.${scope.desaId},cakupan.eq.DAERAH`);
  } else if (options?.kelompokId) {
    kegiatanQuery = kegiatanQuery.eq("kelompok_id", options.kelompokId);
  } else if (options?.desaId) {
    kegiatanQuery = kegiatanQuery.eq("desa_id", options.desaId);
  }

  let presensiQuery = db.from("presensi").select("*");
  if (options?.eventId) {
    presensiQuery = presensiQuery.eq("kegiatan_id", options.eventId);
  }
  if (actor.scopeType === "KELOMPOK" && scope.kelompokId) {
    presensiQuery = presensiQuery.eq("kelompok_id_at_time", scope.kelompokId);
  } else if (actor.scopeType === "DESA" && scope.desaId) {
    presensiQuery = presensiQuery.eq("desa_id_at_time", scope.desaId);
  } else if (options?.kelompokId) {
    presensiQuery = presensiQuery.eq("kelompok_id_at_time", options.kelompokId);
  } else if (options?.desaId) {
    presensiQuery = presensiQuery.eq("desa_id_at_time", options.desaId);
  }

  let sessionsQuery = db.from("attendance_sessions").select("*");
  if (options?.eventId) {
    sessionsQuery = sessionsQuery.eq("kegiatan_id", options.eventId);
  }
  if (actor.scopeType === "KELOMPOK" && scope.kelompokId) {
    sessionsQuery = sessionsQuery.eq("kelompok_id", scope.kelompokId);
  } else if (actor.scopeType === "DESA" && scope.desaId) {
    sessionsQuery = sessionsQuery.eq("desa_id", scope.desaId);
  }

  let approvalsQuery = db.from("kegiatan_permohonan").select("*");
  if (actor.scopeType === "KELOMPOK" && scope.kelompokId) {
    approvalsQuery = approvalsQuery.eq("kelompok_id", scope.kelompokId);
  } else if (actor.scopeType === "DESA" && scope.desaId) {
    approvalsQuery = approvalsQuery.eq("desa_id", scope.desaId);
  }

  const [
    actRes,
    kegRes,
    presRes,
    sessRes,
    appRes,
    devRes,
    cardsRes,
    rfidLogRes,
    corrRes,
    consentRes,
    cfgRes,
  ] = await Promise.all([
    db.from("master_jenis_kegiatan").select("*").order("urutan", { ascending: true }).limit(200),
    kegiatanQuery.order("tanggal", { ascending: false }).limit(400),
    presensiQuery.order("tanggal", { ascending: false }).order("created_at", { ascending: false }).limit(2000),
    sessionsQuery.order("started_at", { ascending: false }).limit(200),
    approvalsQuery.order("created_at", { ascending: false }).limit(200),
    db.from("attendance_devices").select("*").limit(200),
    db.from("rfid_cards").select("*").limit(2000),
    db.from("rfid_scan_logs").select("*").order("scanned_at", { ascending: false }).limit(200),
    db.from("attendance_corrections").select("*").order("created_at", { ascending: false }).limit(300),
    db.from("biometric_consents").select("*").limit(2000),
    db.from("presensi_state_store").select("payload").eq("key", CONFIG_STORE_KEY).maybeSingle(),
  ]);

  const defaultById = new Map(DEFAULT_ACTIVITY_TYPES.map((d) => [d.id, d]));
  const mappedDbActivityTypes: MasterActivityType[] =
    !actRes.error && Array.isArray(actRes.data) && actRes.data.length > 0
      ? actRes.data.map((a: Record<string, unknown>) => {
          const id = String(a.id);
          const def = defaultById.get(id);
          const tingkat = String(a.tingkat_organisasi || def?.tingkatOrganisasi || "KELOMPOK") as EventScope;
          const dbAllowedScopes = Array.isArray(a.allowed_scopes)
            ? a.allowed_scopes.map((s) => String(s) as EventScope)
            : undefined;
          const hasUpdatedAfterDefault =
            Boolean(a.updated_at) && String(a.updated_at) > "2026-01-01T00:00:00.000Z";
          return {
            id,
            kode: String(a.kode),
            nama: hasUpdatedAfterDefault || !def ? String(a.nama) : def.nama,
            tingkatOrganisasi: tingkat,
            allowedScopes:
              dbAllowedScopes && dbAllowedScopes.length > 0
                ? dbAllowedScopes
                : def?.allowedScopes || [tingkat],
            isAdditional:
              typeof a.is_additional === "boolean"
                ? Boolean(a.is_additional)
                : def
                  ? Boolean(def.isAdditional)
                  : true,
            isDeleted: Boolean(a.is_deleted),
            deletedAt: a.deleted_at ? String(a.deleted_at) : undefined,
            deletedBy: a.deleted_by ? String(a.deleted_by) : undefined,
            createdBy: a.created_by ? String(a.created_by) : undefined,
            updatedBy: a.updated_by ? String(a.updated_by) : undefined,
            kategori: (String(a.kategori || def?.kategori || "PENGAJIAN") as MasterActivityType["kategori"]),
            butuhPresensi: a.butuh_presensi !== false,
            allowedMethods: Array.isArray(a.allowed_methods)
              ? (a.allowed_methods as AttendanceMethod[])
              : ["MANUAL", "RFID", "FACE_RECOGNITION"],
            defaultToleransiMenit: Number(a.default_toleransi_menit ?? 15),
            urutan: hasUpdatedAfterDefault || !def ? Number(a.urutan ?? 100) : def.urutan,
            requiresSpecialApproval: Boolean(a.requires_special_approval),
            isActive: a.is_active !== false,
            deskripsi: a.deskripsi ? String(a.deskripsi) : "",
            createdAt: String(a.created_at || new Date().toISOString()),
            updatedAt: String(a.updated_at || new Date().toISOString()),
          };
        })
      : [];
  const mergedActivityMap = new Map<string, MasterActivityType>();
  DEFAULT_ACTIVITY_TYPES.forEach((d) => mergedActivityMap.set(d.id, { ...d }));
  mappedDbActivityTypes.forEach((m) => mergedActivityMap.set(m.id, m));
  const activityTypes: MasterActivityType[] = Array.from(mergedActivityMap.values());
  const actById = new Map(activityTypes.map((a) => [a.id, a]));

  const events: AttendanceEvent[] =
    !kegRes.error && Array.isArray(kegRes.data)
      ? kegRes.data
          .map((e: Record<string, unknown>): AttendanceEvent => {
            const actTypeId = e.activity_type_id ? String(e.activity_type_id) : "";
            const actType = actById.get(actTypeId);
            const klpId = e.kelompok_id ? String(e.kelompok_id) : undefined;
            const klp = klpId ? klpById.get(klpId) : undefined;
            const desaId = e.desa_id ? String(e.desa_id) : klp?.desaId;
            const desa = desaId ? desaById.get(desaId) : undefined;
            const requiresApproval = Boolean(e.requires_approval);
            const approvalStatus = String(e.approval_status || "NOT_REQUIRED") as AttendanceEvent["approvalStatus"];

            return {
              id: String(e.id),
              namaKegiatan: String(e.nama_kegiatan),
              activityTypeId: actTypeId || "cat-klp-07",
              jenisKegiatanNama: actType?.nama || String(e.catalog_snapshot_nama || e.nama_kegiatan),
              catalogSnapshotNama: e.catalog_snapshot_nama
                ? String(e.catalog_snapshot_nama)
                : actType?.nama || String(e.nama_kegiatan),
              kategori: inferActivityCategory(e.jenis_kegiatan, actType),
              deskripsi: String(e.deskripsi || ""),
              tanggal: String(e.tanggal).slice(0, 10),
              tanggalSelesai: e.tanggal_selesai ? String(e.tanggal_selesai).slice(0, 10) : String(e.tanggal).slice(0, 10),
              waktuMulai: toHHmm(e.waktu_mulai, "16:00"),
              waktuSelesai: toHHmm(e.waktu_selesai, "17:30"),
              isOvernight: Boolean(e.is_overnight),
              toleransiMenit: Number(e.toleransi_menit ?? 15),
              lokasi: String(e.lokasi || ""),
              cakupan: (String(e.cakupan || "KELOMPOK") as EventScope),
              desaId,
              desaName: desa?.nama,
              kelompokId: klpId,
              kelompokName: klp?.namaKelompok,
              penyelenggara: String(e.penyelenggara || klp?.namaKelompok || desa?.nama || "PPG"),
              penanggungJawab: String(e.penanggung_jawab || ""),
              petugasUsernames: Array.isArray(e.petugas_usernames)
                ? e.petugas_usernames.map(String)
                : [],
              sasaranKategori: Array.isArray(e.sasaran_kategori)
                ? e.sasaran_kategori.map(String)
                : [],
              methodPreset: (String(e.method_preset || "ALL_METHODS") as AttendanceMethodPreset),
              enabledMethods: Array.isArray(e.enabled_methods)
                ? (e.enabled_methods as AttendanceMethod[])
                : ["MANUAL", "RFID", "FACE_RECOGNITION"],
              faceRecognitionApproved: e.face_recognition_approved !== false,
              allowedDeviceIds: Array.isArray(e.allowed_device_ids)
                ? e.allowed_device_ids.map(String)
                : [],
              status: mapDbEventStatusToDomain(
                e.status,
                requiresApproval,
                approvalStatus || "NOT_REQUIRED",
              ),
              requiresApproval,
              approvalStatus,
              activatedBy: e.activated_by ? String(e.activated_by) : undefined,
              activatedAt: e.activated_at ? String(e.activated_at) : undefined,
              completedBy: e.completed_by ? String(e.completed_by) : undefined,
              completedAt: e.completed_at ? String(e.completed_at) : undefined,
              createdBy: String(e.created_by || "system"),
              updatedBy: String(e.updated_by || e.created_by || "system"),
              createdAt: String(e.created_at || new Date().toISOString()),
              updatedAt: String(e.updated_at || e.created_at || new Date().toISOString()),
            };
          })
          .filter((evt) => canActorAccessEvent(actor, evt))
      : [];

  const transactions: AttendanceTransaction[] =
    !presRes.error && Array.isArray(presRes.data)
      ? presRes.data
          .map((r: Record<string, unknown>): AttendanceTransaction | null => {
            const participantId = String(r.generus_id || "");
            const g = jamaahById.get(participantId);
            const klpId = String(r.kelompok_id_at_time || g?.kelompokId || "");
            const klp = klpById.get(klpId);
            const desaId = String(r.desa_id_at_time || klp?.desaId || "");
            const desa = desaById.get(desaId);
            const namaKelompok = klp?.namaKelompok || "";
            const namaDesa = desa?.nama || "";
            if (!isDaerahLevelActor(actor) && !canActorAccessKelompok(actor, namaKelompok, namaDesa)) {
              return null;
            }
            const eventId = String(r.kegiatan_id || r.jenis_pengajian || "");
            const age = g?.tanggalLahir ? calculateDynamicAge(g.tanggalLahir) : null;
            const kategoriUsia = age !== null ? getAgeCategoryFromAge(age) : "Muda-mudi";

            return {
              id: String(r.id),
              eventId,
              participantId,
              participantName: g?.namaLengkap || participantId,
              participantNis: g?.nisInternal || participantId,
              kelompokIdAtTime: klpId,
              namaKelompokAtTime: namaKelompok || klpId,
              desaIdAtTime: desaId,
              namaDesaAtTime: namaDesa || desaId,
              kategoriUsiaAtTime: kategoriUsia,
              tanggal: String(r.tanggal).slice(0, 10),
              statusKehadiran: mapDbStatusToAttendanceStatus(r.status_kehadiran),
              attendanceMethod: mapDbMethodToAttendanceMethod(r.sumber_presensi),
              transactionTime: String(r.created_at || r.updated_at || new Date().toISOString()),
              waktuTap: r.waktu_tap ? String(r.waktu_tap) : undefined,
              isTerlambat: Boolean(r.is_terlambat),
              menitTerlambat: Number(r.menit_terlambat || 0),
              petugasUserId: r.recorded_by ? String(r.recorded_by) : undefined,
              deviceId: r.device_id ? String(r.device_id) : undefined,
              sessionId: r.session_id ? String(r.session_id) : undefined,
              deviceInfo: r.device_info ? String(r.device_info) : undefined,
              validationMetadata:
                r.validation_metadata && typeof r.validation_metadata === "object"
                  ? (r.validation_metadata as Record<string, unknown>)
                  : undefined,
              syncStatus: "SYNCED",
              idempotencyKey: r.idempotency_key
                ? String(r.idempotency_key)
                : `${eventId}::${participantId}`,
              keterangan: String(r.keterangan || ""),
              correctionNote: r.correction_note ? String(r.correction_note) : undefined,
              correctedBy: r.corrected_by ? String(r.corrected_by) : undefined,
              correctedAt: r.corrected_at ? String(r.corrected_at) : undefined,
              createdAt: String(r.created_at || new Date().toISOString()),
              updatedAt: String(r.updated_at || r.created_at || new Date().toISOString()),
            };
          })
          .filter((x): x is AttendanceTransaction => Boolean(x))
      : [];

  const sessions: AttendanceSessionRecord[] =
    !sessRes.error && Array.isArray(sessRes.data)
      ? sessRes.data.map((s: Record<string, unknown>) => ({
          id: String(s.id),
          kegiatanId: String(s.kegiatan_id),
          activityTypeId: s.activity_type_id ? String(s.activity_type_id) : undefined,
          namaKegiatanSnapshot: s.nama_kegiatan_snapshot ? String(s.nama_kegiatan_snapshot) : undefined,
          tanggalKegiatan: s.tanggal_kegiatan ? String(s.tanggal_kegiatan).slice(0, 10) : undefined,
          tanggalSelesai: s.tanggal_selesai ? String(s.tanggal_selesai).slice(0, 10) : undefined,
          jamMulai: s.jam_mulai ? toHHmm(s.jam_mulai, "") : undefined,
          jamSelesai: s.jam_selesai ? toHHmm(s.jam_selesai, "") : undefined,
          isOvernight: Boolean(s.is_overnight),
          cakupan: (String(s.cakupan || "KELOMPOK") as EventScope),
          desaId: s.desa_id ? String(s.desa_id) : undefined,
          kelompokId: s.kelompok_id ? String(s.kelompok_id) : undefined,
          method: mapDbMethodToAttendanceMethod(s.method),
          status: (String(s.status || "ACTIVE") as AttendanceSessionStatus),
          deviceId: s.device_id ? String(s.device_id) : undefined,
          deviceLabel: String(s.device_label || ""),
          startedBy: String(s.started_by || ""),
          startedAt: String(s.started_at || new Date().toISOString()),
          actualStartedAt: s.actual_started_at ? String(s.actual_started_at) : undefined,
          pausedAt: s.paused_at ? String(s.paused_at) : undefined,
          endedAt: s.ended_at ? String(s.ended_at) : undefined,
          actualEndedAt: s.actual_ended_at ? String(s.actual_ended_at) : undefined,
          endedBy: s.ended_by ? String(s.ended_by) : undefined,
          unrecognizedCount: Number(s.unrecognized_count || 0),
          lastHeartbeatAt: String(s.last_heartbeat_at || s.started_at || new Date().toISOString()),
          createdAt: String(s.created_at || new Date().toISOString()),
          updatedAt: String(s.updated_at || new Date().toISOString()),
        }))
      : [];

  const approvalRequests: ActivityApprovalRequest[] =
    !appRes.error && Array.isArray(appRes.data)
      ? appRes.data
          .map((r: Record<string, unknown>): ActivityApprovalRequest => ({
            id: String(r.id),
            eventId: r.kegiatan_id ? String(r.kegiatan_id) : undefined,
            activityTypeId: String(r.activity_type_id || ""),
            namaKegiatan: String(r.nama_kegiatan || ""),
            tingkatOrganisasi: (String(r.tingkat_organisasi || "KELOMPOK") as EventScope),
            desaId: r.desa_id ? String(r.desa_id) : undefined,
            desaName: r.desa_name ? String(r.desa_name) : undefined,
            kelompokId: r.kelompok_id ? String(r.kelompok_id) : undefined,
            kelompokName: r.kelompok_name ? String(r.kelompok_name) : undefined,
            tanggalKegiatan: String(r.tanggal_kegiatan || "").slice(0, 10),
            adminPengaju: String(r.admin_pengaju || ""),
            rolePengaju: String(r.role_pengaju || ""),
            alasanPermohonan: String(r.alasan_permohonan || ""),
            jenisAkses: String(r.jenis_akses || "KEGIATAN_KHUSUS"),
            status: (String(r.status || "PENDING") as ActivityApprovalRequest["status"]),
            catatanAdmin: String(r.catatan_admin || ""),
            reviewedBy: r.reviewed_by ? String(r.reviewed_by) : undefined,
            reviewedAt: r.reviewed_at ? String(r.reviewed_at) : undefined,
            createdAt: String(r.created_at || new Date().toISOString()),
            updatedAt: String(r.updated_at || new Date().toISOString()),
          }))
          .filter((req) => {
            if (isDaerahLevelActor(actor)) return true;
            if (actor.roleLevel === "ADMIN_DESA") return canActorAccessDesa(actor, req.desaName);
            if (actor.roleLevel === "ADMIN_KELOMPOK") {
              return canActorAccessKelompok(actor, req.kelompokName, req.desaName);
            }
            return req.adminPengaju === actor.username;
          })
      : [];

  const devices: AttendanceDevice[] =
    !devRes.error && Array.isArray(devRes.data) && devRes.data.length > 0
      ? devRes.data.map((d: Record<string, unknown>) => ({
          id: String(d.id),
          deviceCode: String(d.device_code),
          namaPerangkat: String(d.nama_perangkat),
          jenisPerangkat: String(d.jenis_perangkat) as AttendanceDevice["jenisPerangkat"],
          lokasi: String(d.lokasi || ""),
          cakupan: (String(d.cakupan || "DAERAH") as EventScope),
          desaName: d.desa_id ? desaById.get(String(d.desa_id))?.nama : undefined,
          kelompokName: d.kelompok_id ? klpById.get(String(d.kelompok_id))?.namaKelompok : undefined,
          isActive: d.is_active !== false,
          ownerUsername: String(d.owner_username || "admin"),
          lastSeenAt: d.last_seen_at ? String(d.last_seen_at) : undefined,
          connectivityStatus: String(
            d.connectivity_status || "IDLE",
          ) as AttendanceDevice["connectivityStatus"],
          createdAt: String(d.created_at || new Date().toISOString()),
          updatedAt: String(d.updated_at || new Date().toISOString()),
        }))
      : localFallback.devices;

  const isGenerusInScope = (generusId?: string): boolean => {
    if (isDaerahLevelActor(actor)) return true;
    if (!generusId) return false;
    const j = jamaahById.get(generusId);
    if (!j) return false;
    const klp = klpById.get(j.kelompokId);
    const desa = klp ? desaById.get(klp.desaId) : undefined;
    return canActorAccessKelompok(actor, klp?.namaKelompok || "", desa?.nama || "");
  };

  const rfidCards: RfidCardRecord[] =
    !cardsRes.error && Array.isArray(cardsRes.data)
      ? cardsRes.data
          .filter((c: Record<string, unknown>) => isGenerusInScope(String(c.generus_id)))
          .map((c: Record<string, unknown>) => ({
            id: String(c.id),
            cardUid: String(c.card_uid),
            generusId: String(c.generus_id),
            status: String(c.status || "ACTIVE") as RfidCardRecord["status"],
            issuedAt: String(c.issued_at || new Date().toISOString()),
            revokedAt: c.revoked_at ? String(c.revoked_at) : undefined,
            replacedByCardId: c.replaced_by_card_id ? String(c.replaced_by_card_id) : undefined,
            registeredBy: String(c.registered_by || "admin"),
            notes: String(c.notes || ""),
          }))
      : [];

  const rfidScanLogs: RfidScanLog[] =
    !rfidLogRes.error && Array.isArray(rfidLogRes.data)
      ? rfidLogRes.data
          .filter((l: Record<string, unknown>) =>
            l.generus_id ? isGenerusInScope(String(l.generus_id)) : isDaerahLevelActor(actor),
          )
          .slice(0, 150)
          .map((l: Record<string, unknown>) => ({
            id: String(l.id),
            cardUid: String(l.card_uid),
            generusId: l.generus_id ? String(l.generus_id) : undefined,
            generusName: l.generus_id ? jamaahById.get(String(l.generus_id))?.namaLengkap : undefined,
            eventId: l.kegiatan_id ? String(l.kegiatan_id) : undefined,
            deviceId: l.device_id ? String(l.device_id) : undefined,
            result: String(l.result_status) as RfidScanLog["result"],
            message: String(l.message || ""),
            scannedAt: String(l.scanned_at || new Date().toISOString()),
          }))
      : [];

  const corrections: AttendanceCorrectionRecord[] =
    !corrRes.error && Array.isArray(corrRes.data)
      ? corrRes.data
          .filter((c: Record<string, unknown>) => isGenerusInScope(String(c.generus_id)))
          .map((c: Record<string, unknown>) => ({
            id: String(c.id),
            attendanceId: String(c.presensi_id),
            eventId: "",
            participantId: String(c.generus_id),
            participantName:
              jamaahById.get(String(c.generus_id))?.namaLengkap || String(c.generus_id),
            oldStatus: mapDbStatusToAttendanceStatus(c.old_status),
            newStatus: mapDbStatusToAttendanceStatus(c.new_status),
            oldKeterangan: "",
            newKeterangan: "",
            reason: String(c.reason || ""),
            changedBy: String(c.corrected_by || ""),
            changedByRole: "",
            changedAt: String(c.created_at || new Date().toISOString()),
          }))
      : [];

  const biometricPrivacy: BiometricPrivacyRecord[] =
    !consentRes.error && Array.isArray(consentRes.data)
      ? consentRes.data
          .filter((b: Record<string, unknown>) => isGenerusInScope(String(b.generus_id)))
          .map((b: Record<string, unknown>) => ({
            generusId: String(b.generus_id),
            consentGiven: Boolean(b.consent_given),
            consentPurpose: String(b.consent_purpose || ""),
            consentedBy: String(b.consented_by || ""),
            recordedBy: String(b.recorded_by || ""),
            consentedAt: String(b.consented_at || ""),
            retentionUntil: String(b.retention_until || ""),
            status: String(b.status || "ACTIVE") as BiometricPrivacyRecord["status"],
            revokedAt: b.revoked_at ? String(b.revoked_at) : undefined,
            revokedReason: b.revoked_reason ? String(b.revoked_reason) : undefined,
          }))
      : [];

  let config: PresensiSystemConfig = localFallback.config;
  const cfgPayload = cfgRes.data?.payload as { config?: PresensiSystemConfig } | undefined;
  if (!cfgRes.error && cfgPayload?.config) {
    config = { ...localFallback.config, ...cfgPayload.config };
  } else {
    // One-time read-only fallback if system config only exists inside legacy presensi_main_state
    const legacyCfg = await db
      .from("presensi_state_store")
      .select("payload")
      .eq("key", "presensi_main_state")
      .maybeSingle();
    const legacyPayload = legacyCfg.data?.payload as Partial<PresensiUnifiedStore> | undefined;
    if (!legacyCfg.error && legacyPayload?.config) {
      config = { ...localFallback.config, ...legacyPayload.config };
    }
    // If both relational kegiatan and presensi are empty, hydrate legacy snapshot read-only
    if (
      !legacyCfg.error &&
      legacyPayload &&
      events.length === 0 &&
      transactions.length === 0 &&
      (Array.isArray(legacyPayload.events) || Array.isArray(legacyPayload.transactions))
    ) {
      return {
        synced: true,
        data: {
          activityTypes: legacyPayload.activityTypes || activityTypes,
          events: (legacyPayload.events || []).filter((evt) => canActorAccessEvent(actor, evt)),
          sessions,
          approvalRequests,
          transactions: (legacyPayload.transactions || []).filter((tx) =>
            canActorAccessKelompok(actor, tx.namaKelompokAtTime, tx.namaDesaAtTime),
          ),
          corrections: legacyPayload.corrections || corrections,
          devices: legacyPayload.devices || devices,
          rfidCards: legacyPayload.rfidCards || rfidCards,
          rfidScanLogs: legacyPayload.rfidScanLogs || rfidScanLogs,
          auditLogs: [],
          biometricPrivacy: legacyPayload.biometricPrivacy || biometricPrivacy,
          config,
          lastSyncedAt: new Date().toISOString(),
        },
      };
    }
  }

  return {
    synced: !kegRes.error && !presRes.error,
    warning: kegRes.error?.message || presRes.error?.message,
    data: {
      activityTypes,
      events,
      sessions,
      approvalRequests,
      transactions,
      corrections,
      devices,
      rfidCards,
      rfidScanLogs,
      auditLogs: [],
      biometricPrivacy,
      config,
      lastSyncedAt: new Date().toISOString(),
    },
  };
}

export interface InsertAttendanceRelationalResult {
  ok: boolean;
  idempotentHit?: boolean;
  duplicate?: boolean;
  existingInfo?: {
    id: string;
    sumberPresensi?: string;
    waktuTap?: string;
    statusKehadiran?: string;
  };
  error?: string;
}

/**
 * Inserts a new attendance row atomically into `public.presensi`.
 * Maps PostgreSQL unique violation `23505` (uq_presensi_generus_kegiatan /
 * presensi_generus_id_tanggal_jenis_pengajian_key) directly to a clean
 * `duplicate: true` outcome (HTTP 409) instead of silently overwriting or failing 500.
 */
import {
  formatPresensiDbErrorForAdmin,
  isWebNfcDeviceReference,
  type DeviceResolutionResult,
} from "@/lib/rfid/rfidDiagnostics";

const DEVICE_CACHE_TTL_MS = 60_000;
const deviceValidationCache = new Map<string, { result: DeviceResolutionResult; expiresAt: number }>();

export function invalidateAttendanceDeviceCache(deviceKey?: string): void {
  if (!deviceKey) {
    deviceValidationCache.clear();
    return;
  }
  const clean = deviceKey.trim().toLowerCase();
  deviceValidationCache.delete(clean);
}

/**
 * Validasi defensif device_id terhadap public.attendance_devices agar FK
 * presensi_device_id_fk dan rfid_scan_logs_device_id_fkey selalu terjaga.
 * Dilengkapi in-memory TTL cache 60 detik untuk memangkas round-trip DB saat presensi massal.
 */
export async function resolveValidAttendanceDeviceId(
  db: SupabaseClient,
  rawDeviceId?: string | null,
  options?: { skipCache?: boolean },
): Promise<DeviceResolutionResult> {
  const cleaned = String(rawDeviceId || "").trim();
  if (!cleaned) {
    return { ok: true, resolvedDeviceId: null };
  }
  const cacheKey = cleaned.toLowerCase();
  if (!options?.skipCache) {
    const cached = deviceValidationCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.result;
    }
  }
  const safeFilter = cleaned.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeFilter) {
    if (isWebNfcDeviceReference(cleaned)) {
      return { ok: true, resolvedDeviceId: null, fallbackUsed: true };
    }
    return {
      ok: false,
      resolvedDeviceId: null,
      error: "Perangkat presensi belum terdaftar atau tidak valid. Silakan hubungi administrator.",
    };
  }

  const { data, error } = await db
    .from("attendance_devices")
    .select("id, device_code, is_active")
    .or(`id.eq.${safeFilter},device_code.eq.${safeFilter}`)
    .limit(1)
    .maybeSingle();

  if (error) {
    if (isWebNfcDeviceReference(cleaned)) {
      return {
        ok: true,
        resolvedDeviceId: null,
        fallbackUsed: true,
        warning: "Validasi perangkat Web NFC dialihkan sementara.",
      };
    }
    return {
      ok: false,
      resolvedDeviceId: null,
      error: formatPresensiDbErrorForAdmin(error),
    };
  }

  if (data && data.id) {
    if (data.is_active === false) {
      const inactiveRes: DeviceResolutionResult = {
        ok: false,
        resolvedDeviceId: null,
        error: "Perangkat presensi sedang dinonaktifkan. Silakan hubungi administrator.",
      };
      deviceValidationCache.set(cacheKey, { result: inactiveRes, expiresAt: Date.now() + 15_000 });
      return inactiveRes;
    }
    const okRes: DeviceResolutionResult = { ok: true, resolvedDeviceId: String(data.id) };
    deviceValidationCache.set(cacheKey, { result: okRes, expiresAt: Date.now() + DEVICE_CACHE_TTL_MS });
    return okRes;
  }

  if (isWebNfcDeviceReference(cleaned)) {
    return {
      ok: true,
      resolvedDeviceId: null,
      fallbackUsed: true,
      warning: "Perangkat dev-web-nfc-android belum di-seed; device_id disimpan null.",
    };
  }

  return {
    ok: false,
    resolvedDeviceId: null,
    error: "Perangkat presensi belum terdaftar atau tidak valid. Silakan hubungi administrator.",
  };
}

export async function insertAttendanceTransactionRelational(
  db: SupabaseClient,
  actor: PresensiActor,
  r: AttendanceTransaction | {
    id: string;
    eventId: string;
    participantId: string;
    participantName: string;
    tanggal: string;
    statusKehadiran: AttendanceStatus;
    attendanceMethod: AttendanceMethod;
    waktuTap?: string;
    isTerlambat: boolean;
    menitTerlambat: number;
    deviceId?: string;
    sessionId?: string;
    deviceInfo?: string;
    validationMetadata?: Record<string, unknown>;
    idempotencyKey: string;
    keterangan: string;
  },
  hasKegiatanRow: boolean,
  ids: { kelompokId: string; desaId: string },
): Promise<InsertAttendanceRelationalResult> {
  // 1. Idempotency check first (safe retry of exact same request)
  const { data: sameKeyRow } = await db
    .from("presensi")
    .select("id")
    .eq("idempotency_key", r.idempotencyKey)
    .maybeSingle();
  if (sameKeyRow?.id) {
    return { ok: true, idempotentHit: true };
  }

  // 1.b Validasi foreign key device_id terhadap public.attendance_devices
  const devCheck = await resolveValidAttendanceDeviceId(db, r.deviceId);
  if (!devCheck.ok) {
    return { ok: false, error: devCheck.error };
  }

  const metadataWithDevice = devCheck.fallbackUsed
    ? {
        ...(r.validationMetadata || {}),
        readerDeviceRef: r.deviceId || "WEB-NFC-ANDROID",
        deviceIdFallbackNull: true,
      }
    : r.validationMetadata || {};

  const baseRow = {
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
    device_id: devCheck.resolvedDeviceId,
    idempotency_key: r.idempotencyKey,
    sync_status: "SYNCED",
    validation_metadata: metadataWithDevice,
    keterangan: r.keterangan,
    recorded_by: actor.username,
  };

  const extendedRow = {
    ...baseRow,
    session_id: r.sessionId || null,
    device_info: r.deviceInfo || null,
  };

  let { error } = await db.from("presensi").insert(extendedRow);

  // Fallback if 20261214 migration columns (session_id, device_info) haven't been applied yet
  if (error && isMissingColumnOrTableError(error)) {
    const retryBase = await db.from("presensi").insert(baseRow);
    error = retryBase.error;
  }

  // Fallback for legacy 4-value status_kehadiran constraint
  if (error && error.message.includes("presensi_status_kehadiran_check")) {
    const retryLegacy = await db.from("presensi").insert({
      ...baseRow,
      status_kehadiran: mapStatusToLegacy4ValueDbStatus(r.statusKehadiran),
    });
    error = retryLegacy.error;
  }

  if (!error) {
    return { ok: true };
  }

  if (isPgUniqueViolation(error)) {
    const existingQuery = hasKegiatanRow
      ? await db
          .from("presensi")
          .select("id, idempotency_key, sumber_presensi, waktu_tap, status_kehadiran")
          .eq("generus_id", r.participantId)
          .eq("kegiatan_id", r.eventId)
          .maybeSingle()
      : await db
          .from("presensi")
          .select("id, idempotency_key, sumber_presensi, waktu_tap, status_kehadiran")
          .eq("generus_id", r.participantId)
          .eq("tanggal", r.tanggal)
          .eq("jenis_pengajian", r.eventId)
          .maybeSingle();

    const existing = existingQuery.data;
    if (existing?.idempotency_key && existing.idempotency_key === r.idempotencyKey) {
      return { ok: true, idempotentHit: true };
    }

    return {
      ok: false,
      duplicate: true,
      existingInfo: existing
        ? {
            id: String(existing.id),
            sumberPresensi: existing.sumber_presensi ? String(existing.sumber_presensi) : undefined,
            waktuTap: existing.waktu_tap ? String(existing.waktu_tap) : undefined,
            statusKehadiran: existing.status_kehadiran ? String(existing.status_kehadiran) : undefined,
          }
        : undefined,
      error: `${r.participantName} sudah tercatat hadir di database (${
        existing?.sumber_presensi || "PRESENSI"
      } pukul ${existing?.waktu_tap || "-"}).`,
    };
  }

  return { ok: false, error: formatPresensiDbErrorForAdmin(error) };
}

export async function upsertAttendanceSessionRelational(
  db: SupabaseClient,
  session: AttendanceSessionRecord,
): Promise<{ ok: boolean; tableMissing?: boolean; error?: string }> {
  const basePayload = {
    id: session.id,
    kegiatan_id: session.kegiatanId,
    cakupan: session.cakupan,
    desa_id: session.desaId || null,
    kelompok_id: session.kelompokId || null,
    method: session.method,
    status: session.status === "PREPARATION" ? "ACTIVE" : session.status,
    device_id: session.deviceId || null,
    device_label: session.deviceLabel || "",
    started_by: session.startedBy,
    started_at: session.startedAt,
    paused_at: session.pausedAt || null,
    ended_at: session.endedAt || null,
    ended_by: session.endedBy || null,
    unrecognized_count: session.unrecognizedCount || 0,
    last_heartbeat_at: session.lastHeartbeatAt || new Date().toISOString(),
    updated_at: session.updatedAt || new Date().toISOString(),
  };

  const extendedPayload = {
    ...basePayload,
    status: session.status,
    activity_type_id: session.activityTypeId || null,
    nama_kegiatan_snapshot: session.namaKegiatanSnapshot || null,
    tanggal_kegiatan: session.tanggalKegiatan || null,
    tanggal_selesai: session.tanggalSelesai || null,
    jam_mulai: session.jamMulai || null,
    jam_selesai: session.jamSelesai || null,
    is_overnight: Boolean(session.isOvernight),
    actual_started_at: session.actualStartedAt || null,
    actual_ended_at: session.actualEndedAt || null,
  };

  let { error } = await db
    .from("attendance_sessions")
    .upsert(extendedPayload, { onConflict: "id" });

  // Fallback for pre-20261215 schema if new schedule/PREPARATION columns/constraints aren't migrated yet
  if (error && (isMissingColumnOrTableError(error) || error.message.includes("attendance_sessions_status_check"))) {
    const retryBase = await db.from("attendance_sessions").upsert(basePayload, { onConflict: "id" });
    error = retryBase.error;
  }

  if (error) {
    if (isMissingColumnOrTableError(error)) {
      return { ok: false, tableMissing: true, error: error.message };
    }
    return { ok: false, error: error.message };
  }
  return { ok: true };
}

export async function upsertMasterActivityRelational(
  db: SupabaseClient,
  item: MasterActivityType,
): Promise<{ ok: boolean; error?: string }> {
  const basePayload = {
    id: item.id,
    kode: item.kode,
    nama: item.nama,
    tingkat_organisasi: item.tingkatOrganisasi,
    kategori: item.kategori,
    butuh_presensi: item.butuhPresensi,
    allowed_methods: item.allowedMethods,
    default_toleransi_menit: item.defaultToleransiMenit,
    urutan: item.urutan,
    requires_special_approval: item.requiresSpecialApproval,
    is_active: item.isActive,
    deskripsi: item.deskripsi || "",
    created_at: item.createdAt,
    updated_at: item.updatedAt,
  };

  const extendedPayload = {
    ...basePayload,
    allowed_scopes: item.allowedScopes || [item.tingkatOrganisasi],
    is_additional: Boolean(item.isAdditional),
    is_deleted: Boolean(item.isDeleted),
    deleted_at: item.deletedAt || null,
    deleted_by: item.deletedBy || null,
    created_by: item.createdBy || null,
    updated_by: item.updatedBy || null,
  };

  let { error } = await db
    .from("master_jenis_kegiatan")
    .upsert(extendedPayload, { onConflict: "id" });

  if (error && isMissingColumnOrTableError(error)) {
    const retry = await db.from("master_jenis_kegiatan").upsert(basePayload, { onConflict: "id" });
    error = retry.error;
  }

  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

export async function deleteOrSoftDeleteMasterActivityRelational(
  db: SupabaseClient,
  activityTypeId: string,
  softDeleted: boolean,
  savedItem?: MasterActivityType,
): Promise<{ ok: boolean; error?: string }> {
  if (softDeleted && savedItem) {
    return upsertMasterActivityRelational(db, savedItem);
  }
  const { error } = await db.from("master_jenis_kegiatan").delete().eq("id", activityTypeId);
  if (error) {
    // FK constraint fallback -> mark inactive/soft-deleted instead of losing history
    if (savedItem) return upsertMasterActivityRelational(db, { ...savedItem, isActive: false, isDeleted: true });
    return { ok: false, error: error.message };
  }
  return { ok: true };
}
