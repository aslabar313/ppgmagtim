// ============================================================================
// SERVER API ROUTE: /api/pendanaan-sync
// Integrasi Database Jamaah + Siar-Siar + Penyetoran + Kas PPG
// Server-Side Auth, Strict RBAC, Zod Validation, Idempotency & Atomic RPC Sync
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
  buildSiarPeriodFromSaturdayIso,
  canActorOperateKelompok,
  createManualKasTransactionInStore,
  createSetoranInStore,
  ensurePeriodInStore,
  getPendanaanStore,
  mergeRemotePendanaanStore,
  recordBatchSiarInStore,
  recordIndividualSiarInStore,
  rejectSetoranInStore,
  resolvePendanaanActor,
  reverseKasTransactionInStore,
  reverseSiarTransactionInStore,
  savePendanaanStore,
  upsertDanaPpgMonthlyInStore,
  upsertVisitStatusInStore,
  verifySetoranToKasInStore,
} from "@/lib/pendanaan/pendanaanService";
import type {
  DanaPpgMonthlyMap,
  DanaPpgPersistedRecord,
  FinanceAuditLogRecord,
  KasPpgCategory,
  KasPpgTransactionRecord,
  PendanaanActorContext,
  PendanaanIntegratedStore,
  SiarKunjunganRecord,
  SiarPeriod,
  SiarSetoranRecord,
  SiarTransactionRecord,
  VisitStatus,
} from "@/lib/pendanaan/types";

const visitStatusEnum = z.enum([
  "BELUM_DIKUNJUNGI",
  "DIKUNJUNGI_MEMBERI",
  "DIKUNJUNGI_TIDAK_MEMBERI",
  "TIDAK_DI_RUMAH",
  "DITUNDA",
]);

const batchRowSchema = z.object({
  rowIndex: z.number().int().min(0),
  generusId: z.string().min(1),
  statusKunjungan: visitStatusEnum.optional(),
  nominal: z.number().nullable().optional(),
  keterangan: z.string().max(500).optional(),
  idempotencyKey: z.string().max(180).optional(),
  isSusulan: z.boolean().optional(),
  alasanSusulan: z.string().max(300).optional(),
  tanggalTransaksi: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const danaBulananSchema = z.object({
  januari: z.number().min(0),
  februari: z.number().min(0),
  maret: z.number().min(0),
  april: z.number().min(0),
  mei: z.number().min(0),
  juni: z.number().min(0),
  juli: z.number().min(0),
  agustus: z.number().min(0),
  september: z.number().min(0),
  oktober: z.number().min(0),
  november: z.number().min(0),
  desember: z.number().min(0),
});

const pendanaanPostSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("SAVE_VISIT_STATUS"),
    username: z.string().optional(),
    generusId: z.string().min(1),
    periodeId: z.string().min(1),
    statusKunjungan: visitStatusEnum,
    tanggalKunjungan: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    catatan: z.string().max(500).optional(),
  }),
  z.object({
    action: z.literal("RECORD_SIAR_INDIVIDUAL"),
    username: z.string().optional(),
    generusId: z.string().min(1),
    periodeId: z.string().min(1),
    nominal: z.number().finite(),
    tanggalTransaksi: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    keterangan: z.string().max(500).optional(),
    isSusulan: z.boolean().optional(),
    alasanSusulan: z.string().max(300).optional(),
    idempotencyKey: z.string().min(1).max(180),
    statusKunjungan: visitStatusEnum.optional(),
  }),
  z.object({
    action: z.literal("RECORD_SIAR_BATCH"),
    username: z.string().optional(),
    periodeId: z.string().min(1),
    rows: z.array(batchRowSchema).min(1).max(500),
  }),
  z.object({
    action: z.literal("CREATE_SETORAN"),
    username: z.string().optional(),
    kelompokId: z.string().min(1),
    periodeId: z.string().nullable().optional(),
    transactionIds: z.array(z.string().min(1)).min(1).max(500),
    catatanMt: z.string().max(500).optional(),
    tanggalPengajuan: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    idempotencyKey: z.string().min(1).max(200),
  }),
  z.object({
    action: z.literal("VERIFY_SETORAN"),
    username: z.string().optional(),
    setoranId: z.string().min(1),
    nominalFisik: z.number().finite().positive().optional(),
    alasanSelisih: z.string().max(500).optional(),
    catatanBendahara: z.string().max(500).optional(),
  }),
  z.object({
    action: z.literal("REJECT_SETORAN"),
    username: z.string().optional(),
    setoranId: z.string().min(1),
    reason: z.string().min(3).max(500),
  }),
  z.object({
    action: z.literal("CREATE_KAS_TRANSACTION"),
    username: z.string().optional(),
    kelompokId: z.string().min(1),
    tipe: z.enum(["PEMASUKAN", "PENGELUARAN"]),
    kategori: z.enum(["Pemasukan lainnya", "Pengeluaran kelompok"]),
    nominal: z.number().finite().positive(),
    tanggalTransaksi: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    uraian: z.string().min(3).max(500),
    metode: z.string().max(60).optional(),
    idempotencyKey: z.string().min(1).max(200),
  }),
  z.object({
    action: z.literal("REVERSE_FINANCE"),
    username: z.string().optional(),
    targetType: z.enum(["KAS_PPG", "SIAR_TX"]),
    targetId: z.string().min(1),
    reason: z.string().min(3).max(500),
  }),
  z.object({
    action: z.literal("SAVE_DANA_PPG"),
    username: z.string().optional(),
    kelompokId: z.string().min(1),
    tahun: z.number().int().min(2024).max(2100),
    bulanan: danaBulananSchema,
  }),
]);

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function isMissingSchemaError(err: { code?: string; message?: string } | null | undefined): boolean {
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

function mapPeriodRow(r: Record<string, unknown>): SiarPeriod {
  return {
    id: String(r.id),
    kodePeriode: String(r.kode_periode),
    namaPeriode: String(r.nama_periode),
    tanggalSabtu: String(r.tanggal_sabtu).slice(0, 10),
    bulan: Number(r.bulan),
    tahun: Number(r.tahun),
    mingguKe: Number(r.minggu_ke),
    isClosed: Boolean(r.is_closed),
    createdBy: String(r.created_by || "system"),
    createdAt: String(r.created_at || new Date().toISOString()),
  };
}

function mapKunjunganRow(r: Record<string, unknown>): SiarKunjunganRecord {
  return {
    id: String(r.id),
    periodeId: String(r.periode_id),
    generusId: String(r.generus_id),
    kelompokId: String(r.kelompok_id),
    desaId: String(r.desa_id),
    mtUsername: String(r.mt_username),
    statusKunjungan: r.status_kunjungan as VisitStatus,
    tanggalKunjungan: String(r.tanggal_kunjungan).slice(0, 10),
    catatan: String(r.catatan || ""),
    updatedBy: String(r.updated_by || r.mt_username),
    updatedAt: String(r.updated_at || new Date().toISOString()),
  };
}

function mapSiarTxRow(r: Record<string, unknown>): SiarTransactionRecord {
  return {
    id: String(r.id),
    idempotencyKey: String(r.idempotency_key),
    generusId: String(r.generus_id),
    kelompokId: String(r.kelompok_id),
    desaId: String(r.desa_id),
    periodeId: String(r.periode_id),
    mtUsername: String(r.mt_username),
    mtDisplayName: String(r.mt_display_name || r.mt_username),
    nominal: Number(r.nominal),
    tanggalTransaksi: String(r.tanggal_transaksi).slice(0, 10),
    waktuTransaksi: String(r.waktu_transaksi || r.created_at),
    isSusulan: Boolean(r.is_susulan),
    alasanSusulan: String(r.alasan_susulan || ""),
    keterangan: String(r.keterangan || ""),
    depositStatus: r.deposit_status as SiarTransactionRecord["depositStatus"],
    setoranId: r.setoran_id ? String(r.setoran_id) : null,
    statusRecord: (r.status_record as "ACTIVE" | "REVERSED") || "ACTIVE",
    reversedBy: r.reversed_by ? String(r.reversed_by) : null,
    reversedAt: r.reversed_at ? String(r.reversed_at) : null,
    reversalReason: r.reversal_reason ? String(r.reversal_reason) : null,
    createdBy: String(r.created_by),
    updatedBy: String(r.updated_by),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function mapSetoranRow(r: Record<string, unknown>): SiarSetoranRecord {
  return {
    id: String(r.id),
    kodeSetoran: String(r.kode_setoran),
    idempotencyKey: String(r.idempotency_key),
    kelompokId: String(r.kelompok_id),
    desaId: String(r.desa_id),
    periodeId: r.periode_id ? String(r.periode_id) : null,
    mtUsername: String(r.mt_username),
    tanggalPengajuan: String(r.tanggal_pengajuan).slice(0, 10),
    jumlahTransaksi: Number(r.jumlah_transaksi),
    nominalSistem: Number(r.nominal_sistem),
    nominalFisik: r.nominal_fisik !== null && r.nominal_fisik !== undefined ? Number(r.nominal_fisik) : null,
    selisihNominal: Number(r.selisih_nominal || 0),
    alasanSelisih: String(r.alasan_selisih || ""),
    catatanMt: String(r.catatan_mt || ""),
    catatanBendahara: String(r.catatan_bendahara || ""),
    status: r.status as SiarSetoranRecord["status"],
    submittedBy: String(r.submitted_by),
    submittedAt: String(r.submitted_at),
    verifiedBy: r.verified_by ? String(r.verified_by) : null,
    verifiedByRole: r.verified_by_role ? String(r.verified_by_role) : null,
    verifiedAt: r.verified_at ? String(r.verified_at) : null,
    kasTransactionId: r.kas_transaction_id ? String(r.kas_transaction_id) : null,
    cancelledBy: r.cancelled_by ? String(r.cancelled_by) : null,
    cancelledAt: r.cancelled_at ? String(r.cancelled_at) : null,
    cancelReason: r.cancel_reason ? String(r.cancel_reason) : null,
  };
}

function mapKasRow(r: Record<string, unknown>): KasPpgTransactionRecord {
  return {
    id: String(r.id),
    kodeTransaksi: String(r.kode_transaksi),
    idempotencyKey: String(r.idempotency_key),
    kelompokId: String(r.kelompok_id),
    desaId: String(r.desa_id),
    tipe: r.tipe as "PEMASUKAN" | "PENGELUARAN",
    kategori: r.kategori as KasPpgCategory,
    nominal: Number(r.nominal),
    tanggalTransaksi: String(r.tanggal_transaksi).slice(0, 10),
    periodeId: r.periode_id ? String(r.periode_id) : null,
    setoranId: r.setoran_id ? String(r.setoran_id) : null,
    sumberModul: r.sumber_modul as KasPpgTransactionRecord["sumberModul"],
    mtUsername: r.mt_username ? String(r.mt_username) : null,
    bendaharaUsername: String(r.bendahara_username),
    uraian: String(r.uraian),
    metode: String(r.metode || "Tunai"),
    status: (r.status as "TERVERIFIKASI" | "REVERSED") || "TERVERIFIKASI",
    reversalOfId: r.reversal_of_id ? String(r.reversal_of_id) : null,
    reversedBy: r.reversed_by ? String(r.reversed_by) : null,
    reversedAt: r.reversed_at ? String(r.reversed_at) : null,
    reversalReason: r.reversal_reason ? String(r.reversal_reason) : null,
    createdBy: String(r.created_by),
    updatedBy: String(r.updated_by),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function resolveDbScopeFilter(
  actor: PendanaanActorContext
): { col: string; val: string } | null {
  if (actor.isGlobalAdmin || actor.isDaerahTreasurer || actor.role.toLowerCase() === "viewer") {
    return null;
  }
  if (actor.isDesaAdmin && actor.desaId) {
    return { col: "desa_id", val: actor.desaId };
  }
  if ((actor.isKelompokAdmin || actor.isMtOperator) && actor.kelompokId) {
    return { col: "kelompok_id", val: actor.kelompokId };
  }
  return { col: "kelompok_id", val: "__NONE__" };
}

async function hydratePendanaanFromSupabase(
  db: SupabaseClient | null,
  actor: PendanaanActorContext
): Promise<{
  store: PendanaanIntegratedStore;
  persistedToSupabase: boolean;
  sqlMigrationRequired: boolean;
  warning?: string;
}> {
  if (!db) {
    return {
      store: getPendanaanStore(),
      persistedToSupabase: false,
      sqlMigrationRequired: false,
    };
  }

  try {
    const scope = resolveDbScopeFilter(actor);
    const qKunj = scope
      ? db.from("siar_kunjungan_status").select("*").eq(scope.col, scope.val).limit(2000)
      : db.from("siar_kunjungan_status").select("*").limit(2000);
    const qTx = scope
      ? db.from("siar_transactions").select("*").eq(scope.col, scope.val).order("waktu_transaksi", { ascending: false }).limit(2000)
      : db.from("siar_transactions").select("*").order("waktu_transaksi", { ascending: false }).limit(2000);
    const qStr = scope
      ? db.from("siar_setoran").select("*").eq(scope.col, scope.val).order("submitted_at", { ascending: false }).limit(1000)
      : db.from("siar_setoran").select("*").order("submitted_at", { ascending: false }).limit(1000);
    const qKas = scope
      ? db.from("kas_ppg_transactions").select("*").eq(scope.col, scope.val).order("tanggal_transaksi", { ascending: false }).limit(1500)
      : db.from("kas_ppg_transactions").select("*").order("tanggal_transaksi", { ascending: false }).limit(1500);
    const qDana = scope
      ? db.from("dana_ppg_records").select("*").eq(scope.col, scope.val).limit(100)
      : db.from("dana_ppg_records").select("*").limit(100);
    const qAudit = scope
      ? db.from("siar_kas_audit_logs").select("*").eq(scope.col, scope.val).order("created_at", { ascending: false }).limit(200)
      : db.from("siar_kas_audit_logs").select("*").order("created_at", { ascending: false }).limit(200);

    const [perRes, kunjRes, txRes, strRes, kasRes, danaRes, auditRes] = await Promise.all([
      db.from("siar_periods").select("*").order("tanggal_sabtu", { ascending: false }).limit(60),
      qKunj,
      qTx,
      qStr,
      qKas,
      qDana,
      qAudit,
    ]);

    const firstErr =
      perRes.error ||
      kunjRes.error ||
      txRes.error ||
      strRes.error ||
      kasRes.error ||
      danaRes.error;

    if (firstErr) {
      if (isMissingSchemaError(firstErr)) {
        return {
          store: getPendanaanStore(),
          persistedToSupabase: false,
          sqlMigrationRequired: true,
          warning:
            "Tabel Siar-Siar & Kas PPG belum dijalankan di Supabase SQL Editor (supabase/migrations/20261207_siar_siar_kas_integration.sql).",
        };
      }
      return {
        store: getPendanaanStore(),
        persistedToSupabase: false,
        sqlMigrationRequired: false,
        warning: firstErr.message,
      };
    }

    const remoteStore: Partial<PendanaanIntegratedStore> = {
      periods: (perRes.data || []).map((r: Record<string, unknown>) => mapPeriodRow(r)),
      kunjunganStatuses: (kunjRes.data || []).map((r: Record<string, unknown>) => mapKunjunganRow(r)),
      siarTransactions: (txRes.data || []).map((r: Record<string, unknown>) => mapSiarTxRow(r)),
      setorans: (strRes.data || []).map((r: Record<string, unknown>) => mapSetoranRow(r)),
      kasTransactions: (kasRes.data || []).map((r: Record<string, unknown>) => mapKasRow(r)),
      danaPpgRecords: (danaRes.data || []).map((r: Record<string, unknown>): DanaPpgPersistedRecord => ({
        id: String(r.id),
        kelompokId: String(r.kelompok_id),
        desaId: String(r.desa_id),
        tahun: Number(r.tahun),
        bulanan: r.bulanan as DanaPpgMonthlyMap,
        updatedBy: String(r.updated_by || "system"),
        updatedAt: String(r.updated_at || new Date().toISOString()),
      })),
      auditLogs: (auditRes.data || []).map((r: Record<string, unknown>): FinanceAuditLogRecord => ({
        id: String(r.id),
        entityType: r.entity_type as FinanceAuditLogRecord["entityType"],
        entityId: String(r.entity_id),
        action: String(r.action),
        actorUsername: String(r.actor_username),
        actorRole: String(r.actor_role),
        kelompokId: r.kelompok_id ? String(r.kelompok_id) : undefined,
        desaId: r.desa_id ? String(r.desa_id) : undefined,
        reason: String(r.reason || ""),
        beforeSnapshot: r.before_snapshot,
        afterSnapshot: r.after_snapshot,
        createdAt: String(r.created_at),
      })),
    };

    const merged = mergeRemotePendanaanStore(remoteStore);
    return {
      store: merged,
      persistedToSupabase: true,
      sqlMigrationRequired: false,
    };
  } catch (err) {
    return {
      store: getPendanaanStore(),
      persistedToSupabase: false,
      sqlMigrationRequired: false,
      warning: err instanceof Error ? err.message : "Supabase query error",
    };
  }
}

async function ensurePeriodInSupabase(
  db: SupabaseClient,
  period: SiarPeriod
): Promise<{ ok: boolean; error?: { code?: string; message?: string } }> {
  const { error } = await db.from("siar_periods").upsert(
    {
      id: period.id,
      kode_periode: period.kodePeriode,
      nama_periode: period.namaPeriode,
      tanggal_sabtu: period.tanggalSabtu,
      bulan: period.bulan,
      tahun: period.tahun,
      minggu_ke: period.mingguKe,
      is_closed: period.isClosed,
      created_by: period.createdBy,
    },
    { onConflict: "id" }
  );
  return error ? { ok: false, error } : { ok: true };
}

async function appendSupabaseAudit(
  db: SupabaseClient | null,
  actor: PendanaanActorContext,
  entry: {
    entityType: FinanceAuditLogRecord["entityType"];
    entityId: string;
    action: string;
    kelompokId?: string;
    desaId?: string;
    reason?: string;
    beforeSnapshot?: unknown;
    afterSnapshot?: unknown;
  }
): Promise<void> {
  if (!db) return;
  await Promise.allSettled([
    db.from("siar_kas_audit_logs").insert({
      entity_type: entry.entityType,
      entity_id: entry.entityId,
      action: entry.action,
      actor_username: actor.username,
      actor_role: actor.role,
      kelompok_id: entry.kelompokId || null,
      desa_id: entry.desaId || null,
      reason: entry.reason || "",
      before_snapshot: entry.beforeSnapshot ?? null,
      after_snapshot: entry.afterSnapshot ?? null,
    }),
    db.from("audit_logs").insert({
      actor_username: actor.username,
      actor_role: actor.role,
      entity_type: entry.entityType.toLowerCase(),
      entity_id: entry.entityId,
      action: entry.action,
      details: {
        kelompokId: entry.kelompokId,
        desaId: entry.desaId,
        reason: entry.reason || "",
      },
    }),
  ]);
}

export async function handlePendanaanGet(request: Request): Promise<Response> {
  const authUser = resolveAuthenticatedRequestUser(request);
  if (!authUser) {
    return jsonResponse(
      { success: false, error: "UNAUTHORIZED: Silakan login untuk mengakses modul Pendanaan & Kas PPG." },
      401
    );
  }

  const actor = resolvePendanaanActor(authUser.username, authUser.role, authUser.scope);
  const db = getServerSupabaseClient();
  await hydrateJamaahStoreFromSupabase(db, { includeFullState: false });
  const hydrated = await hydratePendanaanFromSupabase(db, actor);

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
    store: hydrated.store,
  });
}

export async function handlePendanaanPost(request: Request): Promise<Response> {
  const authUser = resolveAuthenticatedRequestUser(request);
  if (!authUser) {
    return jsonResponse(
      { success: false, error: "UNAUTHORIZED: Sesi login tidak valid atau belum login." },
      401
    );
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = pendanaanPostSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      {
        success: false,
        error: `Data permintaan tidak valid: ${parsed.error.issues[0]?.message || "Schema mismatch"}`,
      },
      400
    );
  }

  const body = parsed.data;
  const actor = resolvePendanaanActor(authUser.username, authUser.role, authUser.scope);
  const db = getServerSupabaseClient();
  await hydrateJamaahStoreFromSupabase(db, { includeFullState: false });

  try {
    const store = (await hydratePendanaanFromSupabase(db, actor)).store;
    let result: unknown = null;
    let persistedToSupabase = false;
    let sqlMigrationRequired = false;
    let warning: string | undefined;

    if (body.action === "SAVE_VISIT_STATUS") {
      const rec = upsertVisitStatusInStore(store, actor, body);
      savePendanaanStore(store);
      result = rec;

      if (db) {
        const period = ensurePeriodInStore(store, body.periodeId, actor.username);
        const perRes = await ensurePeriodInSupabase(db, period);
        if (perRes.ok) {
          const { error } = await db.from("siar_kunjungan_status").upsert(
            {
              id: rec.id,
              periode_id: rec.periodeId,
              generus_id: rec.generusId,
              kelompok_id: rec.kelompokId,
              desa_id: rec.desaId,
              mt_username: rec.mtUsername,
              status_kunjungan: rec.statusKunjungan,
              tanggal_kunjungan: rec.tanggalKunjungan,
              catatan: rec.catatan,
              updated_by: actor.username,
              updated_at: rec.updatedAt,
            },
            { onConflict: "generus_id,periode_id" }
          );
          if (!error) {
            persistedToSupabase = true;
            await appendSupabaseAudit(db, actor, {
              entityType: "SIAR_KUNJUNGAN",
              entityId: rec.id,
              action: "UPSERT_VISIT_STATUS",
              kelompokId: rec.kelompokId,
              desaId: rec.desaId,
              reason: rec.catatan,
              afterSnapshot: rec,
            });
          } else if (isMissingSchemaError(error)) {
            sqlMigrationRequired = true;
            warning = "Tabel Supabase Siar-Siar belum dijalankan.";
          } else {
            throw new Error(error.message);
          }
        } else if (isMissingSchemaError(perRes.error)) {
          sqlMigrationRequired = true;
          warning = "Tabel Supabase Siar-Siar belum dijalankan.";
        }
      }
    } else if (body.action === "RECORD_SIAR_INDIVIDUAL") {
      const outcome = recordIndividualSiarInStore(store, actor, body);
      savePendanaanStore(store);
      result = outcome;

      if (db) {
        const tx = outcome.transaction;
        const period = ensurePeriodInStore(store, tx.periodeId, actor.username);
        const perRes = await ensurePeriodInSupabase(db, period);
        if (perRes.ok) {
          const { error } = await db.from("siar_transactions").upsert(
            {
              id: tx.id,
              idempotency_key: tx.idempotencyKey,
              generus_id: tx.generusId,
              kelompok_id: tx.kelompokId,
              desa_id: tx.desaId,
              periode_id: tx.periodeId,
              mt_username: tx.mtUsername,
              mt_display_name: tx.mtDisplayName,
              nominal: tx.nominal,
              tanggal_transaksi: tx.tanggalTransaksi,
              waktu_transaksi: tx.waktuTransaksi,
              is_susulan: tx.isSusulan,
              alasan_susulan: tx.alasanSusulan,
              keterangan: tx.keterangan,
              deposit_status: tx.depositStatus,
              status_record: tx.statusRecord,
              created_by: tx.createdBy,
              updated_by: tx.updatedBy,
            },
            { onConflict: "idempotency_key", ignoreDuplicates: true }
          );
          if (!error) {
            await db.from("siar_kunjungan_status").upsert(
              {
                id: `kunj-${tx.periodeId}-${tx.generusId}`,
                periode_id: tx.periodeId,
                generus_id: tx.generusId,
                kelompok_id: tx.kelompokId,
                desa_id: tx.desaId,
                mt_username: actor.username,
                status_kunjungan: body.statusKunjungan || "DIKUNJUNGI_MEMBERI",
                tanggal_kunjungan: tx.tanggalTransaksi,
                catatan: tx.keterangan,
                updated_by: actor.username,
              },
              { onConflict: "generus_id,periode_id" }
            );
            persistedToSupabase = true;
            await appendSupabaseAudit(db, actor, {
              entityType: "SIAR_TX",
              entityId: tx.id,
              action: tx.isSusulan ? "CREATE_SIAR_SUSULAN" : "CREATE_SIAR_TX",
              kelompokId: tx.kelompokId,
              desaId: tx.desaId,
              reason: tx.isSusulan ? tx.alasanSusulan : tx.keterangan,
              afterSnapshot: tx,
            });
          } else if (isMissingSchemaError(error)) {
            sqlMigrationRequired = true;
            warning = "Tabel Supabase Siar-Siar belum dijalankan.";
          } else {
            throw new Error(error.message);
          }
        } else if (isMissingSchemaError(perRes.error)) {
          sqlMigrationRequired = true;
          warning = "Tabel Supabase Siar-Siar belum dijalankan.";
        }
      }
    } else if (body.action === "RECORD_SIAR_BATCH") {
      const batchRes = recordBatchSiarInStore(store, actor, body.periodeId, body.rows);
      savePendanaanStore(store);
      result = batchRes;

      if (db && (batchRes.succeededTransactions.length > 0 || batchRes.updatedKunjungan.length > 0)) {
        const period = ensurePeriodInStore(
          store,
          body.periodeId || buildSiarPeriodFromSaturdayIso(getJakartaTodayIso()).id,
          actor.username
        );
        const perRes = await ensurePeriodInSupabase(db, period);
        if (perRes.ok) {
          if (batchRes.succeededTransactions.length > 0) {
            const { error: txErr } = await db.from("siar_transactions").upsert(
              batchRes.succeededTransactions.map((tx) => ({
                id: tx.id,
                idempotency_key: tx.idempotencyKey,
                generus_id: tx.generusId,
                kelompok_id: tx.kelompokId,
                desa_id: tx.desaId,
                periode_id: tx.periodeId,
                mt_username: tx.mtUsername,
                mt_display_name: tx.mtDisplayName,
                nominal: tx.nominal,
                tanggal_transaksi: tx.tanggalTransaksi,
                waktu_transaksi: tx.waktuTransaksi,
                is_susulan: tx.isSusulan,
                alasan_susulan: tx.alasanSusulan,
                keterangan: tx.keterangan,
                deposit_status: tx.depositStatus,
                status_record: tx.statusRecord,
                created_by: tx.createdBy,
                updated_by: tx.updatedBy,
              })),
              { onConflict: "idempotency_key", ignoreDuplicates: true }
            );
            if (txErr && isMissingSchemaError(txErr)) {
              sqlMigrationRequired = true;
            } else if (txErr) {
              throw new Error(txErr.message);
            }
          }

          if (!sqlMigrationRequired && batchRes.updatedKunjungan.length > 0) {
            await db.from("siar_kunjungan_status").upsert(
              batchRes.updatedKunjungan.map((k) => ({
                id: k.id,
                periode_id: k.periodeId,
                generus_id: k.generusId,
                kelompok_id: k.kelompokId,
                desa_id: k.desaId,
                mt_username: k.mtUsername,
                status_kunjungan: k.statusKunjungan,
                tanggal_kunjungan: k.tanggalKunjungan,
                catatan: k.catatan,
                updated_by: k.updatedBy,
                updated_at: k.updatedAt,
              })),
              { onConflict: "generus_id,periode_id" }
            );
          }

          if (!sqlMigrationRequired) {
            persistedToSupabase = true;
            await appendSupabaseAudit(db, actor, {
              entityType: "SIAR_TX",
              entityId: body.periodeId,
              action: "BATCH_SIAR_SAVE",
              kelompokId: actor.kelompokId,
              desaId: actor.desaId,
              reason: `Batch ${batchRes.succeededCount} berhasil, ${batchRes.failedCount} gagal`,
            });
          }
        } else if (isMissingSchemaError(perRes.error)) {
          sqlMigrationRequired = true;
        }
      }
    } else if (body.action === "CREATE_SETORAN") {
      const created = createSetoranInStore(store, actor, body);
      result = created;

      if (db) {
        const s = created.setoran;
        const { error: rpcErr } = await db.rpc("rpc_create_siar_setoran", {
          p_setoran_id: s.id,
          p_kode_setoran: s.kodeSetoran,
          p_idempotency_key: s.idempotencyKey,
          p_kelompok_id: s.kelompokId,
          p_desa_id: s.desaId,
          p_periode_id: s.periodeId,
          p_mt_username: s.mtUsername,
          p_tanggal_pengajuan: s.tanggalPengajuan,
          p_tx_ids: body.transactionIds,
          p_catatan_mt: s.catatanMt,
          p_submitted_by: actor.username,
          p_actor_role: actor.role,
        });
        if (!rpcErr) {
          persistedToSupabase = true;
        } else if (isMissingSchemaError(rpcErr)) {
          sqlMigrationRequired = true;
          warning = "Fungsi RPC penyetoran belum dijalankan di Supabase SQL Editor.";
        } else {
          throw new Error(rpcErr.message);
        }
      }
      savePendanaanStore(store);
    } else if (body.action === "VERIFY_SETORAN") {
      const verified = verifySetoranToKasInStore(store, actor, body);
      result = verified;

      if (db) {
        const { error: rpcErr } = await db.rpc("rpc_verify_siar_setoran", {
          p_setoran_id: body.setoranId,
          p_kas_id: verified.kasTransaction.id,
          p_kode_kas: verified.kasTransaction.kodeTransaksi,
          p_nominal_fisik: body.nominalFisik ?? verified.setoran.nominalSistem,
          p_alasan_selisih: body.alasanSelisih || "",
          p_catatan_bendahara: body.catatanBendahara || "",
          p_bendahara_username: actor.username,
          p_bendahara_role: actor.role,
        });
        if (!rpcErr) {
          persistedToSupabase = true;
        } else if (isMissingSchemaError(rpcErr)) {
          sqlMigrationRequired = true;
          warning = "Fungsi RPC verifikasi penyetoran belum dijalankan di Supabase SQL Editor.";
        } else {
          throw new Error(rpcErr.message);
        }
      }
      savePendanaanStore(store);
    } else if (body.action === "REJECT_SETORAN") {
      const rejected = rejectSetoranInStore(store, actor, body.setoranId, body.reason);
      result = rejected;

      if (db) {
        const { error: rpcErr } = await db.rpc("rpc_reject_siar_setoran", {
          p_setoran_id: body.setoranId,
          p_reason: body.reason,
          p_actor_username: actor.username,
          p_actor_role: actor.role,
        });
        if (!rpcErr) {
          persistedToSupabase = true;
        } else if (isMissingSchemaError(rpcErr)) {
          sqlMigrationRequired = true;
        } else {
          throw new Error(rpcErr.message);
        }
      }
      savePendanaanStore(store);
    } else if (body.action === "CREATE_KAS_TRANSACTION") {
      const created = createManualKasTransactionInStore(store, actor, body);
      savePendanaanStore(store);
      result = created;

      if (db) {
        const k = created.kasTransaction;
        const { error } = await db.from("kas_ppg_transactions").upsert(
          {
            id: k.id,
            kode_transaksi: k.kodeTransaksi,
            idempotency_key: k.idempotencyKey,
            kelompok_id: k.kelompokId,
            desa_id: k.desaId,
            tipe: k.tipe,
            kategori: k.kategori,
            nominal: k.nominal,
            tanggal_transaksi: k.tanggalTransaksi,
            sumber_modul: k.sumberModul,
            bendahara_username: k.bendaharaUsername,
            uraian: k.uraian,
            metode: k.metode,
            status: k.status,
            created_by: k.createdBy,
            updated_by: k.updatedBy,
          },
          { onConflict: "idempotency_key", ignoreDuplicates: true }
        );
        if (!error) {
          persistedToSupabase = true;
          await appendSupabaseAudit(db, actor, {
            entityType: "KAS_PPG",
            entityId: k.id,
            action: "CREATE_KAS_MANUAL",
            kelompokId: k.kelompokId,
            desaId: k.desaId,
            reason: k.uraian,
            afterSnapshot: k,
          });
        } else if (isMissingSchemaError(error)) {
          sqlMigrationRequired = true;
        } else {
          throw new Error(error.message);
        }
      }
    } else if (body.action === "REVERSE_FINANCE") {
      if (body.targetType === "KAS_PPG") {
        const rev = reverseKasTransactionInStore(store, actor, body.targetId, body.reason);
        result = rev;
        if (db) {
          const { error: rpcErr } = await db.rpc("rpc_reverse_kas_transaction", {
            p_kas_id: rev.id,
            p_reason: body.reason,
            p_actor_username: actor.username,
            p_actor_role: actor.role,
          });
          if (!rpcErr) {
            persistedToSupabase = true;
          } else if (isMissingSchemaError(rpcErr)) {
            sqlMigrationRequired = true;
          } else {
            throw new Error(rpcErr.message);
          }
        }
        savePendanaanStore(store);
      } else {
        const rev = reverseSiarTransactionInStore(store, actor, body.targetId, body.reason);
        savePendanaanStore(store);
        result = rev;
        if (db) {
          const { error } = await db
            .from("siar_transactions")
            .update({
              status_record: "REVERSED",
              deposit_status: "DIBATALKAN",
              reversed_by: actor.username,
              reversed_at: rev.reversedAt,
              reversal_reason: body.reason,
              updated_by: actor.username,
            })
            .eq("id", rev.id)
            .eq("deposit_status", "TERKUMPUL_MT");
          if (!error) {
            persistedToSupabase = true;
            await appendSupabaseAudit(db, actor, {
              entityType: "SIAR_TX",
              entityId: rev.id,
              action: "REVERSE_SIAR_TX",
              kelompokId: rev.kelompokId,
              desaId: rev.desaId,
              reason: body.reason,
              afterSnapshot: rev,
            });
          } else if (isMissingSchemaError(error)) {
            sqlMigrationRequired = true;
          } else {
            throw new Error(error.message);
          }
        }
      }
    } else if (body.action === "SAVE_DANA_PPG") {
      if (!canActorOperateKelompok(actor, body.kelompokId)) {
        return jsonResponse({ success: false, error: "FORBIDDEN: Akses kelompok ditolak." }, 403);
      }
      const saved = upsertDanaPpgMonthlyInStore(store, actor, body);
      savePendanaanStore(store);
      result = saved;
      if (db) {
        const { error } = await db.from("dana_ppg_records").upsert(
          {
            id: saved.id,
            kelompok_id: saved.kelompokId,
            desa_id: saved.desaId,
            tahun: saved.tahun,
            bulanan: saved.bulanan,
            updated_by: actor.username,
            updated_at: saved.updatedAt,
          },
          { onConflict: "kelompok_id,tahun" }
        );
        if (!error) {
          persistedToSupabase = true;
        } else if (isMissingSchemaError(error)) {
          sqlMigrationRequired = true;
        } else {
          throw new Error(error.message);
        }
      }
    }

    return jsonResponse({
      success: true,
      persistedToSupabase,
      sqlMigrationRequired,
      warning,
      result,
      store,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Terjadi kesalahan server.";
    const status = msg.startsWith("FORBIDDEN")
      ? 403
      : msg.startsWith("UNAUTHORIZED")
      ? 401
      : msg.includes("ALREADY_PROCESSED") || msg.includes("DUPLICATE_")
      ? 409
      : 400;
    return jsonResponse({ success: false, error: msg }, status);
  }
}

export const Route = createFileRoute("/api/pendanaan-sync")({
  server: {
    handlers: {
      GET: ({ request }) => handlePendanaanGet(request),
      POST: ({ request }) => handlePendanaanPost(request),
    },
  },
});
