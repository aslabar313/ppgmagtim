import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  averageEmbeddings,
  calculateEuclideanDistance,
  confidenceThresholdToMaxDistance,
  evaluateLivenessSequence,
  findBestMatch,
} from "../src/lib/faceRecognitionEngine";
import {
  createJamaahRecord,
  getJamaahStore,
  resetJamaahStoreToSeed,
  resolveJamaahActor,
  updateJamaahBiodata,
} from "../src/lib/jamaah/jamaahService";
import { validateOptionalDateOfBirth } from "../src/lib/jamaah/ageAndPeriod";
import { autoMapColumns } from "../src/lib/jamaah/importColumnMapper";
import {
  buildAndValidateImportRows,
  type RawExtractedRow,
} from "../src/lib/jamaah/importValidationEngine";
import { executeJamaahBulkImport } from "../src/lib/jamaah/importService";
import {
  computeEventSummary,
  createOrUpdateEvent,
  filterDashboardTransactions,
  getPendingSyncTransactions,
  markTransactionsFailed,
  markTransactionsSynced,
  processRfidScan,
  recordUnifiedAttendance,
  registerRfidCard,
  resetPresensiStoreForTests,
  resolveEventTargetParticipants,
  updateFaceSystemConfig,
} from "../src/lib/presensi/presensiService";
import { resolvePresensiActor } from "../src/lib/presensi/rbac";
import { recordBiometricConsent } from "../src/lib/presensi/facePrivacyAdapter";
import {
  generateAttendanceExcelBytes,
  generateAttendancePdfBytes,
} from "../src/lib/presensi/reportExporter";
import { canRoleAccessTab, resolveTabFromSearch } from "../src/lib/quickAccess";
import type { FaceTemplate } from "../src/components/FaceAttendance/types";

function makeUnitVector(seedAngle: number, dims = 128): number[] {
  const vec = Array.from({ length: dims }, (_, i) => Math.sin(seedAngle * (i + 1) + i * 0.17));
  const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0)) || 1;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

function addSmallNoise(base: number[], scale: number): number[] {
  const noisy = base.map((v, i) => v + Math.cos(i * 1.37) * scale);
  const norm = Math.sqrt(noisy.reduce((acc, v) => acc + v * v, 0)) || 1;
  return noisy.map((v) => Number((v / norm).toFixed(6)));
}

test("1. Form & Registrasi Generus: Tanggal lahir opsional, bebas tanggal sintetis, & struktur Bagian 1/2", () => {
  resetJamaahStoreToSeed();
  const admin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");

  // Tanggal lahir kosong tetap sah
  const optEmpty = validateOptionalDateOfBirth("");
  assert.strictEqual(optEmpty.valid, true);
  assert.strictEqual(optEmpty.isEmpty, true);
  assert.strictEqual(optEmpty.normalizedIso, "");

  // Tanggal lahir tidak valid tetap ditolak
  const optBad = validateOptionalDateOfBirth("2025-02-30");
  assert.strictEqual(optBad.valid, false);

  const createdNoDob = createJamaahRecord(admin, {
    namaLengkap: "Fulan Tanpa DOB",
    kelompokId: "klp-1",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "",
  });
  assert.strictEqual(createdNoDob.tanggalLahir, "");
  assert.strictEqual(createdNoDob.usiaDinamis, null);
  assert.strictEqual(createdNoDob.kategoriUsia, "Belum Diisi");

  const createdWithDob = createJamaahRecord(admin, {
    namaLengkap: "Ahmad Dengan DOB",
    kelompokId: "klp-1",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2015-04-10",
  });
  assert.strictEqual(createdWithDob.tanggalLahir, "2015-04-10");
  assert.ok(createdWithDob.usiaDinamis !== null && createdWithDob.usiaDinamis >= 10);

  // Edit biodata kemudian tanpa mengubah ID
  const updated = updateJamaahBiodata(admin, createdNoDob.id, {
    alamat: "Jl. Masjid No. 1",
    tanggalLahir: "2012-08-17",
  });
  assert.strictEqual(updated.id, createdNoDob.id);
  assert.strictEqual(updated.tanggalLahir, "2012-08-17");
  assert.ok(updated.usiaDinamis !== null);

  // Cek UI SiswaPanel & vercel.json
  const siswaSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/SiswaPanel.tsx"),
    "utf-8",
  );
  assert.ok(!siswaSrc.includes('"2015-05-12"'), "Tidak boleh ada default tanggal lahir sintetis");
  assert.ok(!siswaSrc.includes('"2010-01-01"'), "Tidak boleh ada fallback tanggal lahir sintetis");
  assert.ok(siswaSrc.includes("GenerusFaceRegistrationSection"));
  assert.ok(
    siswaSrc.includes("01. Identitas Generus") &&
      siswaSrc.includes("02. Data Keluarga, Pendidikan &amp; Wilayah"),
  );

  const vercelJson = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), "vercel.json"), "utf-8"),
  ) as { headers: Array<{ headers: Array<{ key: string; value: string }> }> };
  const permPolicy = vercelJson.headers[0].headers.find((h) => h.key === "Permissions-Policy");
  assert.ok(permPolicy?.value.includes("camera=(self)"), "vercel.json harus mengizinkan camera=(self)");
});

test("2. Restrukturisasi Menu Presensi: Menu Face mandiri dihapus & disatukan di modul Presensi", () => {
  const adminPanelSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/AdminPanel.tsx"),
    "utf-8",
  );
  assert.ok(!adminPanelSrc.includes('id: "face_attendance"'));
  assert.ok(!adminPanelSrc.includes('case "face_attendance"'));

  const presensiPanelSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/PresensiPanel.tsx"),
    "utf-8",
  );
  assert.ok(presensiPanelSrc.includes("Presensi Manual"));
  assert.ok(presensiPanelSrc.includes("Presensi RFID"));
  assert.ok(presensiPanelSrc.includes("Presensi Scan Wajah"));
  assert.ok(!presensiPanelSrc.includes("face_manage"), "Menu registrasi terpisah harus dihapus");

  // Legacy URL ?tab=face_attendance redirect aman ke presensi untuk role berizin & ditolak untuk Viewer
  const pengajarCheck = (tabName: string) =>
    canRoleAccessTab({ role: "Pengajar", actualMaxRole: "Pengajar", tabName });
  assert.deepStrictEqual(resolveTabFromSearch("?tab=face_attendance", pengajarCheck), {
    tab: "presensi",
    denied: false,
    requestedTab: "face_attendance",
  });

  const viewerCheck = (tabName: string) =>
    canRoleAccessTab({ role: "Viewer", actualMaxRole: "Viewer", tabName });
  assert.deepStrictEqual(resolveTabFromSearch("?tab=face_attendance", viewerCheck), {
    tab: "dashboard",
    denied: true,
    requestedTab: "face_attendance",
  });
});

test("3. Impor Data Generus: Tanggal lahir kosong & kolom opsional kosong tetap terimpor, format salah ditandai", () => {
  resetJamaahStoreToSeed();
  const admin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");
  const store = getJamaahStore();

  const headers = ["Nama Lengkap", "JK", "Tanggal Lahir", "Kelompok", "Nama Orang Tua"];
  const mapRes = autoMapColumns([headers]);
  assert.strictEqual(
    mapRes.missingRequiredFields.length,
    0,
    "Tanggal Lahir opsional tidak boleh memblokir mapping",
  );

  const rawRows: RawExtractedRow[] = [
    // Valid dengan tanggal lahir kosong & wali kosong
    { rowIndex: 2, cells: ["Generus Tanpa Tgl Lahir", "Laki-laki", "", "Kelompok Karas", ""] },
    // Valid dengan tanggal lahir terisi
    { rowIndex: 3, cells: ["Generus Lengkap", "Perempuan", "12-03-2013", "Kelompok Karas", "Ibu Siti"] },
    // Invalid: format tanggal lahir salah
    { rowIndex: 4, cells: ["Format Tgl Salah", "L", "32/13/2015", "Kelompok Karas", "Bapak Ali"] },
    // Invalid: nama kosong
    { rowIndex: 5, cells: ["", "P", "2014-01-01", "Kelompok Karas", ""] },
  ];

  const { rows, summary } = buildAndValidateImportRows({
    rawRows,
    mapping: mapRes.mapping,
    actor: admin,
    desas: store.desas,
    kelompoks: store.kelompoks,
    existingJamaah: store.jamaah,
  });

  assert.strictEqual(rows[0].isValid, true);
  assert.strictEqual(rows[0].tanggalLahir, "");
  assert.strictEqual(rows[0].kategoriUsiaPreview, "Belum Diisi");
  assert.strictEqual(rows[1].isValid, true);
  assert.strictEqual(rows[1].tanggalLahir, "2013-03-12");
  assert.strictEqual(rows[2].isValid, false);
  assert.strictEqual(rows[3].isValid, false);
  assert.ok(summary.emptyOptionalCount >= 1);

  const exec = executeJamaahBulkImport(admin, {
    idempotencyKey: `imp-opt-dob-${Date.now()}`,
    fileName: "uji_opsional.xlsx",
    fileType: "EXCEL",
    fileSizeBytes: 1024,
    totalRowsRead: rows.length,
    rows: rows.map((r) => ({
      rowIndex: r.rowIndex,
      included: r.isValid,
      duplicateClass: r.duplicateClass,
      duplicateAction: r.isValid ? "IMPORT_AS_NEW" : "SKIP",
      namaLengkap: r.namaLengkap,
      jenisKelamin: r.jenisKelamin || "Laki-laki",
      tanggalLahir: r.tanggalLahir,
      desaId: r.desaId,
      kelompokId: r.kelompokId,
      namaOrangTua: r.namaOrangTua,
    })),
  });

  assert.strictEqual(exec.batch.insertedCount, 2);
  assert.strictEqual(exec.batch.skippedCount, 2);
  const importedNoDob = getJamaahStore().jamaah.find((j) => j.namaLengkap === "Generus Tanpa Tgl Lahir");
  assert.ok(importedNoDob, "Generus tanpa tanggal lahir harus tersimpan di store");
  assert.strictEqual(importedNoDob?.tanggalLahir, "");
});

test("4. Face Matching, Anti-False-Acceptance, & Liveness Detection", () => {
  const vecA = makeUnitVector(0.5);
  const vecB = makeUnitVector(2.1);
  const templates: FaceTemplate[] = [
    {
      id: "t1",
      enrollmentId: "e1",
      generusId: "gen-A",
      embedding: averageEmbeddings([vecA, addSmallNoise(vecA, 0.008)]),
      qualityScore: 0.92,
      isActive: true,
      createdAt: new Date().toISOString(),
    },
    {
      id: "t2",
      enrollmentId: "e2",
      generusId: "gen-B",
      embedding: vecB,
      qualityScore: 0.9,
      isActive: true,
      createdAt: new Date().toISOString(),
    },
  ];

  const maxDist = confidenceThresholdToMaxDistance(0.58);
  assert.strictEqual(maxDist, 0.32);

  // Wajah cocok dengan noise pencahayaan ringan
  const queryA = addSmallNoise(vecA, 0.015);
  const matchA = findBestMatch(queryA, templates, maxDist, 0.04);
  assert.ok(matchA, "Wajah A harus dikenali");
  assert.strictEqual(matchA?.generusId, "gen-A");
  assert.ok((matchA?.confidence || 0) >= 58);

  // Wajah tidak terdaftar ditolak
  const unknownVec = makeUnitVector(4.4);
  assert.ok(calculateEuclideanDistance(unknownVec, vecA) > maxDist);
  assert.strictEqual(findBestMatch(unknownVec, templates, maxDist, 0.04), null);

  // Ambigu (dua kandidat hampir sama persis dan jarak > 0.32) ditolak untuk mencegah false acceptance
  const twinA = makeUnitVector(1.0);
  const twinB = addSmallNoise(twinA, 0.001);
  const twinTemplates: FaceTemplate[] = [
    { id: "ta", enrollmentId: "ea", generusId: "twin-1", embedding: twinA, qualityScore: 0.9, isActive: true, createdAt: "" },
    { id: "tb", enrollmentId: "eb", generusId: "twin-2", embedding: twinB, qualityScore: 0.9, isActive: true, createdAt: "" },
  ];
  // Query pada jarak ~0.37 dengan selisih margin < 0.04
  const borderlineQuery = addSmallNoise(twinA, 0.035);
  assert.strictEqual(
    findBestMatch(borderlineQuery, twinTemplates, maxDist, 0.04),
    null,
    "Kandidat ambigu harus ditolak demi anti-false-acceptance",
  );

  // Liveness: foto statis ditolak, kedipan/gerakan terverifikasi
  const staticObs = Array.from({ length: 6 }, (_, i) => ({
    avgEar: 0.29,
    noseOffsetRatio: 0.01,
    timestampMs: 1000 + i * 300,
  }));
  assert.strictEqual(evaluateLivenessSequence(staticObs).verified, false);

  const blinkObs = [
    { avgEar: 0.29, noseOffsetRatio: 0.01, timestampMs: 1000 },
    { avgEar: 0.28, noseOffsetRatio: 0.01, timestampMs: 1300 },
    { avgEar: 0.19, noseOffsetRatio: 0.02, timestampMs: 1600 },
    { avgEar: 0.29, noseOffsetRatio: 0.01, timestampMs: 1900 },
  ];
  const blinkEval = evaluateLivenessSequence(blinkObs);
  assert.strictEqual(blinkEval.verified, true);
  assert.strictEqual(blinkEval.blinkDetected, true);
});

test("5. Integrasi Scan Wajah -> Rekap/Laporan, Anti-Duplikasi, Offline Queue, & Regresi Manual/RFID", () => {
  resetJamaahStoreToSeed();
  resetPresensiStoreForTests();

  const superAdmin = resolvePresensiActor("superadminaldi", "Super Admin", "Semua");
  const jamaahAdmin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");

  // Buat 1 Generus tanpa DOB, 1 Generus tambahan untuk antrean pending, & 1 Generus dengan DOB
  const sNoDob = createJamaahRecord(jamaahAdmin, {
    namaLengkap: "Santri Scan Tanpa DOB",
    kelompokId: "klp-1",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "",
  });
  createJamaahRecord(jamaahAdmin, {
    namaLengkap: "Santri Uji Antrean Offline",
    kelompokId: "klp-1",
    jenisKelamin: "Perempuan",
    tanggalLahir: "2015-03-10",
  });
  const sWithDob = getJamaahStore().jamaah.find((j) => j.kelompokId === "klp-1" && j.id !== sNoDob.id)!;

  updateFaceSystemConfig(superAdmin, { faceRecognitionGlobalApproved: true });

  const evt = createOrUpdateEvent(superAdmin, {
    namaKegiatan: "Pengajian Caberawit",
    activityTypeId: "cat-klp-07",
    tanggal: "2026-12-01",
    waktuMulai: "16:00",
    waktuSelesai: "17:30",
    toleransiMenit: 10,
    lokasi: "Masjid Karas",
    cakupan: "KELOMPOK",
    kelompokName: "Kelompok Karas",
    sasaranKategori: ["Caberawit", "Pra Remaja", "Muda-mudi"],
    methodPreset: "ALL_METHODS",
    faceRecognitionApproved: true,
  }).data!;

  // Generus tanpa tanggal lahir tetap termasuk sasaran kegiatan
  const targets = resolveEventTargetParticipants(evt);
  assert.ok(targets.some((t) => t.id === sNoDob.id));

  // Consent wajib sebelum scan wajah
  recordBiometricConsent(superAdmin, {
    generusId: sNoDob.id,
    consentGiven: true,
    consentedBy: "Wali Santri",
  });

  // 1. Scan Wajah sukses -> masuk rekap sebagai FACE_RECOGNITION
  const faceRec = recordUnifiedAttendance(superAdmin, {
    eventId: evt.id,
    participantId: sNoDob.id,
    method: "FACE_RECOGNITION",
    waktuTap: "16:05",
    validationMetadata: { confidenceScore: 84, livenessVerified: true },
    isOffline: true,
  });
  assert.strictEqual(faceRec.ok, true);
  assert.strictEqual(faceRec.transaction?.attendanceMethod, "FACE_RECOGNITION");
  assert.strictEqual(faceRec.transaction?.syncStatus, "PENDING_SYNC");

  // 2. Scan kedua orang sama -> DITOLAK (anti-duplikasi)
  const dupFace = recordUnifiedAttendance(superAdmin, {
    eventId: evt.id,
    participantId: sNoDob.id,
    method: "FACE_RECOGNITION",
    waktuTap: "16:06",
  });
  assert.strictEqual(dupFace.ok, false);
  assert.strictEqual(dupFace.duplicate, true);

  // 3. Offline state transitions: PENDING_SYNC -> FAILED (keluar dari antrean auto-retry) & PENDING_SYNC -> SYNCED
  assert.strictEqual(getPendingSyncTransactions().length, 1);
  assert.strictEqual(
    markTransactionsFailed(superAdmin, [faceRec.transaction!.idempotencyKey], "Timeout DB"),
    1,
  );
  assert.strictEqual(getPendingSyncTransactions().length, 0);
  // Transaksi baru yang pending tetap masuk antrean sampai tersinkron
  const pendingTarget = targets.find((t) => t.id !== sNoDob.id && t.id !== sWithDob.id)!;
  const pendingManual = recordUnifiedAttendance(superAdmin, {
    eventId: evt.id,
    participantId: pendingTarget.id,
    method: "MANUAL",
    status: "HADIR",
    waktuTap: "16:08",
    isOffline: true,
  });
  assert.strictEqual(pendingManual.ok, true);
  assert.strictEqual(getPendingSyncTransactions().length, 1);
  assert.strictEqual(
    markTransactionsSynced(superAdmin, [pendingManual.transaction!.idempotencyKey]),
    1,
  );
  assert.strictEqual(getPendingSyncTransactions().length, 0);

  // 4. Regresi Manual & RFID tetap bekerja pada event yang sama (gunakan sWithDob yang ada di targets)
  const cardRes = registerRfidCard(superAdmin, {
    generusId: sWithDob.id,
    cardUid: "RFID-REG-7788",
  });
  assert.strictEqual(cardRes.ok, true);
  const rfidRes = processRfidScan(superAdmin, {
    cardUid: "RFID-REG-7788",
    eventId: evt.id,
    waktuTap: "16:15",
  });
  assert.strictEqual(rfidRes.ok, true);
  assert.strictEqual(rfidRes.transaction?.attendanceMethod, "RFID");
  assert.strictEqual(rfidRes.transaction?.statusKehadiran, "TERLAMBAT");

  // 5. Rekap, Dashboard, & Laporan PDF/Excel menampilkan FACE_RECOGNITION secara konsisten
  const summary = computeEventSummary(evt);
  assert.strictEqual(summary.byMethod.FACE_RECOGNITION, 1);
  assert.strictEqual(summary.byMethod.RFID, 1);

  const filter = {
    periodType: "BULANAN" as const,
    startDate: "2026-12-01",
    endDate: "2026-12-31",
    eventId: evt.id,
  };
  const dash = filterDashboardTransactions(superAdmin, filter);
  assert.strictEqual(dash.summary.byMethod.FACE_RECOGNITION, 1);

  const xlsx = generateAttendanceExcelBytes(superAdmin, filter, "PER_KEGIATAN");
  assert.strictEqual(xlsx.ok, true);
  const pdf = generateAttendancePdfBytes(superAdmin, filter, "PER_KEGIATAN");
  assert.strictEqual(pdf.ok, true);
});

test("6. SQL Migration V2 & Rollback tersedia dan additive", () => {
  const migPath = path.resolve(
    process.cwd(),
    "supabase/migrations/20261202_face_attendance_v2_integration.sql",
  );
  const rbPath = path.resolve(process.cwd(), "docs/presensi/face_v2_rollback.sql");
  assert.ok(fs.existsSync(migPath));
  assert.ok(fs.existsSync(rbPath));

  const sql = fs.readFileSync(migPath, "utf-8");
  assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS public.face_profiles"));
  assert.ok(sql.includes("uq_presensi_generus_kegiatan"));
  assert.ok(sql.includes("ALTER COLUMN tanggal_lahir DROP NOT NULL"));
  assert.ok(!/\bDROP\s+TABLE\b/i.test(sql));
});
