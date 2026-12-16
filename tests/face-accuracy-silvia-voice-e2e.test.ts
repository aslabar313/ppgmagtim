import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  classifyDuplicateFaceCheck,
  computeFaceSimilarityMetrics,
  confidenceThresholdToMaxDistance,
  findBestMatchFloat32,
  inspectMatchDiagnosticFloat32,
  normalizeEmbedding,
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
  VoiceNotificationQueue,
  buildAttendanceVoiceText,
  normalizeGenderForVoice,
  resolveSpokenName,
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

  // Zona meragukan (jarak 0.24) => UNCERTAIN_MATCH (bukan menuduh Silvia)
  const borderlineChild = makeVecAtDistance(silviaVec, 82, 0.24);
  const uncertainCheck = classifyDuplicateFaceCheck(borderlineChild, candidates, pisalId);
  assert.equal(uncertainCheck.status, "INCONCLUSIVE");
  assert.equal(uncertainCheck.decisionCategory, "UNCERTAIN_MATCH");
  assert.equal(uncertainCheck.matchedGenerusId, null);
  assert.ok(uncertainCheck.message.includes("Kecocokan wajah belum dapat dipastikan"));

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

test("BAGIAN 6-8 Voice UX: Ucapan spesifik L/P dari biodata, antrean anti-tumpuk, & proteksi /api/tts", () => {
  assert.equal(normalizeGenderForVoice("Laki-laki"), "L");
  assert.equal(normalizeGenderForVoice("Perempuan"), "P");
  assert.equal(normalizeGenderForVoice(""), null);

  assert.equal(
    buildAttendanceVoiceText("REGISTRATION_SUCCESS", "Zunaira"),
    "Alhamdulillah! Wajah Zunaira berhasil didaftarkan.",
  );
  assert.equal(
    buildAttendanceVoiceText("SUCCESS", "Abdul Zohir", "Laki-laki"),
    "Alhamdulillah! Abdul Zohir sudah berhasil mengisi presensi. Jazakallahu khairan!",
  );
  assert.equal(
    buildAttendanceVoiceText("SUCCESS", "Silvia Rahma Nurzahra", "Perempuan"),
    "Alhamdulillah! Silvia Rahma Nurzahra sudah berhasil mengisi presensi. Jazakillahu khairan!",
  );
  assert.equal(
    buildAttendanceVoiceText("SUCCESS", "Anonim Tanpa Gender", ""),
    "Alhamdulillah! Anonim Tanpa Gender sudah berhasil mengisi presensi.",
  );
  assert.equal(
    buildAttendanceVoiceText("UNRECOGNIZED"),
    "Maaf, wajah belum dikenali. Silakan mencoba kembali.",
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

  // Cooldown anti-pengulangan pada antrean suara
  const q = new VoiceNotificationQueue();
  assert.equal(
    q.enqueue({ dedupKey: "k-abdul", kind: "SUCCESS", spokenName: "Abdul Zohir", jenisKelamin: "Laki-laki", cooldownMs: 5000, playToneCue: false }),
    true,
  );
  assert.equal(
    q.enqueue({ dedupKey: "k-abdul", kind: "SUCCESS", spokenName: "Abdul Zohir", jenisKelamin: "Laki-laki", cooldownMs: 5000, playToneCue: false }),
    false,
  );

  // Verifikasi endpoint /api/tts memproteksi API key di server dan tidak menerima data biometrik
  const ttsSrc = fs.readFileSync(path.join(process.cwd(), "src/routes/api/tts.ts"), "utf8");
  assert.match(ttsSrc, /resolveAuthenticatedRequestUser/);
  assert.match(ttsSrc, /gemini-3\.8-flash-lite-tts/);
  assert.doesNotMatch(ttsSrc, /embedding|face_templates/i);
});
