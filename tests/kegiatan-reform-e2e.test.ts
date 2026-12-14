import test from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";

import { getJamaahStore, resetJamaahStoreToSeed } from "../src/lib/jamaah/jamaahService";
import {
  canActorAccessKelompok,
  canActorManageEvent,
  canActorOperateEventAttendance,
  resolvePresensiActor,
} from "../src/lib/presensi/rbac";
import {
  changeEventStatus,
  createOrUpdateEvent,
  deleteActivityType,
  filterDashboardTransactions,
  getAllowedOrganizationScopesForActor,
  getPresensiStore,
  listApprovalRequests,
  listScopedCatalogForActor,
  recordUnifiedAttendance,
  resetPresensiStoreForTests,
  resolveEventTargetParticipants,
  reviewApprovalRequest,
  rollbackLocalTransaction,
  saveActivityType,
  updateFaceSystemConfig,
} from "../src/lib/presensi/presensiService";
import { recordBiometricConsent } from "../src/lib/presensi/facePrivacyAdapter";
import {
  generateAttendanceExcelBytes,
  generateAttendancePdfBytes,
} from "../src/lib/presensi/reportExporter";
import {
  authenticateLoginAndIssueCookie,
  resolveAuthenticatedRequestUser,
} from "../src/lib/serverAuth";
import { Route as PresensiSyncRoute } from "../src/routes/api/presensi-sync";

function setupCleanState() {
  resetJamaahStoreToSeed();
  resetPresensiStoreForTests();
}

function getKelompokByName(name: string) {
  const store = getJamaahStore();
  const klp = store.kelompoks.find(
    (k) => k.namaKelompok.toLowerCase() === name.toLowerCase(),
  );
  const desa = klp ? store.desas.find((d) => d.id === klp.desaId) : undefined;
  return { klp, desa };
}

test("Skenario 1: Admin Kelompok Karas - Katalog Kelompok (13 item), auto-fill scope, aktivasi rutin tanpa approval Superadmin & presensi Face Scan", () => {
  setupCleanState();
  const karasAdmin = resolvePresensiActor("adminkaras1", "Admin Kelompok", "Kelompok Karas");
  assert.strictEqual(karasAdmin.roleLevel, "ADMIN_KELOMPOK");
  assert.strictEqual(karasAdmin.kelompokName, "Kelompok Karas");

  // 1a. Scope & katalog hanya untuk Kelompok (7 utama + 6 kegiatan lainnya disetujui Superadmin)
  assert.deepStrictEqual(getAllowedOrganizationScopesForActor(karasAdmin), ["KELOMPOK"]);
  const kelompokCatalog = listScopedCatalogForActor(karasAdmin);
  assert.strictEqual(kelompokCatalog.length, 13);
  assert.ok(
    kelompokCatalog.every(
      (c) => c.tingkatOrganisasi === "KELOMPOK" || c.allowedScopes?.includes("KELOMPOK"),
    ),
  );
  const expectedNames = [
    "Sambung Kelompok",
    "Musyawarah Kelompok",
    "Sambung Teks Kelompok",
    "Musyawarah MTMS",
    "Musyawarah Lima Unsur",
    "Musyawarah dengan Guru",
    "Pengajian Caberawit",
    "Pengajian Muda-Mudi",
    "Sambung Caberawit",
    "Sambung Muda-Mudi",
    "Pengajian Kemandirian",
    "Pengajian Ibu-Ibu",
    "Pengajian Asrama Bukhori",
  ];
  for (const nama of expectedNames) {
    assert.ok(
      kelompokCatalog.some((c) => c.nama === nama),
      `Katalog kelompok harus memuat '${nama}'`,
    );
  }

  // Admin Kelompok meminta katalog DESA/DAERAH tetap dipaksa kembali ke KELOMPOK
  const forcedDesaCatalog = listScopedCatalogForActor(karasAdmin, "DESA");
  assert.ok(forcedDesaCatalog.every((c) => c.tingkatOrganisasi === "KELOMPOK"));

  // 1b. Admin Kelompok Karas membuat kegiatan rutin (Pengajian Caberawit) dan langsung aktif tanpa approval
  const caberawitCat = kelompokCatalog.find((c) => c.nama === "Pengajian Caberawit")!;
  const created = createOrUpdateEvent(karasAdmin, {
    activityTypeId: caberawitCat.id,
    tanggal: "2026-12-03",
    waktuMulai: "15:30",
    waktuSelesai: "17:00",
    lokasi: "Masjid Al-Ikhlas Karas",
    cakupan: "DESA", // coba eskalasi ke DESA, server/service harus menolak atau mengunci ke KELOMPOK
    desaName: "Desa Utara", // coba spoof desa lain
    kelompokName: "Kelompok Kembangan", // coba spoof kelompok lain
    sasaranKategori: ["Caberawit"],
    methodPreset: "MANUAL_FACE",
    status: "ACTIVE",
  });
  // Cakupan DESA dan catalog tidak cocok ditolak saat input cakupan="DESA"
  assert.strictEqual(created.ok, false);

  // Spoofing kelompok lain dari role Admin Kelompok harus DITOLAK eksplisit!
  const spoofKelompokAttempt = createOrUpdateEvent(karasAdmin, {
    activityTypeId: caberawitCat.id,
    tanggal: "2026-12-03",
    waktuMulai: "15:30",
    waktuSelesai: "17:00",
    lokasi: "Masjid Kembangan",
    cakupan: "KELOMPOK",
    kelompokName: "Kelompok Kembangan",
    sasaranKategori: ["Caberawit"],
    methodPreset: "MANUAL_FACE",
    status: "READY",
  });
  assert.strictEqual(spoofKelompokAttempt.ok, false);

  // Jika field scope tidak dikirim (auto-fill dari akun terautentikasi), otomatis mengisi Kelompok Karas & desanya
  const validCreated = createOrUpdateEvent(karasAdmin, {
    activityTypeId: caberawitCat.id,
    tanggal: "2026-12-03",
    waktuMulai: "15:30",
    waktuSelesai: "17:00",
    lokasi: "Masjid Al-Ikhlas Karas",
    cakupan: "KELOMPOK",
    sasaranKategori: ["Caberawit"],
    methodPreset: "MANUAL_FACE",
    status: "READY",
  });
  assert.strictEqual(validCreated.ok, true, validCreated.error);
  assert.ok(validCreated.data);
  const { desa: karasDesa } = getKelompokByName("Kelompok Karas");
  assert.strictEqual(validCreated.data.cakupan, "KELOMPOK");
  assert.strictEqual(validCreated.data.kelompokName, "Kelompok Karas");
  assert.strictEqual(validCreated.data.desaName, karasDesa?.nama);
  assert.strictEqual(validCreated.data.namaKegiatan, "Pengajian Caberawit");
  assert.strictEqual(validCreated.data.catalogSnapshotNama, "Pengajian Caberawit");
  assert.strictEqual(validCreated.data.requiresApproval, false);
  assert.strictEqual(validCreated.data.approvalStatus, "NOT_REQUIRED");

  // Aktivasi oleh Admin Kelompok sendiri tanpa persetujuan Superadmin
  const activated = changeEventStatus(karasAdmin, validCreated.data.id, "ACTIVE");
  assert.strictEqual(activated.ok, true);
  assert.strictEqual(activated.data?.status, "ACTIVE");
  assert.strictEqual(activated.data?.activatedBy, "adminkaras1");

  // 1c. Scan Wajah langsung dapat dijalankan pada kegiatan rutin ini
  const targets = resolveEventTargetParticipants(activated.data!);
  assert.ok(targets.length > 0, "Harus ada peserta Caberawit di Kelompok Karas");
  const participant = targets[0];
  recordBiometricConsent(karasAdmin, {
    generusId: participant.id,
    consentGiven: true,
    consentedBy: participant.namaLengkap,
  });

  const faceRes = recordUnifiedAttendance(karasAdmin, {
    eventId: activated.data!.id,
    participantId: participant.id,
    method: "FACE_RECOGNITION",
    status: "HADIR",
    validationMetadata: {
      confidenceScore: 91,
      livenessVerified: true,
    },
  });
  assert.strictEqual(faceRes.ok, true, faceRes.error);
  assert.strictEqual(faceRes.transaction?.attendanceMethod, "FACE_RECOGNITION");
  assert.strictEqual(faceRes.transaction?.namaKelompokAtTime, "Kelompok Karas");
});

test("Skenario 2: Admin Desa - Katalog Desa (8 item), blokir kegiatan kelompok lain/desa lain & pantau kelompok sedesa", () => {
  setupCleanState();
  const adminDesaSelatan = resolvePresensiActor("desaselatan1", "Admin Desa", "Desa Selatan");
  assert.deepStrictEqual(getAllowedOrganizationScopesForActor(adminDesaSelatan), ["DESA"]);

  const desaCatalog = listScopedCatalogForActor(adminDesaSelatan);
  assert.strictEqual(desaCatalog.length, 8);
  assert.ok(
    desaCatalog.every(
      (c) => c.tingkatOrganisasi === "DESA" || c.allowedScopes?.includes("DESA"),
    ),
  );
  for (const nama of [
    "Pengajian Umum Desa",
    "Pengajian Ibu-Ibu Desa",
    "Pengajian Muda-Mudi Desa",
    "Pengajian 4S Desa",
    "Musyawarah PPG",
    "Musyawarah Desa",
    "Pengajian MPS Desa",
    "Pengajian Asrama Bukhori",
  ]) {
    assert.ok(desaCatalog.some((c) => c.nama === nama));
  }

  // Admin Desa tidak bisa memakai katalog khusus KELOMPOK saja
  const kelompokCat = getPresensiStore().activityTypes.find(
    (c) => c.id === "cat-klp-01",
  )!;
  const crossTierAttempt = createOrUpdateEvent(adminDesaSelatan, {
    activityTypeId: kelompokCat.id,
    tanggal: "2026-12-03",
    waktuMulai: "19:00",
    waktuSelesai: "20:30",
    lokasi: "Balai Desa",
    cakupan: "DESA",
    sasaranKategori: ["Muda-mudi"],
    methodPreset: "MANUAL_ONLY",
  });
  assert.strictEqual(crossTierAttempt.ok, false);

  // Spoof desa lain ditolak secara eksplisit oleh Admin Desa
  const spoofDesaAttempt = createOrUpdateEvent(adminDesaSelatan, {
    activityTypeId: desaCatalog[0].id,
    tanggal: "2026-12-03",
    waktuMulai: "19:00",
    waktuSelesai: "21:00",
    lokasi: "Masjid Desa Utara",
    cakupan: "DESA",
    desaName: "Desa Utara",
    sasaranKategori: ["Caberawit", "Pra Remaja", "Muda-mudi"],
    methodPreset: "MANUAL_RFID",
    status: "ACTIVE",
  });
  assert.strictEqual(spoofDesaAttempt.ok, false);

  // Admin Desa bisa membuat kegiatan Desa miliknya sendiri (auto-fill Desa Selatan)
  const createdDesaEvt = createOrUpdateEvent(adminDesaSelatan, {
    activityTypeId: desaCatalog[0].id,
    tanggal: "2026-12-03",
    waktuMulai: "19:00",
    waktuSelesai: "21:00",
    lokasi: "Masjid Induk Desa Selatan",
    cakupan: "DESA",
    sasaranKategori: ["Caberawit", "Pra Remaja", "Muda-mudi"],
    methodPreset: "MANUAL_RFID",
    status: "ACTIVE",
  });
  assert.strictEqual(createdDesaEvt.ok, true, createdDesaEvt.error);
  assert.strictEqual(createdDesaEvt.data?.desaName, "Desa Selatan");

  // Tidak boleh mengakses kelompok yang berada di desa lain (termasuk bila client memalsukan targetDesa)
  const otherVillageKlp = getJamaahStore().kelompoks.find(
    (k) =>
      getJamaahStore().desas.find((d) => d.id === k.desaId)?.nama !== "Desa Selatan",
  )!;
  assert.strictEqual(
    canActorAccessKelompok(adminDesaSelatan, otherVillageKlp.namaKelompok, "Desa Selatan"),
    false,
  );
  // Boleh akses kelompok dalam Desa Selatan (jika ada di seed)
  const selatanKlp = getJamaahStore().kelompoks.find(
    (k) =>
      getJamaahStore().desas.find((d) => d.id === k.desaId)?.nama === "Desa Selatan",
  );
  if (selatanKlp) {
    assert.strictEqual(
      canActorAccessKelompok(adminDesaSelatan, selatanKlp.namaKelompok),
      true,
    );
  }
});

test("Skenario 3: Admin Daerah - Katalog Daerah (10 item unik) & monitoring lintas desa", () => {
  setupCleanState();
  const adminDaerah = resolvePresensiActor("daerah1", "Admin Daerah", "Daerah Magetan Timur");
  assert.deepStrictEqual(getAllowedOrganizationScopesForActor(adminDaerah), ["DAERAH"]);

  const daerahCatalog = listScopedCatalogForActor(adminDaerah);
  assert.strictEqual(daerahCatalog.length, 10);
  assert.ok(
    daerahCatalog.every(
      (c) => c.tingkatOrganisasi === "DAERAH" || c.allowedScopes?.includes("DAERAH"),
    ),
  );

  // Pastikan Pengajian Ibu-Ibu Daerah tidak duplikat
  const ibuIbuMatches = daerahCatalog.filter((c) => c.nama === "Pengajian Ibu-Ibu Daerah");
  assert.strictEqual(ibuIbuMatches.length, 1);

  const createdDaerahEvt = createOrUpdateEvent(adminDaerah, {
    activityTypeId: daerahCatalog[0].id,
    tanggal: "2026-12-05",
    waktuMulai: "08:00",
    waktuSelesai: "11:30",
    lokasi: "Aula Masjid Daerah",
    cakupan: "DAERAH",
    sasaranKategori: ["Muda-mudi", "Jama'ah Dewasa"],
    methodPreset: "ALL_METHODS",
    status: "ACTIVE",
  });
  assert.strictEqual(createdDaerahEvt.ok, true);
  assert.strictEqual(createdDaerahEvt.data?.namaKegiatan, "Pengajian Umum Daerah");
  assert.strictEqual(createdDaerahEvt.data?.cakupan, "DAERAH");
});

test("Skenario 4: Superadmin - Pilih tingkat (Kelompok/Desa/Daerah), CRUD Katalog, blokir hapus yg sudah dipakai, & approval permohonan kegiatan khusus", () => {
  setupCleanState();
  const superadmin = resolvePresensiActor("superadminaldi", "Super Admin", "Semua");
  const karasAdmin = resolvePresensiActor("adminkaras1", "Admin Kelompok", "Kelompok Karas");

  assert.deepStrictEqual(getAllowedOrganizationScopesForActor(superadmin), [
    "KELOMPOK",
    "DESA",
    "DAERAH",
  ]);
  assert.strictEqual(listScopedCatalogForActor(superadmin, "KELOMPOK").length, 13);
  assert.strictEqual(listScopedCatalogForActor(superadmin, "DESA").length, 8);
  assert.strictEqual(listScopedCatalogForActor(superadmin, "DAERAH").length, 10);

  // 4a. Tambah jenis kegiatan khusus baru yang butuh approval Superadmin
  const newCat = saveActivityType(superadmin, {
    kode: "KLP-KHUSUS-01",
    nama: "Asrama Liburan Khusus",
    tingkatOrganisasi: "KELOMPOK",
    kategori: "KEGIATAN_LAINNYA",
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "FACE_RECOGNITION"],
    defaultToleransiMenit: 15,
    urutan: 11,
    requiresSpecialApproval: true,
    isActive: true,
  });
  assert.strictEqual(newCat.ok, true);
  assert.ok(newCat.data);

  // 4b. Admin Kelompok mengajukan kegiatan khusus -> masuk antrian approval & status tetap DRAFT
  const specialEvt = createOrUpdateEvent(karasAdmin, {
    activityTypeId: newCat.data!.id,
    tanggal: "2026-12-10",
    waktuMulai: "07:00",
    waktuSelesai: "16:00",
    lokasi: "Masjid Karas",
    cakupan: "KELOMPOK",
    sasaranKategori: ["Pra Remaja", "Muda-mudi"],
    methodPreset: "MANUAL_FACE",
    status: "ACTIVE", // mencoba bypass approval, harus diturunkan ke DRAFT + PENDING
    alasanPermohonan: "Asrama liburan semester cabang Karas selama 3 hari",
  });
  assert.strictEqual(specialEvt.ok, true);
  assert.strictEqual(specialEvt.data?.status, "DRAFT");
  assert.strictEqual(specialEvt.data?.requiresApproval, true);
  assert.strictEqual(specialEvt.data?.approvalStatus, "PENDING");
  assert.ok(specialEvt.approvalRequest);

  // Admin Kelompok mencoba mengaktifkan sebelum disetujui -> ditolak!
  const blockedActivate = changeEventStatus(karasAdmin, specialEvt.data!.id, "ACTIVE");
  assert.strictEqual(blockedActivate.ok, false);

  // Hapus katalog yang sudah dipakai di event -> harus dialihkan ke SOFT DELETE (nonaktif & diarsipkan) tanpa menghapus riwayat
  const deleteSoft = deleteActivityType(superadmin, newCat.data!.id);
  assert.strictEqual(deleteSoft.ok, true);
  assert.strictEqual(deleteSoft.softDeleted, true);
  assert.strictEqual(deleteSoft.data?.isDeleted, true);
  assert.strictEqual(deleteSoft.data?.isActive, false);

  // Snapshot nama kegiatan tetap terjaga meski nama katalog diubah Superadmin
  const renamedCat = saveActivityType(superadmin, {
    id: newCat.data!.id,
    kode: "KLP-KHUSUS-01",
    nama: "Asrama Liburan Nasional",
    tingkatOrganisasi: "KELOMPOK",
    kategori: "KEGIATAN_LAINNYA",
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "FACE_RECOGNITION"],
    defaultToleransiMenit: 15,
    urutan: 11,
    requiresSpecialApproval: true,
    isActive: true,
  });
  assert.strictEqual(renamedCat.ok, true);
  const storedEvtAfterRename = getPresensiStore().events.find(
    (e) => e.id === specialEvt.data!.id,
  )!;
  assert.strictEqual(storedEvtAfterRename.catalogSnapshotNama, "Asrama Liburan Khusus");

  // 4c. Superadmin menyetujui permohonan di Dashboard Monitoring & Permohonan
  const pendingReqs = listApprovalRequests(superadmin, "PENDING");
  assert.ok(pendingReqs.some((r) => r.id === specialEvt.approvalRequest!.id));
  const approved = reviewApprovalRequest(
    superadmin,
    specialEvt.approvalRequest!.id,
    "APPROVED",
    "Disetujui untuk pelaksanaan di Masjid Karas.",
  );
  assert.strictEqual(approved.ok, true);

  // Setelah disetujui, status kegiatan berubah ke READY dan dapat diaktifkan
  const nowActive = changeEventStatus(karasAdmin, specialEvt.data!.id, "ACTIVE");
  assert.strictEqual(nowActive.ok, true);
  assert.strictEqual(nowActive.data?.status, "ACTIVE");
});

test("Skenario 5: Security API Manipulation Prevention (401 unauth, 403 cross-scope/cross-tier & rollback sinkronisasi)", async () => {
  setupCleanState();
  const handlers = PresensiSyncRoute.options.server!.handlers as unknown as {
    POST: (ctx: { request: Request }) => Promise<Response>;
  };
  const postHandler = handlers.POST;

  // 5a. Request tanpa cookie/session token harus ditolak 401 walau body memalsukan username=superadminaldi
  const unauthReq = new Request("http://localhost/api/presensi-sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "SAVE_EVENT",
      username: "superadminaldi",
      eventInput: {
        activityTypeId: "cat-drh-01",
        tanggal: "2026-12-03",
        waktuMulai: "08:00",
        waktuSelesai: "10:00",
        lokasi: "Aula",
        cakupan: "DAERAH",
        sasaranKategori: ["Muda-mudi"],
        methodPreset: "MANUAL_ONLY",
      },
    }),
  });
  const unauthResp = await postHandler({ request: unauthReq } as never);
  assert.strictEqual(unauthResp.status, 401);

  // 5b. Login resmi sebagai Admin Kelompok Karas mendapat signed HttpOnly cookie
  const loginRes = authenticateLoginAndIssueCookie("adminkaras1", "admin123");
  assert.strictEqual(loginRes.ok, true);
  assert.ok(loginRes.setCookieHeader);
  const cookiePair = loginRes.setCookieHeader.split(";")[0];

  const verifiedUser = resolveAuthenticatedRequestUser(
    new Request("http://localhost/api/presensi-sync", {
      headers: { Cookie: cookiePair },
    }),
  );
  assert.strictEqual(verifiedUser?.username, "adminkaras1");

  // 5c. Admin Kelompok Karas mengirim payload SAVE_EVENT bertingkat DESA/DAERAH sambil memalsukan username=superadminaldi -> ditolak 403!
  const spoofedReq = new Request("http://localhost/api/presensi-sync", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookiePair,
    },
    body: JSON.stringify({
      action: "SAVE_EVENT",
      username: "superadminaldi",
      eventInput: {
        activityTypeId: "cat-drh-01",
        tanggal: "2026-12-03",
        waktuMulai: "08:00",
        waktuSelesai: "10:00",
        lokasi: "Aula Daerah",
        cakupan: "DAERAH",
        sasaranKategori: ["Muda-mudi"],
        methodPreset: "MANUAL_ONLY",
      },
    }),
  });
  const spoofedResp = await postHandler({ request: spoofedReq } as never);
  assert.strictEqual(spoofedResp.status, 403);

  // 5d. Rollback transaksi lokal saat server sync gagal (tidak meninggalkan data hantu)
  const karasAdmin = resolvePresensiActor("adminkaras1", "Admin Kelompok", "Kelompok Karas");
  const evt = createOrUpdateEvent(karasAdmin, {
    activityTypeId: "cat-klp-07",
    tanggal: "2026-12-03",
    waktuMulai: "15:00",
    waktuSelesai: "17:00",
    lokasi: "Masjid Karas",
    cakupan: "KELOMPOK",
    sasaranKategori: ["Caberawit"],
    methodPreset: "MANUAL_ONLY",
    status: "ACTIVE",
  }).data!;
  const targets = resolveEventTargetParticipants(evt);
  const att = recordUnifiedAttendance(karasAdmin, {
    eventId: evt.id,
    participantId: targets[0].id,
    method: "MANUAL",
    statusKehadiran: "HADIR",
  });
  assert.strictEqual(att.ok, true);
  assert.ok(att.transaction);
  rollbackLocalTransaction(att.transaction!.idempotencyKey);
  const existsAfterRollback = getPresensiStore().transactions.some(
    (t) => t.idempotencyKey === att.transaction!.idempotencyKey,
  );
  assert.strictEqual(existsAfterRollback, false);

  // 5e. Face Recognition toggle off oleh Superadmin memblokir scan di event aktif
  const superadmin = resolvePresensiActor("superadminaldi", "Super Admin", "Semua");
  updateFaceSystemConfig(superadmin, { faceRecognitionGlobalApproved: false });
  const blockedFace = recordUnifiedAttendance(karasAdmin, {
    eventId: evt.id,
    participantId: targets[0].id,
    method: "FACE_RECOGNITION",
    statusKehadiran: "HADIR",
    validationMetadata: { faceConfidence: 0.9, livenessPassed: true },
  });
  assert.strictEqual(blockedFace.ok, false);
  // Admin Desa tidak bisa mengelola event milik Kelompok secara langsung
  const desaSelatan = resolvePresensiActor("desaselatan1", "Admin Desa", "Desa Selatan");
  assert.strictEqual(canActorManageEvent(desaSelatan, evt), false);
  assert.strictEqual(canActorOperateEventAttendance(karasAdmin, evt), true);
});

test("Skenario 6: Reporting A-G, denominator multi-event akurat, & real Excel/PDF export", () => {
  setupCleanState();
  const karasAdmin = resolvePresensiActor("adminkaras1", "Admin Kelompok", "Kelompok Karas");
  const evt1 = createOrUpdateEvent(karasAdmin, {
    activityTypeId: "cat-klp-07",
    tanggal: "2027-01-15",
    waktuMulai: "15:00",
    waktuSelesai: "16:30",
    lokasi: "Masjid Karas",
    cakupan: "KELOMPOK",
    sasaranKategori: ["Caberawit"],
    methodPreset: "MANUAL_ONLY",
    status: "ACTIVE",
  }).data!;
  const evt2 = createOrUpdateEvent(karasAdmin, {
    activityTypeId: "cat-klp-08",
    tanggal: "2027-01-15",
    waktuMulai: "19:30",
    waktuSelesai: "21:00",
    lokasi: "Masjid Karas",
    cakupan: "KELOMPOK",
    sasaranKategori: ["Muda-mudi"],
    methodPreset: "MANUAL_ONLY",
    status: "ACTIVE",
  }).data!;

  const t1 = resolveEventTargetParticipants(evt1);
  const t2 = resolveEventTargetParticipants(evt2);
  if (t1.length > 0) {
    recordUnifiedAttendance(karasAdmin, {
      eventId: evt1.id,
      participantId: t1[0].id,
      method: "MANUAL",
      status: "HADIR",
    });
  }
  if (t2.length > 0) {
    recordUnifiedAttendance(karasAdmin, {
      eventId: evt2.id,
      participantId: t2[0].id,
      method: "MANUAL",
      status: "HADIR",
    });
  }

  const filter = {
    startDate: "2027-01-15",
    endDate: "2027-01-15",
    periodType: "HARIAN" as const,
    kelompokName: "Kelompok Karas",
  };
  const dash = filterDashboardTransactions(karasAdmin, filter);
  // Denominator multi-event pada tanggal yg sama harus menjumlahkan sasaran tiap event, bukan di-deduplikasi lintas kegiatan
  assert.strictEqual(dash.summary.totalTarget, t1.length + t2.length);
  assert.ok(dash.summary.persentaseKehadiran <= 100);

  const excelRes = generateAttendanceExcelBytes(karasAdmin, filter, "PER_KELOMPOK");
  assert.strictEqual(excelRes.ok, true);
  assert.ok(excelRes.bytes && excelRes.bytes.length > 500);
  const wb = XLSX.read(excelRes.bytes, { type: "array" });
  assert.ok(wb.SheetNames.includes("Ringkasan Eksekutif"));
  assert.ok(wb.SheetNames.includes("Rekap Wilayah"));
  assert.ok(wb.SheetNames.includes("Lampiran Detail"));
  const summarySheetText = JSON.stringify(XLSX.utils.sheet_to_json(wb.Sheets["Ringkasan Eksekutif"]));
  assert.ok(summarySheetText.includes("IDENTITAS LAPORAN") || summarySheetText.includes("RINGKASAN"));

  const pdfRes = generateAttendancePdfBytes(karasAdmin, filter, "PER_KELOMPOK");
  assert.strictEqual(pdfRes.ok, true);
  assert.ok(pdfRes.bytes && pdfRes.bytes.length > 1000);
});
