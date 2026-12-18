import React, { useMemo, useState } from "react";
import { Card, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ALL_FESTIVAL_ROLES,
  CompetitionStageLevel,
  CompetitionType,
  FestivalAdminReportMode,
  FestivalReportType,
  FestivalStoreState,
  FestivalSubPage,
  FgCertificate,
  FgChampionshipStanding,
  FgRegistration,
  RESULT_WORKFLOW_SEQUENCE,
  RegistrationStatus,
  ResultWorkflowStatus,
  ScoringSubmissionStatus,
} from "@/lib/festival/types";
import {
  CanonicalFestivalActor,
  FESTIVAL_VILLAGE_GROUPS_MAP,
  getAccessibleFestivalPages,
} from "@/lib/festival/festivalAuth";
import {
  approveAndRatifyCompetitionResults,
  approveStageAdvancement,
  batchIssueCompetitionCertificates,
  calculateChampionshipStandings,
  exportFestivalReportData,
  getScopedSubmissionsForActor,
  issueCompetitionCertificate,
  pressQuizBuzzer,
  proposeStageAdvancement,
  recordQuizMatchScoreEvent,
  replaceAssignedJudgeWithAudit,
  resetQuizBuzzerAndSetTurn,
  reviseLockedSubmissionScore,
  revokeCompetitionApprovalWithAudit,
  submitJudgeScore,
  transitionCompetitionResultStatus,
  updateChampionshipPointsConfig,
  verifyFestivalDataIntegrity,
} from "@/lib/festival/festivalService";
import { getOfficialCompetitionQueue } from "@/lib/festival/drawEngine";
import {
  buildFestivalReportPdf,
  buildFestivalReportWorkbookBuffer,
  buildPrintableFestivalReportHtml,
  generateFestivalAdminReport,
} from "@/lib/festival/reportingEngine";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import * as XLSX from "xlsx";
import {
  Award,
  Scale,
  Shield,
  FileText,
  CheckCircle2,
  Database,
  History,
  Zap,
  Palette,
  Lock,
  Download,
  Printer,
} from "lucide-react";
import { toast } from "sonner";

interface FestivalScoringAndResultsViewProps {
  activeSubPage: FestivalSubPage;
  actor: CanonicalFestivalActor;
  store: FestivalStoreState;
  scopedRegistrations: FgRegistration[];
  groupStandings: FgChampionshipStanding[];
  villageStandings: FgChampionshipStanding[];
  onRefresh: () => void;
}

const ALL_38_FG_TABLES = [
  "fg_events", "fg_event_stages", "fg_competitions", "fg_competition_categories",
  "fg_competition_rules", "fg_arenas", "fg_event_settings",
  "fg_participants", "fg_registrations", "fg_teams", "fg_team_members",
  "fg_contingents", "fg_documents", "fg_checkins", "fg_participant_numbers", "fg_stage_advancements",
  "fg_judges", "fg_judge_assignments", "fg_judge_sessions", "fg_judge_reviews",
  "fg_scoring_templates", "fg_scoring_versions", "fg_scoring_criteria", "fg_scoring_penalties",
  "fg_scoring_submissions", "fg_scoring_details", "fg_scoring_results", "fg_tie_breaker_rules", "fg_scoring_revisions",
  "fg_artworks", "fg_arena_queues",
  "fg_quiz_rounds", "fg_quiz_questions", "fg_quiz_matches", "fg_quiz_responses",
  "fg_quiz_score_events", "fg_quiz_leaderboards",
  "fg_competition_results", "fg_awards", "fg_championship_configs", "fg_championship_points",
  "fg_championship_results", "fg_approvals", "fg_certificates", "fg_audit_logs",
];

export function FestivalScoringAndResultsView({
  activeSubPage,
  actor,
  store,
  scopedRegistrations,
  groupStandings,
  villageStandings,
  onRefresh,
}: FestivalScoringAndResultsViewProps) {
  const [selectedScoreRegId, setSelectedScoreRegId] = useState<string>("fg-reg-04");
  const [judgePos, setJudgePos] = useState<1 | 2 | 3>(1);
  const [criteriaInputs, setCriteriaInputs] = useState<Record<string, string>>({});
  const [penaltyInput, setPenaltyInput] = useState<string>("0.00");
  const [replaceCompId, setReplaceCompId] = useState<string>("fg-comp-hadist-sma");
  const [replacePos, setReplacePos] = useState<1 | 2 | 3>(3);
  const [replaceReason, setReplaceReason] = useState<string>("Berhalangan hadir mendadak");
  const [approvalCompId, setApprovalCompId] = useState<string>("fg-comp-tahfidz-sd");
  const [approvalNotesInput, setApprovalNotesInput] = useState<string>(
    "Berita Acara Pengesahan Resmi Hasil Penilaian Dewan Juri"
  );
  const [certRegId, setCertRegId] = useState<string>("fg-reg-01");
  const [certRoleType, setCertRoleType] = useState<"JUARA" | "PESERTA" | "JURI" | "PANITIA">("JUARA");
  const [certJudgeId, setCertJudgeId] = useState<string>("jdg-01");
  const [certCommitteeName, setCertCommitteeName] = useState<string>("H. Abdul Karim, S.Pd");
  const [certCommitteeTitle, setCertCommitteeTitle] = useState<string>("Ketua Panitia Festival Generus");

  // Championship Points Admin Config State (Default: 7, 5, 3)
  const [goldPtsInput, setGoldPtsInput] = useState<string>(
    String(store.championshipConfig?.goldPoints ?? 7)
  );
  const [silverPtsInput, setSilverPtsInput] = useState<string>(
    String(store.championshipConfig?.silverPoints ?? 5)
  );
  const [bronzePtsInput, setBronzePtsInput] = useState<string>(
    String(store.championshipConfig?.bronzePoints ?? 3)
  );

  // Multi-Stage Competition Advancement State (Kelompok -> Desa -> Daerah)
  const [advRegId, setAdvRegId] = useState<string>("fg-reg-02");
  const [advTransition, setAdvTransition] = useState<"KELOMPOK_DESA" | "DESA_DAERAH">("KELOMPOK_DESA");
  const [advNotes, setAdvNotes] = useState<string>("Lolos seleksi berjenjang ke tahap berikutnya");

  // Reporting & Analytics State (v2.0 4 Administrative Modes + 11 Operational Reports)
  const [selectedReportType, setSelectedReportType] = useState<FestivalReportType>("REKAP_NILAI");
  const [adminReportMode, setAdminReportMode] = useState<FestivalAdminReportMode>("OVERALL_FESTIVAL");
  const [repVillageFilter, setRepVillageFilter] = useState<string>("Semua");
  const [repGroupFilter, setRepGroupFilter] = useState<string>("Semua");
  const [repCompFilter, setRepCompFilter] = useState<string>("ALL");
  const [repTypeFilter, setRepTypeFilter] = useState<CompetitionType | "ALL">("ALL");
  const [repStatusFilter, setRepStatusFilter] = useState<RegistrationStatus | "ALL">("ALL");
  const [repGenderFilter, setRepGenderFilter] = useState<"Laki-laki" | "Perempuan" | "ALL">("ALL");
  const [repSearchFilter, setRepSearchFilter] = useState<string>("");

  const handleTransitionWorkflow = (targetStatus: ResultWorkflowStatus) => {
    try {
      const out = transitionCompetitionResultStatus(actor, {
        competitionId: approvalCompId,
        targetStatus,
        notes: approvalNotesInput,
      });
      toast.success(
        `Status alur hasil '${out.competition.name}' berpindah ke [${targetStatus}] oleh ${actor.username}!`
      );
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal memindahkan status hasil.");
    }
  };

  const handleUpdateChampionshipConfig = () => {
    try {
      const cfg = updateChampionshipPointsConfig(actor, {
        goldPoints: parseFloat(goldPtsInput || "7"),
        silverPoints: parseFloat(silverPtsInput || "5"),
        bronzePoints: parseFloat(bronzePtsInput || "3"),
      });
      toast.success(
        `Template Poin Juara Umum diperbarui: Juara I = ${cfg.goldPoints}, Juara II = ${cfg.silverPoints}, Juara III = ${cfg.bronzePoints} poin!`
      );
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mengubah konfigurasi poin Juara Umum.");
    }
  };

  const handleProposeAdvancement = () => {
    try {
      const fromLevel: CompetitionStageLevel =
        advTransition === "KELOMPOK_DESA" ? "KELOMPOK" : "DESA";
      const toLevel: CompetitionStageLevel =
        advTransition === "KELOMPOK_DESA" ? "DESA" : "DAERAH";
      const adv = proposeStageAdvancement(actor, {
        sourceRegistrationId: advRegId,
        fromLevel,
        toLevel,
        notes: advNotes,
      });
      toast.success(
        `Peserta '${adv.entryName}' diajukan dari tingkat ${adv.fromLevel} ke ${adv.toLevel} (Status: PROPOSED — menunggu persetujuan).`
      );
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mengajukan perpindahan tahap.");
    }
  };

  const handleReviewAdvancement = (advancementId: string, decision: "APPROVED" | "REJECTED") => {
    try {
      const out = approveStageAdvancement(actor, {
        advancementId,
        decision,
        notes:
          decision === "APPROVED"
            ? "Disetujui resmi naik ke tahap berikutnya"
            : "Belum memenuhi syarat kuota tahap berikutnya",
      });
      toast.success(
        decision === "APPROVED"
          ? `Perpindahan tahap '${out.advancement.entryName}' DISETUJUI! No. Registrasi Baru: ${out.nextStageRegistration?.registrationCode}`
          : `Pengajuan tahap '${out.advancement.entryName}' ditolak.`
      );
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal memproses persetujuan tahap.");
    }
  };

  const handleApproveCompetition = () => {
    try {
      const res = approveAndRatifyCompetitionResults(actor, {
        competitionId: approvalCompId,
        approvalNotes: approvalNotesInput,
      });
      toast.success(
        `Hasil kategori '${approvalCompId}' resmi DISAHKAN (${res.results.length} Pemenang) & dikunci dari perubahan sembarangan!`
      );
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mengesahkan hasil kategori.");
    }
  };

  const handleRevokeApproval = (compId: string) => {
    try {
      revokeCompetitionApprovalWithAudit(actor, {
        competitionId: compId,
        reason: "Pembukaan kunci resmi oleh Ketua Panitia / Superadmin untuk koreksi berita acara",
      });
      toast.info(`Kunci pengesahan kategori '${compId}' dibuka dengan catatan Audit Log.`);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal membuka kunci pengesahan.");
    }
  };

  const handleIssueCertificate = () => {
    try {
      const cert = issueCompetitionCertificate(actor, {
        registrationId: certRegId,
        judgeId: certJudgeId,
        committeeRecipientName: certCommitteeName,
        committeeTitle: certCommitteeTitle,
        recipientRole: certRoleType,
      });
      toast.success(
        `Sertifikat [${cert.recipientRole}] ${cert.certificateNumber} (${cert.predicateLabel}) untuk ${cert.recipientName} berhasil diterbitkan!`
      );
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menerbitkan sertifikat.");
    }
  };

  const handleBatchIssueCertificates = () => {
    try {
      const list = batchIssueCompetitionCertificates(actor, {
        competitionId: approvalCompId,
        includeParticipants: true,
      });
      toast.success(`Berhasil menerbitkan ${list.length} E-Sertifikat secara massal untuk kategori '${approvalCompId}'!`);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menerbitkan sertifikat massal.");
    }
  };

  const renderCertificateToPdfDoc = (doc: jsPDF, cert: FgCertificate, isFirstPage: boolean) => {
    if (!isFirstPage) doc.addPage("a4", "landscape");
    doc.setFillColor(245, 250, 247);
    doc.rect(10, 10, 277, 190, "F");
    doc.setDrawColor(16, 185, 129);
    doc.setLineWidth(1.5);
    doc.rect(12, 12, 273, 186);

    doc.setFontSize(11);
    doc.setTextColor(5, 150, 105);
    doc.text("PPG DAERAH MAGETAN TIMUR — FESTIVAL GENERUS 2026 / 1448 H", 148.5, 32, { align: "center" });

    doc.setFontSize(24);
    doc.setTextColor(15, 23, 42);
    doc.text("SERTIFIKAT PENGHARGAAN RESMI", 148.5, 48, { align: "center" });

    doc.setFontSize(10);
    doc.setTextColor(100, 116, 139);
    doc.text(`Nomor Sertifikat: ${cert.certificateNumber}`, 148.5, 58, { align: "center" });

    doc.setFontSize(12);
    doc.setTextColor(51, 65, 85);
    doc.text("Diberikan dengan bangga kepada:", 148.5, 76, { align: "center" });

    doc.setFontSize(22);
    doc.setTextColor(4, 120, 87);
    doc.text(cert.recipientName, 148.5, 92, { align: "center" });

    doc.setFontSize(12);
    doc.setTextColor(30, 41, 59);
    doc.text(
      `Atas partisipasi & prestasi sebagai [${cert.predicateLabel}] (${cert.recipientRole})`,
      148.5,
      108,
      { align: "center" }
    );
    doc.text(`Cabang / Bidang: ${cert.competitionName}`, 148.5, 118, { align: "center" });
    doc.text(`Asal Unit: ${cert.groupName} — ${cert.villageName} (${cert.regionName})`, 148.5, 128, {
      align: "center",
    });

    doc.setFontSize(10);
    doc.setTextColor(71, 85, 105);
    doc.text("Ketua Panitia Festival Generus", 75, 158, { align: "center" });
    doc.text(cert.signatoryKetuaPanitia || "H. Abdul Karim, S.Pd", 75, 178, { align: "center" });

    doc.text("Ketua Dewan Juri", 222, 158, { align: "center" });
    doc.text(cert.signatoryKetuaDewanJuri || "Ust. H. Ali Mahmudi, S.Pd.I", 222, 178, {
      align: "center",
    });

    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(`Token Verifikasi QR: ${cert.qrVerificationToken} • Disahkan: ${cert.issuedAt}`, 148.5, 190, {
      align: "center",
    });
  };

  const handleDownloadSingleCertPdf = (cert: FgCertificate) => {
    try {
      const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
      renderCertificateToPdfDoc(doc, cert, true);
      doc.save(`Sertifikat_${cert.recipientName.replace(/\s+/g, "_")}.pdf`);
      toast.success(`PDF Sertifikat '${cert.certificateNumber}' berhasil diunduh!`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mengunduh PDF sertifikat.");
    }
  };

  const handleDownloadBulkCertPdf = () => {
    try {
      if (store.certificates.length === 0) {
        toast.error("Belum ada sertifikat yang diterbitkan.");
        return;
      }
      const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
      store.certificates.forEach((c, idx) => renderCertificateToPdfDoc(doc, c, idx === 0));
      doc.save(`Sertifikat_Massal_Festival_Generus_2026_${store.certificates.length}_Item.pdf`);
      toast.success(`PDF Massal (${store.certificates.length} Sertifikat) berhasil diunduh!`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mengunduh PDF sertifikat massal.");
    }
  };

  const handleDownloadReport = (
    reportType: FestivalReportType,
    format: "CSV" | "EXCEL" | "PDF" = "CSV"
  ) => {
    try {
      const rep = exportFestivalReportData(actor, reportType);
      if (typeof window !== "undefined") {
        if (format === "CSV") {
          const blob = new Blob([rep.csvContent], { type: "text/csv;charset=utf-8;" });
          const url = URL.createObjectURL(blob);
          const link = document.createElement("a");
          link.href = url;
          link.setAttribute("download", rep.filename);
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
          URL.revokeObjectURL(url);
        } else if (format === "EXCEL") {
          const ws = XLSX.utils.aoa_to_sheet([rep.headers, ...rep.rows]);
          ws["!cols"] = rep.headers.map((h) => ({ wch: Math.max(12, Math.min(34, h.length + 8)) }));
          const lastCol = XLSX.utils.encode_col(Math.max(0, rep.headers.length - 1));
          ws["!autofilter"] = { ref: `A1:${lastCol}${Math.max(1, rep.rows.length + 1)}` };
          const wb = XLSX.utils.book_new();
          XLSX.utils.book_append_sheet(wb, ws, "Laporan_Festival");
          const xlsxFilename = rep.filename.replace(/\.csv$/i, ".xlsx");
          XLSX.writeFile(wb, xlsxFilename);
        } else if (format === "PDF") {
          const doc = new jsPDF({ orientation: "landscape" });
          doc.setFontSize(13);
          doc.text(rep.title, 14, 15);
          doc.setFontSize(9);
          doc.text(`Dicetak oleh: ${rep.generatedBy} • Waktu: ${rep.generatedAt}`, 14, 21);
          autoTable(doc, {
            startY: 26,
            head: [rep.headers],
            body: rep.rows,
            styles: { fontSize: 8 },
          });
          const pdfFilename = rep.filename.replace(/\.csv$/i, ".pdf");
          doc.save(pdfFilename);
        }
      }
      toast.success(`Laporan [${format}] '${rep.title}' (${rep.rows.length} baris) berhasil diunduh!`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mengunduh laporan.");
    }
  };

  const activeReg =
    store.registrations.find((r) => r.id === selectedScoreRegId) ||
    scopedRegistrations.find((r) => r.participantId !== null) ||
    store.registrations[0];
  const activeComp = store.competitions.find((c) => c.id === activeReg?.competitionId);
  const activeCriteria = store.criteria
    .filter((cr) => cr.competitionId === activeReg?.competitionId)
    .sort((a, b) => a.sequenceOrder - b.sequenceOrder);
  const activeArtwork = store.artworks.find((a) => a.registrationId === activeReg?.id);
  const visibleSubmissions = activeReg
    ? getScopedSubmissionsForActor(actor, activeReg.id, "stg-penyisihan")
    : [];

  const handleJudgeSubmit = (statusMode: ScoringSubmissionStatus) => {
    if (!activeReg) return;
    try {
      const numericCriteria: Record<string, number> = {};
      for (const cr of activeCriteria) {
        const raw = criteriaInputs[cr.code] ?? "92.00";
        numericCriteria[cr.code] = parseFloat(raw);
      }
      const res = submitJudgeScore(actor, {
        registrationId: activeReg.id,
        stageId: "stg-penyisihan",
        judgePosition: judgePos,
        criteriaScores: numericCriteria,
        penaltyDeduction: parseFloat(penaltyInput || "0"),
        judgeNotes: `Penilaian [${statusMode}] Juri ${judgePos}`,
        artworkId: activeArtwork?.id,
        status: statusMode,
      });
      toast.success(
        `Nilai [${statusMode}] Juri ${judgePos}: ${res.submission.finalJudgeScore.toFixed(2)} tersimpan! Rata-rata (J1+J2+J3)/3 = ${res.aggregatedResult.finalScore.toFixed(2)}`
      );
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal menyimpan nilai juri.");
    }
  };

  const handleOfficialRevision = (subId: string) => {
    try {
      const rev = reviseLockedSubmissionScore(actor, {
        submissionId: subId,
        newRawScore: 96.0,
        reason: "Koreksi resmi berita acara Ketua Dewan Juri",
      });
      toast.success(
        `Revisi resmi tersimpan (${rev.revision.previousScore.toFixed(2)} → ${rev.revision.newScore.toFixed(2)})!`
      );
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal merevisi nilai terkunci.");
    }
  };

  const handleReplaceJudge = () => {
    try {
      const updated = replaceAssignedJudgeWithAudit(actor, {
        competitionId: replaceCompId,
        judgePosition: replacePos,
        newJudgeId: "jdg-04",
        reason: replaceReason,
      });
      toast.success(
        `Juri posisi #${updated.judgePosition} pada ${replaceCompId} berhasil diganti ke ${updated.judgeId} dengan Audit Log!`
      );
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mengganti penugasan juri.");
    }
  };

  const handleBuzzerLock = (teamId: string) => {
    try {
      const m = pressQuizBuzzer(actor, { matchId: "qm-01", teamId });
      toast.success(`Bel Rebutan dikunci oleh ${m.buzzerLockedByTeamId}!`);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Buzzer sudah dikunci regu lain.");
    }
  };

  const handleResetBuzzer = () => {
    try {
      resetQuizBuzzerAndSetTurn(actor, {
        matchId: "qm-01",
        roundType: "GILIRAN",
        activeTurnTeamId: "fg-team-01",
      });
      toast.success("Bel buzzer dibuka kembali untuk soal berikutnya.");
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mereset buzzer.");
    }
  };

  const handleQuizScore = (
    teamId: string,
    roundType: "GILIRAN" | "LEMPARAN" | "REBUTAN" | "PENALTY",
    isCorrect: boolean
  ) => {
    try {
      const updated = recordQuizMatchScoreEvent(actor, {
        matchId: "qm-01",
        teamId,
        roundType,
        isCorrect,
        reason: `${roundType} (${isCorrect ? "Benar" : "Salah"})`,
      });
      toast.success(
        `Skor ${updated.teamName} diperbarui menjadi ${updated.totalScore.toFixed(0)} poin!`
      );
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal memperbarui skor Cerdas Cermat.");
    }
  };

  if (activeSubPage === "dewan_juri") {
    return (
      <div className="space-y-6 text-left animate-fade-in">
        <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
          <CardHeader className="p-0">
            <CardTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Scale className="h-4.5 w-4.5 text-emerald-600" />
              Manajemen Dewan Juri, Penugasan 3 Juri/Kategori & Penggantian Juri Ber-Audit
            </CardTitle>
            <CardDescription className="text-xs text-slate-500">
              Setiap juri hanya dapat menilai kategori yang ditugaskan; nilai juri lain disembunyikan sebelum ke-3 juri selesai
            </CardDescription>
          </CardHeader>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            {store.judges.map((j, idx) => (
              <div
                key={j.id}
                className="p-4 rounded-2xl border border-slate-200 bg-slate-50/70 space-y-2"
              >
                <div className="flex items-center justify-between">
                  <Badge className="bg-emerald-600 text-white text-[10px] font-bold">
                    Juri #{idx + 1} ({j.username})
                  </Badge>
                  {j.isChiefJudge && (
                    <Badge className="bg-amber-100 text-amber-800 border-none text-[10px] font-bold">
                      Ketua Juri
                    </Badge>
                  )}
                </div>
                <div className="font-bold text-sm text-slate-900">{j.fullName}</div>
                <div className="text-xs text-emerald-700 font-semibold">{j.honorificTitle}</div>
                <div className="text-[11px] text-slate-600">Spesialisasi: {j.specialization}</div>
              </div>
            ))}
          </div>

          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 grid grid-cols-1 sm:grid-cols-4 gap-3">
            <select
              value={replaceCompId}
              onChange={(e) => setReplaceCompId(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
            >
              {store.competitions.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <select
              value={replacePos}
              onChange={(e) => setReplacePos(Number(e.target.value) as 1 | 2 | 3)}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
            >
              <option value={1}>Ganti Juri Posisi #1</option>
              <option value={2}>Ganti Juri Posisi #2</option>
              <option value={3}>Ganti Juri Posisi #3</option>
            </select>
            <input
              type="text"
              value={replaceReason}
              onChange={(e) => setReplaceReason(e.target.value)}
              placeholder="Alasan penggantian juri"
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
            />
            <Button
              onClick={handleReplaceJudge}
              className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl"
            >
              Ganti ke Juri Cadangan (Audit Log)
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  if (activeSubPage === "penilaian") {
    const match = store.quizMatches[0];
    const compQueueInfo = activeComp
      ? getOfficialCompetitionQueue(actor, { competitionId: activeComp.id })
      : null;
    const orderedIndividualRegs = scopedRegistrations
      .filter((r) => r.participantId !== null)
      .slice()
      .sort((a, b) => (a.turnOrder || 9999) - (b.turnOrder || 9999));

    return (
      <div className="space-y-6 text-left animate-fade-in">
        {/* Official Published Draw Queue Banner for Judges */}
        {compQueueInfo && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 p-4 rounded-2xl bg-slate-900 text-white">
            <div>
              <span className="text-[10px] font-bold uppercase text-emerald-400 block">
                Dashboard Juri • Urutan Resmi Hasil Pengundian
              </span>
              <div className="text-sm font-black mt-0.5">
                {compQueueInfo.currentPerformer
                  ? `Tampil Sekarang: #${compQueueInfo.currentPerformer.queueNumber} • ${compQueueInfo.currentPerformer.entryName}`
                  : "Siap Menilai Sesuai Urutan Tampil"}
              </div>
              <div className="text-[11px] text-slate-300">
                {compQueueInfo.publishedDrawSession
                  ? `Mengikuti urutan resmi PUBLISHED (${compQueueInfo.publishedDrawSession.totalParticipants} peserta).`
                  : "Menggunakan urutan antrean standar arena."}
              </div>
            </div>
            <div className="flex flex-col justify-center md:items-end">
              <span className="text-[10px] font-bold uppercase text-amber-300">
                Peserta Berikutnya (NEXT UP):
              </span>
              <div className="text-xs font-bold text-white">
                {compQueueInfo.nextUpPerformer
                  ? `#${compQueueInfo.nextUpPerformer.queueNumber} • ${compQueueInfo.nextUpPerformer.entryName} (${compQueueInfo.nextUpPerformer.groupName})`
                  : "Tidak ada antrean tunggu berikutnya"}
              </div>
            </div>
          </div>
        )}

        {/* 1. Digital Scoring Engine & Physical Artwork Judging */}
        <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Scale className="h-4.5 w-4.5 text-emerald-600" />
                Mesin Penilaian Digital Berbobot & Karya Fisik: Nilai Akhir = (J1 + J2 + J3) / 3
              </h3>
              <p className="text-xs text-slate-500">
                Mendukung Draft, Submit, Finalize (Lock), Penilaian Karya Fisik F4, dan Revisi Resmi Ketua Dewan Juri
              </p>
            </div>
            <Badge className="bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
              Blind-Scoring Aktif ({visibleSubmissions.length} Nilai Juri Terlihat)
            </Badge>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200">
            <div>
              <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                Pilih Peserta Sesuai Urut Tampil
              </label>
              <select
                value={activeReg?.id || ""}
                onChange={(e) => setSelectedScoreRegId(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
              >
                {orderedIndividualRegs.map((r) => {
                  const c = store.competitions.find((x) => x.id === r.competitionId);
                  const part = store.participants.find((p) => p.id === r.participantId);
                  return (
                    <option key={r.id} value={r.id}>
                      Urut #{r.turnOrder || "-"} • {r.displayNumber} — {part?.snapshotFullName || r.groupName} ({c?.name})
                    </option>
                  );
                })}
              </select>
            </div>

            <div>
              <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                Posisi Dewan Juri
              </label>
              <select
                value={judgePos}
                onChange={(e) => setJudgePos(Number(e.target.value) as 1 | 2 | 3)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
              >
                <option value={1}>Juri 1 (Utama)</option>
                <option value={2}>Juri 2</option>
                <option value={3}>Juri 3</option>
              </select>
            </div>

            <div>
              <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                Potongan Penalti
              </label>
              <input
                type="number"
                step="0.25"
                min="0"
                value={penaltyInput}
                onChange={(e) => setPenaltyInput(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold"
              />
            </div>
          </div>

          {/* Physical Artwork Preview for Categories 1, 2, 3 */}
          {activeComp?.isPhysicalArtwork && activeArtwork && (
            <div className="p-4 rounded-xl bg-amber-50/70 border border-amber-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <Badge className="bg-amber-600 text-white text-[10px] font-bold">
                  <Palette className="h-3 w-3 mr-1 inline" /> ID Karya Fisik: {activeArtwork.artworkCode} (Kertas {activeArtwork.paperSize})
                </Badge>
                <div className="font-bold text-xs text-slate-900">
                  Tema Karya: {activeArtwork.titleOrTheme} • Lokasi Fisik: {activeArtwork.physicalStorageLocation}
                </div>
                <div className="text-[11px] text-slate-600">{activeArtwork.notes}</div>
              </div>
              <a
                href={activeArtwork.photoUrl}
                target="_blank"
                rel="noreferrer"
                className="text-xs font-bold text-amber-800 underline shrink-0"
              >
                Lihat Foto Karya F4
              </a>
            </div>
          )}

          {/* Dynamic Criteria Inputs */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            {activeCriteria.map((cr) => (
              <div key={cr.id} className="p-3 rounded-xl border border-slate-200 bg-white">
                <div className="flex items-center justify-between text-[10px] font-bold text-slate-500 mb-1">
                  <span>{cr.name}</span>
                  <Badge className="bg-slate-100 text-slate-800 text-[9px]">
                    Bobot {cr.weightPercent}%
                  </Badge>
                </div>
                <input
                  type="number"
                  step="0.25"
                  min="50"
                  max="100"
                  value={criteriaInputs[cr.code] ?? "92.00"}
                  onChange={(e) =>
                    setCriteriaInputs((prev) => ({ ...prev, [cr.code]: e.target.value }))
                  }
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-bold"
                />
              </div>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={() => handleJudgeSubmit("DRAFT")}
              className="text-xs font-bold rounded-xl"
            >
              Simpan Draft (Autosave)
            </Button>
            <Button
              onClick={() => handleJudgeSubmit("SUBMITTED")}
              className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl"
            >
              Submit Nilai Kriteria
            </Button>
            <Button
              onClick={() => handleJudgeSubmit("FINALIZED")}
              className="bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl"
            >
              <Lock className="h-3.5 w-3.5 mr-1" /> Finalisasi & Kunci Nilai
            </Button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-[10px] font-bold uppercase text-slate-400">
                  <th className="py-2 px-3">Rank</th>
                  <th className="py-2 px-3">Peserta & Kelompok</th>
                  <th className="py-2 px-3">Juri 1</th>
                  <th className="py-2 px-3">Juri 2</th>
                  <th className="py-2 px-3">Juri 3</th>
                  <th className="py-2 px-3">Nilai Akhir (J1+J2+J3)/3</th>
                  <th className="py-2 px-3">Tie-Breaker</th>
                  <th className="py-2 px-3">Status Kunci</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {store.scoringResults.map((sr) => {
                  const reg = store.registrations.find((r) => r.id === sr.registrationId);
                  const part = reg?.participantId
                    ? store.participants.find((p) => p.id === reg.participantId)
                    : null;
                  const sub1 = store.scoringSubmissions.find(
                    (s) => s.registrationId === sr.registrationId && s.judgePosition === 1
                  );
                  return (
                    <tr key={sr.id} className="hover:bg-slate-50/80">
                      <td className="py-2 px-3 font-black text-emerald-700">#{sr.rankNumber}</td>
                      <td className="py-2 px-3 font-bold text-slate-900">
                        {part?.snapshotFullName || reg?.displayNumber} ({reg?.groupName})
                      </td>
                      <td className="py-2 px-3 font-mono">{sr.judge1Score.toFixed(2)}</td>
                      <td className="py-2 px-3 font-mono">{sr.judge2Score.toFixed(2)}</td>
                      <td className="py-2 px-3 font-mono">{sr.judge3Score.toFixed(2)}</td>
                      <td className="py-2 px-3 font-mono font-black text-emerald-700">
                        {sr.finalScore.toFixed(2)}
                      </td>
                      <td className="py-2 px-3 font-mono text-slate-600">
                        {sr.tieBreakerScore.toFixed(2)}
                      </td>
                      <td className="py-2 px-3">
                        {sr.isLocked && sub1 ? (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handleOfficialRevision(sub1.id)}
                            className="h-6 px-2 text-[9px] font-bold rounded"
                          >
                            LOCKED • Revisi Resmi
                          </Button>
                        ) : (
                          <Badge className="bg-amber-50 text-amber-800 border-none text-[10px]">
                            OPEN
                          </Badge>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>

        {/* 2. Cerdas Cermat Engine (Turn, Buzzer Lock, & Score Event Log) */}
        <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Zap className="h-4.5 w-4.5 text-indigo-600" />
                Mesin Cerdas Cermat: Manajemen Giliran, Buzzer Lock & Log Perubahan Skor
              </h3>
              <p className="text-xs text-slate-500">
                Tie-Breaker CCA: 1. Skor Akhir → 2. Skor Rebutan → 3. Jumlah Jawaban Benar
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Badge className="bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-bold">
                Buzzer Lock: {match?.buzzerLockedByTeamId || "TERBUKA"}
              </Badge>
              <Button size="sm" variant="outline" onClick={handleResetBuzzer} className="h-7 text-[10px] font-bold rounded-lg">
                Reset Buzzer
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {store.quizLeaderboards.map((qlb, idx) => (
              <div
                key={qlb.id}
                className="p-4 rounded-2xl border border-slate-200 bg-slate-50/70 space-y-2.5"
              >
                <div className="flex items-center justify-between">
                  <Badge className="bg-slate-900 text-white text-[10px] font-bold">
                    Meja {String.fromCharCode(65 + idx)} • Rank #{qlb.rankInMatch}
                  </Badge>
                  <span className="font-display font-black text-lg text-indigo-700">
                    {qlb.totalScore.toFixed(0)} Pts
                  </span>
                </div>
                <div className="font-bold text-sm text-slate-900">{qlb.teamName}</div>
                <div className="text-[11px] text-slate-500">
                  Giliran: {qlb.wajibScore} | Rebutan: {qlb.rebutanScore} | Benar: {qlb.correctAnswersCount || 0}x
                </div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <Button
                    size="sm"
                    onClick={() => handleBuzzerLock(qlb.teamId)}
                    className="h-7 px-2 text-[10px] font-bold bg-amber-500 text-slate-950 rounded-lg"
                  >
                    Tekan Buzzer
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => handleQuizScore(qlb.teamId, "GILIRAN", true)}
                    className="h-7 px-2 text-[10px] font-bold bg-emerald-600 text-white rounded-lg"
                  >
                    +100 Giliran
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => handleQuizScore(qlb.teamId, "REBUTAN", true)}
                    className="h-7 px-2 text-[10px] font-bold bg-indigo-600 text-white rounded-lg"
                  >
                    +100 Rebutan
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => handleQuizScore(qlb.teamId, "REBUTAN", false)}
                    className="h-7 px-2 text-[10px] font-bold bg-rose-600 text-white rounded-lg"
                  >
                    -50 Rebutan
                  </Button>
                </div>
              </div>
            ))}
          </div>

          <div className="pt-2 border-t border-slate-100 space-y-1.5">
            <span className="text-[10px] font-bold uppercase text-slate-400 block">
              Log Perubahan Skor Cerdas Cermat (Soal, Tim, Operator, Skor Sebelum & Sesudah, Alasan, Waktu):
            </span>
            {store.quizScoreEvents.slice(0, 4).map((ev) => (
              <div
                key={ev.id}
                className="text-[11px] bg-slate-50 border border-slate-200/70 px-3 py-1.5 rounded-lg flex items-center justify-between"
              >
                <span>
                  <strong>[{ev.questionId}]</strong> Regu {ev.teamId} • {ev.reason} (Operator: {ev.operatorUsername})
                </span>
                <span className="font-mono font-bold text-indigo-700">
                  {ev.scoreBefore} → {ev.scoreAfter} ({ev.pointsDelta >= 0 ? `+${ev.pointsDelta}` : ev.pointsDelta})
                </span>
              </div>
            ))}
          </div>
        </Card>
      </div>
    );
  }

  if (activeSubPage === "hasil_juara") {
    const selectedApprovalComp = store.competitions.find((c) => c.id === approvalCompId);
    const currentWorkflow = selectedApprovalComp?.resultWorkflowStatus || "DRAFT";
    const { regionStandings } = calculateChampionshipStandings();
    const cfg = store.championshipConfig || {
      goldPoints: 7,
      silverPoints: 5,
      bronzePoints: 3,
      honorable1Points: 0,
      honorable2Points: 0,
      honorable3Points: 0,
    };

    return (
      <div className="space-y-6 text-left animate-fade-in">
        {/* 1. Result Management Workflow (DRAFT -> SCORING_COMPLETED -> JUDGE_VALIDATION -> PENDING_APPROVAL -> APPROVED -> PUBLISHED -> ARCHIVED) */}
        <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Lock className="h-4 w-4 text-emerald-600" />
                Alur Status Pengolahan Hasil & Pengesahan Berita Acara (Section 1 — Result Management)
              </h3>
              <p className="text-xs text-slate-500">
                Alur resmi: DRAFT → SCORING_COMPLETED → JUDGE_VALIDATION → PENDING_APPROVAL → APPROVED → PUBLISHED → ARCHIVED
              </p>
            </div>
            <Badge className="bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
              Status Aktif: {currentWorkflow} • {(store.approvals || []).filter((a) => a.approvalStatus === "APPROVED").length} Kategori Disahkan
            </Badge>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {RESULT_WORKFLOW_SEQUENCE.map((st) => {
              const isActive = currentWorkflow === st;
              return (
                <Button
                  key={st}
                  size="sm"
                  variant={isActive ? "default" : "outline"}
                  onClick={() => handleTransitionWorkflow(st)}
                  className={`h-7 px-2.5 text-[10px] font-bold rounded-lg ${
                    isActive ? "bg-emerald-600 text-white" : ""
                  }`}
                >
                  {st}
                </Button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200">
            <select
              value={approvalCompId}
              onChange={(e) => setApprovalCompId(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
            >
              {store.competitions.map((c) => {
                const isApv = (store.approvals || []).some(
                  (a) => a.competitionId === c.id && a.approvalStatus === "APPROVED"
                );
                return (
                  <option key={c.id} value={c.id}>
                    {c.name} [{c.resultWorkflowStatus || "DRAFT"}] {isApv ? "— DISAHKAN" : ""}
                  </option>
                );
              })}
            </select>
            <input
              type="text"
              value={approvalNotesInput}
              onChange={(e) => setApprovalNotesInput(e.target.value)}
              placeholder="Catatan berita acara pengesahan..."
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
            />
            <div className="flex gap-2">
              <Button
                onClick={handleApproveCompetition}
                className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl flex-1"
              >
                Sahkan & Publikasikan Hasil
              </Button>
              <Button
                variant="outline"
                onClick={() => handleRevokeApproval(approvalCompId)}
                className="text-xs font-bold rounded-xl"
              >
                Revisi / Buka Kunci
              </Button>
            </div>
          </div>
        </Card>

        {/* 2. Overall Champion Points Configurator & Daerah/Desa/Kelompok Standings (Section 2) */}
        <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Award className="h-4 w-4 text-amber-500" />
                Konfigurasi Poin Prestasi Juara Umum (Template: Juara I = 7, Juara II = 5, Juara III = 3)
              </h3>
              <p className="text-xs text-slate-500">
                Tie-Breaker Juara Umum: 1. Total Poin → 2. Juara I → 3. Juara II → 4. Juara III → 5. Keputusan Resmi Panitia
              </p>
            </div>
            <Badge className="bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold">
              Aktif: 🥇 {cfg.goldPoints}p • 🥈 {cfg.silverPoints}p • 🥉 {cfg.bronzePoints}p
            </Badge>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200">
            <div>
              <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                Poin Juara I (Default: 7)
              </label>
              <input
                type="number"
                value={goldPtsInput}
                onChange={(e) => setGoldPtsInput(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold"
              />
            </div>
            <div>
              <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                Poin Juara II (Default: 5)
              </label>
              <input
                type="number"
                value={silverPtsInput}
                onChange={(e) => setSilverPtsInput(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold"
              />
            </div>
            <div>
              <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                Poin Juara III (Default: 3)
              </label>
              <input
                type="number"
                value={bronzePtsInput}
                onChange={(e) => setBronzePtsInput(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold"
              />
            </div>
            <div className="flex items-end">
              <Button
                onClick={handleUpdateChampionshipConfig}
                className="w-full bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold rounded-xl"
              >
                Simpan Pengaturan Poin Admin
              </Button>
            </div>
          </div>

          {/* Akumulasi Tingkat Daerah */}
          {regionStandings.map((rs) => (
            <div
              key={rs.id}
              className="p-3.5 rounded-xl bg-emerald-950 text-white flex items-center justify-between flex-wrap gap-3 text-xs"
            >
              <div>
                <span className="text-[10px] uppercase tracking-wider text-emerald-300 font-bold block">
                  Akumulasi Tingkat Daerah (Bebas Hitung Ganda Lintas Tahap)
                </span>
                <span className="font-bold text-sm">
                  {rs.regionName} — Total {rs.totalAchievements || 0} Prestasi (🥇 {rs.goldCount} • 🥈 {rs.silverCount} • 🥉 {rs.bronzeCount})
                </span>
              </div>
              <Badge className="bg-amber-400 text-slate-950 font-black text-xs px-3 py-1">
                Total Akumulasi Daerah: {rs.totalPoints.toFixed(2)} Poin
              </Badge>
            </div>
          ))}
        </Card>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
            <CardHeader className="p-0">
              <CardTitle className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Award className="h-4 w-4 text-amber-500" />
                Klasemen Juara Umum Tingkat Desa (4 Desa Induk)
              </CardTitle>
            </CardHeader>
            <div className="space-y-2">
              {villageStandings.map((vs) => (
                <div
                  key={vs.id}
                  className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 text-xs space-y-1.5"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="font-bold text-slate-900">
                        #{vs.standingRank} {vs.villageName}
                      </span>
                      <span className="block text-[10px] text-slate-500">
                        Juara I: {vs.goldCount} | Juara II: {vs.silverCount} | Juara III: {vs.bronzeCount} ({vs.totalAchievements || 0} Prestasi)
                      </span>
                    </div>
                    <Badge className="bg-emerald-600 text-white text-xs font-black">
                      {vs.totalPoints.toFixed(2)} Poin
                    </Badge>
                  </div>
                  {vs.categoryContributions && vs.categoryContributions.length > 0 && (
                    <div className="text-[10px] text-slate-600 pt-1 border-t border-slate-200/60">
                      <strong>Rincian Kontribusi:</strong>{" "}
                      {vs.categoryContributions
                        .map((cc) => `${cc.competitionName} (${cc.predicateLabel}: +${cc.points}p - ${cc.entryName})`)
                        .join(" • ")}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Card>

          <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
            <CardHeader className="p-0">
              <CardTitle className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Award className="h-4 w-4 text-emerald-600" />
                Klasemen Juara Umum Tingkat Kelompok (Top 6 dari 30 Kelompok)
              </CardTitle>
            </CardHeader>
            <div className="space-y-2">
              {groupStandings.slice(0, 6).map((gs) => (
                <div
                  key={gs.id}
                  className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 text-xs space-y-1.5"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="font-bold text-slate-900">
                        #{gs.standingRank} {gs.groupName} ({gs.villageName})
                      </span>
                      <span className="block text-[10px] text-slate-500">
                        🥇 {gs.goldCount} • 🥈 {gs.silverCount} • 🥉 {gs.bronzeCount} ({gs.totalAchievements || 0} Prestasi)
                      </span>
                    </div>
                    <Badge className="bg-slate-900 text-white text-xs font-black">
                      {gs.totalPoints.toFixed(2)} Poin
                    </Badge>
                  </div>
                  {gs.achievementHistory && gs.achievementHistory.length > 0 && (
                    <div className="text-[10px] text-emerald-800 pt-1 border-t border-slate-200/60">
                      <strong>Riwayat Prestasi:</strong>{" "}
                      {gs.achievementHistory
                        .map((ah) => `${ah.entryName} — ${ah.predicateLabel} ${ah.competitionName} [${ah.stageId}] (+${ah.points}p)`)
                        .join(" | ")}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Card>
        </div>

        {/* 3. Multi-Stage Competition Advancement (Kelompok -> Desa -> Daerah) */}
        <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-indigo-600" />
                Seleksi & Perpindahan Tahap Berjenjang: Kelompok → Desa → Daerah (Section 3)
              </h3>
              <p className="text-xs text-slate-500">
                Pemenang pada satu tahap TIDAK otomatis terdaftar di tahap berikutnya sebelum melalui proses pengajuan (PROPOSED) & persetujuan validasi (APPROVED)
              </p>
            </div>
            <Badge className="bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-bold">
              {(store.stageAdvancements || []).length} Riwayat Perpindahan Tahap
            </Badge>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200">
            <select
              value={advRegId}
              onChange={(e) => setAdvRegId(e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
            >
              {store.registrations.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.registrationCode} ({r.displayNumber} • {r.groupName})
                </option>
              ))}
            </select>
            <select
              value={advTransition}
              onChange={(e) => setAdvTransition(e.target.value as "KELOMPOK_DESA" | "DESA_DAERAH")}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
            >
              <option value="KELOMPOK_DESA">Tahap: KELOMPOK → DESA</option>
              <option value="DESA_DAERAH">Tahap: DESA → DAERAH</option>
            </select>
            <input
              type="text"
              value={advNotes}
              onChange={(e) => setAdvNotes(e.target.value)}
              placeholder="Catatan seleksi / rekomendasi..."
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
            />
            <Button
              onClick={handleProposeAdvancement}
              className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl"
            >
              Ajukan ke Tahap Berikutnya
            </Button>
          </div>

          <div className="space-y-2">
            {(store.stageAdvancements || []).map((adv) => (
              <div
                key={adv.id}
                className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
              >
                <div>
                  <span className="font-bold text-slate-900">
                    {adv.entryName} ({adv.groupName} • {adv.villageName})
                  </span>
                  <span className="block text-[11px] text-slate-600">
                    Relasi Tahap: <strong>{adv.fromLevel} → {adv.toLevel}</strong> • Prestasi Asal: {adv.sourcePredicate} (Skor: {adv.sourceScore.toFixed(2)}) • Reg Asal: {adv.sourceRegistrationId} → Reg Tahap Baru:{" "}
                    <strong>{adv.targetRegistrationId || "Belum Terdaftar (Menunggu Persetujuan)"}</strong>
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Badge
                    className={
                      adv.status === "APPROVED"
                        ? "bg-emerald-600 text-white text-[10px]"
                        : adv.status === "REJECTED"
                          ? "bg-rose-600 text-white text-[10px]"
                          : "bg-amber-500 text-slate-950 text-[10px]"
                    }
                  >
                    {adv.status}
                  </Badge>
                  {adv.status === "PROPOSED" && (
                    <>
                      <Button
                        size="sm"
                        onClick={() => handleReviewAdvancement(adv.id, "APPROVED")}
                        className="h-7 px-2.5 text-[10px] font-bold bg-emerald-600 text-white rounded-lg"
                      >
                        Setujui & Daftarkan
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleReviewAdvancement(adv.id, "REJECTED")}
                        className="h-7 px-2.5 text-[10px] font-bold rounded-lg"
                      >
                        Tolak
                      </Button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>
    );
  }

  if (activeSubPage === "sertifikat" || activeSubPage === "laporan") {
    const integrity = verifyFestivalDataIntegrity();
    const previewReport = exportFestivalReportData(actor, selectedReportType);

    return (
      <div className="space-y-6 text-left animate-fade-in">
        {activeSubPage === "sertifikat" ? (
          <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <CardHeader className="p-0">
                <CardTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <FileText className="h-4.5 w-4.5 text-emerald-600" />
                  Generator Sertifikat Otomatis PDF: Peserta, Juara, Dewan Juri & Panitia (Section 5)
                </CardTitle>
                <CardDescription className="text-xs text-slate-500">
                  Sertifikat peserta & juara hanya dapat diterbitkan dari hasil yang telah disahkan (APPROVED). Mendukung unduh PDF individual & massal.
                </CardDescription>
              </CardHeader>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleBatchIssueCertificates}
                  className="text-xs font-bold rounded-xl"
                >
                  Terbitkan Massal Kategori Terpilih
                </Button>
                <Button
                  size="sm"
                  onClick={handleDownloadBulkCertPdf}
                  className="bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl"
                >
                  <Download className="h-3.5 w-3.5 mr-1.5" /> Unduh PDF Massal ({store.certificates.length})
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200">
              <div>
                <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                  Jenis Sertifikat
                </label>
                <select
                  value={certRoleType}
                  onChange={(e) =>
                    setCertRoleType(e.target.value as "JUARA" | "PESERTA" | "JURI" | "PANITIA")
                  }
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
                >
                  <option value="JUARA">1. Sertifikat Juara</option>
                  <option value="PESERTA">2. Sertifikat Peserta</option>
                  <option value="JURI">3. Sertifikat Dewan Juri</option>
                  <option value="PANITIA">4. Sertifikat Panitia</option>
                </select>
              </div>

              {(certRoleType === "JUARA" || certRoleType === "PESERTA") && (
                <div className="sm:col-span-2">
                  <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                    Pilih Registrasi Peserta / Tim
                  </label>
                  <select
                    value={certRegId}
                    onChange={(e) => setCertRegId(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
                  >
                    {store.registrations.map((r) => {
                      const comp = store.competitions.find((c) => c.id === r.competitionId);
                      const isApv = (store.approvals || []).some(
                        (a) => a.competitionId === r.competitionId && a.approvalStatus === "APPROVED"
                      );
                      return (
                        <option key={r.id} value={r.id}>
                          {r.registrationCode} ({r.displayNumber} • {comp?.name}) — {isApv ? "DISAHKAN" : "BELUM DISAHKAN"}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}

              {certRoleType === "JURI" && (
                <div className="sm:col-span-2">
                  <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                    Pilih Anggota Dewan Juri
                  </label>
                  <select
                    value={certJudgeId}
                    onChange={(e) => setCertJudgeId(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
                  >
                    {store.judges.map((j) => (
                      <option key={j.id} value={j.id}>
                        {j.fullName} ({j.honorificTitle} • {j.specialization})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {certRoleType === "PANITIA" && (
                <>
                  <div>
                    <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                      Nama Panitia
                    </label>
                    <input
                      type="text"
                      value={certCommitteeName}
                      onChange={(e) => setCertCommitteeName(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold uppercase text-slate-500 block mb-1">
                      Jabatan Kepanitiaan
                    </label>
                    <input
                      type="text"
                      value={certCommitteeTitle}
                      onChange={(e) => setCertCommitteeTitle(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
                    />
                  </div>
                </>
              )}

              <div className="flex items-end">
                <Button
                  onClick={handleIssueCertificate}
                  className="w-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl"
                >
                  Terbitkan E-Sertifikat Resmi
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {store.certificates.map((cert) => (
                <div
                  key={cert.id}
                  className="p-4 rounded-2xl border border-emerald-200 bg-emerald-50/40 space-y-2 flex flex-col justify-between"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <Badge className="bg-emerald-600 text-white text-[10px] font-bold">
                        {cert.certificateNumber}
                      </Badge>
                      <Badge className="bg-slate-900 text-white text-[9px] font-bold">
                        {cert.recipientRole}
                      </Badge>
                    </div>
                    <div className="font-bold text-sm text-slate-900">{cert.recipientName}</div>
                    <div className="text-xs text-slate-600">
                      {cert.predicateLabel} — {cert.competitionName} ({cert.groupName}, {cert.villageName})
                    </div>
                    <div className="text-[10px] font-mono text-emerald-800">
                      Token QR: {cert.qrVerificationToken}
                    </div>
                  </div>
                  <div className="pt-2 border-t border-emerald-200/60 flex justify-end">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => handleDownloadSingleCertPdf(cert)}
                      className="h-7 px-3 text-[10px] font-bold rounded-lg bg-white"
                    >
                      <Download className="h-3 w-3 mr-1" /> Unduh PDF Individual
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        ) : (
          <div className="space-y-6">
            {/* NEW v2.0: 4 Administrative Reporting Modes + Combinable Filters + PDF/Excel/Print */}
            {(() => {
              const adminReport = generateFestivalAdminReport(actor, {
                mode: adminReportMode,
                villageName: repVillageFilter,
                groupName: repGroupFilter,
                competitionId: repCompFilter,
                competitionType: repTypeFilter,
                registrationStatus: repStatusFilter,
                gender: repGenderFilter,
                search: repSearchFilter,
              });

              const handlePrintAdminReport = () => {
                if (typeof window === "undefined") return;
                const html = buildPrintableFestivalReportHtml(adminReport);
                const win = window.open("", "_blank", "width=1024,height=768");
                if (win) {
                  win.document.open();
                  win.document.write(html);
                  win.document.close();
                  win.focus();
                  win.print();
                } else {
                  window.print();
                }
              };

              return (
                <Card className="bg-white border border-emerald-200 rounded-2xl p-6 shadow-sm space-y-4">
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
                    <CardHeader className="p-0">
                      <CardTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
                        <FileText className="h-4.5 w-4.5 text-emerald-600" />
                        Laporan & Rekapitulasi Peserta & Kontingen (4 Mode Hierarkis + Export PDF/Excel/Print)
                      </CardTitle>
                      <CardDescription className="text-xs text-slate-500">
                        Membedakan jumlah pendaftaran lomba vs jumlah Generus unik secara akurat sesuai filter aktif & hak akses.
                      </CardDescription>
                    </CardHeader>
                    <Badge className="bg-emerald-600 text-white text-[10px] font-bold">
                      {adminReport.summary.totalRegistrations} Entri • {adminReport.summary.totalUniqueParticipants} Generus Unik
                    </Badge>
                  </div>

                  {/* 4 Mode Tabs */}
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { id: "BY_GROUP", label: "1. Laporan per Kelompok" },
                        { id: "BY_CATEGORY", label: "2. Laporan per Cabang Lomba" },
                        { id: "BY_VILLAGE", label: "3. Laporan per Desa" },
                        { id: "OVERALL_FESTIVAL", label: "4. Laporan Induk Festival" },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setAdminReportMode(m.id)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                          adminReportMode === m.id
                            ? "bg-emerald-600 text-white shadow-sm"
                            : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>

                  {/* Combinable Multi-Criteria Filters */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-6 gap-2 p-4 rounded-xl bg-slate-50 border border-slate-200">
                    <select
                      value={repVillageFilter}
                      onChange={(e) => {
                        setRepVillageFilter(e.target.value);
                        setRepGroupFilter("Semua");
                      }}
                      className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold"
                    >
                      <option value="Semua">Semua Desa</option>
                      {Object.keys(FESTIVAL_VILLAGE_GROUPS_MAP).map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>

                    <select
                      value={repGroupFilter}
                      onChange={(e) => setRepGroupFilter(e.target.value)}
                      className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold"
                    >
                      <option value="Semua">Semua Kelompok</option>
                      {(repVillageFilter !== "Semua"
                        ? FESTIVAL_VILLAGE_GROUPS_MAP[repVillageFilter] || []
                        : Object.values(FESTIVAL_VILLAGE_GROUPS_MAP).flat()
                      ).map((g) => (
                        <option key={g} value={g}>
                          {g}
                        </option>
                      ))}
                    </select>

                    <select
                      value={repCompFilter}
                      onChange={(e) => setRepCompFilter(e.target.value)}
                      className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold"
                    >
                      <option value="ALL">Semua Cabang</option>
                      {store.competitions.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>

                    <select
                      value={repTypeFilter}
                      onChange={(e) => setRepTypeFilter(e.target.value as CompetitionType | "ALL")}
                      className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold"
                    >
                      <option value="ALL">Semua Tipe</option>
                      <option value="INDIVIDUAL">Individu</option>
                      <option value="QUIZ_TEAM">Beregu / Cerdas Cermat</option>
                    </select>

                    <select
                      value={repGenderFilter}
                      onChange={(e) =>
                        setRepGenderFilter(e.target.value as "Laki-laki" | "Perempuan" | "ALL")
                      }
                      className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold"
                    >
                      <option value="ALL">Semua L/P</option>
                      <option value="Laki-laki">Laki-laki</option>
                      <option value="Perempuan">Perempuan</option>
                    </select>

                    <input
                      type="text"
                      value={repSearchFilter}
                      onChange={(e) => setRepSearchFilter(e.target.value)}
                      placeholder="Cari Nama / NIS..."
                      className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold"
                    />
                  </div>

                  {/* Distinct Metric Summary Cards + Export Action Buttons */}
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 p-3.5 rounded-xl bg-emerald-50/60 border border-emerald-200">
                    <div className="flex flex-wrap gap-3 text-xs text-slate-700">
                      <span><strong>Individu:</strong> {adminReport.summary.totalIndividualRegistrations}</span>
                      <span><strong>Beregu:</strong> {adminReport.summary.totalTeamRegistrations}</span>
                      <span><strong>Total Entri:</strong> {adminReport.summary.totalRegistrations}</span>
                      <span className="text-emerald-800 font-bold">
                        <strong>Generus Unik:</strong> {adminReport.summary.totalUniqueParticipants}
                      </span>
                      <span><strong>Cabang:</strong> {adminReport.summary.totalCategories}</span>
                      <span><strong>Kelompok:</strong> {adminReport.summary.totalGroups}</span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        onClick={() => buildFestivalReportPdf(adminReport, { download: true })}
                        className="bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl"
                      >
                        <Download className="h-3.5 w-3.5 mr-1" /> Export PDF
                      </Button>
                      <Button
                        size="sm"
                        onClick={() =>
                          buildFestivalReportWorkbookBuffer(adminReport, { download: true })
                        }
                        className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl"
                      >
                        <Download className="h-3.5 w-3.5 mr-1" /> Export Excel (.xlsx)
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={handlePrintAdminReport}
                        className="text-xs font-bold rounded-xl bg-white"
                      >
                        <Printer className="h-3.5 w-3.5 mr-1" /> Print
                      </Button>
                    </div>
                  </div>

                  {/* On-Screen Synchronized Preview Table */}
                  <div className="overflow-x-auto border border-slate-200 rounded-xl bg-white max-h-80">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead className="sticky top-0 bg-slate-50">
                        <tr className="border-b border-slate-200 text-[10px] font-bold uppercase text-slate-400">
                          {adminReport.headers.map((h, i) => (
                            <th key={i} className="py-2 px-3">
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {adminReport.tableRows.slice(0, 50).map((row, idx) => (
                          <tr key={idx} className="hover:bg-slate-50">
                            {row.map((cell, cIdx) => (
                              <td key={cIdx} className="py-1.5 px-3 text-slate-700">
                                {cell}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
              );
            })()}

            <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
            <CardHeader className="p-0">
              <CardTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Download className="h-4.5 w-4.5 text-emerald-600" />
                Pusat 11 Laporan & Analitik Festival Generus (Export PDF, Excel .xlsx & CSV — Section 6)
              </CardTitle>
              <CardDescription className="text-xs text-slate-500">
                Pilih satu dari 11 laporan resmi di bawah ini lalu unduh dalam format PDF, Excel (.xlsx), atau CSV
              </CardDescription>
            </CardHeader>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200">
              <select
                value={selectedReportType}
                onChange={(e) => setSelectedReportType(e.target.value as FestivalReportType)}
                className="sm:col-span-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold"
              >
                <option value="PESERTA_PER_KATEGORI">1. Jumlah Peserta per Kategori (17 Lomba)</option>
                <option value="PESERTA_PER_JENJANG">2. Jumlah Peserta per Jenjang Pendidikan</option>
                <option value="PESERTA_PER_ORGANISASI">3. Jumlah Peserta per Kelompok / Desa / Daerah</option>
                <option value="STATISTIK_PENDAFTARAN">4. Statistik Status Pendaftaran</option>
                <option value="PRESENSI_QR">5. Kehadiran Peserta (Presensi QR Check-in)</option>
                <option value="PROGRES_PENILAIAN">6. Progres Penilaian 3 Juri & Status Hasil</option>
                <option value="REKAP_NILAI">7. Hasil Seluruh Kategori (Rekap Nilai & Rank)</option>
                <option value="PERINGKAT_KONTINGEN">8. Peringkat Kontingen Kelompok (30 Kontingen)</option>
                <option value="JUARA_UMUM">9. Rekap Juara Umum (Daerah, Desa & Kelompok)</option>
                <option value="RIWAYAT_PERUBAHAN_NILAI">10. Riwayat Perubahan & Revisi Nilai</option>
                <option value="LAPORAN_OPERASIONAL">11. Laporan Operasional Festival & Audit Log</option>
              </select>

              <div className="sm:col-span-2 flex flex-wrap gap-2">
                <Button
                  onClick={() => handleDownloadReport(selectedReportType, "PDF")}
                  className="bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl flex-1"
                >
                  <Download className="h-3.5 w-3.5 mr-1" /> Export PDF
                </Button>
                <Button
                  onClick={() => handleDownloadReport(selectedReportType, "EXCEL")}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl flex-1"
                >
                  <Download className="h-3.5 w-3.5 mr-1" /> Export Excel (.xlsx)
                </Button>
                <Button
                  onClick={() => handleDownloadReport(selectedReportType, "CSV")}
                  variant="outline"
                  className="text-xs font-bold rounded-xl flex-1"
                >
                  <Download className="h-3.5 w-3.5 mr-1" /> Export CSV
                </Button>
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-xl p-3 bg-white">
              <div className="text-xs font-bold text-slate-900 mb-2">
                Pratinjau: {previewReport.title} ({previewReport.rows.length} Baris)
              </div>
              <table className="w-full text-left border-collapse text-[11px]">
                <thead>
                  <tr className="border-b border-slate-200 text-[10px] font-bold uppercase text-slate-400">
                    {previewReport.headers.map((h, i) => (
                      <th key={i} className="py-1.5 px-2">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {previewReport.rows.slice(0, 8).map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-slate-50">
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className="py-1.5 px-2 text-slate-700">
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-900">
                  Status Verifikasi Integritas Data (Part 3 Section 8):
                </span>
                <Badge
                  className={
                    integrity.valid
                      ? "bg-emerald-600 text-white text-[10px] font-bold"
                      : "bg-rose-600 text-white text-[10px] font-bold"
                  }
                >
                  {integrity.valid ? "100% VALID & KONSISTEN" : "PERLU PERHATIAN"}
                </Badge>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] text-slate-700">
                <div>✅ Bebas Hitung Ganda Poin Juara Umum: {String(integrity.zeroDoubleChampionshipPoints)}</div>
                <div>✅ Bebas Duplikasi Hasil Lomba: {String(integrity.zeroDuplicateResults)}</div>
                <div>✅ Hasil Final = Data Sumber: {String(integrity.finalResultsMatchSource)}</div>
                <div>✅ Bebas Bocor Lintas Organisasi: {String(integrity.zeroCrossOrgLeakage)}</div>
                <div>✅ Revisi Wajib Alasan: {String(integrity.allRevisionsHaveReason)}</div>
                <div>✅ Standar Timestamp ISO-8601: {String(integrity.allTimestampsIsoValid)}</div>
              </div>
            </div>
          </Card>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6 text-left animate-fade-in">
      <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
        <CardHeader className="p-0">
          <CardTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Shield className="h-4.5 w-4.5 text-emerald-600" />
            Matriks Hak Akses 15 Role & Keamanan 3-Lapis (Frontend + Backend API + PostgreSQL RLS)
          </CardTitle>
        </CardHeader>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {ALL_FESTIVAL_ROLES.map((roleName) => {
            const pages = getAccessibleFestivalPages(roleName);
            const isCurrent = actor.role === roleName;
            return (
              <div
                key={roleName}
                className={`p-3.5 rounded-xl border text-xs ${
                  isCurrent
                    ? "bg-emerald-50 border-emerald-400 shadow-sm"
                    : "bg-slate-50/70 border-slate-200"
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="font-bold text-slate-900">{roleName}</span>
                  <Badge className="bg-slate-900 text-white text-[9px] font-bold">
                    {pages.length} Menu
                  </Badge>
                </div>
                <p className="text-[10px] text-slate-500">
                  Akses modul: {pages.slice(0, 4).join(", ")}
                  {pages.length > 4 ? ` +${pages.length - 4} lainnya` : ""}
                </p>
              </div>
            );
          })}
        </div>
      </Card>

      <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
        <CardHeader className="p-0">
          <CardTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Database className="h-4.5 w-4.5 text-indigo-600" />
            Status Skema Database Modular Festival Generus ({ALL_38_FG_TABLES.length} Tabel `fg_*` Ber-RLS)
          </CardTitle>
        </CardHeader>
        <div className="flex flex-wrap gap-1.5">
          {ALL_38_FG_TABLES.map((tbl) => (
            <span
              key={tbl}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-200 text-[11px] font-mono font-semibold text-slate-800"
            >
              <CheckCircle2 className="h-3 w-3 text-emerald-600" />
              {tbl}
            </span>
          ))}
        </div>
      </Card>

      <Card className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
        <CardHeader className="p-0">
          <CardTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
            <History className="h-4.5 w-4.5 text-emerald-600" />
            Log Audit Aktivitas & Keamanan Lengkap (fg_audit_logs)
          </CardTitle>
        </CardHeader>
        <div className="space-y-2 max-h-64 overflow-y-auto">
          {store.auditLogs.map((log) => (
            <div
              key={log.id}
              className="p-3 rounded-xl bg-slate-50 border border-slate-200/70 text-xs flex items-center justify-between gap-4"
            >
              <div>
                <span className="font-bold text-slate-900">
                  [{log.actionCategory}] {log.actorUsername} ({log.actorRole})
                </span>
                <p className="text-[11px] text-slate-600 mt-0.5">{log.description}</p>
              </div>
              <span className="text-[10px] font-mono text-slate-400 shrink-0">
                {log.entityTable}
              </span>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
