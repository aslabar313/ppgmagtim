import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import {
  createDefaultFilterState,
  createJamaahRecord,
  deleteJamaahRecord,
  filterJamaahByCriteria,
  getJamaahStore,
  getScopedDesas,
  getScopedKelompoks,
  mergeRemoteJamaahStore,
  resetJamaahStoreToSeed,
  resolveJamaahActor,
  updateJamaahBiodata,
} from "../src/lib/jamaah/jamaahService";
import { getMissingBiodataFields } from "../src/lib/jamaah/dataQualityEngine";
import {
  formatDateDDMMYYYY,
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

  // Tambah data baru tanpa alamat
  const created = createJamaahRecord(superAdmin, {
    namaLengkap: "Muhammad Nabil Tanpa Alamat",
    nisInternal: "NIS-20269901",
    kelompokId: targetKlp.id,
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2014-03-05",
    namaOrangTua: "Bapak Budi",
    whatsappOrangTua: "081234567891",
  });
  assert.equal(created.alamat, "");
  assert.equal(created.tanggalLahir, "2014-03-05");

  // Alamat tidak lagi dianggap field wajib oleh Data Quality
  const missing = getMissingBiodataFields(created);
  assert.ok(!missing.includes("Alamat"), "Alamat tidak boleh masuk field wajib yang kosong");

  // Data lama dengan alamat tetap utuh saat biodata lain di-edit (updates tanpa alamat)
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
  assert.ok(siswaSrc.includes("handleConfirmDelete"));
  assert.ok(siswaSrc.includes("Konfirmasi Hapus Data Generus"));
});

test("3, 4, 7 & 8. Format DD-MM-YYYY anti-timezone shift, tampilan Desa/Kelompok, urutan wilayah, dan konversi L/P", () => {
  // Format tanggal lahir DD-MM-YYYY persis sesuai acceptance criteria tanpa geser hari
  assert.equal(formatDateDDMMYYYY("2012-08-17"), "17-08-2012");
  assert.equal(formatDateDDMMYYYY("2014-03-05"), "05-03-2014");
  assert.equal(formatDateDDMMYYYY("2010-12-09"), "09-12-2010");
  assert.equal(formatDateDDMMYYYY("2015-01-01T23:59:59Z"), "01-01-2015");
  assert.equal(formatDateDDMMYYYY(""), "-");

  assert.equal(formatDesaDisplayName("Desa Selatan"), "Selatan");
  assert.equal(formatDesaDisplayName("Desa Tengah"), "Tengah");
  assert.equal(formatDesaDisplayName("Desa Utara"), "Utara");
  assert.equal(formatDesaDisplayName("Desa Timur"), "Timur");

  assert.equal(formatKelompokDisplayName("Kelompok Karas"), "Karas");
  assert.equal(formatKelompokDisplayName("Kelompok Blaran 1"), "Blaran 1");
  assert.equal(formatKelompokDisplayName("Kelompok Soco"), "Soco");
  assert.equal(formatKelompokDisplayName("Kelompok Setren"), "Setren");

  assert.equal(formatGenderShortLabel("Laki-laki"), "L");
  assert.equal(formatGenderShortLabel("Perempuan"), "P");

  const store = resetJamaahStoreToSeed();
  const superAdmin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");

  // Urutan Desa sesuai konfigurasi: Selatan -> Tengah -> Utara -> Timur
  const orderedDesas = getScopedDesas(superAdmin, true);
  assert.deepEqual(
    orderedDesas.map((d) => formatDesaDisplayName(d.nama)),
    ["Selatan", "Tengah", "Utara", "Timur"]
  );

  // Urutan Kelompok berlanjut secara global (1..30) tanpa mengubah primary key klp-1..klp-30
  const orderedKlp = getScopedKelompoks(superAdmin, true);
  assert.equal(orderedKlp.length, 30);
  assert.equal(orderedKlp[0].id, "klp-1");
  assert.equal(orderedKlp[7].desaId, "desa-tengah");
  assert.equal(orderedKlp[13].desaId, "desa-utara");
  assert.equal(orderedKlp[23].desaId, "desa-timur");
  assert.equal(orderedKlp[29].id, "klp-30");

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

test("5, 6, 7, 8, 9 & 10 (PDF). Kolom Alamat dihapus dari PDF, tanggal DD-MM-YYYY, konversi L/P, nama panjang, dataset sedikit vs banyak, & RBAC", () => {
  const store = resetJamaahStoreToSeed();
  const superAdmin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");
  const klpKaras = store.kelompoks.find((k) => k.namaKelompok === "Kelompok Karas") || store.kelompoks[0];

  // Tambahkan data dengan tanggal 2012-08-17, nama sangat panjang, & alamat lama di DB
  const created = createJamaahRecord(superAdmin, {
    namaLengkap: "Muhammad Abdurrahman Al-Faruq Ramadhan Putra Magetan",
    nisInternal: "NIS-20269955",
    kelompokId: klpKaras.id,
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2012-08-17",
    alamat: "Dusun Krajan Unik 9981 RT 04 RW 02 Magetan Timur",
    namaOrangTua: "Ahmad Kusuma Wijaya",
    whatsappOrangTua: "081333444555",
    namaSekolah: "MTsN 1 Magetan",
    kelas: "8B",
  });

  // Kolom Alamat tidak lagi ada pada katalog PDF DAFTAR_INDUK & BIODATA_INDIVIDU
  assert.ok(!REPORT_COLUMN_CATALOG.DAFTAR_INDUK.some((c) => c.key === "alamat"));
  assert.ok(!REPORT_COLUMN_CATALOG.BIODATA_INDIVIDU.some((c) => c.key === "alamat"));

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
  ];
  assert.deepEqual(
    REPORT_COLUMN_CATALOG.DAFTAR_INDUK.map((c) => c.label),
    expectedLabels
  );

  // Uji Export PDF data sedikit
  const smallFilter = createDefaultFilterState();
  smallFilter.searchQuery = "Al-Faruq";
  const dsSmall = buildAdminReportDataset(superAdmin, "DAFTAR_INDUK", smallFilter);
  assert.equal(dsSmall.rows.length, 1);
  assert.equal(dsSmall.rows[0].namaDesa, "Selatan");
  assert.equal(dsSmall.rows[0].namaKelompok, "Karas");
  assert.equal(dsSmall.rows[0].tanggalLahir, "17-08-2012");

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
  assert.ok(smallPdfText.includes("(17-08-2012)"), "PDF wajib menampilkan tanggal lahir DD-MM-YYYY");
  assert.ok(!smallPdfText.includes("2012-08-17"), "PDF tidak boleh menampilkan format YYYY-MM-DD");
  assert.ok(smallPdfText.includes("(L)"), "Jenis kelamin Laki-laki di PDF wajib diformat menjadi L");
  assert.ok(!smallPdfText.includes("(Laki-laki)"), "Nilai mentah Laki-laki tidak boleh muncul di sel PDF");
  assert.ok(smallPdfText.includes("(Selatan)"), "Nama desa di PDF wajib tampil Selatan");
  assert.ok(smallPdfText.includes("(Karas)"), "Nama kelompok di PDF wajib tampil Karas");
  assert.ok(!smallPdfText.includes("Unik 9981"), "Kolom Alamat tidak boleh muncul pada output PDF");
  assert.ok(!smallPdfText.includes("(Alamat)"), "Header Alamat tidak boleh muncul pada output PDF");

  // Verifikasi DB internal record masih menyimpan nilai asli tanggalLahir, jenisKelamin & alamat lama
  const storedRaw = getJamaahStore().jamaah.find((j) => j.id === created.id);
  assert.equal(storedRaw?.jenisKelamin, "Laki-laki");
  assert.equal(storedRaw?.tanggalLahir, "2012-08-17");
  assert.equal(storedRaw?.alamat, "Dusun Krajan Unik 9981 RT 04 RW 02 Magetan Timur");

  // Uji Export PDF REKAPITULASI_JUMLAH: urutan desa sesuai config + kelompok urut global 1..30
  const dsRekap = buildAdminReportDataset(superAdmin, "REKAPITULASI_JUMLAH", createDefaultFilterState());
  assert.equal(dsRekap.rows.length, 30);
  assert.equal(dsRekap.rows[0].namaDesa, "Selatan");
  assert.equal(dsRekap.rows[0].namaKelompok, "Karas");
  assert.equal(dsRekap.rows[7].namaDesa, "Tengah");
  assert.equal(dsRekap.rows[13].namaDesa, "Utara");
  assert.equal(dsRekap.rows[23].namaDesa, "Timur");
  assert.equal(dsRekap.rows[29].namaKelompok, "Pencol");
  const rekapPdf = generateReportPDFUint8(dsRekap);
  assert.equal(Buffer.from(rekapPdf.slice(0, 5)).toString("ascii"), "%PDF-");

  // Uji Export PDF data banyak (950 baris)
  for (let i = 0; i < 940; i++) {
    store.jamaah.push({
      id: `g-pdf-scale-${i}`,
      nisInternal: `NIS-2026${String(1000 + i)}`,
      kelompokId: klpKaras.id,
      namaLengkap: `Generus Skala PDF Panjang Ke-${i} Bin Fulan`,
      jenisKelamin: i % 2 === 0 ? "Laki-laki" : "Perempuan",
      tanggalLahir: "2013-02-14",
      alamat: `Alamat Lama No ${i}`,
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

  // Uji Hak Akses semua role pada dataset & PDF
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
      assert.ok(!dsRole.columns.some((c) => c.key === "whatsappOrangTua"));
    }
    const rolePdf = generateReportPDFUint8(dsRole);
    assert.equal(Buffer.from(rolePdf.slice(0, 5)).toString("ascii"), "%PDF-");
  }
});

test("Fitur Hapus Generus: RBAC pembatasan akses, konfirmasi alasan wajib, soft delete, & anti-kebangkitan data template", () => {
  const store = resetJamaahStoreToSeed();
  const superAdmin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");
  const viewer = resolveJamaahActor("viewer1", "Viewer", "Semua");
  const adminKaras = resolveJamaahActor("adminkaras1", "Admin Kelompok", "Kelompok Karas");
  const adminSoco = resolveJamaahActor("adminsoco1", "Admin Kelompok", "Kelompok Soco");

  const klpKaras = store.kelompoks.find((k) => k.id === "klp-1")!;
  const rec = createJamaahRecord(superAdmin, {
    namaLengkap: "Calon Hapus Terverifikasi",
    nisInternal: "NIS-20268888",
    kelompokId: klpKaras.id,
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2014-05-10",
  });

  // Viewer & lintas kelompok ditolak
  assert.throws(() => deleteJamaahRecord(viewer, { generusId: rec.id, reason: "Coba hapus" }), /DENY/i);
  assert.throws(() => deleteJamaahRecord(adminSoco, { generusId: rec.id, reason: "Coba lintas" }), /DENY/i);
  // Alasan terlalu pendek ditolak
  assert.throws(() => deleteJamaahRecord(adminKaras, { generusId: rec.id, reason: "x" }), /minimal 3/i);

  // Admin Kelompok sesuai wilayah berhasil menghapus & mencatat mutasi DELETE
  const delRes = deleteJamaahRecord(adminKaras, {
    generusId: rec.id,
    reason: "Data duplikat saat pengujian",
  });
  assert.equal(delRes.deletedRecord.isDeleted, true);
  assert.equal(delRes.mutation.mutationType, "DELETE");
  assert.ok(!filterJamaahByCriteria(superAdmin, createDefaultFilterState()).some((j) => j.id === rec.id));

  // Sinkronisasi otoritatif dari server menghapus sisa system_seed & record yang tidak ada di remote
  const synced = mergeRemoteJamaahStore(
    {
      jamaah: getJamaahStore().jamaah.filter((j) => j.createdBy !== "system_seed"),
      updatedAt: new Date().toISOString(),
    },
    { authoritativeJamaah: true }
  );
  assert.ok(!synced.jamaah.some((j) => j.createdBy === "system_seed"));
});
