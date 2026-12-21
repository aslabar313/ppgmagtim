import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  checkFrameQualityAsync,
  confidenceThresholdToMaxDistance,
  evaluateLivenessSequence,
  extractLivenessObservation,
  findBestMatchFloat32,
  findDuplicateFaceOwner,
  initFaceApiModels,
  inspectMatchDiagnosticFloat32,
  normalizeEmbedding,
} from "../src/lib/faceRecognitionEngine";
import {
  clearFaceTemplateCache,
  setFaceTemplatesInCache,
} from "../src/lib/faceTemplateCache";
import {
  createJamaahRecord,
  getJamaahStore,
  resetJamaahStoreToSeed,
  resolveJamaahActor,
  updateJamaahBiodata,
} from "../src/lib/jamaah/jamaahService";
import {
  getFaceRegistrationStatus,
  saveFaceEnrollments,
  saveFaceProfiles,
} from "../src/lib/faceStorage";

function makeUnitVec(seedOffset: number): number[] {
  const vec = new Array<number>(128).fill(0);
  vec[seedOffset % 128] = 1;
  vec[(seedOffset + 19) % 128] = 0.28;
  return normalizeEmbedding(vec);
}

test("1. Model AI & manifest bobot wajib tersedia lengkap di public/models", () => {
  const requiredModelFiles = [
    "tiny_face_detector_model-weights_manifest.json",
    "tiny_face_detector_model.bin",
    "ssd_mobilenetv1_model-weights_manifest.json",
    "ssd_mobilenetv1_model.bin",
    "face_landmark_68_tiny_model-weights_manifest.json",
    "face_landmark_68_tiny_model.bin",
    "face_recognition_model-weights_manifest.json",
    "face_recognition_model.bin",
  ];
  for (const filename of requiredModelFiles) {
    const fullPath = path.join(process.cwd(), "public", "models", filename);
    assert.ok(fs.existsSync(fullPath), `Model AI hilang: ${fullPath}`);
    assert.ok(fs.statSync(fullPath).size > 1000, `Model AI korup/kosong: ${fullPath}`);
  }
});

test("2. checkFrameQualityAsync membedakan kamera belum siap vs model belum siap tanpa false NO_FACE", async () => {
  const fakeVideoNotReady = {
    readyState: 1,
    videoWidth: 0,
    videoHeight: 0,
  } as unknown as HTMLVideoElement;
  const fakeCanvas = { width: 0, height: 0, getContext: () => null } as unknown as HTMLCanvasElement;

  const camNotReady = await checkFrameQualityAsync(fakeVideoNotReady, fakeCanvas);
  assert.equal(camNotReady.qualityReason, "CAMERA_NOT_READY");
  assert.equal(camNotReady.faceDetected, false);

  const fakeVideoReady = {
    readyState: 4,
    videoWidth: 640,
    videoHeight: 480,
  } as unknown as HTMLVideoElement;
  const drawnCanvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: () => {} }),
  } as unknown as HTMLCanvasElement;

  const modelNotReady = await checkFrameQualityAsync(fakeVideoReady, drawnCanvas);
  assert.equal(modelNotReady.qualityReason, "MODEL_NOT_READY");
  assert.equal(drawnCanvas.width, 640);
  assert.equal(drawnCanvas.height, 480);
});

test("3. Landmark mata/hidung, Liveness terpisah, & Pencocokan 128-D anti false-acceptance", async () => {
  const obs1 = extractLivenessObservation(
    {
      getLeftEye: () => [
        { x: 100, y: 120 },
        { x: 105, y: 115 },
        { x: 112, y: 115 },
        { x: 118, y: 120 },
        { x: 112, y: 125 },
        { x: 105, y: 125 },
      ],
      getRightEye: () => [
        { x: 160, y: 120 },
        { x: 165, y: 115 },
        { x: 172, y: 115 },
        { x: 178, y: 120 },
        { x: 172, y: 125 },
        { x: 165, y: 125 },
      ],
      getNose: () => [
        { x: 139, y: 135 },
        { x: 139, y: 145 },
        { x: 139, y: 155 },
        { x: 139, y: 162 },
      ],
    },
    640,
  );
  assert.ok(obs1);

  const obsBlink = extractLivenessObservation(
    {
      getLeftEye: () => [
        { x: 100, y: 120 },
        { x: 105, y: 119 },
        { x: 112, y: 119 },
        { x: 118, y: 120 },
        { x: 112, y: 121 },
        { x: 105, y: 121 },
      ],
      getRightEye: () => [
        { x: 160, y: 120 },
        { x: 165, y: 119 },
        { x: 172, y: 119 },
        { x: 178, y: 120 },
        { x: 172, y: 121 },
        { x: 165, y: 121 },
      ],
      getNose: () => [
        { x: 140, y: 135 },
        { x: 140, y: 145 },
        { x: 140, y: 155 },
        { x: 141, y: 162 },
      ],
    },
    640,
  );
  assert.ok(obsBlink);

  const liveResult = evaluateLivenessSequence([obs1!, obsBlink!]);
  assert.equal(liveResult.verified, true);
  assert.equal(liveResult.blinkDetected, true);

  await clearFaceTemplateCache();
  const knownVec = makeUnitVec(12);
  const otherVec = makeUnitVec(75);
  setFaceTemplatesInCache([
    {
      id: "ft-gen-1",
      enrollmentId: "fe-gen-1",
      generusId: "gen-001",
      embedding: knownVec,
      qualityScore: 0.9,
      isActive: true,
      createdAt: new Date().toISOString(),
    },
    {
      id: "ft-gen-2",
      enrollmentId: "fe-gen-2",
      generusId: "gen-002",
      embedding: otherVec,
      qualityScore: 0.9,
      isActive: true,
      createdAt: new Date().toISOString(),
    },
  ]);

  const vectors = [
    { generusId: "gen-001", vector: new Float32Array(knownVec), isActive: true },
    { generusId: "gen-002", vector: new Float32Array(otherVec), isActive: true },
  ];
  const thresholdDist = confidenceThresholdToMaxDistance(0.58);
  const matched = findBestMatchFloat32(knownVec, vectors, thresholdDist, 0.04);
  assert.equal(matched?.generusId, "gen-001");

  const unregisteredVec = makeUnitVec(110);
  const rejected = findBestMatchFloat32(unregisteredVec, vectors, thresholdDist, 0.04);
  assert.equal(rejected, null);

  const diagNoTpl = inspectMatchDiagnosticFloat32(unregisteredVec, [], thresholdDist, 0.04);
  assert.equal(diagNoTpl.rejectionCode, "NO_TEMPLATES_IN_SCOPE");
  assert.equal(diagNoTpl.matched, false);

  const diagMismatch = inspectMatchDiagnosticFloat32(unregisteredVec, vectors, thresholdDist, 0.04);
  assert.equal(diagMismatch.rejectionCode, "DISTANCE_ABOVE_THRESHOLD");
  assert.equal(diagMismatch.matched, false);
  assert.ok(typeof diagMismatch.bestSimilarityPercent === "number");

  const diagMatched = inspectMatchDiagnosticFloat32(knownVec, vectors, thresholdDist, 0.04);
  assert.equal(diagMatched.rejectionCode, "MATCHED");
  assert.equal(diagMatched.matched, true);
  assert.equal(diagMatched.bestGenerusId, "gen-001");

  assert.ok(findDuplicateFaceOwner(knownVec, vectors, "gen-999", 0.42));
  assert.equal(findDuplicateFaceOwner(knownVec, vectors, "gen-001", 0.42), null);
  await clearFaceTemplateCache();
});

test("4. Kiosk & Engine memperbaiki penyebab utama wajah tidak terdeteksi + modal diagnostik 13 item & SW v3", () => {
  const engineSrc = fs.readFileSync(
    path.join(process.cwd(), "src", "lib", "faceRecognitionEngine.ts"),
    "utf8",
  );
  const kioskSrc = fs.readFileSync(
    path.join(process.cwd(), "src", "components", "FaceAttendance", "FaceAttendanceKiosk.tsx"),
    "utf8",
  );
  const swSrc = fs.readFileSync(
    path.join(process.cwd(), "public", "sw.js"),
    "utf8",
  );

  assert.ok(
    engineSrc.includes("detectAllFaces(canvas, opts)") ||
      engineSrc.includes("detectAllFaces(canvas, detectorOpts)"),
  );
  assert.ok(engineSrc.includes("SsdMobilenetv1Options"));
  assert.ok(engineSrc.includes("lastSsdFallbackAtMs"));
  assert.ok(engineSrc.includes('setBackend("cpu")'));
  assert.ok(engineSrc.includes("drawFaceDetectionOverlay"));
  assert.ok(engineSrc.includes("getFaceModelLoadTimeMs"));
  assert.ok(engineSrc.includes("inspectMatchDiagnosticFloat32"));

  assert.ok(!kioskSrc.includes('if (relevantTemplates.length === 0) {\n        setGuidanceText("Belum ada wajah terdaftar'));
  assert.ok(!kioskSrc.includes('cameraActive ? "block" : "hidden"'));
  assert.ok(kioskSrc.includes("overlayCanvasRef"));
  assert.ok(kioskSrc.includes("canAccessDiagnostics"));
  assert.ok(kioskSrc.includes("<Dialog open={canAccessDiagnostics && showDiagnostics}"));
  for (const statusWord of ["BERHASIL", "GAGAL", "PERLU DIPERIKSA"]) {
    assert.ok(kioskSrc.includes(`"${statusWord}"`), `Status diagnostik '${statusWord}' wajib ada`);
  }
  for (const label of [
    "Status Deteksi Kamera",
    "Status Deteksi Wajah",
    "Status Pemeriksaan Kualitas Wajah",
    "Status Pembuatan Embedding Wajah",
    "Versi Model Pengenalan Wajah",
    "Dimensi Embedding",
    "Status Pengambilan Data Wajah dari Database",
    "Jumlah Template Wajah Berhasil Dibaca",
    "Status Kecocokan Model Pendaftaran & Presensi",
    "Hasil Pencocokan Identitas",
    "Skor Kemiripan & Ambang Batas",
    "Alasan Sistem Menolak Identitas",
    "Hubungan Identitas Wajah dengan Data Generus",
  ]) {
    assert.ok(kioskSrc.includes(`"${label}"`), `Diagnostik komponen '${label}' wajib ada`);
  }
  assert.ok(swSrc.includes("ppgmagtim-assets-v3"), "Service Worker harus bump cache version ke v3");
});

test("5. Wizard Tambah & Edit Generus 3-Tahap Zero-Scroll dan konsistensi ID Generus terhadap template wajah", async () => {
  if (typeof globalThis.localStorage !== "undefined") {
    globalThis.localStorage.clear();
  }
  await clearFaceTemplateCache();
  resetJamaahStoreToSeed();

  const siswaSrc = fs.readFileSync(
    path.join(process.cwd(), "src", "components", "SiswaPanel.tsx"),
    "utf8",
  );
  assert.ok(siswaSrc.includes("01."));
  assert.ok(siswaSrc.includes("IDENTITAS"));
  assert.ok(siswaSrc.includes("02."));
  assert.ok(siswaSrc.includes("KELUARGA"));
  assert.ok(siswaSrc.includes("PENDAFTARAN WAJAH"));
  assert.ok(siswaSrc.includes("LANJUT KE PENDAFTARAN WAJAH"));
  assert.ok(siswaSrc.includes("NEXT"));
  assert.ok(siswaSrc.includes("BACK"));
  assert.ok(siswaSrc.includes("LEWATI SEMENTARA"));
  assert.ok(siswaSrc.includes("SIMPAN DATA GENERUS"));
  assert.ok(siswaSrc.includes("SIMPAN PERUBAHAN GENERUS"));
  assert.ok(siswaSrc.includes("initialCapture={pendingFaceCapture}"));

  // Verifikasi update biodata Generus tidak merusak status/template wajah yang sudah terdaftar
  const actor = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");
  const klpId = getJamaahStore().kelompoks[0].id;
  const created = createJamaahRecord(actor, {
    namaLengkap: "Ahmad Uji Wizard",
    nisInternal: "NIS-WIZARD-01",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2014-05-10",
    kelompokId: klpId,
    namaOrangTua: "Bapak Ahmad",
    whatsappOrangTua: "081234567890",
    statusJamaah: "Aktif",
  });
  assert.ok(created && created.id);
  const gid = created.id;

  const vec = makeUnitVec(33);
  saveFaceProfiles([
    {
      id: "fp-wiz-1",
      generusId: gid,
      registrationStatus: "BERHASIL_TERDAFTAR",
      modelVersion: "face-api-facenet-128d-v2",
      qualityScore: 90,
      livenessVerified: true,
      consentGiven: true,
      updatedAt: new Date().toISOString(),
    },
  ]);
  saveFaceEnrollments([
    {
      id: "fe-wiz-1",
      generusId: gid,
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
      id: "ft-wiz-1",
      enrollmentId: "fe-wiz-1",
      generusId: gid,
      embedding: vec,
      qualityScore: 0.9,
      isActive: true,
      createdAt: new Date().toISOString(),
    },
  ]);

  assert.equal(getFaceRegistrationStatus(gid), "BERHASIL_TERDAFTAR");

  const updated = updateJamaahBiodata(actor, gid, {
    namaLengkap: "Ahmad Uji Wizard Diperbarui",
    namaSekolah: "SMPN 1 Karas",
  });
  assert.ok(updated && updated.id === gid);
  assert.equal(getFaceRegistrationStatus(gid), "BERHASIL_TERDAFTAR");
});
