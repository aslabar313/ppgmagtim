// ============================================================================
// ATTENDANCE INTEGRATION & DASHBOARD ANALYTICS ENGINE
// Consumes existing Presensi & Kegiatan without modifying biometric systems.
// ============================================================================

import { getPresensi, type Presensi } from "../mockData";
import { getAgeCategoryFromAge, calculateDynamicAge, resolvePeriodRange } from "./ageAndPeriod";
import {
  getJamaahStore,
  getScopedJamaah,
  getScopedKelompoks,
  normalizeGroupName,
} from "./jamaahService";
import type {
  ActivityCategory,
  EnrichedAttendanceRecord,
  JamaahActorContext,
  KegiatanRecord,
  ReportFilterState,
} from "./types";

export function classifyJenisPengajian(jenis?: string): ActivityCategory {
  const lower = (jenis || "").toLowerCase();
  if (lower.includes("daerah")) return "Pengajian tingkat daerah";
  if (lower.includes("desa")) return "Pengajian tingkat desa internal";
  if (lower.includes("kelompok") || lower.includes("sambung kelompok")) return "Pengajian kelompok";
  if (lower.includes("khusus") || lower.includes("insidental") || lower.includes("festival") || lower.includes("akbar")) {
    return "Kegiatan khusus atau insidental";
  }
  return "Pengajian rutin";
}

function parseLatenessFromKeterangan(keterangan?: string): { isTerlambat: boolean; menit: number } {
  if (!keterangan) return { isTerlambat: false, menit: 0 };
  const lower = keterangan.toLowerCase();
  if (!lower.includes("terlambat")) return { isTerlambat: false, menit: 0 };
  const match = keterangan.match(/(\d+)\s*menit/i);
  return {
    isTerlambat: true,
    menit: match ? Number(match[1]) : 1,
  };
}

/**
 * Deduplicates attendance rows (same generusId + tanggal + jenisPengajian)
 * and preserves historical kelompok/desa location if recorded on the row.
 */
export function getScopedAttendanceRecords(
  actor: JamaahActorContext,
  filter: ReportFilterState
): EnrichedAttendanceRecord[] {
  const store = getJamaahStore();
  const rawPresensi: Presensi[] = getPresensi();
  const scopedKelompoks = getScopedKelompoks(actor, true);
  const allowedKlpIds = new Set(scopedKelompoks.map((k) => k.id));
  const klpById = new Map(store.kelompoks.map((k) => [k.id, k]));
  const klpByName = new Map(store.kelompoks.map((k) => [k.namaKelompok.toLowerCase(), k]));
  const desaById = new Map(store.desas.map((d) => [d.id, d]));
  const jamaahById = new Map(store.jamaah.map((j) => [j.id, j]));
  const aliasMap = new Map(store.aliases.map((a) => [a.oldId, a.primaryGenerusId]));

  const range = resolvePeriodRange(filter.period);
  const dedupMap = new Map<string, EnrichedAttendanceRecord>();

  for (const row of rawPresensi) {
    const resolvedGenerusId = aliasMap.get(row.generusId) || row.generusId;
    const j = jamaahById.get(resolvedGenerusId);

    // Historical location at time of attendance (fallback to row.namaKelompok -> current group)
    const klpAtTime =
      klpByName.get(normalizeGroupName(row.namaKelompok).toLowerCase()) ||
      (j ? klpById.get(j.kelompokId) : undefined);

    if (!klpAtTime || !allowedKlpIds.has(klpAtTime.id)) continue;

    // Period filter
    if (row.tanggal < range.startDate || row.tanggal > range.endDate) continue;

    const desaAtTime = desaById.get(klpAtTime.desaId);
    const jenisPengajian = row.jenisPengajian || "Pengajian Rutin";
    const kategoriKegiatan = classifyJenisPengajian(jenisPengajian);

    // Filter checks
    if (filter.desaId !== "Semua" && klpAtTime.desaId !== filter.desaId) continue;
    if (filter.kelompokId !== "Semua" && klpAtTime.id !== filter.kelompokId) continue;
    if (filter.jenisKegiatan !== "Semua" && kategoriKegiatan !== filter.jenisKegiatan) continue;
    if (filter.jenisKelamin !== "Semua" && j && j.jenisKelamin !== filter.jenisKelamin) continue;
    if (filter.statusJamaah !== "Semua" && j && j.statusJamaah !== filter.statusJamaah) continue;

    const ageAtDate = j ? calculateDynamicAge(j.tanggalLahir, row.tanggal) : null;
    const katUsia = getAgeCategoryFromAge(ageAtDate);
    if (filter.kategoriUsia !== "Semua" && katUsia !== filter.kategoriUsia) continue;

    const lateness = parseLatenessFromKeterangan(row.keterangan);
    const dedupKey = `${resolvedGenerusId}__${row.tanggal}__${jenisPengajian.toLowerCase()}`;

    // Never double count same person in same activity session on same day
    const existing = dedupMap.get(dedupKey);
    if (!existing || (!existing.isTerlambat && lateness.isTerlambat)) {
      dedupMap.set(dedupKey, {
        id: row.id,
        generusId: resolvedGenerusId,
        namaLengkap: j?.namaLengkap || row.namaLengkap,
        kelompokIdAtTime: klpAtTime.id,
        namaKelompokAtTime: klpAtTime.namaKelompok,
        desaIdAtTime: desaAtTime?.id || "",
        namaDesaAtTime: desaAtTime?.nama || "",
        kategoriUsiaAtRef: katUsia,
        namaKegiatan: jenisPengajian,
        jenisPengajian,
        kategoriKegiatan,
        tanggal: row.tanggal,
        statusKehadiran: row.statusKehadiran,
        isTerlambat: lateness.isTerlambat,
        menitTerlambat: lateness.menit,
        waktuTap: row.waktuTap,
        keterangan: row.keterangan,
      });
    }
  }

  return Array.from(dedupMap.values()).sort((a, b) => b.tanggal.localeCompare(a.tanggal));
}

export interface ActivitySummaryItem {
  key: string;
  namaKegiatan: string;
  jenisKegiatan: ActivityCategory;
  tanggal: string;
  waktu?: string;
  lokasi?: string;
  penyelenggara?: string;
  denominatorCount: number;
  hadirCount: number;
  tidakHadirCount: number;
  terlambatCount: number;
  persentaseKehadiran: number;
}

export interface AttendanceDashboardMetrics {
  hasData: boolean;
  totalCatatan: number;
  totalDenominator: number;
  totalHadir: number;
  totalTidakHadir: number;
  totalIzinSakit: number;
  totalAlfa: number;
  totalTerlambat: number;
  tingkatKehadiranPersen: number;
  daftarHadir: EnrichedAttendanceRecord[];
  daftarTidakHadir: EnrichedAttendanceRecord[];
  daftarTerlambat: EnrichedAttendanceRecord[];
  perJamaah: {
    generusId: string;
    namaLengkap: string;
    namaKelompok: string;
    hadir: number;
    tidakHadir: number;
    terlambat: number;
    totalSesi: number;
    persentase: number;
  }[];
  perKelompok: {
    kelompokId: string;
    namaKelompok: string;
    namaDesa: string;
    hadir: number;
    total: number;
    terlambat: number;
    persentase: number;
  }[];
  perDesa: {
    desaId: string;
    namaDesa: string;
    hadir: number;
    total: number;
    terlambat: number;
    persentase: number;
  }[];
  perKategoriUsia: {
    kategori: string;
    hadir: number;
    total: number;
    persentase: number;
  }[];
  perJenisKegiatan: {
    jenisKegiatan: ActivityCategory;
    hadir: number;
    total: number;
    terlambat: number;
    persentase: number;
  }[];
  trenHarian: { tanggal: string; hadir: number; total: number; persentase: number }[];
  trenMingguan: { minggu: string; hadir: number; total: number; persentase: number }[];
  trenBulanan: { bulan: string; hadir: number; total: number; persentase: number }[];
  ringkasanKegiatan: ActivitySummaryItem[];
}

function getIsoWeekKey(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((dt.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${dt.getUTCFullYear()}-M${String(weekNo).padStart(2, "0")}`;
}

/**
 * Computes accurate denominator for an activity based on targeted participants/scope
 * (never blindly assuming all Daerah jamaah are participants of a single kelompok session).
 */
export function computeActivityDenominator(
  kegiatan: KegiatanRecord | undefined,
  sessionRecords: EnrichedAttendanceRecord[],
  activeJamaahInScope: ReturnType<typeof getScopedJamaah>
): number {
  if (kegiatan?.registeredParticipantIds && kegiatan.registeredParticipantIds.length > 0) {
    return kegiatan.registeredParticipantIds.length;
  }
  if (kegiatan?.kelompokId) {
    const targetCount = activeJamaahInScope.filter(
      (j) => j.isActiveCounted && j.kelompokId === kegiatan.kelompokId
    ).length;
    return Math.max(targetCount, sessionRecords.length);
  }
  if (kegiatan?.desaId) {
    const targetCount = activeJamaahInScope.filter(
      (j) => j.isActiveCounted && j.desaId === kegiatan.desaId
    ).length;
    return Math.max(targetCount, sessionRecords.length);
  }
  // Fallback when only presensi rows exist for a session: distinct participants recorded in that session
  const distinctIds = new Set(sessionRecords.map((r) => r.generusId));
  return distinctIds.size;
}

export function buildAttendanceDashboardMetrics(
  actor: JamaahActorContext,
  filter: ReportFilterState
): AttendanceDashboardMetrics {
  const records = getScopedAttendanceRecords(actor, filter);
  const store = getJamaahStore();
  const activeJamaah = getScopedJamaah(actor);

  const daftarHadir = records.filter((r) => r.statusKehadiran === "Hadir");
  const daftarTidakHadir = records.filter((r) => r.statusKehadiran !== "Hadir");
  const daftarTerlambat = records.filter((r) => r.statusKehadiran === "Hadir" && r.isTerlambat);

  const totalCatatan = records.length;
  const totalHadir = daftarHadir.length;
  const totalIzinSakit = records.filter((r) => r.statusKehadiran === "Izin" || r.statusKehadiran === "Sakit").length;
  const totalAlfa = records.filter((r) => r.statusKehadiran === "Alfa").length;
  const totalTidakHadir = daftarTidakHadir.length;
  const totalTerlambat = daftarTerlambat.length;

  // Group by activity session (tanggal + jenisPengajian) for accurate denominator
  const sessionMap = new Map<string, EnrichedAttendanceRecord[]>();
  for (const r of records) {
    const key = `${r.tanggal}__${r.jenisPengajian}`;
    const arr = sessionMap.get(key) || [];
    arr.push(r);
    sessionMap.set(key, arr);
  }

  let totalDenominator = 0;
  const ringkasanKegiatan: ActivitySummaryItem[] = [];
  for (const [key, list] of sessionMap.entries()) {
    const first = list[0];
    const matchedKegiatan = store.kegiatan.find(
      (k) => k.tanggal === first.tanggal && k.namaKegiatan.toLowerCase() === first.namaKegiatan.toLowerCase()
    );
    const denom = computeActivityDenominator(matchedKegiatan, list, activeJamaah);
    totalDenominator += denom;
    const hadir = list.filter((x) => x.statusKehadiran === "Hadir").length;
    const terlambat = list.filter((x) => x.statusKehadiran === "Hadir" && x.isTerlambat).length;
    const tidakHadir = Math.max(0, denom - hadir);
    ringkasanKegiatan.push({
      key,
      namaKegiatan: first.namaKegiatan,
      jenisKegiatan: first.kategoriKegiatan,
      tanggal: first.tanggal,
      waktu: matchedKegiatan?.waktuMulai,
      lokasi: matchedKegiatan?.lokasi || first.namaKelompokAtTime,
      penyelenggara: matchedKegiatan?.penyelenggara || first.namaDesaAtTime,
      denominatorCount: denom,
      hadirCount: hadir,
      tidakHadirCount: tidakHadir,
      terlambatCount: terlambat,
      persentaseKehadiran: denom > 0 ? Math.round((hadir / denom) * 1000) / 10 : 0,
    });
  }

  const tingkatKehadiranPersen =
    totalDenominator > 0 ? Math.round((totalHadir / totalDenominator) * 1000) / 10 : 0;

  // Per Jamaah
  const jamaahAgg = new Map<string, {
    generusId: string;
    namaLengkap: string;
    namaKelompok: string;
    hadir: number;
    tidakHadir: number;
    terlambat: number;
    totalSesi: number;
  }>();
  for (const r of records) {
    const curr = jamaahAgg.get(r.generusId) || {
      generusId: r.generusId,
      namaLengkap: r.namaLengkap,
      namaKelompok: r.namaKelompokAtTime,
      hadir: 0,
      tidakHadir: 0,
      terlambat: 0,
      totalSesi: 0,
    };
    curr.totalSesi += 1;
    if (r.statusKehadiran === "Hadir") curr.hadir += 1;
    else curr.tidakHadir += 1;
    if (r.isTerlambat) curr.terlambat += 1;
    jamaahAgg.set(r.generusId, curr);
  }
  const perJamaah = Array.from(jamaahAgg.values()).map((x) => ({
    ...x,
    persentase: x.totalSesi > 0 ? Math.round((x.hadir / x.totalSesi) * 1000) / 10 : 0,
  }));

  // Per Kelompok (using historical location at time of attendance)
  const klpAgg = new Map<string, { kelompokId: string; namaKelompok: string; namaDesa: string; hadir: number; total: number; terlambat: number }>();
  for (const r of records) {
    const curr = klpAgg.get(r.kelompokIdAtTime) || {
      kelompokId: r.kelompokIdAtTime,
      namaKelompok: r.namaKelompokAtTime,
      namaDesa: r.namaDesaAtTime,
      hadir: 0,
      total: 0,
      terlambat: 0,
    };
    curr.total += 1;
    if (r.statusKehadiran === "Hadir") curr.hadir += 1;
    if (r.isTerlambat) curr.terlambat += 1;
    klpAgg.set(r.kelompokIdAtTime, curr);
  }
  const perKelompok = Array.from(klpAgg.values()).map((x) => ({
    ...x,
    persentase: x.total > 0 ? Math.round((x.hadir / x.total) * 1000) / 10 : 0,
  }));

  // Per Desa
  const desaAgg = new Map<string, { desaId: string; namaDesa: string; hadir: number; total: number; terlambat: number }>();
  for (const r of records) {
    const curr = desaAgg.get(r.desaIdAtTime) || {
      desaId: r.desaIdAtTime,
      namaDesa: r.namaDesaAtTime,
      hadir: 0,
      total: 0,
      terlambat: 0,
    };
    curr.total += 1;
    if (r.statusKehadiran === "Hadir") curr.hadir += 1;
    if (r.isTerlambat) curr.terlambat += 1;
    desaAgg.set(r.desaIdAtTime, curr);
  }
  const perDesa = Array.from(desaAgg.values()).map((x) => ({
    ...x,
    persentase: x.total > 0 ? Math.round((x.hadir / x.total) * 1000) / 10 : 0,
  }));

  // Per Kategori Usia
  const usiaAgg = new Map<string, { kategori: string; hadir: number; total: number }>();
  for (const r of records) {
    const curr = usiaAgg.get(r.kategoriUsiaAtRef) || { kategori: r.kategoriUsiaAtRef, hadir: 0, total: 0 };
    curr.total += 1;
    if (r.statusKehadiran === "Hadir") curr.hadir += 1;
    usiaAgg.set(r.kategoriUsiaAtRef, curr);
  }
  const perKategoriUsia = Array.from(usiaAgg.values()).map((x) => ({
    ...x,
    persentase: x.total > 0 ? Math.round((x.hadir / x.total) * 1000) / 10 : 0,
  }));

  // Per Jenis Kegiatan
  const kegAgg = new Map<ActivityCategory, { jenisKegiatan: ActivityCategory; hadir: number; total: number; terlambat: number }>();
  for (const r of records) {
    const curr = kegAgg.get(r.kategoriKegiatan) || { jenisKegiatan: r.kategoriKegiatan, hadir: 0, total: 0, terlambat: 0 };
    curr.total += 1;
    if (r.statusKehadiran === "Hadir") curr.hadir += 1;
    if (r.isTerlambat) curr.terlambat += 1;
    kegAgg.set(r.kategoriKegiatan, curr);
  }
  const perJenisKegiatan = Array.from(kegAgg.values()).map((x) => ({
    ...x,
    persentase: x.total > 0 ? Math.round((x.hadir / x.total) * 1000) / 10 : 0,
  }));

  // Daily / Weekly / Monthly trends
  const dailyMap = new Map<string, { hadir: number; total: number }>();
  const weeklyMap = new Map<string, { hadir: number; total: number }>();
  const monthlyMap = new Map<string, { hadir: number; total: number }>();

  for (const r of records) {
    const d = dailyMap.get(r.tanggal) || { hadir: 0, total: 0 };
    d.total += 1;
    if (r.statusKehadiran === "Hadir") d.hadir += 1;
    dailyMap.set(r.tanggal, d);

    const wk = getIsoWeekKey(r.tanggal);
    const w = weeklyMap.get(wk) || { hadir: 0, total: 0 };
    w.total += 1;
    if (r.statusKehadiran === "Hadir") w.hadir += 1;
    weeklyMap.set(wk, w);

    const mo = r.tanggal.slice(0, 7);
    const m = monthlyMap.get(mo) || { hadir: 0, total: 0 };
    m.total += 1;
    if (r.statusKehadiran === "Hadir") m.hadir += 1;
    monthlyMap.set(mo, m);
  }

  const trenHarian = Array.from(dailyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([tanggal, v]) => ({
      tanggal,
      hadir: v.hadir,
      total: v.total,
      persentase: v.total > 0 ? Math.round((v.hadir / v.total) * 1000) / 10 : 0,
    }));

  const trenMingguan = Array.from(weeklyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([minggu, v]) => ({
      minggu,
      hadir: v.hadir,
      total: v.total,
      persentase: v.total > 0 ? Math.round((v.hadir / v.total) * 1000) / 10 : 0,
    }));

  const trenBulanan = Array.from(monthlyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([bulan, v]) => ({
      bulan,
      hadir: v.hadir,
      total: v.total,
      persentase: v.total > 0 ? Math.round((v.hadir / v.total) * 1000) / 10 : 0,
    }));

  return {
    hasData: records.length > 0,
    totalCatatan,
    totalDenominator,
    totalHadir,
    totalTidakHadir,
    totalIzinSakit,
    totalAlfa,
    totalTerlambat,
    tingkatKehadiranPersen,
    daftarHadir,
    daftarTidakHadir,
    daftarTerlambat,
    perJamaah,
    perKelompok,
    perDesa,
    perKategoriUsia,
    perJenisKegiatan,
    trenHarian,
    trenMingguan,
    trenBulanan,
    ringkasanKegiatan,
  };
}
