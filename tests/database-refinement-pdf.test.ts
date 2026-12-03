import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import {
  createDefaultFilterState,
  createJamaahRecord,
  filterJamaahByCriteria,
  getJamaahStore,
  resetJamaahStoreToSeed,
  resolveJamaahActor,
  updateJamaahBiodata,
} from "../src/lib/jamaah/jamaahService";
import { getMissingBiodataFields } from "../src/lib/jamaah/dataQualityEngine";
import {
  formatDesaDisplayName,
  formatGenderShortLabel,
  formatKelompokDisplayName,
} from "../src/lib/jamaah/displayFormat";
import {
  buildAdminReportDataset,
  generateReportPDFUint8,
  REPORT_COLUMN_CATALOG,
} from "../src/lib/jamaah/reportingEngine";

function extractPdfAsciiText(pdfBytes: Uint8Array): string {
  const latin1 = Buffer.from(pdfBytes).toString("latin1");
  const chunks: string[] = [latin1];
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRegex.exec(latin1)) !== null) {
    try {
      const inflated = zlib.inflateSync(Buffer.from(match[1], "latin1")).toString("latin1");
      chunks.push(inflated);
    } catch {
      // ignore non-flate streams
    }
  }
  return chunks.join("\n");
}

test("1 & 2 & 9. Tambah Generus tanpa alamat, edit tanpa hapus alamat lama, dan SiswaPanel tanpa field alamat", () => {
  const store = resetJamaahStoreToSeed();
  const superAdmin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");
  const targetKlp = store.kelompoks[0];
  assert.ok(targetKlp);

  // 1. Tambah data baru tanpa alamat
  const created = createJamaahRecord(superAdmin, {
    namaLengkap: "Muhammad Nabil Tanpa Alamat",
    nisInternal: "NIS-20269901",
    kelompokId: targetKlp.id,
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2014-03-15",
    namaOrangTua: "Bapak Budi",
    whatsappOrangTua: "081234567891",
  });
  assert.equal(created.alamat, "");

  // Alamat tidak lagi dianggap field wajib oleh Data Quality
  const missing = getMissingBiodataFields(created);
  assert.ok(!missing.includes("Alamat"), "Alamat tidak boleh masuk field wajib yang kosong");

  // 2 & 9. Data lama dengan alamat tetap utuh saat biodata lain di-edit (updates tanpa alamat)
  const withLegacyAlamat = createJamaahRecord(superAdmin, {
    namaLengkap: "Siti Aminah Data Lama",
    nisInternal: "NIS-20269902",
    kelompokId: targetKlp.id,
    jenisKelamin: "Perempuan",
    tanggalLahir: "2013-07-20",
    alamat: "Jl. Masjid Al-Hidayah No. 42 Magetan",
    namaOrangTua: "Ibu Halimah",
    whatsappOrangTua: "081298765432",
  });
  const afterEdit = updateJamaahBiodata(superAdmin, withLegacyAlamat.id, {
    namaSekolah: "SMPN 1 Magetan",
    kelas: "7A",
  });
  assert.equal(afterEdit.alamat, "Jl. Masjid Al-Hidayah No. 42 Magetan");
  assert.equal(afterEdit.namaSekolah, "SMPN 1 Magetan");

  // Pastikan formulir tambah/edit di SiswaPanel.tsx tidak lagi memiliki input alamat
  const siswaSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/SiswaPanel.tsx"), "utf8");
  assert.ok(!siswaSrc.includes('id="form-alamat"'));
  assert.ok(!siswaSrc.includes("formAlamat"));
});

test("3 & 4 & 8. Penyederhanaan tampilan Desa/Kelompok, pencarian/filter, dan konversi L/P non-destruktif", () => {
  assert.equal(formatDesaDisplayName("Desa Selatan"), "Selatan");
  assert.equal(formatDesaDisplayName("Desa Tengah"), "Tengah");
  assert.equal(formatDesaDisplayName("Desa Utara"), "Utara");
  assert.equal(formatDesaDisplayName("Desa Timur"), "Timur");

  assert.equal(formatKelompokDisplayName("Kelompok Karas"), "Karas");
  assert.equal(formatKelompokDisplayName("Kelompok Soco"), "Soco");
  assert.equal(formatKelompokDisplayName("Kelompok Setren"), "Setren");

  assert.equal(formatGenderShortLabel("Laki-laki"), "L");
  assert.equal(formatGenderShortLabel("Perempuan"), "P");

  const store = resetJamaahStoreToSeed();
  const superAdmin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");

  // Pastikan nilai database asli di store tetap utuh
  assert.ok(store.desas.some((d) => d.nama === "Desa Selatan"));
  assert.ok(store.kelompoks.some((k) => k.namaKelompok === "Kelompok Karas"));

  // Pencarian dengan kata sederhana "Selatan" & "Karas" tetap menemukan record
  const filterByDesaName = createDefaultFilterState();
  filterByDesaName.searchQuery = "Selatan";
  const foundSelatan = filterJamaahByCriteria(superAdmin, filterByDesaName);
  assert.ok(foundSelatan.length > 0);
  assert.ok(foundSelatan.every((j) => formatDesaDisplayName(j.namaDesa) === "Selatan"));

  const filterByKlpName = createDefaultFilterState();
  filterByKlpName.searchQuery = "Karas";
  const foundKaras = filterJamaahByCriteria(superAdmin, filterByKlpName);
  assert.ok(foundKaras.length > 0);
  assert.ok(foundKaras.every((j) => formatKelompokDisplayName(j.namaKelompok) === "Karas"));
});

test("5, 6, 7, 8, 9 & 10. Urutan kolom PDF (15 kolom), konversi L/P, nama panjang, dataset sedikit vs banyak, dan RBAC semua role", () => {
  const store = resetJamaahStoreToSeed();
  const superAdmin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");
  const klpKaras = store.kelompoks.find((k) => k.namaKelompok === "Kelompok Karas") || store.kelompoks[0];

  // Tambahkan data dengan nama sangat panjang & alamat lama untuk uji wrapping + keutuhan data
  createJamaahRecord(superAdmin, {
    namaLengkap: "Muhammad Abdurrahman Al-Faruq Ramadhan Putra Magetan",
    nisInternal: "NIS-20269955",
    kelompokId: klpKaras.id,
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2012-11-05",
    alamat: "Dusun Krajan RT 04 RW 02 Magetan Timur",
    namaOrangTua: "Ahmad Kusuma Wijaya",
    whatsappOrangTua: "081333444555",
    namaSekolah: "MTsN 1 Magetan",
    kelas: "8B",
  });

  // 1. Cek urutan kolom tepat 15 kolom (No + 14 kolom DAFTAR_INDUK)
  const expectedLabels = [
    "NIS Internal",
    "Nama Lengkap",
    "Jenis Kelamin (L/P)",
    "Tanggal Lahir",
    "Usia",
    "Kategori Usia",
    "Desa Internal",
    "Kelompok",
    "Nama Sekolah",
    "Kelas",
    "Status",
    "Nama Orang Tua",
    "WhatsApp Wali",
    "Alamat",
  ];
  assert.deepEqual(
    REPORT_COLUMN_CATALOG.DAFTAR_INDUK.map((c) => c.label),
    expectedLabels
  );

  // 2. Uji Export PDF data sedikit
  const smallFilter = createDefaultFilterState();
  smallFilter.searchQuery = "Al-Faruq";
  const dsSmall = buildAdminReportDataset(superAdmin, "DAFTAR_INDUK", smallFilter);
  assert.equal(dsSmall.rows.length, 1);
  assert.equal(dsSmall.rows[0].namaDesa, "Selatan");
  assert.equal(dsSmall.rows[0].namaKelompok, "Karas");
  assert.equal(dsSmall.rows[0].alamat, "Dusun Krajan RT 04 RW 02 Magetan Timur");

  const smallPdfBytes = generateReportPDFUint8(dsSmall);
  const pdfHeader = Buffer.from(smallPdfBytes.slice(0, 5)).toString("ascii");
  assert.equal(pdfHeader, "%PDF-");

  const smallPdfText = extractPdfAsciiText(smallPdfBytes);
  assert.ok(
    smallPdfText.includes("(Jenis)") &&
      smallPdfText.includes("(Kelamin)") &&
      smallPdfText.includes("(\\(L/P\\))"),
    "PDF wajib memuat header Jenis Kelamin (L/P)"
  );
  assert.ok(smallPdfText.includes("(L)"), "Jenis kelamin Laki-laki di PDF wajib diformat menjadi L");
  assert.ok(!smallPdfText.includes("(Laki-laki)"), "Nilai mentah Laki-laki tidak boleh muncul di sel PDF");
  assert.ok(smallPdfText.includes("(Selatan)"), "Nama desa di PDF wajib tampil Selatan");
  assert.ok(smallPdfText.includes("(Karas)"), "Nama kelompok di PDF wajib tampil Karas");
  assert.ok(smallPdfText.includes("Krajan"), "Data alamat lama wajib tetap tampil di PDF");
  assert.ok(!smallPdfText.includes("Desa Selatan"), "Awalan 'Desa ' harus dihilangkan di PDF");
  assert.ok(!smallPdfText.includes("Kelompok Karas"), "Awalan 'Kelompok ' harus dihilangkan di PDF");

  // Verifikasi DB internal record masih menyimpan "Laki-laki" asli
  const storedRaw = getJamaahStore().jamaah.find((j) => j.nisInternal === "NIS-20269955");
  assert.equal(storedRaw?.jenisKelamin, "Laki-laki");

  // 3. Uji Export PDF data banyak (950 baris)
  for (let i = 0; i < 940; i++) {
    store.jamaah.push({
      id: `g-pdf-scale-${i}`,
      nisInternal: `NIS-2026${String(1000 + i)}`,
      kelompokId: klpKaras.id,
      namaLengkap: `Generus Skala PDF Panjang Ke-${i} Bin Fulan`,
      jenisKelamin: i % 2 === 0 ? "Laki-laki" : "Perempuan",
      tanggalLahir: "2013-02-14",
      alamat: i % 3 === 0 ? `Alamat Lama No ${i}` : "",
      namaOrangTua: `Wali ${i}`,
      whatsappOrangTua: `0812000${String(1000 + i)}`,
      namaSekolah: "SMPN 1",
      kelas: "7A",
      statusJamaah: "Aktif",
      catatan: "",
      isMerged: false,
      mergedIntoId: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  }
  const dsLarge = buildAdminReportDataset(superAdmin, "DAFTAR_INDUK", createDefaultFilterState());
  assert.ok(dsLarge.rows.length >= 940);
  const largePdfBytes = generateReportPDFUint8(dsLarge);
  assert.equal(Buffer.from(largePdfBytes.slice(0, 5)).toString("ascii"), "%PDF-");
  assert.ok(largePdfBytes.byteLength > 10_000);

  // 4. Uji Hak Akses semua role pada dataset & PDF
  const roles = [
    resolveJamaahActor("admindesa", "Admin Desa", "Desa Selatan"),
    resolveJamaahActor("adminkaras", "Admin Kelompok", "Kelompok Karas"),
    resolveJamaahActor("admindaerah", "Admin Daerah", "Daerah Magetan Timur"),
    resolveJamaahActor("viewer", "Viewer", "Semua"),
  ];
  for (const rActor of roles) {
    const dsRole = buildAdminReportDataset(rActor, "DAFTAR_INDUK", createDefaultFilterState());
    assert.ok(dsRole.rows.length > 0);
    if (rActor.role === "Viewer") {
      assert.ok(!dsRole.columns.some((c) => c.key === "alamat" || c.key === "whatsappOrangTua"));
    }
    const rolePdf = generateReportPDFUint8(dsRole);
    assert.equal(Buffer.from(rolePdf.slice(0, 5)).toString("ascii"), "%PDF-");
  }
});
