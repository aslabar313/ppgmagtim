import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  classifyDuplicateFaceCheck,
  findBestMatchFloat32,
  findDuplicateFaceOwner,
  inspectMatchDiagnosticFloat32,
  normalizeEmbedding,
} from "../src/lib/faceRecognitionEngine";
import {
  clearFaceTemplateCache,
  getInMemoryFloat32Templates,
  setFaceTemplatesInCache,
} from "../src/lib/faceTemplateCache";
import {
  getFaceEnrollments,
  getFaceProfiles,
  getFaceRegistrationStatus,
  purgeLocalBiometricsForGenerus,
  saveFaceEnrollments,
  saveFaceProfiles,
} from "../src/lib/faceStorage";
import {
  createJamaahRecord,
  deleteJamaahRecord,
  generateNextUniqueNis,
  getJamaahStore,
  resetJamaahStoreToSeed,
  resolveJamaahActor,
  restoreJamaahRecord,
} from "../src/lib/jamaah/jamaahService";
import {
  createOrUpdateEvent,
  recordUnifiedAttendance,
  resetPresensiStoreForTests,
  updateFaceSystemConfig,
} from "../src/lib/presensi/presensiService";
import { recordBiometricConsent } from "../src/lib/presensi/facePrivacyAdapter";
import { resolvePresensiActor } from "../src/lib/presensi/rbac";

function makeOrthogonalUnitVec(seedOffset: number): number[] {
  const vec = new Array<number>(128).fill(0);
  vec[seedOffset % 128] = 1;
  vec[(seedOffset + 31) % 128] = 0.25;
  return normalizeEmbedding(vec);
}

function makeNearbyUnitVec(base: number[], perturbationSeed: number, eps = 0.04): number[] {
  const vec = base.slice();
  vec[perturbationSeed % 128] += eps;
  return normalizeEmbedding(vec);
}

test("TEST 1: Pendaftaran wajah baru memisahkan 4 status duplikasi, menjaga Silvia & mengabaikan orphan g-1", () => {
  resetJamaahStoreToSeed();
  clearFaceTemplateCache();
  saveFaceProfiles([]);
  saveFaceEnrollments([]);

  const fullLandmarkFiles = [
    "face_landmark_68_model-weights_manifest.json",
    "face_landmark_68_model.bin",
  ];
  for (const file of fullLandmarkFiles) {
    const p = path.join(process.cwd(), "public", "models", file);
    assert.ok(fs.existsSync(p), `Full 68-point landmark model wajib tersedia: ${file}`);
  }

  const actor = resolveJamaahActor("superadminaldi");
  const silvia = createJamaahRecord(actor, {
    namaLengkap: "Silvia Rahma Nur Zahra",
    jenisKelamin: "Perempuan",
    tanggalLahir: "2019-05-10",
    kelompokId: "klp-1",
    namaOrangTua: "Wali Silvia",
    whatsappOrangTua: "081234567890",
  });
  const elTasha = createJamaahRecord(actor, {
    namaLengkap: "Eltasya Almahira Mecca",
    jenisKelamin: "Perempuan",
    tanggalLahir: "2023-10-12",
    kelompokId: "klp-1",
    namaOrangTua: "Aldi Ridho Biamto",
    whatsappOrangTua: "081234567891",
  });

  const silviaVec = makeOrthogonalUnitVec(5);
  const elTashaVec = makeOrthogonalUnitVec(60);
  const orphanVec = makeNearbyUnitVec(elTashaVec, 2, 0.02); // simulasi g-1 orphan mirip El Tasha

  // Hanya template milik generus aktif & valid boleh masuk ke kandidat duplikasi
  const activeOwners = new Set([silvia.id, elTasha.id]);
  const candidates = [
    { generusId: silvia.id, embedding: silviaVec, isActive: true, isOwnerValid: activeOwners.has(silvia.id) },
    { generusId: "g-1", embedding: orphanVec, isActive: true, isOwnerValid: activeOwners.has("g-1") },
  ];

  const dupElTasha = classifyDuplicateFaceCheck(elTashaVec, candidates, elTasha.id);
  assert.equal(dupElTasha.status, "UNREGISTERED");
  assert.equal(dupElTasha.matchedGenerusId, null);
  assert.equal(dupElTasha.activeCandidateCount, 1, "Orphan g-1 wajib diabaikan dari kandidat aktif");

  // Kemiripan tinggi terkalibrasi (jarak ~0.19) memicu STATUS 2 (henti sementara untuk pemeriksaan admin), BUKAN klaim identitas tanpa izin
  const verifiedSimilar = normalizeEmbedding(
    silviaVec.map((v, idx) => (idx === 20 ? 0.195 : v)),
  );
  const borderCheck = classifyDuplicateFaceCheck(
    verifiedSimilar,
    [{ generusId: silvia.id, embedding: silviaVec, isActive: true, isOwnerValid: true }],
    elTasha.id,
  );
  assert.equal(borderCheck.status, "POSSIBLE_OTHER_OWNER");
  assert.equal(borderCheck.isHighConfidenceMatch, false);
  assert.equal(borderCheck.needsAdminReview, true);
  assert.ok(borderCheck.message.includes("Pendaftaran dihentikan sementara untuk pemeriksaan admin"));

  // Zona normal anak berbeda (~0.245 — kasus Fariza/Tisha/Eltasya pada dlib 128-D) -> diizinkan mendaftar (UNREGISTERED)
  const childSpreadVec = normalizeEmbedding(
    silviaVec.map((v, idx) => (idx === 21 ? 0.245 : v)),
  );
  const childCheck = classifyDuplicateFaceCheck(
    childSpreadVec,
    [{ generusId: silvia.id, embedding: silviaVec, isActive: true, isOwnerValid: true }],
    elTasha.id,
  );
  assert.equal(childCheck.status, "UNREGISTERED");
  assert.equal(childCheck.matchedGenerusId, null);

  // Vektor rusak / tidak valid -> INCONCLUSIVE (bukan tuduhan identitas lain)
  const invalidCheck = classifyDuplicateFaceCheck(
    new Array(128).fill(0),
    [{ generusId: silvia.id, embedding: silviaVec, isActive: true, isOwnerValid: true }],
    elTasha.id,
  );
  assert.equal(invalidCheck.status, "INCONCLUSIVE");
});

test("TEST 2: Wajah yang sudah terdaftar pada identitas yang sama terdeteksi SAME_OWNER tanpa duplikasi", () => {
  const targetId = "g-el-tasha-test";
  const vec = makeOrthogonalUnitVec(44);
  const samePersonNoise = makeNearbyUnitVec(vec, 12, 0.05);

  const check = classifyDuplicateFaceCheck(
    samePersonNoise,
    [{ generusId: targetId, embedding: vec, isActive: true, isOwnerValid: true }],
    targetId,
  );
  assert.equal(check.status, "SAME_OWNER");
  assert.equal(check.matchedGenerusId, targetId);
  assert.equal(check.message, "Wajah ini sudah terdaftar pada biodata ini.");
  assert.equal(
    findDuplicateFaceOwner(samePersonNoise, [{ generusId: targetId, embedding: vec, isActive: true }], targetId),
    null,
    "Pemilik yang sama tidak boleh ditolak sebagai duplikat orang lain",
  );
});

test("TEST 3: Penghapusan biodata membersihkan cache biometrik lokal sehingga wajah langsung tidak terbaca lagi", () => {
  resetJamaahStoreToSeed();
  clearFaceTemplateCache();
  saveFaceProfiles([]);
  saveFaceEnrollments([]);

  const actor = resolveJamaahActor("superadminaldi");
  const aldi = createJamaahRecord(actor, {
    namaLengkap: "Aldi Ridho Biamtho Uji",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "1998-01-15",
    kelompokId: "klp-1",
    namaOrangTua: "Orang Tua Aldi",
    whatsappOrangTua: "081234560001",
  });
  const aldiVec = makeOrthogonalUnitVec(88);

  saveFaceProfiles([
    {
      id: "fp-aldi",
      generusId: aldi.id,
      registrationStatus: "BERHASIL_TERDAFTAR",
      modelVersion: "face-api-facenet-128d-v2",
      qualityScore: 92,
      livenessVerified: true,
      consentGiven: true,
      registeredAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ]);
  saveFaceEnrollments([
    {
      id: "fe-aldi",
      generusId: aldi.id,
      status: "active",
      modelVersion: "face-api-facenet-128d-v2",
      enrolledBy: "superadminaldi",
      consentAcknowledged: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ]);
  setFaceTemplatesInCache([
    {
      id: "ft-aldi",
      enrollmentId: "fe-aldi",
      generusId: aldi.id,
      embedding: aldiVec,
      qualityScore: 0.92,
      isActive: true,
      createdAt: new Date().toISOString(),
    },
  ]);

  assert.equal(getFaceRegistrationStatus(aldi.id), "BERHASIL_TERDAFTAR");

  // Hapus biodata & bersihkan cache biometrik
  deleteJamaahRecord(actor, { generusId: aldi.id, reason: "Data uji penghapusan" });
  purgeLocalBiometricsForGenerus(aldi.id, "Data uji penghapusan");

  assert.equal(getFaceRegistrationStatus(aldi.id), "BELUM_TERDAFTAR");
  assert.equal(getFaceProfiles().some((p) => p.generusId === aldi.id), false);
  assert.equal(getFaceEnrollments().some((e) => e.generusId === aldi.id), false);
  assert.equal(getInMemoryFloat32Templates().some((t) => t.generusId === aldi.id), false);

  const dupAfterDelete = classifyDuplicateFaceCheck(
    aldiVec,
    getInMemoryFloat32Templates().map((t) => ({
      generusId: t.generusId,
      vector: t.vector,
      isActive: true,
    })),
    "g-new-aldi",
  );
  assert.equal(dupAfterDelete.status, "UNREGISTERED");
});

test("TEST 4: NIS generator tahan penghapusan/benturan dan pemulihan biodata mempertahankan ID & NIS lama", () => {
  resetJamaahStoreToSeed();
  const actor = resolveJamaahActor("superadminaldi");

  const nextAfter1000 = generateNextUniqueNis(getJamaahStore().jamaah, 2026, ["NIS-20261000"]);
  assert.equal(nextAfter1000, "NIS-20261001");

  const created = createJamaahRecord(actor, {
    namaLengkap: "Uji Restore Generus",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2010-08-17",
    kelompokId: "klp-1",
    namaOrangTua: "Wali Uji",
    whatsappOrangTua: "081234560002",
  });
  const originalId = created.id;
  const originalNis = created.nisInternal;

  const { deletedRecord } = deleteJamaahRecord(actor, {
    generusId: originalId,
    reason: "Uji hapus sementara",
  });
  assert.equal(deletedRecord.isDeleted, true);

  // Membuat data baru tidak boleh bentrok dengan NIS lama maupun menghasilkan length+1
  const createdAfterDelete = createJamaahRecord(actor, {
    namaLengkap: "Generus Baru Pasca Hapus",
    jenisKelamin: "Perempuan",
    tanggalLahir: "2012-03-04",
    kelompokId: "klp-1",
    namaOrangTua: "Wali Baru",
    whatsappOrangTua: "081234560003",
  });
  assert.notEqual(createdAfterDelete.nisInternal, originalNis);

  // Pemulihan mempertahankan ID internal & NIS asli + mencatat mutasi RESTORE
  const restored = restoreJamaahRecord(actor, {
    restoredRecord: deletedRecord,
    reason: "Pemulihan biodata uji",
  });
  assert.equal(restored.restoredRecord.id, originalId);
  assert.equal(restored.restoredRecord.nisInternal, originalNis);
  assert.equal(restored.restoredRecord.isDeleted, false);
  assert.equal(restored.mutation.mutationType, "RESTORE");
});

test("TEST 5 & TEST 6: Pengenalan 1:N mengenali pemilik valid dan menolak wajah tidak terdaftar", () => {
  resetJamaahStoreToSeed();
  resetPresensiStoreForTests();
  clearFaceTemplateCache();

  const actor = resolveJamaahActor("superadminaldi");
  const ownerA = createJamaahRecord(actor, {
    namaLengkap: "Generus Valid Presensi",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2011-06-11",
    kelompokId: "klp-1",
    namaOrangTua: "Bapak Valid",
    whatsappOrangTua: "081234560004",
  });
  const vecA = makeOrthogonalUnitVec(75);
  const vecUnknown = makeOrthogonalUnitVec(111);

  setFaceTemplatesInCache([
    {
      id: "ft-owner-a",
      enrollmentId: "fe-owner-a",
      generusId: ownerA.id,
      embedding: vecA,
      qualityScore: 0.94,
      isActive: true,
      createdAt: new Date().toISOString(),
    },
  ]);

  const templates = getInMemoryFloat32Templates(new Set([ownerA.id]));
  const match = findBestMatchFloat32(makeNearbyUnitVec(vecA, 5, 0.03), templates, 0.44, 0.04);
  assert.ok(match);
  assert.equal(match?.generusId, ownerA.id);

  // Catat presensi menggunakan ID Generus yang dikenali
  const presensiActor = resolvePresensiActor("superadminaldi");
  updateFaceSystemConfig(presensiActor, { faceRecognitionGlobalApproved: true });
  const evtRes = createOrUpdateEvent(presensiActor, {
    namaKegiatan: "Pengajian Caberawit",
    activityTypeId: "cat-klp-07",
    tanggal: "2026-12-15",
    waktuMulai: "16:00",
    waktuSelesai: "17:30",
    toleransiMenit: 10,
    lokasi: "Masjid Karas",
    cakupan: "KELOMPOK",
    kelompokName: "Kelompok Karas",
    sasaranKategori: ["Caberawit", "Pra Remaja", "Muda-mudi"],
    methodPreset: "ALL_METHODS",
    faceRecognitionApproved: true,
    status: "ACTIVE",
  });
  assert.equal(evtRes.ok, true);
  assert.ok(evtRes.data?.id);

  recordBiometricConsent(presensiActor, {
    generusId: ownerA.id,
    consentGiven: true,
    consentedBy: "Bapak Valid",
  });

  const attendanceRes = recordUnifiedAttendance(presensiActor, {
    eventId: evtRes.data!.id,
    participantId: match!.generusId,
    method: "FACE_RECOGNITION",
    waktuTap: "16:05",
    validationMetadata: { confidenceScore: match!.confidence, livenessVerified: true },
    deviceInfo: "node-test-suite",
  });
  assert.equal(attendanceRes.ok, true);
  assert.equal(attendanceRes.transaction?.participantId, ownerA.id);

  // TEST 6: Wajah tidak terdaftar tidak boleh memalsukan identitas atau mencatat presensi
  assert.equal(findBestMatchFloat32(vecUnknown, templates, 0.44, 0.04), null);
  const unknownDiag = inspectMatchDiagnosticFloat32(vecUnknown, templates, 0.44, 0.04);
  assert.equal(unknownDiag.matched, false);
  assert.equal(unknownDiag.matchedGenerusId ?? null, null);
  assert.equal(unknownDiag.rejectionCode, "DISTANCE_ABOVE_THRESHOLD");
});

test("TEST 7: Migrasi SQL non-destruktif & verifikasi kontrak server anti-orphan dan NIS", () => {
  const migrationSql = fs.readFileSync(
    path.join(process.cwd(), "supabase/migrations/20261216_biometric_lifecycle_and_nis_sequence.sql"),
    "utf8",
  );
  const rollbackSql = fs.readFileSync(
    path.join(process.cwd(), "docs/biometric_nis_rollback.sql"),
    "utf8",
  );
  const faceSyncSource = fs.readFileSync(
    path.join(process.cwd(), "src/routes/api/face-sync.ts"),
    "utf8",
  );
  const jamaahSyncSource = fs.readFileSync(
    path.join(process.cwd(), "src/routes/api/jamaah-sync.ts"),
    "utf8",
  );

  assert.match(migrationSql, /CREATE SEQUENCE IF NOT EXISTS public\.generus_nis_seq/);
  assert.match(migrationSql, /CREATE OR REPLACE FUNCTION public\.next_generus_nis/);
  assert.match(migrationSql, /trg_generus_biometric_soft_delete/);
  assert.doesNotMatch(migrationSql, /TRUNCATE|DROP TABLE|DELETE FROM public\.presensi/i);
  assert.match(rollbackSql, /DROP TRIGGER IF EXISTS trg_generus_biometric_soft_delete/);

  // Verifikasi server face-sync wajib menyaring hanya pemilik aktif (menolak orphan & deleted)
  assert.match(faceSyncSource, /const activeJamaahById = new Map/);
  assert.match(faceSyncSource, /classifyDuplicateFaceCheck/);
  assert.match(faceSyncSource, /readBackVerified: true/);

  // Verifikasi jamaah-sync membersihkan biometrik saat DELETE_JAMAAH dan mendukung RESTORE_JAMAAH
  assert.match(jamaahSyncSource, /cleanupGenerusBiometricsInSupabase/);
  assert.match(jamaahSyncSource, /case "RESTORE_JAMAAH":/);
  assert.match(jamaahSyncSource, /allocateNextUniqueNisOnServer/);
});
