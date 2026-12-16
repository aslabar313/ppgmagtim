import test from "node:test";
import assert from "node:assert/strict";

import {
  evaluateLivenessSequence,
  findBestMatchFloat32,
  findDuplicateFaceOwner,
  normalizeEmbedding,
} from "../src/lib/faceRecognitionEngine";
import {
  clearFaceTemplateCache,
  getInMemoryFloat32Templates,
  removeFaceTemplateFromCache,
  setFaceTemplatesInCache,
} from "../src/lib/faceTemplateCache";
import {
  buildAttendanceVoiceText,
  resolveSpokenName,
  VoiceNotificationQueue,
} from "../src/lib/voiceQueue";

function makeUnitVec(seedOffset: number): number[] {
  const vec = new Array<number>(128).fill(0);
  vec[seedOffset % 128] = 1;
  vec[(seedOffset + 17) % 128] = 0.25;
  return normalizeEmbedding(vec);
}

test("1. Cache Float32Array menyimpan embedding 128-D dan findBestMatchFloat32 mencocokkan akurat", async () => {
  await clearFaceTemplateCache();

  const vA = makeUnitVec(1);
  const vB = makeUnitVec(45);
  setFaceTemplatesInCache(
    [
      {
        id: "ft-1",
        enrollmentId: "fe-1",
        generusId: "gen-A",
        embedding: vA,
        qualityScore: 0.92,
        isActive: true,
        createdAt: "2026-12-14T00:00:00Z",
      },
      {
        id: "ft-2",
        enrollmentId: "fe-2",
        generusId: "gen-B",
        embedding: vB,
        qualityScore: 0.9,
        isActive: true,
        createdAt: "2026-12-14T00:00:00Z",
      },
    ],
    { replaceAll: true },
  );

  const vectors = getInMemoryFloat32Templates(new Set(["gen-A", "gen-B"]));
  assert.equal(vectors.length, 2);
  assert.ok(vectors[0].vector instanceof Float32Array);

  const queryNearA = normalizeEmbedding(vA.map((x, idx) => (idx === 2 ? x + 0.03 : x)));
  const match = findBestMatchFloat32(queryNearA, vectors, 0.44, 0.04);
  assert.ok(match);
  assert.equal(match.generusId, "gen-A");
  assert.ok(match.confidence >= 90);

  const queryUnknown = makeUnitVec(95);
  assert.equal(findBestMatchFloat32(queryUnknown, vectors, 0.44, 0.04), null);

  removeFaceTemplateFromCache("gen-A");
  assert.equal(getInMemoryFloat32Templates().length, 1);
  await clearFaceTemplateCache();
});

test("2. Anti-duplikasi wajah 1:N menolak pendaftaran wajah yang sudah dipakai Generus lain, tetapi mengizinkan re-enroll diri sendiri", () => {
  const vA = makeUnitVec(5);
  const vB = makeUnitVec(55);
  const pool = [
    { generusId: "gen-A", embedding: vA, isActive: true },
    { generusId: "gen-B", embedding: vB, isActive: true },
  ];

  // Mencoba mendaftarkan wajah mirip gen-A pada biodata gen-C -> ditolak!
  const dupForC = findDuplicateFaceOwner(vA, pool, "gen-C", 0.42);
  assert.ok(dupForC);
  assert.equal(dupForC.matchedGenerusId, "gen-A");

  // Re-enroll wajah milik gen-A pada biodata gen-A sendiri -> diizinkan!
  const selfReenroll = findDuplicateFaceOwner(vA, pool, "gen-A", 0.42);
  assert.equal(selfReenroll, null);
});

test("3. Liveness cepat terverifikasi dalam >= 2 frame gerakan alami dan menolak foto statis identik", () => {
  // Foto statis: landmark/EAR identik persis
  const staticEval = evaluateLivenessSequence([
    { avgEar: 0.28, noseOffsetRatio: 0.02, interOcularRatio: 0.14, timestampMs: 1000 },
    { avgEar: 0.28, noseOffsetRatio: 0.02, interOcularRatio: 0.14, timestampMs: 1250 },
    { avgEar: 0.28, noseOffsetRatio: 0.02, interOcularRatio: 0.14, timestampMs: 1500 },
  ]);
  assert.equal(staticEval.verified, false);

  // Kedipan mata natural (2 frame) -> cepat terverifikasi
  const blinkEval = evaluateLivenessSequence([
    { avgEar: 0.29, noseOffsetRatio: 0.01, interOcularRatio: 0.14, timestampMs: 1000 },
    { avgEar: 0.21, noseOffsetRatio: 0.015, interOcularRatio: 0.142, timestampMs: 1250 },
  ]);
  assert.equal(blinkEval.verified, true);
  assert.equal(blinkEval.blinkDetected, true);

  // Gerakan kepala halus (2 frame) -> cepat terverifikasi
  const motionEval = evaluateLivenessSequence([
    { avgEar: 0.29, noseOffsetRatio: -0.02, interOcularRatio: 0.14, timestampMs: 1000 },
    { avgEar: 0.285, noseOffsetRatio: 0.025, interOcularRatio: 0.141, timestampMs: 1250 },
  ]);
  assert.equal(motionEval.verified, true);
  assert.equal(motionEval.motionDetected, true);
});

test("4. TTS VoiceQueue: pronunciationAlias, format ucapan Indonesia, & anti-pengulangan cooldown", () => {
  assert.equal(
    resolveSpokenName({ namaLengkap: "M. Syafii Al-Faruq", pronunciationAlias: "Muhammad Syafi i" }),
    "Muhammad Syafi i",
  );
  assert.equal(resolveSpokenName({ namaLengkap: "Ahmad Fauzi" }), "Ahmad Fauzi");

  assert.equal(
    buildAttendanceVoiceText("SUCCESS", "Ahmad Fauzi", "Laki-laki"),
    "Alhamdulillah! Ahmad Fauzi sudah berhasil mengisi presensi. Jazakallahu khairan!",
  );
  assert.equal(
    buildAttendanceVoiceText("SUCCESS", "Siti Aisyah", "Perempuan"),
    "Alhamdulillah! Siti Aisyah sudah berhasil mengisi presensi. Jazakillahu khairan!",
  );
  assert.equal(
    buildAttendanceVoiceText("SUCCESS", "Ahmad Fauzi"),
    "Alhamdulillah! Ahmad Fauzi sudah berhasil mengisi presensi.",
  );
  assert.equal(
    buildAttendanceVoiceText("REGISTRATION_SUCCESS", "Abdul Zohir"),
    "Alhamdulillah! Wajah Abdul Zohir berhasil didaftarkan.",
  );
  assert.equal(
    buildAttendanceVoiceText("ALREADY_REGISTERED"),
    "Informasi, wajah ini sudah terdaftar.",
  );
  assert.equal(
    buildAttendanceVoiceText("UNRECOGNIZED"),
    "Maaf, wajah belum dikenali. Silakan mencoba kembali.",
  );
  assert.equal(
    buildAttendanceVoiceText("PROCESS_FAILED"),
    "Maaf, proses belum berhasil. Silakan mencoba kembali.",
  );

  const q = new VoiceNotificationQueue();
  const first = q.enqueue({
    dedupKey: "success::gen-1::evt-1",
    kind: "SUCCESS",
    spokenName: "Ahmad Fauzi",
    cooldownMs: 5000,
    playToneCue: false,
  });
  const immediateRepeat = q.enqueue({
    dedupKey: "success::gen-1::evt-1",
    kind: "SUCCESS",
    spokenName: "Ahmad Fauzi",
    cooldownMs: 5000,
    playToneCue: false,
  });
  assert.equal(first, true);
  assert.equal(immediateRepeat, false);
  q.clear();
});
