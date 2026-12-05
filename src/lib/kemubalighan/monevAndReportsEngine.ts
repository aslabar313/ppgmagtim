// ============================================================================
// MODUL KEMUBALIGHAN PPG MAGTIM — MONEV (MT & MS), LIVE DASHBOARD & 10 REPORTS
// ============================================================================

import { getJakartaTodayIso } from "../jamaah/ageAndPeriod";
import {
  formatDateDDMMYYYY,
  formatDesaDisplayName,
  formatKelompokDisplayName,
} from "../jamaah/displayFormat";
import { getJamaahStore } from "../jamaah/jamaahService";
import {
  addMonthsExactIso,
  appendHistory,
  canViewKelompokKemubalighan,
  computeEffectiveMtStatus,
  emitKemubalighanNotification,
  isMtApplicationWindowOpen,
} from "./kemubalighanService";
import type {
  EvaluationStatus,
  KemubalighanActorContext,
  KemubalighanEvaluationRecord,
  KemubalighanFilter,
  KemubalighanMonevKategori,
  KemubalighanMonevPeriod,
  KemubalighanStore,
  MsAssignmentRecord,
  MtApplicationRecord,
  MtAssignmentRecord,
} from "./types";

export interface MonevIndicatorDefinition {
  key: string;
  label: string;
  description: string;
}

export const MT_MONEV_INDICATORS: MonevIndicatorDefinition[] = [
  {
    key: "kedisiplinan_tugas",
    label: "Kedisiplinan & Kehadiran Tugas",
    description: "Kehadiran tepat waktu dalam jadwal KBM dan amanah tugasan MT.",
  },
  {
    key: "pelaksanaan_program",
    label: "Pelaksanaan Program Mengajar",
    description: "Kesesuaian pelaksanaan program pembinaan TPQ/Remaja/Jamaah di kelompok.",
  },
  {
    key: "aktivitas_kbm_jamaah",
    label: "Aktivitas KBM & Pendekatan Jamaah",
    description: "Keaktifan membina generus dan melakukan silaturahmi / pembinaan rumah tangga.",
  },
  {
    key: "ketercapaian_target",
    label: "Ketercapaian Target Kurikulum PPG",
    description: "Kemajuan pencapaian target bacaan, hafalan, makna, dan akhlaq generus.",
  },
  {
    key: "kepatuhan_adab",
    label: "Akhlak, Adab & Keteladanan",
    description: "Sikap keseharian, komunikasi santun, dan keteladanan di lingkungan kelompok.",
  },
  {
    key: "komunikasi_pengurus_wali",
    label: "Komunikasi Pengurus & Wali Santri",
    description: "Koordinasi rutin dengan imam/pengurus kelompok, guru setempat, dan wali.",
  },
  {
    key: "administrasi_catatan_kbm",
    label: "Tertib Administrasi & Laporan",
    description: "Kelengkapan presensi, jurnal mengajar, dan catatan perkembangan generus.",
  },
  {
    key: "kendala_mitigasi",
    label: "Penanganan Kendala Lapangan",
    description: "Respons dan inisiatif dalam mengatasi hambatan pembelajaran atau kehadiran.",
  },
];

export const MS_MONEV_INDICATORS: MonevIndicatorDefinition[] = [
  {
    key: "keaktifan_mengajar",
    label: "Keaktifan Mengajar Generus",
    description: "Keaktifan mengisi jadwal pengajian kelas sesuai amanah mubaligh setempat.",
  },
  {
    key: "keterlibatan_pembinaan",
    label: "Keterlibatan Pembinaan Kelompok/Desa",
    description: "Partisipasi aktif dalam kegiatan pembinaan keagamaan kelompok dan desa.",
  },
  {
    key: "konsistensi_kehadiran",
    label: "Konsistensi Kehadiran",
    description: "Keajekan memenuhi jadwal pembinaan tanpa kekosongan berulang.",
  },
  {
    key: "kualitas_penyampaian",
    label: "Kualitas Penyampaian Materi",
    description: "Kejelasan metode pengajaran Al-Quran, Al-Hadits, dan akhlak sesuai usia generus.",
  },
  {
    key: "sinergi_mt_pengurus",
    label: "Sinergi dengan MT & Pengurus",
    description: "Kolaborasi harmonis bersama MT (jika ada), pembina, dan pengurus setempat.",
  },
  {
    key: "keseimbangan_peran",
    label: "Keseimbangan Peran & Tanggung Jawab",
    description: "Kemampuan menjaga komitmen amanah MS berdampingan dengan aktivitas pribadi/studi/kerja.",
  },
  {
    key: "pengembangan_diri",
    label: "Pengembangan Ilmu & Kapasitas",
    description: "Partisipasi dalam musyawarah keilmuan, upgrading guru, atau pembinaan berkala.",
  },
  {
    key: "evaluasi_generus",
    label: "Pemantauan Perkembangan Generus",
    description: "Kepedulian terhadap perkembangan hafalan, ibadah, dan keaktifan generus binaan.",
  },
];

export function getIndicatorsForKategori(
  kategori: KemubalighanMonevKategori
): MonevIndicatorDefinition[] {
  return kategori === "MT" ? MT_MONEV_INDICATORS : MS_MONEV_INDICATORS;
}

export function computeSkorAkhirFromIndicators(
  kategori: KemubalighanMonevKategori,
  scores: Record<string, number>
): number {
  const defs = getIndicatorsForKategori(kategori);
  if (defs.length === 0) return 0;
  let sum = 0;
  let count = 0;
  for (const d of defs) {
    const raw = Number(scores[d.key] ?? 0);
    if (!Number.isFinite(raw) || raw < 1 || raw > 5) {
      throw new Error(
        `INVALID_INDICATOR_SCORE: Indikator "${d.label}" wajib bernilai 1 sampai 5.`
      );
    }
    sum += raw;
    count += 1;
  }
  const avg = sum / count; // 1..5
  return Math.round((avg / 5) * 100);
}

// ============================================================================
// MONEV PERIOD & EVALUATION MUTATORS
// ============================================================================

export function upsertKemubalighanMonevPeriodInStore(
  store: KemubalighanStore,
  actor: KemubalighanActorContext,
  input: {
    id?: string;
    bulan: number;
    tahun: number;
    namaPeriode?: string;
    tanggalMulai: string;
    tanggalSelesai: string;
    status?: "AKTIF" | "DITUTUP";
  }
): KemubalighanMonevPeriod {
  if (!actor.isSuperAdmin && !actor.isAdminDaerah) {
    throw new Error(
      "FORBIDDEN_MONEV_PERIOD: Hanya Super Admin atau Admin Daerah yang dapat mengelola periode MONEV Kemubalighan."
    );
  }
  if (!Number.isInteger(input.bulan) || input.bulan < 1 || input.bulan > 12) {
    throw new Error("INVALID_MONTH: Bulan periode harus 1..12.");
  }
  if (!Number.isInteger(input.tahun) || input.tahun < 2020 || input.tahun > 2100) {
    throw new Error("INVALID_YEAR: Tahun periode tidak valid.");
  }
  if (input.tanggalSelesai < input.tanggalMulai) {
    throw new Error("INVALID_DATE_RANGE: Tanggal selesai harus >= tanggal mulai.");
  }

  const kodePeriode = `KM-${input.tahun}-${String(input.bulan).padStart(2, "0")}`;
  const existing = store.monevPeriods.find(
    (p) => (input.id && p.id === input.id) || p.kodePeriode === kodePeriode
  );
  const ts = new Date().toISOString();

  if (existing) {
    const updated: KemubalighanMonevPeriod = {
      ...existing,
      namaPeriode: input.namaPeriode?.trim() || existing.namaPeriode,
      tanggalMulai: input.tanggalMulai,
      tanggalSelesai: input.tanggalSelesai,
      status: input.status || existing.status,
      updatedBy: actor.username,
      updatedAt: ts,
    };
    store.monevPeriods = store.monevPeriods.map((p) =>
      p.id === existing.id ? updated : p
    );
    return updated;
  }

  const MONTH_NAMES = [
    "Januari",
    "Februari",
    "Maret",
    "April",
    "Mei",
    "Juni",
    "Juli",
    "Agustus",
    "September",
    "Oktober",
    "November",
    "Desember",
  ];
  const created: KemubalighanMonevPeriod = {
    id: `kper-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    kodePeriode,
    namaPeriode:
      input.namaPeriode?.trim() ||
      `MONEV Kemubalighan ${MONTH_NAMES[input.bulan - 1]} ${input.tahun}`,
    bulan: input.bulan,
    tahun: input.tahun,
    tanggalMulai: input.tanggalMulai,
    tanggalSelesai: input.tanggalSelesai,
    status: input.status || "AKTIF",
    createdBy: actor.username,
    updatedBy: actor.username,
    createdAt: ts,
    updatedAt: ts,
  };
  store.monevPeriods = [created, ...store.monevPeriods];

  emitKemubalighanNotification(store, {
    idempotencyKey: `notif-monev-period-${kodePeriode}`,
    eventType: "MONEV_PERIOD_STARTED",
    targetRoles: ["Admin Daerah", "Admin Desa", "Admin Kelompok"],
    title: `Periode ${created.namaPeriode} Dibuka`,
    message: `Pengisian MONEV MT dan MS periode ${created.namaPeriode} telah dibuka (${formatDateDDMMYYYY(created.tanggalMulai)} s/d ${formatDateDDMMYYYY(created.tanggalSelesai)}).`,
    entityId: created.id,
  });

  return created;
}

export function recordKemubalighanEvaluationInStore(
  store: KemubalighanStore,
  actor: KemubalighanActorContext,
  input: {
    id?: string;
    idempotencyKey?: string;
    periodeId: string;
    kategori: KemubalighanMonevKategori;
    assignmentId: string;
    tanggalEvaluasi: string;
    indikatorScores: Record<string, number>;
    kendala?: string;
    tindakLanjut?: string;
    perluPerhatian?: boolean;
    perluTindakLanjut?: boolean;
    statusEvaluasi?: EvaluationStatus;
    lampiranUrls?: string[];
    legacyDailyReportId?: string | null;
  }
): KemubalighanEvaluationRecord {
  if (!actor.canEvaluateMonev) {
    throw new Error("FORBIDDEN_EVALUATE: Peran Anda tidak diizinkan mengisi MONEV Kemubalighan.");
  }

  const period = store.monevPeriods.find((p) => p.id === input.periodeId);
  if (!period) {
    throw new Error("NOT_FOUND_PERIOD: Periode MONEV tidak ditemukan.");
  }
  if (period.status === "DITUTUP" && !actor.isSuperAdmin && !actor.isAdminDaerah) {
    throw new Error("PERIOD_CLOSED: Periode MONEV sudah ditutup.");
  }

  let mubalighId = "";
  let desaId = "";
  let kelompokId = "";

  if (input.kategori === "MT") {
    const mt = store.mtAssignments.find((a) => a.id === input.assignmentId);
    if (!mt) throw new Error("NOT_FOUND_MT_ASSIGNMENT: Penugasan MT tidak ditemukan.");
    mubalighId = mt.mubalighId;
    desaId = mt.desaId;
    kelompokId = mt.kelompokId;
  } else {
    const ms = store.msAssignments.find((a) => a.id === input.assignmentId);
    if (!ms) throw new Error("NOT_FOUND_MS_ASSIGNMENT: Penugasan MS tidak ditemukan.");
    mubalighId = ms.mubalighId;
    desaId = ms.desaMengajarId;
    kelompokId = ms.kelompokMengajarId;
  }

  if (!canViewKelompokKemubalighan(actor, kelompokId, desaId)) {
    throw new Error("FORBIDDEN_SCOPE: Anda hanya dapat menilai mubaligh pada wilayah wewenang Anda.");
  }

  const skorAkhir = computeSkorAkhirFromIndicators(input.kategori, input.indikatorScores);
  const perluTindakLanjut = Boolean(input.perluTindakLanjut || skorAkhir < 65);
  const perluPerhatian = Boolean(input.perluPerhatian || perluTindakLanjut || skorAkhir < 75);
  const statusEvaluasi: EvaluationStatus =
    input.statusEvaluasi ||
    (perluTindakLanjut ? "PERLU_TINDAK_LANJUT" : "SELESAI");

  const idemKey =
    input.idempotencyKey?.trim() ||
    `eval-${input.periodeId}-${input.kategori}-${input.assignmentId}`;
  const existing = store.evaluations.find(
    (e) =>
      (input.id && e.id === input.id) ||
      e.idempotencyKey === idemKey ||
      (e.periodeId === input.periodeId &&
        e.kategori === input.kategori &&
        e.assignmentId === input.assignmentId)
  );
  const ts = new Date().toISOString();

  if (existing) {
    const updated: KemubalighanEvaluationRecord = {
      ...existing,
      tanggalEvaluasi: input.tanggalEvaluasi,
      indikatorScores: { ...input.indikatorScores },
      skorAkhir,
      kendala: (input.kendala || "").trim(),
      tindakLanjut: (input.tindakLanjut || "").trim(),
      perluPerhatian,
      perluTindakLanjut,
      statusEvaluasi,
      lampiranUrls: input.lampiranUrls || existing.lampiranUrls,
      legacyDailyReportId: input.legacyDailyReportId ?? existing.legacyDailyReportId,
      evaluatorUsername: actor.username,
      evaluatorRole: actor.role,
      updatedAt: ts,
    };
    store.evaluations = store.evaluations.map((e) =>
      e.id === existing.id ? updated : e
    );
    appendHistory(store, actor, {
      entityType: "EVALUATION",
      entityId: updated.id,
      mubalighId,
      desaId,
      kelompokId,
      actionType: `UPDATE_MONEV_${input.kategori}`,
      reason: `Pembaruan evaluasi ${input.kategori} periode ${period.namaPeriode} (skor ${skorAkhir})`,
      beforeSnapshot: existing,
      afterSnapshot: updated,
    });
    return updated;
  }

  const created: KemubalighanEvaluationRecord = {
    id: `keval-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    idempotencyKey: idemKey,
    periodeId: input.periodeId,
    kategori: input.kategori,
    mubalighId,
    assignmentId: input.assignmentId,
    desaId,
    kelompokId,
    tanggalEvaluasi: input.tanggalEvaluasi,
    indikatorScores: { ...input.indikatorScores },
    skorAkhir,
    kendala: (input.kendala || "").trim(),
    tindakLanjut: (input.tindakLanjut || "").trim(),
    perluPerhatian,
    perluTindakLanjut,
    statusEvaluasi,
    lampiranUrls: input.lampiranUrls || [],
    legacyDailyReportId: input.legacyDailyReportId ?? null,
    evaluatorUsername: actor.username,
    evaluatorRole: actor.role,
    createdAt: ts,
    updatedAt: ts,
  };
  store.evaluations = [created, ...store.evaluations];

  appendHistory(store, actor, {
    entityType: "EVALUATION",
    entityId: created.id,
    mubalighId,
    desaId,
    kelompokId,
    actionType: `CREATE_MONEV_${input.kategori}`,
    reason: `Evaluasi ${input.kategori} periode ${period.namaPeriode} (skor ${skorAkhir})`,
    afterSnapshot: created,
  });

  if (perluTindakLanjut || perluPerhatian) {
    const profile = store.profiles.find((p) => p.id === mubalighId);
    emitKemubalighanNotification(store, {
      idempotencyKey: `notif-eval-followup-${created.id}`,
      eventType: "MONEV_FOLLOW_UP_REQUIRED",
      targetRoles: ["Admin Daerah", "Admin Desa", "Admin Kelompok"],
      desaId,
      kelompokId,
      title: `MONEV ${input.kategori} Perlu Tindak Lanjut`,
      message: `${profile?.namaLengkap || mubalighId} memperoleh skor ${skorAkhir} (${statusEvaluasi}). Kendala: ${created.kendala || "-"}`,
      entityId: created.id,
    });
  }

  return created;
}

// ============================================================================
// LIVE FILTERED SNAPSHOT & DASHBOARD METRICS (ZERO DUMMY NUMBERS)
// ============================================================================

export interface KemubalighanDashboardStats {
  totalMubalighUnik: number;
  totalDualRoleMtMs: number;
  totalMtAktif: number;
  mtMendekatiPurna: number;
  mtMenungguPengganti: number;
  mtSudahPurna: number;
  totalMsAktif: number;
  jumlahPermohonanTotal: number;
  permohonanMenungguDaerah: number;
  permohonanMenungguPenempatan: number;
  permohonanTerpenuhi: number;
  kelompokSudahMengajukanCount: number;
  kelompokBelumMengajukanSaatTerbukaCount: number;
  kelompokTerbukaIds: string[];
  kelompokBelumMengajukanIds: string[];
  activePeriodId: string | null;
  activePeriodName: string;
  mtTargetEvaluasiCount: number;
  mtSudahDievaluasiCount: number;
  mtPersenEvaluasi: number;
  mtRataSkor: number;
  msTargetEvaluasiCount: number;
  msSudahDievaluasiCount: number;
  msPersenEvaluasi: number;
  msRataSkor: number;
  combinedTargetCount: number;
  combinedEvaluatedCount: number;
  combinedPersenEvaluasi: number;
  perluPerhatianCount: number;
  perluTindakLanjutCount: number;
  trendDeltaPersen: number | null;
}

export interface KemubalighanFilteredSnapshot {
  mtAssignments: MtAssignmentRecord[];
  msAssignments: MsAssignmentRecord[];
  applications: MtApplicationRecord[];
  evaluations: KemubalighanEvaluationRecord[];
  stats: KemubalighanDashboardStats;
}

export function getKemubalighanDashboardStats(
  store: KemubalighanStore,
  actor: KemubalighanActorContext,
  filter: KemubalighanFilter = {},
  todayIso: string = getJakartaTodayIso()
): KemubalighanFilteredSnapshot {
  const jamaahStore = getJamaahStore();
  const q = (filter.search || "").trim().toLowerCase();
  const profileMap = new Map(store.profiles.map((p) => [p.id, p]));
  const desaMap = new Map(jamaahStore.desas.map((d) => [d.id, d.nama]));
  const klpMap = new Map(jamaahStore.kelompoks.map((k) => [k.id, k.namaKelompok]));

  const matchesGeoSearch = (
    mubalighId?: string | null,
    desaId?: string | null,
    kelompokId?: string | null,
    extraText = ""
  ): boolean => {
    if (!canViewKelompokKemubalighan(actor, kelompokId, desaId)) return false;
    if (filter.desaId && desaId !== filter.desaId) return false;
    if (filter.kelompokId && kelompokId !== filter.kelompokId) return false;
    if (!q) return true;
    const prof = mubalighId ? profileMap.get(mubalighId) : undefined;
    const hay = [
      prof?.namaLengkap,
      prof?.asalPondok,
      prof?.asalDaerah,
      prof?.kodeMubaligh,
      desaId ? desaMap.get(desaId) : "",
      kelompokId ? klpMap.get(kelompokId) : "",
      extraText,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  };

  const mtAssignments = store.mtAssignments.filter((a) =>
    matchesGeoSearch(a.mubalighId, a.desaId, a.kelompokId, a.kodePenugasan)
  );
  const msAssignments = store.msAssignments.filter((a) =>
    matchesGeoSearch(a.mubalighId, a.desaMengajarId, a.kelompokMengajarId, a.catatan)
  );
  const applications = store.applications.filter((app) =>
    matchesGeoSearch(null, app.desaId, app.kelompokId, `${app.nomorPermohonan} ${app.alasanPermohonan}`)
  );

  // Determine target evaluation period
  const sortedPeriods = [...store.monevPeriods].sort((a, b) =>
    b.kodePeriode.localeCompare(a.kodePeriode)
  );
  const selectedPeriod =
    (filter.periodeId ? sortedPeriods.find((p) => p.id === filter.periodeId) : undefined) ||
    sortedPeriods.find((p) => p.status === "AKTIF") ||
    sortedPeriods[0] ||
    null;

  const evaluations = store.evaluations.filter((e) => {
    if (!matchesGeoSearch(e.mubalighId, e.desaId, e.kelompokId, `${e.kendala} ${e.tindakLanjut}`)) {
      return false;
    }
    if (filter.periodeId && e.periodeId !== filter.periodeId) return false;
    if (filter.kategori && filter.kategori !== "ALL" && e.kategori !== filter.kategori) {
      return false;
    }
    if (
      filter.statusEvaluasi &&
      filter.statusEvaluasi !== "ALL" &&
      e.statusEvaluasi !== filter.statusEvaluasi
    ) {
      return false;
    }
    return true;
  });

  // Status breakdowns on MT (using effective computed status)
  const activeMtStatuses = mtAssignments.map((a) => ({
    a,
    eff: computeEffectiveMtStatus(a, store, todayIso),
  }));

  const activeMtRows = activeMtStatuses.filter(
    ({ eff }) =>
      eff === "AKTIF" ||
      eff === "MENDEKATI_PURNA" ||
      eff === "MENUNGGU_PENGGANTI" ||
      eff === "DALAM_PROSES_PURNA"
  );
  const mtMendekatiPurna = activeMtStatuses.filter(
    ({ eff }) => eff === "MENDEKATI_PURNA"
  ).length;
  const mtMenungguPengganti = activeMtStatuses.filter(
    ({ eff }) => eff === "MENUNGGU_PENGGANTI" || eff === "DALAM_PROSES_PURNA"
  ).length;
  const mtSudahPurna = activeMtStatuses.filter(({ eff }) => eff === "PURNA").length;

  const activeMsRows = msAssignments.filter((a) => a.status === "AKTIF");

  // Unique people visible + dual MT+MS check
  const activeMtPeople = new Set(activeMtRows.map(({ a }) => a.mubalighId));
  const activeMsPeople = new Set(activeMsRows.map((a) => a.mubalighId));
  const allVisiblePeople = new Set([
    ...mtAssignments.map((a) => a.mubalighId),
    ...msAssignments.map((a) => a.mubalighId),
  ]);
  const dualPeopleCount = [...activeMtPeople].filter((id) => activeMsPeople.has(id)).length;

  // Open window kelompok tracking
  const openKelompokSet = new Set<string>();
  for (const { a } of activeMtRows) {
    if (isMtApplicationWindowOpen(a, store, todayIso).open) {
      openKelompokSet.add(a.kelompokId);
    }
  }
  const activeRequestStatuses = new Set([
    "DIAJUKAN",
    "DALAM_PEMERIKSAAN",
    "PERLU_REVISI",
    "DISETUJUI",
    "MENUNGGU_PENEMPATAN",
    "SEBAGIAN_TERPENUHI",
  ]);
  const kelompokWithActiveReq = new Set(
    applications
      .filter((app) => activeRequestStatuses.has(app.status))
      .map((app) => app.kelompokId)
  );
  const kelompokTerbukaIds = [...openKelompokSet];
  const kelompokBelumMengajukanIds = kelompokTerbukaIds.filter(
    (kId) => !kelompokWithActiveReq.has(kId)
  );

  // Period MONEV completion stats
  const periodEvals = selectedPeriod
    ? evaluations.filter((e) => e.periodeId === selectedPeriod.id)
    : evaluations;
  const mtPeriodEvals = periodEvals.filter((e) => e.kategori === "MT");
  const msPeriodEvals = periodEvals.filter((e) => e.kategori === "MS");

  const mtTargetEvaluasiCount = activeMtRows.length;
  const mtEvaluatedAssignIds = new Set(mtPeriodEvals.map((e) => e.assignmentId));
  const mtSudahDievaluasiCount = activeMtRows.filter(({ a }) =>
    mtEvaluatedAssignIds.has(a.id)
  ).length;
  const mtPersenEvaluasi =
    mtTargetEvaluasiCount > 0
      ? Math.round((mtSudahDievaluasiCount / mtTargetEvaluasiCount) * 100)
      : 0;
  const mtRataSkor =
    mtPeriodEvals.length > 0
      ? Math.round(
          mtPeriodEvals.reduce((s, e) => s + e.skorAkhir, 0) / mtPeriodEvals.length
        )
      : 0;

  const msTargetEvaluasiCount = activeMsRows.length;
  const msEvaluatedAssignIds = new Set(msPeriodEvals.map((e) => e.assignmentId));
  const msSudahDievaluasiCount = activeMsRows.filter((a) =>
    msEvaluatedAssignIds.has(a.id)
  ).length;
  const msPersenEvaluasi =
    msTargetEvaluasiCount > 0
      ? Math.round((msSudahDievaluasiCount / msTargetEvaluasiCount) * 100)
      : 0;
  const msRataSkor =
    msPeriodEvals.length > 0
      ? Math.round(
          msPeriodEvals.reduce((s, e) => s + e.skorAkhir, 0) / msPeriodEvals.length
        )
      : 0;

  const combinedTargetCount = mtTargetEvaluasiCount + msTargetEvaluasiCount;
  const combinedEvaluatedCount = mtSudahDievaluasiCount + msSudahDievaluasiCount;
  const combinedPersenEvaluasi =
    combinedTargetCount > 0
      ? Math.round((combinedEvaluatedCount / combinedTargetCount) * 100)
      : 0;

  // Trend delta vs previous period
  let trendDeltaPersen: number | null = null;
  if (selectedPeriod) {
    const selIdx = sortedPeriods.findIndex((p) => p.id === selectedPeriod.id);
    const prevPeriod = selIdx >= 0 ? sortedPeriods[selIdx + 1] : undefined;
    if (prevPeriod && combinedTargetCount > 0) {
      const prevEvals = store.evaluations.filter(
        (e) =>
          e.periodeId === prevPeriod.id &&
          matchesGeoSearch(e.mubalighId, e.desaId, e.kelompokId)
      );
      const prevPct = Math.round(
        (new Set(prevEvals.map((e) => e.assignmentId)).size / combinedTargetCount) * 100
      );
      trendDeltaPersen = combinedPersenEvaluasi - prevPct;
    }
  }

  return {
    mtAssignments,
    msAssignments,
    applications,
    evaluations,
    stats: {
      totalMubalighUnik: allVisiblePeople.size,
      totalDualRoleMtMs: dualPeopleCount,
      totalMtAktif: activeMtRows.length,
      mtMendekatiPurna,
      mtMenungguPengganti,
      mtSudahPurna,
      totalMsAktif: activeMsRows.length,
      jumlahPermohonanTotal: applications.length,
      permohonanMenungguDaerah: applications.filter((a) =>
        ["DIAJUKAN", "DALAM_PEMERIKSAAN", "PERLU_REVISI"].includes(a.status)
      ).length,
      permohonanMenungguPenempatan: applications.filter((a) =>
        ["DISETUJUI", "MENUNGGU_PENEMPATAN", "SEBAGIAN_TERPENUHI"].includes(a.status)
      ).length,
      permohonanTerpenuhi: applications.filter((a) => a.status === "TERPENUHI").length,
      kelompokSudahMengajukanCount: kelompokWithActiveReq.size,
      kelompokBelumMengajukanSaatTerbukaCount: kelompokBelumMengajukanIds.length,
      kelompokTerbukaIds,
      kelompokBelumMengajukanIds,
      activePeriodId: selectedPeriod?.id || null,
      activePeriodName: selectedPeriod?.namaPeriode || "Belum ada periode MONEV",
      mtTargetEvaluasiCount,
      mtSudahDievaluasiCount,
      mtPersenEvaluasi,
      mtRataSkor,
      msTargetEvaluasiCount,
      msSudahDievaluasiCount,
      msPersenEvaluasi,
      msRataSkor,
      combinedTargetCount,
      combinedEvaluatedCount,
      combinedPersenEvaluasi,
      perluPerhatianCount: periodEvals.filter((e) => e.perluPerhatian).length,
      perluTindakLanjutCount: periodEvals.filter(
        (e) => e.perluTindakLanjut || e.statusEvaluasi === "PERLU_TINDAK_LANJUT"
      ).length,
      trendDeltaPersen,
    },
  };
}

// ============================================================================
// 10 STANDARDIZED KEMUBALIGHAN REPORTS
// ============================================================================

export type KemubalighanReportType =
  | "KESELURUHAN"
  | "DATABASE_MT"
  | "DATABASE_MS"
  | "PERMOHONAN_MT"
  | "PENEMPATAN_MT"
  | "MASA_TUGAS_PURNA"
  | "MONEV_MT"
  | "MONEV_MS"
  | "EVALUASI_GABUNGAN"
  | "TINDAK_LANJUT";

export interface KemubalighanReportTable {
  reportType: KemubalighanReportType;
  title: string;
  subtitle: string;
  headers: string[];
  rows: (string | number)[][];
}

export const KEMUBALIGHAN_REPORT_OPTIONS: Array<{
  type: KemubalighanReportType;
  label: string;
}> = [
  { type: "KESELURUHAN", label: "1. Laporan Keseluruhan Kemubalighan" },
  { type: "DATABASE_MT", label: "2. Laporan Database MT" },
  { type: "DATABASE_MS", label: "3. Laporan Database MS" },
  { type: "PERMOHONAN_MT", label: "4. Laporan Permohonan MT" },
  { type: "PENEMPATAN_MT", label: "5. Laporan Penempatan MT" },
  { type: "MASA_TUGAS_PURNA", label: "6. Laporan Masa Tugas & Purna (18 Bulan)" },
  { type: "MONEV_MT", label: "7. Laporan MONEV MT" },
  { type: "MONEV_MS", label: "8. Laporan MONEV MS" },
  { type: "EVALUASI_GABUNGAN", label: "9. Laporan Evaluasi Gabungan MT + MS" },
  { type: "TINDAK_LANJUT", label: "10. Laporan Tindak Lanjut Kemubalighan" },
];

export function buildKemubalighanReportTable(
  store: KemubalighanStore,
  actor: KemubalighanActorContext,
  reportType: KemubalighanReportType,
  filter: KemubalighanFilter = {},
  todayIso: string = getJakartaTodayIso()
): KemubalighanReportTable {
  const snap = getKemubalighanDashboardStats(store, actor, filter, todayIso);
  const jamaahStore = getJamaahStore();
  const profileMap = new Map(store.profiles.map((p) => [p.id, p]));
  const periodMap = new Map(store.monevPeriods.map((p) => [p.id, p]));
  const desaName = (id?: string | null) =>
    formatDesaDisplayName(
      jamaahStore.desas.find((d) => d.id === id)?.nama || id || "-"
    ) || "-";
  const klpName = (id?: string | null) =>
    formatKelompokDisplayName(
      jamaahStore.kelompoks.find((k) => k.id === id)?.namaKelompok || id || "-"
    ) || "-";

  const opt = KEMUBALIGHAN_REPORT_OPTIONS.find((o) => o.type === reportType);
  const title = opt ? opt.label.replace(/^\d+\.\s*/, "") : reportType;
  const subtitle = `Periode: ${snap.stats.activePeriodName} | Cetak: ${formatDateDDMMYYYY(todayIso)}`;

  switch (reportType) {
    case "KESELURUHAN": {
      return {
        reportType,
        title,
        subtitle,
        headers: ["Kategori Indikator", "Nilai / Jumlah", "Keterangan"],
        rows: [
          ["Total Mubaligh Unik Terdaftar", snap.stats.totalMubalighUnik, "Identitas unik tanpa duplikasi"],
          ["Peran Ganda Aktif (MT + MS)", snap.stats.totalDualRoleMtMs, "Tetap aktif pada kedua penugasan"],
          ["Total MT Aktif", snap.stats.totalMtAktif, "Durasi standar 18 bulan"],
          ["MT Mendekati Purna (H-3 Bulan)", snap.stats.mtMendekatiPurna, "Jendela permohonan kelompok terbuka"],
          ["MT Menunggu Pengganti (>= Estimasi Purna)", snap.stats.mtMenungguPengganti, "Terbuka hingga penempatan terpenuhi"],
          ["MT Purna Terverifikasi", snap.stats.mtSudahPurna, "Memiliki tanggal purna aktual"],
          ["Total MS Aktif", snap.stats.totalMsAktif, "Terintegrasi Database Generus"],
          ["Total Permohonan MT", snap.stats.jumlahPermohonanTotal, `Menunggu Daerah: ${snap.stats.permohonanMenungguDaerah}`],
          ["Menunggu Penempatan Daerah", snap.stats.permohonanMenungguPenempatan, `Terpenuhi: ${snap.stats.permohonanTerpenuhi}`],
          ["Capaian MONEV MT", `${snap.stats.mtSudahDievaluasiCount}/${snap.stats.mtTargetEvaluasiCount} (${snap.stats.mtPersenEvaluasi}%)`, `Rata-rata skor: ${snap.stats.mtRataSkor}`],
          ["Capaian MONEV MS", `${snap.stats.msSudahDievaluasiCount}/${snap.stats.msTargetEvaluasiCount} (${snap.stats.msPersenEvaluasi}%)`, `Rata-rata skor: ${snap.stats.msRataSkor}`],
          ["Kasus Perlu Tindak Lanjut", snap.stats.perluTindakLanjutCount, "Membutuhkan perhatian/pembinaan"],
        ],
      };
    }

    case "DATABASE_MT": {
      return {
        reportType,
        title,
        subtitle,
        headers: [
          "No",
          "Kode MT",
          "Nama Lengkap",
          "Asal Daerah",
          "Asal Pondok",
          "No. WhatsApp",
          "Desa Tugas",
          "Kelompok Tugas",
          "Mulai Tugas",
          "Durasi",
          "Estimasi Purna",
          "Purna Aktual",
          "Status",
        ],
        rows: snap.mtAssignments.map((a, idx) => {
          const p = profileMap.get(a.mubalighId);
          return [
            idx + 1,
            a.kodePenugasan,
            p?.namaLengkap || "-",
            p?.asalDaerah || "-",
            p?.asalPondok || "-",
            p?.whatsapp || "-",
            desaName(a.desaId),
            klpName(a.kelompokId),
            formatDateDDMMYYYY(a.tanggalMulai),
            `${a.durasiBulan} bln`,
            formatDateDDMMYYYY(a.estimasiPurna),
            a.tanggalPurnaAktual ? formatDateDDMMYYYY(a.tanggalPurnaAktual) : "-",
            computeEffectiveMtStatus(a, store, todayIso),
          ];
        }),
      };
    }

    case "DATABASE_MS": {
      return {
        reportType,
        title,
        subtitle,
        headers: [
          "No",
          "Kode Mubaligh",
          "Nama Lengkap",
          "ID Generus",
          "Desa Asal",
          "Kelompok Asal",
          "Desa Mengajar",
          "Kelompok Mengajar",
          "Tahun Selesai Pondok",
          "Tahun Mulai MS",
          "Status MS",
        ],
        rows: snap.msAssignments.map((a, idx) => {
          const p = profileMap.get(a.mubalighId);
          return [
            idx + 1,
            p?.kodeMubaligh || "-",
            p?.namaLengkap || "-",
            a.generusId || p?.generusId || "-",
            desaName(a.desaAsalId),
            klpName(a.kelompokAsalId),
            desaName(a.desaMengajarId),
            klpName(a.kelompokMengajarId),
            a.tahunSelesaiPondok ?? "-",
            a.tahunMulaiMs,
            a.status,
          ];
        }),
      };
    }

    case "PERMOHONAN_MT": {
      return {
        reportType,
        title,
        subtitle,
        headers: [
          "No",
          "Nomor Permohonan",
          "Tanggal Pengajuan",
          "Desa",
          "Kelompok",
          "Jumlah Kebutuhan",
          "Alasan Permohonan",
          "Status Permohonan",
          "Catatan Daerah",
        ],
        rows: snap.applications.map((app, idx) => [
          idx + 1,
          app.nomorPermohonan,
          formatDateDDMMYYYY(app.tanggalPengajuan),
          desaName(app.desaId),
          klpName(app.kelompokId),
          app.jumlahKebutuhan,
          app.alasanPermohonan,
          app.status,
          app.catatanAdminDaerah || "-",
        ]),
      };
    }

    case "PENEMPATAN_MT": {
      const rows: (string | number)[][] = [];
      let no = 1;
      for (const app of snap.applications) {
        for (const need of app.needs) {
          const calon = need.calonMubalighId
            ? profileMap.get(need.calonMubalighId)?.namaLengkap
            : "-";
          const placedMt = need.assignedMtId
            ? store.mtAssignments.find((m) => m.id === need.assignedMtId)
            : undefined;
          rows.push([
            no++,
            app.nomorPermohonan,
            klpName(app.kelompokId),
            `Kebutuhan #${need.urutan}`,
            need.kriteria,
            need.status,
            calon || "-",
            placedMt ? placedMt.kodePenugasan : "-",
            placedMt ? formatDateDDMMYYYY(placedMt.tanggalMulai) : "-",
          ]);
        }
      }
      return {
        reportType,
        title,
        subtitle,
        headers: [
          "No",
          "Nomor Permohonan",
          "Kelompok",
          "Kebutuhan",
          "Kriteria",
          "Status Kebutuhan",
          "Calon MT",
          "Kode Penempatan MT",
          "Tanggal Mulai Tugas",
        ],
        rows,
      };
    }

    case "MASA_TUGAS_PURNA": {
      return {
        reportType,
        title,
        subtitle,
        headers: [
          "No",
          "Nama MT",
          "Desa / Kelompok",
          "Mulai Tugas",
          "Estimasi Purna (18 Bln)",
          "Jendela Permohonan Dibuka",
          "Status Jendela Kelompok",
          "Purna Aktual",
          "Status Efektif",
        ],
        rows: snap.mtAssignments.map((a, idx) => {
          const p = profileMap.get(a.mubalighId);
          const win = isMtApplicationWindowOpen(a, store, todayIso);
          return [
            idx + 1,
            p?.namaLengkap || a.kodePenugasan,
            `${desaName(a.desaId)} / ${klpName(a.kelompokId)}`,
            formatDateDDMMYYYY(a.tanggalMulai),
            formatDateDDMMYYYY(a.estimasiPurna),
            formatDateDDMMYYYY(
              addMonthsExactIso(
                a.estimasiPurna,
                -(store.config.requestWindowBeforeMonths || 3)
              )
            ),
            win.open ? "TERBUKA" : "BELUM DIBUKA",
            a.tanggalPurnaAktual ? formatDateDDMMYYYY(a.tanggalPurnaAktual) : "-",
            computeEffectiveMtStatus(a, store, todayIso),
          ];
        }),
      };
    }

    case "MONEV_MT":
    case "MONEV_MS": {
      const targetKat: KemubalighanMonevKategori =
        reportType === "MONEV_MT" ? "MT" : "MS";
      const rows = snap.evaluations
        .filter((e) => e.kategori === targetKat)
        .map((e, idx) => {
          const p = profileMap.get(e.mubalighId);
          const per = periodMap.get(e.periodeId);
          return [
            idx + 1,
            per?.namaPeriode || e.periodeId,
            formatDateDDMMYYYY(e.tanggalEvaluasi),
            p?.namaLengkap || "-",
            desaName(e.desaId),
            klpName(e.kelompokId),
            e.skorAkhir,
            e.statusEvaluasi,
            e.kendala || "-",
            e.tindakLanjut || "-",
          ];
        });
      return {
        reportType,
        title,
        subtitle,
        headers: [
          "No",
          "Periode",
          "Tanggal Evaluasi",
          "Nama Mubaligh",
          "Desa",
          "Kelompok",
          "Skor (0-100)",
          "Status Evaluasi",
          "Kendala",
          "Tindak Lanjut",
        ],
        rows,
      };
    }

    case "EVALUASI_GABUNGAN": {
      return {
        reportType,
        title,
        subtitle,
        headers: [
          "No",
          "Kategori",
          "Periode",
          "Tanggal",
          "Nama Mubaligh",
          "Desa / Kelompok",
          "Skor",
          "Perlu Perhatian",
          "Status",
        ],
        rows: snap.evaluations.map((e, idx) => {
          const p = profileMap.get(e.mubalighId);
          const per = periodMap.get(e.periodeId);
          return [
            idx + 1,
            e.kategori,
            per?.namaPeriode || e.periodeId,
            formatDateDDMMYYYY(e.tanggalEvaluasi),
            p?.namaLengkap || "-",
            `${desaName(e.desaId)} / ${klpName(e.kelompokId)}`,
            e.skorAkhir,
            e.perluPerhatian ? "YA" : "TIDAK",
            e.statusEvaluasi,
          ];
        }),
      };
    }

    case "TINDAK_LANJUT": {
      const followUps = snap.evaluations.filter(
        (e) => e.perluTindakLanjut || e.statusEvaluasi === "PERLU_TINDAK_LANJUT"
      );
      return {
        reportType,
        title,
        subtitle,
        headers: [
          "No",
          "Kategori",
          "Nama Mubaligh",
          "Kelompok",
          "Tanggal Evaluasi",
          "Skor",
          "Kendala Utama",
          "Rencana Tindak Lanjut",
          "Status",
        ],
        rows: followUps.map((e, idx) => {
          const p = profileMap.get(e.mubalighId);
          return [
            idx + 1,
            e.kategori,
            p?.namaLengkap || "-",
            klpName(e.kelompokId),
            formatDateDDMMYYYY(e.tanggalEvaluasi),
            e.skorAkhir,
            e.kendala || "-",
            e.tindakLanjut || "-",
            e.statusEvaluasi,
          ];
        }),
      };
    }
  }
}
