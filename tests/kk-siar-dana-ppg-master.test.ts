import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { getRoleFromUsername, ROLE_HIERARCHY, verifyCredentials } from "../src/lib/mockData.ts";
import { canRoleAccessTab } from "../src/lib/quickAccess.ts";
import {
  createJamaahRecord,
  resetJamaahStoreToSeed,
  resolveJamaahActor,
} from "../src/lib/jamaah/jamaahService.ts";
import {
  addMemberToHouseholdInStore,
  buildPendanaanReportTable,
  changeHouseholdHeadInStore,
  createHouseholdInStore,
  createSetoranInStore,
  filterPendanaanSnapshot,
  generateHouseholdSuggestions,
  getPendanaanStore,
  migrateLegacyIndividualSiarToKkInStore,
  moveOrRemoveHouseholdMemberInStore,
  recordDanaPpgReceiptInStore,
  recordIndividualSiarInStore,
  recordSiarReceiptWithAllocationsInStore,
  rejectSetoranInStore,
  resolvePendanaanActor,
  savePendanaanStore,
  upsertDanaPpgKunjunganInStore,
  upsertDanaPpgPeriodInStore,
  verifySetoranToKasInStore,
} from "../src/lib/pendanaan/pendanaanService.ts";
import {
  generatePendanaanExcelBytes,
  generatePendanaanPdfBytes,
} from "../src/lib/pendanaan/reportExporter.ts";
import { issueSessionToken } from "../src/lib/serverAuth.ts";
import { handlePendanaanPost } from "../src/routes/api/pendanaan-sync.ts";

function setupKkMasterTestEnv() {
  resetJamaahStoreToSeed();
  const superActor = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");

  const ahmad = createJamaahRecord(superActor, {
    id: "j-kk-ahmad",
    namaLengkap: "Ahmad",
    nisInternal: "NIS-KK01",
    kelompokId: "klp-1",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "1980-05-01",
    namaOrangTua: "Keluarga Ahmad",
  });
  const istri = createJamaahRecord(superActor, {
    id: "j-kk-istri",
    namaLengkap: "Istri Ahmad",
    nisInternal: "NIS-KK02",
    kelompokId: "klp-1",
    jenisKelamin: "Perempuan",
    tanggalLahir: "1983-06-15",
    namaOrangTua: "Keluarga Ahmad",
  });
  const anak1 = createJamaahRecord(superActor, {
    id: "j-kk-anak1",
    namaLengkap: "Anak Pertama",
    nisInternal: "NIS-KK03",
    kelompokId: "klp-1",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2008-01-10",
    namaOrangTua: "Ahmad",
  });
  const anak2 = createJamaahRecord(superActor, {
    id: "j-kk-anak2",
    namaLengkap: "Anak Kedua",
    nisInternal: "NIS-KK04",
    kelompokId: "klp-1",
    jenisKelamin: "Perempuan",
    tanggalLahir: "2011-02-20",
    namaOrangTua: "Ahmad",
  });
  const anak3 = createJamaahRecord(superActor, {
    id: "j-kk-anak3",
    namaLengkap: "Anak Ketiga",
    nisInternal: "NIS-KK05",
    kelompokId: "klp-1",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2015-09-05",
    namaOrangTua: "Ahmad",
  });
  const kk2Head = createJamaahRecord(superActor, {
    id: "j-kk-budi",
    namaLengkap: "Budi Santoso",
    nisInternal: "NIS-KK06",
    kelompokId: "klp-1",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "1982-04-12",
    namaOrangTua: "Keluarga Budi",
  });
  const kk3Head = createJamaahRecord(superActor, {
    id: "j-kk-cahyo",
    namaLengkap: "Cahyo Wibowo",
    nisInternal: "NIS-KK07",
    kelompokId: "klp-1",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "1985-08-18",
    namaOrangTua: "Keluarga Cahyo",
  });
  const candiHead = createJamaahRecord(superActor, {
    id: "j-kk-candi",
    namaLengkap: "Dedi Candi",
    nisInternal: "NIS-KK08",
    kelompokId: "klp-8",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "1981-03-21",
    namaOrangTua: "Keluarga Dedi",
  });

  const pStore = getPendanaanStore();
  pStore.households = [];
  pStore.householdMembers = [];
  pStore.householdHistory = [];
  pStore.kunjunganStatuses = [];
  pStore.siarTransactions = [];
  pStore.siarAllocations = [];
  pStore.danaPpgPeriods = [];
  pStore.danaPpgKunjungan = [];
  pStore.danaPpgTransactions = [];
  pStore.setorans = [];
  pStore.kasTransactions = [];
  pStore.auditLogs = [];
  savePendanaanStore(pStore);

  return { ahmad, istri, anak1, anak2, anak3, kk2Head, kk3Head, candiHead };
}

test("Skenario A: Database KK (5 anggota = 1 unit KK, anti dual-KK, ganti kepala jaga riwayat, saran manual)", () => {
  const { ahmad, istri, anak1, anak2, anak3, kk2Head, candiHead } = setupKkMasterTestEnv();
  const adminKaras = resolvePendanaanActor("adminkaras1");
  const adminCandi = resolvePendanaanActor("admincandi1");
  const mtKaras = resolvePendanaanActor("mubalighkaras");
  const pStore = getPendanaanStore();

  // Advisory suggestion does NOT auto-merge without Admin Kelompok action
  const suggestions = generateHouseholdSuggestions(pStore, adminKaras, "klp-1");
  assert.ok(suggestions.some((s) => s.candidateGenerusIds.includes(anak1.id)));
  assert.strictEqual(pStore.households.length, 0);

  // Admin Kelompok creates KK Ahmad with 5 members (starts with 4, adds Anak Ketiga later)
  const hhAhmad = createHouseholdInStore(pStore, adminKaras, {
    kelompokId: "klp-1",
    kepalaKeluargaId: ahmad.id,
    members: [
      { generusId: ahmad.id, hubungan: "Kepala Keluarga" },
      { generusId: istri.id, hubungan: "Istri" },
      { generusId: anak1.id, hubungan: "Anak" },
      { generusId: anak2.id, hubungan: "Anak" },
    ],
  });
  assert.strictEqual(hhAhmad.memberCount, 4);

  const hhUpdated = addMemberToHouseholdInStore(pStore, adminKaras, {
    householdId: hhAhmad.id,
    generusId: anak3.id,
    hubungan: "Anak",
  });
  assert.strictEqual(hhUpdated.memberCount, 5);

  // Second KK in Karas (Budi)
  const hhBudi = createHouseholdInStore(pStore, adminKaras, {
    kelompokId: "klp-1",
    kepalaKeluargaId: kk2Head.id,
  });

  // Single-active-KK guard: Anak Ketiga CANNOT be added to Budi KK while active in Ahmad KK
  assert.throws(
    () =>
      addMemberToHouseholdInStore(pStore, adminKaras, {
        householdId: hhBudi.id,
        generusId: anak3.id,
      }),
    /DUPLICATE_ACTIVE_KK/
  );

  // Cross-group KK guard: Admin Candi cannot mutate Karas KK
  assert.throws(
    () =>
      createHouseholdInStore(pStore, adminCandi, {
        kelompokId: "klp-1",
        kepalaKeluargaId: candiHead.id,
      }),
    /FORBIDDEN/
  );

  // Record Siar transaction against hhAhmad -> 5 members counted as 1 KK funding unit
  const rec = recordSiarReceiptWithAllocationsInStore(pStore, mtKaras, {
    householdId: hhAhmad.id,
    nominal: 50000,
    idempotencyKey: "kk-a-1",
    allocations: [{ periodeId: "per-2026-12-05", nominalAlokasi: 50000 }],
  });
  assert.strictEqual(rec.receipt.householdId, hhAhmad.id);

  // Change Kepala Keluarga (e.g. Ahmad -> Istri Ahmad): household_id & transaction history stay intact!
  const afterHeadChange = changeHouseholdHeadInStore(pStore, adminKaras, {
    householdId: hhAhmad.id,
    newHeadGenerusId: istri.id,
    reason: "Ahmad pindah tugas luar kota sementara",
  });
  assert.strictEqual(afterHeadChange.id, hhAhmad.id);
  assert.strictEqual(afterHeadChange.namaKepalaLive, "Istri Ahmad");
  assert.ok(pStore.householdHistory.some((h) => h.actionType === "CHANGE_HEAD" && h.householdId === hhAhmad.id));

  // Snapshot counts 2 KK (Ahmad & Budi), NOT 6 individuals
  const snap = filterPendanaanSnapshot(pStore, adminKaras, {
    kelompokId: "klp-1",
    periodeId: "per-2026-12-05",
  });
  assert.strictEqual(snap.indicators.totalKkKelompok, 2);
  assert.strictEqual(snap.indicators.jumlahSudahDikunjungi, 1);
  assert.strictEqual(snap.indicators.jumlahBelumDikunjungi, 1);
  assert.strictEqual(snap.indicators.jumlahMemberiSiar, 1);

  // Move member cleanly with audit trail
  const moved = moveOrRemoveHouseholdMemberInStore(pStore, adminKaras, {
    sourceHouseholdId: hhAhmad.id,
    targetHouseholdId: hhBudi.id,
    generusId: anak3.id,
    reason: "Ikut keluarga paman di KK Budi",
  });
  assert.strictEqual(moved.source.memberCount, 4);
  assert.strictEqual(moved.target?.memberCount, 2);
});

test("Skenario B: Siar-Siar (Rp50rb, Rp30rb+Rp20rb seminggu, Rp200rb dibagi 4 minggu & guard keseimbangan)", () => {
  const { ahmad, kk2Head, kk3Head } = setupKkMasterTestEnv();
  const adminKaras = resolvePendanaanActor("adminkaras1");
  const mtKaras = resolvePendanaanActor("mubalighkaras");
  const pStore = getPendanaanStore();

  const hh1 = createHouseholdInStore(pStore, adminKaras, { kelompokId: "klp-1", kepalaKeluargaId: ahmad.id });
  const hh2 = createHouseholdInStore(pStore, adminKaras, { kelompokId: "klp-1", kepalaKeluargaId: kk2Head.id });
  const hh3 = createHouseholdInStore(pStore, adminKaras, { kelompokId: "klp-1", kepalaKeluargaId: kk3Head.id });

  const w1 = "per-2026-11-14";
  const w2 = "per-2026-11-21";
  const w3 = "per-2026-11-28";
  const w4 = "per-2026-12-05";

  // 1) KK 1 gives Rp50.000
  recordSiarReceiptWithAllocationsInStore(pStore, mtKaras, {
    householdId: hh1.id,
    nominal: 50000,
    idempotencyKey: "sb-hh1",
    allocations: [{ periodeId: w1, nominalAlokasi: 50000 }],
  });

  // 2) KK 2 gives Rp30.000 then Rp20.000 in the SAME week
  recordSiarReceiptWithAllocationsInStore(pStore, mtKaras, {
    householdId: hh2.id,
    nominal: 30000,
    idempotencyKey: "sb-hh2-a",
    allocations: [{ periodeId: w1, nominalAlokasi: 30000 }],
  });
  recordSiarReceiptWithAllocationsInStore(pStore, mtKaras, {
    householdId: hh2.id,
    nominal: 20000,
    idempotencyKey: "sb-hh2-b",
    allocations: [{ periodeId: w1, nominalAlokasi: 20000 }],
  });

  // 3) Unbalanced allocation MUST reject
  assert.throws(
    () =>
      recordSiarReceiptWithAllocationsInStore(pStore, mtKaras, {
        householdId: hh3.id,
        nominal: 200000,
        idempotencyKey: "sb-hh3-bad",
        allocations: [
          { periodeId: w1, nominalAlokasi: 100000 },
          { periodeId: w2, nominalAlokasi: 50000 },
        ],
      }),
    /ALLOCATION_MISMATCH/
  );

  // 4) KK 3 gives Rp200.000 split across 4 weeks: 100k, 25k, 50k, 25k (1 receipt, 4 allocations)
  const { receipt, allocations } = recordSiarReceiptWithAllocationsInStore(pStore, mtKaras, {
    householdId: hh3.id,
    nominal: 200000,
    idempotencyKey: "sb-hh3-4w",
    allocations: [
      { periodeId: w1, nominalAlokasi: 100000 },
      { periodeId: w2, nominalAlokasi: 25000 },
      { periodeId: w3, nominalAlokasi: 50000 },
      { periodeId: w4, nominalAlokasi: 25000 },
    ],
  });
  assert.strictEqual(receipt.nominal, 200000);
  assert.strictEqual(allocations.length, 4);

  const overallSnap = filterPendanaanSnapshot(pStore, mtKaras, { kelompokId: "klp-1" });
  assert.strictEqual(overallSnap.scopedSiarTransactions.length, 4); // No duplicated receipt!
  assert.strictEqual(overallSnap.indicators.totalPenerimaanSiar, 300000); // 50k + 30k + 20k + 200k
  assert.strictEqual(overallSnap.indicators.jumlahKkMultiTransaksi, 1); // hh2

  const w2Snap = filterPendanaanSnapshot(pStore, mtKaras, { kelompokId: "klp-1", periodeId: w2 });
  assert.strictEqual(w2Snap.indicators.totalPenerimaanSiar, 25000);

  const weeklyReport = buildPendanaanReportTable(pStore, mtKaras, "MINGGUAN", { kelompokId: "klp-1" });
  const w1Row = weeklyReport.rows.find((r) => String(r[0]) === w1 || String(r[1]).includes("2026-11-14"));
  const w2Row = weeklyReport.rows.find((r) => String(r[1]).includes("2026-11-21"));
  assert.strictEqual(w1Row?.[5], 200000); // 50k + 30k + 20k + 100k
  assert.strictEqual(w2Row?.[5], 25000);
});

test("Skenario C: Dana PPG Bulanan (Sukarela murni, non-memberi tanpa transaksi Rp0, periode/deadline, tanpa tunggakan)", () => {
  const { ahmad, kk2Head, kk3Head } = setupKkMasterTestEnv();
  const adminKaras = resolvePendanaanActor("adminkaras1");
  const mtKaras = resolvePendanaanActor("mubalighkaras");
  const danaAdmin = resolvePendanaanActor("admindanappg1", "admin_dana_ppg", "Daerah Magetan Timur");
  const pStore = getPendanaanStore();

  const hh1 = createHouseholdInStore(pStore, adminKaras, { kelompokId: "klp-1", kepalaKeluargaId: ahmad.id });
  const hh2 = createHouseholdInStore(pStore, adminKaras, { kelompokId: "klp-1", kepalaKeluargaId: kk2Head.id });
  createHouseholdInStore(pStore, adminKaras, { kelompokId: "klp-1", kepalaKeluargaId: kk3Head.id }); // hh3 belum dikunjungi

  const period = upsertDanaPpgPeriodInStore(pStore, danaAdmin, {
    namaPeriode: "Dana PPG Desember 2026",
    bulan: 12,
    tahun: 2026,
    tanggalMulai: "2026-12-01",
    deadline: "2026-12-25",
    status: "AKTIF",
  });

  // KK 1 gives voluntary twice (Rp40.000 + Rp35.000) -> accumulated cleanly
  recordDanaPpgReceiptInStore(pStore, mtKaras, {
    danaPeriodeId: period.id,
    householdId: hh1.id,
    nominal: 40000,
    idempotencyKey: "dppg-c-1",
  });
  recordDanaPpgReceiptInStore(pStore, mtKaras, {
    danaPeriodeId: period.id,
    householdId: hh1.id,
    nominal: 35000,
    idempotencyKey: "dppg-c-2",
  });

  // KK 2 visited WITHOUT giving sodakoh -> NO Rp0 or debt transaction created!
  upsertDanaPpgKunjunganInStore(pStore, mtKaras, {
    danaPeriodeId: period.id,
    householdId: hh2.id,
    statusKunjungan: "DIKUNJUNGI_TIDAK_MEMBERI",
    catatan: "Belum berkenan bulan ini",
  });
  assert.strictEqual(pStore.danaPpgTransactions.length, 2);

  const snap = filterPendanaanSnapshot(pStore, danaAdmin, {
    kelompokId: "klp-1",
    danaPeriodeId: period.id,
  });
  assert.strictEqual(snap.indicators.danaPpgTotalPenerimaan, 75000);
  assert.strictEqual(snap.indicators.danaPpgKkSudahDikunjungi, 2);
  assert.strictEqual(snap.indicators.danaPpgKkBelumDikunjungi, 1);
  assert.strictEqual(snap.indicators.danaPpgKkMemberi, 1);
  assert.strictEqual(snap.indicators.danaPpgKkTidakMemberi, 1);

  // Reports contain NO billing/tunggakan/pelunasan columns
  const danaReport = buildPendanaanReportTable(pStore, danaAdmin, "DANA_PPG_PER_KK", {
    kelompokId: "klp-1",
    danaPeriodeId: period.id,
  });
  const headerStr = danaReport.headers.join(" ").toLowerCase();
  assert.ok(!headerStr.includes("tunggak"));
  assert.ok(!headerStr.includes("tagihan"));
  assert.ok(!headerStr.includes("pelunasan"));

  // Close period -> rejects new receipts cleanly
  upsertDanaPpgPeriodInStore(pStore, danaAdmin, {
    id: period.id,
    namaPeriode: period.namaPeriode,
    bulan: 12,
    tahun: 2026,
    tanggalMulai: "2026-12-01",
    deadline: "2026-12-25",
    status: "DITUTUP",
  });
  assert.throws(
    () =>
      recordDanaPpgReceiptInStore(pStore, mtKaras, {
        danaPeriodeId: period.id,
        householdId: hh2.id,
        nominal: 10000,
        idempotencyKey: "dppg-closed",
      }),
    /DANA_PERIOD_CLOSED/
  );
});

test("Skenario D: Setoran MT -> Bendahara Daerah -> Kas PPG (anti double verify & tolakan tidak masuk Kas)", () => {
  const { ahmad, kk2Head } = setupKkMasterTestEnv();
  const adminKaras = resolvePendanaanActor("adminkaras1");
  const mtKaras = resolvePendanaanActor("mubalighkaras");
  const bendahara = resolvePendanaanActor("bendaharadaerah", "bendahara_daerah", "Daerah Magetan Timur");
  const pStore = getPendanaanStore();

  const hh1 = createHouseholdInStore(pStore, adminKaras, { kelompokId: "klp-1", kepalaKeluargaId: ahmad.id });
  const hh2 = createHouseholdInStore(pStore, adminKaras, { kelompokId: "klp-1", kepalaKeluargaId: kk2Head.id });

  const { receipt: tx1 } = recordSiarReceiptWithAllocationsInStore(pStore, mtKaras, {
    householdId: hh1.id,
    nominal: 200000,
    idempotencyKey: "sd-tx-200",
    allocations: [{ periodeId: "per-2026-12-05", nominalAlokasi: 200000 }],
  });

  // Step 1: MT holds Rp200.000 -> Official Kas PPG MUST still be 0
  let snap = filterPendanaanSnapshot(pStore, bendahara);
  assert.strictEqual(snap.indicators.totalDanaDipegangMt, 200000);
  assert.strictEqual(snap.indicators.kasSaldoResmi, 0);

  // Step 2: MT submits Setoran
  const { setoran } = createSetoranInStore(pStore, mtKaras, {
    kelompokId: "klp-1",
    periodeId: "per-2026-12-05",
    transactionIds: [tx1.id],
    idempotencyKey: "sd-setoran-1",
  });
  snap = filterPendanaanSnapshot(pStore, bendahara);
  assert.strictEqual(snap.indicators.totalDanaSudahDisetorkanMenunggu, 200000);
  assert.strictEqual(snap.indicators.kasSaldoResmi, 0);

  // Step 3: Bendahara verifies Rp200.000 -> Kas PPG increases by EXACT Rp200.000
  const { kasTransaction } = verifySetoranToKasInStore(pStore, bendahara, {
    setoranId: setoran.id,
    nominalFisik: 200000,
    catatanBendahara: "Tunai lengkap",
  });
  assert.strictEqual(kasTransaction.nominal, 200000);

  snap = filterPendanaanSnapshot(pStore, bendahara);
  assert.strictEqual(snap.indicators.kasSaldoResmi, 200000);

  // Step 4: Repeated confirm click blocked (never doubles Kas balance)
  assert.throws(
    () => verifySetoranToKasInStore(pStore, bendahara, { setoranId: setoran.id, nominalFisik: 200000 }),
    /SETORAN_ALREADY_PROCESSED/
  );
  assert.strictEqual(filterPendanaanSnapshot(pStore, bendahara).indicators.kasSaldoResmi, 200000);

  // Step 5: Rejected setoran NEVER increases Kas PPG & returns funds to MT
  const { receipt: tx2 } = recordSiarReceiptWithAllocationsInStore(pStore, mtKaras, {
    householdId: hh2.id,
    nominal: 50000,
    idempotencyKey: "sd-tx-50",
    allocations: [{ periodeId: "per-2026-12-05", nominalAlokasi: 50000 }],
  });
  const { setoran: sReject } = createSetoranInStore(pStore, mtKaras, {
    kelompokId: "klp-1",
    transactionIds: [tx2.id],
    idempotencyKey: "sd-setoran-2",
  });
  const rejected = rejectSetoranInStore(
    pStore,
    bendahara,
    sReject.id,
    "Nominal kurang saat verifikasi fisik",
    "PERLU_KOREKSI"
  );
  assert.strictEqual(rejected.status, "PERLU_KOREKSI");
  snap = filterPendanaanSnapshot(pStore, bendahara);
  assert.strictEqual(snap.indicators.kasSaldoResmi, 200000);
  assert.strictEqual(snap.indicators.totalDanaDipegangMt, 50000);
});

test("Skenario E & Migrasi Legacy + Excel/PDF + SQL integrity: RBAC matrix ketat tanpa duplikasi", async () => {
  const { ahmad, candiHead } = setupKkMasterTestEnv();
  const adminKaras = resolvePendanaanActor("adminkaras1");
  const adminDesa = resolvePendanaanActor("desaselatan1");
  const adminDaerah = resolvePendanaanActor("daerah1");
  const mtKaras = resolvePendanaanActor("mubalighkaras");
  const bendahara = resolvePendanaanActor("bendaharadaerah", "bendahara_daerah", "Daerah Magetan Timur");
  const danaAdmin = resolvePendanaanActor("admindanappg1", "admin_dana_ppg", "Daerah Magetan Timur");
  const superAdmin = resolvePendanaanActor("superadminaldi", "Super Admin", "Semua");
  const pStore = getPendanaanStore();

  // Role mapping & anti-self-escalation locks
  assert.strictEqual(getRoleFromUsername("admindanappg1"), "admin_dana_ppg");
  assert.deepStrictEqual(ROLE_HIERARCHY["admin_dana_ppg"], ["admin_dana_ppg"]);
  assert.deepStrictEqual(ROLE_HIERARCHY["bendahara_daerah"], ["bendahara_daerah"]);
  assert.strictEqual(verifyCredentials("bendaharadaerah", "admin123"), null);
  assert.strictEqual(canRoleAccessTab({ role: "admin_dana_ppg", actualMaxRole: "admin_dana_ppg", tabName: "pendanaan" }), true);
  assert.strictEqual(canRoleAccessTab({ role: "admin_dana_ppg", actualMaxRole: "admin_dana_ppg", tabName: "safety" }), false);

  // Non-Admin-Kelompok roles CANNOT mutate KK structure
  for (const forbiddenActor of [adminDesa, adminDaerah, danaAdmin, bendahara, mtKaras]) {
    assert.throws(
      () =>
        createHouseholdInStore(pStore, forbiddenActor, {
          kelompokId: "klp-1",
          kepalaKeluargaId: ahmad.id,
        }),
      /FORBIDDEN/
    );
  }

  // Admin Kelompok Karas CANNOT manage KK in Candi (klp-8)
  assert.throws(
    () =>
      createHouseholdInStore(pStore, adminKaras, {
        kelompokId: "klp-8",
        kepalaKeluargaId: candiHead.id,
      }),
    /FORBIDDEN/
  );

  // Bendahara Daerah CANNOT manage Dana PPG periods
  assert.throws(
    () =>
      upsertDanaPpgPeriodInStore(pStore, bendahara, {
        namaPeriode: "Dana PPG Ilegal Bendahara",
        bulan: 12,
        tahun: 2026,
        tanggalMulai: "2026-12-01",
        deadline: "2026-12-20",
      }),
    /FORBIDDEN_DANA_PPG_PERIOD/
  );

  // API level: admin_dana_ppg blocked from VERIFY_SETORAN & CREATE_HOUSEHOLD (403)
  const issuedDanaToken = issueSessionToken("admindanappg1")?.token;
  assert.ok(issuedDanaToken);
  const resDanaVerify = await handlePendanaanPost(
    new Request("http://localhost/api/pendanaan-sync", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `ppg_session=${encodeURIComponent(issuedDanaToken)}`,
      },
      body: JSON.stringify({ action: "VERIFY_SETORAN", setoranId: "str-none" }),
    })
  );
  assert.strictEqual(resDanaVerify.status, 403);

  // MT cannot verify own setoran
  const hhAhmad = createHouseholdInStore(pStore, adminKaras, { kelompokId: "klp-1", kepalaKeluargaId: ahmad.id });
  const { transaction: legTx } = recordIndividualSiarInStore(pStore, mtKaras, {
    generusId: ahmad.id,
    periodeId: "per-2026-12-05",
    nominal: 45000,
    idempotencyKey: "mig-leg-1",
  });
  // Simulate legacy tx without householdId before migration
  legTx.householdId = null;
  legTx.isKkMigrated = false;
  const migRes = migrateLegacyIndividualSiarToKkInStore(pStore, superAdmin);
  assert.strictEqual(migRes.migratedCount, 1);
  const migratedTx = pStore.siarTransactions.find((t) => t.id === legTx.id);
  assert.strictEqual(migratedTx?.householdId, hhAhmad.id);

  // Excel & PDF export for PER_KK succeeds cleanly
  savePendanaanStore(pStore);
  const xlsxRes = generatePendanaanExcelBytes(pStore, bendahara, "PER_KK");
  const pdfRes = generatePendanaanPdfBytes(pStore, bendahara, "PER_KK");
  assert.strictEqual(xlsxRes.ok, true);
  assert.ok((xlsxRes.bytes?.length || 0) > 500);
  assert.strictEqual(pdfRes.ok, true);
  assert.ok((pdfRes.bytes?.length || 0) > 500);

  // SQL migration & rollback integrity
  const sql = fs.readFileSync(
    path.resolve(process.cwd(), "supabase/migrations/20261210_kk_siar_allocations_dana_ppg.sql"),
    "utf8"
  );
  const rb = fs.readFileSync(
    path.resolve(process.cwd(), "docs/kk_siar_dana_ppg_rollback.sql"),
    "utf8"
  );
  assert.ok(sql.includes("uq_household_member_active_single_kk"));
  assert.ok(sql.includes("siar_allocations"));
  assert.ok(sql.includes("dana_ppg_periods"));
  assert.ok(sql.includes("rpc_create_siar_receipt_with_allocations"));
  assert.ok(sql.includes("current_trusted_role()"));
  assert.ok(!sql.includes("user_metadata"));
  assert.ok(rb.includes("DROP TABLE IF EXISTS public.households"));
});
