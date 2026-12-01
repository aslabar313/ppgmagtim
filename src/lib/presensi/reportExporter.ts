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

  // Sheet 1: Ringkasan
  const summaryRows: (string | number)[][] = [
    ["LAPORAN PRESENSI KEHADIRAN — PPG MAGETAN TIMUR CENTER"],
    ["Mode Laporan", scopeMode],
    ["Periode", `${filter.startDate} s.d. ${filter.endDate} (${filter.periodType})`],
    ["Dicetak Oleh", `${actor.username} (${actor.rawRole} - ${actor.scopeLabel})`],
    ["Jumlah Kegiatan Terfilter", events.length],
    [],
    ["METRIK REKAPITULASI", "JUMLAH"],
    ["Total Sasaran / Tercatat", summary.totalTarget],
    ["Hadir", summary.hadir],
    ["Terlambat", summary.terlambat],
    ["Izin", summary.izin],
    ["Sakit", summary.sakit],
    ["Alpa", summary.alpa],
    ["Belum Presensi", summary.belumPresensi],
    ["Persentase Kehadiran (%)", `${summary.persentaseKehadiran}%`],
    [],
    ["METODE PRESENSI", "JUMLAH TRANSAKSI"],
    ["MANUAL", summary.byMethod.MANUAL],
    ["RFID", summary.byMethod.RFID],
    ["FACE_RECOGNITION", summary.byMethod.FACE_RECOGNITION],
  ];
  const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
  wsSummary["!cols"] = [{ wch: 32 }, { wch: 48 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, "Ringkasan");

  // Sheet 2: Rekap per Desa / Kelompok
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
        `${pct}%`,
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
  XLSX.utils.book_append_sheet(wb, wsGroup, "Rekap Wilayah");

  // Sheet 3: Detail Transaksi Presensi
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
        tx.tanggal,
        evt?.namaKegiatan || tx.eventId,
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
  XLSX.utils.book_append_sheet(wb, wsDetail, "Detail Presensi");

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
  doc.setFontSize(14);
  doc.text("LAPORAN PRESENSI KEHADIRAN — PPG MAGETAN TIMUR CENTER", 14, 15);
  doc.setFontSize(9);
  doc.text(
    `Mode: ${scopeMode} | Periode: ${filter.startDate} s.d. ${filter.endDate} (${filter.periodType}) | Dicetak oleh: ${actor.username} (${actor.rawRole})`,
    14,
    21,
  );

  const activeEvt = filter.eventId ? eventMap.get(filter.eventId) : events[0];
  if (activeEvt && filter.eventId) {
    doc.text(
      `Kegiatan: ${activeEvt.namaKegiatan} (${activeEvt.jenisKegiatanNama}) | Lokasi: ${activeEvt.lokasi} | Cakupan: ${activeEvt.cakupan}`,
      14,
      26,
    );
  }

  autoTable(doc, {
    startY: filter.eventId ? 30 : 26,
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

  autoTable(doc, {
    startY: afterSummaryY + 6,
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
      tx.tanggal,
      eventMap.get(tx.eventId)?.namaKegiatan || tx.eventId,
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
