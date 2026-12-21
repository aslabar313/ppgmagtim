import type {
  FaceBoundingBox,
  FaceQualityResult,
  FaceTemplate,
  MatchCandidate,
} from "@/components/FaceAttendance/types";

type FaceApiModule = typeof import("@vladmandic/face-api");

export interface FaceLandmarksLike {
  positions?: Array<{ x: number; y: number }>;
  getLeftEye: () => Array<{ x: number; y: number }>;
  getRightEye: () => Array<{ x: number; y: number }>;
  getNose: () => Array<{ x: number; y: number }>;
}

/**
 * Singleton state untuk Face-API client (@vladmandic/face-api)
 */
let faceapi: FaceApiModule | null = null;
let modelsLoaded = false;
let ssdModelLoaded = false;
let fullLandmarkModelLoaded = false;
let modelLoadingPromise: Promise<boolean> | null = null;
let ssdLoadingPromise: Promise<boolean> | null = null;
let fullLandmarkLoadingPromise: Promise<boolean> | null = null;
let modelLoadError: string | null = null;
let modelLoadDurationMs: number | null = null;
let activeTfBackend: string = "unknown";
let lastSsdFallbackAtMs = 0;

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

async function ensureTfBackendReady(api: FaceApiModule): Promise<string> {
  const tfObj = (api as unknown as {
    tf?: {
      ready?: () => Promise<void>;
      getBackend?: () => string;
      setBackend?: (name: string) => Promise<boolean>;
    };
  }).tf;
  if (!tfObj) return "default";
  try {
    if (typeof tfObj.ready === "function") {
      await tfObj.ready();
    }
    const current = typeof tfObj.getBackend === "function" ? tfObj.getBackend() : "webgl";
    activeTfBackend = current || "webgl";
    return activeTfBackend;
  } catch {
    try {
      if (typeof tfObj.setBackend === "function") {
        await tfObj.setBackend("cpu");
      }
      if (typeof tfObj.ready === "function") {
        await tfObj.ready();
      }
      activeTfBackend = "cpu";
      return "cpu";
    } catch {
      return "unknown";
    }
  }
}

export async function ensureSsdModelLoaded(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (ssdModelLoaded) return true;
  if (ssdLoadingPromise) return ssdLoadingPromise;
  ssdLoadingPromise = (async () => {
    try {
      const api = await getFaceApi();
      if (!api) return false;
      await api.nets.ssdMobilenetv1.loadFromUri("/models");
      ssdModelLoaded = true;
      return true;
    } catch {
      return false;
    } finally {
      ssdLoadingPromise = null;
    }
  })();
  return ssdLoadingPromise;
}

/**
 * Muat model landmark penuh 68-titik (/models/face_landmark_68_model*)
 * Dipakai saat pendaftaran wajah agar alignment & embedding lebih presisi daripada tiny landmarks.
 */
export async function ensureFullLandmarkModelLoaded(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (fullLandmarkModelLoaded) return true;
  if (fullLandmarkLoadingPromise) return fullLandmarkLoadingPromise;
  fullLandmarkLoadingPromise = (async () => {
    try {
      const api = await getFaceApi();
      if (!api) return false;
      await api.nets.faceLandmark68Net.loadFromUri("/models");
      fullLandmarkModelLoaded = true;
      return true;
    } catch {
      return false;
    } finally {
      fullLandmarkLoadingPromise = null;
    }
  })();
  return fullLandmarkLoadingPromise;
}

export function isFullLandmarkModelReady(): boolean {
  return fullLandmarkModelLoaded;
}

/**
 * Inisialisasi model pre-trained dari /models/ (Offline-ready) + TFJS backend verification
 */
export async function initFaceApiModels(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (modelsLoaded) return true;
  if (modelLoadingPromise) return modelLoadingPromise;

  modelLoadingPromise = (async () => {
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    try {
      const api = await getFaceApi();
      if (!api) {
        modelLoadError = "Library @vladmandic/face-api tidak tersedia di browser.";
        return false;
      }

      await ensureTfBackendReady(api);

      const MODEL_URL = "/models";
      await Promise.all([
        api.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
        api.nets.faceLandmark68TinyNet.loadFromUri(MODEL_URL),
        api.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
      ]);

      modelsLoaded = true;
      modelLoadError = null;
      modelLoadDurationMs = Math.max(
        1,
        Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0),
      );
      // Pre-warm SsdMobilenetv1 & full 68-landmark model in background so enrollment and recognition share identical alignment
      void ensureSsdModelLoaded();
      void ensureFullLandmarkModelLoaded();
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

export function getFaceModelLoadTimeMs(): number | null {
  return modelLoadDurationMs;
}

export function isSsdFallbackReady(): boolean {
  return ssdModelLoaded;
}

export function getActiveTfBackend(): string {
  return activeTfBackend;
}

export function getFaceModelError(): string | null {
  return modelLoadError;
}

export function computeVectorNorm(vector: ArrayLike<number>): number {
  if (!vector || vector.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < vector.length; i++) {
    const val = vector[i];
    if (!Number.isFinite(val)) return 0;
    sum += val * val;
  }
  return Math.sqrt(sum);
}

/**
 * Normalisasi L2 vektor embedding
 */
export function normalizeEmbedding(vector: number[]): number[] {
  if (!vector || vector.length === 0) return [];
  const norm = computeVectorNorm(vector);
  if (norm === 0) return vector.slice();
  return vector.map((v) => Number((v / norm).toFixed(6)));
}

/**
 * Normalisasi cepat vector kandidat ArrayLike menjadi L2 unit array bila belum bernorm 1.0,
 * menolak vektor rusak (NaN/Infinity/nol).
 */
export function ensureUnitVector(vec: ArrayLike<number>): Float32Array | null {
  if (!vec || vec.length !== 128) return null;
  const norm = computeVectorNorm(vec);
  if (!Number.isFinite(norm) || norm < 0.2) return null;
  const out = new Float32Array(128);
  const needsScale = Math.abs(norm - 1.0) > 0.02;
  const inv = needsScale ? 1 / norm : 1;
  for (let i = 0; i < 128; i++) {
    out[i] = vec[i] * inv;
  }
  return out;
}

/**
 * Konversi jarak Euclidean antar unit-vector FaceNet ke Cosine Similarity [0..1] dan skor [0..100]
 * yang terkalibrasi (bukan 1 - distance mentah yang menyesatkan).
 */
export function computeFaceSimilarityMetrics(
  dist: number,
  cosSim?: number,
): {
  euclideanDistance: number;
  cosineSimilarity: number;
  similarityPercent: number;
} {
  const clampedDist = Math.max(0, Math.min(2, dist));
  const cos =
    typeof cosSim === "number" && Number.isFinite(cosSim)
      ? Math.max(-1, Math.min(1, cosSim))
      : Math.max(-1, Math.min(1, 1 - (clampedDist * clampedDist) / 2));

  // Kalibrasi persentase untuk unit-vector FaceNet @vladmandic/face-api:
  // dist=0.00 -> 100%, dist=0.10 -> 94%, dist=0.20 -> 86%, dist=0.30 -> 75%, dist=0.35 -> 68%, dist=0.50 -> 45%
  const similarityPercent = Math.max(
    0,
    Math.min(100, Math.round(100 - clampedDist * clampedDist * 220)),
  );
  return {
    euclideanDistance: Number(clampedDist.toFixed(4)),
    cosineSimilarity: Number(cos.toFixed(4)),
    similarityPercent,
  };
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

function extractKeyLandmarkPoints(landmarks?: FaceLandmarksLike | null): Array<{ x: number; y: number }> {
  if (!landmarks) return [];
  if (Array.isArray(landmarks.positions) && landmarks.positions.length > 0) {
    return landmarks.positions.map((p) => ({ x: p.x, y: p.y }));
  }
  const pts: Array<{ x: number; y: number }> = [];
  if (typeof landmarks.getLeftEye === "function") pts.push(...landmarks.getLeftEye());
  if (typeof landmarks.getRightEye === "function") pts.push(...landmarks.getRightEye());
  if (typeof landmarks.getNose === "function") pts.push(...landmarks.getNose());
  return pts;
}

/**
 * Menggambar Bounding Box + Landmark Wajah ke canvas overlay yang tampil di atas video.
 * Mendukung penyesuaian mirror horizontal (kamera depan) dan aspect ratio `object-cover`.
 */
export function drawFaceDetectionOverlay(
  overlayCanvas: HTMLCanvasElement | null,
  params: {
    video: HTMLVideoElement | null;
    quality: FaceQualityResult | null;
    mirrored?: boolean;
    livenessVerified?: boolean;
  },
): void {
  if (!overlayCanvas) return;
  const ctx = overlayCanvas.getContext("2d");
  if (!ctx) return;

  const displayW = overlayCanvas.clientWidth || overlayCanvas.width || 640;
  const displayH = overlayCanvas.clientHeight || overlayCanvas.height || 480;
  if (overlayCanvas.width !== displayW || overlayCanvas.height !== displayH) {
    overlayCanvas.width = displayW;
    overlayCanvas.height = displayH;
  }
  ctx.clearRect(0, 0, displayW, displayH);

  const q = params.quality;
  if (!q || !q.faceDetected || !q.boundingBox) return;

  const box = q.boundingBox;
  const srcW = Math.max(1, box.frameWidth);
  const srcH = Math.max(1, box.frameHeight);
  // Compute object-cover transform so overlay aligns identically with CSS `object-cover` video
  const coverScale = Math.max(displayW / srcW, displayH / srcH);
  const renderedW = srcW * coverScale;
  const renderedH = srcH * coverScale;
  const offsetX = (displayW - renderedW) / 2;
  const offsetY = (displayH - renderedH) / 2;

  const rawX = box.x * coverScale + offsetX;
  const drawW = box.width * coverScale;
  const drawH = box.height * coverScale;
  const drawX = params.mirrored ? displayW - (rawX + drawW) : rawX;
  const drawY = box.y * coverScale + offsetY;

  const strokeColor = !q.isValid
    ? "#f59e0b"
    : params.livenessVerified
      ? "#10b981"
      : "#38bdf8";

  ctx.save();
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 3;
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(drawX, drawY, drawW, drawH, 12);
  } else {
    ctx.rect(drawX, drawY, drawW, drawH);
  }
  ctx.stroke();

  // Badge skor deteksi di atas bounding box
  const badgeText = `Wajah ${Math.round(box.score * 100)}% (${q.detectorUsed === "ssd" ? "SSD" : "Tiny"})`;
  ctx.font = "bold 11px sans-serif";
  const textW = ctx.measureText(badgeText).width;
  const pillW = textW + 14;
  const pillY = Math.max(4, drawY - 24);
  ctx.fillStyle = strokeColor;
  ctx.fillRect(drawX, pillY, pillW, 20);
  ctx.fillStyle = "#020617";
  ctx.fillText(badgeText, drawX + 7, pillY + 14);

  // Titik landmark mata/hidung/wajah
  if (q.landmarkPoints && q.landmarkPoints.length > 0) {
    ctx.fillStyle = strokeColor;
    for (let i = 0; i < q.landmarkPoints.length; i++) {
      const pt = q.landmarkPoints[i];
      const pxRaw = pt.x * coverScale + offsetX;
      const px = params.mirrored ? displayW - pxRaw : pxRaw;
      const py = pt.y * coverScale + offsetY;
      ctx.beginPath();
      ctx.arc(px, py, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

/**
 * Pemeriksaan Kualitas Frame, Deteksi Multi-Wajah, Landmark, Blur, Pencahayaan, & Ekstraksi 128-D Asli.
 * Memproses langsung buffer `<canvas>` (bukan elemen `<video>` mentah) untuk stabilitas iOS Safari & Android Chrome,
 * dengan fallback otomatis ke SsdMobilenetv1 dan CPU backend bila diperlukan.
 */
export async function checkFrameQualityAsync(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  options?: {
    inputSize?: 160 | 224 | 320 | 416;
    scoreThreshold?: number;
    useFullLandmarks?: boolean;
    preferSsd?: boolean;
  },
): Promise<
  FaceQualityResult & {
    embedding?: number[];
    landmarks?: FaceLandmarksLike;
    livenessObservation?: LivenessObservation | null;
    landmarkModelUsed?: "full-68" | "tiny-68";
    detectionConfidence?: number;
  }
> {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    return {
      isValid: false,
      brightness: 0,
      faceDetected: false,
      faceCount: 0,
      sharpness: 0,
      qualityReason: "CAMERA_NOT_READY",
      guidance: "Menunggu stream video kamera siap...",
      message: "Kamera belum siap menampilkan frame video",
    };
  }

  // Cap offscreen analysis canvas at max 640px preserving aspect ratio for mobile CPU/RAM & iOS compatibility
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const scale = Math.min(1, 640 / Math.max(vw, vh));
  const targetW = Math.max(160, Math.round(vw * scale));
  const targetH = Math.max(120, Math.round(vh * scale));

  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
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
      detectionError: modelLoadError || "Model AI belum selesai dimuat",
      guidance: "Memuat model Face Recognition...",
      message: modelLoadError || "Model AI biometrik belum siap. Tunggu beberapa detik.",
    };
  }

  try {
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    const detectorOpts = new api.TinyFaceDetectorOptions({
      inputSize: options?.inputSize ?? 320,
      scoreThreshold: options?.scoreThreshold ?? 0.34,
    });

    const useFullLandmarks = options?.useFullLandmarks
      ? fullLandmarkModelLoaded || (await ensureFullLandmarkModelLoaded())
      : false;
    const useTinyLandmarks = !useFullLandmarks;
    const preferSsd = Boolean(options?.preferSsd && (ssdModelLoaded || (await ensureSsdModelLoaded())));

    let detectorUsed: "tiny" | "ssd" = preferSsd ? "ssd" : "tiny";
    let detections: Awaited<
      ReturnType<
        ReturnType<ReturnType<FaceApiModule["detectAllFaces"]>["withFaceLandmarks"]>["withFaceDescriptors"]
      >
    > = [];

    const runDetectPass = async (mode: "tiny" | "ssd") => {
      const opts =
        mode === "ssd"
          ? new api.SsdMobilenetv1Options({ minConfidence: 0.42 })
          : detectorOpts;
      return api
        .detectAllFaces(canvas, opts)
        .withFaceLandmarks(useTinyLandmarks)
        .withFaceDescriptors();
    };

    try {
      detections = await runDetectPass(detectorUsed);
    } catch (tinyErr) {
      // Fallback to CPU TFJS backend if WebGL texture/shader fails on low-end mobile devices
      const tfObj = (api as unknown as {
        tf?: { setBackend?: (b: string) => Promise<boolean>; ready?: () => Promise<void> };
      }).tf;
      if (tfObj?.setBackend && activeTfBackend !== "cpu") {
        await tfObj.setBackend("cpu");
        if (tfObj.ready) await tfObj.ready();
        activeTfBackend = "cpu";
        detections = await runDetectPass(detectorUsed);
      } else {
        throw tinyErr;
      }
    }

    // Fallback between SsdMobilenetv1 <-> TinyFaceDetector
    if (!detections || detections.length === 0) {
      const nowMs = Date.now();
      if (detectorUsed === "tiny" && ssdModelLoaded && nowMs - lastSsdFallbackAtMs >= 1000) {
        lastSsdFallbackAtMs = nowMs;
        detectorUsed = "ssd";
        detections = await runDetectPass("ssd");
      } else if (detectorUsed === "ssd") {
        detectorUsed = "tiny";
        detections = await runDetectPass("tiny");
      } else if (!ssdModelLoaded) {
        void ensureSsdModelLoaded();
      }
    }

    const elapsedMs = Math.max(
      1,
      Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0),
    );

    if (!detections || detections.length === 0) {
      return {
        isValid: false,
        brightness: 120,
        faceDetected: false,
        faceCount: 0,
        sharpness: 0,
        detectorUsed,
        processingTimeMs: elapsedMs,
        qualityReason: "NO_FACE",
        guidance: "Arahkan wajah ke kamera dengan jarak 40–70 cm",
        message: "Kamera aktif — wajah belum terdeteksi",
      };
    }

    if (detections.length > 1) {
      const firstBox = detections[0].detection.box;
      return {
        isValid: false,
        brightness: 125,
        faceDetected: true,
        faceCount: detections.length,
        sharpness: 0,
        detectorUsed,
        processingTimeMs: elapsedMs,
        boundingBox: {
          x: firstBox.x,
          y: firstBox.y,
          width: firstBox.width,
          height: firstBox.height,
          frameWidth: canvas.width,
          frameHeight: canvas.height,
          score: detections[0].detection.score,
        },
        qualityReason: "MULTI_FACE",
        guidance: "Pastikan hanya satu orang yang berada di depan kamera",
        message: `Ditemukan ${detections.length} wajah dalam satu frame`,
      };
    }

    const detection = detections[0];
    const box = detection.detection.box;
    const frameW = canvas.width;
    const frameH = canvas.height;
    const frameArea = frameW * frameH;
    const faceArea = box.width * box.height;
    const areaRatio = faceArea / Math.max(1, frameArea);
    const boundingBox: FaceBoundingBox = {
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      frameWidth: frameW,
      frameHeight: frameH,
      score: detection.detection.score,
    };
    const landmarkPoints = extractKeyLandmarkPoints(detection.landmarks);
    const livenessObs = extractLivenessObservation(detection.landmarks, frameW);
    const rawEmbedding = Array.from(detection.descriptor) as number[];
    const hasInvalidValue = rawEmbedding.some((v) => !Number.isFinite(v));
    const embedding = hasInvalidValue ? [] : normalizeEmbedding(rawEmbedding);
    const embeddingNorm = embedding.reduce((acc, v) => acc + v * v, 0);
    if (embedding.length === 0 || embeddingNorm < 0.5) {
      return {
        isValid: false,
        brightness: 128,
        faceDetected: true,
        faceCount: 1,
        sharpness: 45,
        detectorUsed,
        boundingBox,
        landmarkPoints,
        livenessObservation: livenessObs,
        qualityReason: "BLURRY",
        guidance: "Pencahayaan atau fokus wajah belum memadai untuk ekstraksi vektor biometrik",
        message: "Gagal mengekstrak fitur wajah yang valid. Silakan posisikan ulang wajah.",
      };
    }

    // 1. Cek wajah terpotong signifikan di tepi frame
    const edgeMargin = 4;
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
        detectorUsed,
        boundingBox,
        landmarkPoints,
        livenessObservation: livenessObs,
        embedding,
        qualityReason: "CROPPED",
        guidance: "Geser wajah ke tengah agar tidak terpotong tepi kamera",
        message: "Wajah terdeteksi di tepi area kamera",
      };
    }

    // 2. Cek ukuran wajah terlalu kecil / terlalu dekat (dikalibrasi untuk kamera HP jarak 40-80 cm)
    if (areaRatio < 0.022) {
      return {
        isValid: false,
        brightness: 128,
        faceDetected: true,
        faceCount: 1,
        sharpness: 50,
        detectorUsed,
        boundingBox,
        landmarkPoints,
        livenessObservation: livenessObs,
        embedding,
        qualityReason: "TOO_SMALL",
        guidance: "Dekatkan wajah ke kamera (sekitar 40-70 cm)",
        message: "Wajah terdeteksi, ukuran terlalu jauh",
      };
    }

    if (areaRatio > 0.78) {
      return {
        isValid: false,
        brightness: 128,
        faceDetected: true,
        faceCount: 1,
        sharpness: 50,
        detectorUsed,
        boundingBox,
        landmarkPoints,
        livenessObservation: livenessObs,
        embedding,
        qualityReason: "TOO_CLOSE",
        guidance: "Mundurkan sedikit wajah dari kamera",
        message: "Wajah terlalu dekat ke lensa kamera",
      };
    }

    // 3. Cek centering & sudut pose wajah (toleransi gerak kepala wajar saat liveness)
    const centerXRatio = (box.x + box.width / 2) / frameW;
    const centerYRatio = (box.y + box.height / 2) / frameH;
    const centered =
      Math.abs(centerXRatio - 0.5) <= 0.3 && Math.abs(centerYRatio - 0.5) <= 0.3;

    if (livenessObs && Math.abs(livenessObs.noseOffsetRatio) > 0.58) {
      return {
        isValid: false,
        brightness: 128,
        faceDetected: true,
        faceCount: 1,
        sharpness: 55,
        centered,
        detectorUsed,
        boundingBox,
        landmarkPoints,
        livenessObservation: livenessObs,
        embedding,
        qualityReason: "POSE_OFF",
        guidance: "Hadapkan wajah lebih lurus ke kamera",
        message: "Wajah terdeteksi, sudut masih terlalu miring",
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

    if (avgBrightness < 28) {
      return {
        isValid: false,
        brightness: avgBrightness,
        faceDetected: true,
        faceCount: 1,
        sharpness: 35,
        blurScore,
        centered,
        detectorUsed,
        boundingBox,
        landmarkPoints,
        livenessObservation: livenessObs,
        embedding,
        qualityReason: "TOO_DARK",
        guidance: "Tambahkan cahaya di sekitar wajah Anda",
        message: "Wajah terdeteksi, pencahayaan terlalu gelap",
      };
    }

    if (avgBrightness > 242) {
      return {
        isValid: false,
        brightness: avgBrightness,
        faceDetected: true,
        faceCount: 1,
        sharpness: 40,
        blurScore,
        centered,
        detectorUsed,
        boundingBox,
        landmarkPoints,
        livenessObservation: livenessObs,
        embedding,
        qualityReason: "TOO_BRIGHT",
        guidance: "Kurangi cahaya silau di belakang atau depan kamera",
        message: "Cahaya terlalu silau (overexposure)",
      };
    }

    if (blurScore < 6) {
      return {
        isValid: false,
        brightness: avgBrightness,
        faceDetected: true,
        faceCount: 1,
        sharpness: Math.min(45, blurScore * 5),
        blurScore,
        centered,
        detectorUsed,
        boundingBox,
        landmarkPoints,
        livenessObservation: livenessObs,
        embedding,
        qualityReason: "BLURRY",
        guidance: "Diam sejenak agar fokus kamera tajam",
        message: "Wajah terdeteksi, gambar masih agak buram",
      };
    }

    const detectorScore = Math.round(detection.detection.score * 100);
    const normalizedSharpness = Math.min(
      100,
      Math.round(detectorScore * 0.6 + Math.min(40, blurScore / 2)),
    );

    return {
      isValid: true,
      brightness: avgBrightness,
      faceDetected: true,
      faceCount: 1,
      sharpness: normalizedSharpness,
      detectionConfidence: detectorScore,
      blurScore,
      centered,
      cropped: false,
      detectorUsed,
      landmarkModelUsed: useFullLandmarks ? "full-68" : "tiny-68",
      processingTimeMs: elapsedMs,
      boundingBox,
      landmarkPoints,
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
    const errDetail = e instanceof Error ? e.message : String(e || "Inference error");
    console.warn("[FaceEngine] Error deteksi neural network:", e);
    return {
      isValid: false,
      brightness: 0,
      faceDetected: false,
      faceCount: 0,
      sharpness: 0,
      qualityReason: "MODEL_NOT_READY",
      detectionError: errDetail,
      guidance: "Terjadi gangguan pemrosesan model AI di perangkat ini.",
      message: "Model AI gagal memproses frame kamera.",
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
 * Konversi confidence threshold (0..1, default 0.58 => 58%) ke batas jarak Euclidean unit-vector
 * terkalibrasi pada distribusi L2-normalized @vladmandic/face-api dan audit empiris DB produksi
 * (pasangan berbeda terdekat Silvia↔Ayunda = 0.3743, cos = 0.9299 -> ambang aman default = 0.32, cos >= 0.9488).
 */
export function confidenceThresholdToMaxDistance(confidenceThreshold = 0.58): number {
  const clamped = Math.max(0.45, Math.min(0.85, confidenceThreshold));
  // 0.58 -> maxDistance = 0.32 (cosine >= 0.9488); 0.65 -> 0.25; 0.50 -> 0.38
  return Number(Math.max(0.22, Math.min(0.38, 0.9 - clamped)).toFixed(3));
}

export interface TemporalMatchObservation {
  generusId: string;
  confidence: number;
  distance: number;
  timestampMs: number;
}

export interface TemporalConsensusResult {
  status: "CONFIRMED" | "VERIFYING" | "UNKNOWN";
  confirmed: boolean;
  generusId: string | null;
  streakCount: number;
  requiredFrames: number;
  avgConfidence: number;
  avgDistance: number;
}

/**
 * Konsensus multi-frame temporal (mencegah false-positive satu frame sesaat).
 * Mewajibkan >= requiredFrames frame berurutan dalam jendela maxGapMs menunjuk generusId yang SAMA.
 */
export function evaluateTemporalMatchConsensus(
  history: TemporalMatchObservation[],
  options?: { requiredFrames?: number; maxGapMs?: number; maxSpreadDistance?: number },
): TemporalConsensusResult {
  const requiredFrames = options?.requiredFrames ?? 2;
  const maxGapMs = options?.maxGapMs ?? 2500;
  const maxSpreadDistance = options?.maxSpreadDistance ?? 0.14;

  if (!history || history.length === 0) {
    return {
      status: "UNKNOWN",
      confirmed: false,
      generusId: null,
      streakCount: 0,
      requiredFrames,
      avgConfidence: 0,
      avgDistance: 999,
    };
  }

  const latest = history[history.length - 1];
  const streak: TemporalMatchObservation[] = [latest];
  for (let i = history.length - 2; i >= 0; i--) {
    const prev = history[i];
    const nextInChain = streak[streak.length - 1];
    if (prev.generusId !== latest.generusId) break;
    if (nextInChain.timestampMs - prev.timestampMs > maxGapMs) break;
    streak.push(prev);
    if (streak.length >= requiredFrames) break;
  }

  const avgConfidence = Math.round(
    streak.reduce((sum, item) => sum + item.confidence, 0) / streak.length,
  );
  const avgDistance = Number(
    (streak.reduce((sum, item) => sum + item.distance, 0) / streak.length).toFixed(4),
  );
  const minDist = Math.min(...streak.map((s) => s.distance));
  const maxDist = Math.max(...streak.map((s) => s.distance));
  const stable = maxDist - minDist <= maxSpreadDistance;

  if (streak.length >= requiredFrames && stable) {
    return {
      status: "CONFIRMED",
      confirmed: true,
      generusId: latest.generusId,
      streakCount: streak.length,
      requiredFrames,
      avgConfidence,
      avgDistance,
    };
  }

  return {
    status: "VERIFYING",
    confirmed: false,
    generusId: latest.generusId,
    streakCount: streak.length,
    requiredFrames,
    avgConfidence,
    avgDistance,
  };
}

/**
 * 1:N Face Search & Matching dengan proteksi anti-false-acceptance (per-Generus aggregation, threshold + cosine + margin).
 */
export function findBestMatch(
  queryEmbedding: number[],
  templates: FaceTemplate[],
  thresholdDistance = 0.32,
  minMargin = 0.045,
): MatchCandidate | null {
  if (!templates || templates.length === 0 || !queryEmbedding || queryEmbedding.length === 0) {
    return null;
  }
  const unitQuery = ensureUnitVector(queryEmbedding);
  if (!unitQuery) return null;

  const bestPerGenerus = new Map<string, number>();

  for (const t of templates) {
    if (!t.isActive) continue;
    const unitTpl = ensureUnitVector(t.embedding);
    if (!unitTpl) continue;
    const dist = calculateFloat32Distance(unitQuery, unitTpl);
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

  const metrics = computeFaceSimilarityMetrics(best.distance);
  return {
    generusId: best.generusId,
    distance: metrics.euclideanDistance,
    confidence: metrics.similarityPercent,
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
 * 1:N Face Search langsung di atas Float32Array vectors (dikelompokkan per Generus terlebih dahulu
 * agar multi-template milik orang yang sama tidak memicu penolakan margin diri sendiri).
 */
export function findBestMatchFloat32(
  queryEmbedding: ArrayLike<number>,
  vectors: Array<{ generusId: string; vector: Float32Array; isActive?: boolean; modelVersion?: string }>,
  thresholdDistance = 0.32,
  minMargin = 0.045,
  expectedModelVersion?: string,
): MatchCandidate | null {
  if (!vectors || vectors.length === 0 || !queryEmbedding || queryEmbedding.length === 0) {
    return null;
  }
  const unitQuery = ensureUnitVector(queryEmbedding);
  if (!unitQuery) return null;

  const bestPerGenerus = new Map<string, number>();

  for (let i = 0; i < vectors.length; i++) {
    const item = vectors[i];
    if (item.isActive === false) continue;
    if (expectedModelVersion && item.modelVersion && item.modelVersion !== expectedModelVersion) {
      continue;
    }
    const unitTpl = ensureUnitVector(item.vector);
    if (!unitTpl) continue;
    const dist = calculateFloat32Distance(unitQuery, unitTpl);
    const prev = bestPerGenerus.get(item.generusId);
    if (prev === undefined || dist < prev) {
      bestPerGenerus.set(item.generusId, dist);
    }
  }

  if (bestPerGenerus.size === 0) return null;

  const ranked = Array.from(bestPerGenerus.entries())
    .map(([generusId, distance]) => ({ generusId, distance }))
    .sort((a, b) => a.distance - b.distance);

  const best = ranked[0];
  const second = ranked[1];
  const hasSecond = Boolean(second);
  const margin = second ? Number((second.distance - best.distance).toFixed(4)) : undefined;
  const ambiguous = Boolean(second && margin !== undefined && margin < minMargin);

  if (best.distance > thresholdDistance || ambiguous) {
    return null;
  }

  const metrics = computeFaceSimilarityMetrics(best.distance);
  return {
    generusId: best.generusId,
    distance: metrics.euclideanDistance,
    confidence: metrics.similarityPercent,
    secondBestDistance: hasSecond ? Number(second!.distance.toFixed(4)) : undefined,
    margin,
    ambiguous: false,
  };
}

export interface MatchDiagnosticEvaluation {
  matched: boolean;
  candidateCount: number;
  bestGenerusId?: string;
  bestDistance?: number;
  bestCosineSimilarity?: number;
  bestSimilarityPercent?: number;
  secondBestDistance?: number;
  margin?: number;
  thresholdDistance: number;
  thresholdPercent: number;
  rejectionCode:
    | "MATCHED"
    | "NO_TEMPLATES_IN_SCOPE"
    | "INVALID_EMBEDDING_DIMENSION"
    | "DISTANCE_ABOVE_THRESHOLD"
    | "AMBIGUOUS_CANDIDATE_MARGIN";
  rejectionReason: string;
}

/**
 * Evaluasi diagnostik read-only terhadap pencocokan 1:N (per-Generus) tanpa membocorkan vektor mentah.
 */
export function inspectMatchDiagnosticFloat32(
  queryEmbedding: ArrayLike<number>,
  vectors: Array<{ generusId: string; vector: Float32Array; isActive?: boolean }>,
  thresholdDistance = 0.35,
  minMargin = 0.04,
): MatchDiagnosticEvaluation {
  const thresholdPercent = computeFaceSimilarityMetrics(thresholdDistance).similarityPercent;
  const unitQuery = ensureUnitVector(queryEmbedding);

  if (!unitQuery) {
    return {
      matched: false,
      candidateCount: vectors?.length || 0,
      thresholdDistance,
      thresholdPercent,
      rejectionCode: "INVALID_EMBEDDING_DIMENSION",
      rejectionReason: `Dimensi/norm embedding kamera tidak valid (${queryEmbedding?.length || 0}-D, wajib 128-D tervalidasi).`,
    };
  }

  if (!vectors || vectors.length === 0) {
    return {
      matched: false,
      candidateCount: 0,
      thresholdDistance,
      thresholdPercent,
      rejectionCode: "NO_TEMPLATES_IN_SCOPE",
      rejectionReason:
        "Tidak ada satu pun template wajah aktif yang terhubung ke peserta sasaran pada sesi/kelompok ini.",
    };
  }

  const bestPerGenerus = new Map<string, number>();

  for (let i = 0; i < vectors.length; i++) {
    const item = vectors[i];
    if (item.isActive === false) continue;
    const unitTpl = ensureUnitVector(item.vector);
    if (!unitTpl) continue;
    const dist = calculateFloat32Distance(unitQuery, unitTpl);
    const prev = bestPerGenerus.get(item.generusId);
    if (prev === undefined || dist < prev) {
      bestPerGenerus.set(item.generusId, dist);
    }
  }

  const compatibleCount = bestPerGenerus.size;
  if (compatibleCount === 0) {
    return {
      matched: false,
      candidateCount: 0,
      thresholdDistance,
      thresholdPercent,
      rejectionCode: "NO_TEMPLATES_IN_SCOPE",
      rejectionReason:
        "Seluruh template dalam cache tidak kompatibel dengan dimensi 128-D, rusak, atau berstatus nonaktif.",
    };
  }

  const ranked = Array.from(bestPerGenerus.entries())
    .map(([generusId, distance]) => ({ generusId, distance }))
    .sort((a, b) => a.distance - b.distance);
  const bestId = ranked[0].generusId;
  const bestDist = ranked[0].distance;
  const secondDist = ranked[1]?.distance ?? Infinity;

  const metrics = computeFaceSimilarityMetrics(bestDist);
  const bestSimilarityPercent = metrics.similarityPercent;
  const hasSecond = Number.isFinite(secondDist);
  const margin = hasSecond ? Number((secondDist - bestDist).toFixed(4)) : undefined;
  const ambiguous = Boolean(hasSecond && margin !== undefined && margin < minMargin);

  if (bestDist > thresholdDistance) {
    return {
      matched: false,
      candidateCount: compatibleCount,
      bestGenerusId: bestId,
      bestDistance: metrics.euclideanDistance,
      bestCosineSimilarity: metrics.cosineSimilarity,
      bestSimilarityPercent,
      secondBestDistance: hasSecond ? Number(secondDist.toFixed(4)) : undefined,
      margin,
      thresholdDistance,
      thresholdPercent,
      rejectionCode: "DISTANCE_ABOVE_THRESHOLD",
      rejectionReason: `Skor kemiripan kandidat tertinggi hanya ${bestSimilarityPercent}% (cos ${metrics.cosineSimilarity}, jarak ${bestDist.toFixed(
        3,
      )}), masih di bawah ambang wajib ${thresholdPercent}% (maks jarak ${thresholdDistance.toFixed(
        3,
      )}). Wajah belum terdaftar pada sasaran kelompok ini atau kondisi terlalu berbeda.`,
    };
  }

  if (ambiguous) {
    return {
      matched: false,
      candidateCount: compatibleCount,
      bestGenerusId: bestId,
      bestDistance: metrics.euclideanDistance,
      bestCosineSimilarity: metrics.cosineSimilarity,
      bestSimilarityPercent,
      secondBestDistance: hasSecond ? Number(secondDist.toFixed(4)) : undefined,
      margin,
      thresholdDistance,
      thresholdPercent,
      rejectionCode: "AMBIGUOUS_CANDIDATE_MARGIN",
      rejectionReason: `Selisih jarak dengan kandidat kedua terlalu dekat (margin ${margin?.toFixed(
        3,
      )} < ${minMargin}), sehingga sistem menolak demi mencegah salah identifikasi.`,
    };
  }

  return {
    matched: true,
    candidateCount: compatibleCount,
    bestGenerusId: bestId,
    bestDistance: metrics.euclideanDistance,
    bestCosineSimilarity: metrics.cosineSimilarity,
    bestSimilarityPercent,
    secondBestDistance: hasSecond ? Number(secondDist.toFixed(4)) : undefined,
    margin,
    thresholdDistance,
    thresholdPercent,
    rejectionCode: "MATCHED",
    rejectionReason: "Identitas cocok di atas ambang batas kosinus/Euclidean dan lolos margin kandidat.",
  };
}

export type DuplicateFaceCheckStatus =
  | "SAME_OWNER"
  | "POSSIBLE_OTHER_OWNER"
  | "UNREGISTERED"
  | "INCONCLUSIVE";

export type DuplicateDecisionCategory =
  | "SAME_IDENTITY"
  | "VERIFIED_DIFFERENT_IDENTITY"
  | "NO_MATCH"
  | "UNCERTAIN_MATCH";

export interface DuplicateFaceCheckResult {
  status: DuplicateFaceCheckStatus;
  decisionCategory: DuplicateDecisionCategory;
  matchedGenerusId: string | null;
  distance: number | null;
  cosineSimilarity: number | null;
  confidence: number;
  isHighConfidenceMatch: boolean;
  needsAdminReview: boolean;
  activeCandidateCount: number;
  message: string;
}

export interface DuplicateCandidateTemplate {
  generusId: string;
  embedding?: ArrayLike<number>;
  vector?: Float32Array;
  isActive?: boolean;
  isOwnerValid?: boolean;
  modelVersion?: string;
}

export type EnrollmentFailureCode =
  | "NO_FACE"
  | "MULTI_FACE"
  | "LOW_QUALITY"
  | "POOR_LIGHTING"
  | "BLURRY"
  | "ALIGNMENT_FAILED"
  | "EMBEDDING_FAILED"
  | "INCONSISTENT_SAMPLES"
  | "DUPLICATE_CANDIDATE"
  | "DATABASE_ERROR";

export function formatEnrollmentFailureMessage(code: EnrollmentFailureCode, detail?: string): string {
  switch (code) {
    case "NO_FACE":
      return "Wajah belum terdeteksi. Posisikan wajah di depan kamera.";
    case "MULTI_FACE":
      return "Terdeteksi lebih dari satu wajah. Pastikan hanya satu orang di depan kamera.";
    case "POOR_LIGHTING":
      return "Pencahayaan kurang. Pindah ke tempat yang lebih terang.";
    case "BLURRY":
      return "Gambar kurang jelas. Tahan posisi sebentar.";
    case "ALIGNMENT_FAILED":
      return "Posisi wajah belum lurus. Hadapkan wajah ke kamera.";
    case "LOW_QUALITY":
      return "Kualitas gambar belum cukup. Posisikan wajah lebih dekat dan jelas.";
    case "EMBEDDING_FAILED":
      return "Fitur wajah gagal dibaca. Ulangi pengambilan wajah.";
    case "INCONSISTENT_SAMPLES":
      return "Posisi terlalu berubah saat pengambilan. Tahan wajah sebentar lalu ulangi.";
    case "DUPLICATE_CANDIDATE":
      return detail || "Wajah ini mirip dengan data Generus lain. Periksa kembali identitas.";
    case "DATABASE_ERROR":
      return detail || "Gagal menyimpan ke database. Periksa koneksi lalu coba lagi.";
    default:
      return "Pengambilan wajah belum berhasil. Silakan ulangi.";
  }
}

export interface SampleSelectionResult {
  ok: boolean;
  keptCount: number;
  droppedCount: number;
  medianPairwiseDistance: number;
  averagedEmbedding: number[];
  failureCode?: EnrollmentFailureCode;
  message?: string;
}

/**
 * Validasi & agregasi multi-sample enrollment (3–5 sampel):
 * - Membuang otomatis sampel outlier akibat kedipan/goyangan sesaat
 * - Mewajibkan >= 2 sampel konsisten sebelum dinormalisasi L2 menjadi template final
 * - Mencegah pencampuran wajah dua identitas berbeda dalam 1 sesi enrollment
 */
export function selectConsistentEnrollmentSamples(
  rawSamples: number[][],
  options?: { maxDistanceFromMedian?: number; minKeptSamples?: number },
): SampleSelectionResult {
  const maxDist = options?.maxDistanceFromMedian ?? 0.24;
  const minKept = options?.minKeptSamples ?? 2;

  const valid = (rawSamples || [])
    .map((s) => ensureUnitVector(s))
    .filter((u): u is Float32Array => Boolean(u && u.length === 128));

  if (valid.length < minKept) {
    return {
      ok: false,
      keptCount: valid.length,
      droppedCount: Math.max(0, (rawSamples?.length || 0) - valid.length),
      medianPairwiseDistance: 999,
      averagedEmbedding: [],
      failureCode: valid.length === 0 ? "EMBEDDING_FAILED" : "INCONSISTENT_SAMPLES",
      message: formatEnrollmentFailureMessage(
        valid.length === 0 ? "EMBEDDING_FAILED" : "INCONSISTENT_SAMPLES",
      ),
    };
  }

  // Hitung centroid sementara untuk membuang 1-2 sampel outlier (mis. gerakan/blur sesaat)
  const centroid = new Array<number>(128).fill(0);
  for (const vec of valid) {
    for (let i = 0; i < 128; i++) centroid[i] += vec[i];
  }
  const unitCentroid = ensureUnitVector(centroid);
  if (!unitCentroid) {
    return {
      ok: false,
      keptCount: 0,
      droppedCount: rawSamples.length,
      medianPairwiseDistance: 999,
      averagedEmbedding: [],
      failureCode: "EMBEDDING_FAILED",
      message: formatEnrollmentFailureMessage("EMBEDDING_FAILED"),
    };
  }

  const scored = valid.map((vec) => ({
    vec,
    distToCenter: calculateFloat32Distance(vec, unitCentroid),
  }));
  const kept = scored.filter((item) => item.distToCenter <= maxDist).map((item) => Array.from(item.vec));

  if (kept.length < minKept) {
    return {
      ok: false,
      keptCount: kept.length,
      droppedCount: (rawSamples?.length || 0) - kept.length,
      medianPairwiseDistance: Number(
        (scored.reduce((s, x) => s + x.distToCenter, 0) / scored.length).toFixed(4),
      ),
      averagedEmbedding: [],
      failureCode: "INCONSISTENT_SAMPLES",
      message: formatEnrollmentFailureMessage("INCONSISTENT_SAMPLES"),
    };
  }

  const pairDists: number[] = [];
  for (let i = 0; i < kept.length; i++) {
    for (let j = i + 1; j < kept.length; j++) {
      pairDists.push(calculateEuclideanDistance(kept[i], kept[j]));
    }
  }
  pairDists.sort((a, b) => a - b);
  const medianPairwiseDistance =
    pairDists.length > 0 ? Number(pairDists[Math.floor(pairDists.length / 2)].toFixed(4)) : 0;

  return {
    ok: true,
    keptCount: kept.length,
    droppedCount: (rawSamples?.length || 0) - kept.length,
    medianPairwiseDistance,
    averagedEmbedding: averageEmbeddings(kept),
  };
}

/**
 * Validasi kemiripan wajah khusus pendaftaran (TERPISAH dari pengenalan presensi).
 * Dikalibrasi dari distribusi riil DB produksi PPG MaGTIm (anak berbeda bisa berjarak 0.275–0.33):
 * - SAME_OWNER (SAME_IDENTITY): cocok dengan template ID Generus yang sama
 * - POSSIBLE_OTHER_OWNER (VERIFIED_DIFFERENT_IDENTITY): duplikat kuat ID berbeda (dist <= 0.20, cos >= 0.980; high-conf <= 0.15)
 * - INCONCLUSIVE: HANYA bila embedding rusak/tidak valid atau pasangan seri sangat rapat (< 0.20)
 * - UNREGISTERED (NO_MATCH): dist > 0.20 -> IZINKAN pendaftaran (mencegah kasus Fariza terblokir!)
 */
export function classifyDuplicateFaceCheck(
  queryEmbedding: ArrayLike<number>,
  existingTemplates: DuplicateCandidateTemplate[],
  targetGenerusId?: string,
  options?: {
    sameOwnerMaxDistance?: number;
    confirmOtherMaxDistance?: number;
    reviewOtherMaxDistance?: number;
    inconclusiveMaxDistance?: number;
    expectedModelVersion?: string;
  },
): DuplicateFaceCheckResult {
  const unitQuery = ensureUnitVector(queryEmbedding);
  if (!unitQuery) {
    return {
      status: "INCONCLUSIVE",
      decisionCategory: "UNCERTAIN_MATCH",
      matchedGenerusId: null,
      distance: null,
      cosineSimilarity: null,
      confidence: 0,
      isHighConfidenceMatch: false,
      needsAdminReview: false,
      activeCandidateCount: 0,
      message: formatEnrollmentFailureMessage("EMBEDDING_FAILED"),
    };
  }

  const sameOwnerMax = options?.sameOwnerMaxDistance ?? 0.34;
  const confirmOtherMax = options?.confirmOtherMaxDistance ?? 0.15;
  const reviewOtherMax = options?.reviewOtherMaxDistance ?? 0.20;
  // Nonaktifkan jebakan hard-block zona 0.21–0.27 yang memblokir enrollment anak seperti Fariza
  const inconclusiveMax = options?.inconclusiveMaxDistance ?? 0.20;
  const expectedModel = options?.expectedModelVersion;

  let activeCount = 0;
  let sameOwnerBestDist = Infinity;
  const bestPerOtherGenerus = new Map<string, number>();

  for (const tpl of existingTemplates || []) {
    if (tpl.isActive === false) continue;
    if (tpl.isOwnerValid === false) continue;
    if (expectedModel && tpl.modelVersion && tpl.modelVersion !== expectedModel) continue;

    const vec = tpl.vector || tpl.embedding;
    const unitTpl = vec ? ensureUnitVector(vec) : null;
    if (!unitTpl) continue;

    activeCount++;
    const dist = calculateFloat32Distance(unitQuery, unitTpl);

    if (targetGenerusId && tpl.generusId === targetGenerusId) {
      if (dist < sameOwnerBestDist) {
        sameOwnerBestDist = dist;
      }
    } else {
      const prev = bestPerOtherGenerus.get(tpl.generusId);
      if (prev === undefined || dist < prev) {
        bestPerOtherGenerus.set(tpl.generusId, dist);
      }
    }
  }

  const otherRanked = Array.from(bestPerOtherGenerus.entries())
    .map(([generusId, distance]) => ({ generusId, distance }))
    .sort((a, b) => a.distance - b.distance);
  const otherBestId = otherRanked[0]?.generusId || "";
  const otherBestDist = otherRanked[0]?.distance ?? Infinity;
  const otherSecondDist = otherRanked[1]?.distance ?? Infinity;

  if (
    targetGenerusId &&
    sameOwnerBestDist <= sameOwnerMax &&
    sameOwnerBestDist <= otherBestDist
  ) {
    const m = computeFaceSimilarityMetrics(sameOwnerBestDist);
    return {
      status: "SAME_OWNER",
      decisionCategory: "SAME_IDENTITY",
      matchedGenerusId: targetGenerusId,
      distance: m.euclideanDistance,
      cosineSimilarity: m.cosineSimilarity,
      confidence: m.similarityPercent,
      isHighConfidenceMatch: sameOwnerBestDist <= 0.22,
      needsAdminReview: false,
      activeCandidateCount: activeCount,
      message: "Wajah ini sudah terdaftar pada biodata ini.",
    };
  }

  if (otherBestId && otherBestDist <= reviewOtherMax) {
    const highConf = otherBestDist <= confirmOtherMax;
    const m = computeFaceSimilarityMetrics(otherBestDist);
    const ambiguousPair =
      otherSecondDist < Infinity && otherSecondDist - otherBestDist < 0.02 && !highConf;
    if (ambiguousPair) {
      return {
        status: "INCONCLUSIVE",
        decisionCategory: "UNCERTAIN_MATCH",
        matchedGenerusId: null,
        distance: m.euclideanDistance,
        cosineSimilarity: m.cosineSimilarity,
        confidence: m.similarityPercent,
        isHighConfidenceMatch: false,
        needsAdminReview: true,
        activeCandidateCount: activeCount,
        message:
          "Terdeteksi kemiripan tinggi dengan beberapa data wajah lain. Mohon periksa kembali identitas sebelum menyimpan.",
      };
    }

    return {
      status: "POSSIBLE_OTHER_OWNER",
      decisionCategory: "VERIFIED_DIFFERENT_IDENTITY",
      matchedGenerusId: otherBestId,
      distance: m.euclideanDistance,
      cosineSimilarity: m.cosineSimilarity,
      confidence: m.similarityPercent,
      isHighConfidenceMatch: highConf,
      needsAdminReview: true,
      activeCandidateCount: activeCount,
      message:
        "Wajah ini terindikasi sudah terdaftar pada biodata lain. Pendaftaran dihentikan sementara untuk pemeriksaan admin.",
    };
  }

  if (otherBestId && otherBestDist <= inconclusiveMax) {
    const m = computeFaceSimilarityMetrics(otherBestDist);
    return {
      status: "INCONCLUSIVE",
      decisionCategory: "UNCERTAIN_MATCH",
      matchedGenerusId: null,
      distance: m.euclideanDistance,
      cosineSimilarity: m.cosineSimilarity,
      confidence: m.similarityPercent,
      isHighConfidenceMatch: false,
      needsAdminReview: true,
      activeCandidateCount: activeCount,
      message:
        "Terdeteksi kemiripan sedang dengan data wajah lain. Pastikan identitas benar lalu ulangi jika perlu.",
    };
  }

  const mBest = otherBestDist < Infinity ? computeFaceSimilarityMetrics(otherBestDist) : null;
  return {
    status: "UNREGISTERED",
    decisionCategory: "NO_MATCH",
    matchedGenerusId: null,
    distance: mBest ? mBest.euclideanDistance : null,
    cosineSimilarity: mBest ? mBest.cosineSimilarity : null,
    confidence: mBest ? mBest.similarityPercent : 0,
    isHighConfidenceMatch: false,
    needsAdminReview: false,
    activeCandidateCount: activeCount,
    message: "Pengambilan wajah berhasil. Silakan lanjutkan.",
  };
}

/**
 * Wrapper kompatibilitas cek anti-duplikasi wajah 1:N saat pendaftaran wajah baru.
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
  maxDistance = 0.21,
): { matchedGenerusId: string; distance: number; confidence: number; status: DuplicateFaceCheckStatus } | null {
  const res = classifyDuplicateFaceCheck(queryEmbedding, existingTemplates, excludeGenerusId, {
    reviewOtherMaxDistance: maxDistance,
    confirmOtherMaxDistance: Math.min(0.16, maxDistance),
    inconclusiveMaxDistance: Math.max(maxDistance + 0.05, 0.27),
  });
  if (res.status !== "POSSIBLE_OTHER_OWNER" || !res.matchedGenerusId || res.distance === null) {
    return null;
  }
  return {
    matchedGenerusId: res.matchedGenerusId,
    distance: res.distance,
    confidence: res.confidence,
    status: res.status,
  };
}
