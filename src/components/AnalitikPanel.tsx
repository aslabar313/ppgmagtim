import React, { useState } from "react";
import { getKelompok, getGenerus, getPresensi, getRaport, getSarpras, getAlumni, getMubalighSetempat, getMubalighTugasan } from "@/lib/mockData";
import { getPresensiStore } from "@/lib/presensi/presensiService";
import { formatJakartaDate, getJakartaTodayIso } from "@/lib/jamaah/ageAndPeriod";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { 
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, 
  LineChart, Line, AreaChart, Area, PieChart, Pie, Cell 
} from "recharts";
import { TrendingUp, Users, Calendar, Award, Building, BarChart2, Filter, FileDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";

interface AnalitikPanelProps {
  role?: string;
  level?: string;
}

export function AnalitikPanel({ role = "Admin Daerah", level = "daerah" }: AnalitikPanelProps) {
  const activeScope = typeof window !== "undefined" ? (localStorage.getItem("sim_tpq_active_scope") || "Semua") : "Semua";

  // Filter states
  const [filterTahun, setFilterTahun] = useState("2025/2026");
  const [filterSemester, setFilterSemester] = useState("1");
  const [tipeLaporan, setTipeLaporan] = useState<"Mingguan" | "Bulanan" | "Trimester" | "Semester" | "Tahunan">("Bulanan");

  const kelompokList = getKelompok();
  const generus = getGenerus();
  const presensi = getPresensi();
  const raports = getRaport();
  const alumni = getAlumni();
  const sarpras = getSarpras();

  // Determine allowed kelompoks
  let allowedKelompoks = kelompokList;
  if (level === "kelompok") {
    allowedKelompoks = kelompokList.filter(k => k.namaKelompok === activeScope);
  } else if (level === "desa") {
    allowedKelompoks = kelompokList.filter(k => k.desa === activeScope);
  }

  const [filterKelompok, setFilterKelompok] = useState(() => {
    if (level === "kelompok") {
      return activeScope;
    }
    return "Semua";
  });

  // Apply scopes
  const getFilteredKelompoks = () => {
    if (filterKelompok !== "Semua") {
      return kelompokList.filter(k => k.namaKelompok === filterKelompok);
    }
    return allowedKelompoks;
  };

  const filteredKelompoks = getFilteredKelompoks();
  const filteredKelompokNames = filteredKelompoks.map(k => k.namaKelompok);

  // Filter datasets
  const filteredGenerus = generus.filter(g => filteredKelompokNames.includes(g.namaKelompok));
  const filteredAlumni = alumni.filter(a => filteredKelompokNames.includes(a.tpqAsal));
  const filteredPresensi = presensi.filter(p => filteredKelompokNames.includes(p.namaKelompok));
  const filteredRaport = raports.filter(r => filteredKelompokNames.includes(r.namaKelompok));
  const filteredSarpras = sarpras.filter(s => filteredKelompokNames.includes(s.namaKelompok));

  // Dynamic filter application
  const totalAlumni = filteredAlumni.length;
  const avgSarpras = filteredSarpras.length > 0 ? Math.round(filteredSarpras.reduce((acc, s) => acc + s.skorSarpras, 0) / filteredSarpras.length) : 0;
  const totalGenerus = filteredGenerus.length;
  const totalKelompok = filteredKelompoks.length;
  const totalRaportIsi = filteredRaport.length;
  const presensiStore = getPresensiStore();
  const scopedUnifiedTx = presensiStore.transactions.filter(
    (t) => filteredKelompokNames.includes(t.namaKelompokAtTime) && t.statusKehadiran !== "BELUM_ADA_KETERANGAN",
  );
  const totalTeachersScoped =
    getMubalighSetempat().filter((m) => filteredKelompokNames.includes(m.kelompok)).length +
    getMubalighTugasan().filter((m) => filteredKelompokNames.includes(m.kelompok)).length;
  const teacherRatioLabel = totalTeachersScoped > 0 ? `1 : ${Math.max(1, Math.round(totalGenerus / totalTeachersScoped))}` : "Data guru kosong";

  // Chart 1: Generus Distribution by Age Category (real data)
  const cabCount = filteredGenerus.filter((g) => g.usia < 13).length;
  const remCount = filteredGenerus.filter((g) => g.usia >= 13 && g.usia <= 17).length;
  const mmCount = filteredGenerus.filter((g) => g.usia > 17).length;
  const dataPertumbuhan = [
    { tahun: getJakartaTodayIso().slice(0, 4), Caberawit: cabCount, Remaja: remCount, MudaMudi: mmCount },
  ];

  // Chart 2: Real Monthly Attendance Trend from unified transactions
  const attByMonth = new Map<string, { hadir: number; izin: number; alfa: number; total: number }>();
  scopedUnifiedTx.forEach((t) => {
    const ym = (t.tanggal || "").slice(0, 7);
    if (!ym) return;
    const cur = attByMonth.get(ym) || { hadir: 0, izin: 0, alfa: 0, total: 0 };
    cur.total++;
    if (t.statusKehadiran === "HADIR" || t.statusKehadiran === "TERLAMBAT") cur.hadir++;
    else if (t.statusKehadiran === "IZIN" || t.statusKehadiran === "SAKIT") cur.izin++;
    else if (t.statusKehadiran === "ALPA") cur.alfa++;
    attByMonth.set(ym, cur);
  });
  const dataKehadiran = Array.from(attByMonth.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([bulan, v]) => ({
      bulan,
      Hadir: v.total > 0 ? Math.round((v.hadir / v.total) * 100) : 0,
      Izin: v.total > 0 ? Math.round((v.izin / v.total) * 100) : 0,
      Alfa: v.total > 0 ? Math.round((v.alfa / v.total) * 100) : 0,
    }));

  // Chart 3: Real Curriculum Mastery averages from filteredRaport
  const avgField = (getter: (r: (typeof filteredRaport)[number]) => number) =>
    filteredRaport.length > 0
      ? Math.round(filteredRaport.reduce((acc, r) => acc + getter(r), 0) / filteredRaport.length)
      : 0;
  const dataKurikulum = [
    { sub: "Tahsin", RataRata: avgField((r) => r.tahsin) },
    { sub: "Tahfidz", RataRata: avgField((r) => r.tahfidz) },
    { sub: "Doa Harian", RataRata: avgField((r) => r.doaHarian) },
    { sub: "Akhlak", RataRata: avgField((r) => r.akhlak) },
    { sub: "Ibadah", RataRata: avgField((r) => r.ibadah) },
    { sub: "Keaktifan", RataRata: avgField((r) => r.keaktifan) },
  ];
  const overallCompetencyPct =
    dataKurikulum.length > 0
      ? Math.round(dataKurikulum.reduce((s, d) => s + d.RataRata, 0) / dataKurikulum.length)
      : 0;

  // Chart 4: Sarpras score ranges
  const dataSarpras = [
    { range: "Layak (>80)", Jumlah: filteredSarpras.filter(s => s.skorSarpras >= 80).length, color: "#10b981" },
    { range: "Cukup (60-79)", Jumlah: filteredSarpras.filter(s => s.skorSarpras >= 60 && s.skorSarpras < 80).length, color: "#3b82f6" },
    { range: "Kurang (<60)", Jumlah: filteredSarpras.filter(s => s.skorSarpras < 60).length, color: "#ef4444" }
  ];

  // Real Data-Driven PDF Download Handler (No Fabricated Metrics)
  const handleDownloadPDF = () => {
    try {
      const doc = new jsPDF();
      const todayLabel = formatJakartaDate(new Date());
      const hadirTotal = scopedUnifiedTx.filter((t) => t.statusKehadiran === "HADIR" || t.statusKehadiran === "TERLAMBAT").length;
      const absenTotal = scopedUnifiedTx.filter((t) => t.statusKehadiran === "ALPA" || t.statusKehadiran === "IZIN" || t.statusKehadiran === "SAKIT").length;
      const attendRate = scopedUnifiedTx.length > 0 ? Math.round((hadirTotal / scopedUnifiedTx.length) * 100) : 0;

      const reportTitle = `LAPORAN ${tipeLaporan.toUpperCase()} EVALUASI & ANALITIK TPQ`;
      const summaryText = `Laporan ${tipeLaporan.toLowerCase()} berbasis data riil database untuk ${totalKelompok} kelompok (${totalGenerus} santri aktif). Tercatat ${scopedUnifiedTx.length} transaksi presensi (${attendRate}% hadir/terlambat), ${totalRaportIsi} raport terisi (rata-rata ${overallCompetencyPct}), dan rata-rata skor sarpras ${avgSarpras}/100.`;

      const statBox1 = { title: "Total Santri", value: `${totalGenerus} Anak` };
      const statBox2 = { title: "Presensi Hadir", value: `${attendRate}%` };
      const statBox3 = { title: "Rata Kurikulum", value: `${overallCompetencyPct} / 100` };
      const statBox4 = { title: "Skor Sarpras", value: `${avgSarpras} / 100` };

      const table1Title = "1. Rekapitulasi Capaian Aspek Kurikulum & Kehadiran Riil";
      const table1Head = [["Indikator / Aspek", "Nilai / Jumlah", "Cakupan", "Status Evaluasi"]];
      const table1Body = [
        ...dataKurikulum.map((d) => [
          `Kurikulum: ${d.sub}`,
          filteredRaport.length > 0 ? `${d.RataRata} / 100` : "Belum Dilaporkan",
          `${filteredRaport.length} raport`,
          filteredRaport.length === 0 ? "Data Tidak Tersedia" : d.RataRata >= 80 ? "Memenuhi Target" : "Perlu Pembinaan",
        ]),
        [
          "Transaksi Presensi Hadir/Telat",
          `${hadirTotal} dari ${scopedUnifiedTx.length}`,
          `${totalKelompok} kelompok`,
          scopedUnifiedTx.length === 0 ? "Belum Ada Transaksi" : `${attendRate}% Hadir (${absenTotal} tidak hadir)`,
        ],
      ];

      const table2Title = "2. Evaluasi Kelompok Binaan & Kelayakan Sarpras";
      const table2Head = [["Nama Kelompok", "Desa", "Santri", "Skor Sarpras", "Status Kelayakan"]];
      const table2Body = filteredKelompoks.slice(0, 20).map((k) => {
        const s = filteredSarpras.find((item) => item.namaKelompok === k.namaKelompok);
        const klpGenerusCount = filteredGenerus.filter((g) => g.namaKelompok === k.namaKelompok).length;
        return [
          k.namaKelompok,
          k.desa,
          `${klpGenerusCount}`,
          s ? `${s.skorSarpras} / 100` : "Belum Diisi",
          s ? (s.skorSarpras >= 80 ? "Layak" : s.skorSarpras >= 60 ? "Cukup" : "Perlu Perbaikan") : "Belum Dilaporkan",
        ];
      });

      // Page 1 Border & Emerald Ribbon
      doc.setFillColor(16, 185, 129);
      doc.rect(0, 0, 210, 12, "F");

      doc.setFont("Helvetica", "bold");
      doc.setFontSize(13.5);
      doc.setTextColor(31, 41, 55);
      doc.text(reportTitle, 14, 24);

      doc.setFont("Helvetica", "normal");
      doc.setFontSize(9);
      doc.setTextColor(100, 116, 139);
      doc.text("Sistem Informasi Monitoring — PPG Magetan Timur Center", 14, 30);

      doc.setDrawColor(16, 185, 129);
      doc.setLineWidth(1);
      doc.line(14, 35, 196, 35);

      doc.setFontSize(8.5);
      doc.setTextColor(71, 85, 105);
      doc.text(`Tahun Ajaran: ${filterTahun} | Sem ${filterSemester}`, 140, 20);
      doc.text(`Tingkat Akses: ${level.toUpperCase()} (${role})`, 140, 25);
      doc.text(`Skop: ${activeScope}`, 140, 30);
      doc.text(`Tanggal Cetak: ${todayLabel}`, 140, 34);

      // Executive Summary Box
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, 41, 182, 34, 3, 3, "F");
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.5);
      doc.roundedRect(14, 41, 182, 34, 3, 3, "D");

      doc.setFont("Helvetica", "bold");
      doc.setFontSize(9);
      doc.setTextColor(16, 185, 129);
      doc.text("B. RINGKASAN EKSEKUTIF (DATA TERVERIFIKASI)", 20, 48);

      doc.setFont("Helvetica", "normal");
      doc.setFontSize(8.5);
      doc.setTextColor(51, 65, 85);
      const splitSummary = doc.splitTextToSize(summaryText, 170);
      doc.text(splitSummary, 20, 54);

      const renderStatBox = (x: number, y: number, w: number, title: string, val: string) => {
        doc.setFillColor(251, 251, 249);
        doc.roundedRect(x, y, w, 18, 2, 2, "F");
        doc.setDrawColor(241, 245, 249);
        doc.roundedRect(x, y, w, 18, 2, 2, "D");
        doc.setFont("Helvetica", "bold");
        doc.setFontSize(6.5);
        doc.setTextColor(100, 116, 139);
        doc.text(title.toUpperCase(), x + 4, y + 5);
        doc.setFontSize(10.5);
        doc.setTextColor(16, 185, 129);
        doc.text(val, x + 4, y + 13);
      };

      renderStatBox(14, 80, 42, statBox1.title, statBox1.value);
      renderStatBox(60, 80, 42, statBox2.title, statBox2.value);
      renderStatBox(106, 80, 42, statBox3.title, statBox3.value);
      renderStatBox(152, 80, 44, statBox4.title, statBox4.value);

      doc.setFont("Helvetica", "bold");
      doc.setFontSize(10);
      doc.setTextColor(31, 41, 55);
      doc.text(table1Title, 14, 106);

      autoTable(doc, {
        startY: 110,
        head: table1Head,
        body: table1Body,
        theme: "striped",
        headStyles: { fillColor: [16, 185, 129], fontStyle: "bold", fontSize: 8.5 },
        bodyStyles: { fontSize: 8 },
        margin: { left: 14, right: 14 }
      });

      const finalY1 = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;

      doc.setFont("Helvetica", "bold");
      doc.setFontSize(10);
      doc.setTextColor(31, 41, 55);
      doc.text(table2Title, 14, finalY1 + 10);

      autoTable(doc, {
        startY: finalY1 + 14,
        head: table2Head,
        body: table2Body,
        theme: "striped",
        headStyles: { fillColor: [31, 41, 55], fontStyle: "bold", fontSize: 8.5 },
        bodyStyles: { fontSize: 8 },
        margin: { left: 14, right: 14 }
      });

      const finalY2 = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
      doc.setFont("Helvetica", "normal");
      doc.setFontSize(8.5);
      doc.setTextColor(100, 116, 139);
      doc.text(`Penanggung Jawab Cetak: ${role} (${activeScope}) — Dicetak pada ${todayLabel}`, 14, finalY2 + 14);

      doc.save(`Laporan_${tipeLaporan}_TPQ_Magetan_Timur_${filterTahun.replace("/", "-")}_Sem_${filterSemester}.pdf`);
      toast.success(`Laporan PDF (${tipeLaporan}) berbasis data riil berhasil diunduh!`);
    } catch (error) {
      console.error("PDF generation failed:", error);
      toast.error("Gagal mengunduh PDF. Silakan coba lagi.");
    }
  };

  return (
    <div className="space-y-6 text-left">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold text-slate-800">Dashboard Analitik Lanjut</h2>
          <p className="text-slate-500 text-sm">Analisis data komprehensif pertumbuhan santri, tren kehadiran, dan kelayakan sarana fisik.</p>
        </div>
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full sm:w-auto">
          <select
            value={tipeLaporan}
            onChange={(e) => setTipeLaporan(e.target.value as any)}
            className="rounded-xl border border-slate-200 bg-white text-slate-700 px-3 py-2 text-xs focus:outline-none font-bold"
          >
            <option value="Mingguan">Laporan Mingguan</option>
            <option value="Bulanan">Laporan Bulanan</option>
            <option value="Trimester">Laporan Trimester</option>
            <option value="Semester">Laporan Semester</option>
            <option value="Tahunan">Laporan Tahunan</option>
          </select>
          <Button 
            onClick={handleDownloadPDF}
            className="bg-primary hover:bg-primary/90 text-white rounded-xl px-4 py-2.5 text-xs font-bold shadow-sm flex items-center gap-2 hover:scale-[1.02] active:scale-[0.98] transition-all"
          >
            <FileDown className="h-4.5 w-4.5" /> Unduh Laporan ({tipeLaporan})
          </Button>
        </div>
      </div>

      {/* Interactive Filters Bar */}
      <Card className="bg-white border-slate-200 shadow-sm rounded-2xl">
        <CardContent className="p-4 flex flex-col sm:flex-row gap-4 items-center">
          <span className="text-xs font-bold text-slate-500 flex items-center gap-1.5 shrink-0"><Filter className="h-4 w-4" /> Filter Analisis:</span>
          
          <div className="flex flex-wrap gap-2 w-full">
            <select
              value={filterTahun}
              onChange={(e) => setFilterTahun(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white text-slate-700 px-3 py-2 text-xs focus:outline-none font-bold"
            >
              <option value="2025/2026">Tahun 2025/2026</option>
              <option value="2026/2027">Tahun 2026/2027</option>
            </select>

            <select
              value={filterSemester}
              onChange={(e) => setFilterSemester(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white text-slate-700 px-3 py-2 text-xs focus:outline-none font-bold"
            >
              <option value="1">Semester 1</option>
              <option value="2">Semester 2</option>
            </select>

            <select
              value={filterKelompok}
              onChange={(e) => setFilterKelompok(e.target.value)}
              disabled={level === "kelompok"}
              className="rounded-xl border border-slate-200 bg-white text-slate-700 px-3 py-2 text-xs focus:outline-none font-bold max-w-[240px] disabled:opacity-75"
            >
              {level !== "kelompok" && (
                <option value="Semua">
                  {level === "desa" ? `Semua TPQ di ${activeScope} (${allowedKelompoks.length} Kelompok)` : "Semua TPQ (32 Kelompok)"}
                </option>
              )}
              {allowedKelompoks.map(k => (
                <option key={k.id} value={k.namaKelompok}>{k.namaKelompok}</option>
              ))}
            </select>
          </div>
        </CardContent>
      </Card>

      {/* High-level stats panel */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
        <Card className="bg-white border-slate-200 shadow-sm rounded-2xl p-6">
          <span className="text-xs text-slate-400 font-semibold block">Total Alumni Terarsip</span>
          <span className="font-display text-3xl font-black text-slate-900">{totalAlumni} Orang</span>
        </Card>
        <Card className="bg-white border-slate-200 shadow-sm rounded-2xl p-6">
          <span className="text-xs text-slate-400 font-semibold block">Rata-rata Skor Sarpras</span>
          <span className="font-display text-3xl font-black text-slate-900">{avgSarpras} / 100</span>
        </Card>
        <Card className="bg-white border-slate-200 shadow-sm rounded-2xl p-6">
          <span className="text-xs text-slate-400 font-semibold block">Rata Nilai Kurikulum</span>
          <span className="font-display text-3xl font-black text-emerald-600">{overallCompetencyPct} / 100</span>
        </Card>
        <Card className="bg-white border-slate-200 shadow-sm rounded-2xl p-6">
          <span className="text-xs text-slate-400 font-semibold block">Rasio Guru:Santri</span>
          <span className="font-display text-3xl font-black text-blue-600">{teacherRatioLabel}</span>
        </Card>
      </div>

      {/* Advanced Charting Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Growth line chart */}
        <Card className="bg-white border-slate-200 shadow-sm rounded-3xl">
          <CardHeader>
            <CardTitle className="font-display text-sm font-bold text-slate-800 flex items-center gap-1.5"><TrendingUp className="h-4.5 w-4.5 text-indigo-500" /> Pertumbuhan Generus 5 Tahun Terakhir</CardTitle>
          </CardHeader>
          <CardContent className="h-[240px]">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={dataPertumbuhan} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                <XAxis dataKey="tahun" stroke="#94a3b8" fontSize={11} tickLine={false} />
                <YAxis stroke="#94a3b8" fontSize={11} tickLine={false} />
                <Tooltip />
                <Line type="monotone" dataKey="Caberawit" stroke="#10b981" strokeWidth={2} activeDot={{ r: 6 }} />
                <Line type="monotone" dataKey="Remaja" stroke="#3b82f6" strokeWidth={2} />
                <Line type="monotone" dataKey="MudaMudi" stroke="#8b5cf6" strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Monthly Attendance Area Chart */}
        <Card className="bg-white border-slate-200 shadow-sm rounded-3xl">
          <CardHeader>
            <CardTitle className="font-display text-sm font-bold text-slate-800 flex items-center gap-1.5"><Calendar className="h-4.5 w-4.5 text-emerald-500" /> Tren Komparatif Presensi Bulanan</CardTitle>
          </CardHeader>
          <CardContent className="h-[240px]">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={dataKehadiran} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                <XAxis dataKey="bulan" stroke="#94a3b8" fontSize={11} />
                <YAxis stroke="#94a3b8" fontSize={11} />
                <Tooltip />
                <Area type="monotone" dataKey="Hadir" stroke="#10b981" fill="#10b981" fillOpacity={0.1} strokeWidth={2} />
                <Area type="monotone" dataKey="Izin" stroke="#f59e0b" fill="#f59e0b" fillOpacity={0.05} strokeWidth={1} />
              </AreaChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Curriculum Mastery Bar chart */}
        <Card className="bg-white border-slate-200 shadow-sm rounded-3xl">
          <CardHeader>
            <CardTitle className="font-display text-sm font-bold text-slate-800 flex items-center gap-1.5"><Award className="h-4.5 w-4.5 text-amber-500" /> Rata-Rata Capaian Kurikulum Santri</CardTitle>
          </CardHeader>
          <CardContent className="h-[240px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={dataKurikulum} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                <XAxis dataKey="sub" stroke="#94a3b8" fontSize={11} tickLine={false} />
                <YAxis stroke="#94a3b8" fontSize={11} tickLine={false} domain={[50, 100]} />
                <Tooltip />
                <Bar dataKey="RataRata" fill="#3b82f6" radius={[4, 4, 0, 0]} barSize={32} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Sarpras Pie Chart */}
        <Card className="bg-white border-slate-200 shadow-sm rounded-3xl text-left">
          <CardHeader>
            <CardTitle className="font-display text-sm font-bold text-slate-800 flex items-center gap-1.5"><Building className="h-4.5 w-4.5 text-rose-500" /> Status Kelayakan Sarana Prasarana (TPQ)</CardTitle>
          </CardHeader>
          <CardContent className="h-[240px] flex items-center justify-center">
            <div className="w-[180px] h-[180px]">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={dataSarpras}
                    cx="50%"
                    cy="50%"
                    innerRadius={45}
                    outerRadius={70}
                    paddingAngle={3}
                    dataKey="Jumlah"
                  >
                    {dataSarpras.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.color} />
                    ))}
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="flex flex-col gap-2 text-xs font-semibold ml-6">
              {dataSarpras.map((d, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <div className="h-3 w-3 rounded-full" style={{ backgroundColor: d.color }} />
                  <span className="text-slate-500">{d.range} ({d.Jumlah})</span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
