import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { resetJamaahStoreToSeed, createJamaahRecord, resolveJamaahActor } from "../src/lib/jamaah/jamaahService.ts";
import { canRoleAccessTab } from "../src/lib/quickAccess.ts";
import { issueSessionToken } from "../src/lib/serverAuth.ts";
import {
  activateMtPlacementFromNeedInStore,
  addMonthsExactIso,
  assignCalonMtNeedInStore,
  calculateMtDates,
  computeEffectiveMtStatus,
  createInitialKemubalighanStore,
  createMtApplicationInStore,
  createMtAssignmentInStore,
  createOrUpdateMsAssignmentInStore,
  decideMtApplicationInStore,
  isMtApplicationWindowOpen,
  registerOrUpdateMubalighProfileInStore,
  resolveKemubalighanActor,
  saveKemubalighanStore,
  scanAndEmitDeadlineAlertsInStore,
  transferOrExtendMtAssignmentInStore,
  verifyPurnaMtAssignmentInStore,
} from "../src/lib/kemubalighan/kemubalighanService.ts";
import {
  KEMUBALIGHAN_REPORT_OPTIONS,
  MS_MONEV_INDICATORS,
  MT_MONEV_INDICATORS,
  buildKemubalighanReportTable,
  getKemubalighanDashboardStats,
  recordKemubalighanEvaluationInStore,
  upsertKemubalighanMonevPeriodInStore,
} from "../src/lib/kemubalighan/monevAndReportsEngine.ts";
import {
  generateKemubalighanExcelBytes,
  generateKemubalighanPdfBytes,
} from "../src/lib/kemubalighan/reportExporter.ts";
import {
  handleKemubalighanGet,
  handleKemubalighanPost,
} from "../src/routes/api/kemubalighan-sync.ts";

function setupFreshKemubalighanStore() {
  resetJamaahStoreToSeed();
  const store = createInitialKemubalighanStore();
  saveKemubalighanStore(store);
  return store;
}

test("1. Exact 18-month MT date math, EOM clamping, and separated estimasi vs tanggalPurnaAktual", () => {
  assert.strictEqual(addMonthsExactIso("2024-01-31", 18), "2025-07-31");
  assert.strictEqual(addMonthsExactIso("2025-08-31", 18), "2027-02-28");

  const d = calculateMtDates("2025-01-15", 18, 3);
  assert.strictEqual(d.durasiBulan, 18);
  assert.strictEqual(d.estimasiPurna, "2026-07-15");
  assert.strictEqual(d.tanggalBukaPermohonan, "2026-04-15");

  const store = setupFreshKemubalighanStore();
  const adminDaerah = resolveKemubalighanActor("daerah1", "Admin Daerah", "Daerah Magetan Timur");
  const p = registerOrUpdateMubalighProfileInStore(store, adminDaerah, {
    namaLengkap: "Ust. Zidni Ilman",
    asalDaerah: "Kediri",
    asalPondok: "Wali Barokah",
    whatsapp: "081234567890",
  });
  const mt = createMtAssignmentInStore(store, adminDaerah, {
    mubalighId: p.id,
    kelompokId: "klp-1",
    tanggalMulai: "2025-01-15",
  });
  assert.strictEqual(mt.durasiBulan, 18);
  assert.strictEqual(mt.estimasiPurna, "2026-07-15");
  assert.strictEqual(mt.tanggalPurnaAktual, null);

  const verified = verifyPurnaMtAssignmentInStore(store, adminDaerah, {
    assignmentId: mt.id,
    tanggalPurnaAktual: "2026-07-20",
    reason: "Serah terima selesai pada tanggal 20 Juli 2026",
  });
  assert.strictEqual(verified.estimasiPurna, "2026-07-15");
  assert.strictEqual(verified.tanggalPurnaAktual, "2026-07-20");
  assert.strictEqual(verified.statusPenugasan, "PURNA");
});

test("2. Automatic 3-month pre-purna request window per assigned kelompok & remains open past estimasiPurna", () => {
  const store = setupFreshKemubalighanStore();
  const adminDaerah = resolveKemubalighanActor("daerah1", "Admin Daerah", "Daerah Magetan Timur");
  const adminKaras = resolveKemubalighanActor("kelompokkaras", "Admin Kelompok", "Kelompok Karas");

  const p = registerOrUpdateMubalighProfileInStore(store, adminDaerah, {
    namaLengkap: "Ust. Hasan Basri",
    asalDaerah: "Jombang",
    asalPondok: "Gading Mangu",
  });
  const mt = createMtAssignmentInStore(store, adminDaerah, {
    mubalighId: p.id,
    kelompokId: "klp-1",
    tanggalMulai: "2024-01-01",
  });
  // estimasiPurna = 2025-07-01, open window = 2025-04-01
  assert.strictEqual(mt.estimasiPurna, "2025-07-01");
  assert.strictEqual(isMtApplicationWindowOpen(mt, store, "2025-03-31").open, false);
  assert.strictEqual(isMtApplicationWindowOpen(mt, store, "2025-04-01").open, true);
  assert.strictEqual(computeEffectiveMtStatus(mt, store, "2025-04-01"), "MENDEKATI_PURNA");
  // Even after estimasiPurna has passed without replacement, window stays open & status becomes MENUNGGU_PENGGANTI
  assert.strictEqual(isMtApplicationWindowOpen(mt, store, "2025-08-15").open, true);
  assert.strictEqual(computeEffectiveMtStatus(mt, store, "2025-08-15"), "MENUNGGU_PENGGANTI");

  // Early request blocked when todayIso < windowOpenDate
  const earlyDate = addMonthsExactIso(mt.estimasiPurna, -4);
  assert.strictEqual(isMtApplicationWindowOpen(mt, store, earlyDate).open, false);

  // If we place another active MT starting far in the future in klp-1, before H-3 Admin Kelompok is blocked
  const p2 = registerOrUpdateMubalighProfileInStore(store, adminDaerah, {
    namaLengkap: "Ust. Farhan Future",
  });
  // Assign p2 to klp-8 starting today
  createMtAssignmentInStore(store, adminDaerah, {
    mubalighId: p2.id,
    kelompokId: "klp-8",
    tanggalMulai: "2026-12-01",
  });
  const adminCandi = resolveKemubalighanActor("kelompokcandi", "Admin Kelompok", "Kelompok Candi");
  assert.throws(
    () =>
      createMtApplicationInStore(store, adminCandi, {
        kelompokId: "klp-8",
        jumlahKebutuhan: 1,
        alasanPermohonan: "Mencoba mengajukan sebelum H-3 bulan purna",
      }),
    /REQUEST_WINDOW_NOT_OPEN/
  );

  // Admin Karas IS allowed to submit when no active blocking MT or window is open (and can submit multiple requests)
  const { application: req1 } = createMtApplicationInStore(store, adminKaras, {
    kelompokId: "klp-1",
    referensiMtAssignmentId: mt.id,
    jumlahKebutuhan: 2,
    alasanPermohonan: "Penggantian MT yang mendekati purna dan tambahan pengajar remaja",
    needsKriteria: ["MT Putra TPQ", "MT Putri Remaja"],
  });
  assert.strictEqual(req1.status, "DIAJUKAN");
  assert.strictEqual(req1.needs.length, 2);

  // Multiple concurrent requests per kelompok supported
  const { application: req2 } = createMtApplicationInStore(store, adminKaras, {
    kelompokId: "klp-1",
    jumlahKebutuhan: 1,
    alasanPermohonan: "Pengajuan tambahan khusus program tahfidz",
  });
  assert.notStrictEqual(req1.id, req2.id);
});

test("3. Direct Kelompok <-> Daerah decision & staged placement (approval never auto-activates MT)", () => {
  const store = setupFreshKemubalighanStore();
  const adminDaerah = resolveKemubalighanActor("daerah1", "Admin Daerah", "Daerah Magetan Timur");
  const adminKaras = resolveKemubalighanActor("kelompokkaras", "Admin Kelompok", "Kelompok Karas");

  const { application: req } = createMtApplicationInStore(store, adminKaras, {
    kelompokId: "klp-1",
    jumlahKebutuhan: 2,
    alasanPermohonan: "Kebutuhan 2 MT baru untuk tahun ajaran ini",
    needsKriteria: ["Putra", "Putri"],
  });

  const beforeMtCount = store.mtAssignments.length;
  const approved = decideMtApplicationInStore(store, adminDaerah, {
    applicationId: req.id,
    decision: "DISETUJUI",
    note: "Disetujui Daerah Magtim, menunggu proses penempatan MT.",
  });
  // DISETUJUI moves to MENUNGGU_PENEMPATAN and MUST NOT auto-create active MT
  assert.strictEqual(approved.status, "MENUNGGU_PENEMPATAN");
  assert.strictEqual(store.mtAssignments.length, beforeMtCount);

  const calon1 = registerOrUpdateMubalighProfileInStore(store, adminDaerah, {
    namaLengkap: "Calon MT 1",
    asalPondok: "Wali Barokah",
  });
  const calon2 = registerOrUpdateMubalighProfileInStore(store, adminDaerah, {
    namaLengkap: "Calon MT 2",
    jenisKelamin: "Perempuan",
    asalPondok: "Kediri",
  });

  assignCalonMtNeedInStore(store, adminDaerah, {
    applicationId: req.id,
    needId: approved.needs[0].id,
    calonMubalighId: calon1.id,
  });
  assignCalonMtNeedInStore(store, adminDaerah, {
    applicationId: req.id,
    needId: approved.needs[1].id,
    calonMubalighId: calon2.id,
  });
  assert.strictEqual(store.mtAssignments.length, beforeMtCount);

  const step1 = activateMtPlacementFromNeedInStore(store, adminDaerah, {
    applicationId: req.id,
    needId: approved.needs[0].id,
    tanggalMulai: "2026-12-01",
  });
  assert.strictEqual(step1.application.status, "SEBAGIAN_TERPENUHI");
  assert.strictEqual(step1.assignment.estimasiPurna, "2028-06-01");

  const step2 = activateMtPlacementFromNeedInStore(store, adminDaerah, {
    applicationId: req.id,
    needId: approved.needs[1].id,
    tanggalMulai: "2026-12-05",
  });
  assert.strictEqual(step2.application.status, "TERPENUHI");

  // Extend / transfer creates audited history
  const extended = transferOrExtendMtAssignmentInStore(store, adminDaerah, {
    assignmentId: step1.assignment.id,
    mode: "EXTEND",
    targetKelompokId: "klp-1",
    newStartDate: "2028-06-01",
    reason: "Perpanjangan disepakati Kelompok dan Daerah",
  });
  assert.strictEqual(extended.isPerpanjangan, true);
  assert.strictEqual(extended.estimasiPurna, "2029-12-01");
});

test("4. Simultaneous MT + MS dual role without deactivating MT + Generus non-duplication", () => {
  const store = setupFreshKemubalighanStore();
  const superActor = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");
  const gen = createJamaahRecord(superActor, {
    id: "j-ms-generus-1",
    namaLengkap: "Ahmad Generus Setempat",
    nisInternal: "NIS-MS01",
    kelompokId: "klp-1",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2003-04-12",
  });

  const adminDaerah = resolveKemubalighanActor("daerah1", "Admin Daerah", "Daerah Magetan Timur");
  const profile = registerOrUpdateMubalighProfileInStore(store, adminDaerah, {
    generusId: gen.id,
    namaLengkap: gen.namaLengkap,
    asalDaerah: "Magetan Timur",
    asalPondok: "Wali Barokah",
  });

  // Active as MT
  const mt = createMtAssignmentInStore(store, adminDaerah, {
    mubalighId: profile.id,
    kelompokId: "klp-1",
    tanggalMulai: "2026-01-01",
  });
  // Simultaneously assigned as MS
  const ms = createOrUpdateMsAssignmentInStore(store, adminDaerah, {
    generusId: gen.id,
    namaLengkap: profile.namaLengkap,
    kelompokMengajarId: "klp-1",
    tahunSelesaiPondok: 2024,
    tahunMulaiMs: 2025,
  });

  // Both MT and MS remain ACTIVE at the same time
  assert.strictEqual(mt.statusPenugasan, "AKTIF");
  assert.strictEqual(ms.status, "AKTIF");

  // Re-linking same Generus updates existing MS/profile without creating duplicate profiles!
  const beforeProfiles = store.profiles.length;
  createOrUpdateMsAssignmentInStore(store, adminDaerah, {
    generusId: gen.id,
    namaLengkap: profile.namaLengkap,
    kelompokMengajarId: "klp-1",
    tahunMulaiMs: 2026,
  });
  assert.strictEqual(store.profiles.length, beforeProfiles);
});

test("5. Distinct MT & MS MONEV, live dashboard, notifications, history, 10 reports, Excel & PDF exports", () => {
  const store = setupFreshKemubalighanStore();
  const adminDaerah = resolveKemubalighanActor("daerah1", "Admin Daerah", "Daerah Magetan Timur");

  // Empty dashboard starts cleanly at zeros (zero dummy numbers!)
  const emptyStats = getKemubalighanDashboardStats(store, adminDaerah, {}).stats;
  assert.strictEqual(emptyStats.totalMtAktif, 0);
  assert.strictEqual(emptyStats.totalMsAktif, 0);
  assert.strictEqual(emptyStats.mtPersenEvaluasi, 0);
  assert.strictEqual(emptyStats.msPersenEvaluasi, 0);

  const p1 = registerOrUpdateMubalighProfileInStore(store, adminDaerah, {
    namaLengkap: "Mubaligh Dual Role",
    asalPondok: "Wali Barokah",
  });
  const mt = createMtAssignmentInStore(store, adminDaerah, {
    mubalighId: p1.id,
    kelompokId: "klp-1",
    tanggalMulai: "2025-05-01",
  });
  const ms = createOrUpdateMsAssignmentInStore(store, adminDaerah, {
    mubalighId: p1.id,
    kelompokMengajarId: "klp-1",
    tahunMulaiMs: 2025,
  });

  const per = upsertKemubalighanMonevPeriodInStore(store, adminDaerah, {
    bulan: 12,
    tahun: 2026,
    tanggalMulai: "2026-12-01",
    tanggalSelesai: "2026-12-31",
  });

  const mtScores = Object.fromEntries(MT_MONEV_INDICATORS.map((d) => [d.key, 5]));
  const msScores = Object.fromEntries(MS_MONEV_INDICATORS.map((d) => [d.key, 3]));
  assert.notDeepStrictEqual(
    MT_MONEV_INDICATORS.map((d) => d.key),
    MS_MONEV_INDICATORS.map((d) => d.key)
  );

  const evMt = recordKemubalighanEvaluationInStore(store, adminDaerah, {
    periodeId: per.id,
    kategori: "MT",
    assignmentId: mt.id,
    tanggalEvaluasi: "2026-12-05",
    indikatorScores: mtScores,
  });
  const evMs = recordKemubalighanEvaluationInStore(store, adminDaerah, {
    periodeId: per.id,
    kategori: "MS",
    assignmentId: ms.id,
    tanggalEvaluasi: "2026-12-05",
    indikatorScores: msScores,
    kendala: "Jadwal kerja bentrok kadang malam Jumat",
    tindakLanjut: "Penjadwalan tim pengajar pendamping",
    perluTindakLanjut: true,
  });
  assert.strictEqual(evMt.skorAkhir, 100);
  assert.strictEqual(evMs.skorAkhir, 60);
  assert.strictEqual(evMs.statusEvaluasi, "PERLU_TINDAK_LANJUT");

  const stats = getKemubalighanDashboardStats(store, adminDaerah, {}).stats;
  assert.strictEqual(stats.totalDualRoleMtMs, 1);
  assert.strictEqual(stats.mtPersenEvaluasi, 100);
  assert.strictEqual(stats.msPersenEvaluasi, 100);
  assert.strictEqual(stats.combinedPersenEvaluasi, 100);
  assert.strictEqual(stats.perluTindakLanjutCount, 1);

  // Idempotent notifications scan
  const alerts1 = scanAndEmitDeadlineAlertsInStore(store, "2026-10-01");
  const countAfter1 = store.notifications.length;
  scanAndEmitDeadlineAlertsInStore(store, "2026-10-01");
  assert.strictEqual(store.notifications.length, countAfter1);
  assert.ok(alerts1.length >= 1);

  // Also submit one MT application in Test 5 so PERMOHONAN_MT & PENEMPATAN_MT reports have data
  createMtApplicationInStore(store, adminDaerah, {
    kelompokId: "klp-8",
    jumlahKebutuhan: 1,
    alasanPermohonan: "Permohonan laporan uji",
    bypassWindowByDaerahReason: "Pengajuan uji kelengkapan 10 laporan",
  });

  // All 10 reports + Excel + PDF exports
  assert.strictEqual(KEMUBALIGHAN_REPORT_OPTIONS.length, 10);
  for (const opt of KEMUBALIGHAN_REPORT_OPTIONS) {
    const tbl = buildKemubalighanReportTable(store, adminDaerah, opt.type, {});
    assert.ok(tbl.headers.length >= 3);
    assert.ok(tbl.rows.length >= 1, `${opt.type} should have at least 1 row`);
  }

  const xlsx = generateKemubalighanExcelBytes(store, adminDaerah, "EVALUASI_GABUNGAN");
  assert.strictEqual(xlsx.ok, true);
  assert.ok(xlsx.bytes && xlsx.bytes[0] === 0x50 && xlsx.bytes[1] === 0x4b);

  const pdf = generateKemubalighanPdfBytes(store, adminDaerah, "TINDAK_LANJUT");
  assert.strictEqual(pdf.ok, true);
  assert.ok(
    pdf.bytes &&
      String.fromCharCode(pdf.bytes[0], pdf.bytes[1], pdf.bytes[2], pdf.bytes[3]) === "%PDF"
  );
});

test("6. Strict API RBAC, Navigation Placement & Zero Standalone MONEV MT Outside Kemubalighan", async () => {
  setupFreshKemubalighanStore();

  // Unauthenticated blocked 401
  const unauthRes = await handleKemubalighanGet(
    new Request("http://localhost/api/kemubalighan-sync", { method: "GET" })
  );
  assert.strictEqual(unauthRes.status, 401);

  // Viewer cannot POST mutations (403)
  const viewerToken = issueSessionToken("viewer1")?.token;
  assert.ok(viewerToken);
  const viewerPost = await handleKemubalighanPost(
    new Request("http://localhost/api/kemubalighan-sync", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `ppg_session=${encodeURIComponent(viewerToken)}`,
      },
      body: JSON.stringify({
        action: "UPSERT_PROFILE",
        namaLengkap: "Viewer Harus Ditolak",
      }),
    })
  );
  assert.strictEqual(viewerPost.status, 403);

  // Role isolation preserved
  assert.strictEqual(
    canRoleAccessTab({ role: "Admin Kelompok", actualMaxRole: "Admin Kelompok", tabName: "kemubalighan" }),
    true
  );
  assert.strictEqual(
    canRoleAccessTab({ role: "bendahara_daerah", actualMaxRole: "bendahara_daerah", tabName: "kemubalighan" }),
    false
  );

  // Structural verification:
  // 1) AdminPanel has KEMUBALIGHAN main menu
  const adminPanelSrc = fs.readFileSync(
    path.join(process.cwd(), "src/components/AdminPanel.tsx"),
    "utf8"
  );
  assert.ok(adminPanelSrc.includes('id: "kemubalighan", label: "KEMUBALIGHAN"'));

  // 2) MonevPPGContainer no longer renders standalone MonitoringMubalighPanel outside Kemubalighan
  const monevContainerSrc = fs.readFileSync(
    path.join(process.cwd(), "src/components/MonevPPGContainer.tsx"),
    "utf8"
  );
  assert.strictEqual(monevContainerSrc.includes("MonitoringMubalighPanel"), false);

  // 3) MonitoringMubalighPanel IS integrated inside KEMUBALIGHAN -> MONEV Kemubalighan -> MONEV MT
  const kemubalighanMonevSrc = fs.readFileSync(
    path.join(process.cwd(), "src/components/Kemubalighan/MonevKemubalighanTab.tsx"),
    "utf8"
  );
  assert.ok(kemubalighanMonevSrc.includes("MonitoringMubalighPanel"));

  // 4) SQL migration & rollback exist
  assert.ok(
    fs.existsSync(
      path.join(process.cwd(), "supabase/migrations/20261211_kemubalighan_ppg_magtim.sql")
    )
  );
  assert.ok(fs.existsSync(path.join(process.cwd(), "docs/kemubalighan_rollback.sql")));
});
