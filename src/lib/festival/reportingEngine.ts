// ============================================================================
// MODULE: FESTIVAL GENERUS v2.0 — PARTICIPANT & CONTINGENT REPORTING ENGINE
// (4 Official Report Modes + Multi-Criteria Filters + Print / PDF / XLSX)
// ============================================================================

import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import * as XLSX from "xlsx";
import type {
  BiodataCompletenessStatus,
  CompetitionType,
  EligibilityVerificationStatus,
  FestivalAdminReportMode,
  FgDrawEntry,
  RegistrationStatus,
} from "./types";
import {
  CANONICAL_REGION_NAME,
  type CanonicalFestivalActor,
  canAccessFestivalOrg,
  normalizeGroupCanonical,
  normalizeVillageCanonical,
} from "./festivalAuth";
import { getFestivalStore } from "./festivalService";

export interface FestivalReportFilter {
  mode: FestivalAdminReportMode;
  eventId?: string;
  villageName?: string; // "Semua" or "Desa ..."
  groupName?: string;   // "Semua" or "Kelompok ..."
  competitionId?: string;
  competitionType?: CompetitionType | "ALL";
  registrationStatus?: RegistrationStatus | "ALL";
  gender?: "Laki-laki" | "Perempuan" | "ALL";
  search?: string;
}

export interface FestivalReportRow {
  number: number;
  registrationCode: string;
  displayNumber: string;
  participantOrTeamName: string;
  nisOrTeamCode: string;
  gender: string;
  competitionId: string;
  competitionName: string;
  competitionType: CompetitionType;
  teamName: string;
  teamMembersLabel: string;
  villageName: string;
  groupName: string;
  status: RegistrationStatus;
  biodataCompletenessStatus: BiodataCompletenessStatus;
  eligibilityVerificationStatus: EligibilityVerificationStatus;
  generusId: string | null;
  participantId: string | null;
  teamId: string | null;
}

export interface FestivalAdminReportSummary {
  totalIndividualRegistrations: number;
  totalTeamRegistrations: number;
  totalRegistrations: number;
  /** Distinct unique Generus individuals across all selected registrations */
  totalUniqueParticipants: number;
  totalTeams: number;
  totalCategories: number;
  totalGroups: number;
  totalVillages: number;
  groupBreakdown: Array<{ groupName: string; villageName: string; count: number; uniqueGenerus: number }>;
  villageBreakdown: Array<{ villageName: string; count: number; uniqueGenerus: number }>;
  categoryBreakdown: Array<{ competitionName: string; count: number; type: CompetitionType }>;
}

export interface GeneratedFestivalAdminReport {
  mode: FestivalAdminReportMode;
  title: string;
  subtitle: string;
  festivalName: string;
  generatedBy: string;
  generatedAt: string;
  filterSummary: string;
  headers: string[];
  tableRows: string[][];
  rawRows: FestivalReportRow[];
  summary: FestivalAdminReportSummary;
}

const MODE_TITLES: Record<FestivalAdminReportMode, string> = {
  BY_GROUP: "Laporan Peserta & Kontingen per Kelompok",
  BY_CATEGORY: "Laporan Peserta per Cabang Perlombaan",
  BY_VILLAGE: "Laporan Rekapitulasi Kontingen per Desa",
  OVERALL_FESTIVAL: "Laporan Induk Keseluruhan Festival Generus",
};

export function generateFestivalAdminReport(
  actor: CanonicalFestivalActor,
  filter: FestivalReportFilter
): GeneratedFestivalAdminReport {
  const store = getFestivalStore();
  const activeEvent =
    store.events.find((e) => !filter.eventId || e.id === filter.eventId) || store.events[0];

  const filterSearch = (filter.search || "").trim().toLowerCase();
  const rows: FestivalReportRow[] = [];
  const uniqueParticipantIds = new Set<string>();
  const uniqueTeamIds = new Set<string>();
  const uniqueCategories = new Set<string>();
  const uniqueGroups = new Set<string>();
  const uniqueVillages = new Set<string>();

  const groupMap = new Map<
    string,
    { groupName: string; villageName: string; count: number; uniqueIds: Set<string> }
  >();
  const villageMap = new Map<
    string,
    { villageName: string; count: number; uniqueIds: Set<string> }
  >();
  const categoryMap = new Map<
    string,
    { competitionName: string; count: number; type: CompetitionType }
  >();

  let individualRegCount = 0;
  let teamRegCount = 0;

  for (const reg of store.registrations) {
    if (filter.eventId && reg.eventId !== filter.eventId) continue;
    if (!canAccessFestivalOrg(actor, reg.regionName, reg.villageName, reg.groupName).allowed) {
      continue;
    }

    if (
      filter.villageName &&
      filter.villageName !== "Semua" &&
      normalizeVillageCanonical(reg.villageName) !== normalizeVillageCanonical(filter.villageName)
    ) {
      continue;
    }
    if (
      filter.groupName &&
      filter.groupName !== "Semua" &&
      normalizeGroupCanonical(reg.groupName) !== normalizeGroupCanonical(filter.groupName)
    ) {
      continue;
    }
    if (filter.competitionId && filter.competitionId !== "ALL" && reg.competitionId !== filter.competitionId) {
      continue;
    }
    if (
      filter.registrationStatus &&
      filter.registrationStatus !== "ALL" &&
      reg.status !== filter.registrationStatus
    ) {
      continue;
    }

    const comp = store.competitions.find((c) => c.id === reg.competitionId);
    if (!comp) continue;

    if (
      filter.competitionType &&
      filter.competitionType !== "ALL" &&
      comp.competitionType !== filter.competitionType
    ) {
      continue;
    }

    const part = reg.participantId
      ? store.participants.find((p) => p.id === reg.participantId)
      : undefined;
    const team = reg.teamId ? store.teams.find((t) => t.id === reg.teamId) : undefined;

    if (!part && !team) continue;

    const genderLabel = part
      ? part.snapshotGender
      : "Beregu";

    if (filter.gender && filter.gender !== "ALL") {
      if (part && part.snapshotGender !== filter.gender) continue;
      if (team) {
        const hasMatchingMember = team.memberParticipantIds.some((pid) => {
          const member = store.participants.find((p) => p.id === pid);
          return member?.snapshotGender === filter.gender;
        });
        if (!hasMatchingMember) continue;
      }
    }

    const participantOrTeamName = part?.snapshotFullName || team?.teamName || reg.registrationCode;
    const nisOrTeamCode = part?.snapshotNis || team?.teamCode || reg.registrationCode;
    const teamMembersList = team
      ? team.memberParticipantIds.map(
          (pid) => store.participants.find((p) => p.id === pid)?.snapshotFullName || pid
        )
      : [];

    if (filterSearch) {
      const hay = [
        participantOrTeamName,
        nisOrTeamCode,
        reg.registrationCode,
        reg.displayNumber || "",
        reg.groupName,
        reg.villageName,
        comp.name,
        ...teamMembersList,
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(filterSearch)) continue;
    }

    // Track distinct unique participant identity (Single Source of Truth generusId / participantId)
    if (part) {
      individualRegCount += 1;
      uniqueParticipantIds.add(part.generusId || part.id);
    } else if (team) {
      teamRegCount += 1;
      uniqueTeamIds.add(team.id);
      for (const pid of team.memberParticipantIds) {
        const member = store.participants.find((p) => p.id === pid);
        uniqueParticipantIds.add(member?.generusId || pid);
      }
    }

    uniqueCategories.add(comp.id);
    uniqueGroups.add(reg.groupName);
    uniqueVillages.add(reg.villageName);

    const gEntry = groupMap.get(reg.groupName) || {
      groupName: reg.groupName,
      villageName: reg.villageName,
      count: 0,
      uniqueIds: new Set<string>(),
    };
    gEntry.count += 1;
    if (part) gEntry.uniqueIds.add(part.generusId || part.id);
    if (team) {
      for (const pid of team.memberParticipantIds) {
        const member = store.participants.find((p) => p.id === pid);
        gEntry.uniqueIds.add(member?.generusId || pid);
      }
    }
    groupMap.set(reg.groupName, gEntry);

    const vEntry = villageMap.get(reg.villageName) || {
      villageName: reg.villageName,
      count: 0,
      uniqueIds: new Set<string>(),
    };
    vEntry.count += 1;
    if (part) vEntry.uniqueIds.add(part.generusId || part.id);
    if (team) {
      for (const pid of team.memberParticipantIds) {
        const member = store.participants.find((p) => p.id === pid);
        vEntry.uniqueIds.add(member?.generusId || pid);
      }
    }
    villageMap.set(reg.villageName, vEntry);

    const cEntry = categoryMap.get(comp.id) || {
      competitionName: comp.name,
      count: 0,
      type: comp.competitionType,
    };
    cEntry.count += 1;
    categoryMap.set(comp.id, cEntry);

    rows.push({
      number: rows.length + 1,
      registrationCode: reg.registrationCode,
      displayNumber: reg.displayNumber || reg.registrationCode,
      participantOrTeamName,
      nisOrTeamCode,
      gender: genderLabel,
      competitionId: comp.id,
      competitionName: comp.name,
      competitionType: comp.competitionType,
      teamName: team?.teamName || "-",
      teamMembersLabel: teamMembersList.join(", ") || "-",
      villageName: reg.villageName,
      groupName: reg.groupName,
      status: reg.status,
      biodataCompletenessStatus:
        reg.biodataCompletenessStatus || part?.biodataCompletenessStatus || "LENGKAP",
      eligibilityVerificationStatus:
        reg.eligibilityVerificationStatus || part?.eligibilityVerificationStatus || "ELIGIBLE",
      generusId: part?.generusId || null,
      participantId: reg.participantId,
      teamId: reg.teamId,
    });
  }

  const filterParts: string[] = [];
  if (filter.villageName && filter.villageName !== "Semua") filterParts.push(`Desa: ${filter.villageName}`);
  if (filter.groupName && filter.groupName !== "Semua") filterParts.push(`Kelompok: ${filter.groupName}`);
  if (filter.competitionId && filter.competitionId !== "ALL") {
    const comp = store.competitions.find((c) => c.id === filter.competitionId);
    filterParts.push(`Cabang: ${comp?.name || filter.competitionId}`);
  }
  if (filter.competitionType && filter.competitionType !== "ALL") {
    filterParts.push(`Tipe: ${filter.competitionType}`);
  }
  if (filter.registrationStatus && filter.registrationStatus !== "ALL") {
    filterParts.push(`Status: ${filter.registrationStatus}`);
  }
  if (filter.gender && filter.gender !== "ALL") {
    filterParts.push(`Gender: ${filter.gender}`);
  }

  const filterSummary = filterParts.length > 0 ? filterParts.join(" • ") : "Semua Data Sesuai Hak Akses";

  let headers: string[] = [];
  let tableRows: string[][] = [];

  if (filter.mode === "BY_GROUP") {
    headers = [
      "No",
      "No. Reg / Tampil",
      "Nama Peserta / Regu",
      "NIS / Kode Tim",
      "Kategori Lomba",
      "Jenis",
      "Nama Regu",
      "Status",
    ];
    tableRows = rows.map((r) => [
      String(r.number),
      r.displayNumber,
      r.participantOrTeamName,
      r.nisOrTeamCode,
      r.competitionName,
      r.competitionType,
      r.teamName,
      r.status,
    ]);
  } else if (filter.mode === "BY_CATEGORY") {
    headers = [
      "No",
      "No. Tampil",
      "Nama Peserta / Tim",
      "Desa",
      "Kelompok",
      "L/P",
      "Cabang Lomba",
      "Status",
    ];
    tableRows = rows.map((r) => [
      String(r.number),
      r.displayNumber,
      r.participantOrTeamName,
      r.villageName,
      r.groupName,
      r.gender,
      r.competitionName,
      r.status,
    ]);
  } else if (filter.mode === "BY_VILLAGE") {
    headers = [
      "No",
      "Desa",
      "Kelompok",
      "Nama Peserta / Tim",
      "NIS / Kode",
      "Kategori Lomba",
      "Jenis",
      "Status",
    ];
    tableRows = rows.map((r) => [
      String(r.number),
      r.villageName,
      r.groupName,
      r.participantOrTeamName,
      r.nisOrTeamCode,
      r.competitionName,
      r.competitionType,
      r.status,
    ]);
  } else {
    headers = [
      "No",
      "No. Registrasi",
      "Nama Peserta / Tim",
      "NIS / Kode",
      "Desa",
      "Kelompok",
      "Kategori Lomba",
      "Jenis",
      "Status",
    ];
    tableRows = rows.map((r) => [
      String(r.number),
      r.registrationCode,
      r.participantOrTeamName,
      r.nisOrTeamCode,
      r.villageName,
      r.groupName,
      r.competitionName,
      r.competitionType,
      r.status,
    ]);
  }

  return {
    mode: filter.mode,
    title: MODE_TITLES[filter.mode],
    subtitle: `${activeEvent?.name || "Festival Generus PPG Magtim"} • ${CANONICAL_REGION_NAME}`,
    festivalName: activeEvent?.name || "Festival Generus Daerah Magetan Timur 2026",
    generatedBy: actor.username,
    generatedAt: new Date().toISOString(),
    filterSummary,
    headers,
    tableRows,
    rawRows: rows,
    summary: {
      totalIndividualRegistrations: individualRegCount,
      totalTeamRegistrations: teamRegCount,
      totalRegistrations: rows.length,
      totalUniqueParticipants: uniqueParticipantIds.size,
      totalTeams: uniqueTeamIds.size,
      totalCategories: uniqueCategories.size,
      totalGroups: uniqueGroups.size,
      totalVillages: uniqueVillages.size,
      groupBreakdown: Array.from(groupMap.values()).map((g) => ({
        groupName: g.groupName,
        villageName: g.villageName,
        count: g.count,
        uniqueGenerus: g.uniqueIds.size,
      })),
      villageBreakdown: Array.from(villageMap.values()).map((v) => ({
        villageName: v.villageName,
        count: v.count,
        uniqueGenerus: v.uniqueIds.size,
      })),
      categoryBreakdown: Array.from(categoryMap.values()),
    },
  };
}

/**
 * Generates clean branded multi-page PDF document (returning Blob / Uint8Array, optional download)
 * with logo badge, filter metadata, summary boxes, readable table headers, and Page X of Y numbering.
 */
export function buildFestivalReportPdf(
  report: GeneratedFestivalAdminReport,
  options?: { download?: boolean; filename?: string }
): Uint8Array {
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });

  // Branded Header Banner
  doc.setFillColor(5, 150, 105);
  doc.rect(14, 10, 269, 14, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(12);
  doc.text("PPG MAGTIM • SISTEM MANAJEMEN FESTIVAL GENERUS", 18, 16.5);
  doc.setFontSize(8.5);
  doc.text(report.festivalName, 18, 21.5);

  // Title & Filter Criteria
  doc.setTextColor(15, 23, 42);
  doc.setFontSize(13);
  doc.text(report.title, 14, 31);
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`Filter Aktif: ${report.filterSummary}`, 14, 36.5);
  doc.text(
    `Ringkasan: ${report.summary.totalRegistrations} Entri Lomba (${report.summary.totalIndividualRegistrations} Individu, ${report.summary.totalTeamRegistrations} Beregu) • ${report.summary.totalUniqueParticipants} Generus Unik • ${report.summary.totalCategories} Cabang • ${report.summary.totalGroups} Kelompok`,
    14,
    41.5
  );
  doc.text(
    `Dicetak oleh: ${report.generatedBy} • Waktu: ${report.generatedAt.slice(0, 19).replace("T", " ")} WIB/UTC`,
    14,
    46.5
  );

  autoTable(doc, {
    startY: 51,
    head: [report.headers],
    body: report.tableRows.length > 0 ? report.tableRows : [["-", "Tidak ada data sesuai filter", "-", "-", "-", "-", "-", "-"]],
    styles: { fontSize: 7.5, cellPadding: 2 },
    headStyles: { fillColor: [15, 23, 42], textColor: 255, fontStyle: "bold" },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    didDrawPage: (data) => {
      const pageNumber = doc.getNumberOfPages();
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(
        `PPG Magtim • ${report.title} — Halaman ${data.pageNumber} dari ${pageNumber}`,
        14,
        doc.internal.pageSize.getHeight() - 7
      );
    },
  });

  // Update exact total pages in footer across all pages
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFillColor(255, 255, 255);
    doc.rect(14, doc.internal.pageSize.getHeight() - 11, 200, 6, "F");
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `PPG Magtim Official Report • ${report.title} — Halaman ${p} dari ${totalPages}`,
      14,
      doc.internal.pageSize.getHeight() - 7
    );
  }

  const filename =
    options?.filename || `Laporan_Festival_${report.mode}_${report.generatedAt.slice(0, 10)}.pdf`;
  if (options?.download && typeof window !== "undefined") {
    doc.save(filename);
  }

  const buf = doc.output("arraybuffer");
  return new Uint8Array(buf);
}

/**
 * Generates multi-sheet XLSX Workbook (Sheet 1: Data Peserta & Lomba, Sheet 2: Ringkasan Statistik)
 * with explicit column widths and auto-filter.
 */
export function buildFestivalReportWorkbookBuffer(
  report: GeneratedFestivalAdminReport,
  options?: { download?: boolean; filename?: string }
): Uint8Array {
  const wb = XLSX.utils.book_new();

  const detailData = [report.headers, ...report.tableRows];
  const wsDetail = XLSX.utils.aoa_to_sheet(detailData);
  wsDetail["!cols"] = report.headers.map((h) => ({
    wch: Math.max(14, Math.min(36, h.length + 10)),
  }));
  const lastCol = XLSX.utils.encode_col(Math.max(0, report.headers.length - 1));
  wsDetail["!autofilter"] = { ref: `A1:${lastCol}${Math.max(1, report.tableRows.length + 1)}` };
  XLSX.utils.book_append_sheet(wb, wsDetail, "Daftar_Peserta");

  const summaryRows: Array<Array<string | number>> = [
    ["PPG MAGTIM — RINGKASAN LAPORAN FESTIVAL GENERUS", ""],
    ["Judul Laporan", report.title],
    ["Festival", report.festivalName],
    ["Filter Aktif", report.filterSummary],
    ["Dicetak Oleh", report.generatedBy],
    ["Waktu Generate", report.generatedAt],
    ["", ""],
    ["Total Pendaftaran Individu", report.summary.totalIndividualRegistrations],
    ["Total Pendaftaran Beregu", report.summary.totalTeamRegistrations],
    ["Total Entri Lomba (Registrasi)", report.summary.totalRegistrations],
    ["Total Generus Unik (Non-Duplikat)", report.summary.totalUniqueParticipants],
    ["Total Tim Terdaftar", report.summary.totalTeams],
    ["Total Cabang Perlombaan", report.summary.totalCategories],
    ["Total Kelompok Terlibat", report.summary.totalGroups],
    ["Total Desa Terlibat", report.summary.totalVillages],
    ["", ""],
    ["DISTRIBUSI PER KELOMPOK", "Desa Induk | Total Entri | Generus Unik"],
    ...report.summary.groupBreakdown.map((g) => [
      g.groupName,
      `${g.villageName} | ${g.count} Entri | ${g.uniqueGenerus} Generus Unik`,
    ]),
  ];
  const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
  wsSummary["!cols"] = [{ wch: 36 }, { wch: 48 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, "Ringkasan_Statistik");

  const filename =
    options?.filename || `Laporan_Festival_${report.mode}_${report.generatedAt.slice(0, 10)}.xlsx`;
  if (options?.download && typeof window !== "undefined") {
    XLSX.writeFile(wb, filename);
  }

  const out = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  return new Uint8Array(out);
}

/**
 * Generates clean HTML suitable for browser print dialog (`window.print()`) / Start-List printing.
 */
export function buildPrintableFestivalReportHtml(report: GeneratedFestivalAdminReport): string {
  const esc = (v: string) =>
    String(v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");

  const thead = report.headers.map((h) => `<th>${esc(h)}</th>`).join("");
  const tbody = report.tableRows
    .map(
      (r) =>
        `<tr>${r.map((cell) => `<td>${esc(cell)}</td>`).join("")}</tr>`
    )
    .join("");

  return `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="utf-8" />
<title>${esc(report.title)}</title>
<style>
  body { font-family: Arial, sans-serif; color: #0f172a; margin: 24px; }
  .banner { border-bottom: 3px solid #059669; padding-bottom: 10px; margin-bottom: 14px; }
  .org { font-size: 11px; font-weight: bold; color: #059669; text-transform: uppercase; letter-spacing: 0.06em; }
  h1 { font-size: 18px; margin: 4px 0; }
  .meta { font-size: 11px; color: #475569; margin: 2px 0; }
  .summary { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 10px 12px; font-size: 12px; margin-bottom: 14px; }
  table { width: 100%; border-collapse: collapse; font-size: 11px; }
  th { background: #0f172a; color: #fff; text-align: left; padding: 6px 8px; }
  td { border-bottom: 1px solid #e2e8f0; padding: 6px 8px; }
  @media print { body { margin: 10mm; } }
</style>
</head>
<body>
  <div class="banner">
    <div class="org">PPG Magtim • Sistem Manajemen Festival Generus</div>
    <h1>${esc(report.title)}</h1>
    <div class="meta">${esc(report.subtitle)}</div>
    <div class="meta">Filter: ${esc(report.filterSummary)} • Dicetak oleh ${esc(report.generatedBy)} (${esc(report.generatedAt.slice(0, 19).replace("T", " "))})</div>
  </div>
  <div class="summary">
    <strong>Total Entri:</strong> ${report.summary.totalRegistrations} (${report.summary.totalIndividualRegistrations} Individu, ${report.summary.totalTeamRegistrations} Beregu)
    &nbsp;|&nbsp; <strong>Generus Unik:</strong> ${report.summary.totalUniqueParticipants}
    &nbsp;|&nbsp; <strong>Kategori:</strong> ${report.summary.totalCategories}
    &nbsp;|&nbsp; <strong>Kelompok:</strong> ${report.summary.totalGroups}
  </div>
  <table>
    <thead><tr>${thead}</tr></thead>
    <tbody>${tbody}</tbody>
  </table>
</body>
</html>`;
}

/**
 * Exports an official published draw start-list to PDF or Excel (.xlsx).
 */
export function exportPublishedDrawStartList(params: {
  competitionName: string;
  roundLabel: string;
  entries: FgDrawEntry[];
  publishedBy?: string;
  publishedAt?: string;
  resultHash?: string | null;
  format: "PDF" | "EXCEL";
  download?: boolean;
}): Uint8Array {
  const headers = [
    "Urutan Tampil",
    "Nomor Peserta",
    "Nama Peserta / Tim",
    "NIS / Kode",
    "Kelompok",
    "Desa",
  ];
  const rows = params.entries
    .slice()
    .sort((a, b) => a.drawSequenceNumber - b.drawSequenceNumber)
    .map((e) => [
      `#${e.drawSequenceNumber}`,
      e.displayNumber,
      e.teamMemberNames?.length ? `${e.displayName} (${e.teamMemberNames.join(", ")})` : e.displayName,
      e.nis || "-",
      e.groupName,
      e.villageName,
    ]);

  if (params.format === "EXCEL") {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
    ws["!cols"] = headers.map((h) => ({ wch: Math.max(15, h.length + 12) }));
    XLSX.utils.book_append_sheet(wb, ws, "Hasil_Pengundian");
    const fname = `Hasil_Pengundian_${params.competitionName.replace(/\s+/g, "_")}_${params.roundLabel}.xlsx`;
    if (params.download && typeof window !== "undefined") XLSX.writeFile(wb, fname);
    return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
  }

  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  doc.setFillColor(5, 150, 105);
  doc.rect(14, 10, 182, 13, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(11);
  doc.text("DAFTAR URUTAN TAMPIL RESMI • FESTIVAL GENERUS PPG MAGTIM", 18, 18);

  doc.setTextColor(15, 23, 42);
  doc.setFontSize(12);
  doc.text(`${params.competitionName} — Babak ${params.roundLabel}`, 14, 30);
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `Disahkan/Publikasi: ${params.publishedBy || "-"} • Waktu: ${(params.publishedAt || "").slice(0, 19).replace("T", " ")} • Hash SHA-256: ${(params.resultHash || "-").slice(0, 16)}...`,
    14,
    36
  );

  autoTable(doc, {
    startY: 41,
    head: [headers],
    body: rows,
    styles: { fontSize: 8.5, cellPadding: 2.5 },
    headStyles: { fillColor: [15, 23, 42], textColor: 255 },
  });

  const fname = `Hasil_Pengundian_${params.competitionName.replace(/\s+/g, "_")}_${params.roundLabel}.pdf`;
  if (params.download && typeof window !== "undefined") doc.save(fname);
  return new Uint8Array(doc.output("arraybuffer"));
}
