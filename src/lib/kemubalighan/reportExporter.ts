// ============================================================================
// MODUL KEMUBALIGHAN PPG MAGTIM — REAL EXCEL (.XLSX) & PDF REPORT EXPORTER
// ============================================================================

import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import * as XLSX from "xlsx";
import { getJakartaTodayIso } from "../jamaah/ageAndPeriod";
import { triggerBrowserDownload } from "../jamaah/actorClient";
import { formatDateDDMMYYYY } from "../jamaah/displayFormat";
import {
  buildKemubalighanReportTable,
  getKemubalighanDashboardStats,
  type KemubalighanReportType,
} from "./monevAndReportsEngine";
import type {
  KemubalighanActorContext,
  KemubalighanFilter,
  KemubalighanStore,
} from "./types";

export interface KemubalighanExportResult {
  ok: boolean;
  bytes?: Uint8Array;
  filename?: string;
  rowCount?: number;
  error?: string;
}

export function generateKemubalighanExcelBytes(
  store: KemubalighanStore,
  actor: KemubalighanActorContext,
  reportType: KemubalighanReportType,
  filter: KemubalighanFilter = {}
): KemubalighanExportResult {
  if (!actor.canExportReports) {
    return {
      ok: false,
      error: "Peran Anda tidak diizinkan mengekspor laporan Kemubalighan.",
    };
  }

  const todayIso = getJakartaTodayIso();
  const table = buildKemubalighanReportTable(store, actor, reportType, filter, todayIso);
  const snap = getKemubalighanDashboardStats(store, actor, filter, todayIso);

  const summaryRows = [
    ["LAPORAN MODUL KEMUBALIGHAN PPG MAGETAN TIMUR"],
    ["Judul Laporan", table.title],
    ["Periode Aktif", snap.stats.activePeriodName],
    ["Tanggal Cetak", formatDateDDMMYYYY(todayIso)],
    ["Pencetak", `${actor.username} (${actor.role})`],
    ["Total Mubaligh Unik", snap.stats.totalMubalighUnik],
    ["Peran Ganda (MT + MS)", snap.stats.totalDualRoleMtMs],
    ["MT Aktif", snap.stats.totalMtAktif],
    ["MT Mendekati Purna (H-3 Bulan)", snap.stats.mtMendekatiPurna],
    ["MT Menunggu Pengganti", snap.stats.mtMenungguPengganti],
    ["MS Aktif", snap.stats.totalMsAktif],
    ["Permohonan Menunggu Daerah", snap.stats.permohonanMenungguDaerah],
    ["Permohonan Menunggu Penempatan", snap.stats.permohonanMenungguPenempatan],
    ["MONEV MT", `${snap.stats.mtSudahDievaluasiCount}/${snap.stats.mtTargetEvaluasiCount} (${snap.stats.mtPersenEvaluasi}%)`],
    ["MONEV MS", `${snap.stats.msSudahDievaluasiCount}/${snap.stats.msTargetEvaluasiCount} (${snap.stats.msPersenEvaluasi}%)`],
  ];

  const wb = XLSX.utils.book_new();
  const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
  wsSummary["!cols"] = [{ wch: 34 }, { wch: 36 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, "Ringkasan");

  const wsData = XLSX.utils.aoa_to_sheet([table.headers, ...table.rows]);
  wsData["!cols"] = table.headers.map((h) => ({
    wch: Math.max(10, Math.min(34, h.length + 6)),
  }));
  const lastColLetter = XLSX.utils.encode_col(Math.max(0, table.headers.length - 1));
  wsData["!autofilter"] = {
    ref: `A1:${lastColLetter}${Math.max(1, table.rows.length + 1)}`,
  };
  XLSX.utils.book_append_sheet(wb, wsData, "Detail Laporan");

  const out = XLSX.write(wb, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
  return {
    ok: true,
    bytes: new Uint8Array(out),
    filename: `Kemubalighan_${reportType}_${todayIso}.xlsx`,
    rowCount: table.rows.length,
  };
}

export function generateKemubalighanPdfBytes(
  store: KemubalighanStore,
  actor: KemubalighanActorContext,
  reportType: KemubalighanReportType,
  filter: KemubalighanFilter = {}
): KemubalighanExportResult {
  if (!actor.canExportReports) {
    return {
      ok: false,
      error: "Peran Anda tidak diizinkan mengekspor PDF Kemubalighan.",
    };
  }

  const todayIso = getJakartaTodayIso();
  const table = buildKemubalighanReportTable(store, actor, reportType, filter, todayIso);
  const snap = getKemubalighanDashboardStats(store, actor, filter, todayIso);

  const doc = new jsPDF({
    orientation: "landscape",
    unit: "mm",
    format: "a4",
  });

  doc.setFontSize(13);
  doc.setTextColor(15, 23, 42);
  doc.text(`PPG MAGETAN TIMUR — ${table.title.toUpperCase()}`, 14, 14);

  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `Tanggal Cetak: ${formatDateDDMMYYYY(todayIso)} | Petugas: ${actor.username} (${actor.role}) | MT Aktif: ${snap.stats.totalMtAktif} | MS Aktif: ${snap.stats.totalMsAktif} | MONEV Gabungan: ${snap.stats.combinedPersenEvaluasi}%`,
    14,
    20
  );

  const body =
    table.rows.length > 0
      ? table.rows.map((r) => r.map((c) => String(c ?? "-")))
      : [table.headers.map((_, i) => (i === 1 ? "Belum ada data pada filter ini." : "-"))];

  autoTable(doc, {
    startY: 25,
    head: [table.headers],
    body,
    theme: "grid",
    margin: { left: 10, right: 10, top: 24, bottom: 14 },
    styles: {
      fontSize: 7.5,
      cellPadding: 2,
      textColor: [30, 41, 59],
      overflow: "linebreak",
    },
    headStyles: {
      fillColor: [16, 185, 129],
      textColor: [255, 255, 255],
      fontStyle: "bold",
      fontSize: 7.5,
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    didDrawPage: (data) => {
      doc.setFontSize(7.5);
      doc.setTextColor(148, 163, 184);
      doc.text(
        `Halaman ${data.pageNumber} — Modul Kemubalighan PPG Magetan Timur`,
        14,
        doc.internal.pageSize.getHeight() - 6
      );
    },
  });

  const arrayBuffer = doc.output("arraybuffer");
  return {
    ok: true,
    bytes: new Uint8Array(arrayBuffer),
    filename: `Kemubalighan_${reportType}_${todayIso}.pdf`,
    rowCount: table.rows.length,
  };
}

export function downloadKemubalighanExcelReport(
  store: KemubalighanStore,
  actor: KemubalighanActorContext,
  reportType: KemubalighanReportType,
  filter: KemubalighanFilter = {}
): KemubalighanExportResult {
  const res = generateKemubalighanExcelBytes(store, actor, reportType, filter);
  if (res.ok && res.bytes && res.filename) {
    triggerBrowserDownload(
      res.bytes,
      res.filename,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
  }
  return res;
}

export function downloadKemubalighanPdfReport(
  store: KemubalighanStore,
  actor: KemubalighanActorContext,
  reportType: KemubalighanReportType,
  filter: KemubalighanFilter = {}
): KemubalighanExportResult {
  const res = generateKemubalighanPdfBytes(store, actor, reportType, filter);
  if (res.ok && res.bytes && res.filename) {
    triggerBrowserDownload(res.bytes, res.filename, "application/pdf");
  }
  return res;
}
