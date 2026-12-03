import React, { useMemo, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Users, CheckCircle2, Layers, Building2, Calendar } from "lucide-react";
import { getBrowserJamaahActor } from "@/lib/jamaah/actorClient";
import { PERIOD_PRESET_OPTIONS, resolvePeriodRange } from "@/lib/jamaah/ageAndPeriod";
import { formatDesaDisplayName, formatKelompokDisplayName } from "@/lib/jamaah/displayFormat";
import {
  createDefaultFilterState,
  filterJamaahByCriteria,
  getScopedDesas,
  getScopedKelompoks,
} from "@/lib/jamaah/jamaahService";
import { buildJamaahDashboardAnalytics } from "@/lib/jamaah/reportingEngine";
import {
  ALL_ACTIVITY_CATEGORIES,
  ALL_AGE_CATEGORIES,
  ALL_JAMAAH_STATUSES,
  type PeriodPreset,
  type ReportFilterState,
} from "@/lib/jamaah/types";

interface JamaahMonitoringDashboardProps {
  userRole: string;
}

const CHART_COLORS = ["#10b981", "#3b82f6", "#f59e0b", "#8b5cf6", "#ef4444", "#06b6d4"];

export function JamaahMonitoringDashboard({ userRole }: JamaahMonitoringDashboardProps) {
  const actor = useMemo(() => getBrowserJamaahActor(userRole), [userRole]);
  const [subSection, setSubSection] = useState<"semua" | "wilayah_kelompok" | "demografi_pendidikan">("semua");
  const [filter, setFilter] = useState<ReportFilterState>(() => createDefaultFilterState());

  // Drilldown modal state (interactive charts)
  const [drilldownTitle, setDrilldownTitle] = useState<string>("");
  const [drilldownItems, setDrilldownItems] = useState<{ label: string; sub: string; badge?: string }[]>([]);

  const desas = useMemo(() => getScopedDesas(actor, true), [actor]);
  const kelompoks = useMemo(() => getScopedKelompoks(actor, true), [actor]);
  const analytics = useMemo(() => buildJamaahDashboardAnalytics(actor, filter), [actor, filter]);
  const filteredJamaah = useMemo(() => filterJamaahByCriteria(actor, filter), [actor, filter]);
  const periodRange = useMemo(() => resolvePeriodRange(filter.period), [filter.period]);

  const att = analytics.attendanceMetrics;
  const latestActivity = att.ringkasanKegiatan[0];

  const openDrilldownFromJamaah = (title: string, list: typeof filteredJamaah) => {
    setDrilldownTitle(title);
    setDrilldownItems(
      list.map((j) => ({
        label: `${j.namaLengkap} (${j.nisInternal})`,
        sub: `${formatKelompokDisplayName(j.namaKelompok)} • ${formatDesaDisplayName(j.namaDesa)} • ${j.usiaDinamis ?? "-"} Thn (${j.kategoriUsia})`,
        badge: j.statusJamaah,
      }))
    );
  };

  const showRingkasan = subSection === "semua";
  const showWilayahKelompok = subSection === "semua" || subSection === "wilayah_kelompok";
  const showDemografiPendidikan = subSection === "semua" || subSection === "demografi_pendidikan";

  return (
    <div className="space-y-6 text-left">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h3 className="font-display text-xl font-bold text-slate-900">
            Monitoring &amp; Statistik Jama&apos;ah
          </h3>
          <p className="text-slate-500 text-xs sm:text-sm">
            Ringkasan statistik, sebaran wilayah &amp; kelompok, usia, jenis kelamin, pendidikan, dan perkembangan data ({actor.role} — {actor.scope}).
          </p>
        </div>

        <div className="bg-slate-100 p-1 rounded-2xl inline-flex flex-wrap gap-1">
          <button
            type="button"
            onClick={() => setSubSection("semua")}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all ${
              subSection === "semua" ? "bg-white text-emerald-800 shadow-sm" : "text-slate-600"
            }`}
          >
            Ringkasan Lengkap
          </button>
          <button
            type="button"
            onClick={() => setSubSection("wilayah_kelompok")}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all ${
              subSection === "wilayah_kelompok" ? "bg-white text-emerald-800 shadow-sm" : "text-slate-600"
            }`}
          >
            Statistik Wilayah &amp; Kelompok
          </button>
          <button
            type="button"
            onClick={() => setSubSection("demografi_pendidikan")}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all ${
              subSection === "demografi_pendidikan" ? "bg-white text-emerald-800 shadow-sm" : "text-slate-600"
            }`}
          >
            Usia, Gender &amp; Pendidikan
          </button>
        </div>
      </div>

      {/* Shared Period & Wilayah Filter Bar */}
      <Card className="rounded-2xl border-slate-200 shadow-sm">
        <CardContent className="p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            <select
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

      {/* ===================================================================== */}
      {/* A. RINGKASAN STATISTIK & PERKEMBANGAN DATA                            */}
      {/* ===================================================================== */}
      {showRingkasan && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Card className="p-4 rounded-2xl border-slate-200">
              <div className="flex justify-between items-center text-xs text-slate-500 font-semibold">
                <span>Total Jama'ah</span>
                <Users className="h-4 w-4 text-emerald-600" />
              </div>
              <div className="text-2xl font-bold text-slate-900 mt-2">{analytics.totalSeluruhJamaah}</div>
              <div className="text-[11px] text-slate-400 mt-1">Kondisi data saat ini</div>
            </Card>
            <Card className="p-4 rounded-2xl border-slate-200">
              <div className="flex justify-between items-center text-xs text-slate-500 font-semibold">
                <span>Total Jama'ah Aktif</span>
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              </div>
              <div className="text-2xl font-bold text-emerald-700 mt-2">{analytics.totalAktif}</div>
              <div className="text-[11px] text-slate-400 mt-1">Tidak termasuk meninggal/keluar</div>
            </Card>
            <Card className="p-4 rounded-2xl border-slate-200">
              <div className="flex justify-between items-center text-xs text-slate-500 font-semibold">
                <span>Total Kelompok</span>
                <Layers className="h-4 w-4 text-blue-600" />
              </div>
              <div className="text-2xl font-bold text-slate-900 mt-2">{kelompoks.filter((k) => k.isActive).length}</div>
              <div className="text-[11px] text-slate-400 mt-1">dari {kelompoks.length} terdaftar</div>
            </Card>
            <Card className="p-4 rounded-2xl border-slate-200">
              <div className="flex justify-between items-center text-xs text-slate-500 font-semibold">
                <span>Total Desa Internal</span>
                <Building2 className="h-4 w-4 text-indigo-600" />
              </div>
              <div className="text-2xl font-bold text-slate-900 mt-2">{desas.length}</div>
              <div className="text-[11px] text-slate-400 mt-1">Wilayah internal binaan</div>
            </Card>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Card className="p-5 rounded-2xl border-slate-200 space-y-3">
              <CardHeader className="p-0">
                <CardTitle className="text-sm font-bold flex items-center gap-2">
                  <Calendar className="h-4 w-4 text-emerald-600" /> Ringkasan Kehadiran Kegiatan Terakhir
                </CardTitle>
              </CardHeader>
              {latestActivity ? (
                <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-900">{latestActivity.namaKegiatan}</span>
                    <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200">{latestActivity.persentaseKehadiran}% Hadir</Badge>
                  </div>
                  <div className="text-slate-600">
                    Jenis: {latestActivity.jenisKegiatan} • Tanggal: {latestActivity.tanggal} • Lokasi: {latestActivity.lokasi || "-"}
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-2">
                    <div className="bg-white p-2 rounded-lg border text-center">
                      <div className="text-slate-400">Hadir</div>
                      <div className="font-bold text-emerald-700 text-sm">{latestActivity.hadirCount}</div>
                    </div>
                    <div className="bg-white p-2 rounded-lg border text-center">
                      <div className="text-slate-400">Tidak Hadir</div>
                      <div className="font-bold text-rose-600 text-sm">{latestActivity.tidakHadirCount}</div>
                    </div>
                    <div className="bg-white p-2 rounded-lg border text-center">
                      <div className="text-slate-400">Terlambat</div>
                      <div className="font-bold text-amber-600 text-sm">{latestActivity.terlambatCount}</div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="p-6 text-center text-xs text-slate-400 bg-slate-50 rounded-xl border border-dashed">
                  Belum ada data presensi kegiatan pada periode terpilih.
                </div>
              )}

              <div className="pt-2 text-xs text-slate-600 flex items-center justify-between border-t">
                <span>Ringkasan Presensi Periode:</span>
                <strong>
                  {att.hasData
                    ? `${att.totalHadir} hadir / ${att.totalDenominator} peserta (${att.tingkatKehadiranPersen}%)`
                    : "Belum ada catatan presensi"}
                </strong>
              </div>
            </Card>

            {/* Chart 4: Perkembangan Jama'ah */}
            <Card className="p-5 rounded-2xl border-slate-200 space-y-3">
              <CardHeader className="p-0">
                <CardTitle className="text-sm font-bold">Grafik Perkembangan Jama'ah (Historis Tercatat)</CardTitle>
                <CardDescription className="text-[11px]">
                  {analytics.perkembanganHistoris.catatanKeterbatasan}
                </CardDescription>
              </CardHeader>
              <div className="h-[220px]">
                {analytics.perkembanganHistoris.hasHistoricalData ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={analytics.perkembanganHistoris.series}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="periode" fontSize={11} />
                      <YAxis fontSize={11} allowDecimals={false} />
                      <Tooltip />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Line type="monotone" dataKey="jamaahBaru" name="Jama'ah Terdaftar Baru" stroke="#10b981" strokeWidth={2.5} />
                      <Line type="monotone" dataKey="mutasiMasukKeluar" name="Aktivitas Mutasi/Status" stroke="#3b82f6" strokeWidth={2} />
                    </LineChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-full flex items-center justify-center text-xs text-slate-400 bg-slate-50 rounded-xl border border-dashed p-4 text-center">
                    Belum ada catatan pendaftaran atau mutasi historis pada rentang periode ini.
                  </div>
                )}
              </div>
            </Card>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* B. STATISTIK STATUS & PERSEBARAN WILAYAH / KELOMPOK                   */}
      {/* ===================================================================== */}
      {showRingkasan && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <Card className="p-4 rounded-2xl border-slate-200">
            <div className="text-xs text-slate-500 font-semibold">Aktif vs Non-Aktif/Keluar</div>
            <div className="text-lg font-bold mt-1">
              <span className="text-emerald-700">{analytics.totalAktif} Aktif</span>{" "}
              <span className="text-slate-400 text-xs">
                / {analytics.totalTidakAktif + analytics.totalMeninggal + analytics.totalKeluar + analytics.totalPindahStatus} Lainnya
              </span>
            </div>
          </Card>
          <Card className="p-4 rounded-2xl border-slate-200">
            <div className="text-xs text-slate-500 font-semibold">Jama&apos;ah Baru (Periode)</div>
            <div className="text-2xl font-bold text-blue-700 mt-1">{analytics.jumlahJamaahBaruDalamPeriode}</div>
          </Card>
          <Card className="p-4 rounded-2xl border-slate-200">
            <div className="text-xs text-slate-500 font-semibold">Komposisi Laki-laki</div>
            <div className="text-2xl font-bold text-slate-900 mt-1">{analytics.komposisiGender[0].jumlah}</div>
          </Card>
          <Card className="p-4 rounded-2xl border-slate-200">
            <div className="text-xs text-slate-500 font-semibold">Komposisi Perempuan</div>
            <div className="text-2xl font-bold text-slate-900 mt-1">{analytics.komposisiGender[1].jumlah}</div>
          </Card>
        </div>
      )}

      {showWilayahKelompok && (
        <div className="space-y-6">
          {/* Chart 1: Batang Jumlah Jama'ah per Desa (klik untuk rincian) */}
          <Card className="p-5 rounded-2xl border-slate-200 space-y-2">
            <CardHeader className="p-0">
              <CardTitle className="text-sm font-bold">Statistik Wilayah — Persebaran per Desa Internal (Klik Batang untuk Rincian)</CardTitle>
            </CardHeader>
            <div className="h-[240px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={analytics.sebaranPerDesa}
                  onClick={(state: { activePayload?: { payload?: { desaId?: string; namaDesa?: string } }[] }) => {
                    const item = state?.activePayload?.[0]?.payload;
                    if (item) {
                      openDrilldownFromJamaah(
                        `Rincian Jama'ah — ${formatDesaDisplayName(item.namaDesa)}`,
                        filteredJamaah.filter((j) => j.desaId === item.desaId)
                      );
                    }
                  }}
                >
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="namaDesa" fontSize={11} />
                  <YAxis fontSize={11} allowDecimals={false} />
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Bar dataKey="aktif" name="Aktif" fill="#10b981" radius={[4, 4, 0, 0]} cursor="pointer" />
                  <Bar dataKey="total" name="Total Terdaftar" fill="#94a3b8" radius={[4, 4, 0, 0]} cursor="pointer" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>

          {/* Chart Kelompok */}
          <Card className="p-5 rounded-2xl border-slate-200 space-y-3">
            <CardHeader className="p-0">
              <CardTitle className="text-sm font-bold">Statistik Kelompok — Persebaran per Kelompok (Klik Kelompok untuk Rincian)</CardTitle>
            </CardHeader>
            <div className="h-[280px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={analytics.sebaranPerKelompok}
                  onClick={(state: { activePayload?: { payload?: { kelompokId?: string; namaKelompok?: string } }[] }) => {
                    const item = state?.activePayload?.[0]?.payload;
                    if (item) {
                      openDrilldownFromJamaah(
                        `Jama'ah ${formatKelompokDisplayName(item.namaKelompok)}`,
                        filteredJamaah.filter((j) => j.kelompokId === item.kelompokId)
                      );
                    }
                  }}
                >
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="namaKelompok" fontSize={9} angle={-25} textAnchor="end" height={60} />
                  <YAxis fontSize={11} allowDecimals={false} />
                  <Tooltip />
                  <Bar dataKey="aktif" name="Jama'ah Aktif" fill="#10b981" cursor="pointer" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>
        </div>
      )}

      {/* ===================================================================== */}
      {/* C. STATISTIK USIA, JENIS KELAMIN & PENDIDIKAN                         */}
      {/* ===================================================================== */}
      {showDemografiPendidikan && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

            {/* Chart 2: Pie Komposisi 5 Kategori Usia (klik untuk rincian) */}
            <Card className="p-5 rounded-2xl border-slate-200 space-y-2">
              <CardHeader className="p-0">
                <CardTitle className="text-sm font-bold">5. Komposisi 5 Kategori Usia (Klik Slice untuk Rincian)</CardTitle>
              </CardHeader>
              <div className="h-[240px]">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={analytics.komposisiUsia}
                      dataKey="jumlah"
                      nameKey="kategori"
                      cx="50%"
                      cy="50%"
                      outerRadius={80}
                      label
                      onClick={(entry: { kategori?: string }) => {
                        if (entry?.kategori) {
                          openDrilldownFromJamaah(
                            `Kategori Usia: ${entry.kategori}`,
                            filteredJamaah.filter((j) => j.kategoriUsia === entry.kategori)
                          );
                        }
                      }}
                    >
                      {analytics.komposisiUsia.map((_, i) => (
                        <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} cursor="pointer" />
                      ))}
                    </Pie>
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            </Card>

            {/* Chart 3: Pie Komposisi Jenis Kelamin */}
            <Card className="p-5 rounded-2xl border-slate-200 space-y-2">
              <CardHeader className="p-0">
                <CardTitle className="text-sm font-bold">6. Komposisi Laki-laki &amp; Perempuan</CardTitle>
              </CardHeader>
              <div className="h-[230px]">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={analytics.komposisiGender}
                      dataKey="jumlah"
                      nameKey="gender"
                      cx="50%"
                      cy="50%"
                      outerRadius={78}
                      label
                      onClick={(entry: { gender?: string }) => {
                        if (entry?.gender) {
                          openDrilldownFromJamaah(
                            `Jama'ah ${entry.gender}`,
                            filteredJamaah.filter((j) => j.jenisKelamin === entry.gender)
                          );
                        }
                      }}
                    >
                      <Cell fill="#3b82f6" cursor="pointer" />
                      <Cell fill="#ec4899" cursor="pointer" />
                    </Pie>
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            </Card>

            {/* Chart 5: Stacked Bar Perbandingan Pendidikan */}
            <Card className="p-5 rounded-2xl border-slate-200 space-y-2">
              <CardHeader className="p-0">
                <CardTitle className="text-sm font-bold">7. Statistik &amp; Kelengkapan Pendidikan</CardTitle>
              </CardHeader>
              <div className="h-[230px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={analytics.statistikPendidikan}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="jenjang" fontSize={10} />
                    <YAxis fontSize={11} allowDecimals={false} />
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar dataKey="terisi" stackId="a" name="Data Sekolah/Kelas Terisi" fill="#10b981" />
                    <Bar dataKey="belumDiisi" stackId="a" name="Belum Diisi" fill="#cbd5e1" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>
        </div>
      )}

      {/* Interactive Chart Drilldown Modal */}
      <Dialog open={!!drilldownTitle} onOpenChange={(o) => !o && setDrilldownTitle("")}>
        <DialogContent className="sm:max-w-lg rounded-2xl max-h-[80dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{drilldownTitle}</DialogTitle>
            <DialogDescription className="text-xs">
              Rincian data sumber ({drilldownItems.length} entri) sesuai filter &amp; hak akses Anda.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 text-xs">
            {drilldownItems.length === 0 ? (
              <p className="text-center text-slate-400 py-6">Tidak ada data pada segmen ini.</p>
            ) : (
              drilldownItems.map((it, idx) => (
                <div key={idx} className="p-2.5 bg-slate-50 rounded-xl border flex items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-slate-900">{it.label}</div>
                    <div className="text-slate-500">{it.sub}</div>
                  </div>
                  {it.badge && <Badge variant="outline" className="text-[10px]">{it.badge}</Badge>}
                </div>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
