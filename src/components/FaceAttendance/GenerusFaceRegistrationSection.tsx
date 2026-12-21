import React, { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Camera,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ScanFace,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  checkFrameQualityAsync,
  classifyDuplicateFaceCheck,
  drawFaceDetectionOverlay,
  ensureFullLandmarkModelLoaded,
  evaluateLivenessSequence,
  FACE_MODEL_VERSION,
  formatEnrollmentFailureMessage,
  initFaceApiModels,
  isFaceModelReady,
  selectConsistentEnrollmentSamples,
  type EnrollmentFailureCode,
  type LivenessObservation,
} from "@/lib/faceRecognitionEngine";
import {
  getInMemoryFloat32Templates,
  hydrateFaceTemplateCacheFromIdb,
  syncFaceDataFromCloud,
} from "@/lib/faceStorage";
import { attendanceVoiceQueue } from "@/lib/voiceQueue";
import { getJamaahStore } from "@/lib/jamaah/jamaahService";
import type {
  FaceQualityResult,
  FaceRegistrationStatus,
} from "@/components/FaceAttendance/types";

export interface CapturedFaceRegistrationData {
  embedding: number[];
  qualityScore: number;
  livenessVerified: boolean;
  consentedBy: string;
  modelVersion: string;
  previewDataUrl: string;
  overrideDuplicateCheck?: boolean;
  overrideReason?: string;
}

interface GenerusFaceRegistrationSectionProps {
  generusId?: string;
  generusName: string;
  parentName?: string;
  initialStatus: FaceRegistrationStatus;
  externalStatusOverride?: FaceRegistrationStatus;
  externalError?: string | null;
  initialCapture?: CapturedFaceRegistrationData | null;
  disabled?: boolean;
  onCaptureReady: (capture: CapturedFaceRegistrationData | null) => void;
  onConfirmUseFace?: () => void;
  onRevokeExisting?: () => Promise<void>;
  compact?: boolean;
}

function mapQualityReasonToFailureCode(reason?: string): EnrollmentFailureCode {
  if (reason === "NO_FACE") return "NO_FACE";
  if (reason === "MULTI_FACE") return "MULTI_FACE";
  if (reason === "TOO_DARK" || reason === "TOO_BRIGHT") return "POOR_LIGHTING";
  if (reason === "BLURRY") return "BLURRY";
  if (reason === "POSE_OFF" || reason === "CROPPED") return "ALIGNMENT_FAILED";
  return "LOW_QUALITY";
}

function logEnrollmentStage(
  stage: string,
  durationMs: number,
  status: "OK" | "FAIL",
  failureCode?: string,
): void {
  if (typeof console === "undefined") return;
  // Structured telemetry ONLY — never logs raw embeddings, photos, or tokens
  console.info("[FaceEnrollmentMetric]", {
    ts: new Date().toISOString(),
    stage,
    durationMs,
    status,
    failureCode: failureCode || null,
    modelVersion: FACE_MODEL_VERSION,
  });
}

export function GenerusFaceRegistrationSection({
  generusId,
  generusName,
  parentName,
  initialStatus,
  externalStatusOverride,
  externalError,
  initialCapture = null,
  disabled = false,
  onCaptureReady,
  onConfirmUseFace,
  onRevokeExisting,
}: GenerusFaceRegistrationSectionProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const livenessObsRef = useRef<LivenessObservation[]>([]);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [modelReady, setModelReady] = useState(() => isFaceModelReady());
  const [modelLoading, setModelLoading] = useState(false);

  const [consentChecked, setConsentChecked] = useState(() => Boolean(initialCapture));
  const [consentedBy, setConsentedBy] = useState(initialCapture?.consentedBy || parentName || "");
  const [quality, setQuality] = useState<FaceQualityResult | null>(null);
  const [isCapturing, setIsCapturing] = useState(false);
  const [captured, setCaptured] = useState<CapturedFaceRegistrationData | null>(initialCapture);
  const [localError, setLocalError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [duplicateReviewNotice, setDuplicateReviewNotice] = useState<{
    matchedGenerusId: string;
    ownerLabel: string;
    isHighConfidenceMatch: boolean;
  } | null>(null);
  const [adminOverrideChecked, setAdminOverrideChecked] = useState(false);
  const [adminOverrideReason, setAdminOverrideReason] = useState("");
  const [revoking, setRevoking] = useState(false);

  useEffect(() => {
    setCaptured(initialCapture || null);
    setLocalError(null);
    setStatusNotice(null);
    setDuplicateReviewNotice(null);
    setAdminOverrideChecked(false);
    setAdminOverrideReason("");
    setCameraError(null);
    livenessObsRef.current = [];
    if (initialStatus === "BERHASIL_TERDAFTAR" || initialCapture) {
      setConsentChecked(true);
    }
    if (initialCapture?.consentedBy) {
      setConsentedBy(initialCapture.consentedBy);
    }
  }, [generusId, initialStatus]);

  useEffect(() => {
    void hydrateFaceTemplateCacheFromIdb().then(() =>
      syncFaceDataFromCloud({ includeTemplates: true }),
    );
  }, []);

  useEffect(() => {
    if (parentName && !consentedBy) {
      setConsentedBy(parentName);
    }
  }, [parentName]);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (overlayCanvasRef.current) {
      const ctx = overlayCanvasRef.current.getContext("2d");
      ctx?.clearRect(0, 0, overlayCanvasRef.current.width, overlayCanvasRef.current.height);
    }
    setQuality(null);
    setCameraActive(false);
  };

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, []);

  useEffect(() => {
    if (cameraActive && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      void videoRef.current.play().catch(() => {});
    }
  }, [cameraActive]);

  const handleActivateCamera = async () => {
    setCameraError(null);
    setLocalError(null);
    setStatusNotice(null);
    attendanceVoiceQueue.unlock();
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setCameraError("Browser ini tidak mendukung akses kamera.");
      return;
    }

    const t0 = Date.now();
    setModelLoading(true);
    const loaded = await initFaceApiModels();
    setModelReady(loaded);
    setModelLoading(false);

    if (!loaded) {
      logEnrollmentStage("model_load", Date.now() - t0, "FAIL", "MODEL_NOT_READY");
      setCameraError("Sistem kamera belum siap. Coba muat ulang halaman.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      if (track) {
        track.onended = () => {
          setCameraActive(false);
          setCameraError("Kamera terhenti. Tekan Ambil Wajah untuk mengaktifkan kembali.");
        };
      }
      livenessObsRef.current = [];
      setCameraActive(true);
      logEnrollmentStage("camera_start", Date.now() - t0, "OK");
    } catch (err) {
      const isDenied =
        err instanceof Error &&
        (err.name === "NotAllowedError" || err.name === "PermissionDeniedError");
      logEnrollmentStage("camera_start", Date.now() - t0, "FAIL", isDenied ? "PERMISSION_DENIED" : "CAMERA_ERROR");
      setCameraError(
        isDenied
          ? "Izin kamera ditolak. Aktifkan izin kamera pada browser lalu coba lagi."
          : "Kamera tidak dapat diakses. Pastikan tidak dipakai aplikasi lain.",
      );
    }
  };

  // Validasi internal real-time (tanpa menampilkan angka debugging di layar)
  useEffect(() => {
    if (!cameraActive || captured) return;
    let active = true;

    const timer = setInterval(async () => {
      if (!active || !videoRef.current || !canvasRef.current || isCapturing) return;
      const q = await checkFrameQualityAsync(videoRef.current, canvasRef.current, {
        inputSize: 320,
        scoreThreshold: 0.34,
      });
      if (!active) return;
      setQuality(q);
      if (q.livenessObservation) {
        livenessObsRef.current.push(q.livenessObservation);
        if (livenessObsRef.current.length > 25) {
          livenessObsRef.current.shift();
        }
      }
      drawFaceDetectionOverlay(overlayCanvasRef.current, {
        video: videoRef.current,
        quality: q.faceDetected ? q : null,
        mirrored: true,
        livenessVerified: q.isValid,
      });
    }, 300);

    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [cameraActive, captured, isCapturing]);

  // Multi-sample enrollment (ambil hingga 5 frame, otomatis buang outlier/blur sesaat!)
  const handleCaptureFace = async () => {
    if (!cameraActive) {
      await handleActivateCamera();
      return;
    }
    if (!videoRef.current || !canvasRef.current) return;

    if (!consentChecked) {
      setLocalError("Centang persetujuan wali sebelum mengambil wajah.");
      return;
    }
    const signer = (consentedBy || parentName || "").trim();
    if (signer.length < 2) {
      setLocalError("Isi nama orang tua / wali / pemberi izin terlebih dahulu.");
      return;
    }

    setIsCapturing(true);
    setLocalError(null);
    setStatusNotice(null);

    const captureT0 = Date.now();
    try {
      await ensureFullLandmarkModelLoaded();
      const samples: number[][] = [];
      let totalSharpness = 0;
      let latestPreview = "";
      let lastFailureCode: EnrollmentFailureCode = "LOW_QUALITY";

      // Ambil hingga 5 percobaan singkat; cukup 3 sampel valid yang konsisten!
      for (let attempt = 0; attempt < 5; attempt++) {
        const res = await checkFrameQualityAsync(videoRef.current, canvasRef.current, {
          useFullLandmarks: true,
          preferSsd: true,
          scoreThreshold: 0.32,
        });
        if (res.livenessObservation) {
          livenessObsRef.current.push(res.livenessObservation);
        }
        if (res.isValid && res.embedding && res.embedding.length === 128) {
          samples.push(res.embedding);
          totalSharpness += res.sharpness;
          if (!latestPreview || attempt >= samples.length - 1) {
            latestPreview = canvasRef.current.toDataURL("image/jpeg", 0.85);
          }
          if (samples.length >= 3) break;
        } else {
          lastFailureCode = mapQualityReasonToFailureCode(res.qualityReason);
        }
        await new Promise((r) => setTimeout(r, 110));
      }

      if (samples.length < 2) {
        logEnrollmentStage("multi_sample_capture", Date.now() - captureT0, "FAIL", lastFailureCode);
        throw new Error(formatEnrollmentFailureMessage(lastFailureCode));
      }

      const selection = selectConsistentEnrollmentSamples(samples, {
        maxDistanceFromMedian: 0.24,
        minKeptSamples: 2,
      });
      if (!selection.ok || selection.averagedEmbedding.length !== 128) {
        logEnrollmentStage(
          "sample_consistency",
          Date.now() - captureT0,
          "FAIL",
          selection.failureCode || "INCONSISTENT_SAMPLES",
        );
        throw new Error(selection.message || formatEnrollmentFailureMessage("INCONSISTENT_SAMPLES"));
      }
      logEnrollmentStage("multi_sample_capture", Date.now() - captureT0, "OK");

      // Cek potensi duplikasi menggunakan aturan ENROLLMENT (terpisah dari recognition!)
      const dupT0 = Date.now();
      await syncFaceDataFromCloud({ includeTemplates: true });
      const activeJamaah = getJamaahStore().jamaah.filter((j) => !j.isMerged && !j.isDeleted);
      const activeIdSet = new Set(activeJamaah.map((j) => j.id));
      const cachedVectors = getInMemoryFloat32Templates(activeIdSet).map((t) => ({
        generusId: t.generusId,
        vector: t.vector,
        isActive: true,
        isOwnerValid: activeIdSet.has(t.generusId),
      }));

      const dupCheck = classifyDuplicateFaceCheck(
        selection.averagedEmbedding,
        cachedVectors,
        generusId,
      );
      logEnrollmentStage("duplicate_check", Date.now() - dupT0, dupCheck.status === "POSSIBLE_OTHER_OWNER" ? "FAIL" : "OK", dupCheck.status);

      if (dupCheck.status === "POSSIBLE_OTHER_OWNER" && dupCheck.matchedGenerusId) {
        const ownerRecord = activeJamaah.find((j) => j.id === dupCheck.matchedGenerusId);
        const ownerLabel = ownerRecord
          ? `${ownerRecord.namaLengkap} (${ownerRecord.nisInternal})`
          : dupCheck.matchedGenerusId;
        const canOverride =
          !dupCheck.isHighConfidenceMatch &&
          adminOverrideChecked &&
          adminOverrideReason.trim().length >= 5;
        if (!canOverride) {
          setDuplicateReviewNotice({
            matchedGenerusId: dupCheck.matchedGenerusId,
            ownerLabel,
            isHighConfidenceMatch: dupCheck.isHighConfidenceMatch,
          });
          attendanceVoiceQueue.enqueue({
            dedupKey: `reg-dup::${generusId || "new"}::${dupCheck.matchedGenerusId}`,
            kind: "ALREADY_REGISTERED",
            cooldownMs: 4000,
          });
          throw new Error(
            formatEnrollmentFailureMessage(
              "DUPLICATE_CANDIDATE",
              `Wajah terindikasi sama dengan ${ownerLabel}. Mohon periksa identitas.`,
            ),
          );
        }
      } else if (dupCheck.status === "INCONCLUSIVE") {
        const canOverride = adminOverrideChecked && adminOverrideReason.trim().length >= 5;
        if (!canOverride) {
          setDuplicateReviewNotice({
            matchedGenerusId: "",
            ownerLabel: "data wajah lain",
            isHighConfidenceMatch: false,
          });
          throw new Error(dupCheck.message);
        }
      } else {
        setDuplicateReviewNotice(null);
      }

      const liveEval = evaluateLivenessSequence(livenessObsRef.current);
      const capturePayload: CapturedFaceRegistrationData = {
        embedding: selection.averagedEmbedding,
        qualityScore: Math.round(totalSharpness / samples.length),
        livenessVerified: liveEval.verified,
        consentedBy: signer,
        modelVersion: FACE_MODEL_VERSION,
        previewDataUrl: latestPreview,
        ...(adminOverrideChecked
          ? {
              overrideDuplicateCheck: true,
              overrideReason: adminOverrideReason.trim() || "Verifikasi manual admin",
            }
          : {}),
      };

      setCaptured(capturePayload);
      onCaptureReady(capturePayload);
      setStatusNotice("Pengambilan wajah berhasil. Silakan tekan Gunakan Wajah.");
      stopCamera();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : formatEnrollmentFailureMessage("LOW_QUALITY");
      setLocalError(msg);
      onCaptureReady(null);
    } finally {
      setIsCapturing(false);
    }
  };

  const handleRetry = () => {
    setCaptured(null);
    setLocalError(null);
    setStatusNotice(null);
    onCaptureReady(null);
    void handleActivateCamera();
  };

  const handleRevoke = async () => {
    if (!onRevokeExisting) return;
    setRevoking(true);
    try {
      await onRevokeExisting();
      setCaptured(null);
      setStatusNotice(null);
      onCaptureReady(null);
    } finally {
      setRevoking(false);
    }
  };

  const displayError = externalError || localError || cameraError;
  const isAlreadyRegistered =
    (externalStatusOverride || initialStatus) === "BERHASIL_TERDAFTAR" && !captured;

  return (
    <fieldset disabled={disabled} className="space-y-2.5 min-w-0 flex flex-col">
      {/* Persetujuan wali 1 baris ringkas */}
      <div className="bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1.5 flex flex-col sm:flex-row sm:items-center gap-1.5 text-[11px]">
        <div className="flex items-center gap-1.5 flex-1 min-w-0">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
          <label htmlFor="face-consent-signer" className="sr-only">
            Nama Pemberi Persetujuan
          </label>
          <Input
            id="face-consent-signer"
            value={consentedBy}
            onChange={(e) => setConsentedBy(e.target.value)}
            placeholder={`Nama wali / pemberi izin (${parentName || "wajib"})`}
            className="h-8 text-[11px] bg-white flex-1 min-w-0"
          />
        </div>
        <label className="flex items-center gap-1.5 font-semibold text-slate-700 cursor-pointer shrink-0">
          <input
            type="checkbox"
            checked={consentChecked}
            onChange={(e) => setConsentChecked(e.target.checked)}
            className="h-4 w-4 accent-emerald-600"
          />
          <span>Setuju rekam wajah</span>
        </label>
      </div>

      {/* Preview Kamera Minimalis — Elemen Utama */}
      <div className="relative rounded-2xl overflow-hidden bg-slate-950 border border-slate-800 w-full h-[40dvh] min-h-[220px] max-h-[360px] sm:h-[44dvh] sm:max-h-[400px] landscape:h-[50dvh] flex items-center justify-center">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-150 ${cameraActive && !captured ? "opacity-100" : "opacity-0 pointer-events-none"}`}
          style={{ transform: "scaleX(-1)" }}
        />
        <canvas ref={canvasRef} className="hidden" />
        <canvas
          ref={overlayCanvasRef}
          className={`pointer-events-none absolute inset-0 w-full h-full z-10 ${cameraActive && !captured ? "opacity-100" : "opacity-0"}`}
        />

        {captured ? (
          <img
            src={captured.previewDataUrl}
            alt={`Foto wajah ${generusName || "Generus"}`}
            className="relative z-20 w-full h-full object-cover"
            style={{ transform: "scaleX(-1)" }}
          />
        ) : !cameraActive ? (
          <div className="relative z-20 text-center px-4 text-slate-200 space-y-2">
            <Camera className="h-10 w-10 mx-auto text-indigo-400" />
            <p className="text-xs font-semibold">
              {isAlreadyRegistered
                ? "Wajah sudah terdaftar"
                : "Tekan Ambil Wajah untuk membuka kamera"}
            </p>
          </div>
        ) : (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center p-4">
            <div
              className={`w-[46%] max-w-[200px] aspect-[3/4] rounded-full border-2 transition-colors ${
                quality?.isValid ? "border-emerald-400" : "border-white/75 border-dashed"
              }`}
            />
          </div>
        )}
      </div>

      {/* Pesan status singkat (hanya bila berhasil atau ada kendala) */}
      {statusNotice && !displayError && (
        <div
          role="status"
          aria-live="polite"
          className="px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-bold flex items-center gap-1.5"
        >
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          {statusNotice}
        </div>
      )}

      {displayError && (
        <div
          role="alert"
          className="px-3 py-2 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-[11px] font-semibold space-y-1.5"
        >
          <div>{displayError}</div>
          {duplicateReviewNotice && !duplicateReviewNotice.isHighConfidenceMatch && (
            <div className="bg-white border border-amber-300 rounded-lg p-2 text-slate-800 space-y-1 font-normal">
              <label className="flex items-start gap-1.5 text-[10px] font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={adminOverrideChecked}
                  onChange={(e) => setAdminOverrideChecked(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  Konfirmasi admin: {generusName || "Generus"} berbeda dari{" "}
                  <strong>{duplicateReviewNotice.ownerLabel}</strong>.
                </span>
              </label>
              {adminOverrideChecked && (
                <Input
                  value={adminOverrideReason}
                  onChange={(e) => setAdminOverrideReason(e.target.value)}
                  placeholder="Alasan singkat (min. 5 karakter)..."
                  className="h-7 text-[10px] bg-slate-50"
                />
              )}
            </div>
          )}
        </div>
      )}

      {/* Tombol Utama Tepat di Bawah Kamera: Ambil Wajah & Gunakan Wajah */}
      <div className="grid grid-cols-2 gap-2">
        <Button
          type="button"
          onClick={captured ? handleRetry : handleCaptureFace}
          disabled={modelLoading || isCapturing || (cameraActive && !modelReady)}
          className={`min-h-[46px] rounded-xl text-xs sm:text-sm font-black gap-1.5 ${
            captured
              ? "bg-white text-slate-800 border border-slate-300 hover:bg-slate-50"
              : "bg-indigo-600 hover:bg-indigo-700 text-white"
          }`}
          variant={captured ? "outline" : "default"}
        >
          {modelLoading || isCapturing ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : captured ? (
            <RefreshCw className="h-4 w-4" />
          ) : (
            <ScanFace className="h-4 w-4" />
          )}
          {modelLoading
            ? "Menyiapkan..."
            : isCapturing
              ? "Memproses..."
              : captured
                ? "Ulangi Wajah"
                : "Ambil Wajah"}
        </Button>

        <Button
          type="button"
          onClick={() => {
            if (captured && onConfirmUseFace) {
              onConfirmUseFace();
            }
          }}
          disabled={!captured || disabled}
          className="min-h-[46px] rounded-xl text-xs sm:text-sm font-black gap-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-200 disabled:text-slate-500 text-white"
        >
          <CheckCircle2 className="h-4 w-4" />
          Gunakan Wajah
        </Button>
      </div>

      {isAlreadyRegistered && onRevokeExisting && (
        <Button
          type="button"
          variant="outline"
          onClick={handleRevoke}
          disabled={revoking}
          className="w-full min-h-[38px] rounded-xl text-[11px] font-bold gap-1.5 text-rose-700 border-rose-200 hover:bg-rose-50 bg-white"
        >
          <Trash2 className="h-3.5 w-3.5" />
          {revoking ? "Menghapus..." : "Hapus Data Wajah Lama"}
        </Button>
      )}
    </fieldset>
  );
}
