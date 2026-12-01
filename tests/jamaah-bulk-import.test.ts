import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as XLSX from "xlsx";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";

import {
  autoMapColumns,
  normalizeGenderValue,
  normalizePhoneValue,
  parseFlexibleDateToIso,
  validateImportFileSecurity,
} from "../src/lib/jamaah/importColumnMapper";
import {
  extractExcelOrCsvBuffer,
  extractPdfBuffer,
  parseKeyValueLinesToTable,
  reconstructTableFromTokens,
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
} from "../src/lib/jamaah/jamaahService";

test("1. SQL Migration Phase 2 (Bulk Import & History) bersifat additive dan memiliki rollback plan", () => {
  const migPath = path.resolve(process.cwd(), "supabase/migrations/20261130_jamaah_bulk_import_system.sql");
  const rbPath = path.resolve(process.cwd(), "docs/jamaah_bulk_import_rollback.sql");
  assert.ok(fs.existsSync(migPath), "File SQL migration Phase 2 wajib ada");
  assert.ok(fs.existsSync(rbPath), "File SQL rollback plan Phase 2 wajib ada");

  const sql = fs.readFileSync(migPath, "utf-8");
  const sqlNoComments = sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n");

  assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS public.jamaah_import_batches"));
  assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS public.jamaah_import_batch_items"));
  assert.ok(sql.includes("jamaah-import-files"));
  assert.ok(sql.includes("ENABLE ROW LEVEL SECURITY"));
  assert.ok(!/\bDROP\s+TABLE\b/i.test(sqlNoComments));
  assert.ok(!/\bALTER\s+TABLE\s+public\.generus\b/i.test(sqlNoComments), "Tidak boleh mengubah tabel public.generus");
});

test("2. Keamanan File: validasi ekstensi, MIME type, ukuran, dan magic bytes (PDF/XLSX/JPG/PNG/WebP)", () => {
  const badExt = validateImportFileSecurity({
    fileName: "malware.exe",
    mimeType: "application/x-msdownload",
    sizeBytes: 1024,
  });
  assert.strictEqual(badExt.valid, false);

  const tooBig = validateImportFileSecurity({
    fileName: "data.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    sizeBytes: 25 * 1024 * 1024,
  });
  assert.strictEqual(tooBig.valid, false);

  const spoofedPdf = validateImportFileSecurity({
    fileName: "palsu.pdf",
    mimeType: "application/pdf",
    sizeBytes: 500,
    headerBytes: new Uint8Array([0x4d, 0x5a, 0x90, 0x00]), // MZ executable header
  });
  assert.strictEqual(spoofedPdf.valid, false);

  const validJpg = validateImportFileSecurity({
    fileName: "foto_daftar.jpg",
    mimeType: "image/jpeg",
    sizeBytes: 50000,
    headerBytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
  });
  assert.strictEqual(validJpg.valid, true);
  assert.strictEqual(validJpg.fileType, "IMAGE");

  const validPng = validateImportFileSecurity({
    fileName: "scan.png",
    mimeType: "image/png",
    sizeBytes: 50000,
    headerBytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
  });
  assert.strictEqual(validPng.valid, true);
  assert.strictEqual(validPng.fileType, "IMAGE");
});

test("3. Excel Multi-Worksheet, Baris Kosong, Tanggal Excel & Nomor HP Non-Ilmiah", async () => {
  const wb = XLSX.utils.book_new();
  const sheet1 = XLSX.utils.aoa_to_sheet([
    ["DATA JAMA'AH DESA SELATAN"], // banner row above header
    ["Full Name", "JK", "DOB", "Desa", "Grup", "Sekolah", "Kelas", "No HP", "Alamat"],
    ["Zaidan Alfarizi", "L", "2013-04-12", "Desa Selatan", "Kelompok Karas", "SDN 1 Karas", "6A", "081234567890", "Karas RT 01"],
    ["", "", "", "", "", "", "", "", ""], // empty row must be skipped
    ["Aisyah Rahma", "P", "15 Agustus 2010", "Selatan", "Patihan", "SMPN 2", "9B", "085712345678", "Patihan"],
  ]);
  const sheet2 = XLSX.utils.aoa_to_sheet([
    ["Nama Lengkap", "Jenis Kelamin", "Tanggal Lahir", "Kelompok"],
    ["Fathan Maulana", "Laki-laki", "25/12/2008", "Kelompok Malang"],
  ]);

  XLSX.utils.book_append_sheet(wb, sheet1, "Sheet Utama");
  XLSX.utils.book_append_sheet(wb, sheet2, "Sheet Tambahan");
  const buf = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));

  const extracted = await extractExcelOrCsvBuffer(buf, "multi_sheet.xlsx", "EXCEL");
  assert.strictEqual(extracted.sheets.length, 2, "Harus membaca semua worksheet (2 sheet)");
  assert.strictEqual(extracted.sheets[0].name, "Sheet Utama");
  assert.strictEqual(extracted.sheets[1].name, "Sheet Tambahan");
  assert.strictEqual(extracted.sheets[0].rawRows.length, 4, "Baris kosong harus diabaikan");

  // Smart column mapping handles banner row + synonyms
  const mapRes = autoMapColumns(extracted.sheets[0].rawRows);
  assert.strictEqual(mapRes.headerRowIndex, 1);
  assert.strictEqual(mapRes.mapping.namaLengkap, 0);
  assert.strictEqual(mapRes.mapping.jenisKelamin, 1);
  assert.strictEqual(mapRes.mapping.tanggalLahir, 2);
  assert.strictEqual(mapRes.mapping.desaInternal, 3);
  assert.strictEqual(mapRes.mapping.kelompok, 4);
  assert.strictEqual(mapRes.mapping.whatsappOrangTua, 7);
  assert.strictEqual(mapRes.missingRequiredFields.length, 0);

  // Verify phone preservation (no scientific notation) and date parsing
  assert.strictEqual(extracted.sheets[0].rawRows[2][7], "081234567890");
  assert.strictEqual(parseFlexibleDateToIso("15 Agustus 2010", "2026-11-30").iso, "2010-08-15");
  assert.strictEqual(parseFlexibleDateToIso("25/12/2008", "2026-11-30").iso, "2008-12-25");
  assert.strictEqual(parseFlexibleDateToIso(41136, "2026-11-30").iso, "2012-08-15"); // Excel serial date
  assert.strictEqual(parseFlexibleDateToIso("2099-01-01", "2026-11-30").valid, false); // Future date rejected
  assert.strictEqual(parseFlexibleDateToIso("2015-02-30", "2026-11-30").valid, false); // Invalid calendar date rejected

  assert.strictEqual(normalizePhoneValue("8.12345E+10").valid, false);
  assert.strictEqual(normalizePhoneValue("+6281234567890").value, "081234567890");
  assert.strictEqual(normalizeGenderValue("LK"), "Laki-laki");
  assert.strictEqual(normalizeGenderValue("P"), "Perempuan");
  assert.strictEqual(normalizeGenderValue("Tidak Diketahui"), "");
});

test("4. PDF Digital Multi-Halaman & PDF Rusak: ekstraksi tabel + nomor halaman + deduplikasi header", async () => {
  const doc = new jsPDF({ orientation: "landscape" });
  autoTable(doc, {
    head: [["Nama Lengkap", "JK", "Tanggal Lahir", "Kelompok", "No HP"]],
    body: [
      ["Rafi Akbar", "Laki-laki", "2014-03-10", "Kelompok Karas", "081111222333"],
      ["Nabila Putri", "Perempuan", "2011-07-22", "Kelompok Patihan", "082222333444"],
    ],
  });
  doc.addPage();
  autoTable(doc, {
    head: [["Nama Lengkap", "JK", "Tanggal Lahir", "Kelompok", "No HP"]],
    body: [
      ["Surya Pratama", "Laki-laki", "2007-11-05", "Kelompok Malang", "083333444555"],
    ],
  });

  const pdfArrayBuffer = doc.output("arraybuffer");
  const pdfBytes = new Uint8Array(pdfArrayBuffer);

  const res = await extractPdfBuffer(pdfBytes, "daftar_multi_hal.pdf");
  assert.strictEqual(res.fileType, "PDF");
  assert.strictEqual(res.pageCount, 2);
  assert.strictEqual(res.digitalPages, 2);
  assert.ok(res.sheets[0].rawRows.length >= 4, "Header + 3 baris data dari 2 halaman harus terekstrak");
  assert.strictEqual(res.sheets[0].pageSourceMap?.[1], "Halaman 1");
  assert.strictEqual(res.sheets[0].pageSourceMap?.[3], "Halaman 2");

  const mapRes = autoMapColumns(res.sheets[0].rawRows);
  assert.strictEqual(mapRes.missingRequiredFields.length, 0);

  // Corrupted PDF must throw cleanly
  await assert.rejects(
    () => extractPdfBuffer(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]), "rusak.pdf"),
    /rusak|tidak valid|tidak dapat dibaca/i
  );
});

test("5. Rekonstruksi Tabel & Key-Value OCR (untuk PDF Scan & Gambar)", () => {
  // Simulate OCR word bounding boxes representing a 2-row table
  const ocrTokens = [
    { text: "Nama", x0: 10, x1: 50, y: 20, height: 12 },
    { text: "Lengkap", x0: 55, x1: 110, y: 20, height: 12 },
    { text: "JK", x0: 200, x1: 220, y: 20, height: 12 },
    { text: "Kelompok", x0: 300, x1: 370, y: 20, height: 12 },
    { text: "Bagus", x0: 10, x1: 50, y: 50, height: 12 },
    { text: "Santoso", x0: 55, x1: 110, y: 50, height: 12 },
    { text: "L", x0: 200, x1: 215, y: 50, height: 12 },
    { text: "Karas", x0: 300, x1: 345, y: 50, height: 12 },
  ];
  const grid = reconstructTableFromTokens(ocrTokens);
  assert.strictEqual(grid.length, 2);
  assert.strictEqual(grid[0][0], "Nama Lengkap");
  assert.strictEqual(grid[1][0], "Bagus Santoso");
  assert.strictEqual(grid[1][2], "Karas");

  // Key-value OCR list reconstruction
  const kv = parseKeyValueLinesToTable([
    "Nama Lengkap: Hasan Basri",
    "Jenis Kelamin: Laki-laki",
    "Tanggal Lahir: 10-05-2012",
    "Kelompok: Kelompok Karas",
  ]);
  assert.strictEqual(kv.length, 2);
  assert.strictEqual(kv[1][0], "Hasan Basri");
});

test("6. Validasi Menyeluruh, Deteksi Duplikat Multi-Indikator, Eksekusi Impor, Idempotensi & RBAC", () => {
  resetJamaahStoreToSeed();
  const superAdmin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");
  const adminDesaSelatan = resolveJamaahActor("desaselatan1", "Admin Desa", "Desa Selatan");
  const viewer = resolveJamaahActor("viewer", "Viewer", "Semua");

  // Seed an existing record to test duplicate detection
  const existing = createJamaahRecord(superAdmin, {
    namaLengkap: "Bintang Pamungkas",
    nisInternal: "NIS-DUP-001",
    kelompokId: "klp-1",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2014-05-10",
    whatsappOrangTua: "081299998888",
  });

  const store = getJamaahStore();
  const headers = ["Nama Lengkap", "JK", "Tanggal Lahir", "Desa Internal", "Kelompok", "Nama Sekolah", "Kelas", "No HP"];
  const mapped = autoMapColumns([headers]).mapping;

  const rawRows: RawExtractedRow[] = [
    // 1. Valid new row
    { rowIndex: 2, cells: ["Rizki Hidayat", "L", "2013-06-15", "Desa Selatan", "Kelompok Karas", "SDN 1", "6", "081200001111"] },
    // 2. Strong duplicate (exact name + same DOB + same gender)
    { rowIndex: 3, cells: ["Bintang Pamungkas", "Laki-laki", "2014-05-10", "Desa Selatan", "Kelompok Karas", "", "", "081299998888"] },
    // 3. Possible duplicate (fuzzy name + same DOB, different spelling)
    { rowIndex: 4, cells: ["Bintang Pamungkas Jr", "Laki-laki", "2014-05-10", "Desa Selatan", "Kelompok Karas", "", "", "081299998888"] },
    // 4. Same name ONLY with completely different DOB/gender/phone -> NOT flagged as duplicate!
    { rowIndex: 5, cells: ["Bintang Pamungkas", "Perempuan", "2002-01-01", "Desa Selatan", "Kelompok Patihan", "", "", "089988776655"] },
    // 5. Invalid: Unknown kelompok (must NEVER auto-create!)
    { rowIndex: 6, cells: ["Orang Asing", "L", "2012-01-01", "Desa Selatan", "Kelompok Fiktif Baru", "", "", ""] },
    // 6. Invalid: Mismatched Desa & Kelompok
    { rowIndex: 7, cells: ["Salah Desa", "P", "2012-01-01", "Desa Utara", "Kelompok Karas", "", "", ""] },
    // 7. Invalid: Cross-village unauthorized for Admin Desa Selatan
    { rowIndex: 8, cells: ["Luar Wilayah", "L", "2012-01-01", "Desa Tengah", "Kelompok Candi", "", "", ""] },
  ];

  const { rows, summary } = buildAndValidateImportRows({
    rawRows,
    mapping: mapped,
    actor: adminDesaSelatan,
    desas: store.desas,
    kelompoks: store.kelompoks,
    existingJamaah: store.jamaah,
  });

  assert.strictEqual(rows[0].isValid, true);
  assert.strictEqual(rows[0].duplicateClass, "NEW");
  assert.strictEqual(rows[0].kategoriUsiaPreview, "Pra Remaja");

  assert.strictEqual(rows[1].duplicateClass, "STRONG");
  assert.strictEqual(rows[1].duplicateAction, "SKIP", "Duplikat kuat default SKIP agar tidak menimpa data lama");
  assert.strictEqual(rows[1].duplicateMatch?.existingId, existing.id);

  assert.strictEqual(rows[2].duplicateClass, "POSSIBLE");
  assert.strictEqual(rows[3].duplicateClass, "NEW", "Kesamaan nama saja tanpa indikator lain tidak boleh dianggap duplikat");

  assert.strictEqual(rows[4].isValid, false);
  assert.ok(rows[4].errors.some((e) => e.includes("tidak terdaftar")));

  assert.strictEqual(rows[5].isValid, false);
  assert.ok(rows[5].errors.some((e) => e.includes("Relasi wilayah tidak cocok")));

  assert.strictEqual(rows[6].isValid, false);
  assert.ok(rows[6].errors.some((e) => e.includes("Akses ditolak")));

  assert.strictEqual(summary.invalidCount, 3);

  // Viewer cannot import
  assert.throws(
    () =>
      executeJamaahBulkImport(viewer, {
        idempotencyKey: "imp-viewer-deny",
        fileName: "test.xlsx",
        fileType: "EXCEL",
        fileSizeBytes: 1000,
        totalRowsRead: 1,
        rows: [
          {
            rowIndex: 2,
            namaLengkap: "Test",
            jenisKelamin: "Laki-laki",
            tanggalLahir: "2014-01-01",
            kelompokId: "klp-1",
          },
        ],
      }),
    /DENY/
  );

  // Execute bulk import with valid + skipped + invalid row (partial/verified result)
  const idempKey = "imp-test-batch-001";
  const exec1 = executeJamaahBulkImport(adminDesaSelatan, {
    idempotencyKey: idempKey,
    fileName: "data_selatan.xlsx",
    fileType: "EXCEL",
    fileSizeBytes: 2048,
    totalRowsRead: 3,
    rows: [
      {
        rowIndex: 2,
        included: true,
        duplicateClass: "NEW",
        duplicateAction: "IMPORT_AS_NEW",
        namaLengkap: "Rizki Hidayat",
        jenisKelamin: "Laki-laki",
        tanggalLahir: "2013-06-15",
        desaId: "desa-selatan",
        kelompokId: "klp-1",
        namaSekolah: "SDN 1",
        pendidikan: "SD",
        kelas: "6",
        whatsappOrangTua: "081200001111",
      },
      {
        rowIndex: 3,
        included: true,
        duplicateClass: "STRONG",
        duplicateAction: "SKIP",
        targetExistingId: existing.id,
        namaLengkap: "Bintang Pamungkas",
        jenisKelamin: "Laki-laki",
        tanggalLahir: "2014-05-10",
        kelompokId: "klp-1",
      },
      {
        rowIndex: 8,
        included: true,
        duplicateClass: "NEW",
        duplicateAction: "IMPORT_AS_NEW",
        namaLengkap: "Luar Wilayah",
        jenisKelamin: "Laki-laki",
        tanggalLahir: "2012-01-01",
        kelompokId: "klp-8", // Desa Tengah -> must be rejected by server RBAC!
      },
    ],
  });

  assert.strictEqual(exec1.isDuplicateRetry, false);
  assert.strictEqual(exec1.batch.insertedCount, 1);
  assert.strictEqual(exec1.batch.skippedCount, 1);
  assert.strictEqual(exec1.batch.failedCount, 1);
  assert.strictEqual(exec1.batch.status, "BERHASIL_SEBAGIAN");

  // Idempotency retry check: repeating same key MUST NOT create duplicate records
  const countBeforeRetry = getScopedJamaah(superAdmin).length;
  const exec2 = executeJamaahBulkImport(adminDesaSelatan, {
    idempotencyKey: idempKey,
    fileName: "data_selatan.xlsx",
    fileType: "EXCEL",
    fileSizeBytes: 2048,
    totalRowsRead: 3,
    rows: [
      {
        rowIndex: 2,
        included: true,
        duplicateClass: "NEW",
        duplicateAction: "IMPORT_AS_NEW",
        namaLengkap: "Rizki Hidayat",
        jenisKelamin: "Laki-laki",
        tanggalLahir: "2013-06-15",
        kelompokId: "klp-1",
      },
    ],
  });
  assert.strictEqual(exec2.isDuplicateRetry, true);
  assert.strictEqual(getScopedJamaah(superAdmin).length, countBeforeRetry);

  // History is recorded
  const history = getScopedImportBatches(adminDesaSelatan);
  assert.strictEqual(history.length, 1);
  assert.strictEqual(history[0].id, exec1.batch.id);
});
