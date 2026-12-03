import React, { useMemo, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AlertTriangle,
  Building2,
  Calendar,
  Clock,
  Layers,
  Search,
  UserCheck,
  Users,
} from "lucide-react";
import { getBrowserJamaahActor } from "@/lib/jamaah/actorClient";
import { PERIOD_PRESET_OPTIONS, resolvePeriodRange } from "@/lib/jamaah/ageAndPeriod";
import { formatDesaDisplayName, formatKelompokDisplayName } from "@/lib/jamaah/displayFormat";
import {
  createDefaultFilterState,
  getScopedDesas,
  getScopedKelompoks,
} from "@/lib/jamaah/jamaahService";
import { buildAttendanceDashboardMetrics } from "@/lib/jamaah/attendanceAnalytics";
import {
  ALL_ACTIVITY_CATEGORIES,
  type PeriodPreset,
  type ReportFilterState,
} from "@/lib/jamaah/types";

interface MonitoringPresensiPanelProps {
  userRole: string;
}

type PresensiSubTab =
  | "rekap"
  | "individu"
  | "kelompok"
  | "wilayah"
  | "statistik"
  | "riwayat";

export function MonitoringPresensiPanel({ userRole }: MonitoringPresensiPanelProps) {
  const actor = useMemo(() => getBrowserJamaahActor(userRole), [userRole]);
  const [subTab, setSubTab] = useState<PresensiSubTab>("rekap");
  const [filter, setFilter] = useState<ReportFilterState>(() => createDefaultFilterState());
  const [trendGranularity, setTrendGranularity] = useState<"harian" | "mingguan" | "bulanan">("bulanan");
  const [selectedJamaahId, setSelectedJamaahId] = useState<string>("");
  const [historySearch, setHistorySearch] = useState("");
  const [historyStatus, setHistoryStatus] = useState("Semua");

  const desas = useMemo(() => getScopedDesas(actor, true), [actor]);
  const kelompoks = useMemo(() => getScopedKelompoks(actor, true), [actor]);
  const att = useMemo(() => buildAttendanceDashboardMetrics(actor, filter), [actor, filter]);
  const periodRange = useMemo(() => resolvePeriodRange(filter.period), [filter.period]);

  const allHistoryRows = useMemo(() => {
    const combined = [...att.daftarHadir, ...att.daftarTidakHadir];
    return combined
      .filter((r) => {
        if (historyStatus !== "Semua" && r.statusKehadiran !== historyStatus) return false;
        if (historySearch.trim()) {
          const q = historySearch.toLowerCase();
          return (
            r.namaLengkap.toLowerCase().includes(q) ||
            r.namaKegiatan.toLowerCase().includes(q) ||
            r.namaKelompokAtTime.toLowerCase().includes(q) ||
            r.namaDesaAtTime.toLowerCase().includes(q)
          );
        }
        return true;
      })
      .sort((a, b) => b.tanggal.localeCompare(a.tanggal));
  }, [att, historySearch, historyStatus]);

  const individualHistory = useMemo(() => {
    if (!selectedJamaahId) return [];
    return [...att.daftarHadir, ...att.daftarTidakHadir]
      .filter((r) => r.generusId === selectedJamaahId)
      .sort((a, b) => b.tanggal.localeCompare(a.tanggal));
  }, [att, selectedJamaahId]);

  const subTabItems: { id: PresensiSubTab; label: string }[] = [
    { id: "rekap", label: "Rekap Kehadiran" },
    { id: "individu", label: "Kehadiran Individu" },
    { id: "kelompok", label: "Kehadiran Kelompok" },
    { id: "wilayah", label: "Kehadiran Wilayah" },
    { id: "statistik", label: "Statistik Kehadiran" },
    { id: "riwayat", label: "Riwayat Presensi" },
  ];

  return (
    <div className="space-y-6 text-left">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h3 className="font-display text-xl font-bold text-slate-900">
            Monitoring Presensi Jama&apos;ah
          </h3>
          <p className="text-slate-500 text-xs sm:text-sm">
            Analisis kehadiran terintegrasi dari modul Presensi Kehadiran ({actor.role} — {actor.scope}). Anti-hitung ganda &amp; menjaga lokasi historis.
          </p>
        </div>

        <div className="bg-slate-100 p-1 rounded-2xl flex flex-wrap gap-1">
          {subTabItems.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                subTab === tab.id ? "bg-white text-emerald-800 shadow-sm" : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Filter Periode & Wilayah */}
      <Card className="rounded-2xl border-slate-200 shadow-sm">
        <CardContent className="p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            <select
              aria-label="Filter Preset Periode"
              value={filter.period.preset}
              onChange={(e) =>
                setFilter((f) => ({ ...f, period: { ...f.period, preset: e.target.value as PeriodPreset } }))
              }
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold h-9"
            >
              {PERIOD_PRESET_OPTIONS.map((p) => (
                <option key={p.value} value={p.value}>{p.label}</option>
              ))}
            </select>

            <select
              aria-label="Filter Tahun"
              value={filter.period.year || 2026}
              onChange={(e) =>
                setFilter((f) => ({ ...f, period: { ...f.period, year: Number(e.target.value) } }))
              }
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold h-9"
            >
              {[2024, 2025, 2026, 2027].map((y) => (
                <option key={y} value={y}>Tahun {y}</option>
              ))}
            </select>

            <select
              aria-label="Filter Desa Internal"
              value={filter.desaId}
              onChange={(e) => setFilter((f) => ({ ...f, desaId: e.target.value, kelompokId: "Semua" }))}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold h-9"
            >
              <option value="Semua">Semua Desa ({desas.length})</option>
              {desas.map((d) => (
                <option key={d.id} value={d.id}>{formatDesaDisplayName(d.nama)}</option>
              ))}
            </select>

            <select
              aria-label="Filter Kelompok"
              value={filter.kelompokId}
              onChange={(e) => setFilter((f) => ({ ...f, kelompokId: e.target.value }))}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold h-9"
            >
              <option value="Semua">Semua Kelompok ({kelompoks.length})</option>
              {kelompoks
                .filter((k) => filter.desaId === "Semua" || k.desaId === filter.desaId)
                .map((k) => (
                  <option key={k.id} value={k.id}>{formatKelompokDisplayName(k.namaKelompok)}</option>
                ))}
            </select>

            <select
              aria-label="Filter Jenis Kegiatan"
              value={filter.jenisKegiatan}
              onChange={(e) => setFilter((f) => ({ ...f, jenisKegiatan: e.target.value }))}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold h-9"
            >
              <option value="Semua">Semua Jenis Kegiatan</option>
              {ALL_ACTIVITY_CATEGORIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>

          {filter.period.preset === "CUSTOM" && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span>Dari:</span>
              <Input
                type="date"
                value={filter.period.customStart || periodRange.startDate}
                onChange={(e) => setFilter((f) => ({ ...f, period: { ...f.period, customStart: e.target.value } }))}
                className="w-40 h-8 text-xs"
              />
              <span>Sampai:</span>
              <Input
                type="date"
                value={filter.period.customEnd || periodRange.endDate}
                onChange={(e) => setFilter((f) => ({ ...f, period: { ...f.period, customEnd: e.target.value } }))}
                className="w-40 h-8 text-xs"
              />
            </div>
          )}

          <div className="text-[11px] text-slate-500 font-medium">
            Periode aktif: <strong>{periodRange.label}</strong> ({periodRange.startDate} s.d. {periodRange.endDate})
          </div>
        </CardContent>
      </Card>

      {/* KPI Ringkas Selalu Terlihat */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="p-4 rounded-2xl border-slate-200">
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
            <span>Tingkat Kehadiran</span>
            <UserCheck className="h-4 w-4 text-emerald-600" />
          </div>
          <div className="text-2xl font-bold text-emerald-700 mt-1">{att.tingkatKehadiranPersen}%</div>
          <div className="text-[11px] text-slate-400">{att.totalHadir} hadir / {att.totalDenominator} sesi</div>
        </Card>
        <Card className="p-4 rounded-2xl border-slate-200">
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
            <span>Jumlah Hadir</span>
            <Users className="h-4 w-4 text-blue-600" />
          </div>
          <div className="text-2xl font-bold text-slate-900 mt-1">{att.totalHadir}</div>
          <div className="text-[11px] text-slate-400">Kehadiran terverifikasi</div>
        </Card>
        <Card className="p-4 rounded-2xl border-slate-200">
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
            <span>Tidak Hadir</span>
            <Calendar className="h-4 w-4 text-rose-500" />
          </div>
          <div className="text-2xl font-bold text-rose-600 mt-1">{att.totalTidakHadir}</div>
          <div className="text-[11px] text-slate-400">Izin/Sakit: {att.totalIzinSakit} • Alfa: {att.totalAlfa}</div>
        </Card>
        <Card className="p-4 rounded-2xl border-slate-200">
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
            <span>Terlambat</span>
            <Clock className="h-4 w-4 text-amber-500" />
          </div>
          <div className="text-2xl font-bold text-amber-600 mt-1">{att.totalTerlambat}</div>
          <div className="text-[11px] text-slate-400">Tercatat pada sesi pengajian</div>
        </Card>
      </div>

      {!att.hasData ? (
        <Card className="p-10 text-center rounded-2xl border-dashed border-slate-300 bg-slate-50">
          <AlertTriangle className="h-8 w-8 text-amber-500 mx-auto mb-2" />
          <div className="text-sm font-bold text-slate-800">Belum ada data presensi pada periode &amp; filter ini</div>
          <p className="text-xs text-slate-500 mt-1">
            Sistem tidak menampilkan data fiktif. Ubah periode filter (misalnya Tahun 2026) atau catat presensi pada menu Presensi Kehadiran.
          </p>
        </Card>
      ) : (
        <>
          {/* 1. REKAP KEHADIRAN */}
          {subTab === "rekap" && (
            <Card className="p-5 rounded-2xl border-slate-200 space-y-4">
              <CardHeader className="p-0">
                <CardTitle className="text-sm font-bold">Rekapitulasi Sesi &amp; Kegiatan Pengajian</CardTitle>
                <CardDescription className="text-xs">
                  Daftar sesi kegiatan yang tercatat pada periode terpilih beserta persentase kehadiran per kegiatan.
                </CardDescription>
              </CardHeader>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b text-slate-500 uppercase">
                    <tr>
                      <th className="p-2.5">Tanggal</th>
                      <th className="p-2.5">Nama Kegiatan</th>
                      <th className="p-2.5">Kategori</th>
                      <th className="p-2.5">Lokasi</th>
                      <th className="p-2.5">Hadir</th>
                      <th className="p-2.5">Tidak Hadir</th>
                      <th className="p-2.5">Terlambat</th>
                      <th className="p-2.5">% Hadir</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {att.ringkasanKegiatan.map((act) => (
                      <tr key={act.key} className="hover:bg-slate-50">
                        <td className="p-2.5 whitespace-nowrap font-mono">{act.tanggal}</td>
                        <td className="p-2.5 font-bold text-slate-900">{act.namaKegiatan}</td>
                        <td className="p-2.5">{act.jenisKegiatan}</td>
                        <td className="p-2.5 text-slate-600">{act.lokasi || "-"}</td>
                        <td className="p-2.5 text-emerald-700 font-bold">{act.hadirCount}</td>
                        <td className="p-2.5 text-rose-600">{act.tidakHadirCount}</td>
                        <td className="p-2.5 text-amber-600">{act.terlambatCount}</td>
                        <td className="p-2.5 font-bold">
                          <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200">{act.persentaseKehadiran}%</Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {/* 2. KEHADIRAN INDIVIDU */}
          {subTab === "individu" && (
            <Card className="p-5 rounded-2xl border-slate-200 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-bold text-slate-900">Rekap Kehadiran Individu Jama&apos;ah</div>
                  <div className="text-xs text-slate-500">Pilih jama&apos;ah untuk menelusuri rincian riwayat kehadiran per sesi.</div>
                </div>
                <select
                  aria-label="Pilih Jamaah untuk Riwayat Individu"
                  value={selectedJamaahId}
                  onChange={(e) => setSelectedJamaahId(e.target.value)}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
                >
                  <option value="">-- Pilih Jama&apos;ah untuk Riwayat Individu --</option>
                  {att.perJamaah.map((j) => (
                    <option key={j.generusId} value={j.generusId}>
                      {j.namaLengkap} ({formatKelompokDisplayName(j.namaKelompok)})
                    </option>
                  ))}
                </select>
              </div>

              {selectedJamaahId && (
                <div className="p-4 bg-emerald-50/50 border border-emerald-200 rounded-xl space-y-2 text-xs">
                  <div className="font-bold text-emerald-900">
                    Riwayat Sesi Individu ({individualHistory.length} catatan):
                  </div>
                  <div className="space-y-1.5 max-h-64 overflow-y-auto">
                    {individualHistory.map((r) => (
                      <div key={r.id} className="flex flex-wrap justify-between items-center gap-2 bg-white p-2.5 rounded-lg border">
                        <div>
                          <span className="font-bold text-slate-900">{r.namaKegiatan}</span>
                          <span className="text-slate-500 block">
                            {r.tanggal} • Kelompok saat sesi: {formatKelompokDisplayName(r.namaKelompokAtTime)} ({formatDesaDisplayName(r.namaDesaAtTime)})
                          </span>
                        </div>
                        <Badge variant="outline">
                          {r.statusKehadiran}
                          {r.isTerlambat ? ` (Terlambat ${r.menitTerlambat}m)` : ""}
                        </Badge>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b text-slate-500 uppercase">
                    <tr>
                      <th className="p-2.5">Nama Jama&apos;ah</th>
                      <th className="p-2.5">Kelompok / Desa</th>
                      <th className="p-2.5">Hadir</th>
                      <th className="p-2.5">Tidak Hadir</th>
                      <th className="p-2.5">Terlambat</th>
                      <th className="p-2.5">% Kehadiran</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {att.perJamaah.map((j) => (
                      <tr
                        key={j.generusId}
                        onClick={() => setSelectedJamaahId(j.generusId)}
                        className="hover:bg-slate-50 cursor-pointer"
                      >
                        <td className="p-2.5 font-bold text-slate-900">{j.namaLengkap}</td>
                        <td className="p-2.5">{formatKelompokDisplayName(j.namaKelompok)}</td>
                        <td className="p-2.5 text-emerald-700 font-bold">{j.hadir}</td>
                        <td className="p-2.5 text-rose-600">{j.tidakHadir}</td>
                        <td className="p-2.5 text-amber-600">{j.terlambat}</td>
                        <td className="p-2.5 font-bold">{j.persentase}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {/* 3. KEHADIRAN KELOMPOK */}
          {subTab === "kelompok" && (
            <div className="space-y-5">
              <Card className="p-5 rounded-2xl border-slate-200 space-y-3">
                <CardTitle className="text-sm font-bold flex items-center gap-2">
                  <Layers className="h-4 w-4 text-blue-600" /> Perbandingan Kehadiran Antar-Kelompok (%)
                </CardTitle>
                <div className="h-[260px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={att.perKelompok}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="namaKelompok" fontSize={10} angle={-20} textAnchor="end" height={55} />
                      <YAxis domain={[0, 100]} fontSize={11} />
                      <Tooltip />
                      <Bar dataKey="persentase" name="% Kehadiran" fill="#3b82f6" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </Card>

              <Card className="rounded-2xl border-slate-200 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b text-slate-500 uppercase">
                      <tr>
                        <th className="p-3">Kelompok</th>
                        <th className="p-3">Desa Internal</th>
                        <th className="p-3">Hadir</th>
                        <th className="p-3">Total Catatan</th>
                        <th className="p-3">Terlambat</th>
                        <th className="p-3">% Kehadiran</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {att.perKelompok.map((k) => (
                        <tr key={k.kelompokId}>
                          <td className="p-3 font-bold text-slate-900">{formatKelompokDisplayName(k.namaKelompok)}</td>
                          <td className="p-3">{formatDesaDisplayName(k.namaDesa)}</td>
                          <td className="p-3 text-emerald-700 font-bold">{k.hadir}</td>
                          <td className="p-3">{k.total}</td>
                          <td className="p-3 text-amber-600">{k.terlambat}</td>
                          <td className="p-3 font-bold">{k.persentase}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </div>
          )}

          {/* 4. KEHADIRAN WILAYAH (DESA INTERNAL) */}
          {subTab === "wilayah" && (
            <div className="space-y-5">
              <Card className="p-5 rounded-2xl border-slate-200 space-y-3">
                <CardTitle className="text-sm font-bold flex items-center gap-2">
                  <Building2 className="h-4 w-4 text-emerald-600" /> Kehadiran per Wilayah / Desa Internal (%)
                </CardTitle>
                <div className="h-[260px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={att.perDesa}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="namaDesa" fontSize={11} />
                      <YAxis domain={[0, 100]} fontSize={11} />
                      <Tooltip />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Bar dataKey="persentase" name="% Kehadiran" fill="#10b981" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </Card>

              <Card className="rounded-2xl border-slate-200 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b text-slate-500 uppercase">
                      <tr>
                        <th className="p-3">Desa Internal</th>
                        <th className="p-3">Hadir</th>
                        <th className="p-3">Tidak Hadir</th>
                        <th className="p-3">Terlambat</th>
                        <th className="p-3">% Kehadiran</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {att.perDesa.map((d) => (
                        <tr key={d.desaId}>
                          <td className="p-3 font-bold text-slate-900">{formatDesaDisplayName(d.namaDesa)}</td>
                          <td className="p-3 text-emerald-700 font-bold">{d.hadir}</td>
                          <td className="p-3 text-rose-600">{Math.max(0, d.total - d.hadir)}</td>
                          <td className="p-3 text-amber-600">{d.terlambat}</td>
                          <td className="p-3 font-bold">{d.persentase}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </div>
          )}

          {/* 5. STATISTIK KEHADIRAN */}
          {subTab === "statistik" && (
            <div className="space-y-6">
              <Card className="p-5 rounded-2xl border-slate-200 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-sm font-bold">Tren Kehadiran ({trendGranularity})</CardTitle>
                  <div className="inline-flex bg-slate-100 p-0.5 rounded-lg text-[11px] font-bold">
                    {(["harian", "mingguan", "bulanan"] as const).map((g) => (
                      <button
                        key={g}
                        type="button"
                        onClick={() => setTrendGranularity(g)}
                        className={`px-2.5 py-1 rounded-md capitalize ${
                          trendGranularity === g ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"
                        }`}
                      >
                        {g}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="h-[240px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart
                      data={
                        trendGranularity === "harian"
                          ? att.trenHarian
                          : trendGranularity === "mingguan"
                          ? att.trenMingguan
                          : att.trenBulanan
                      }
                    >
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis
                        dataKey={trendGranularity === "harian" ? "tanggal" : trendGranularity === "mingguan" ? "minggu" : "bulan"}
                        fontSize={10}
                      />
                      <YAxis domain={[0, 100]} fontSize={11} />
                      <Tooltip />
                      <Line type="monotone" dataKey="persentase" name="% Kehadiran" stroke="#10b981" strokeWidth={2.5} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </Card>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <Card className="p-4 rounded-2xl border-slate-200 space-y-2">
                  <div className="text-sm font-bold text-slate-900">Statistik per Kategori Usia</div>
                  <div className="space-y-1.5 text-xs">
                    {att.perKategoriUsia.map((u) => (
                      <div key={u.kategori} className="flex justify-between p-2.5 bg-slate-50 rounded-lg">
                        <span className="font-semibold">{u.kategori}</span>
                        <span><strong>{u.persentase}%</strong> ({u.hadir}/{u.total})</span>
                      </div>
                    ))}
                  </div>
                </Card>

                <Card className="p-4 rounded-2xl border-slate-200 space-y-2">
                  <div className="text-sm font-bold text-slate-900">Statistik per Jenis Kegiatan</div>
                  <div className="space-y-1.5 text-xs">
                    {att.perJenisKegiatan.map((k) => (
                      <div key={k.jenisKegiatan} className="flex justify-between p-2.5 bg-slate-50 rounded-lg">
                        <span className="font-semibold">{k.jenisKegiatan}</span>
                        <span><strong>{k.persentase}%</strong> ({k.hadir}/{k.total} • Terlambat: {k.terlambat})</span>
                      </div>
                    ))}
                  </div>
                </Card>
              </div>
            </div>
          )}

          {/* 6. RIWAYAT PRESENSI */}
          {subTab === "riwayat" && (
            <Card className="p-5 rounded-2xl border-slate-200 space-y-4">
              <div className="flex flex-col md:flex-row gap-3">
                <div className="flex-1 relative">
                  <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                  <Input
                    placeholder="Cari nama jama'ah, kegiatan, atau lokasi kelompok..."
                    value={historySearch}
                    onChange={(e) => setHistorySearch(e.target.value)}
                    className="pl-9 rounded-xl text-xs h-9"
                  />
                </div>
                <select
                  aria-label="Filter Status Riwayat Presensi"
                  value={historyStatus}
                  onChange={(e) => setHistoryStatus(e.target.value)}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold h-9"
                >
                  <option value="Semua">Semua Status</option>
                  <option value="Hadir">Hadir</option>
                  <option value="Izin">Izin</option>
                  <option value="Sakit">Sakit</option>
                  <option value="Alfa">Alfa</option>
                </select>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b text-slate-500 uppercase">
                    <tr>
                      <th className="p-2.5">Tanggal</th>
                      <th className="p-2.5">Nama Jama&apos;ah</th>
                      <th className="p-2.5">Kelompok / Desa (Historis)</th>
                      <th className="p-2.5">Kegiatan</th>
                      <th className="p-2.5">Status</th>
                      <th className="p-2.5">Keterangan</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {allHistoryRows.slice(0, 200).map((r) => (
                      <tr key={r.id}>
                        <td className="p-2.5 font-mono whitespace-nowrap">{r.tanggal}</td>
                        <td className="p-2.5 font-bold text-slate-900">{r.namaLengkap}</td>
                        <td className="p-2.5">{r.namaKelompokAtTime} ({r.namaDesaAtTime})</td>
                        <td className="p-2.5">{r.namaKegiatan}</td>
                        <td className="p-2.5">
                          <Badge
                            className={
                              r.statusKehadiran === "Hadir"
                                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                : "bg-rose-50 text-rose-700 border-rose-200"
                            }
                          >
                            {r.statusKehadiran}
                          </Badge>
                        </td>
                        <td className="p-2.5 text-slate-500">
                          {r.isTerlambat ? `Terlambat ${r.menitTerlambat} menit` : "-"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
