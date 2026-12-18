// ============================================================================
// AUTOMATED QA & SECURITY TEST SUITE: FESTIVAL GENERUS v2.0
// Covers Generus Single-Source Integration, RBAC, 4-Mode Reporting (PDF/XLSX),
// CSPRNG Random Draw & SHA-256 Lock Integrity, Publication Gate, Queue & Judge
// ============================================================================

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  createCompetitionRegistration,
  enrollParticipantFromGenerus,
  getEligibleGenerusDirectory,
  getFestivalStore,
  getFestivalVillageGroupDirectory,
  registerGenerusToCompetition,
  registerTeamForCompetition,
  removeFestivalRegistration,
  resetFestivalStoreToSeed,
  resolveCanonicalFestivalActor,
  saveFestivalStore,
  submitJudgeScore,
  updateArenaParticipantQueue,
} from "@/lib/festival/festivalService";
import {
  cancelDrawSession,
  computeCanonicalParticipantSnapshotHash,
  createOrPrepareDrawSession,
  csprngFisherYatesShuffle,
  executeRandomDraw,
  getDrawSessionsView,
  getOfficialCompetitionQueue,
  lockDrawParticipantList,
  publishDrawResults,
} from "@/lib/festival/drawEngine";
import {
  buildFestivalReportPdf,
  buildFestivalReportWorkbookBuffer,
  buildPrintableFestivalReportHtml,
  exportPublishedDrawStartList,
  generateFestivalAdminReport,
} from "@/lib/festival/reportingEngine";
import { getGenerus } from "@/lib/mockData";

test("v2 QA 1 — Migration 20261218 Schema, TEXT FK Safety & Zero Math.random in drawEngine", () => {
  const migrationPath = path.join(
    process.cwd(),
    "supabase/migrations/20261218_festival_generus_v2_draw_and_realtime.sql"
  );
  assert.ok(fs.existsSync(migrationPath), "Migration v2 harus tersedia");
  const sql = fs.readFileSync(migrationPath, "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.fg_draw_sessions/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.fg_draw_entries/);
  assert.match(sql, /fg_is_global_festival_admin\(\)/);
  assert.doesNotMatch(sql, /REFERENCES public\.fg_events\(id\).*uuid/i);

  const drawEnginePath = path.join(process.cwd(), "src/lib/festival/drawEngine.ts");
  const drawEngineSrc = fs.readFileSync(drawEnginePath, "utf8");
  const codeWithoutComments = drawEngineSrc
    .replace(/\/\/.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  assert.equal(
    /Math\.random\s*\(/.test(codeWithoutComments),
    false,
    "drawEngine.ts DILARANG menggunakan Math.random()"
  );
});

test("v2 QA 2 — Generus Single-Source-of-Truth, Hierarchical Org Wizard, Multi-Category & RBAC Cross-Scope Denial", () => {
  resetFestivalStoreToSeed();
  const superAdmin = resolveCanonicalFestivalActor("superadminaldi");
  const adminDesaSelatan = resolveCanonicalFestivalActor("desaselatan1");
  const adminKaras = resolveCanonicalFestivalActor("adminkaras1");

  const karasOrg = getFestivalVillageGroupDirectory(adminKaras);
  assert.equal(karasOrg.length, 1);
  assert.equal(karasOrg[0].villageName, "Desa Selatan");
  assert.deepEqual(karasOrg[0].groups, ["Kelompok Karas"]);

  const desaOrg = getFestivalVillageGroupDirectory(adminDesaSelatan);
  assert.equal(desaOrg.length, 1);
  assert.equal(desaOrg[0].villageName, "Desa Selatan");
  assert.equal(desaOrg[0].groups.length, 7);

  // Cross-village & cross-group directory queries MUST be blocked server/service-side
  assert.throws(() => {
    getEligibleGenerusDirectory(adminDesaSelatan, { villageName: "Desa Utara" });
  }, /DENY/);
  assert.throws(() => {
    getEligibleGenerusDirectory(adminKaras, { groupName: "Kelompok Soco" });
  }, /DENY/);

  // Direct Generus PK registration + Multi-category eligibility
  const generusList = getGenerus().filter((g) => g.namaKelompok === "Kelompok Karas" && g.usia <= 12);
  const sampleGen = generusList[0];
  assert.ok(sampleGen, "Data master Generus Kelompok Karas tersedia");

  const reg1 = registerGenerusToCompetition(adminKaras, {
    generusId: sampleGen.id,
    competitionId: "fg-comp-adzan-sd",
    overrideEducationLevel: "SD",
  });
  assert.equal(reg1.participant.generusId, sampleGen.id);

  // Duplicate in SAME category must throw
  assert.throws(() => {
    registerGenerusToCompetition(adminKaras, {
      generusId: sampleGen.id,
      competitionId: "fg-comp-adzan-sd",
      overrideEducationLevel: "SD",
    });
  }, /Duplikasi/);

  // Participating in DIFFERENT category must succeed cleanly (multi-category support)
  const reg2 = registerGenerusToCompetition(adminKaras, {
    generusId: sampleGen.id,
    competitionId: "fg-comp-kaligrafi-sd13",
    overrideEducationLevel: "SD 1-3",
  });
  assert.equal(reg2.registration.participantId, reg1.participant.id);

  // Verify unique Generus vs registration counts in Admin Report
  const groupReport = generateFestivalAdminReport(adminKaras, {
    mode: "BY_GROUP",
    groupName: "Kelompok Karas",
  });
  assert.ok(
    groupReport.summary.totalRegistrations >= groupReport.summary.totalUniqueParticipants,
    "Laporan wajib membedakan total entri lomba vs jumlah Generus unik"
  );

  // Remove registration succeeds before draw lock
  const withdrawn = removeFestivalRegistration(superAdmin, reg2.registration.id, "Batal ikut kaligrafi");
  assert.equal(withdrawn.status, "WITHDRAWN");
});

test("v2 QA 3 — 4 Reporting Modes (Group, Category, Village, Overall), Combinable Filters & PDF/XLSX/Print Generation", () => {
  resetFestivalStoreToSeed();
  const superAdmin = resolveCanonicalFestivalActor("superadminaldi");
  const adminKaras = resolveCanonicalFestivalActor("adminkaras1");

  const byGroup = generateFestivalAdminReport(superAdmin, {
    mode: "BY_GROUP",
    villageName: "Desa Selatan",
    groupName: "Kelompok Karas",
  });
  assert.ok(byGroup.tableRows.length >= 2);
  assert.ok(byGroup.rawRows.every((r) => r.groupName === "Kelompok Karas"));

  const byCategory = generateFestivalAdminReport(superAdmin, {
    mode: "BY_CATEGORY",
    competitionId: "fg-comp-tahfidz-sd",
  });
  assert.ok(byCategory.tableRows.length >= 3);
  assert.ok(byCategory.rawRows.every((r) => r.competitionId === "fg-comp-tahfidz-sd"));

  const byVillage = generateFestivalAdminReport(superAdmin, {
    mode: "BY_VILLAGE",
    villageName: "Desa Selatan",
  });
  assert.ok(byVillage.rawRows.every((r) => r.villageName === "Desa Selatan"));

  const overall = generateFestivalAdminReport(superAdmin, {
    mode: "OVERALL_FESTIVAL",
    competitionType: "QUIZ_TEAM",
  });
  assert.ok(overall.rawRows.every((r) => r.competitionType === "QUIZ_TEAM"));

  // Scoped role cannot bypass report filters for another group
  const karasOnly = generateFestivalAdminReport(adminKaras, {
    mode: "OVERALL_FESTIVAL",
    villageName: "Desa Utara",
  });
  assert.equal(karasOnly.tableRows.length, 0);

  // Real PDF, multi-sheet XLSX & Print HTML output
  const pdfBytes = buildFestivalReportPdf(byCategory);
  assert.ok(pdfBytes.byteLength > 1000, "PDF harus menghasilkan bytes dokumen valid");
  const pdfHeader = new TextDecoder().decode(pdfBytes.slice(0, 5));
  assert.equal(pdfHeader, "%PDF-");

  const xlsxBytes = buildFestivalReportWorkbookBuffer(byCategory);
  assert.ok(xlsxBytes.byteLength > 1000, "XLSX harus menghasilkan workbook zip valid");
  assert.equal(xlsxBytes[0], 0x50); // 'P'
  assert.equal(xlsxBytes[1], 0x4b); // 'K'

  const html = buildPrintableFestivalReportHtml(byGroup);
  assert.match(html, /PPG Magtim/);
  assert.match(html, /Generus Unik/);
});

test("v2 QA 4 — CSPRNG Random Draw, Mandatory LOCK, Tamper Detection, Superadmin-Only Publish & Queue Sync + Judge Integration", () => {
  resetFestivalStoreToSeed();
  const superAdmin = resolveCanonicalFestivalActor("superadminaldi");
  const ketuaPanitia = resolveCanonicalFestivalActor("ketuapanitia1");
  const adminDesaSelatan = resolveCanonicalFestivalActor("desaselatan1");
  const operatorArena = resolveCanonicalFestivalActor("operatorarena1");
  const juri1 = resolveCanonicalFestivalActor("juri1");

  // 1. Admin Desa CANNOT initiate/lock/execute global draw
  assert.throws(() => {
    createOrPrepareDrawSession(adminDesaSelatan, {
      competitionId: "fg-comp-tahfidz-sd",
      roundLabel: "PRELIMINARY",
    });
  }, /DENY/);

  // 2. Prepare Individual Draw Session (Tahfidz SD)
  const session = createOrPrepareDrawSession(ketuaPanitia, {
    competitionId: "fg-comp-tahfidz-sd",
    roundLabel: "PRELIMINARY",
  });
  assert.equal(session.status, "READY");
  assert.equal(session.entityType, "INDIVIDUAL");
  assert.ok(session.totalParticipants >= 3);
  assert.equal(session.participantSnapshotHash.length, 64);

  // 3. Cannot draw before LOCKED
  assert.throws(() => {
    executeRandomDraw(ketuaPanitia, session.id);
  }, /wajib dikunci/);

  // 4. Cannot create duplicate active draw session for same competition/round
  assert.throws(() => {
    createOrPrepareDrawSession(superAdmin, {
      competitionId: "fg-comp-tahfidz-sd",
      roundLabel: "PRELIMINARY",
    });
  }, /sudah ada/);

  // 5. Lock participant list
  const locked = lockDrawParticipantList(ketuaPanitia, session.id);
  assert.equal(locked.status, "LOCKED");
  assert.equal(locked.lockedBy, "ketuapanitia1");

  // Verify deleting/withdrawing registration is blocked once locked in draw
  assert.throws(() => {
    removeFestivalRegistration(superAdmin, locked.participantSnapshot[0].registrationId);
  }, /terkunci dalam sesi pengundian/);

  // 6. Tamper check: simulate tampering snapshot item in store without updating hash
  const tamperStore = getFestivalStore();
  const tamperSession = tamperStore.drawSessions!.find((s) => s.id === locked.id)!;
  const originalName = tamperSession.participantSnapshot[0].displayName;
  tamperSession.participantSnapshot[0].displayName = "TAMPERED_NAME";
  saveFestivalStore(tamperStore);
  assert.notEqual(
    computeCanonicalParticipantSnapshotHash(tamperSession.participantSnapshot),
    tamperSession.participantSnapshotHash
  );
  assert.throws(() => {
    executeRandomDraw(ketuaPanitia, locked.id);
  }, /SECURITY ALERT/);
  // Restore clean snapshot
  tamperSession.participantSnapshot[0].displayName = originalName;
  saveFestivalStore(tamperStore);

  // 7. Execute CSPRNG Random Draw -> COMPLETED (NOT PUBLISHED YET!)
  const { session: completed, entries } = executeRandomDraw(ketuaPanitia, locked.id);
  assert.equal(completed.status, "COMPLETED");
  assert.ok(completed.resultHash && completed.resultHash.length === 64);
  assert.equal(entries.length, completed.totalParticipants);

  // Ensure permutation completeness 1..N without duplicates/gaps
  const seqSet = new Set(entries.map((e) => e.drawSequenceNumber));
  assert.equal(seqSet.size, entries.length);
  for (let i = 1; i <= entries.length; i++) {
    assert.ok(seqSet.has(i), `Nomor urut ${i} wajib ada tepat satu`);
  }

  // Published dashboard must remain empty before Superadmin PUBLISH
  assert.equal(
    getDrawSessionsView(adminDesaSelatan, {
      competitionId: "fg-comp-tahfidz-sd",
      onlyPublished: true,
    }).length,
    0
  );

  // 8. Non-Superadmin CANNOT publish!
  assert.throws(() => {
    publishDrawResults(ketuaPanitia, completed.id);
  }, /HANYA dapat dilakukan oleh Superadmin/);

  // 9. Superadmin publishes -> PUBLISHED & synced to Competition Queue & Judge View
  const pub = publishDrawResults(superAdmin, completed.id);
  assert.equal(pub.session.status, "PUBLISHED");
  assert.equal(pub.syncedQueueCount, entries.length);

  const officialQueue = getOfficialCompetitionQueue(operatorArena, {
    competitionId: "fg-comp-tahfidz-sd",
    roundLabel: "PRELIMINARY",
  });
  assert.ok(officialQueue.publishedDrawSession);
  assert.equal(
    officialQueue.queues[0].registrationId,
    entries[0].registrationId,
    "Antrean resmi arena wajib mengikuti urutan #1 hasil pengundian PUBLISHED"
  );

  // Export official start-list PDF & XLSX
  const drawPdf = exportPublishedDrawStartList({
    competitionName: pub.session.competitionName,
    roundLabel: pub.session.roundLabel,
    entries,
    publishedBy: pub.session.publishedBy,
    publishedAt: pub.session.publishedAt,
    resultHash: pub.session.resultHash,
    format: "PDF",
  });
  assert.ok(drawPdf.byteLength > 800);

  // 10. Operational Arena Statuses (WAITING -> READY -> PERFORMING -> COMPLETED) + Judge Scoring
  const firstQueue = officialQueue.queues[0];
  const readyQ = updateArenaParticipantQueue(operatorArena, {
    registrationId: firstQueue.registrationId,
    callStatus: "READY",
  });
  assert.equal(readyQ.callStatus, "READY");

  const perfQ = updateArenaParticipantQueue(operatorArena, {
    registrationId: firstQueue.registrationId,
    callStatus: "PERFORMING",
  });
  assert.equal(perfQ.callStatus, "PERFORMING");

  const scoreSub = submitJudgeScore(juri1, {
    registrationId: firstQueue.registrationId,
    stageId: "stg-semifinal",
    judgePosition: 1,
    rawScore: 95,
    judgeNotes: "Penampilan sesuai nomor urut pengundian",
  });
  assert.equal(scoreSub.submission.finalJudgeScore, 95);

  const doneQ = updateArenaParticipantQueue(operatorArena, {
    registrationId: firstQueue.registrationId,
    callStatus: "COMPLETED",
  });
  assert.equal(doneQ.callStatus, "COMPLETED");

  // 11. Cancel & Re-draw workflow preserves history
  assert.throws(() => {
    cancelDrawSession(ketuaPanitia, { sessionId: pub.session.id, reason: "Tidak berwenang" });
  }, /DENY/);

  const cancelled = cancelDrawSession(superAdmin, {
    sessionId: pub.session.id,
    reason: "Penambahan peserta susulan resmi dengan persetujuan panitia",
  });
  assert.equal(cancelled.cancelledSession.status, "CANCELLED");
  assert.equal(cancelled.historicalEntriesCount, entries.length);

  // Fresh TEAM draw (Cerdas Cermat SD)
  const teamSession = createOrPrepareDrawSession(superAdmin, {
    competitionId: "fg-comp-cca-sd",
    roundLabel: "FINAL",
  });
  assert.equal(teamSession.entityType, "TEAM");
  lockDrawParticipantList(superAdmin, teamSession.id);
  const teamDraw = executeRandomDraw(superAdmin, teamSession.id);
  assert.equal(teamDraw.session.status, "COMPLETED");
  assert.ok(teamDraw.entries[0].teamMemberNames && teamDraw.entries[0].teamMemberNames.length >= 2);
});

test("v2 QA 5 — CSPRNG Randomness Uniformity & Performance (500 Items Shuffle)", () => {
  const sample = Array.from({ length: 500 }, (_, i) => i + 1);
  const t0 = Date.now();
  const s1 = csprngFisherYatesShuffle(sample);
  const s2 = csprngFisherYatesShuffle(sample);
  const elapsed = Date.now() - t0;

  assert.equal(s1.length, 500);
  assert.equal(new Set(s1).size, 500);
  assert.notDeepEqual(s1, sample);
  assert.notDeepEqual(s1, s2, "Dua pengundian CSPRNG berturut-turut tidak boleh identik");
  assert.ok(elapsed < 500, `500-item CSPRNG shuffle terlalu lambat: ${elapsed}ms`);

  // Also test team validation for configurable min/max sizes cleanly
  resetFestivalStoreToSeed();
  const superAdmin = resolveCanonicalFestivalActor("superadminaldi");
  const allGenerus = getGenerus().filter((g) => g.usia <= 12);
  const pA = enrollParticipantFromGenerus(superAdmin, allGenerus[0].id, undefined, "SD 4-6");
  assert.throws(() => {
    registerTeamForCompetition(superAdmin, {
      competitionId: "fg-comp-cca-sd",
      teamName: "Regu Invalid 1 Orang",
      memberParticipantIds: [pA.id],
    });
  }, /mewajibkan 2 s\/d 3 peserta/);
});
