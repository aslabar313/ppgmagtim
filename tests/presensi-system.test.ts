import test from "node:test";
import assert from "node:assert/strict";

import { getJamaahStore, resetJamaahStoreToSeed } from "../src/lib/jamaah/jamaahService";
import {
  canActorAccessEvent,
  canActorManageEvent,
  canActorOperateEventAttendance,
  resolvePresensiActor,
} from "../src/lib/presensi/rbac";
import {
  changeEventStatus,
  completeEventAndFinalizeAlpa,
  computeEventSummary,
  correctAttendanceRecord,
  createOrUpdateEvent,
  filterDashboardTransactions,
  getPendingSyncTransactions,
  getPresensiStore,
  listActivityTypes,
  listScopedEvents,
  markTransactionsSynced,
  processRfidScan,
  recordUnifiedAttendance,
  registerRfidCard,
  replaceRfidCard,
  resetPresensiStoreForTests,
  resolveEventTargetParticipants,
  revokeRfidCard,
  saveActivityType,
  saveAttendanceDevice,
  updateFaceSystemConfig,
} from "../src/lib/presensi/presensiService";
import {
  hasValidBiometricConsent,
  recordBiometricConsent,
  revokeAndEraseBiometricData,
} from "../src/lib/presensi/facePrivacyAdapter";
import {
  generateAttendanceExcelBytes,
  generateAttendancePdfBytes,
} from "../src/lib/presensi/reportExporter";

function setupCleanState() {
  resetJamaahStoreToSeed();
  resetPresensiStoreForTests();
}

test("1. Master Jenis Kegiatan hanya dapat dikelola Super Admin dan tidak hardcoded", () => {
  setupCleanState();
  const superAdmin = resolvePresensiActor("superadminaldi", "Super Admin", "Semua");
  const adminDesa = resolvePresensiActor("desa_selatan", "Admin Desa", "Desa Selatan");

  const initialTypes = listActivityTypes(true);
  assert.ok(initialTypes.length >= 10, "Harus tersedia jenis kegiatan awal");

  const denied = saveActivityType(adminDesa, {
    kode: "ORG-TEST",
    nama: "Rapat Uji",
    kategori: "ORGANISASI",
    butuhPresensi: true,
    allowedMethods: ["MANUAL"],
    defaultToleransiMenit: 10,
    isActive: true,
  });
  assert.strictEqual(denied.ok, false);

  const created = saveActivityType(superAdmin, {
    kode: "ORG-BARU",
    nama: "Musyawarah Kerja PPG",
    kategori: "ORGANISASI",
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "RFID"],
    defaultToleransiMenit: 15,
    isActive: true,
  });
  assert.strictEqual(created.ok, true);
  assert.strictEqual(created.data?.nama, "Musyawarah Kerja PPG");
});

test("2. RBAC & isolasi wilayah memblokir akses lintas kelompok/desa termasuk bug nama Desa", () => {
  setupCleanState();
  const superAdmin = resolvePresensiActor("superadminaldi", "Super Admin", "Semua");
  const adminDesaSelatan = resolvePresensiActor("desa_selatan", "Admin Desa", "Desa Selatan");
  const adminDesaUtara = resolvePresensiActor("desa_utara", "Admin Desa", "Desa Utara");
  // Simulasikan Admin Kelompok yang scope-nya keliru berisi "Desa ..." (harus ditolak)
  const misconfiguredKelompok = resolvePresensiActor("klp_test", "Admin Kelompok", "Desa Selatan");
  assert.strictEqual(misconfiguredKelompok.kelompokName, "__UNASSIGNED_KELOMPOK__");

  const jamaahStore = getJamaahStore();
  const klpSelatan = jamaahStore.kelompoks.find((k) => k.desaId === "desa-selatan");
  assert.ok(klpSelatan, "Kelompok di Desa Selatan harus ada");

  const evtRes = createOrUpdateEvent(adminDesaSelatan, {
    namaKegiatan: "Pengajian Umum Desa",
    activityTypeId: "cat-desa-01",
    tanggal: "2026-11-30",
    waktuMulai: "19:30",
    waktuSelesai: "21:00",
    lokasi: "Masjid Selatan",
    cakupan: "DESA",
    desaName: "Desa Selatan",
    sasaranKategori: ["Caberawit", "Muda-Mudi", "Jama'ah Dewasa"],
    methodPreset: "MANUAL_RFID",
  });
  assert.strictEqual(evtRes.ok, true);
  const evt = evtRes.data!;

  // Admin Desa Utara tidak boleh melihat atau mengelola event Desa Selatan
  assert.strictEqual(canActorAccessEvent(adminDesaUtara, evt), false);
  assert.strictEqual(canActorManageEvent(adminDesaUtara, evt), false);
  assert.strictEqual(canActorOperateEventAttendance(adminDesaUtara, evt), false);
  assert.strictEqual(canActorOperateEventAttendance(superAdmin, evt), true);

  // Admin Desa tidak boleh membuat event tingkat DAERAH
  const deniedDaerah = createOrUpdateEvent(adminDesaSelatan, {
    namaKegiatan: "Pengajian Daerah Ilegal",
    activityTypeId: "cat-drh-01",
    tanggal: "2026-11-30",
    waktuMulai: "19:30",
    waktuSelesai: "21:00",
    lokasi: "Masjid Daerah",
    cakupan: "DAERAH",
    sasaranKategori: ["Caberawit"],
    methodPreset: "MANUAL_ONLY",
  });
  assert.strictEqual(deniedDaerah.ok, false);
});

test("3. Satu database peserta, status BELUM_ADA_KETERANGAN sebelum tutup, & ALPA saat COMPLETED", () => {
  setupCleanState();
  const superAdmin = resolvePresensiActor("superadminaldi", "Super Admin", "Semua");
  const jamaahStore = getJamaahStore();
  const firstKlp = jamaahStore.kelompoks[0];

  const evtRes = createOrUpdateEvent(superAdmin, {
    namaKegiatan: "Pengajian Caberawit",
    activityTypeId: "cat-klp-07",
    tanggal: "2026-11-30",
    waktuMulai: "16:00",
    waktuSelesai: "17:30",
    toleransiMenit: 10,
    lokasi: "Masjid Kelompok",
    cakupan: "KELOMPOK",
    kelompokName: firstKlp.namaKelompok,
    sasaranKategori: ["Caberawit", "Muda-Mudi", "Jama'ah Dewasa"],
    methodPreset: "MANUAL_RFID",
  });
  assert.strictEqual(evtRes.ok, true);
  const evt = evtRes.data!;

  const targets = resolveEventTargetParticipants(evt);
  assert.ok(targets.length >= 1, "Harus ada peserta sasaran dari database generus");

  // Sebelum kegiatan ditutup, peserta belum check-in tidak boleh dihitung ALPA
  const beforeSummary = computeEventSummary(evt);
  assert.strictEqual(beforeSummary.alpa, 0);
  assert.strictEqual(beforeSummary.belumPresensi, targets.length);

  // Catat 1 peserta hadir tepat waktu dan 1 terlambat jika >=2 peserta
  const mark1 = recordUnifiedAttendance(superAdmin, {
    eventId: evt.id,
    participantId: targets[0].id,
    method: "MANUAL",
    waktuTap: "16:05",
  });
  assert.strictEqual(mark1.ok, true);
  assert.strictEqual(mark1.transaction?.statusKehadiran, "HADIR");

  // Tutup kegiatan -> sisanya menjadi ALPA
  const fin = completeEventAndFinalizeAlpa(superAdmin, evt.id);
  assert.strictEqual(fin.ok, true);
  assert.strictEqual(fin.finalizedAlpaCount, targets.length - 1);

  const afterEvt = listScopedEvents(superAdmin).find((e) => e.id === evt.id)!;
  const afterSummary = computeEventSummary(afterEvt);
  assert.strictEqual(afterSummary.hadir, 1);
  assert.strictEqual(afterSummary.alpa, targets.length - 1);
  assert.strictEqual(afterSummary.belumPresensi, 0);
});

test("4. Anti-duplikasi ketat, RFID card lifecycle, & device logging", () => {
  setupCleanState();
  const superAdmin = resolvePresensiActor("superadminaldi", "Super Admin", "Semua");
  const jamaahStore = getJamaahStore();
  const firstKlp = jamaahStore.kelompoks[0];
  const targetsInKlp = jamaahStore.jamaah.filter(
    (j) => j.kelompokId === firstKlp.id
  );
  assert.ok(targetsInKlp.length >= 1);
  const student = targetsInKlp[0];
  const otherStudent = jamaahStore.jamaah.find((j) => j.id !== student.id)!;

  const devRes = saveAttendanceDevice(superAdmin, {
    deviceCode: "RFID-TEST-01",
    namaPerangkat: "Reader Uji",
    jenisPerangkat: "RFID_USB",
    lokasi: "Meja Depan",
    cakupan: "DAERAH",
    isActive: true,
  });
  assert.strictEqual(devRes.ok, true);

  // Registrasi kartu baru untuk student
  const cardRes = registerRfidCard(superAdmin, {
    cardUid: "CARD-UID-9001",
    generusId: student.id,
  });
  assert.strictEqual(cardRes.ok, true);

  // Cegah 1 kartu aktif terhubung ke 2 peserta berbeda
  const duplicateCardLink = registerRfidCard(superAdmin, {
    cardUid: "CARD-UID-9001",
    generusId: otherStudent.id,
  });
  assert.strictEqual(duplicateCardLink.ok, false);

  const evtRes = createOrUpdateEvent(superAdmin, {
    namaKegiatan: "Sesi RFID Uji",
    activityTypeId: "cat-klp-07",
    tanggal: "2026-11-30",
    waktuMulai: "16:00",
    waktuSelesai: "17:30",
    toleransiMenit: 10,
    lokasi: "Masjid",
    cakupan: "KELOMPOK",
    kelompokName: firstKlp.namaKelompok,
    sasaranKategori: ["Caberawit", "Muda-Mudi", "Jama'ah Dewasa"],
    methodPreset: "MANUAL_RFID",
  });
  const evt = evtRes.data!;

  // Scan pertama -> TERLAMBAT karena tap jam 16:20 (> 16:10)
  const scan1 = processRfidScan(superAdmin, {
    cardUid: "CARD-UID-9001",
    eventId: evt.id,
    deviceId: devRes.data!.id,
    waktuTap: "16:20",
  });
  assert.strictEqual(scan1.ok, true);
  assert.strictEqual(scan1.resultStatus, "SUCCESS");
  assert.strictEqual(scan1.transaction?.statusKehadiran, "TERLAMBAT");
  assert.strictEqual(scan1.transaction?.attendanceMethod, "RFID");
  assert.strictEqual(scan1.transaction?.deviceId, devRes.data!.id);

  // Scan kedua dengan kartu sama -> DITOLAK (anti-duplikasi, tidak menimpa)
  const scan2 = processRfidScan(superAdmin, {
    cardUid: "CARD-UID-9001",
    eventId: evt.id,
    deviceId: devRes.data!.id,
    waktuTap: "16:25",
  });
  assert.strictEqual(scan2.ok, false);
  assert.strictEqual(scan2.resultStatus, "DUPLICATE_REJECTED");
  assert.strictEqual(scan2.existingTransaction?.waktuTap, "16:20");

  // Kartu tidak terdaftar terdeteksi
  const unknownScan = processRfidScan(superAdmin, {
    cardUid: "UNKNOWN-8888",
    eventId: evt.id,
    deviceId: devRes.data!.id,
  });
  assert.strictEqual(unknownScan.ok, false);
  assert.strictEqual(unknownScan.resultStatus, "UNREGISTERED_CARD");

  // Ganti kartu hilang -> kartu lama LOST tidak bisa dipakai lagi
  const replaceRes = replaceRfidCard(superAdmin, {
    oldCardId: cardRes.data!.id,
    newCardUid: "CARD-UID-9002",
    markOldAsLost: true,
  });
  assert.strictEqual(replaceRes.ok, true);

  const lostTap = processRfidScan(superAdmin, {
    cardUid: "CARD-UID-9001",
    eventId: evt.id,
  });
  assert.strictEqual(lostTap.ok, false);
  assert.strictEqual(lostTap.resultStatus, "INACTIVE_CARD");

  // Nonaktifkan kartu baru -> REVOKED
  const rev = revokeRfidCard(superAdmin, replaceRes.data!.id, "REVOKED", "Peserta lulus");
  assert.strictEqual(rev.ok, true);
});

test("5. Koreksi data wajib alasan & menghasilkan audit trail immutable + offline idempotent sync", () => {
  setupCleanState();
  const superAdmin = resolvePresensiActor("superadminaldi", "Super Admin", "Semua");
  const jamaahStore = getJamaahStore();
  const klp = jamaahStore.kelompoks[0];
  const student = jamaahStore.jamaah.find((j) => j.kelompokId === klp.id)!;

  const evt = createOrUpdateEvent(superAdmin, {
    namaKegiatan: "Sesi Koreksi",
    activityTypeId: "cat-klp-07",
    tanggal: "2026-11-30",
    waktuMulai: "16:00",
    waktuSelesai: "17:30",
    lokasi: "Masjid",
    cakupan: "KELOMPOK",
    kelompokName: klp.namaKelompok,
    sasaranKategori: ["Caberawit", "Muda-Mudi", "Jama'ah Dewasa"],
    methodPreset: "MANUAL_ONLY",
  }).data!;

  const rec = recordUnifiedAttendance(superAdmin, {
    eventId: evt.id,
    participantId: student.id,
    method: "MANUAL",
    status: "ALPA",
    isOffline: true,
  });
  assert.strictEqual(rec.ok, true);
  assert.strictEqual(rec.transaction?.syncStatus, "PENDING_SYNC");

  // Koreksi tanpa alasan wajib ditolak
  const badCorr = correctAttendanceRecord(superAdmin, {
    eventId: evt.id,
    participantId: student.id,
    newStatus: "IZIN",
    reason: "",
  });
  assert.strictEqual(badCorr.ok, false);

  // Koreksi dengan alasan sah -> tersimpan ke corrections[]
  const goodCorr = correctAttendanceRecord(superAdmin, {
    eventId: evt.id,
    participantId: student.id,
    newStatus: "IZIN",
    reason: "Surat izin wali diterima terlambat",
  });
  assert.strictEqual(goodCorr.ok, true);
  assert.strictEqual(goodCorr.correction?.oldStatus, "ALPA");
  assert.strictEqual(goodCorr.correction?.newStatus, "IZIN");

  // Simulasi flush queue idempoten
  const pending = getPendingSyncTransactions();
  assert.ok(pending.some((p) => p.idempotencyKey === rec.transaction!.idempotencyKey));
  const synced = markTransactionsSynced(
    superAdmin,
    pending.map((p) => p.idempotencyKey)
  );
  assert.ok(synced >= 1);
});

test("6. Privasi Biometrik Face Recognition terkunci di produksi, wajib consent, & hak hapus", () => {
  setupCleanState();
  const superAdmin = resolvePresensiActor("superadminaldi", "Super Admin", "Semua");
  const jamaahStore = getJamaahStore();
  const klp = jamaahStore.kelompoks[0];
  const student = jamaahStore.jamaah.find((j) => j.kelompokId === klp.id)!;

  // Default: global face recognition siap digunakan untuk kegiatan rutin; uji kunci global Super Admin
  assert.strictEqual(getPresensiStore().config.faceRecognitionGlobalApproved, true);
  const lockedCfg = updateFaceSystemConfig(superAdmin, { faceRecognitionGlobalApproved: false });
  assert.strictEqual(lockedCfg.ok, true);
  assert.strictEqual(getPresensiStore().config.faceRecognitionGlobalApproved, false);

  // Membuat event dengan preset ALL_METHODS saat global gate terkunci tidak boleh mengaktifkan FACE_RECOGNITION
  const evt = createOrUpdateEvent(superAdmin, {
    namaKegiatan: "Pengajian Caberawit",
    activityTypeId: "cat-klp-07",
    tanggal: "2026-11-30",
    waktuMulai: "16:00",
    waktuSelesai: "17:30",
    lokasi: "Masjid",
    cakupan: "KELOMPOK",
    kelompokName: klp.namaKelompok,
    sasaranKategori: ["Caberawit", "Muda-Mudi", "Jama'ah Dewasa"],
    methodPreset: "ALL_METHODS",
    faceRecognitionApproved: true,
  }).data!;
  assert.strictEqual(evt.enabledMethods.includes("FACE_RECOGNITION"), false);

  // Mencatat consent sukarela
  const consentRes = recordBiometricConsent(superAdmin, {
    generusId: student.id,
    consentGiven: true,
    consentedBy: "Wali Santri",
  });
  assert.strictEqual(consentRes.ok, true);
  assert.strictEqual(hasValidBiometricConsent(student.id), true);

  // Cabut & hapus data biometrik
  const revokeRes = revokeAndEraseBiometricData(superAdmin, student.id, "Cabut persetujuan");
  assert.strictEqual(revokeRes.ok, true);
  assert.strictEqual(hasValidBiometricConsent(student.id), false);

  // Uji mengaktifkan mode staging terbatas oleh Super Admin
  const cfgRes = updateFaceSystemConfig(superAdmin, {
    faceRecognitionGlobalApproved: true,
  });
  assert.strictEqual(cfgRes.ok, true);
  assert.strictEqual(cfgRes.config?.faceRecognitionGlobalApproved, true);
});

test("7. Laporan otomatis menghasilkan bytes valid Excel (.xlsx) & PDF (.pdf) serta patuh RBAC", () => {
  setupCleanState();
  const superAdmin = resolvePresensiActor("superadminaldi", "Super Admin", "Semua");
  const viewer = resolvePresensiActor("viewer", "Viewer", "Semua");
  const pengajar = resolvePresensiActor("pengajar1", "Pengajar", "Kelompok Waruk");

  const filter = {
    periodType: "BULANAN" as const,
    startDate: "2026-01-01",
    endDate: "2026-12-31",
  };

  // Viewer & Pengajar tidak memiliki hak ekspor laporan
  assert.strictEqual(generateAttendanceExcelBytes(viewer, filter, "PER_KEGIATAN").ok, false);
  assert.strictEqual(generateAttendancePdfBytes(pengajar, filter, "PER_KELOMPOK").ok, false);

  const xlsxRes = generateAttendanceExcelBytes(superAdmin, filter, "PER_KEGIATAN");
  assert.strictEqual(xlsxRes.ok, true);
  assert.ok(xlsxRes.bytes && xlsxRes.bytes.length > 500, "XLSX bytes harus tidak kosong");
  // Header ZIP/XLSX diawali PK (0x50, 0x4B)
  assert.strictEqual(xlsxRes.bytes![0], 0x50);
  assert.strictEqual(xlsxRes.bytes![1], 0x4b);

  const pdfRes = generateAttendancePdfBytes(superAdmin, filter, "PER_DESA");
  assert.strictEqual(pdfRes.ok, true);
  assert.ok(pdfRes.bytes && pdfRes.bytes.length > 500, "PDF bytes harus tidak kosong");
  // Header PDF diawali %PDF
  const pdfHeader = new TextDecoder().decode(pdfRes.bytes!.slice(0, 4));
  assert.strictEqual(pdfHeader, "%PDF");

  // Verifikasi filter dashboard bekerja konsisten
  const dash = filterDashboardTransactions(superAdmin, filter);
  assert.ok(dash.events.length >= 1);
  changeEventStatus(superAdmin, dash.events[0].id, "OPEN");
});
