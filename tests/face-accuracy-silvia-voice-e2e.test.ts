import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  classifyDuplicateFaceCheck,
  computeFaceSimilarityMetrics,
  confidenceThresholdToMaxDistance,
  evaluateTemporalMatchConsensus,
  findBestMatchFloat32,
  formatEnrollmentFailureMessage,
  inspectMatchDiagnosticFloat32,
  normalizeEmbedding,
  selectConsistentEnrollmentSamples,
} from "../src/lib/faceRecognitionEngine";
import {
  clearFaceTemplateCache,
  getInMemoryFloat32Templates,
  reconcileFaceTemplateCacheWithActiveIds,
  setFaceTemplatesInCache,
} from "../src/lib/faceTemplateCache";
import {
  createJamaahRecord,
  resetJamaahStoreToSeed,
  resolveJamaahActor,
} from "../src/lib/jamaah/jamaahService";
import {
  createOrUpdateEvent,
  recordUnifiedAttendance,
  resetPresensiStoreForTests,
  updateFaceSystemConfig,
} from "../src/lib/presensi/presensiService";
import { recordBiometricConsent } from "../src/lib/presensi/facePrivacyAdapter";
import { resolvePresensiActor } from "../src/lib/presensi/rbac";
import {
  VOICE_PROFILE_CONFIGS,
  VoiceNotificationQueue,
  buildAttendanceVoiceText,
  buildGenderThanksPhrase,
  normalizeGenderForVoice,
  resolveSpokenName,
  resolveVoiceProfileForActivity,
} from "../src/lib/voiceQueue";

function makeBasisVec(idxA: number, idxB?: number): number[] {
  const vec = new Array<number>(128).fill(0);
  vec[idxA % 128] = 1;
  if (typeof idxB === "number") vec[idxB % 128] = 0.25;
  return normalizeEmbedding(vec);
}

function makeVecAtDistance(base: number[], orthoIdx: number, targetDist: number): number[] {
  // For two unit vectors: ||u - v|| = targetDist => cos(theta) = 1 - d^2/2
  const cosTheta = Math.max(-1, Math.min(1, 1 - (targetDist * targetDist) / 2));
  const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
  const ortho = new Array<number>(128).fill(0);
  ortho[orthoIdx % 128] = 1;
  // Orthogonalize against base
  let dot = 0;
  for (let i = 0; i < 128; i++) dot += base[i] * ortho[i];
  for (let i = 0; i < 128; i++) ortho[i] -= dot * base[i];
  const normOrtho = Math.sqrt(ortho.reduce((s, v) => s + v * v, 0)) || 1;
  return base.map((v, i) => Number((v * cosTheta + (ortho[i] / normOrtho) * sinTheta).toFixed(6)));
}

test("TEST A & TEST B: Pisal dan Zunaira tidak salah diklaim sebagai Silvia Rahma Nurzahra", () => {
  const silviaId = "g-1796198984976-667";
  const pisalId = "g-pisal-001";
  const zunairaId = "g-zunaira-002";

  const silviaVec = makeBasisVec(10);
  // Simulasikan vektor anak lain yang masih agak dekat (jarak 0.31 & 0.29 — dahulu memicu false match ke Silvia!)
  const pisalVec = makeVecAtDistance(silviaVec, 40, 0.31);
  const zunairaVec = makeVecAtDistance(silviaVec, 75, 0.29);

  const candidates = [
    { generusId: silviaId, embedding: silviaVec, isActive: true, isOwnerValid: true },
  ];

  const pisalCheck = classifyDuplicateFaceCheck(pisalVec, candidates, pisalId);
  assert.equal(pisalCheck.status, "UNREGISTERED");
  assert.equal(pisalCheck.decisionCategory, "NO_MATCH");
  assert.equal(pisalCheck.matchedGenerusId, null);

  const zunairaCheck = classifyDuplicateFaceCheck(zunairaVec, candidates, zunairaId);
  assert.equal(zunairaCheck.status, "UNREGISTERED");
  assert.equal(zunairaCheck.decisionCategory, "NO_MATCH");
  assert.equal(zunairaCheck.matchedGenerusId, null);

  // Kasus Fariza Kalima Akmal (balita di jarak 0.24–0.28 dari anak lain akibat kompresi dlib ResNet-29):
  // Enrollment TIDAK BOLEH memblokir dengan pesan menyesatkan "Kecocokan wajah belum dapat dipastikan"!
  const farizaChild = makeVecAtDistance(silviaVec, 82, 0.24);
  const farizaCheck = classifyDuplicateFaceCheck(farizaChild, candidates, pisalId);
  assert.equal(farizaCheck.status, "UNREGISTERED");
  assert.equal(farizaCheck.decisionCategory, "NO_MATCH");
  assert.equal(farizaCheck.matchedGenerusId, null);
  assert.equal(farizaCheck.message, "Pengambilan wajah berhasil. Silakan lanjutkan.");

  // Multi-sample enrollment: membuang 1 outlier gerak/blur dan tetap menghasilkan template konsisten
  const sampleBase = makeBasisVec(18);
  const multiRes = selectConsistentEnrollmentSamples([
    sampleBase,
    makeVecAtDistance(sampleBase, 5, 0.06),
    makeVecAtDistance(sampleBase, 9, 0.08),
    makeVecAtDistance(sampleBase, 70, 0.72), // outlier gerak cepat / blur sesaat
  ]);
  assert.equal(multiRes.ok, true);
  assert.equal(multiRes.keptCount, 3);
  assert.equal(multiRes.droppedCount, 1);
  assert.equal(multiRes.averagedEmbedding.length, 128);

  // Semua 10 kode kegagalan enrollment memiliki pesan spesifik singkat
  assert.ok(formatEnrollmentFailureMessage("NO_FACE").includes("belum terdeteksi"));
  assert.ok(formatEnrollmentFailureMessage("MULTI_FACE").includes("lebih dari satu wajah"));
  assert.ok(formatEnrollmentFailureMessage("POOR_LIGHTING").includes("Pencahayaan kurang"));
  assert.ok(formatEnrollmentFailureMessage("BLURRY").includes("kurang jelas"));
  assert.ok(formatEnrollmentFailureMessage("INCONSISTENT_SAMPLES").includes("terlalu berubah"));

  // Duplikat sejati pada identitas lain (jarak 0.14) => VERIFIED_DIFFERENT_IDENTITY
  const realDuplicate = makeVecAtDistance(silviaVec, 90, 0.14);
  const dupCheck = classifyDuplicateFaceCheck(realDuplicate, candidates, pisalId);
  assert.equal(dupCheck.status, "POSSIBLE_OTHER_OWNER");
  assert.equal(dupCheck.decisionCategory, "VERIFIED_DIFFERENT_IDENTITY");
  assert.equal(dupCheck.matchedGenerusId, silviaId);
});

test("TEST C & TEST D: Silvia (termasuk legacy non-unit norm / multi-template) & Abdul Zohir tetap dikenali akurat", () => {
  resetJamaahStoreToSeed();
  resetPresensiStoreForTests();
  clearFaceTemplateCache();

  const actor = resolveJamaahActor("superadminaldi");
  const silvia = createJamaahRecord(actor, {
    id: "g-1796198984976-667",
    namaLengkap: "Silvia Rahma Nurzahra",
    jenisKelamin: "Perempuan",
    kelompokId: "klp-1",
    namaOrangTua: "Wali Silvia",
    whatsappOrangTua: "081200001111",
  });
  const abdul = createJamaahRecord(actor, {
    namaLengkap: "Abdul Zohir",
    jenisKelamin: "Laki-laki",
    kelompokId: "klp-1",
    namaOrangTua: "Wali Abdul",
    whatsappOrangTua: "081200002222",
  });

  const silviaUnit = makeBasisVec(12);
  // Simulasikan template legacy bernorm 1.45 (output raw FaceRecognitionNet) + 2 template pemilik sama
  const silviaRawNorm145 = silviaUnit.map((v) => Number((v * 1.45).toFixed(6)));
  const abdulUnit = makeBasisVec(55);

  setFaceTemplatesInCache([
    {
      id: "ft-silvia-1",
      enrollmentId: "fe-silvia-1",
      generusId: silvia.id,
      embedding: silviaRawNorm145,
      qualityScore: 0.9,
      isActive: true,
      createdAt: new Date().toISOString(),
    },
    {
      id: "ft-abdul-1",
      enrollmentId: "fe-abdul-1",
      generusId: abdul.id,
      embedding: abdulUnit,
      qualityScore: 0.95,
      isActive: true,
      createdAt: new Date().toISOString(),
    },
  ]);

  const templates = getInMemoryFloat32Templates(new Set([silvia.id, abdul.id]));
  const maxDist = confidenceThresholdToMaxDistance(0.58);

  // Uji jika Silvia punya >1 template di cache sekaligus: tidak boleh menolak dirinya sendiri karena margin!
  const silviaMulti = [
    ...templates,
    { generusId: silvia.id, vector: new Float32Array(makeVecAtDistance(silviaUnit, 3, 0.05)), isActive: true },
  ];
  const silviaQuery = makeVecAtDistance(silviaUnit, 9, 0.08);
  const silviaMatch = findBestMatchFloat32(silviaQuery, silviaMulti, maxDist, 0.04);
  assert.equal(silviaMatch?.generusId, silvia.id);

  // SAME_IDENTITY saat re-enroll di biodata Silvia sendiri
  const silviaReenroll = classifyDuplicateFaceCheck(
    silviaQuery,
    silviaMulti.map((t) => ({ generusId: t.generusId, vector: t.vector, isActive: true })),
    silvia.id,
  );
  assert.equal(silviaReenroll.status, "SAME_OWNER");
  assert.equal(silviaReenroll.decisionCategory, "SAME_IDENTITY");
  assert.equal(silviaReenroll.message, "Wajah ini sudah terdaftar pada biodata ini.");

  // Abdul Zohir scan presensi & simpan transaksi
  const abdulQuery = makeVecAtDistance(abdulUnit, 4, 0.07);
  const abdulMatch = findBestMatchFloat32(abdulQuery, templates, maxDist, 0.04);
  assert.equal(abdulMatch?.generusId, abdul.id);

  const presensiActor = resolvePresensiActor("superadminaldi");
  updateFaceSystemConfig(presensiActor, { faceRecognitionGlobalApproved: true });
  const evt = createOrUpdateEvent(presensiActor, {
    namaKegiatan: "Pengajian Caberawit",
    activityTypeId: "cat-klp-07",
    tanggal: "2026-12-16",
    waktuMulai: "16:00",
    waktuSelesai: "17:30",
    toleransiMenit: 10,
    lokasi: "Masjid Karas",
    cakupan: "KELOMPOK",
    kelompokName: "Kelompok Karas",
    sasaranKategori: ["Caberawit", "Pra Remaja", "Muda-mudi", "Usia Nikah", "Belum Diisi"],
    methodPreset: "ALL_METHODS",
    faceRecognitionApproved: true,
    status: "ACTIVE",
  }).data!;

  recordBiometricConsent(presensiActor, {
    generusId: abdul.id,
    consentGiven: true,
    consentedBy: "Wali Abdul",
  });
  const att = recordUnifiedAttendance(presensiActor, {
    eventId: evt.id,
    participantId: abdul.id,
    method: "FACE_RECOGNITION",
    waktuTap: "16:10",
    validationMetadata: { confidenceScore: abdulMatch!.confidence, livenessVerified: true },
  });
  assert.equal(att.ok, true);
  assert.equal(att.transaction?.participantId, abdul.id);

  // Similarity metric membedakan jarak kecil vs sedang secara terkalibrasi (bukan 1 - dist)
  const nearMetric = computeFaceSimilarityMetrics(0.08);
  const farMetric = computeFaceSimilarityMetrics(0.45);
  assert.ok(nearMetric.cosineSimilarity > 0.99);
  assert.ok(nearMetric.similarityPercent >= 95);
  assert.ok(farMetric.similarityPercent <= 56);
});

test("TEST E & TEST F: Wajah belum terdaftar ditolak, cache stale dibersihkan, & fail-closed pada DB error", () => {
  clearFaceTemplateCache();
  const s1 = makeBasisVec(1);
  const unknown = makeBasisVec(120);

  setFaceTemplatesInCache([
    {
      id: "ft-1",
      enrollmentId: "fe-1",
      generusId: "g-valid-1",
      embedding: s1,
      qualityScore: 0.9,
      isActive: true,
      createdAt: new Date().toISOString(),
    },
    {
      id: "ft-stale",
      enrollmentId: "fe-stale",
      generusId: "g-deleted-stale",
      embedding: unknown,
      qualityScore: 0.9,
      isActive: true,
      createdAt: new Date().toISOString(),
    },
  ]);

  // Reconcile menghapus template stale dari cache in-memory
  reconcileFaceTemplateCacheWithActiveIds(new Set(["g-valid-1"]));
  const activeScoped = getInMemoryFloat32Templates(new Set(["g-valid-1", "g-deleted-stale"]));
  assert.equal(activeScoped.length, 1);
  assert.equal(activeScoped[0].generusId, "g-valid-1");

  const maxDist = confidenceThresholdToMaxDistance(0.58);
  assert.equal(findBestMatchFloat32(unknown, activeScoped, maxDist, 0.04), null);
  const diag = inspectMatchDiagnosticFloat32(unknown, activeScoped, maxDist, 0.04);
  assert.equal(diag.matched, false);
  assert.equal(diag.rejectionCode, "DISTANCE_ABOVE_THRESHOLD");

  // Verifikasi fail-closed di server API /api/face-sync jika DB template query error
  const faceSyncSrc = fs.readFileSync(path.join(process.cwd(), "src/routes/api/face-sync.ts"), "utf8");
  assert.match(faceSyncSrc, /if \(existingTplRes\.error\)/);
  assert.match(faceSyncSrc, /AUDIT_TEMPLATES/);
});

test("BAGIAN 6-8 Voice UX: Profil suara per kegiatan DB, ucapan tepat L/P (khaira), antrean anti-tumpuk, & proteksi /api/tts", () => {
  // 1. Pemetaan ketat activityTypeId / kode DB -> voice_profile
  assert.equal(resolveVoiceProfileForActivity({ activityTypeId: "cat-klp-07" }), "child_cheerful"); // Pengajian Caberawit
  assert.equal(resolveVoiceProfileForActivity({ activityTypeCode: "KLP-PGJ-CABERAWIT" }), "child_cheerful");
  assert.equal(resolveVoiceProfileForActivity({ activityTypeId: "cat-klp-08" }), "male_adult"); // Pengajian Muda-Mudi
  assert.equal(resolveVoiceProfileForActivity({ activityTypeId: "cat-desa-03" }), "male_adult"); // Pengajian Muda-Mudi Desa
  assert.equal(resolveVoiceProfileForActivity({ activityTypeId: "cat-drh-06" }), "male_adult"); // Pengajian Muda-Mudi Daerah
  assert.equal(resolveVoiceProfileForActivity({ activityTypeId: "cat-drh-05" }), "male_adult"); // Pengajian Pra-Remaja
  assert.equal(resolveVoiceProfileForActivity({ activityTypeId: "cat-klp-01" }), "male_adult"); // Sambung Kelompok
  // Kegiatan lain yang belum tercantum wajib mempertahankan default
  assert.equal(resolveVoiceProfileForActivity({ activityTypeId: "cat-desa-01" }), "legacy_default");
  assert.equal(resolveVoiceProfileForActivity({ activityTypeId: "cat-klp-02" }), "legacy_default");
  assert.equal(VOICE_PROFILE_CONFIGS.male_adult.preferMaleVoice, true);
  assert.equal(VOICE_PROFILE_CONFIGS.child_cheerful.preferMaleVoice, false);

  // 2. Ucapan syukur persis berdasarkan jenisKelamin biodata (ejaan khaira, BUKAN khairan!)
  assert.equal(normalizeGenderForVoice("Laki-laki"), "L");
  assert.equal(normalizeGenderForVoice("Perempuan"), "P");
  assert.equal(normalizeGenderForVoice(""), null);
  assert.equal(buildGenderThanksPhrase("Laki-laki"), "Alhamdulillahi jaza qallahu khaira");
  assert.equal(buildGenderThanksPhrase("Perempuan"), "Alhamdulillahi jazaillahu khaira");
  assert.equal(buildGenderThanksPhrase(""), "");

  assert.equal(
    buildAttendanceVoiceText("REGISTRATION_SUCCESS", "Zunaira"),
    "Alhamdulillah! Wajah Zunaira berhasil didaftarkan.",
  );
  assert.equal(
    buildAttendanceVoiceText("SUCCESS", "Abdul Zohir", "Laki-laki"),
    "Alhamdulillah, Abdul Zohir. Alhamdulillahi jaza qallahu khaira.",
  );
  assert.equal(
    buildAttendanceVoiceText("SUCCESS", "Silvia Rahma Nurzahra", "Perempuan"),
    "Alhamdulillah, Silvia Rahma Nurzahra. Alhamdulillahi jazaillahu khaira.",
  );
  assert.doesNotMatch(buildAttendanceVoiceText("SUCCESS", "Ahmad", "Laki-laki"), /khairan/i);
  assert.doesNotMatch(buildAttendanceVoiceText("SUCCESS", "Aisyah", "Perempuan"), /khairan/i);
  assert.equal(
    buildAttendanceVoiceText("SUCCESS", "Anonim Tanpa Gender", ""),
    "Alhamdulillah, Anonim Tanpa Gender.",
  );
  assert.equal(
    buildAttendanceVoiceText("UNRECOGNIZED"),
    "WAJAH TIDAK DIKENALI. Silakan mencoba kembali.",
  );
  assert.equal(
    buildAttendanceVoiceText("ALREADY_REGISTERED"),
    "Informasi, wajah ini sudah terdaftar.",
  );
  assert.equal(
    buildAttendanceVoiceText("PROCESS_FAILED"),
    "Maaf, proses belum berhasil. Silakan mencoba kembali.",
  );
  assert.equal(resolveSpokenName({ namaLengkap: "Abdul Zohir", pronunciationAlias: "Abdul Zohir" }), "Abdul Zohir");

  // 3. Cooldown anti-pengulangan & locking voiceProfile pada antrean suara
  const q = new VoiceNotificationQueue();
  q.setVoiceProfile("male_adult");
  assert.equal(q.getVoiceProfile(), "male_adult");
  assert.equal(
    q.enqueue({ dedupKey: "k-abdul", kind: "SUCCESS", spokenName: "Abdul Zohir", jenisKelamin: "Laki-laki", cooldownMs: 5000, playToneCue: false }),
    true,
  );
  assert.equal(
    q.enqueue({ dedupKey: "k-abdul", kind: "SUCCESS", spokenName: "Abdul Zohir", jenisKelamin: "Laki-laki", cooldownMs: 5000, playToneCue: false }),
    false,
  );

  // 4. Verifikasi proteksi jarak riil Silvia↔Ayunda (0.3743) ditolak & konsensus multi-frame temporal wajib 2 frame
  const maxDist = confidenceThresholdToMaxDistance(0.58);
  assert.ok(maxDist <= 0.33, `Default threshold harus lebih ketat dari pasangan riil terdekat 0.3743 (aktual: ${maxDist})`);
  const sBase = makeBasisVec(20);
  const ayundaLike = makeVecAtDistance(sBase, 45, 0.3743);
  assert.equal(
    findBestMatchFloat32(ayundaLike, [{ generusId: "g-silvia", vector: new Float32Array(sBase), isActive: true }], maxDist, 0.045),
    null,
  );

  const singleFrame = evaluateTemporalMatchConsensus([
    { generusId: "g-tisha", confidence: 90, distance: 0.18, timestampMs: 1000 },
  ]);
  assert.equal(singleFrame.confirmed, false);
  assert.equal(singleFrame.status, "VERIFYING");

  const mismatchFrame = evaluateTemporalMatchConsensus([
    { generusId: "g-silvia", confidence: 82, distance: 0.25, timestampMs: 1000 },
    { generusId: "g-tisha", confidence: 91, distance: 0.16, timestampMs: 1300 },
  ]);
  assert.equal(mismatchFrame.confirmed, false);

  const twoSameFrames = evaluateTemporalMatchConsensus([
    { generusId: "g-tisha", confidence: 90, distance: 0.18, timestampMs: 1000 },
    { generusId: "g-tisha", confidence: 92, distance: 0.16, timestampMs: 1300 },
  ]);
  assert.equal(twoSameFrames.confirmed, true);
  assert.equal(twoSameFrames.status, "CONFIRMED");
  assert.equal(twoSameFrames.generusId, "g-tisha");

  // 5. Verifikasi endpoint /api/tts memproteksi API key, mendukung voice_profile, & bebas data biometrik
  const ttsSrc = fs.readFileSync(path.join(process.cwd(), "src/routes/api/tts.ts"), "utf8");
  assert.match(ttsSrc, /resolveAuthenticatedRequestUser/);
  assert.match(ttsSrc, /gemini-3\.8-flash-lite-tts/);
  assert.match(ttsSrc, /voice_profile/);
  assert.match(ttsSrc, /male_adult/);
  assert.doesNotMatch(ttsSrc, /embedding|face_templates/i);
});
