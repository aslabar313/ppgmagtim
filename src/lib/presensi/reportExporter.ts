// ============================================================================
// PRESENSI KEHADIRAN — REAL PDF & EXCEL REPORT GENERATOR
// Mendukung laporan per kegiatan, per desa, per kelompok, per individu,
// serta periode harian, mingguan, bulanan, tahunan, dan kustom.
// ============================================================================

import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import * as XLSX from "xlsx";
import { triggerBrowserDownload } from "../jamaah/actorClient";
import {
  filterDashboardTransactions,
  formatDateDDMMYYYY,
  getPresensiStore,
  recordExportAudit,
} from "./presensiService";
import type { PresensiActor } from "./rbac";
import {
  ATTENDANCE_STATUS_LABELS,
  type AttendanceTransaction,
  type PresensiDashboardFilter,
} from "./types";

export type AttendanceReportScopeMode =
  "PER_KEGIATAN" | "PER_DESA" | "PER_KELOMPOK" | "PER_INDIVIDU";

export interface GeneratedReportResult {
  ok: boolean;
  bytes?: Uint8Array;
  filename?: string;
  rowCount?: number;
  error?: string;
}

function resolveGroupBreakdown(transactions: AttendanceTransaction[]) {
  const byGroup = new Map<
    string,
    {
      desa: string;
      kelompok: string;
      hadir: number;
      terlambat: number;
      izin: number;
      sakit: number;
      alpa: number;
      total: number;
    }
  >();

  transactions.forEach((tx) => {
    const key = `${tx.namaDesaAtTime || "-"}::${tx.namaKelompokAtTime}`;
    const current = byGroup.get(key) || {
      desa: tx.namaDesaAtTime || "-",
      kelompok: tx.namaKelompokAtTime,
      hadir: 0,
      terlambat: 0,
      izin: 0,
      sakit: 0,
      alpa: 0,
      total: 0,
    };
    current.total++;
    if (tx.statusKehadiran === "HADIR") current.hadir++;
    else if (tx.statusKehadiran === "TERLAMBAT") current.terlambat++;
    else if (tx.statusKehadiran === "IZIN") current.izin++;
    else if (tx.statusKehadiran === "SAKIT") current.sakit++;
    else if (tx.statusKehadiran === "ALPA") current.alpa++;
    byGroup.set(key, current);
  });

  return Array.from(byGroup.values()).sort((a, b) =>
    `${a.desa}-${a.kelompok}`.localeCompare(`${b.desa}-${b.kelompok}`),
  );
}

export function generateAttendanceExcelBytes(
  actor: PresensiActor,
  filter: PresensiDashboardFilter,
  scopeMode: AttendanceReportScopeMode,
): GeneratedReportResult {
  if (!actor.permissions.canExportReports) {
    return { ok: false, error: "Peran Anda tidak memiliki izin mengunduh laporan Excel." };
  }

  const store = getPresensiStore();
  const eventMap = new Map(store.events.map((e) => [e.id, e]));
  const { events, transactions, summary } = filterDashboardTransactions(actor, filter);

  const wb = XLSX.utils.book_new();
  const activeEvt = filter.eventId ? eventMap.get(filter.eventId) : events[0];
  const hadirTotal = summary.hadir + summary.terlambat;
  const tidakHadirTotal = summary.izin + summary.sakit + summary.alpa + summary.belumPresensi;
  const execSummaryText =
    summary.totalTarget === 0
      ? "Belum ada data sasaran peserta untuk periode/filter yang dipilih."
      : `Tercatat ${hadirTotal} dari ${summary.totalTarget} target peserta hadir/terlambat (${summary.persentaseKehadiran}%). Tidak hadir: ${tidakHadirTotal} (Izin: ${summary.izin}, Sakit: ${summary.sakit}, Alpa: ${summary.alpa}, Belum Presensi: ${summary.belumPresensi}).`;

  // Sheet 1: Identitas & Ringkasan Eksekutif (Struktur A, B, D, E, F)
  const summaryRows: (string | number)[][] = [
    ["LAPORAN PRESENSI KEHADIRAN — PPG MAGETAN TIMUR CENTER"],
    [],
    ["A. IDENTITAS LAPORAN", "DETAIL"],
    ["Nama Laporan", `Laporan Presensi (${scopeMode.replace("_", " ")})`],
    [
      "Nama Program / Kegiatan",
      activeEvt ? (activeEvt.catalogSnapshotNama || activeEvt.namaKegiatan) : `Gabungan ${events.length} Kegiatan`,
    ],
    [
      "Tanggal Kegiatan",
      activeEvt
        ? `${formatDateDDMMYYYY(activeEvt.tanggal)}${activeEvt.isOvernight && activeEvt.tanggalSelesai ? ` s/d ${formatDateDDMMYYYY(activeEvt.tanggalSelesai)}` : ""}`
        : `${formatDateDDMMYYYY(filter.startDate)} s.d. ${formatDateDDMMYYYY(filter.endDate)}`,
    ],
    [
      "Jam Mulai & Selesai (WIB)",
      activeEvt ? `${activeEvt.waktuMulai} - ${activeEvt.waktuSelesai} WIB` : "-",
    ],
    ["Periode Filter", `${formatDateDDMMYYYY(filter.startDate)} s.d. ${formatDateDDMMYYYY(filter.endDate)} (${filter.periodType})`],
    ["Tingkat Kegiatan", activeEvt?.cakupan || actor.scopeType],
    ["Desa", activeEvt?.desaName || actor.desaName || "-"],
    ["Kelompok", activeEvt?.kelompokName || actor.kelompokName || "-"],
    ["Penanggung Jawab / Pencetak", `${activeEvt?.penanggungJawab || actor.username} (${actor.rawRole})`],
    [],
    ["B. RINGKASAN EKSEKUTIF", execSummaryText],
    [],
    ["C. METRIK REKAPITULASI", "JUMLAH"],
    ["Total Peserta Terdaftar", summary.totalTarget],
    ["Jumlah Hadir (Total Hadir + Terlambat)", hadirTotal],
    ["Hadir Tepat Waktu", summary.hadir],
    ["Terlambat", summary.terlambat],
    ["Jumlah Tidak Hadir (Izin/Sakit/Alpa/Belum)", tidakHadirTotal],
    ["Izin", summary.izin],
    ["Sakit", summary.sakit],
    ["Alpa", summary.alpa],
    ["Belum Presensi / Belum Dilaporkan", summary.belumPresensi],
    ["Persentase Kehadiran (%)", summary.persentaseKehadiran],
    [],
    ["METODE PRESENSI", "JUMLAH TRANSAKSI"],
    ["MANUAL", summary.byMethod.MANUAL],
    ["RFID", summary.byMethod.RFID],
    ["FACE_RECOGNITION", summary.byMethod.FACE_RECOGNITION],
    [],
    ["D. ANALISIS & EVALUASI", summary.totalTarget > 0 ? (summary.persentaseKehadiran >= 80 ? "Capaian kehadiran baik (>= 80%)." : "Capaian kehadiran di bawah target 80%, perlu pembinaan.") : "Data tidak tersedia untuk periode ini."],
    ["E. TINDAK LANJUT", summary.belumPresensi > 0 ? `Terdapat ${summary.belumPresensi} peserta belum tercatat; lakukan konfirmasi/finalisasi.` : summary.alpa > 0 ? `Tindak lanjuti ${summary.alpa} peserta berstatus ALPA oleh pengurus wilayah.` : "Administrasi presensi lengkap."],
    ["F. PENUTUP", "Dokumen laporan resmi dihasilkan langsung dari database terpadu PPG Magtim tanpa rekayasa angka."],
  ];
  const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
  wsSummary["!cols"] = [{ wch: 36 }, { wch: 76 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, "Ringkasan Eksekutif");

  // Sheet 2: Rekap Terstruktur (menyesuaikan scopeMode)
  if (scopeMode === "PER_DESA") {
    const byDesa = new Map<string, { desa: string; hadir: number; terlambat: number; izin: number; sakit: number; alpa: number; total: number }>();
    transactions.forEach((tx) => {
      const dName = tx.namaDesaAtTime || "-";
      const cur = byDesa.get(dName) || { desa: dName, hadir: 0, terlambat: 0, izin: 0, sakit: 0, alpa: 0, total: 0 };
      cur.total++;
      if (tx.statusKehadiran === "HADIR") cur.hadir++;
      else if (tx.statusKehadiran === "TERLAMBAT") cur.terlambat++;
      else if (tx.statusKehadiran === "IZIN") cur.izin++;
      else if (tx.statusKehadiran === "SAKIT") cur.sakit++;
      else if (tx.statusKehadiran === "ALPA") cur.alpa++;
      byDesa.set(dName, cur);
    });
    const desaRows = Array.from(byDesa.values()).sort((a, b) => a.desa.localeCompare(b.desa));
    const desaSheetRows: (string | number)[][] = [
      ["Desa Internal", "Hadir", "Terlambat", "Izin", "Sakit", "Alpa", "Total Tercatat", "% Hadir"],
      ...desaRows.map((d) => [
        d.desa, d.hadir, d.terlambat, d.izin, d.sakit, d.alpa, d.total,
        d.total > 0 ? Math.round(((d.hadir + d.terlambat) / d.total) * 100) : 0,
      ]),
    ];
    const wsDesa = XLSX.utils.aoa_to_sheet(desaSheetRows);
    wsDesa["!cols"] = [{ wch: 24 }, { wch: 10 }, { wch: 12 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 14 }, { wch: 12 }];
    wsDesa["!autofilter"] = { ref: `A1:H${Math.max(1, desaSheetRows.length)}` };
    XLSX.utils.book_append_sheet(wb, wsDesa, "Rekap Per Desa");
  } else if (scopeMode === "PER_INDIVIDU") {
    const byIndividu = new Map<string, { nis: string; nama: string; desa: string; klp: string; hadir: number; telat: number; izin: number; sakit: number; alpa: number; total: number }>();
    transactions.forEach((tx) => {
      const cur = byIndividu.get(tx.participantId) || {
        nis: tx.participantNis,
        nama: tx.participantName,
        desa: tx.namaDesaAtTime || "-",
        klp: tx.namaKelompokAtTime,
        hadir: 0, telat: 0, izin: 0, sakit: 0, alpa: 0, total: 0,
      };
      cur.total++;
      if (tx.statusKehadiran === "HADIR") cur.hadir++;
      else if (tx.statusKehadiran === "TERLAMBAT") cur.telat++;
      else if (tx.statusKehadiran === "IZIN") cur.izin++;
      else if (tx.statusKehadiran === "SAKIT") cur.sakit++;
      else if (tx.statusKehadiran === "ALPA") cur.alpa++;
      byIndividu.set(tx.participantId, cur);
    });
    const indRows = Array.from(byIndividu.values()).sort((a, b) => a.nama.localeCompare(b.nama));
    const indSheetRows: (string | number)[][] = [
      ["NIS", "Nama Peserta", "Desa", "Kelompok", "Hadir", "Terlambat", "Izin", "Sakit", "Alpa", "Total Sesi", "% Hadir"],
      ...indRows.map((p) => [
        p.nis, p.nama, p.desa, p.klp, p.hadir, p.telat, p.izin, p.sakit, p.alpa, p.total,
        p.total > 0 ? Math.round(((p.hadir + p.telat) / p.total) * 100) : 0,
      ]),
    ];
    const wsInd = XLSX.utils.aoa_to_sheet(indSheetRows);
    wsInd["!cols"] = [{ wch: 16 }, { wch: 26 }, { wch: 18 }, { wch: 22 }, { wch: 10 }, { wch: 12 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 12 }, { wch: 12 }];
    wsInd["!autofilter"] = { ref: `A1:K${Math.max(1, indSheetRows.length)}` };
    XLSX.utils.book_append_sheet(wb, wsInd, "Rekap Per Individu");
  } else {
    const groupRows = resolveGroupBreakdown(transactions);
    const groupSheetRows: (string | number)[][] = [
      [
        "Desa Internal",
        "Kelompok",
        "Hadir",
        "Terlambat",
        "Izin",
        "Sakit",
        "Alpa",
        "Total",
        "% Hadir",
      ],
      ...groupRows.map((g) => {
        const pct = g.total > 0 ? Math.round(((g.hadir + g.terlambat) / g.total) * 100) : 0;
        return [
          g.desa,
          g.kelompok,
          g.hadir,
          g.terlambat,
          g.izin,
          g.sakit,
          g.alpa,
          g.total,
          pct,
        ];
      }),
    ];
    const wsGroup = XLSX.utils.aoa_to_sheet(groupSheetRows);
    wsGroup["!cols"] = [
      { wch: 18 },
      { wch: 24 },
      { wch: 10 },
      { wch: 12 },
      { wch: 10 },
      { wch: 10 },
      { wch: 10 },
      { wch: 10 },
      { wch: 12 },
    ];
    wsGroup["!autofilter"] = { ref: `A1:I${Math.max(1, groupSheetRows.length)}` };
    XLSX.utils.book_append_sheet(wb, wsGroup, "Rekap Wilayah");
  }

  // Sheet 3: Lampiran Detail Transaksi Presensi
  const detailRows: (string | number)[][] = [
    [
      "No",
      "Tanggal",
      "Kegiatan",
      "NIS",
      "Nama Peserta",
      "Desa",
      "Kelompok",
      "Kategori",
      "Status",
      "Metode",
      "Waktu Tap",
      "Terlambat (Menit)",
      "Petugas",
      "Keterangan / Koreksi",
    ],
    ...transactions.map((tx, idx) => {
      const evt = eventMap.get(tx.eventId);
      return [
        idx + 1,
        formatDateDDMMYYYY(tx.tanggal),
        evt?.catalogSnapshotNama || evt?.namaKegiatan || tx.eventId,
        tx.participantNis,
        tx.participantName,
        tx.namaDesaAtTime || "-",
        tx.namaKelompokAtTime,
        tx.kategoriUsiaAtTime,
        ATTENDANCE_STATUS_LABELS[tx.statusKehadiran],
        tx.attendanceMethod,
        tx.waktuTap || "-",
        tx.menitTerlambat,
        tx.petugasUserId || "-",
        tx.correctionNote ? `${tx.keterangan} [Koreksi: ${tx.correctionNote}]` : tx.keterangan,
      ];
    }),
  ];
  const wsDetail = XLSX.utils.aoa_to_sheet(detailRows);
  wsDetail["!cols"] = [
    { wch: 5 },
    { wch: 12 },
    { wch: 26 },
    { wch: 15 },
    { wch: 24 },
    { wch: 16 },
    { wch: 20 },
    { wch: 15 },
    { wch: 14 },
    { wch: 16 },
    { wch: 10 },
    { wch: 12 },
    { wch: 14 },
    { wch: 28 },
  ];
  wsDetail["!autofilter"] = { ref: `A1:N${Math.max(1, detailRows.length)}` };
  XLSX.utils.book_append_sheet(wb, wsDetail, "Lampiran Detail");

  const buffer = XLSX.write(wb, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
  const bytes = new Uint8Array(buffer);
  const filename = `laporan_presensi_${scopeMode.toLowerCase()}_${filter.startDate}_${filter.endDate}.xlsx`;

  recordExportAudit(
    actor,
    "EXCEL",
    `Ekspor Excel (${scopeMode}) periode ${filter.startDate}..${filter.endDate} (${transactions.length} baris).`,
  );
  return { ok: true, bytes, filename, rowCount: transactions.length };
}

export function generateAttendancePdfBytes(
  actor: PresensiActor,
  filter: PresensiDashboardFilter,
  scopeMode: AttendanceReportScopeMode,
): GeneratedReportResult {
  if (!actor.permissions.canExportReports) {
    return { ok: false, error: "Peran Anda tidak memiliki izin mengunduh laporan PDF." };
  }

  const store = getPresensiStore();
  const eventMap = new Map(store.events.map((e) => [e.id, e]));
  const { events, transactions, summary } = filterDashboardTransactions(actor, filter);

  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  doc.setFontSize(13);
  doc.text("LAPORAN PRESENSI KEHADIRAN — PPG MAGETAN TIMUR CENTER", 14, 14);
  doc.setFontSize(8.5);

  const activeEvt = filter.eventId ? eventMap.get(filter.eventId) : events[0];
  doc.text(
    `A. Identitas: ${scopeMode.replace("_", " ")} | Tingkat: ${activeEvt?.cakupan || actor.scopeType} | Desa/Kelompok: ${activeEvt?.desaName || "-"} / ${activeEvt?.kelompokName || "-"} | Jadwal: ${activeEvt ? `${formatDateDDMMYYYY(activeEvt.tanggal)} (${activeEvt.waktuMulai}-${activeEvt.waktuSelesai} WIB)` : `${formatDateDDMMYYYY(filter.startDate)} s.d. ${formatDateDDMMYYYY(filter.endDate)}`} | PJ: ${activeEvt?.penanggungJawab || actor.username}`,
    14,
    20,
  );
  const hadirTotal = summary.hadir + summary.terlambat;
  const tidakHadirTotal = summary.izin + summary.sakit + summary.alpa + summary.belumPresensi;
  doc.text(
    `B. Ringkasan Eksekutif: Terdaftar ${summary.totalTarget}, Hadir ${hadirTotal} (${summary.persentaseKehadiran}%), Tidak Hadir ${tidakHadirTotal}. Kegiatan: ${activeEvt && filter.eventId ? (activeEvt.catalogSnapshotNama || activeEvt.namaKegiatan) : `${events.length} kegiatan terfilter`}.`,
    14,
    25,
  );

  autoTable(doc, {
    startY: 29,
    head: [
      [
        "Sasaran",
        "Hadir",
        "Terlambat",
        "Izin",
        "Sakit",
        "Alpa",
        "Belum Presensi",
        "% Kehadiran",
        "Manual",
        "RFID",
        "Face",
      ],
    ],
    body: [
      [
        summary.totalTarget,
        summary.hadir,
        summary.terlambat,
        summary.izin,
        summary.sakit,
        summary.alpa,
        summary.belumPresensi,
        `${summary.persentaseKehadiran}%`,
        summary.byMethod.MANUAL,
        summary.byMethod.RFID,
        summary.byMethod.FACE_RECOGNITION,
      ],
    ],
    styles: { fontSize: 8 },
    headStyles: { fillColor: [16, 185, 129] },
  });

  const afterSummaryY =
    (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY || 50;

  doc.setFontSize(8.5);
  const evalText =
    summary.totalTarget === 0
      ? "D. Analisis: Data sasaran tidak tersedia pada filter ini. E. Tindak Lanjut: Pastikan kegiatan memiliki peserta sasaran aktif."
      : `D. Analisis: Tingkat kehadiran ${summary.persentaseKehadiran}% (${summary.persentaseKehadiran >= 80 ? "memenuhi target" : "perlu pembinaan"}). E. Tindak Lanjut: ${summary.belumPresensi > 0 ? `${summary.belumPresensi} peserta belum tercatat; selesaikan finalisasi.` : "Data presensi lengkap."}`;
  doc.text(evalText, 14, afterSummaryY + 5);

  autoTable(doc, {
    startY: afterSummaryY + 9,
    head: [
      [
        "No",
        "Tanggal",
        "Kegiatan",
        "Nama Peserta",
        "Kelompok",
        "Status",
        "Metode",
        "Tap",
        "Keterangan",
      ],
    ],
    body: transactions.map((tx, idx) => [
      idx + 1,
      formatDateDDMMYYYY(tx.tanggal),
      eventMap.get(tx.eventId)?.catalogSnapshotNama || eventMap.get(tx.eventId)?.namaKegiatan || tx.eventId,
      tx.participantName,
      tx.namaKelompokAtTime,
      ATTENDANCE_STATUS_LABELS[tx.statusKehadiran],
      tx.attendanceMethod,
      tx.waktuTap || "-",
      tx.correctionNote ? `${tx.keterangan} [Koreksi]` : tx.keterangan || "-",
    ]),
    styles: { fontSize: 7.5 },
    headStyles: { fillColor: [15, 23, 42] },
  });

  const arrayBuffer = doc.output("arraybuffer");
  const bytes = new Uint8Array(arrayBuffer);
  const filename = `laporan_presensi_${scopeMode.toLowerCase()}_${filter.startDate}_${filter.endDate}.pdf`;

  recordExportAudit(
    actor,
    "PDF",
    `Ekspor PDF (${scopeMode}) periode ${filter.startDate}..${filter.endDate} (${transactions.length} baris).`,
  );
  return { ok: true, bytes, filename, rowCount: transactions.length };
}

export function downloadAttendanceExcel(
  actor: PresensiActor,
  filter: PresensiDashboardFilter,
  scopeMode: AttendanceReportScopeMode,
): GeneratedReportResult {
  const res = generateAttendanceExcelBytes(actor, filter, scopeMode);
  if (res.ok && res.bytes && res.filename) {
    triggerBrowserDownload(
      res.bytes,
      res.filename,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
  }
  return res;
}

export function downloadAttendancePdf(
  actor: PresensiActor,
  filter: PresensiDashboardFilter,
  scopeMode: AttendanceReportScopeMode,
): GeneratedReportResult {
  const res = generateAttendancePdfBytes(actor, filter, scopeMode);
  if (res.ok && res.bytes && res.filename) {
    triggerBrowserDownload(res.bytes, res.filename, "application/pdf");
  }
  return res;
}
