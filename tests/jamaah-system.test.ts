import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  calculateDynamicAge,
  getAgeCategoryFromAge,
  getAgeCategoryFromDob,
  resolvePeriodRange,
  validateDateOfBirth,
} from "../src/lib/jamaah/ageAndPeriod";
import {
  addDesaInternal,
  addKelompok,
  changeJamaahStatus,
  createDefaultFilterState,
  createJamaahRecord,
  deleteKelompokSafely,
  filterJamaahByCriteria,
  getJamaahMutationHistory,
  getJamaahStore,
  getScopedDesas,
  getScopedJamaah,
  getScopedKelompoks,
  getScopedNotifications,
  mergeRemoteJamaahStore,
  renameDesaInternal,
  resetJamaahStoreToSeed,
  resolveJamaahActor,
  setKelompokActiveStatus,
  transferJamaahGroup,
  updateJamaahBiodata,
  updateKelompokMaster,
} from "../src/lib/jamaah/jamaahService";
import {
  buildAttendanceDashboardMetrics,
  classifyJenisPengajian,
} from "../src/lib/jamaah/attendanceAnalytics";
import {
  dismissDuplicateCandidate,
  mergeDuplicateJamaah,
  runDataQualityScan,
} from "../src/lib/jamaah/dataQualityEngine";
import {
  buildAdminReportDataset,
  buildJamaahDashboardAnalytics,
  deleteArchiveBySuperadmin,
  generateNextArchiveId,
  generateReportCSVContent,
  generateReportPDFUint8,
  generateReportXLSXUint8,
  getScopedReportArchives,
  publishAndArchiveReport,
  saveCustomReportTemplate,
  verifyArchiveIntegrity,
} from "../src/lib/jamaah/reportingEngine";
import { getPresensi, getUserDetails, savePresensi } from "../src/lib/mockData";

test("1. SQL Migration Phase 1 & Rollback Plan tersedia dan bersifat additive", () => {
  const migPath = path.resolve(process.cwd(), "supabase/migrations/20261129_jamaah_database_system.sql");
  const rbPath = path.resolve(process.cwd(), "docs/jamaah_database_rollback.sql");
  assert.ok(fs.existsSync(migPath), "File SQL migration Phase 1 wajib ada");
  assert.ok(fs.existsSync(rbPath), "File SQL rollback plan wajib ada");

  const sql = fs.readFileSync(migPath, "utf-8");
  const sqlWithoutComments = sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS public.desa_internal"));
  assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS public.tpq_kelompok"));
  assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS public.generus"));
  assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS public.jamaah_mutation_history"));
  assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS public.report_archives"));
  assert.ok(sql.includes("next_report_archive_id"));
  assert.ok(!/\bDROP\s+TABLE\b/i.test(sqlWithoutComments), "Migration tidak boleh mengandung DROP TABLE");
  assert.ok(!/\bTRUNCATE\b/i.test(sqlWithoutComments), "Migration tidak boleh mengandung TRUNCATE");
});

test("2. Struktur Wilayah Dinamis: 4 Desa, 30 Kelompok resmi (Pandeyan, Sumberejo, Waruk, Panggung), CRUD & Proteksi Hapus", () => {
  resetJamaahStoreToSeed();
  const superAdmin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");
  const adminDesa = resolveJamaahActor("desaselatan1", "Admin Desa", "Desa Selatan");

  const desas = getScopedDesas(superAdmin, true);
  const kelompoks = getScopedKelompoks(superAdmin, true);
  assert.strictEqual(desas.length, 4, "Harus terdapat 4 desa internal awal");
  assert.strictEqual(kelompoks.length, 30, "Harus terdapat 30 kelompok awal");

  // Verifikasi ejaan yang dikonfirmasi user
  const names = kelompoks.map((k) => k.namaKelompok);
  assert.ok(names.includes("Kelompok Pandeyan"));
  assert.ok(names.includes("Kelompok Sumberejo"));
  assert.ok(names.includes("Kelompok Waruk"));
  assert.ok(names.includes("Kelompok Panggung"));

  // Non-superadmin dilarang menambah/mengubah wilayah
  assert.throws(() => addDesaInternal(adminDesa, { nama: "Desa Baru" }), /DENY/);

  // Tambah kelompok baru, ubah nama (ID tetap!), pindah desa, nonaktifkan & aktifkan lagi
  const added = addKelompok(superAdmin, { desaId: "desa-selatan", namaKelompok: "Karas Timur" });
  assert.strictEqual(added.namaKelompok, "Kelompok Karas Timur");
  const originalId = added.id;

  const renamed = updateKelompokMaster(superAdmin, originalId, {
    namaKelompok: "Kelompok Karas Baru",
    desaId: "desa-tengah",
    reason: "Penataan wilayah internal",
  });
  assert.strictEqual(renamed.id, originalId, "Perubahan nama TIDAK boleh mengubah ID kelompok");
  assert.strictEqual(renamed.desaId, "desa-tengah");

  const deactivated = setKelompokActiveStatus(superAdmin, originalId, false, "Arsip sementara");
  assert.strictEqual(deactivated.isActive, false);

  // Guard: kelompok yang masih punya jama'ah tidak boleh dihapus
  assert.throws(() => deleteKelompokSafely(superAdmin, "klp-1"), /DITOLAK/);

  // Reaktifkan & tambah desa
  setKelompokActiveStatus(superAdmin, originalId, true);
  const newDesa = addDesaInternal(superAdmin, { nama: "Barat Daya" });
  const renamedDesa = renameDesaInternal(superAdmin, newDesa.id, "Desa Barat Daya");
  assert.strictEqual(renamedDesa.id, newDesa.id);
});

test("3. Usia Dinamis (Memperhatikan Tanggal & Bulan Lahir) & 5 Kategori Usia Otomatis", () => {
  // Reference date: 2026-11-29
  // Lahir 2013-12-01 -> belum ulang tahun ke-13 pada 2026-11-29 => usia 12 => Caberawit
  assert.strictEqual(calculateDynamicAge("2013-12-01", "2026-11-29"), 12);
  assert.strictEqual(getAgeCategoryFromDob("2013-12-01", "2026-11-29"), "Caberawit");

  // Lahir 2013-11-29 -> tepat ulang tahun ke-13 => Pra Remaja
  assert.strictEqual(calculateDynamicAge("2013-11-29", "2026-11-29"), 13);
  assert.strictEqual(getAgeCategoryFromDob("2013-11-29", "2026-11-29"), "Pra Remaja");

  // 16-20 => Muda-mudi; 21-30 => Usia Nikah; >=31 => Jama'ah Dewasa
  assert.strictEqual(getAgeCategoryFromAge(16), "Muda-mudi");
  assert.strictEqual(getAgeCategoryFromAge(20), "Muda-mudi");
  assert.strictEqual(getAgeCategoryFromAge(21), "Usia Nikah");
  assert.strictEqual(getAgeCategoryFromAge(30), "Usia Nikah");
  assert.strictEqual(getAgeCategoryFromAge(31), "Jama'ah Dewasa");

  // Validasi tanggal lahir
  assert.strictEqual(validateDateOfBirth("2025-02-30", "2026-11-29").valid, false);
  assert.strictEqual(validateDateOfBirth("2027-01-01", "2026-11-29").valid, false);
  assert.strictEqual(validateDateOfBirth("2010-05-12", "2026-11-29").valid, true);
});

test("4. Administrasi Jama'ah: Pendidikan Opsional, 6 Status, Perpindahan Kelompok/Wilayah (ID Tetap) & Riwayat", () => {
  resetJamaahStoreToSeed();
  const superAdmin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");

  // Tambah tanpa sekolah/kelas (opsional)
  const j1 = createJamaahRecord(superAdmin, {
    namaLengkap: "Bima Sakti Putra",
    nisInternal: "NIS-TEST-901",
    kelompokId: "klp-1",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2008-05-10", // usia 18 => Muda-mudi
  });
  const fixedId = j1.id;
  assert.strictEqual(j1.kategoriUsia, "Muda-mudi");
  assert.strictEqual(j1.statusJamaah, "Aktif");

  // Update pendidikan opsional
  const jUpdated = updateJamaahBiodata(superAdmin, fixedId, {
    namaSekolah: "SMAN 1 Magetan",
    kelas: "XII IPA 1",
  });
  assert.strictEqual(jUpdated.namaSekolah, "SMAN 1 Magetan");
  assert.strictEqual(jUpdated.kelas, "XII IPA 1");

  // Pindah kelompok lintas desa internal (ID wajib tetap sama!)
  const transferred = transferJamaahGroup(superAdmin, {
    generusId: fixedId,
    targetKelompokId: "klp-8", // Desa Tengah - Kelompok Candi
    effectiveDate: "2026-11-20",
    reason: "Ikut domisili baru",
  });
  assert.strictEqual(transferred.id, fixedId, "ID jama'ah TIDAK BOLEH berubah saat pindah kelompok/wilayah");
  assert.strictEqual(transferred.kelompokId, "klp-8");
  assert.strictEqual(transferred.namaDesa, "Desa Tengah");

  // Ubah status ke Meninggal dunia / Keluar dari organisasi -> tidak dihitung sebagai aktif, tidak dihapus
  const deceased = changeJamaahStatus(superAdmin, {
    generusId: fixedId,
    newStatus: "Meninggal dunia",
    effectiveDate: "2026-11-25",
    reason: "Catatan uji status",
  });
  assert.strictEqual(deceased.statusJamaah, "Meninggal dunia");
  assert.strictEqual(deceased.isActiveCounted, false);

  const history = getJamaahMutationHistory(superAdmin, fixedId);
  assert.ok(history.some((h) => h.mutationType === "VILLAGE_TRANSFER" && h.previousKelompokId === "klp-1" && h.targetKelompokId === "klp-8"));
  assert.ok(history.some((h) => h.mutationType === "STATUS_CHANGE" && h.targetStatus === "Meninggal dunia"));
});

test("5. Periode Semester Kalender, Filter Kombinasi Konsisten (Layar == Export), 8 Output & Arsip RPT-YYYYMMDD-XXXX", async () => {
  resetJamaahStoreToSeed();
  const superAdmin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");

  const sem1 = resolvePeriodRange({ preset: "SEMESTER_1", year: 2026 });
  assert.strictEqual(sem1.startDate, "2026-01-01");
  assert.strictEqual(sem1.endDate, "2026-06-30");
  const sem2 = resolvePeriodRange({ preset: "SEMESTER_2", year: 2026 });
  assert.strictEqual(sem2.startDate, "2026-07-01");
  assert.strictEqual(sem2.endDate, "2026-12-31");

  // Filter kombinasi: Desa Selatan + Kelompok Karas + Laki-laki + Aktif
  const filter = createDefaultFilterState();
  filter.desaId = "desa-selatan";
  filter.kelompokId = "klp-1";
  filter.jenisKelamin = "Laki-laki";
  filter.statusJamaah = "Aktif";

  const tableMatches = filterJamaahByCriteria(superAdmin, filter);
  const reportDataset = buildAdminReportDataset(superAdmin, "DAFTAR_INDUK", filter);
  assert.strictEqual(reportDataset.rows.length, tableMatches.length, "Jumlah baris tabel & laporan ekspor wajib sama");

  // Uji semua 8 jenis laporan
  for (const rType of [
    "DAFTAR_INDUK",
    "DAFTAR_PER_KELOMPOK",
    "BIODATA_INDIVIDU",
    "DAFTAR_USIA",
    "DAFTAR_PENDIDIKAN",
    "REKAPITULASI_JUMLAH",
    "LAPORAN_PERUBAHAN",
    "DATA_BELUM_LENGKAP",
  ] as const) {
    const ds = buildAdminReportDataset(superAdmin, rType, createDefaultFilterState());
    assert.ok(ds.columns.length > 0);
  }

  // Template kustom & format PDF/XLSX/CSV + Arsip Permanen + Snapshot Immutability
  const tpl = saveCustomReportTemplate(superAdmin, {
    namaTemplate: "Template Ringkas Uji",
    jenisLaporan: "DAFTAR_INDUK",
    selectedColumns: ["namaLengkap", "jenisKelamin", "usia", "namaKelompok"],
  });
  const dsCustom = buildAdminReportDataset(superAdmin, "DAFTAR_INDUK", filter, tpl.id);
  assert.deepStrictEqual(
    dsCustom.columns.map((c) => c.key),
    ["namaLengkap", "jenisKelamin", "usia", "namaKelompok"]
  );

  const csvStr = generateReportCSVContent(dsCustom);
  assert.ok(csvStr.startsWith("\uFEFF"), "CSV wajib memiliki UTF-8 BOM");
  const xlsxBytes = generateReportXLSXUint8(dsCustom);
  assert.ok(xlsxBytes.byteLength > 100);
  const pdfBytes = generateReportPDFUint8(dsCustom);
  assert.ok(pdfBytes.byteLength > 200);

  const nextId = generateNextArchiveId();
  assert.match(nextId, /^RPT-\d{8}-\d{4}$/);

  const pub = await publishAndArchiveReport(superAdmin, {
    reportType: "DAFTAR_INDUK",
    format: "PDF",
    filter,
    templateId: tpl.id,
  });
  assert.strictEqual(pub.archive.id, nextId);
  const initialRowCount = pub.archive.rowCount;

  // Ubah data setelah terbit -> snapshot arsip lama TIDAK BOLEH ikut berubah
  createJamaahRecord(superAdmin, {
    namaLengkap: "Santri Baru Pasca Terbit",
    nisInternal: "NIS-PASCA-01",
    kelompokId: "klp-1",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2010-01-01",
  });
  const archivedList = getScopedReportArchives(superAdmin);
  const foundArc = archivedList.find((a) => a.id === pub.archive.id)!;
  assert.strictEqual(foundArc.rowCount, initialRowCount, "Snapshot historis arsip tidak boleh berubah");
  const integrity = await verifyArchiveIntegrity(foundArc);
  assert.strictEqual(integrity.valid, true, "Checksum SHA-256 arsip wajib valid");

  // Notifikasi tercatat
  const notifs = getScopedNotifications(superAdmin);
  assert.ok(notifs.some((n) => n.category === "ARCHIVE_SAVED" && n.relatedReportId === pub.archive.id));

  // Non-superadmin tidak boleh hapus arsip
  const adminDesa = resolveJamaahActor("desaselatan1", "Admin Desa", "Desa Selatan");
  assert.throws(
    () => deleteArchiveBySuperadmin(adminDesa, pub.archive.id, `HAPUS ${pub.archive.id}`, "Coba hapus"),
    /DENY/
  );
});

test("6. Integrasi Presensi: Anti-Hitung Ganda, Lokasi Historis & 5 Kategori Kegiatan", () => {
  resetJamaahStoreToSeed();
  const superAdmin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");

  assert.strictEqual(classifyJenisPengajian("Pengajian Umum Desa"), "Pengajian tingkat desa internal");
  assert.strictEqual(classifyJenisPengajian("Pengajian Umum Daerah"), "Pengajian tingkat daerah");
  assert.strictEqual(classifyJenisPengajian("Sambung Kelompok"), "Pengajian kelompok");

  // Simulasikan duplikat baris presensi untuk orang, tanggal & kegiatan yang sama + pindah kelompok setelah hadir
  const origPresensi = getPresensi();
  const testPresensi = [
    ...origPresensi,
    {
      id: "pr-dup-1",
      generusId: "g-1",
      namaLengkap: "Ahmad Bagus Pratama",
      namaKelompok: "Kelompok Karas",
      tanggal: "2026-07-07",
      statusKehadiran: "Hadir" as const,
      jenisPengajian: "Pengajian Rutin",
      keterangan: "Terlambat 12 menit",
    },
    {
      id: "pr-dup-2",
      generusId: "g-1",
      namaLengkap: "Ahmad Bagus Pratama",
      namaKelompok: "Kelompok Karas",
      tanggal: "2026-07-07",
      statusKehadiran: "Hadir" as const,
      jenisPengajian: "Pengajian Rutin",
      keterangan: "Terlambat 12 menit",
    },
  ];
  savePresensi(testPresensi);

  // Pindahkan g-1 ke Kelompok Candi -> riwayat presensi lama harus tetap tercatat di Kelompok Karas
  transferJamaahGroup(superAdmin, {
    generusId: "g-1",
    targetKelompokId: "klp-8",
    effectiveDate: "2026-08-01",
    reason: "Uji isolasi lokasi historis presensi",
  });

  const filter = createDefaultFilterState();
  filter.period = { preset: "THIS_YEAR", year: 2026 };
  const metrics = buildAttendanceDashboardMetrics(superAdmin, filter);
  const g1Entries = metrics.daftarHadir.filter(
    (r) => r.generusId === "g-1" && r.tanggal === "2026-07-07" && r.jenisPengajian === "Pengajian Rutin"
  );
  assert.strictEqual(g1Entries.length, 1, "Presensi ganda pada sesi sama TIDAK BOLEH dihitung dua kali");
  assert.strictEqual(g1Entries[0].namaKelompokAtTime, "Kelompok Karas", "Perpindahan kelompok tidak boleh merusak lokasi presensi historis");
  assert.ok(metrics.totalTerlambat >= 1, "Status terlambat harus terdeteksi");

  // Restore original presensi seed
  savePresensi(origPresensi);
});

test("7. Data Quality Center: Deteksi Duplikat Exact/Fuzzy & Penggabungan Manual Dengan Audit Trail", () => {
  resetJamaahStoreToSeed();
  const superAdmin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");

  // Buat dua record yang sangat mirip (nama hampir sama + DOB sama + gender sama)
  const r1 = createJamaahRecord(superAdmin, {
    namaLengkap: "Ahmad Fauzan Hakim",
    nisInternal: "NIS-DQ-001",
    kelompokId: "klp-1",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2012-03-14",
    namaOrangTua: "Hendra Wijaya",
    whatsappOrangTua: "081233344455",
  });
  const r2 = createJamaahRecord(superAdmin, {
    namaLengkap: "Ahmad Fauzan Hakiim", // typo fuzzy 1 huruf
    nisInternal: "NIS-DQ-002",
    kelompokId: "klp-1",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2012-03-14",
    namaOrangTua: "Hendra Wijaya",
    whatsappOrangTua: "081233344455",
    namaSekolah: "SMPN 1 Karas",
  });

  const scanBefore = runDataQualityScan(superAdmin);
  const foundPair = scanBefore.duplicatePairs.find(
    (p) =>
      (p.primary.id === r1.id && p.candidate.id === r2.id) ||
      (p.primary.id === r2.id && p.candidate.id === r1.id)
  );
  assert.ok(foundPair, "Kandidat duplikat fuzzy wajib terdeteksi");
  assert.ok(foundPair.similarityScore >= 75);

  // Merge manual dengan persetujuan Superadmin -> ID utama tetap, ID lama menjadi alias
  const merged = mergeDuplicateJamaah(superAdmin, {
    issueId: foundPair.issueId,
    primaryId: r1.id,
    secondaryId: r2.id,
    reason: "Terbukti satu orang yang sama",
  });
  assert.strictEqual(merged.id, r1.id);
  assert.strictEqual(merged.namaSekolah, "SMPN 1 Karas", "Field valid dari kandidat harus tergabung");

  const storeAfter = getJamaahStore();
  assert.ok(storeAfter.aliases.some((a) => a.oldId === r2.id && a.primaryGenerusId === r1.id));

  // Juga uji dismiss kandidat lain agar status DISMISSED tersimpan
  dismissDuplicateCandidate(superAdmin, "dup-manual-check", "Orang berbeda");
  assert.strictEqual(getJamaahStore().qualityReviews["dup-manual-check"].status, "DISMISSED");
});

test("8. Security & RBAC Scope Enforcement (Cross-Village / Viewer / Dashboard Analytics)", () => {
  resetJamaahStoreToSeed();
  const adminDesaSelatan = resolveJamaahActor("desaselatan1", "Admin Desa", "Desa Selatan");
  const adminKaras = resolveJamaahActor("adminkaras1", "Admin Kelompok", "Kelompok Karas");
  const viewer = resolveJamaahActor("viewer1", "Viewer", "Semua");

  const karasJamaah = getScopedJamaah(adminKaras);
  assert.ok(karasJamaah.every((j) => j.namaKelompok === "Kelompok Karas"), "Admin Kelompok hanya melihat kelompoknya");

  const selatanJamaah = getScopedJamaah(adminDesaSelatan);
  assert.ok(selatanJamaah.every((j) => j.namaDesa === "Desa Selatan"), "Admin Desa hanya melihat desanya");

  // Cross-group mutation ditolak
  const candiTarget = createJamaahRecord(resolveJamaahActor("superadminaldi", "Super Admin", "Semua"), {
    namaLengkap: "Santri Candi",
    nisInternal: "NIS-CND-01",
    kelompokId: "klp-8",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2014-01-01",
  });
  assert.throws(
    () => updateJamaahBiodata(adminDesaSelatan, candiTarget.id, { namaSekolah: "Test" }),
    /DENY/
  );
  assert.throws(
    () => updateJamaahBiodata(viewer, candiTarget.id, { namaSekolah: "Test" }),
    /DENY/
  );

  // Viewer tidak dapat melihat kolom sensitif pada laporan
  const viewerReport = buildAdminReportDataset(viewer, "DAFTAR_INDUK", createDefaultFilterState());
  const keys = viewerReport.columns.map((c) => c.key);
  assert.ok(!keys.includes("whatsappOrangTua"), "Kolom sensitif tidak boleh muncul untuk Viewer");

  const dash = buildJamaahDashboardAnalytics(adminDesaSelatan, createDefaultFilterState());
  assert.ok(dash.sebaranPerDesa.every((d) => d.desaId === "desa-selatan"));
});

test("9. Arsitektur UI: Seluruh Subfitur Terpusat di bawah Satu Menu Utama DATABASE", () => {
  const adminPanelSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/AdminPanel.tsx"),
    "utf-8"
  );
  // Pastikan 5 menu terpisah lama tidak ada lagi di navItems AdminPanel
  for (const forbiddenNavId of [
    'id: "jamaah_monitoring"',
    'id: "administrasi_laporan"',
    'id: "arsip_laporan"',
    'id: "data_quality"',
    'id: "wilayah_management"',
  ]) {
    assert.ok(
      !adminPanelSrc.includes(forbiddenNavId),
      `Menu sidebar terpisah (${forbiddenNavId}) dilarang dan harus disatukan di dalam DATABASE`
    );
  }
  assert.ok(adminPanelSrc.includes('id: "database"'), "Menu utama DATABASE wajib tersedia di AdminPanel");
  assert.ok(adminPanelSrc.includes('aria-label="Submenu DATABASE"'), "Submenu DATABASE wajib tersedia di sidebar AdminPanel");

  const hubSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/Jamaah/DatabaseHubContainer.tsx"),
    "utf-8"
  );
  for (const subTabId of [
    '"administrasi"',
    '"monitoring"',
    '"laporan"',
    '"arsip"',
    '"quality"',
    '"presensi"',
    '"Validasi Kualitas Data"',
  ]) {
    assert.ok(hubSrc.includes(subTabId), `DatabaseHubContainer wajib menyediakan subfitur ${subTabId}`);
  }
});

test("10. Sinkronisasi Non-Destruktif mergeRemoteJamaahStore mempertahankan data lokal & menggabungkan data remote lebih baru", () => {
  resetJamaahStoreToSeed();
  const superAdmin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");
  const localOnly = createJamaahRecord(superAdmin, {
    namaLengkap: "Santri Lokal Baru",
    nisInternal: "NIS-LOC-01",
    kelompokId: "klp-1",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2014-06-01",
    statusJamaah: "Aktif",
  });

  const merged = mergeRemoteJamaahStore({
    jamaah: [
      {
        id: "g-remote-1",
        nisInternal: "NIS-REM-01",
        kelompokId: "klp-2",
        namaLengkap: "Santri Dari Supabase",
        jenisKelamin: "Perempuan",
        tanggalLahir: "2013-02-15",
        alamat: "Desa Selatan",
        namaOrangTua: "Wali Remote",
        whatsappOrangTua: "081234567891",
        statusJamaah: "Aktif",
        catatan: "",
        isMerged: false,
        mergedIntoId: null,
        createdAt: "2026-11-30T01:00:00.000Z",
        updatedAt: "2026-11-30T05:00:00.000Z",
      },
    ],
    updatedAt: "2026-11-30T05:00:00.000Z",
  });

  assert.ok(merged.jamaah.some((j) => j.id === localOnly.id), "Data lokal harus tetap terjaga");
  assert.ok(merged.jamaah.some((j) => j.id === "g-remote-1"), "Data remote harus tergabung");
});
