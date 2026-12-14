import type { FaceQualityResult, FaceTemplate, MatchCandidate } from "@/components/FaceAttendance/types";

type FaceApiModule = typeof import("@vladmandic/face-api");

export interface FaceLandmarksLike {
  getLeftEye: () => Array<{ x: number; y: number }>;
  getRightEye: () => Array<{ x: number; y: number }>;
  getNose: () => Array<{ x: number; y: number }>;
}

/**
 * Singleton state untuk Face-API client (@vladmandic/face-api)
 */
let faceapi: FaceApiModule | null = null;
let modelsLoaded = false;
let modelLoadingPromise: Promise<boolean> | null = null;
let modelLoadError: string | null = null;

export const FACE_MODEL_VERSION = "face-api-facenet-128d-v2";

/**
 * Load face-api secara dinamis di browser (client-side only)
 * Mencegah error SSR saat build Vite / Nitro / TanStack Start
 */
export async function getFaceApi(): Promise<FaceApiModule | null> {
  if (typeof window === "undefined") return null;
  if (faceapi) return faceapi;

  try {
    const mod = await import("@vladmandic/face-api");
    faceapi = ((mod as { default?: FaceApiModule }).default || mod) as FaceApiModule;
    return faceapi;
  } catch (err) {
    console.error("[FaceEngine] Gagal mengimpor @vladmandic/face-api:", err);
    return null;
  }
}

/**
 * Inisialisasi model pre-trained dari /models/ (Offline-ready)
 */
export async function initFaceApiModels(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (modelsLoaded) return true;
  if (modelLoadingPromise) return modelLoadingPromise;

  modelLoadingPromise = (async () => {
    try {
      const api = await getFaceApi();
      if (!api) {
        modelLoadError = "Library face-api tidak tersedia di browser.";
        return false;
      }

      const MODEL_URL = "/models";
      await Promise.all([
        api.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
        api.nets.faceLandmark68TinyNet.loadFromUri(MODEL_URL),
        api.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
      ]);

      modelsLoaded = true;
      modelLoadError = null;
      return true;
    } catch (err) {
      modelLoadError =
        err instanceof Error ? err.message : "Gagal memuat model deteksi wajah dari /models.";
      console.warn("[FaceEngine] Gagal memuat neural network dari /models:", err);
      modelsLoaded = false;
      return false;
    } finally {
      modelLoadingPromise = null;
    }
  })();

  return modelLoadingPromise;
}

export function isFaceModelReady(): boolean {
  return modelsLoaded;
}

export function getFaceModelError(): string | null {
  return modelLoadError;
}

/**
 * Normalisasi L2 vektor embedding
 */
export function normalizeEmbedding(vector: number[]): number[] {
  if (!vector || vector.length === 0) return [];
  let norm = 0;
  for (let i = 0; i < vector.length; i++) {
    norm += vector[i] * vector[i];
  }
  norm = Math.sqrt(norm);
  if (norm === 0) return vector.slice();
  return vector.map((v) => Number((v / norm).toFixed(6)));
}

/**
 * Rata-rata beberapa sample descriptor wajah agar template registrasi lebih stabil
 */
export function averageEmbeddings(samples: number[][]): number[] {
  if (!samples || samples.length === 0) return [];
  const dims = samples[0].length;
  const sum = new Array<number>(dims).fill(0);
  let validCount = 0;
  for (const sample of samples) {
    if (!sample || sample.length !== dims) continue;
    for (let i = 0; i < dims; i++) {
      sum[i] += sample[i];
    }
    validCount++;
  }
  if (validCount === 0) return [];
  return normalizeEmbedding(sum.map((v) => v / validCount));
}

/**
 * Jarak Euclidean (L2 Distance) untuk FaceNet 128-D
 */
export function calculateEuclideanDistance(v1: number[], v2: number[]): number {
  if (!v1 || !v2 || v1.length !== v2.length || v1.length === 0) return 999;
  let sum = 0;
  for (let i = 0; i < v1.length; i++) {
    const diff = v1[i] - v2[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

export function calculateCosineSimilarity(v1: number[], v2: number[]): number {
  if (!v1 || !v2 || v1.length !== v2.length || v1.length === 0) return 0;
  let dotProduct = 0;
  let mA = 0;
  let mB = 0;
  for (let i = 0; i < v1.length; i++) {
    dotProduct += v1[i] * v2[i];
    mA += v1[i] * v1[i];
    mB += v2[i] * v2[i];
  }
  mA = Math.sqrt(mA);
  mB = Math.sqrt(mB);
  if (mA === 0 || mB === 0) return 0;
  return dotProduct / (mA * mB);
}

/**
 * Hitung Eye Aspect Ratio (EAR) dari 6 titik landmark mata
 */
export function calculateEAR(eyePoints: { x: number; y: number }[]): number {
  if (!eyePoints || eyePoints.length < 6) return 0.3;
  const dist = (p1: { x: number; y: number }, p2: { x: number; y: number }) =>
    Math.hypot(p1.x - p2.x, p1.y - p2.y);

  const vertical1 = dist(eyePoints[1], eyePoints[5]);
  const vertical2 = dist(eyePoints[2], eyePoints[4]);
  const horizontal = dist(eyePoints[0], eyePoints[3]);

  if (horizontal === 0) return 0.3;
  return (vertical1 + vertical2) / (2.0 * horizontal);
}

/**
 * Hitung varian Laplacian pada region wajah untuk mendeteksi gambar buram (blur)
 */
export function computeLaplacianVariance(
  imageData: ImageData,
  stride = 2,
): number {
  const { width, height, data } = imageData;
  if (width < 6 || height < 6) return 0;

  const gray = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const idx = i * 4;
    gray[i] = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
  }

  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let y = 1; y < height - 1; y += stride) {
    const rowOffset = y * width;
    for (let x = 1; x < width - 1; x += stride) {
      const c = gray[rowOffset + x];
      const lap =
        gray[rowOffset - width + x] +
        gray[rowOffset + width + x] +
        gray[rowOffset + x - 1] +
        gray[rowOffset + x + 1] -
        4 * c;
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }
  if (count === 0) return 0;
  const mean = sum / count;
  return Math.max(0, sumSq / count - mean * mean);
}

export interface LivenessObservation {
  avgEar: number;
  noseOffsetRatio: number; // (noseX - midEyeX) / interOcularDist
  interOcularRatio?: number; // interOcularDist / frameWidth (micro-depth / natural movement)
  timestampMs: number;
}

export interface LivenessEvaluation {
  verified: boolean;
  score: number; // 0..1
  blinkDetected: boolean;
  motionDetected: boolean;
  sampleCount: number;
  statusText: string;
}

/**
 * Tracker liveness responsif berbasis micro-motion + kedipan mata (EAR) + perubahan jarak alami.
 * Dikalibrasi agar antrean presensi siswa cepat (~0.8-1.5 detik) tanpa memaksa gerakan rumit,
 * sambil tetap mendeteksi foto statis yang benar-benar diam.
 */
export function evaluateLivenessSequence(
  observations: LivenessObservation[],
): LivenessEvaluation {
  if (!observations || observations.length < 2) {
    return {
      verified: false,
      score: Math.min(0.35, (observations?.length || 0) * 0.18),
      blinkDetected: false,
      motionDetected: false,
      sampleCount: observations?.length || 0,
      statusText: "Lihat ke kamera sebentar...",
    };
  }

  const ears = observations.map((o) => o.avgEar);
  const minEar = Math.min(...ears);
  const maxEar = Math.max(...ears);
  const earDelta = maxEar - minEar;
  const blinkDetected = minEar < 0.25 && earDelta >= 0.032;

  const offsets = observations.map((o) => o.noseOffsetRatio);
  const motionDelta = Math.max(...offsets) - Math.min(...offsets);

  const depthRatios = observations
    .map((o) => o.interOcularRatio)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const depthDelta =
    depthRatios.length >= 2 ? Math.max(...depthRatios) - Math.min(...depthRatios) : 0;

  const motionDetected = motionDelta >= 0.035 || depthDelta >= 0.014;

  const verified = blinkDetected || motionDetected;
  const score = Math.min(
    1,
    Number(
      (
        (blinkDetected ? 0.65 : Math.min(0.45, earDelta * 7)) +
        (motionDetected ? 0.45 : Math.min(0.4, Math.max(motionDelta * 6, depthDelta * 12)))
      ).toFixed(2),
    ),
  );

  return {
    verified,
    score,
    blinkDetected,
    motionDetected,
    sampleCount: observations.length,
    statusText: verified
      ? blinkDetected
        ? "Keaslian terverifikasi (kedipan terdeteksi)"
        : "Keaslian terverifikasi (gerakan wajah alami)"
      : "Kedipkan mata atau gerakkan wajah sedikit...",
  };
}

export function extractLivenessObservation(
  landmarks: FaceLandmarksLike | null | undefined,
  frameWidth = 640,
): LivenessObservation | null {
  if (!landmarks || typeof landmarks.getLeftEye !== "function") return null;
  const leftEye = landmarks.getLeftEye();
  const rightEye = landmarks.getRightEye();
  const nose = landmarks.getNose();
  if (!leftEye?.length || !rightEye?.length || !nose?.length) return null;

  const avgEar = (calculateEAR(leftEye) + calculateEAR(rightEye)) / 2;
  const leftCenterX = leftEye.reduce((acc, p) => acc + p.x, 0) / leftEye.length;
  const rightCenterX = rightEye.reduce((acc, p) => acc + p.x, 0) / rightEye.length;
  const interOcular = Math.max(8, Math.abs(rightCenterX - leftCenterX));
  const midEyeX = (leftCenterX + rightCenterX) / 2;
  const noseTip = nose[Math.min(3, nose.length - 1)] || nose[0];

  return {
    avgEar,
    noseOffsetRatio: (noseTip.x - midEyeX) / interOcular,
    interOcularRatio: interOcular / Math.max(160, frameWidth),
    timestampMs: Date.now(),
  };
}

/**
 * Pemeriksaan Kualitas Frame, Deteksi Multi-Wajah, Blur, Pencahayaan, & Ekstraksi 128-D Asli
 * Tidak pernah mengizinkan embedding heuristik kanvas untuk registrasi/presensi.
 */
export async function checkFrameQualityAsync(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  options?: { inputSize?: 160 | 224 | 320; scoreThreshold?: number },
): Promise<
  FaceQualityResult & {
    embedding?: number[];
    landmarks?: FaceLandmarksLike;
    livenessObservation?: LivenessObservation | null;
  }
> {
  if (!video.videoWidth || !video.videoHeight) {
    return {
      isValid: false,
      brightness: 0,
      faceDetected: false,
      faceCount: 0,
      sharpness: 0,
      qualityReason: "CAMERA_NOT_READY",
      guidance: "Menunggu stream kamera aktif...",
      message: "Kamera belum siap atau terputus",
    };
  }

  if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
  }

  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    return {
      isValid: false,
      brightness: 0,
      faceDetected: false,
      faceCount: 0,
      sharpness: 0,
      qualityReason: "CAMERA_NOT_READY",
      message: "Canvas context tidak tersedia",
    };
  }

  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

  const api = await getFaceApi();
  if (!api || !modelsLoaded) {
    return {
      isValid: false,
      brightness: 120,
      faceDetected: false,
      faceCount: 0,
      sharpness: 0,
      qualityReason: "MODEL_NOT_READY",
      guidance: "Memuat model Face Recognition...",
      message: modelLoadError || "Model AI biometrik belum siap. Tunggu beberapa detik.",
    };
  }

  try {
    const detectorOpts = new api.TinyFaceDetectorOptions({
      inputSize: options?.inputSize ?? 320,
      scoreThreshold: options?.scoreThreshold ?? 0.5,
    });

    const detections = await api
      .detectAllFaces(video, detectorOpts)
      .withFaceLandmarks(true)
      .withFaceDescriptors();

    if (!detections || detections.length === 0) {
      return {
        isValid: false,
        brightness: 120,
        faceDetected: false,
        faceCount: 0,
        sharpness: 0,
        qualityReason: "NO_FACE",
        guidance: "Posisikan wajah di tengah bingkai panduan oval",
        message: "Wajah tidak terdeteksi pada area kamera",
      };
    }

    if (detections.length > 1) {
      return {
        isValid: false,
        brightness: 125,
        faceDetected: true,
        faceCount: detections.length,
        sharpness: 0,
        qualityReason: "MULTI_FACE",
        guidance: "Pastikan hanya satu orang yang berada di depan kamera",
        message: `Ditemukan ${detections.length} wajah dalam satu frame`,
      };
    }

    const detection = detections[0];
    const box = detection.detection.box;
    const frameW = video.videoWidth;
    const frameH = video.videoHeight;
    const frameArea = frameW * frameH;
    const faceArea = box.width * box.height;
    const areaRatio = faceArea / Math.max(1, frameArea);

    // 1. Cek wajah terpotong di tepi frame
    const edgeMargin = 10;
    const isCropped =
      box.x < edgeMargin ||
      box.y < edgeMargin ||
      box.x + box.width > frameW - edgeMargin ||
      box.y + box.height > frameH - edgeMargin;
    if (isCropped) {
      return {
        isValid: false,
        brightness: 128,
        faceDetected: true,
        faceCount: 1,
        sharpness: 45,
        cropped: true,
        qualityReason: "CROPPED",
        guidance: "Geser wajah ke tengah agar tidak terpotong tepi kamera",
        message: "Wajah terpotong di tepi area kamera",
      };
    }

    // 2. Cek ukuran wajah terlalu kecil / terlalu dekat
    if (areaRatio < 0.055) {
      return {
        isValid: false,
        brightness: 128,
        faceDetected: true,
        faceCount: 1,
        sharpness: 50,
        qualityReason: "TOO_SMALL",
        guidance: "Dekatkan wajah ke kamera (sekitar 40-70 cm)",
        message: "Ukuran wajah terlalu kecil / terlalu jauh",
      };
    }

    if (areaRatio > 0.72) {
      return {
        isValid: false,
        brightness: 128,
        faceDetected: true,
        faceCount: 1,
        sharpness: 50,
        qualityReason: "TOO_CLOSE",
        guidance: "Mundurkan sedikit wajah dari kamera",
        message: "Wajah terlalu dekat ke lensa kamera",
      };
    }

    // 3. Cek centering & sudut pose wajah
    const centerXRatio = (box.x + box.width / 2) / frameW;
    const centerYRatio = (box.y + box.height / 2) / frameH;
    const centered =
      Math.abs(centerXRatio - 0.5) <= 0.25 && Math.abs(centerYRatio - 0.5) <= 0.25;

    const livenessObs = extractLivenessObservation(detection.landmarks, frameW);
    if (livenessObs && Math.abs(livenessObs.noseOffsetRatio) > 0.45) {
      return {
        isValid: false,
        brightness: 128,
        faceDetected: true,
        faceCount: 1,
        sharpness: 55,
        centered,
        qualityReason: "POSE_OFF",
        guidance: "Hadapkan wajah lurus menghadap kamera",
        message: "Sudut wajah terlalu miring",
        livenessObservation: livenessObs,
      };
    }

    // 4. Cek pencahayaan & ketajaman (blur) pada area wajah
    const fX = Math.max(0, Math.floor(box.x));
    const fY = Math.max(0, Math.floor(box.y));
    const fW = Math.min(canvas.width - fX, Math.floor(box.width));
    const fH = Math.min(canvas.height - fY, Math.floor(box.height));

    let avgBrightness = 128;
    let blurScore = 80;
    if (fW > 8 && fH > 8) {
      const faceImgData = ctx.getImageData(fX, fY, fW, fH);
      let totalLum = 0;
      let count = 0;
      for (let i = 0; i < faceImgData.data.length; i += 16) {
        totalLum +=
          0.299 * faceImgData.data[i] +
          0.587 * faceImgData.data[i + 1] +
          0.114 * faceImgData.data[i + 2];
        count++;
      }
      avgBrightness = Math.round(totalLum / Math.max(1, count));
      blurScore = Math.round(computeLaplacianVariance(faceImgData, 2));
    }

    if (avgBrightness < 45) {
      return {
        isValid: false,
        brightness: avgBrightness,
        faceDetected: true,
        faceCount: 1,
        sharpness: 35,
        blurScore,
        centered,
        qualityReason: "TOO_DARK",
        guidance: "Tambahkan cahaya di sekitar wajah Anda",
        message: "Gambar terlalu gelap untuk dikenali",
      };
    }

    if (avgBrightness > 232) {
      return {
        isValid: false,
        brightness: avgBrightness,
        faceDetected: true,
        faceCount: 1,
        sharpness: 40,
        blurScore,
        centered,
        qualityReason: "TOO_BRIGHT",
        guidance: "Kurangi cahaya silau di belakang atau depan kamera",
        message: "Cahaya terlalu silau (overexposure)",
      };
    }

    if (blurScore < 16) {
      return {
        isValid: false,
        brightness: avgBrightness,
        faceDetected: true,
        faceCount: 1,
        sharpness: Math.min(45, blurScore * 2),
        blurScore,
        centered,
        qualityReason: "BLURRY",
        guidance: "Diam sejenak agar fokus kamera tajam",
        message: "Gambar wajah terlalu buram",
      };
    }

    const detectorScore = Math.round(detection.detection.score * 100);
    const normalizedSharpness = Math.min(100, Math.round(detectorScore * 0.6 + Math.min(40, blurScore / 3)));
    const embedding = Array.from(detection.descriptor) as number[];

    return {
      isValid: true,
      brightness: avgBrightness,
      faceDetected: true,
      faceCount: 1,
      sharpness: normalizedSharpness,
      blurScore,
      centered,
      cropped: false,
      qualityReason: "OK",
      guidance: centered
        ? "Posisi & kualitas wajah memenuhi standar"
        : "Geser sedikit ke tengah bingkai untuk hasil optimal",
      message: "Wajah terdeteksi dengan kualitas baik",
      embedding,
      landmarks: detection.landmarks,
      livenessObservation: livenessObs,
    };
  } catch (e) {
    console.warn("[FaceEngine] Error deteksi neural network:", e);
    return {
      isValid: false,
      brightness: 0,
      faceDetected: false,
      faceCount: 0,
      sharpness: 0,
      qualityReason: "MODEL_NOT_READY",
      message: "Gagal memproses frame wajah. Coba muat ulang kamera.",
    };
  }
}

/**
 * Ekstraksi Vektor Embedding Biometrik 128-D asli (tanpa fallback kanvas palsu)
 */
export async function extractEmbedding(
  videoOrCanvas: HTMLVideoElement | HTMLCanvasElement,
): Promise<number[]> {
  const api = await getFaceApi();
  if (!api || !modelsLoaded) {
    throw new Error("Model Face Recognition belum siap. Pastikan /models tersedia.");
  }

  const options = new api.TinyFaceDetectorOptions({
    inputSize: 320,
    scoreThreshold: 0.5,
  });

  const detections = await api
    .detectAllFaces(videoOrCanvas, options)
    .withFaceLandmarks(true)
    .withFaceDescriptors();

  if (!detections || detections.length === 0) {
    throw new Error("Wajah tidak terdeteksi saat mengekstrak template biometrik.");
  }
  if (detections.length > 1) {
    throw new Error("Terdeteksi lebih dari satu wajah. Pastikan hanya 1 wajah di kamera.");
  }

  return Array.from(detections[0].descriptor) as number[];
}

/**
 * Konversi confidence threshold (0..1, mis. 0.58 => 58%) ke batas jarak Euclidean FaceNet
 */
export function confidenceThresholdToMaxDistance(confidenceThreshold = 0.58): number {
  const clamped = Math.max(0.45, Math.min(0.75, confidenceThreshold));
  // 0.58 confidence -> maxDistance = 0.44; 0.62 -> 0.40; 0.52 -> 0.48
  return Number(Math.max(0.34, Math.min(0.5, 1.02 - clamped)).toFixed(3));
}

/**
 * 1:N Face Search & Matching dengan proteksi anti-false-acceptance (threshold + margin antar kandidat).
 * - Menghindari pencocokan berdasarkan nama atau kemiripan rendah.
 * - Menolak kandidat ambigu jika jarak terbaik & terbaik-kedua terlalu berdekatan (< minMargin).
 */
export function findBestMatch(
  queryEmbedding: number[],
  templates: FaceTemplate[],
  thresholdDistance = 0.44,
  minMargin = 0.04,
): MatchCandidate | null {
  if (!templates || templates.length === 0 || !queryEmbedding || queryEmbedding.length === 0) {
    return null;
  }

  const bestPerGenerus = new Map<string, number>();

  for (const t of templates) {
    if (!t.isActive || !t.embedding || t.embedding.length !== queryEmbedding.length) continue;
    const dist = calculateEuclideanDistance(queryEmbedding, t.embedding);
    const prev = bestPerGenerus.get(t.generusId);
    if (prev === undefined || dist < prev) {
      bestPerGenerus.set(t.generusId, dist);
    }
  }

  if (bestPerGenerus.size === 0) return null;

  const ranked = Array.from(bestPerGenerus.entries())
    .map(([generusId, distance]) => ({ generusId, distance }))
    .sort((a, b) => a.distance - b.distance);

  const best = ranked[0];
  const second = ranked[1];
  const margin = second ? Number((second.distance - best.distance).toFixed(4)) : undefined;
  const ambiguous = Boolean(second && margin !== undefined && margin < minMargin);

  if (best.distance > thresholdDistance || ambiguous) {
    return null;
  }

  const confidence = Math.max(0, Math.min(100, Math.round((1 - best.distance) * 100)));
  return {
    generusId: best.generusId,
    distance: Number(best.distance.toFixed(4)),
    confidence,
    secondBestDistance: second ? Number(second.distance.toFixed(4)) : undefined,
    margin,
    ambiguous: false,
  };
}

export function calculateFloat32Distance(v1: ArrayLike<number>, v2: ArrayLike<number>): number {
  if (!v1 || !v2 || v1.length !== v2.length || v1.length === 0) return 999;
  let sum = 0;
  for (let i = 0; i < v1.length; i++) {
    const diff = v1[i] - v2[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

/**
 * 1:N Face Search langsung di atas Float32Array vectors (dari IndexedDB/RAM cache).
 */
export function findBestMatchFloat32(
  queryEmbedding: ArrayLike<number>,
  vectors: Array<{ generusId: string; vector: Float32Array; isActive?: boolean }>,
  thresholdDistance = 0.44,
  minMargin = 0.04,
): MatchCandidate | null {
  if (!vectors || vectors.length === 0 || !queryEmbedding || queryEmbedding.length === 0) {
    return null;
  }

  let bestId = "";
  let bestDist = Infinity;
  let secondDist = Infinity;

  for (let i = 0; i < vectors.length; i++) {
    const item = vectors[i];
    if (item.isActive === false || item.vector.length !== queryEmbedding.length) continue;
    const dist = calculateFloat32Distance(queryEmbedding, item.vector);
    if (dist < bestDist) {
      secondDist = bestDist;
      bestDist = dist;
      bestId = item.generusId;
    } else if (dist < secondDist && item.generusId !== bestId) {
      secondDist = dist;
    }
  }

  if (!bestId || !Number.isFinite(bestDist)) return null;
  const hasSecond = Number.isFinite(secondDist);
  const margin = hasSecond ? Number((secondDist - bestDist).toFixed(4)) : undefined;
  const ambiguous = Boolean(hasSecond && margin !== undefined && margin < minMargin);

  if (bestDist > thresholdDistance || ambiguous) {
    return null;
  }

  const confidence = Math.max(0, Math.min(100, Math.round((1 - bestDist) * 100)));
  return {
    generusId: bestId,
    distance: Number(bestDist.toFixed(4)),
    confidence,
    secondBestDistance: hasSecond ? Number(secondDist.toFixed(4)) : undefined,
    margin,
    ambiguous: false,
  };
}

/**
 * Cek anti-duplikasi wajah 1:N saat pendaftaran wajah baru:
 * mencegah wajah milik Generus A tertaut ke biodata Generus B.
 */
export function findDuplicateFaceOwner(
  queryEmbedding: ArrayLike<number>,
  existingTemplates: Array<{
    generusId: string;
    embedding?: ArrayLike<number>;
    vector?: Float32Array;
    isActive?: boolean;
  }>,
  excludeGenerusId?: string,
  maxDistance = 0.42,
): { matchedGenerusId: string; distance: number; confidence: number } | null {
  if (!queryEmbedding || queryEmbedding.length === 0 || !existingTemplates?.length) return null;

  let bestId = "";
  let bestDist = Infinity;

  for (const tpl of existingTemplates) {
    if (tpl.isActive === false) continue;
    if (excludeGenerusId && tpl.generusId === excludeGenerusId) continue;
    const vec = tpl.vector || tpl.embedding;
    if (!vec || vec.length !== queryEmbedding.length) continue;
    const dist = calculateFloat32Distance(queryEmbedding, vec);
    if (dist < bestDist) {
      bestDist = dist;
      bestId = tpl.generusId;
    }
  }

  if (!bestId || bestDist > maxDistance) return null;

  return {
    matchedGenerusId: bestId,
    distance: Number(bestDist.toFixed(4)),
    confidence: Math.max(0, Math.min(100, Math.round((1 - bestDist) * 100))),
  };
}
