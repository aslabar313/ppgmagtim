import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  createJamaahRecord,
  deleteJamaahRecord,
  getJamaahStore,
  resetJamaahStoreToSeed,
  resolveJamaahActor,
  updateJamaahBiodata,
} from "../src/lib/jamaah/jamaahService.ts";
import {
  buildPendanaanReportTable,
  createManualKasTransactionInStore,
  createSetoranInStore,
  filterPendanaanSnapshot,
  getPendanaanStore,
  getScopedJamaahDirectory,
  recordBatchSiarInStore,
  recordIndividualSiarInStore,
  rejectSetoranInStore,
  resolveCanonicalSaturdayIso,
  resolveLiveJamaahIdentity,
  resolvePendanaanActor,
  reverseKasTransactionInStore,
  savePendanaanStore,
  upsertVisitStatusInStore,
  verifySetoranToKasInStore,
} from "../src/lib/pendanaan/pendanaanService.ts";
import {
  generatePendanaanExcelBytes,
  generatePendanaanPdfBytes,
} from "../src/lib/pendanaan/reportExporter.ts";
import { issueSessionToken } from "../src/lib/serverAuth.ts";
import { handlePendanaanGet, handlePendanaanPost } from "../src/routes/api/pendanaan-sync.ts";

function setupCleanTestEnv() {
  resetJamaahStoreToSeed();
  const superActor = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");
  // Seed isolated test jamaah across Kelompok Karas (klp-1, desa-selatan) & Kelompok Candi (klp-8, desa-tengah)
  const j1 = createJamaahRecord(superActor, {
    id: "j-test-karas-1",
    namaLengkap: "Budi Santoso Awal",
    nisInternal: "NIS-T001",
    kelompokId: "klp-1",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "1990-05-10",
    namaOrangTua: "H. Slamet",
  });
  const j2 = createJamaahRecord(superActor, {
    id: "j-test-karas-2",
    namaLengkap: "Siti Aminah",
    nisInternal: "NIS-T002",
    kelompokId: "klp-1",
    jenisKelamin: "Perempuan",
    tanggalLahir: "1992-07-12",
    namaOrangTua: "Sukarno",
  });
  const j3 = createJamaahRecord(superActor, {
    id: "j-test-karas-3",
    namaLengkap: "Ahmad Fauzi",
    nisInternal: "NIS-T003",
    kelompokId: "klp-1",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "1988-03-01",
    namaOrangTua: "Mulyono",
  });
  const jCandi = createJamaahRecord(superActor, {
    id: "j-test-candi-1",
    namaLengkap: "Joko Widodo Candi",
    nisInternal: "NIS-T004",
    kelompokId: "klp-8",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "1985-09-20",
    namaOrangTua: "H. Karno",
  });

  const pStore = getPendanaanStore();
  pStore.kunjunganStatuses = [];
  pStore.siarTransactions = [];
  pStore.setorans = [];
  pStore.kasTransactions = [];
  pStore.auditLogs = [];
  savePendanaanStore(pStore);

  return { j1, j2, j3, jCandi };
}

test("1 & 3. Single Source of Truth Jamaah: follow name mutation & remain traceable after soft delete", () => {
  const { j1 } = setupCleanTestEnv();
  const mtActor = resolvePendanaanActor("mubalighkaras");
  const pStore = getPendanaanStore();
  const satPeriod = `per-${resolveCanonicalSaturdayIso("2026-12-05")}`;

  const { transaction } = recordIndividualSiarInStore(pStore, mtActor, {
    generusId: j1.id,
    periodeId: satPeriod,
    nominal: 50000,
    tanggalTransaksi: "2026-12-05",
    idempotencyKey: "ssot-1",
  });
  savePendanaanStore(pStore);

  assert.strictEqual(transaction.generusId, j1.id);
  assert.strictEqual(resolveLiveJamaahIdentity(transaction.generusId).namaLengkap, "Budi Santoso Awal");

  // Mutate jamaah name in Database Jamaah
  const superActor = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");
  updateJamaahBiodata(superActor, j1.id, { namaLengkap: "H. Budi Santoso Terbaru" });

  // Live lookup reflects renamed jamaah automatically without redundant copy
  assert.strictEqual(
    resolveLiveJamaahIdentity(transaction.generusId).namaLengkap,
    "H. Budi Santoso Terbaru"
  );

  // Soft-delete jamaah -> historical transaction & report remain traceable
  deleteJamaahRecord(superActor, {
    generusId: j1.id,
    reason: "Pindah keluar daerah permanen",
  });

  const liveAfterDelete = resolveLiveJamaahIdentity(transaction.generusId);
  assert.strictEqual(liveAfterDelete.namaLengkap, "H. Budi Santoso Terbaru");
  assert.strictEqual(liveAfterDelete.isDeleted, true);
});

test("2, 4, 5 & 9. Individual & Batch Input, Visit Status Isolation, Duplicate Guard, and Susulan", () => {
  const { j1, j2, j3 } = setupCleanTestEnv();
  const mtActor = resolvePendanaanActor("mubalighkaras");
  const pStore = getPendanaanStore();
  const periodId = "per-2026-12-05";

  // 1) Visit status ONLY (TIDAK_DI_RUMAH) must NOT create money receipt
  upsertVisitStatusInStore(pStore, mtActor, {
    generusId: j3.id,
    periodeId: periodId,
    statusKunjungan: "TIDAK_DI_RUMAH",
    catatan: "Rumah kosong",
  });
  assert.strictEqual(pStore.siarTransactions.length, 0);

  // 2) Batch input with 2 valid rows and 1 invalid negative nominal row
  const batchRes = recordBatchSiarInStore(pStore, mtActor, periodId, [
    { rowIndex: 1, generusId: j1.id, nominal: 50000, idempotencyKey: "batch-j1" },
    { rowIndex: 2, generusId: j2.id, nominal: -15000, idempotencyKey: "batch-j2-bad" },
    { rowIndex: 3, generusId: j3.id, nominal: 100000, idempotencyKey: "batch-j3" },
  ]);
  assert.strictEqual(batchRes.succeededCount, 2);
  assert.strictEqual(batchRes.failedCount, 1);
  assert.ok(batchRes.rowErrors[0].error.includes("negatif"));

  // 3) Idempotency replay returns deduplicated without inserting second tx
  const replay = recordIndividualSiarInStore(pStore, mtActor, {
    generusId: j1.id,
    periodeId: periodId,
    nominal: 50000,
    idempotencyKey: "batch-j1",
  });
  assert.strictEqual(replay.deduplicated, true);
  assert.strictEqual(pStore.siarTransactions.length, 2);

  // 4) Different idempotency key in same regular period MUST throw duplicate error
  assert.throws(
    () =>
      recordIndividualSiarInStore(pStore, mtActor, {
        generusId: j1.id,
        periodeId: periodId,
        nominal: 25000,
        idempotencyKey: "different-key-same-period",
      }),
    /DUPLICATE_PERIOD_TX/
  );

  // 5) Susulan (catch-up) requires valid reason and succeeds with distinct date & flag
  assert.throws(
    () =>
      recordIndividualSiarInStore(pStore, mtActor, {
        generusId: j1.id,
        periodeId: periodId,
        nominal: 25000,
        isSusulan: true,
        alasanSusulan: "",
        idempotencyKey: "sus-no-reason",
      }),
    /SUSULAN_REASON_REQUIRED/
  );

  const { transaction: susTx } = recordIndividualSiarInStore(pStore, mtActor, {
    generusId: j1.id,
    periodeId: periodId,
    nominal: 25000,
    isSusulan: true,
    tanggalTransaksi: "2026-12-06",
    alasanSusulan: "Susulan hari Ahad setelah pulang dinas",
    idempotencyKey: "sus-valid-1",
  });
  assert.strictEqual(susTx.isSusulan, true);
  assert.strictEqual(pStore.siarTransactions.length, 3);
});

test("6, 7, 8 & 11. Penyetoran 3-State Separation, Bendahara Reconciliation, Kas Integration & Reversal", () => {
  const { j1, j2 } = setupCleanTestEnv();
  const mtActor = resolvePendanaanActor("mubalighkaras"); // Pengajar (MT)
  const bendaharaActor = resolvePendanaanActor("adminkaras1"); // Admin Kelompok (Bendahara)
  const pStore = getPendanaanStore();
  const periodId = "per-2026-12-05";

  const t1 = recordIndividualSiarInStore(pStore, mtActor, {
    generusId: j1.id,
    periodeId: periodId,
    nominal: 50000,
    idempotencyKey: "flow-1",
  }).transaction;
  const t2 = recordIndividualSiarInStore(pStore, mtActor, {
    generusId: j2.id,
    periodeId: periodId,
    nominal: 150000,
    idempotencyKey: "flow-2",
  }).transaction;

  // Before deposit: Total 200.000 Dipegang MT, Kas PPG Oficial Balance MUST BE 0
  let snap = filterPendanaanSnapshot(pStore, mtActor, { kelompokId: "klp-1" });
  assert.strictEqual(snap.indicators.totalPenerimaanSiar, 200000);
  assert.strictEqual(snap.indicators.totalDanaDipegangMt, 200000);
  assert.strictEqual(snap.indicators.totalDanaMasukKasPpg, 0);
  assert.strictEqual(snap.indicators.kasSaldoResmi, 0);

  // MT submits Setoran
  const { setoran } = createSetoranInStore(pStore, mtActor, {
    kelompokId: "klp-1",
    periodeId: periodId,
    transactionIds: [t1.id, t2.id],
    catatanMt: "Setoran Sabtu pekan 1",
    idempotencyKey: "setoran-flow-1",
  });
  assert.strictEqual(setoran.status, "DIAJUKAN");
  assert.strictEqual(setoran.nominalSistem, 200000);

  // Double-submission of same transactions blocked
  assert.throws(
    () =>
      createSetoranInStore(pStore, mtActor, {
        kelompokId: "klp-1",
        periodeId: periodId,
        transactionIds: [t1.id],
        idempotencyKey: "setoran-double-tx",
      }),
    /INVALID_DEPOSIT_TRANSACTIONS/
  );

  // Still pending verification -> Kas PPG Resmi still 0!
  snap = filterPendanaanSnapshot(pStore, bendaharaActor, { kelompokId: "klp-1" });
  assert.strictEqual(snap.indicators.totalDanaDipegangMt, 0);
  assert.strictEqual(snap.indicators.totalDanaSudahDisetorkanMenunggu, 200000);
  assert.strictEqual(snap.indicators.kasSaldoResmi, 0);

  // Separation of duties: MT (Pengajar) CANNOT verify their own setoran into official Kas PPG!
  assert.throws(
    () => verifySetoranToKasInStore(pStore, mtActor, { setoranId: setoran.id }),
    /FORBIDDEN/
  );

  // Physical difference without reason MUST fail
  assert.throws(
    () =>
      verifySetoranToKasInStore(pStore, bendaharaActor, {
        setoranId: setoran.id,
        nominalFisik: 195000,
        alasanSelisih: "",
      }),
    /DIFF_REASON_REQUIRED/
  );

  // Bendahara verifies with physical difference + mandatory reason
  const { setoran: verifiedSetoran, kasTransaction } = verifySetoranToKasInStore(
    pStore,
    bendaharaActor,
    {
      setoranId: setoran.id,
      nominalFisik: 195000,
      alasanSelisih: "Uang rusak/kurang 5rb saat serah terima fisik",
      catatanBendahara: "Diterima tunai",
    }
  );
  assert.strictEqual(verifiedSetoran.status, "DIVERIFIKASI");
  assert.strictEqual(verifiedSetoran.selisihNominal, -5000);
  assert.strictEqual(kasTransaction.kategori, "Pemasukan Siar-Siar");
  assert.strictEqual(kasTransaction.nominal, 195000);
  assert.strictEqual(kasTransaction.setoranId, verifiedSetoran.id);

  // Double verification MUST throw 409/error
  assert.throws(
    () => verifySetoranToKasInStore(pStore, bendaharaActor, { setoranId: setoran.id }),
    /SETORAN_ALREADY_PROCESSED/
  );

  // Manual Kas expense & other income
  createManualKasTransactionInStore(pStore, bendaharaActor, {
    kelompokId: "klp-1",
    tipe: "PENGELUARAN",
    kategori: "Pengeluaran kelompok",
    nominal: 45000,
    uraian: "Beli buku catatan KBM",
    idempotencyKey: "kas-out-1",
  });

  snap = filterPendanaanSnapshot(pStore, bendaharaActor, { kelompokId: "klp-1" });
  assert.strictEqual(snap.indicators.kasTotalPemasukanResmi, 195000);
  assert.strictEqual(snap.indicators.kasTotalPengeluaranResmi, 45000);
  assert.strictEqual(snap.indicators.kasSaldoResmi, 150000);

  // Audited reversal rolls back verified Kas entry without hard-deleting and frees transactions back to MT
  const revKas = reverseKasTransactionInStore(
    pStore,
    bendaharaActor,
    kasTransaction.id,
    "Salah verifikasi tanggal setoran"
  );
  assert.strictEqual(revKas.status, "REVERSED");
  snap = filterPendanaanSnapshot(pStore, bendaharaActor, { kelompokId: "klp-1" });
  assert.strictEqual(snap.indicators.kasTotalPemasukanResmi, 0);
  assert.strictEqual(snap.indicators.totalDanaDipegangMt, 200000);

  // Reject setoran flow check
  const { setoran: s2 } = createSetoranInStore(pStore, mtActor, {
    kelompokId: "klp-1",
    transactionIds: [t1.id],
    idempotencyKey: "setoran-reject-test",
  });
  const rejected = rejectSetoranInStore(
    pStore,
    bendaharaActor,
    s2.id,
    "Nominal belum sesuai catatan"
  );
  assert.strictEqual(rejected.status, "DITOLAK");
  assert.ok(pStore.auditLogs.length >= 4);
});

test("10. RBAC & API Security Matrix (401 Unauthenticated, 403 Cross-Village/Group & Viewer)", async () => {
  const { j1, jCandi } = setupCleanTestEnv();

  // 1) Unauthenticated GET / POST returns 401
  const unauthGet = await handlePendanaanGet(new Request("http://localhost/api/pendanaan-sync"));
  assert.strictEqual(unauthGet.status, 401);

  const unauthPost = await handlePendanaanPost(
    new Request("http://localhost/api/pendanaan-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "RECORD_SIAR_INDIVIDUAL",
        generusId: j1.id,
        periodeId: "per-2026-12-05",
        nominal: 50000,
        idempotencyKey: "unauth-1",
      }),
    })
  );
  assert.strictEqual(unauthPost.status, 401);

  // 2) Admin Kelompok Karas CANNOT record Siar-Siar for Kelompok Candi (Desa Tengah) -> 403
  const karasToken = issueSessionToken("adminkaras1")?.token;
  assert.ok(karasToken);
  const crossGroupPost = await handlePendanaanPost(
    new Request("http://localhost/api/pendanaan-sync", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${karasToken}`,
      },
      body: JSON.stringify({
        action: "RECORD_SIAR_INDIVIDUAL",
        generusId: jCandi.id,
        periodeId: "per-2026-12-05",
        nominal: 50000,
        idempotencyKey: "cross-group-1",
      }),
    })
  );
  assert.strictEqual(crossGroupPost.status, 403);

  // 3) Admin Desa Selatan CANNOT access Kelompok Candi (Desa Tengah) in directory
  const adminDesaSelatan = resolvePendanaanActor("admindesaselatan1");
  const selatanDir = getScopedJamaahDirectory(adminDesaSelatan);
  assert.ok(selatanDir.some((j) => j.id === j1.id));
  assert.ok(!selatanDir.some((j) => j.id === jCandi.id));

  // 4) Admin Desa Selatan CANNOT mutate Karas money (monitoring only -> 403)
  const desaSelatanToken = issueSessionToken("admindesaselatan1")?.token;
  assert.ok(desaSelatanToken);
  const desaMutatePost = await handlePendanaanPost(
    new Request("http://localhost/api/pendanaan-sync", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${desaSelatanToken}`,
      },
      body: JSON.stringify({
        action: "RECORD_SIAR_INDIVIDUAL",
        generusId: j1.id,
        periodeId: "per-2026-12-05",
        nominal: 50000,
        idempotencyKey: "desa-mutate-1",
      }),
    })
  );
  assert.strictEqual(desaMutatePost.status, 403);
});

test("12. Reports (All 8 Types) & Real PDF/Excel Bytes + Scale Benchmark (1000+ Generus)", () => {
  const { j1 } = setupCleanTestEnv();
  const superActor = resolvePendanaanActor("superadminaldi");
  const mtActor = resolvePendanaanActor("mubalighkaras");
  const pStore = getPendanaanStore();

  const { transaction } = recordIndividualSiarInStore(pStore, mtActor, {
    generusId: j1.id,
    periodeId: "per-2026-12-05",
    nominal: 75000,
    idempotencyKey: "rep-1",
  });
  const { setoran } = createSetoranInStore(pStore, mtActor, {
    kelompokId: "klp-1",
    transactionIds: [transaction.id],
    idempotencyKey: "rep-str-1",
  });
  verifySetoranToKasInStore(pStore, superActor, { setoranId: setoran.id });
  savePendanaanStore(pStore);

  const reportTypes = [
    "PER_JAMAAH",
    "PER_MT",
    "PER_KELOMPOK",
    "PER_DESA",
    "MINGGUAN",
    "BULANAN",
    "RIWAYAT_PENYETORAN",
    "INTEGRASI_KAS_PPG",
  ] as const;

  for (const rType of reportTypes) {
    const tbl = buildPendanaanReportTable(pStore, superActor, rType);
    assert.ok(tbl.headers.length >= 6, `${rType} must have headers`);
    assert.ok(tbl.rows.length >= 1, `${rType} must return >= 1 row`);
  }

  const xlsxRes = generatePendanaanExcelBytes(pStore, superActor, "INTEGRASI_KAS_PPG");
  assert.strictEqual(xlsxRes.ok, true);
  assert.ok(xlsxRes.bytes && xlsxRes.bytes.length > 500);
  // ZIP/XLSX magic bytes PK
  assert.strictEqual(xlsxRes.bytes[0], 0x50);
  assert.strictEqual(xlsxRes.bytes[1], 0x4b);

  const pdfRes = generatePendanaanPdfBytes(pStore, superActor, "PER_KELOMPOK");
  assert.strictEqual(pdfRes.ok, true);
  assert.ok(pdfRes.bytes && pdfRes.bytes.length > 500);
  const pdfSig = new TextDecoder().decode(pdfRes.bytes.slice(0, 5));
  assert.strictEqual(pdfSig, "%PDF-");

  // Performance benchmark over 1000 synthetic generus directory + filter
  const jStore = getJamaahStore();
  const baseCount = jStore.jamaah.length;
  for (let i = 0; i < 1000; i++) {
    jStore.jamaah.push({
      id: `bench-g-${i}`,
      nisInternal: `NIS-B${i}`,
      kelompokId: "klp-1",
      namaLengkap: `Jamaah Benchmark ${i}`,
      jenisKelamin: i % 2 === 0 ? "Laki-laki" : "Perempuan",
      tanggalLahir: "2000-01-01",
      alamat: "",
      namaOrangTua: "Wali",
      whatsappOrangTua: "",
      statusJamaah: "Aktif",
      catatan: "",
      isMerged: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }
  const t0 = performance.now();
  const dir = getScopedJamaahDirectory(mtActor, { search: "Benchmark 99" });
  const snap = filterPendanaanSnapshot(pStore, mtActor, { kelompokId: "klp-1" });
  const elapsedMs = performance.now() - t0;
  jStore.jamaah.splice(baseCount);

  assert.ok(dir.length >= 1);
  assert.ok(snap.indicators.totalJamaahKelompok >= 1000);
  assert.ok(elapsedMs < 500, `Expected <500ms, got ${elapsedMs}ms`);

  // Verify SQL migration & rollback exist
  const sqlPath = path.resolve(
    process.cwd(),
    "supabase/migrations/20261207_siar_siar_kas_integration.sql"
  );
  const rollbackPath = path.resolve(process.cwd(), "docs/siar_siar_kas_rollback.sql");
  assert.ok(fs.existsSync(sqlPath));
  assert.ok(fs.existsSync(rollbackPath));
  const sqlContent = fs.readFileSync(sqlPath, "utf8");
  assert.ok(sqlContent.includes("REFERENCES public.generus(id)"));
  assert.ok(sqlContent.includes("rpc_verify_siar_setoran"));
});
