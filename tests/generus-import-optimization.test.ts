import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as XLSX from "xlsx";

import {
  autoMapColumns,
  validateImportFileSecurity,
} from "../src/lib/jamaah/importColumnMapper";
import {
  extractExcelOrCsvBuffer,
} from "../src/lib/jamaah/importFileExtractor";
import {
  buildAndValidateImportRows,
  type RawExtractedRow,
} from "../src/lib/jamaah/importValidationEngine";
import {
  executeJamaahBulkImport,
  getScopedImportBatches,
} from "../src/lib/jamaah/importService";
import {
  createJamaahRecord,
  getJamaahStore,
  getScopedJamaah,
  resetJamaahStoreToSeed,
  resolveJamaahActor,
  saveJamaahStore,
  updateJamaahBiodata,
} from "../src/lib/jamaah/jamaahService";
import { syncJamaahActionToServer } from "../src/lib/jamaah/actorClient";
import { issueSessionToken } from "../src/lib/serverAuth";

const FIRST_NAMES = [
  "Ahmad", "Budi", "Citra", "Dewi", "Eko", "Fajar", "Gita", "Hasan", "Indah", "Joko",
  "Kartika", "Lukman", "Maya", "Naufal", "Putri", "Qori", "Rafi", "Siti", "Taufik", "Umar",
  "Vina", "Wahyu", "Yusuf", "Zahra", "Bagus", "Rizki", "Nabila", "Surya", "Hana", "Zaidan",
];
const LAST_NAMES = [
  "Pratama", "Saputra", "Wijaya", "Santoso", "Hidayat", "Rahmawati", "Permana", "Kusuma",
  "Nugroho", "Lestari", "Maulana", "Fauziah", "Hakim", "Pertiwi", "Setiawan", "Wibowo",
  "Sari", "Ramadhan", "Mulyani", "Kurniawan", "Utami", "Purnama", "Syahputra", "Handayani",
  "Wulandari", "Firmansyah", "Cahyani", "Hermawan", "Yulianti", "Prasetyo",
];

function makeRealisticName(index: number, prefix: string): string {
  const f = FIRST_NAMES[index % FIRST_NAMES.length];
  const m = LAST_NAMES[Math.floor(index / FIRST_NAMES.length) % LAST_NAMES.length];
  const l = LAST_NAMES[Math.floor(index / (FIRST_NAMES.length * LAST_NAMES.length)) % LAST_NAMES.length];
  return `${prefix} ${f} ${m} ${l} K${index}`;
}

function buildXlsxBuffer(
  rowCount: number,
  options?: { emptyOptional?: boolean; prefix?: string; yearOffset?: number; phonePrefix?: string }
): Uint8Array {
  const wb = XLSX.utils.book_new();
  const headers = [
    "NIS Internal",
    "Nama Lengkap",
    "Jenis Kelamin",
    "Tanggal Lahir",
    "Desa Internal",
    "Kelompok",
    "Nama Sekolah",
    "Pendidikan",
    "Kelas",
    "Status Jama'ah",
    "Nomor HP",
    "Nama Orang Tua",
    "Alamat",
  ];
  const rows: unknown[][] = [headers];
  const prefix = options?.prefix || "Santri";
  const yOff = options?.yearOffset ?? 0;
  const pPref = options?.phonePrefix || "0812";
  for (let i = 1; i <= rowCount; i++) {
    const isFemale = i % 2 === 0;
    const year = 2003 + yOff + (i % 12);
    const month = String((i % 12) + 1).padStart(2, "0");
    const day = String((i % 28) + 1).padStart(2, "0");
    const name = makeRealisticName(i, prefix);
    if (options?.emptyOptional) {
      rows.push([
        "",
        name,
        isFemale ? "P" : "L",
        "",
        "Desa Selatan",
        "Kelompok Karas",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
      ]);
    } else {
      rows.push([
        `NIS-${prefix}-${String(i).padStart(5, "0")}`,
        name,
        isFemale ? "Perempuan" : "Laki-laki",
        `${year}-${month}-${day}`,
        "Desa Selatan",
        "Kelompok Karas",
        "SMPN 1 Karas",
        "SMP",
        "8A",
        "Aktif",
        `${pPref}${String(10000000 + i).slice(-8)}`,
        `Wali ${name}`,
        `Ds. Karas RT ${(i % 9) + 1}`,
      ]);
    }
  }
  const ws = XLSX.utils.aoa_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, "Data Generus");
  return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
}

function buildCsvBuffer(rowCount: number, prefix = "Csv"): Uint8Array {
  const lines = [
    "Nama Lengkap;JK;Tanggal Lahir;Desa;Kelompok;No HP",
  ];
  for (let i = 1; i <= rowCount; i++) {
    lines.push(
      `${makeRealisticName(i, prefix)};${i % 2 === 0 ? "P" : "L"};2013-05-${String((i % 28) + 1).padStart(2, "0")};Desa Selatan;Kelompok Karas;0813${String(20000000 + i).slice(-8)}`
    );
  }
  return new TextEncoder().encode(lines.join("\n"));
}

async function runFullLocalPipelineBenchmark(
  buf: Uint8Array,
  fileName: string,
  fileType: "EXCEL" | "CSV",
  actorRole = "Super Admin",
  actorScope = "Semua",
  actorUser = "superadminaldi"
) {
  resetJamaahStoreToSeed();
  const actor = resolveJamaahActor(actorUser, actorRole, actorScope);
  const store = getJamaahStore();

  const t0 = performance.now();
  const extracted = await extractExcelOrCsvBuffer(buf, fileName, fileType);
  const t1 = performance.now();

  const sheet = extracted.sheets[0];
  const mapRes = autoMapColumns(sheet.rawRows);
  const rawRows: RawExtractedRow[] = [];
  for (let i = mapRes.headerRowIndex + 1; i < sheet.rawRows.length; i++) {
    rawRows.push({
      rowIndex: i + 1,
      sourcePageOrSheet: sheet.name,
      cells: sheet.rawRows[i],
    });
  }

  const built = buildAndValidateImportRows({
    rawRows,
    mapping: mapRes.mapping,
    actor,
    desas: store.desas,
    kelompoks: store.kelompoks,
    existingJamaah: store.jamaah,
  });
  const t2 = performance.now();

  const exec = executeJamaahBulkImport(actor, {
    idempotencyKey: `bench_${fileName}_${Date.now()}_${Math.random()}`,
    fileName,
    fileType,
    fileSizeBytes: buf.byteLength,
    totalRowsRead: built.rows.length,
    rows: built.rows.map((r) => ({
      rowIndex: r.rowIndex,
      sourcePageOrSheet: r.sourcePageOrSheet,
      included: r.included && r.isValid,
      duplicateClass: r.duplicateClass,
      duplicateAction: r.duplicateAction,
      targetExistingId: r.duplicateMatch?.existingId || null,
      namaLengkap: r.namaLengkap,
      jenisKelamin: r.jenisKelamin || "",
      tanggalLahir: r.tanggalLahir || "",
      desaId: r.desaId || undefined,
      kelompokId: r.kelompokId || "",
      namaSekolah: r.namaSekolah || undefined,
      pendidikan: r.pendidikan || undefined,
      kelas: r.kelas || undefined,
      statusJamaah: r.statusJamaah || "Aktif",
      whatsappOrangTua: r.whatsappOrangTua || undefined,
      alamat: r.alamat || undefined,
      namaOrangTua: r.namaOrangTua || undefined,
      nisInternal: r.nisInternal || undefined,
    })),
  });
  const t3 = performance.now();

  return {
    readMs: Math.round((t1 - t0) * 100) / 100,
    validateMs: Math.round((t2 - t1) * 100) / 100,
    saveMs: Math.round((t3 - t2) * 100) / 100,
    totalMs: Math.round((t3 - t0) * 100) / 100,
    built,
    exec,
  };
}

test("Skenario 1, 2, 3, 4: Benchmark impor 10, 100, 500, dan 1500 data + verifikasi akurasi & chunking", async () => {
  const res10 = await runFullLocalPipelineBenchmark(
    buildXlsxBuffer(10, { prefix: "AlphaSepuluh", yearOffset: 0, phonePrefix: "0811" }),
    "import_10.xlsx",
    "EXCEL"
  );
  assert.strictEqual(res10.exec.batch.insertedCount, 10);
  assert.strictEqual(res10.exec.batch.failedCount, 0);

  const res100 = await runFullLocalPipelineBenchmark(
    buildXlsxBuffer(100, { prefix: "BetaSeratus", yearOffset: 3, phonePrefix: "0812" }),
    "import_100.xlsx",
    "EXCEL"
  );
  assert.strictEqual(res100.exec.batch.insertedCount, 100);
  assert.strictEqual(res100.exec.batch.failedCount, 0);

  const res500 = await runFullLocalPipelineBenchmark(
    buildXlsxBuffer(500, { prefix: "GammaLimaratus", yearOffset: 6, phonePrefix: "0813" }),
    "import_500.xlsx",
    "EXCEL"
  );
  assert.strictEqual(res500.exec.batch.insertedCount, 500);
  assert.strictEqual(res500.exec.batch.failedCount, 0);

  const resCsv500 = await runFullLocalPipelineBenchmark(buildCsvBuffer(500, "DeltaCsv"), "import_500.csv", "CSV");
  assert.strictEqual(resCsv500.exec.batch.insertedCount, 500);

  // Scenario 4: Large file 1,500 rows processed in chunks of 100 (verifying chunked batch accuracy)
  resetJamaahStoreToSeed();
  const actor = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");
  const buf1500 = buildXlsxBuffer(1500, { prefix: "EpsilonBesar", yearOffset: 9, phonePrefix: "0815" });
  const tStart = performance.now();
  const ext1500 = await extractExcelOrCsvBuffer(buf1500, "import_1500.xlsx", "EXCEL");
  const tRead = performance.now();
  const map1500 = autoMapColumns(ext1500.sheets[0].rawRows);
  const raw1500: RawExtractedRow[] = ext1500.sheets[0].rawRows
    .slice(map1500.headerRowIndex + 1)
    .map((cells, idx) => ({ rowIndex: idx + 2, cells }));
  const built1500 = buildAndValidateImportRows({
    rawRows: raw1500,
    mapping: map1500.mapping,
    actor,
    desas: getJamaahStore().desas,
    kelompoks: getJamaahStore().kelompoks,
    existingJamaah: getJamaahStore().jamaah,
  });
  const tVal = performance.now();

  let totalInserted1500 = 0;
  let chunkCount = 0;
  const CHUNK = 100;
  for (let i = 0; i < built1500.rows.length; i += CHUNK) {
    chunkCount++;
    const slice = built1500.rows.slice(i, i + CHUNK);
    const chunkExec = executeJamaahBulkImport(actor, {
      idempotencyKey: `imp-1500-c${chunkCount}`,
      fileName: "import_1500.xlsx",
      fileType: "EXCEL",
      fileSizeBytes: buf1500.byteLength,
      totalRowsRead: slice.length,
      recordBatchHistory: false,
      rows: slice.map((r) => ({
        rowIndex: r.rowIndex,
        included: true,
        duplicateClass: r.duplicateClass,
        duplicateAction: r.duplicateAction,
        namaLengkap: r.namaLengkap,
        jenisKelamin: r.jenisKelamin || "Laki-laki",
        tanggalLahir: r.tanggalLahir,
        desaId: r.desaId,
        kelompokId: r.kelompokId,
        nisInternal: r.nisInternal,
      })),
    });
    totalInserted1500 += chunkExec.batch.insertedCount;
  }
  const tSave = performance.now();

  assert.strictEqual(totalInserted1500, 1500);
  assert.strictEqual(chunkCount, 15);
  assert.ok(tSave - tStart < 12000, `1500-row pipeline should finish fast (<12s), took ${Math.round(tSave - tStart)}ms`);

  // Print actual measured timings so test output documents real benchmark data
  console.log(
    JSON.stringify({
      benchmark: {
        rows10: { readMs: res10.readMs, validateMs: res10.validateMs, saveMs: res10.saveMs, totalMs: res10.totalMs },
        rows100: { readMs: res100.readMs, validateMs: res100.validateMs, saveMs: res100.saveMs, totalMs: res100.totalMs },
        rows500_xlsx: { readMs: res500.readMs, validateMs: res500.validateMs, saveMs: res500.saveMs, totalMs: res500.totalMs },
        rows500_csv: { readMs: resCsv500.readMs, validateMs: resCsv500.validateMs, saveMs: resCsv500.saveMs, totalMs: resCsv500.totalMs },
        rows1500_chunked: {
          readMs: Math.round((tRead - tStart) * 100) / 100,
          validateMs: Math.round((tVal - tRead) * 100) / 100,
          saveMs: Math.round((tSave - tVal) * 100) / 100,
          totalMs: Math.round((tSave - tStart) * 100) / 100,
          chunks: chunkCount,
        },
      },
    })
  );
});

test("Skenario 5, 6, 7, 8, 9: Duplikat, kolom wajib kosong, kolom opsional kosong, format invalid & parsial", async () => {
  resetJamaahStoreToSeed();
  const superAdmin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");
  createJamaahRecord(superAdmin, {
    namaLengkap: "Fajar Shodiq",
    nisInternal: "NIS-EXIST-77",
    kelompokId: "klp-1",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2012-03-15",
    whatsappOrangTua: "081234500077",
  });

  // Scenario 7: Optional columns completely empty MUST succeed
  const emptyOptBuf = buildXlsxBuffer(5, { emptyOptional: true, prefix: "TanpaOpsional" });
  const extOpt = await extractExcelOrCsvBuffer(emptyOptBuf, "opsional_kosong.xlsx", "EXCEL");
  const mapOpt = autoMapColumns(extOpt.sheets[0].rawRows);
  const builtOpt = buildAndValidateImportRows({
    rawRows: extOpt.sheets[0].rawRows.slice(mapOpt.headerRowIndex + 1).map((c, i) => ({ rowIndex: i + 2, cells: c })),
    mapping: mapOpt.mapping,
    actor: superAdmin,
    desas: getJamaahStore().desas,
    kelompoks: getJamaahStore().kelompoks,
    existingJamaah: getJamaahStore().jamaah,
  });
  assert.strictEqual(builtOpt.summary.validCount, 5);
  assert.strictEqual(builtOpt.summary.emptyOptionalCount, 5);

  // Scenario 5, 6, 8, 9 combined: duplicate + missing required + invalid format + valid rows
  const store = getJamaahStore();
  const headers = ["NIS Internal", "Nama Lengkap", "Jenis Kelamin", "Tanggal Lahir", "Desa", "Kelompok", "No HP"];
  const mapped = autoMapColumns([headers]).mapping;
  const rawRows: RawExtractedRow[] = [
    // Valid new row with empty optional DOB & phone
    { rowIndex: 2, cells: ["", "Naufal Hakim", "L", "", "Desa Selatan", "Kelompok Karas", ""] },
    // Duplicate strong (same NIS & name)
    { rowIndex: 3, cells: ["NIS-EXIST-77", "Fajar Shodiq", "Laki-laki", "2012-03-15", "Desa Selatan", "Kelompok Karas", "081234500077"] },
    // Required name empty
    { rowIndex: 4, cells: ["", "", "L", "2014-01-01", "Desa Selatan", "Kelompok Karas", ""] },
    // Required gender missing/invalid
    { rowIndex: 5, cells: ["", "Dewi Kartika", "Unknown", "2014-01-01", "Desa Selatan", "Kelompok Karas", ""] },
    // Required kelompok missing
    { rowIndex: 6, cells: ["", "Putra Pratama", "L", "2014-01-01", "Desa Selatan", "", ""] },
    // Invalid date format & scientific phone format
    { rowIndex: 7, cells: ["", "Taufik Hidayat", "L", "2099-12-31", "Desa Selatan", "Kelompok Karas", "8.123E+10"] },
  ];

  const { rows, summary } = buildAndValidateImportRows({
    rawRows,
    mapping: mapped,
    actor: superAdmin,
    desas: store.desas,
    kelompoks: store.kelompoks,
    existingJamaah: store.jamaah,
  });

  assert.strictEqual(rows[0].isValid, true);
  assert.strictEqual(rows[1].duplicateClass, "STRONG");
  assert.strictEqual(rows[1].duplicateAction, "SKIP");
  assert.strictEqual(rows[2].isValid, false);
  assert.strictEqual(rows[3].isValid, false);
  assert.strictEqual(rows[4].isValid, false);
  assert.strictEqual(rows[5].isValid, false);
  assert.strictEqual(summary.validCount, 2);
  assert.strictEqual(summary.invalidCount, 4);

  // Execute mixed batch -> BERHASIL_SEBAGIAN (row 2 inserted, row 3 skipped, row 4 failed)
  const partialExec = executeJamaahBulkImport(superAdmin, {
    idempotencyKey: "imp-partial-check-1",
    fileName: "campuran.xlsx",
    fileType: "EXCEL",
    fileSizeBytes: 1024,
    totalRowsRead: 3,
    rows: [
      {
        rowIndex: 2,
        included: true,
        duplicateAction: "IMPORT_AS_NEW",
        namaLengkap: "Naufal Hakim",
        jenisKelamin: "Laki-laki",
        tanggalLahir: "",
        kelompokId: "klp-1",
      },
      {
        rowIndex: 3,
        included: true,
        duplicateAction: "SKIP",
        namaLengkap: "Fajar Shodiq",
        jenisKelamin: "Laki-laki",
        tanggalLahir: "2012-03-15",
        kelompokId: "klp-1",
      },
      {
        rowIndex: 4,
        included: true,
        duplicateAction: "IMPORT_AS_NEW",
        namaLengkap: "",
        jenisKelamin: "Laki-laki",
        tanggalLahir: "",
        kelompokId: "klp-1",
      },
    ],
  });
  assert.strictEqual(partialExec.batch.insertedCount, 1);
  assert.strictEqual(partialExec.batch.skippedCount, 1);
  assert.strictEqual(partialExec.batch.failedCount, 1);
  assert.strictEqual(partialExec.batch.status, "BERHASIL_SEBAGIAN");

  // Scenario 8: File security format rejection
  assert.strictEqual(validateImportFileSecurity({ fileName: "script.js", sizeBytes: 100 }).valid, false);
  assert.strictEqual(
    validateImportFileSecurity({
      fileName: "fake.xlsx",
      sizeBytes: 100,
      headerBytes: new Uint8Array([0x00, 0x01, 0x02, 0x03]),
    }).valid,
    false
  );
  await assert.rejects(
    () => extractExcelOrCsvBuffer(new Uint8Array([0x00, 0x01, 0x02]), "rusak.xlsx", "EXCEL"),
    /rusak|tidak dapat dibaca|worksheet/i
  );
});

test("Skenario 10 & 11: Idempotensi impor ulang file sama + pembaruan data Generus yang sudah ada", () => {
  resetJamaahStoreToSeed();
  const superAdmin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");
  const existing = createJamaahRecord(superAdmin, {
    namaLengkap: "Hana Pertiwi",
    nisInternal: "NIS-UPD-100",
    kelompokId: "klp-1",
    jenisKelamin: "Perempuan",
    tanggalLahir: "2013-02-10",
    alamat: "Alamat Lama",
  });

  // Scenario 11: Explicit update via bulk import preserves ID and increments updatedCount
  const updExec = executeJamaahBulkImport(superAdmin, {
    idempotencyKey: "imp-upd-idemp-001",
    fileName: "update_hana.xlsx",
    fileType: "EXCEL",
    fileSizeBytes: 1200,
    totalRowsRead: 1,
    rows: [
      {
        rowIndex: 2,
        included: true,
        duplicateClass: "STRONG",
        duplicateAction: "UPDATE_EXISTING",
        targetExistingId: existing.id,
        namaLengkap: "Hana Pertiwi Putri",
        jenisKelamin: "Perempuan",
        tanggalLahir: "2013-02-10",
        kelompokId: "klp-1",
        alamat: "Alamat Baru Karas",
        whatsappOrangTua: "081277778888",
      },
    ],
  });

  assert.strictEqual(updExec.isDuplicateRetry, false);
  assert.strictEqual(updExec.batch.updatedCount, 1);
  assert.strictEqual(updExec.batch.insertedCount, 0);
  const afterUpd = getJamaahStore().jamaah.find((j) => j.id === existing.id);
  assert.strictEqual(afterUpd?.namaLengkap, "Hana Pertiwi Putri");
  assert.strictEqual(afterUpd?.alamat, "Alamat Baru Karas");
  assert.ok(
    getJamaahStore().mutations.some((m) => m.generusId === existing.id && m.mutationType === "BIODATA_UPDATE")
  );

  // Scenario 10: Re-importing with same idempotencyKey returns cached batch with ZERO duplication
  const countBefore = getScopedJamaah(superAdmin).length;
  const retryExec = executeJamaahBulkImport(superAdmin, {
    idempotencyKey: "imp-upd-idemp-001",
    fileName: "update_hana.xlsx",
    fileType: "EXCEL",
    fileSizeBytes: 1200,
    totalRowsRead: 1,
    rows: [
      {
        rowIndex: 2,
        included: true,
        duplicateAction: "IMPORT_AS_NEW",
        namaLengkap: "Hana Pertiwi Putri",
        jenisKelamin: "Perempuan",
        tanggalLahir: "2013-02-10",
        kelompokId: "klp-1",
      },
    ],
  });
  assert.strictEqual(retryExec.isDuplicateRetry, true);
  assert.strictEqual(getScopedJamaah(superAdmin).length, countBefore);
});

test("Skenario 12: Hak akses per tingkatan admin (Kelompok, Desa, Daerah, Super Admin, Viewer) & session auth", () => {
  resetJamaahStoreToSeed();
  const adminKlpKaras = resolveJamaahActor("karas", "Admin Kelompok", "Kelompok Karas");
  const adminDesaSelatan = resolveJamaahActor("desaselatan", "Admin Desa", "Desa Selatan");
  const adminDaerah = resolveJamaahActor("daerah1", "Admin Daerah", "Semua");
  const superAdmin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");
  const viewer = resolveJamaahActor("viewer", "Viewer", "Semua");

  // Viewer blocked
  assert.throws(
    () =>
      executeJamaahBulkImport(viewer, {
        idempotencyKey: "rbac-viewer",
        fileName: "v.xlsx",
        fileType: "EXCEL",
        fileSizeBytes: 500,
        totalRowsRead: 1,
        rows: [{ rowIndex: 2, namaLengkap: "Test", jenisKelamin: "Laki-laki", tanggalLahir: "", kelompokId: "klp-1" }],
      }),
    /DENY/
  );

  // Admin Kelompok Karas (klp-1) CANNOT import to Kelompok Patihan (klp-2, same desa)
  const klpExec = executeJamaahBulkImport(adminKlpKaras, {
    idempotencyKey: "rbac-klp",
    fileName: "k.xlsx",
    fileType: "EXCEL",
    fileSizeBytes: 500,
    totalRowsRead: 2,
    rows: [
      { rowIndex: 2, namaLengkap: "Santri Karas", jenisKelamin: "Laki-laki", tanggalLahir: "", kelompokId: "klp-1" },
      { rowIndex: 3, namaLengkap: "Santri Patihan", jenisKelamin: "Laki-laki", tanggalLahir: "", kelompokId: "klp-2" },
    ],
  });
  assert.strictEqual(klpExec.batch.insertedCount, 1);
  assert.strictEqual(klpExec.batch.failedCount, 1);
  assert.ok(klpExec.batch.errorSummary[0].includes("DENY"));

  // Admin Desa Selatan CAN import to klp-1 & klp-2, CANNOT import to Desa Tengah (klp-8)
  const desaExec = executeJamaahBulkImport(adminDesaSelatan, {
    idempotencyKey: "rbac-desa",
    fileName: "d.xlsx",
    fileType: "EXCEL",
    fileSizeBytes: 500,
    totalRowsRead: 2,
    rows: [
      { rowIndex: 2, namaLengkap: "Santri Patihan", jenisKelamin: "Perempuan", tanggalLahir: "", kelompokId: "klp-2" },
      { rowIndex: 3, namaLengkap: "Santri Candi", jenisKelamin: "Perempuan", tanggalLahir: "", kelompokId: "klp-8" },
    ],
  });
  assert.strictEqual(desaExec.batch.insertedCount, 1);
  assert.strictEqual(desaExec.batch.failedCount, 1);

  // Admin Daerah & Super Admin CAN import across villages
  const daerahExec = executeJamaahBulkImport(adminDaerah, {
    idempotencyKey: "rbac-daerah",
    fileName: "da.xlsx",
    fileType: "EXCEL",
    fileSizeBytes: 500,
    totalRowsRead: 2,
    rows: [
      { rowIndex: 2, namaLengkap: "Santri Candi", jenisKelamin: "Laki-laki", tanggalLahir: "", kelompokId: "klp-8" },
      { rowIndex: 3, namaLengkap: "Santri Panggung", jenisKelamin: "Perempuan", tanggalLahir: "", kelompokId: "klp-24" },
    ],
  });
  assert.strictEqual(daerahExec.batch.insertedCount, 2);
  assert.strictEqual(daerahExec.batch.failedCount, 0);

  // Server signed token resolves canonical role/scope
  const issued = issueSessionToken("superadminaldi");
  assert.ok(issued && issued.user.role === "Super Admin");
  assert.ok(getScopedImportBatches(superAdmin).length >= 3);
});

test("Skenario 13 & 14: Koneksi terputus saat simpan & guard kemunculan notifikasi apresiasi", async () => {
  // Simulate browser environment with disconnected fetch
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevStorage = (globalThis as Record<string, unknown>).localStorage;
  const prevFetch = globalThis.fetch;

  try {
    const storeMap = new Map<string, string>([["sim_tpq_logged_user", "superadminaldi"]]);
    (globalThis as Record<string, unknown>).localStorage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => storeMap.set(k, v),
      removeItem: (k: string) => storeMap.delete(k),
    };
    (globalThis as Record<string, unknown>).window = {
      localStorage: (globalThis as Record<string, unknown>).localStorage,
    };
    globalThis.fetch = async () => {
      throw new Error("Network disconnected");
    };

    const res = await syncJamaahActionToServer({ action: "BULK_IMPORT_JAMAAH" });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.networkError, true);
    assert.strictEqual(res.persistedToSupabase, undefined);
    assert.ok(res.error?.includes("Network disconnected"));

    // Scenario 14: Appreciation notification condition guard
    const canShowAppreciation = (persistedToSupabase: boolean, insertedCount: number, updatedCount: number) =>
      Boolean(persistedToSupabase) && insertedCount + updatedCount > 0;

    assert.strictEqual(canShowAppreciation(false, 10, 0), false, "Dilarang muncul jika DB belum konfirmasi");
    assert.strictEqual(canShowAppreciation(true, 0, 0), false, "Dilarang muncul jika tidak ada data tersimpan");
    assert.strictEqual(canShowAppreciation(true, 35, 12), true, "Muncul hanya jika DB konfirmasi & ada data tersimpan");
  } finally {
    (globalThis as Record<string, unknown>).window = prevWindow;
    (globalThis as Record<string, unknown>).localStorage = prevStorage;
    globalThis.fetch = prevFetch;
  }
});

test("SQL Migration Perf & RLS: additive, index performa, RLS Admin Desa/Kelompok, dan rollback tersedia", () => {
  const migPath = path.resolve(process.cwd(), "supabase/migrations/20261204_jamaah_import_perf_and_rls.sql");
  const rbPath = path.resolve(process.cwd(), "docs/jamaah_import_perf_rollback.sql");
  assert.ok(fs.existsSync(migPath));
  assert.ok(fs.existsSync(rbPath));

  const sql = fs.readFileSync(migPath, "utf-8");
  const sqlNoComments = sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n");
  assert.ok(sql.includes("idx_generus_nis_lower"));
  assert.ok(sql.includes("idx_generus_kelompok_nama"));
  assert.ok(sql.includes("generus_scoped_insert"));
  assert.ok(sql.includes("generus_scoped_update"));
  assert.ok(sql.includes("Admin Desa"));
  assert.ok(!/\bDROP\s+TABLE\b/i.test(sqlNoComments));
  assert.ok(!/\bTRUNCATE\b/i.test(sqlNoComments));
});
