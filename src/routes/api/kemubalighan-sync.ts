// ============================================================================
// SERVER API ROUTE: /api/kemubalighan-sync
// Modul Kemubalighan PPG Magtim (MT 18 Bulan, MS Generus, Permohonan Kelompok <-> Daerah,
// MONEV MT & MS, Riwayat Penugasan Immutable & Notifikasi)
// Server-Side Auth, Strict RBAC, Zod Validation, Idempotency & Supabase Sync
// ============================================================================

import { createFileRoute } from "@tanstack/react-router";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { resolveAuthenticatedRequestUser } from "@/lib/serverAuth";
import {
  getServerSupabaseClient,
  hydrateJamaahStoreFromSupabase,
} from "@/lib/presensi/serverSupabaseHydrator";
import { getJakartaTodayIso } from "@/lib/jamaah/ageAndPeriod";
import {
  activateMtPlacementFromNeedInStore,
  assignCalonMtNeedInStore,
  canViewKelompokKemubalighan,
  createMtApplicationInStore,
  createMtAssignmentInStore,
  createOrUpdateMsAssignmentInStore,
  decideMtApplicationInStore,
  getKemubalighanStore,
  mergeRemoteKemubalighanStore,
  registerOrUpdateMubalighProfileInStore,
  resolveKemubalighanActor,
  saveKemubalighanStore,
  scanAndEmitDeadlineAlertsInStore,
  transferOrExtendMtAssignmentInStore,
  updateKemubalighanConfigInStore,
  verifyPurnaMtAssignmentInStore,
} from "@/lib/kemubalighan/kemubalighanService";
import {
  recordKemubalighanEvaluationInStore,
  upsertKemubalighanMonevPeriodInStore,
} from "@/lib/kemubalighan/monevAndReportsEngine";
import type {
  KemubalighanActorContext,
  KemubalighanEvaluationRecord,
  KemubalighanMonevPeriod,
  KemubalighanNotificationRecord,
  KemubalighanStore,
  MsAssignmentRecord,
  MtApplicationNeedRecord,
  MtApplicationRecord,
  MtAssignmentRecord,
  MubalighAssignmentHistoryRecord,
  MubalighProfileRecord,
} from "@/lib/kemubalighan/types";

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

const kemubalighanPostSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("UPDATE_CONFIG"),
    mtDurationMonths: z.number().int().min(1).max(60),
    requestWindowBeforeMonths: z.number().int().min(1).max(12).optional(),
    reason: z.string().min(3).max(500),
  }),
  z.object({
    action: z.literal("UPSERT_PROFILE"),
    id: z.string().optional(),
    generusId: z.string().nullable().optional(),
    namaLengkap: z.string().min(2).max(180),
    jenisKelamin: z.enum(["Laki-laki", "Perempuan"]).optional(),
    asalDaerah: z.string().max(150).optional(),
    asalPondok: z.string().max(180).optional(),
    whatsapp: z.string().max(40).optional(),
    desaAsalId: z.string().nullable().optional(),
    kelompokAsalId: z.string().nullable().optional(),
    tahunSelesaiPondok: z.number().int().min(1980).max(2100).nullable().optional(),
    catatan: z.string().max(500).optional(),
    isActive: z.boolean().optional(),
    reason: z.string().max(300).optional(),
  }),
  z.object({
    action: z.literal("CREATE_MT_ASSIGNMENT"),
    mubalighId: z.string().min(1),
    desaId: z.string().optional(),
    kelompokId: z.string().min(1),
    tanggalMulai: z.string().regex(isoDateRegex),
    durasiBulan: z.number().int().min(1).max(60).optional(),
    isPerpanjangan: z.boolean().optional(),
    previousAssignmentId: z.string().nullable().optional(),
    sourceApplicationId: z.string().nullable().optional(),
    catatan: z.string().max(500).optional(),
    statusPenugasan: z
      .enum([
        "CALON_PENEMPATAN",
        "AKTIF",
        "MENDEKATI_PURNA",
        "MENUNGGU_PENGGANTI",
        "DALAM_PROSES_PURNA",
        "PURNA",
        "NONAKTIF",
      ])
      .optional(),
  }),
  z.object({
    action: z.literal("TRANSFER_OR_EXTEND_MT"),
    assignmentId: z.string().min(1),
    mode: z.enum(["MOVE_KELOMPOK", "EXTEND"]),
    targetKelompokId: z.string().optional(),
    newStartDate: z.string().regex(isoDateRegex).optional(),
    reason: z.string().min(3).max(500),
  }),
  z.object({
    action: z.literal("VERIFY_PURNA_MT"),
    assignmentId: z.string().min(1),
    tanggalPurnaAktual: z.string().regex(isoDateRegex),
    reason: z.string().min(3).max(500),
    catatan: z.string().max(500).optional(),
  }),
  z.object({
    action: z.literal("UPSERT_MS_ASSIGNMENT"),
    id: z.string().optional(),
    mubalighId: z.string().optional(),
    generusId: z.string().nullable().optional(),
    namaLengkap: z.string().max(180).optional(),
    jenisKelamin: z.enum(["Laki-laki", "Perempuan"]).optional(),
    whatsapp: z.string().max(40).optional(),
    desaAsalId: z.string().nullable().optional(),
    kelompokAsalId: z.string().nullable().optional(),
    desaMengajarId: z.string().optional(),
    kelompokMengajarId: z.string().min(1),
    tahunSelesaiPondok: z.number().int().min(1980).max(2100).nullable().optional(),
    tahunMulaiMs: z.number().int().min(1980).max(2100),
    status: z.enum(["AKTIF", "NONAKTIF"]).optional(),
    catatan: z.string().max(500).optional(),
    reason: z.string().max(300).optional(),
  }),
  z.object({
    action: z.literal("CREATE_MT_APPLICATION"),
    kelompokId: z.string().min(1),
    referensiMtAssignmentId: z.string().nullable().optional(),
    jumlahKebutuhan: z.number().int().min(1).max(20),
    alasanPermohonan: z.string().min(3).max(800),
    kriteriaKebutuhan: z.string().max(500).optional(),
    catatanTambahan: z.string().max(500).optional(),
    needsKriteria: z.array(z.string().max(300)).max(20).optional(),
    status: z.enum(["DRAFT", "DIAJUKAN"]).optional(),
    idempotencyKey: z.string().max(180).optional(),
    bypassWindowByDaerahReason: z.string().max(400).optional(),
  }),
  z.object({
    action: z.literal("DECIDE_MT_APPLICATION"),
    applicationId: z.string().min(1),
    decision: z.enum([
      "DALAM_PEMERIKSAAN",
      "PERLU_REVISI",
      "DISETUJUI",
      "DITOLAK",
      "DIBATALKAN",
    ]),
    note: z.string().min(3).max(600),
  }),
  z.object({
    action: z.literal("ASSIGN_CALON_MT"),
    applicationId: z.string().min(1),
    needId: z.string().min(1),
    calonMubalighId: z.string().min(1),
    catatan: z.string().max(400).optional(),
  }),
  z.object({
    action: z.literal("ACTIVATE_MT_PLACEMENT"),
    applicationId: z.string().min(1),
    needId: z.string().min(1),
    tanggalMulai: z.string().regex(isoDateRegex),
    mubalighId: z.string().optional(),
    catatan: z.string().max(400).optional(),
  }),
  z.object({
    action: z.literal("UPSERT_MONEV_PERIOD"),
    id: z.string().optional(),
    bulan: z.number().int().min(1).max(12),
    tahun: z.number().int().min(2020).max(2100),
    namaPeriode: z.string().max(160).optional(),
    tanggalMulai: z.string().regex(isoDateRegex),
    tanggalSelesai: z.string().regex(isoDateRegex),
    status: z.enum(["AKTIF", "DITUTUP"]).optional(),
  }),
  z.object({
    action: z.literal("RECORD_EVALUATION"),
    id: z.string().optional(),
    idempotencyKey: z.string().max(180).optional(),
    periodeId: z.string().min(1),
    kategori: z.enum(["MT", "MS"]),
    assignmentId: z.string().min(1),
    tanggalEvaluasi: z.string().regex(isoDateRegex),
    indikatorScores: z.record(z.string(), z.number().min(1).max(5)),
    kendala: z.string().max(1000).optional(),
    tindakLanjut: z.string().max(1000).optional(),
    perluPerhatian: z.boolean().optional(),
    perluTindakLanjut: z.boolean().optional(),
    statusEvaluasi: z
      .enum(["DRAFT", "SELESAI", "PERLU_TINDAK_LANJUT", "SELESAI_TINDAK_LANJUT"])
      .optional(),
    lampiranUrls: z.array(z.string().max(500)).max(10).optional(),
    legacyDailyReportId: z.string().nullable().optional(),
  }),
  z.object({
    action: z.literal("MARK_NOTIFICATION_READ"),
    notificationId: z.string().min(1),
  }),
]);

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function isMissingSchemaError(
  err: { code?: string; message?: string } | null | undefined
): boolean {
  if (!err) return false;
  const msg = String(err.message || "").toLowerCase();
  return (
    err.code === "42P01" ||
    err.code === "PGRST205" ||
    err.code === "42883" ||
    msg.includes("could not find the table") ||
    msg.includes("does not exist")
  );
}

function mapProfileRow(r: Record<string, unknown>): MubalighProfileRecord {
  return {
    id: String(r.id),
    kodeMubaligh: String(r.kode_mubaligh),
    generusId: r.generus_id ? String(r.generus_id) : null,
    namaLengkap: String(r.nama_lengkap),
    jenisKelamin:
      r.jenis_kelamin === "Perempuan" ? "Perempuan" : "Laki-laki",
    asalDaerah: String(r.asal_daerah || ""),
    asalPondok: String(r.asal_pondok || ""),
    whatsapp: String(r.whatsapp || ""),
    desaAsalId: r.desa_asal_id ? String(r.desa_asal_id) : null,
    kelompokAsalId: r.kelompok_asal_id ? String(r.kelompok_asal_id) : null,
    tahunSelesaiPondok:
      r.tahun_selesai_pondok !== null && r.tahun_selesai_pondok !== undefined
        ? Number(r.tahun_selesai_pondok)
        : null,
    catatan: String(r.catatan || ""),
    isActive: Boolean(r.is_active ?? true),
    archivedAt: r.archived_at ? String(r.archived_at) : null,
    createdBy: String(r.created_by || "system"),
    updatedBy: String(r.updated_by || "system"),
    createdAt: String(r.created_at || new Date().toISOString()),
    updatedAt: String(r.updated_at || new Date().toISOString()),
  };
}

function mapMtRow(r: Record<string, unknown>): MtAssignmentRecord {
  return {
    id: String(r.id),
    kodePenugasan: String(r.kode_penugasan),
    mubalighId: String(r.mubaligh_id),
    desaId: String(r.desa_id),
    kelompokId: String(r.kelompok_id),
    tanggalMulai: String(r.tanggal_mulai).slice(0, 10),
    bulanMulai: Number(r.bulan_mulai),
    tahunMulai: Number(r.tahun_mulai),
    durasiBulan: Number(r.durasi_bulan || 18),
    estimasiPurna: String(r.estimasi_purna).slice(0, 10),
    tanggalPurnaAktual: r.tanggal_purna_aktual
      ? String(r.tanggal_purna_aktual).slice(0, 10)
      : null,
    statusPenugasan: String(r.status_penugasan) as MtAssignmentRecord["statusPenugasan"],
    isPerpanjangan: Boolean(r.is_perpanjangan),
    previousAssignmentId: r.previous_assignment_id
      ? String(r.previous_assignment_id)
      : null,
    sourceApplicationId: r.source_application_id
      ? String(r.source_application_id)
      : null,
    catatan: String(r.catatan || ""),
    verifiedPurnaBy: r.verified_purna_by ? String(r.verified_purna_by) : null,
    verifiedPurnaAt: r.verified_purna_at ? String(r.verified_purna_at) : null,
    createdBy: String(r.created_by || "system"),
    updatedBy: String(r.updated_by || "system"),
    createdAt: String(r.created_at || new Date().toISOString()),
    updatedAt: String(r.updated_at || new Date().toISOString()),
  };
}

function mapMsRow(r: Record<string, unknown>): MsAssignmentRecord {
  return {
    id: String(r.id),
    mubalighId: String(r.mubaligh_id),
    generusId: r.generus_id ? String(r.generus_id) : null,
    desaAsalId: r.desa_asal_id ? String(r.desa_asal_id) : null,
    kelompokAsalId: r.kelompok_asal_id ? String(r.kelompok_asal_id) : null,
    desaMengajarId: String(r.desa_mengajar_id),
    kelompokMengajarId: String(r.kelompok_mengajar_id),
    tahunSelesaiPondok:
      r.tahun_selesai_pondok !== null && r.tahun_selesai_pondok !== undefined
        ? Number(r.tahun_selesai_pondok)
        : null,
    tahunMulaiMs: Number(r.tahun_mulai_ms),
    status: r.status === "NONAKTIF" ? "NONAKTIF" : "AKTIF",
    catatan: String(r.catatan || ""),
    createdBy: String(r.created_by || "system"),
    updatedBy: String(r.updated_by || "system"),
    createdAt: String(r.created_at || new Date().toISOString()),
    updatedAt: String(r.updated_at || new Date().toISOString()),
  };
}

function mapNeedRow(r: Record<string, unknown>): MtApplicationNeedRecord {
  return {
    id: String(r.id),
    applicationId: String(r.application_id),
    urutan: Number(r.urutan || 1),
    kriteria: String(r.kriteria || ""),
    status: String(r.status || "MENUNGGU") as MtApplicationNeedRecord["status"],
    calonMubalighId: r.calon_mubaligh_id ? String(r.calon_mubaligh_id) : null,
    assignedMtId: r.assigned_mt_id ? String(r.assigned_mt_id) : null,
    catatan: String(r.catatan || ""),
    updatedAt: String(r.updated_at || new Date().toISOString()),
  };
}

function mapAppRow(
  r: Record<string, unknown>,
  needs: MtApplicationNeedRecord[]
): MtApplicationRecord {
  return {
    id: String(r.id),
    nomorPermohonan: String(r.nomor_permohonan),
    idempotencyKey: String(r.idempotency_key),
    tanggalPengajuan: String(r.tanggal_pengajuan).slice(0, 10),
    kelompokId: String(r.kelompok_id),
    desaId: String(r.desa_id),
    referensiMtAssignmentId: r.referensi_mt_assignment_id
      ? String(r.referensi_mt_assignment_id)
      : null,
    jumlahKebutuhan: Number(r.jumlah_kebutuhan || 1),
    alasanPermohonan: String(r.alasan_permohonan || ""),
    kriteriaKebutuhan: String(r.kriteria_kebutuhan || ""),
    catatanTambahan: String(r.catatan_tambahan || ""),
    status: String(r.status) as MtApplicationRecord["status"],
    catatanAdminDaerah: String(r.catatan_admin_daerah || ""),
    riwayatKeputusan: Array.isArray(r.riwayat_keputusan)
      ? (r.riwayat_keputusan as MtApplicationRecord["riwayatKeputusan"])
      : [],
    needs,
    submittedBy: String(r.submitted_by || "system"),
    decidedBy: r.decided_by ? String(r.decided_by) : null,
    decidedAt: r.decided_at ? String(r.decided_at) : null,
    createdAt: String(r.created_at || new Date().toISOString()),
    updatedAt: String(r.updated_at || new Date().toISOString()),
  };
}

function mapPeriodRow(r: Record<string, unknown>): KemubalighanMonevPeriod {
  return {
    id: String(r.id),
    kodePeriode: String(r.kode_periode),
    namaPeriode: String(r.nama_periode),
    bulan: Number(r.bulan),
    tahun: Number(r.tahun),
    tanggalMulai: String(r.tanggal_mulai).slice(0, 10),
    tanggalSelesai: String(r.tanggal_selesai).slice(0, 10),
    status: r.status === "DITUTUP" ? "DITUTUP" : "AKTIF",
    createdBy: String(r.created_by || "system"),
    updatedBy: String(r.updated_by || "system"),
    createdAt: String(r.created_at || new Date().toISOString()),
    updatedAt: String(r.updated_at || new Date().toISOString()),
  };
}

function mapEvalRow(r: Record<string, unknown>): KemubalighanEvaluationRecord {
  return {
    id: String(r.id),
    idempotencyKey: String(r.idempotency_key),
    periodeId: String(r.periode_id),
    kategori: r.kategori === "MS" ? "MS" : "MT",
    mubalighId: String(r.mubaligh_id),
    assignmentId: String(r.assignment_id),
    desaId: String(r.desa_id),
    kelompokId: String(r.kelompok_id),
    tanggalEvaluasi: String(r.tanggal_evaluasi).slice(0, 10),
    indikatorScores:
      r.indikator_scores && typeof r.indikator_scores === "object"
        ? (r.indikator_scores as Record<string, number>)
        : {},
    skorAkhir: Number(r.skor_akhir || 0),
    kendala: String(r.kendala || ""),
    tindakLanjut: String(r.tindak_lanjut || ""),
    perluPerhatian: Boolean(r.perlu_perhatian),
    perluTindakLanjut: Boolean(r.perlu_tindak_lanjut),
    statusEvaluasi: String(r.status_evaluasi || "SELESAI") as KemubalighanEvaluationRecord["statusEvaluasi"],
    lampiranUrls: Array.isArray(r.lampiran_urls) ? (r.lampiran_urls as string[]) : [],
    legacyDailyReportId: null,
    evaluatorUsername: String(r.evaluator_username || "system"),
    evaluatorRole: String(r.evaluator_role || "Admin Daerah"),
    createdAt: String(r.created_at || new Date().toISOString()),
    updatedAt: String(r.updated_at || new Date().toISOString()),
  };
}

function mapHistoryRow(r: Record<string, unknown>): MubalighAssignmentHistoryRecord {
  return {
    id: String(r.id),
    entityType: String(r.entity_type),
    entityId: String(r.entity_id),
    mubalighId: r.mubaligh_id ? String(r.mubaligh_id) : null,
    desaId: r.desa_id ? String(r.desa_id) : null,
    kelompokId: r.kelompok_id ? String(r.kelompok_id) : null,
    actionType: String(r.action_type),
    reason: String(r.reason || ""),
    beforeSnapshot: r.before_snapshot ?? undefined,
    afterSnapshot: r.after_snapshot ?? undefined,
    actorUsername: String(r.actor_username || "system"),
    actorRole: String(r.actor_role || "Admin Daerah"),
    createdAt: String(r.created_at || new Date().toISOString()),
  };
}

function mapNotifRow(r: Record<string, unknown>): KemubalighanNotificationRecord {
  return {
    id: String(r.id),
    idempotencyKey: String(r.idempotency_key),
    eventType: String(r.event_type) as KemubalighanNotificationRecord["eventType"],
    targetRoles: Array.isArray(r.target_roles) ? (r.target_roles as string[]) : [],
    desaId: r.desa_id ? String(r.desa_id) : null,
    kelompokId: r.kelompok_id ? String(r.kelompok_id) : null,
    title: String(r.title || ""),
    message: String(r.message || ""),
    entityId: r.entity_id ? String(r.entity_id) : null,
    readByUsernames: Array.isArray(r.read_by_usernames)
      ? (r.read_by_usernames as string[])
      : [],
    createdAt: String(r.created_at || new Date().toISOString()),
  };
}

function scopeStoreForActor(
  store: KemubalighanStore,
  actor: KemubalighanActorContext
): KemubalighanStore {
  if (actor.isSuperAdmin || actor.isAdminDaerah || actor.role.toLowerCase() === "viewer") {
    return store;
  }
  return {
    ...store,
    mtAssignments: store.mtAssignments.filter((a) =>
      canViewKelompokKemubalighan(actor, a.kelompokId, a.desaId)
    ),
    msAssignments: store.msAssignments.filter((a) =>
      canViewKelompokKemubalighan(actor, a.kelompokMengajarId, a.desaMengajarId)
    ),
    applications: store.applications.filter((app) =>
      canViewKelompokKemubalighan(actor, app.kelompokId, app.desaId)
    ),
    evaluations: store.evaluations.filter((e) =>
      canViewKelompokKemubalighan(actor, e.kelompokId, e.desaId)
    ),
    history: store.history.filter(
      (h) =>
        !h.kelompokId ||
        canViewKelompokKemubalighan(actor, h.kelompokId, h.desaId)
    ),
    notifications: store.notifications.filter(
      (n) =>
        (!n.kelompokId && !n.desaId) ||
        canViewKelompokKemubalighan(actor, n.kelompokId, n.desaId)
    ),
  };
}

async function hydrateFromSupabase(
  db: SupabaseClient | null
): Promise<{
  store: KemubalighanStore;
  persistedToSupabase: boolean;
  sqlMigrationRequired: boolean;
  warning?: string;
}> {
  const local = getKemubalighanStore();
  if (!db) {
    return {
      store: local,
      persistedToSupabase: false,
      sqlMigrationRequired: false,
    };
  }

  try {
    const [
      cfgRes,
      profRes,
      mtRes,
      msRes,
      appRes,
      needRes,
      perRes,
      evalRes,
      histRes,
      notifRes,
    ] = await Promise.all([
      db.from("kemubalighan_config").select("*").eq("key", "default").maybeSingle(),
      db.from("mubaligh_profiles").select("*").order("nama_lengkap"),
      db.from("mt_assignments").select("*").order("tanggal_mulai", { ascending: false }),
      db.from("ms_assignments").select("*").order("created_at", { ascending: false }),
      db.from("mt_applications").select("*").order("tanggal_pengajuan", { ascending: false }),
      db.from("mt_application_needs").select("*").order("urutan"),
      db.from("kemubalighan_monev_periods").select("*").order("kode_periode", { ascending: false }),
      db.from("kemubalighan_evaluations").select("*").order("tanggal_evaluasi", { ascending: false }),
      db.from("mubaligh_assignment_history").select("*").order("created_at", { ascending: false }).limit(250),
      db.from("kemubalighan_notifications").select("*").order("created_at", { ascending: false }).limit(200),
    ]);

    const firstMissing = [
      cfgRes.error,
      profRes.error,
      mtRes.error,
      msRes.error,
      appRes.error,
      needRes.error,
      perRes.error,
      evalRes.error,
    ].find((e) => isMissingSchemaError(e));

    if (firstMissing) {
      return {
        store: local,
        persistedToSupabase: false,
        sqlMigrationRequired: true,
        warning:
          "Tabel Kemubalighan belum dimigrasi di Supabase. Jalankan file SQL 20261211_kemubalighan_ppg_magtim.sql di SQL Editor Supabase.",
      };
    }

    const needsByApp = new Map<string, MtApplicationNeedRecord[]>();
    for (const r of (needRes.data || []) as Record<string, unknown>[]) {
      const mapped = mapNeedRow(r);
      const list = needsByApp.get(mapped.applicationId) || [];
      list.push(mapped);
      needsByApp.set(mapped.applicationId, list);
    }

    const cfgData = cfgRes.data as Record<string, unknown> | null;
    const remotePartial: Partial<KemubalighanStore> = {
      config: cfgData
        ? {
            key: "default",
            mtDurationMonths: Number(cfgData.mt_duration_months || 18),
            requestWindowBeforeMonths: Number(cfgData.request_window_before_months || 3),
            updatedBy: String(cfgData.updated_by || "system"),
            updatedAt: String(cfgData.updated_at || new Date().toISOString()),
          }
        : local.config,
      profiles: ((profRes.data || []) as Record<string, unknown>[]).map(mapProfileRow),
      mtAssignments: ((mtRes.data || []) as Record<string, unknown>[]).map(mapMtRow),
      msAssignments: ((msRes.data || []) as Record<string, unknown>[]).map(mapMsRow),
      applications: ((appRes.data || []) as Record<string, unknown>[]).map((r) =>
        mapAppRow(r, needsByApp.get(String(r.id)) || [])
      ),
      monevPeriods: ((perRes.data || []) as Record<string, unknown>[]).map(mapPeriodRow),
      evaluations: ((evalRes.data || []) as Record<string, unknown>[]).map(mapEvalRow),
      history: ((histRes.data || []) as Record<string, unknown>[]).map(mapHistoryRow),
      notifications: ((notifRes.data || []) as Record<string, unknown>[]).map(mapNotifRow),
      updatedAt: new Date().toISOString(),
    };

    const merged = mergeRemoteKemubalighanStore(remotePartial);
    return {
      store: merged,
      persistedToSupabase: true,
      sqlMigrationRequired: false,
    };
  } catch (err) {
    return {
      store: local,
      persistedToSupabase: false,
      sqlMigrationRequired: false,
      warning: err instanceof Error ? err.message : "Supabase query error",
    };
  }
}

async function syncTablesAfterMutation(
  db: SupabaseClient,
  store: KemubalighanStore,
  options: {
    profile?: MubalighProfileRecord;
    mt?: MtAssignmentRecord;
    extraMts?: MtAssignmentRecord[];
    ms?: MsAssignmentRecord;
    application?: MtApplicationRecord;
    period?: KemubalighanMonevPeriod;
    evaluation?: KemubalighanEvaluationRecord;
    historyEntries?: MubalighAssignmentHistoryRecord[];
    notifications?: KemubalighanNotificationRecord[];
  }
): Promise<{ persisted: boolean; sqlMigrationRequired: boolean }> {
  const ops: PromiseLike<{ error: { code?: string; message?: string } | null }>[] = [];

  if (options.profile) {
    const p = options.profile;
    ops.push(
      db.from("mubaligh_profiles").upsert({
        id: p.id,
        kode_mubaligh: p.kodeMubaligh,
        generus_id: p.generusId ?? null,
        nama_lengkap: p.namaLengkap,
        jenis_kelamin: p.jenisKelamin,
        asal_daerah: p.asalDaerah,
        asal_pondok: p.asalPondok,
        whatsapp: p.whatsapp,
        desa_asal_id: p.desaAsalId ?? null,
        kelompok_asal_id: p.kelompokAsalId ?? null,
        tahun_selesai_pondok: p.tahunSelesaiPondok ?? null,
        catatan: p.catatan,
        is_active: p.isActive,
        archived_at: p.archivedAt ?? null,
        created_by: p.createdBy,
        updated_by: p.updatedBy,
        updated_at: p.updatedAt,
      })
    );
  }

  const mts = [
    ...(options.mt ? [options.mt] : []),
    ...(options.extraMts || []),
  ];
  for (const m of mts) {
    ops.push(
      db.from("mt_assignments").upsert({
        id: m.id,
        kode_penugasan: m.kodePenugasan,
        mubaligh_id: m.mubalighId,
        desa_id: m.desaId,
        kelompok_id: m.kelompokId,
        tanggal_mulai: m.tanggalMulai,
        bulan_mulai: m.bulanMulai,
        tahun_mulai: m.tahunMulai,
        durasi_bulan: m.durasiBulan,
        estimasi_purna: m.estimasiPurna,
        tanggal_purna_aktual: m.tanggalPurnaAktual ?? null,
        status_penugasan: m.statusPenugasan,
        is_perpanjangan: m.isPerpanjangan,
        previous_assignment_id: m.previousAssignmentId ?? null,
        source_application_id: m.sourceApplicationId ?? null,
        catatan: m.catatan,
        verified_purna_by: m.verifiedPurnaBy ?? null,
        verified_purna_at: m.verifiedPurnaAt ?? null,
        created_by: m.createdBy,
        updated_by: m.updatedBy,
        updated_at: m.updatedAt,
      })
    );
  }

  if (options.ms) {
    const ms = options.ms;
    ops.push(
      db.from("ms_assignments").upsert({
        id: ms.id,
        mubaligh_id: ms.mubalighId,
        generus_id: ms.generusId ?? null,
        desa_asal_id: ms.desaAsalId ?? null,
        kelompok_asal_id: ms.kelompokAsalId ?? null,
        desa_mengajar_id: ms.desaMengajarId,
        kelompok_mengajar_id: ms.kelompokMengajarId,
        tahun_selesai_pondok: ms.tahunSelesaiPondok ?? null,
        tahun_mulai_ms: ms.tahunMulaiMs,
        status: ms.status,
        catatan: ms.catatan,
        created_by: ms.createdBy,
        updated_by: ms.updatedBy,
        updated_at: ms.updatedAt,
      })
    );
  }

  if (options.application) {
    const app = options.application;
    ops.push(
      db.from("mt_applications").upsert({
        id: app.id,
        nomor_permohonan: app.nomorPermohonan,
        idempotency_key: app.idempotencyKey,
        tanggal_pengajuan: app.tanggalPengajuan,
        kelompok_id: app.kelompokId,
        desa_id: app.desaId,
        referensi_mt_assignment_id: app.referensiMtAssignmentId ?? null,
        jumlah_kebutuhan: app.jumlahKebutuhan,
        alasan_permohonan: app.alasanPermohonan,
        kriteria_kebutuhan: app.kriteriaKebutuhan,
        catatan_tambahan: app.catatanTambahan,
        status: app.status,
        catatan_admin_daerah: app.catatanAdminDaerah,
        riwayat_keputusan: app.riwayatKeputusan,
        submitted_by: app.submittedBy,
        decided_by: app.decidedBy ?? null,
        decided_at: app.decidedAt ?? null,
        updated_at: app.updatedAt,
      })
    );
    for (const need of app.needs) {
      ops.push(
        db.from("mt_application_needs").upsert({
          id: need.id,
          application_id: need.applicationId,
          urutan: need.urutan,
          kriteria: need.kriteria,
          status: need.status,
          calon_mubaligh_id: need.calonMubalighId ?? null,
          assigned_mt_id: need.assignedMtId ?? null,
          catatan: need.catatan,
          updated_at: need.updatedAt,
        })
      );
    }
  }

  if (options.period) {
    const per = options.period;
    ops.push(
      db.from("kemubalighan_monev_periods").upsert({
        id: per.id,
        kode_periode: per.kodePeriode,
        nama_periode: per.namaPeriode,
        bulan: per.bulan,
        tahun: per.tahun,
        tanggal_mulai: per.tanggalMulai,
        tanggal_selesai: per.tanggalSelesai,
        status: per.status,
        created_by: per.createdBy,
        updated_by: per.updatedBy,
        updated_at: per.updatedAt,
      })
    );
  }

  if (options.evaluation) {
    const ev = options.evaluation;
    ops.push(
      db.from("kemubalighan_evaluations").upsert({
        id: ev.id,
        idempotency_key: ev.idempotencyKey,
        periode_id: ev.periodeId,
        kategori: ev.kategori,
        mubaligh_id: ev.mubalighId,
        assignment_id: ev.assignmentId,
        desa_id: ev.desaId,
        kelompok_id: ev.kelompokId,
        tanggal_evaluasi: ev.tanggalEvaluasi,
        indikator_scores: ev.indikatorScores,
        skor_akhir: ev.skorAkhir,
        kendala: ev.kendala,
        tindak_lanjut: ev.tindakLanjut,
        perlu_perhatian: ev.perluPerhatian,
        perlu_tindak_lanjut: ev.perluTindakLanjut,
        status_evaluasi: ev.statusEvaluasi,
        lampiran_urls: ev.lampiranUrls,
        evaluator_username: ev.evaluatorUsername,
        evaluator_role: ev.evaluatorRole,
        updated_at: ev.updatedAt,
      })
    );
  }

  for (const h of (options.historyEntries || store.history.slice(0, 2)).slice(0, 4)) {
    ops.push(
      db.from("mubaligh_assignment_history").insert({
        entity_type: h.entityType,
        entity_id: h.entityId,
        mubaligh_id: h.mubalighId ?? null,
        desa_id: h.desaId ?? null,
        kelompok_id: h.kelompokId ?? null,
        action_type: h.actionType,
        reason: h.reason,
        before_snapshot: h.beforeSnapshot ?? null,
        after_snapshot: h.afterSnapshot ?? null,
        actor_username: h.actorUsername,
        actor_role: h.actorRole,
      })
    );
  }

  for (const n of (options.notifications || store.notifications.slice(0, 2)).slice(0, 4)) {
    ops.push(
      db.from("kemubalighan_notifications").upsert(
        {
          id: n.id,
          idempotency_key: n.idempotencyKey,
          event_type: n.eventType,
          target_roles: n.targetRoles,
          desa_id: n.desaId ?? null,
          kelompok_id: n.kelompokId ?? null,
          title: n.title,
          message: n.message,
          entity_id: n.entityId ?? null,
          read_by_usernames: n.readByUsernames,
        },
        { onConflict: "idempotency_key" }
      )
    );
  }

  const results = await Promise.all(ops);
  const missing = results.find((r) => isMissingSchemaError(r.error));
  if (missing) return { persisted: false, sqlMigrationRequired: true };
  const err = results.find((r) => r.error);
  if (err?.error) {
    throw new Error(err.error.message || "Gagal menyimpan data Kemubalighan ke Supabase.");
  }
  return { persisted: true, sqlMigrationRequired: false };
}

export async function handleKemubalighanGet(request: Request): Promise<Response> {
  const authUser = resolveAuthenticatedRequestUser(request);
  if (!authUser) {
    return jsonResponse(
      {
        success: false,
        error: "UNAUTHORIZED: Silakan login untuk mengakses modul Kemubalighan.",
      },
      401
    );
  }

  const actor = resolveKemubalighanActor(authUser.username, authUser.role, authUser.scope);
  const db = getServerSupabaseClient();
  await hydrateJamaahStoreFromSupabase(db, { includeFullState: false });
  const hydrated = await hydrateFromSupabase(db);
  const generated = scanAndEmitDeadlineAlertsInStore(
    hydrated.store,
    getJakartaTodayIso()
  );
  if (generated.length > 0) {
    saveKemubalighanStore(hydrated.store);
  }

  return jsonResponse({
    success: true,
    actor: {
      username: actor.username,
      role: actor.role,
      level: actor.level,
      scope: actor.scope,
      desaId: actor.desaId,
      kelompokId: actor.kelompokId,
    },
    persistedToSupabase: hydrated.persistedToSupabase,
    sqlMigrationRequired: hydrated.sqlMigrationRequired,
    warning: hydrated.warning,
    store: scopeStoreForActor(hydrated.store, actor),
  });
}

export async function handleKemubalighanPost(request: Request): Promise<Response> {
  const authUser = resolveAuthenticatedRequestUser(request);
  if (!authUser) {
    return jsonResponse(
      {
        success: false,
        error: "UNAUTHORIZED: Autentikasi diperlukan.",
      },
      401
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ success: false, error: "Payload JSON tidak valid." }, 400);
  }

  const parsed = kemubalighanPostSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      {
        success: false,
        error: "Validasi payload gagal.",
        issues: parsed.error.issues,
      },
      400
    );
  }

  const actor = resolveKemubalighanActor(authUser.username, authUser.role, authUser.scope);
  if (actor.isReadOnly) {
    return jsonResponse(
      {
        success: false,
        error: "FORBIDDEN_READ_ONLY: Akun Viewer hanya memiliki akses lihat.",
      },
      403
    );
  }

  const db = getServerSupabaseClient();
  await hydrateJamaahStoreFromSupabase(db, { includeFullState: false });
  const hydrated = await hydrateFromSupabase(db);
  const store = hydrated.store;
  const beforeHistCount = store.history.length;
  const beforeNotifCount = store.notifications.length;

  let persistedToSupabase = false;
  let sqlMigrationRequired = hydrated.sqlMigrationRequired;
  let warning = hydrated.warning;
  let result: unknown = null;

  try {
    const body = parsed.data;

    if (body.action === "UPDATE_CONFIG") {
      const cfg = updateKemubalighanConfigInStore(store, actor, body);
      saveKemubalighanStore(store);
      result = cfg;
      if (db && !sqlMigrationRequired) {
        const { error } = await db.from("kemubalighan_config").upsert({
          key: "default",
          mt_duration_months: cfg.mtDurationMonths,
          request_window_before_months: cfg.requestWindowBeforeMonths,
          updated_by: actor.username,
          updated_at: cfg.updatedAt,
        });
        if (!error) persistedToSupabase = true;
        else if (isMissingSchemaError(error)) sqlMigrationRequired = true;
        else throw new Error(error.message);
      }
    } else if (body.action === "UPSERT_PROFILE") {
      const profile = registerOrUpdateMubalighProfileInStore(store, actor, body);
      saveKemubalighanStore(store);
      result = profile;
      if (db && !sqlMigrationRequired) {
        const sync = await syncTablesAfterMutation(db, store, {
          profile,
          historyEntries: store.history.slice(0, store.history.length - beforeHistCount),
          notifications: store.notifications.slice(0, store.notifications.length - beforeNotifCount),
        });
        persistedToSupabase = sync.persisted;
        sqlMigrationRequired = sync.sqlMigrationRequired;
      }
    } else if (body.action === "CREATE_MT_ASSIGNMENT") {
      const mt = createMtAssignmentInStore(store, actor, body);
      saveKemubalighanStore(store);
      result = mt;
      if (db && !sqlMigrationRequired) {
        const sync = await syncTablesAfterMutation(db, store, {
          mt,
          historyEntries: store.history.slice(0, store.history.length - beforeHistCount),
          notifications: store.notifications.slice(0, store.notifications.length - beforeNotifCount),
        });
        persistedToSupabase = sync.persisted;
        sqlMigrationRequired = sync.sqlMigrationRequired;
      }
    } else if (body.action === "TRANSFER_OR_EXTEND_MT") {
      const prev = store.mtAssignments.find((a) => a.id === body.assignmentId);
      const nextMt = transferOrExtendMtAssignmentInStore(store, actor, body);
      const updatedPrev = prev
        ? store.mtAssignments.find((a) => a.id === prev.id)
        : undefined;
      saveKemubalighanStore(store);
      result = nextMt;
      if (db && !sqlMigrationRequired) {
        const sync = await syncTablesAfterMutation(db, store, {
          mt: nextMt,
          extraMts: updatedPrev ? [updatedPrev] : [],
          historyEntries: store.history.slice(0, store.history.length - beforeHistCount),
        });
        persistedToSupabase = sync.persisted;
        sqlMigrationRequired = sync.sqlMigrationRequired;
      }
    } else if (body.action === "VERIFY_PURNA_MT") {
      const mt = verifyPurnaMtAssignmentInStore(store, actor, body);
      saveKemubalighanStore(store);
      result = mt;
      if (db && !sqlMigrationRequired) {
        const sync = await syncTablesAfterMutation(db, store, {
          mt,
          historyEntries: store.history.slice(0, store.history.length - beforeHistCount),
        });
        persistedToSupabase = sync.persisted;
        sqlMigrationRequired = sync.sqlMigrationRequired;
      }
    } else if (body.action === "UPSERT_MS_ASSIGNMENT") {
      const resolvedName =
        body.namaLengkap ||
        (body.mubalighId
          ? store.profiles.find((p) => p.id === body.mubalighId)?.namaLengkap
          : "") ||
        "";
      const ms = createOrUpdateMsAssignmentInStore(store, actor, {
        ...body,
        namaLengkap: resolvedName,
      });
      const prof = store.profiles.find((p) => p.id === ms.mubalighId);
      saveKemubalighanStore(store);
      result = ms;
      if (db && !sqlMigrationRequired) {
        const sync = await syncTablesAfterMutation(db, store, {
          profile: prof,
          ms,
          historyEntries: store.history.slice(0, store.history.length - beforeHistCount),
        });
        persistedToSupabase = sync.persisted;
        sqlMigrationRequired = sync.sqlMigrationRequired;
      }
    } else if (body.action === "CREATE_MT_APPLICATION") {
      const created = createMtApplicationInStore(store, actor, body);
      const app = created.application;
      saveKemubalighanStore(store);
      result = created;
      if (db && !sqlMigrationRequired) {
        const sync = await syncTablesAfterMutation(db, store, {
          application: app,
          historyEntries: store.history.slice(0, store.history.length - beforeHistCount),
          notifications: store.notifications.slice(0, store.notifications.length - beforeNotifCount),
        });
        persistedToSupabase = sync.persisted;
        sqlMigrationRequired = sync.sqlMigrationRequired;
      }
    } else if (body.action === "DECIDE_MT_APPLICATION") {
      const app = decideMtApplicationInStore(store, actor, body);
      saveKemubalighanStore(store);
      result = app;
      if (db && !sqlMigrationRequired) {
        const sync = await syncTablesAfterMutation(db, store, {
          application: app,
          historyEntries: store.history.slice(0, store.history.length - beforeHistCount),
          notifications: store.notifications.slice(0, store.notifications.length - beforeNotifCount),
        });
        persistedToSupabase = sync.persisted;
        sqlMigrationRequired = sync.sqlMigrationRequired;
      }
    } else if (body.action === "ASSIGN_CALON_MT") {
      const app = assignCalonMtNeedInStore(store, actor, body);
      saveKemubalighanStore(store);
      result = app;
      if (db && !sqlMigrationRequired) {
        const sync = await syncTablesAfterMutation(db, store, {
          application: app,
          historyEntries: store.history.slice(0, store.history.length - beforeHistCount),
        });
        persistedToSupabase = sync.persisted;
        sqlMigrationRequired = sync.sqlMigrationRequired;
      }
    } else if (body.action === "ACTIVATE_MT_PLACEMENT") {
      const placed = activateMtPlacementFromNeedInStore(store, actor, body);
      saveKemubalighanStore(store);
      result = placed;
      if (db && !sqlMigrationRequired) {
        const sync = await syncTablesAfterMutation(db, store, {
          application: placed.application,
          mt: placed.assignment,
          historyEntries: store.history.slice(0, store.history.length - beforeHistCount),
          notifications: store.notifications.slice(0, store.notifications.length - beforeNotifCount),
        });
        persistedToSupabase = sync.persisted;
        sqlMigrationRequired = sync.sqlMigrationRequired;
      }
    } else if (body.action === "UPSERT_MONEV_PERIOD") {
      const period = upsertKemubalighanMonevPeriodInStore(store, actor, body);
      saveKemubalighanStore(store);
      result = period;
      if (db && !sqlMigrationRequired) {
        const sync = await syncTablesAfterMutation(db, store, {
          period,
          notifications: store.notifications.slice(0, store.notifications.length - beforeNotifCount),
        });
        persistedToSupabase = sync.persisted;
        sqlMigrationRequired = sync.sqlMigrationRequired;
      }
    } else if (body.action === "RECORD_EVALUATION") {
      const evaluation = recordKemubalighanEvaluationInStore(store, actor, body);
      saveKemubalighanStore(store);
      result = evaluation;
      if (db && !sqlMigrationRequired) {
        const sync = await syncTablesAfterMutation(db, store, {
          evaluation,
          historyEntries: store.history.slice(0, store.history.length - beforeHistCount),
          notifications: store.notifications.slice(0, store.notifications.length - beforeNotifCount),
        });
        persistedToSupabase = sync.persisted;
        sqlMigrationRequired = sync.sqlMigrationRequired;
      }
    } else if (body.action === "MARK_NOTIFICATION_READ") {
      const notif = store.notifications.find((n) => n.id === body.notificationId);
      if (notif && !notif.readByUsernames.includes(actor.username)) {
        notif.readByUsernames = [...notif.readByUsernames, actor.username];
        saveKemubalighanStore(store);
        if (db && !sqlMigrationRequired) {
          const { error } = await db
            .from("kemubalighan_notifications")
            .update({ read_by_usernames: notif.readByUsernames })
            .eq("id", notif.id);
          if (!error) persistedToSupabase = true;
        }
      }
      result = notif || null;
    }

    return jsonResponse({
      success: true,
      persistedToSupabase,
      sqlMigrationRequired,
      warning,
      result,
      store: scopeStoreForActor(store, actor),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Terjadi kesalahan server.";
    const status = msg.startsWith("FORBIDDEN")
      ? 403
      : msg.startsWith("UNAUTHORIZED")
      ? 401
      : msg.includes("DUPLICATE") || msg.includes("NOT_YET_OPEN")
      ? 409
      : 400;
    return jsonResponse({ success: false, error: msg }, status);
  }
}

export const Route = createFileRoute("/api/kemubalighan-sync")({
  server: {
    handlers: {
      GET: ({ request }) => handleKemubalighanGet(request),
      POST: ({ request }) => handleKemubalighanPost(request),
    },
  },
});
