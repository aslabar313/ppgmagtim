// ============================================================================
// REAL PDF & EXCEL REPORT EXPORTER — SIAR-SIAR & KAS PPG TERINTEGRASI
// ============================================================================

import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import * as XLSX from "xlsx";
import { getJakartaTodayIso } from "../jamaah/ageAndPeriod";
import { triggerBrowserDownload } from "../jamaah/actorClient";
import { formatDateDDMMYYYY } from "../jamaah/displayFormat";
import {
  buildPendanaanReportTable,
  filterPendanaanSnapshot,
  formatRupiah,
  type SiarReportType,
} from "./pendanaanService";
import type {
  PendanaanActorContext,
  PendanaanDashboardFilter,
  PendanaanIntegratedStore,
} from "./types";

export interface PendanaanExportResult {
  ok: boolean;
  bytes?: Uint8Array;
  filename?: string;
  rowCount?: number;
  error?: string;
}

function formatCellValue(header: string, value: string | number): string {
  if (typeof value === "number") {
    if (header.includes("(Rp)")) {
      return `Rp ${value.toLocaleString("id-ID")}`;
    }
    return String(value);
  }
  return String(value ?? "-");
}

export function generatePendanaanExcelBytes(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  reportType: SiarReportType,
  filter: PendanaanDashboardFilter = {}
): PendanaanExportResult {
  if (!actor.canExportReports) {
    return { ok: false, error: "Peran Anda tidak diizinkan mengekspor laporan Pendanaan." };
  }

  const table = buildPendanaanReportTable(store, actor, reportType, filter);
  const snap = filterPendanaanSnapshot(store, actor, filter);

  const summarySheetRows = [
    ["LAPORAN PENDANAAN SIAR-SIAR & KAS PPG TERINTEGRASI"],
    ["Judul Laporan", table.title],
    ["Tanggal Cetak", formatDateDDMMYYYY(getJakartaTodayIso())],
    ["Pencetak", `${actor.username} (${actor.role})`],
    ["Total Jamaah dalam Kelompok", snap.indicators.totalJamaahKelompok],
    ["Jumlah Jamaah Sudah Dikunjungi", snap.indicators.jumlahSudahDikunjungi],
    ["Jumlah Jamaah Belum Dikunjungi", snap.indicators.jumlahBelumDikunjungi],
    ["Jumlah Jamaah Memberi Siar-Siar", snap.indicators.jumlahMemberiSiar],
    ["Total Penerimaan Siar-Siar", snap.indicators.totalPenerimaanSiar],
    ["Total Dana Dipegang MT", snap.indicators.totalDanaDipegangMt],
    ["Total Dana Diajukan Setoran", snap.indicators.totalDanaSudahDisetorkanMenunggu],
    ["Total Dana Masuk Kas PPG", snap.indicators.totalDanaMasukKasPpg],
    ["Saldo Kas PPG Resmi", snap.indicators.kasSaldoResmi],
  ];

  const wb = XLSX.utils.book_new();
  const wsSummary = XLSX.utils.aoa_to_sheet(summarySheetRows);
  wsSummary["!cols"] = [{ wch: 36 }, { wch: 32 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, "Ringkasan KPI");

  const wsData = XLSX.utils.aoa_to_sheet([table.headers, ...table.rows]);
  wsData["!cols"] = table.headers.map((h) => ({
    wch: Math.max(10, Math.min(34, h.length + 6)),
  }));
  const lastColLetter = XLSX.utils.encode_col(Math.max(0, table.headers.length - 1));
  wsData["!autofilter"] = { ref: `A1:${lastColLetter}${Math.max(1, table.rows.length + 1)}` };
  XLSX.utils.book_append_sheet(wb, wsData, "Detail Laporan");

  const out = XLSX.write(wb, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
  const bytes = new Uint8Array(out);
  const filename = `Laporan_${reportType}_${getJakartaTodayIso()}.xlsx`;
  return { ok: true, bytes, filename, rowCount: table.rows.length };
}

export function generatePendanaanPdfBytes(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  reportType: SiarReportType,
  filter: PendanaanDashboardFilter = {}
): PendanaanExportResult {
  if (!actor.canExportReports) {
    return { ok: false, error: "Peran Anda tidak diizinkan mengekspor PDF Pendanaan." };
  }

  const table = buildPendanaanReportTable(store, actor, reportType, filter);
  const snap = filterPendanaanSnapshot(store, actor, filter);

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
    `Tanggal: ${formatDateDDMMYYYY(getJakartaTodayIso())} | Petugas: ${actor.username} (${actor.role}) | Total Siar: ${formatRupiah(snap.indicators.totalPenerimaanSiar)} | Dipegang MT: ${formatRupiah(snap.indicators.totalDanaDipegangMt)} | Masuk Kas PPG: ${formatRupiah(snap.indicators.totalDanaMasukKasPpg)}`,
    14,
    20
  );

  doc.text(
    `Saldo Kas PPG Resmi: ${formatRupiah(snap.indicators.kasSaldoResmi)} (Tidak termasuk dana yang masih dipegang MT)`,
    14,
    25
  );

  const formattedBody = table.rows.map((row) =>
    row.map((cell, colIdx) => formatCellValue(table.headers[colIdx] || "", cell))
  );

  autoTable(doc, {
    startY: 29,
    head: [table.headers],
    body: formattedBody.length > 0 ? formattedBody : [["-", "Belum ada data transaksi pada filter ini."]],
    theme: "grid",
    margin: { left: 10, right: 10, top: 28, bottom: 14 },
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
        `Halaman ${data.pageNumber} — Sistem Integrasi Jamaah, Siar-Siar & Kas PPG`,
        14,
        doc.internal.pageSize.getHeight() - 6
      );
    },
  });

  const arrayBuffer = doc.output("arraybuffer");
  const bytes = new Uint8Array(arrayBuffer);
  const filename = `Laporan_${reportType}_${getJakartaTodayIso()}.pdf`;
  return { ok: true, bytes, filename, rowCount: table.rows.length };
}

export function downloadPendanaanExcelReport(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  reportType: SiarReportType,
  filter: PendanaanDashboardFilter = {}
): PendanaanExportResult {
  const res = generatePendanaanExcelBytes(store, actor, reportType, filter);
  if (res.ok && res.bytes && res.filename) {
    triggerBrowserDownload(
      res.bytes,
      res.filename,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
  }
  return res;
}

export function downloadPendanaanPdfReport(
  store: PendanaanIntegratedStore,
  actor: PendanaanActorContext,
  reportType: SiarReportType,
  filter: PendanaanDashboardFilter = {}
): PendanaanExportResult {
  const res = generatePendanaanPdfBytes(store, actor, reportType, filter);
  if (res.ok && res.bytes && res.filename) {
    triggerBrowserDownload(res.bytes, res.filename, "application/pdf");
  }
  return res;
}
