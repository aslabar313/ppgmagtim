import React, { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ScanFace,
  ShieldCheck,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  averageEmbeddings,
  calculateEuclideanDistance,
  checkFrameQualityAsync,
  classifyDuplicateFaceCheck,
  drawFaceDetectionOverlay,
  ensureFullLandmarkModelLoaded,
  evaluateLivenessSequence,
  FACE_MODEL_VERSION,
  initFaceApiModels,
  isFaceModelReady,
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
  onRevokeExisting?: () => Promise<void>;
}

const STATUS_META: Record<
  FaceRegistrationStatus,
  { label: string; badgeClass: string; icon: React.ReactNode }
> = {
  BELUM_TERDAFTAR: {
    label: "BELUM MENDAFTAR WAJAH",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-300",
    icon: <ScanFace className="h-3.5 w-3.5" />,
  },
  PROSES_REGISTRASI: {
    label: "PROSES REGISTRASI",
    badgeClass: "bg-blue-100 text-blue-800 border-blue-300",
    icon: <Loader2 className="h-3.5 w-3.5 animate-spin" />,
  },
  BERHASIL_TERDAFTAR: {
    label: "WAJAH BERHASIL DIDAFTARKAN",
    badgeClass: "bg-emerald-100 text-emerald-800 border-emerald-300",
    icon: <CheckCircle2 className="h-3.5 w-3.5" />,
  },
  GAGAL: {
    label: "PENDAFTARAN WAJAH GAGAL",
    badgeClass: "bg-rose-100 text-rose-800 border-rose-300",
    icon: <XCircle className="h-3.5 w-3.5" />,
  },
  PERLU_REGISTRASI_ULANG: {
    label: "PERLU REGISTRASI ULANG",
    badgeClass: "bg-amber-100 text-amber-800 border-amber-300",
    icon: <AlertTriangle className="h-3.5 w-3.5" />,
  },
};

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
  const [livenessText, setLivenessText] = useState(
    "Kedipkan mata atau gerakkan wajah sedikit saat kamera aktif.",
  );
  const [livenessVerified, setLivenessVerified] = useState(() => Boolean(initialCapture?.livenessVerified));
  const [isCapturing, setIsCapturing] = useState(false);
  const [captured, setCaptured] = useState<CapturedFaceRegistrationData | null>(initialCapture);
  const [localStatus, setLocalStatus] = useState<FaceRegistrationStatus>(initialStatus);
  const [localError, setLocalError] = useState<string | null>(null);
  const [duplicateReviewNotice, setDuplicateReviewNotice] = useState<{
    matchedGenerusId: string;
    ownerLabel: string;
    confidence: number;
    isHighConfidenceMatch: boolean;
  } | null>(null);
  const [adminOverrideChecked, setAdminOverrideChecked] = useState(false);
  const [adminOverrideReason, setAdminOverrideReason] = useState("");
  const [revoking, setRevoking] = useState(false);

  useEffect(() => {
    setLocalStatus(initialStatus);
    setCaptured(initialCapture || null);
    setLocalError(null);
    setDuplicateReviewNotice(null);
    setAdminOverrideChecked(false);
    setAdminOverrideReason("");
    setCameraError(null);
    livenessObsRef.current = [];
    setLivenessVerified(Boolean(initialCapture?.livenessVerified));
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
      streamRef.current.getTracks().forEach((t) => t.stop());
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

  // Attach MediaStream reliably once <video> is rendered
  useEffect(() => {
    if (cameraActive && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      void videoRef.current.play().catch(() => {});
    }
  }, [cameraActive]);

  const handleActivateCamera = async () => {
    setCameraError(null);
    setLocalError(null);
    attendanceVoiceQueue.unlock();
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      const msg = "Browser ini tidak mendukung akses kamera (getUserMedia).";
      setCameraError(msg);
      setLocalStatus("GAGAL");
      return;
    }

    setModelLoading(true);
    const loaded = await initFaceApiModels();
    setModelReady(loaded);
    setModelLoading(false);

    if (!loaded) {
      setCameraError("Model AI deteksi wajah gagal dimuat dari /models.");
      setLocalStatus("GAGAL");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      streamRef.current = stream;
      livenessObsRef.current = [];
      setLivenessVerified(false);
      setCameraActive(true);
      setLocalStatus("PROSES_REGISTRASI");
    } catch (err) {
      const msg =
        err instanceof Error && err.name === "NotAllowedError"
          ? "Izin kamera ditolak oleh browser. Aktifkan izin kamera pada pengaturan situs lalu coba lagi."
          : "Kamera tidak dapat diakses. Pastikan kamera tidak dipakai aplikasi lain.";
      setCameraError(msg);
      setLocalStatus("GAGAL");
    }
  };

  // Real-time face quality + bounding box + liveness monitoring while camera is active
  useEffect(() => {
    if (!cameraActive || captured) return;
    let active = true;

    const timer = setInterval(async () => {
      if (!active || !videoRef.current || !canvasRef.current || isCapturing) return;
      const q = await checkFrameQualityAsync(videoRef.current, canvasRef.current, {
        inputSize: 320,
        scoreThreshold: 0.36,
      });
      if (!active) return;
      setQuality(q);
      let nextLiveOk = livenessVerified;
      if (q.livenessObservation) {
        livenessObsRef.current.push(q.livenessObservation);
        if (livenessObsRef.current.length > 25) {
          livenessObsRef.current.shift();
        }
        const liveEval = evaluateLivenessSequence(livenessObsRef.current);
        nextLiveOk = liveEval.verified;
        setLivenessVerified(liveEval.verified);
        setLivenessText(liveEval.statusText);
      }
      drawFaceDetectionOverlay(overlayCanvasRef.current, {
        video: videoRef.current,
        quality: q.faceDetected ? q : null,
        mirrored: true,
        livenessVerified: nextLiveOk,
      });
    }, 300);

    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [cameraActive, captured, isCapturing, livenessVerified]);

  const handleCaptureFace = async () => {
    if (!videoRef.current || !canvasRef.current) return;
    if (!consentChecked) {
      setLocalError(
        "Centang persetujuan biometrik sukarela (peserta/orang tua/wali) terlebih dahulu.",
      );
      return;
    }
    const signer = (consentedBy || parentName || "").trim();
    if (signer.length < 2) {
      setLocalError(
        "Isi nama pemberi persetujuan (orang tua / wali / admin pendamping), terpisah dari nama pemilik wajah.",
      );
      return;
    }

    setIsCapturing(true);
    setLocalError(null);
    setLocalStatus("PROSES_REGISTRASI");

    try {
      await ensureFullLandmarkModelLoaded();
      const samples: number[][] = [];
      let totalSharpness = 0;
      let latestPreview = "";

      for (let i = 0; i < 3; i++) {
        const res = await checkFrameQualityAsync(videoRef.current, canvasRef.current, {
          useFullLandmarks: true,
          preferSsd: true,
        });
        if (!res.isValid || !res.embedding || res.embedding.length !== 128) {
          throw new Error(res.message || "Kualitas wajah belum memenuhi standar. Posisikan ulang.");
        }
        if (res.livenessObservation) {
          livenessObsRef.current.push(res.livenessObservation);
        }
        samples.push(res.embedding);
        totalSharpness += res.sharpness;
        if (i === 2) {
          latestPreview = canvasRef.current.toDataURL("image/jpeg", 0.85);
        }
        await new Promise((r) => setTimeout(r, 140));
      }

      // Check intra-capture consistency so blurred/shaken captures are rejected
      const d01 = calculateEuclideanDistance(samples[0], samples[1]);
      const d12 = calculateEuclideanDistance(samples[1], samples[2]);
      if (d01 > 0.25 || d12 > 0.25) {
        throw new Error("Gerakan terlalu cepat atau fokus berubah. Tahan wajah stabil sejenak lalu ulangi.");
      }

      const averaged = averageEmbeddings(samples);
      if (averaged.length !== 128) {
        throw new Error("Gagal membentuk template vektor wajah 128-D.");
      }

      // Sinkronkan kandidat terbaru dari cloud agar tidak memakai cache kedaluwarsa (BAGIAN 2 & 4)
      await syncFaceDataFromCloud({ includeTemplates: true });

      // Client-side 1:N duplicate check hanya terhadap pemilik aktif & non-terhapus
      const activeJamaah = getJamaahStore().jamaah.filter((j) => !j.isMerged && !j.isDeleted);
      const activeIdSet = new Set(activeJamaah.map((j) => j.id));
      const cachedVectors = getInMemoryFloat32Templates(activeIdSet).map((t) => ({
        generusId: t.generusId,
        vector: t.vector,
        isActive: true,
        isOwnerValid: activeIdSet.has(t.generusId),
      }));

      const dupCheck = classifyDuplicateFaceCheck(averaged, cachedVectors, generusId);
      let sameOwnerNotice: string | null = null;
      if (dupCheck.status === "SAME_OWNER") {
        sameOwnerNotice = dupCheck.message;
        setDuplicateReviewNotice(null);
      } else if (dupCheck.status === "POSSIBLE_OTHER_OWNER" && dupCheck.matchedGenerusId) {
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
            confidence: dupCheck.confidence,
            isHighConfidenceMatch: dupCheck.isHighConfidenceMatch,
          });
          attendanceVoiceQueue.enqueue({
            dedupKey: `reg-dup::${generusId || "new"}::${dupCheck.matchedGenerusId}`,
            kind: "ALREADY_REGISTERED",
            cooldownMs: 4000,
          });
          throw new Error(
            `Wajah ini terindikasi sudah terdaftar pada biodata lain (${ownerLabel}, skor ${dupCheck.confidence}%). Pendaftaran dihentikan sementara untuk pemeriksaan admin.`,
          );
        }
      } else if (dupCheck.status === "INCONCLUSIVE") {
        setDuplicateReviewNotice(null);
        attendanceVoiceQueue.enqueue({
          dedupKey: `reg-uncertain::${generusId || "new"}`,
          kind: "PROCESS_FAILED",
          cooldownMs: 4000,
        });
        throw new Error(dupCheck.message);
      } else {
        setDuplicateReviewNotice(null);
      }

      const liveEval = evaluateLivenessSequence(livenessObsRef.current);
      const capturePayload: CapturedFaceRegistrationData = {
        embedding: averaged,
        qualityScore: Math.round(totalSharpness / samples.length),
        livenessVerified: liveEval.verified,
        consentedBy: signer,
        modelVersion: FACE_MODEL_VERSION,
        previewDataUrl: latestPreview,
        ...(duplicateReviewNotice || adminOverrideChecked
          ? {
              overrideDuplicateCheck: adminOverrideChecked,
              overrideReason: adminOverrideReason.trim() || undefined,
            }
          : {}),
      };

      setCaptured(capturePayload);
      onCaptureReady(capturePayload);
      stopCamera();
      setLocalStatus("PROSES_REGISTRASI");
      if (sameOwnerNotice) {
        setLocalError(null);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Pengambilan wajah gagal.";
      setLocalError(msg);
      setLocalStatus("PERLU_REGISTRASI_ULANG");
      onCaptureReady(null);
    } finally {
      setIsCapturing(false);
    }
  };

  const handleRetry = () => {
    setCaptured(null);
    setLocalError(null);
    onCaptureReady(null);
    void handleActivateCamera();
  };

  const handleRevoke = async () => {
    if (!onRevokeExisting) return;
    setRevoking(true);
    try {
      await onRevokeExisting();
      setCaptured(null);
      onCaptureReady(null);
      setLocalStatus("BELUM_TERDAFTAR");
    } finally {
      setRevoking(false);
    }
  };

  const effectiveStatus = externalStatusOverride || localStatus;
  const meta = STATUS_META[effectiveStatus];
  const liveStageBadge = isCapturing
    ? { label: "PENGAMBILAN SAMPEL BERLANGSUNG", badgeClass: "bg-indigo-100 text-indigo-800 border-indigo-300", icon: meta.icon }
    : captured
      ? { label: "WAJAH BERHASIL DIDAFTARKAN (SIAP DISIMPAN)", badgeClass: "bg-emerald-100 text-emerald-800 border-emerald-300", icon: <CheckCircle2 className="h-3.5 w-3.5" /> }
      : cameraActive && quality?.faceDetected
        ? { label: "WAJAH TERDETEKSI", badgeClass: "bg-sky-100 text-sky-800 border-sky-300", icon: <CheckCircle2 className="h-3.5 w-3.5" /> }
        : cameraActive
          ? { label: "KAMERA AKTIF", badgeClass: "bg-blue-100 text-blue-800 border-blue-300", icon: <Camera className="h-3.5 w-3.5" /> }
          : meta;
  const displayError = externalError || localError || cameraError;

  return (
    <fieldset
      disabled={disabled}
      className="border border-slate-200 rounded-2xl p-3.5 sm:p-4 bg-slate-50/70 space-y-3"
    >
      <legend className="px-2 text-xs font-black uppercase tracking-wider text-indigo-800">
        Tahap 2 — Pendaftaran Wajah Generus (Opsional)
      </legend>

      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-black text-slate-900 flex items-center gap-1.5">
            <ScanFace className="h-4 w-4 text-indigo-600" />
            PENDAFTARAN WAJAH GENERUS
          </h3>
          <p className="text-xs text-slate-600 mt-0.5">
            Wajah digunakan untuk mendukung fitur Presensi Wajah PPG Magtim (berupa template
            vektor matematis terhubung ke ID Generus, bukan foto mentah). Pendaftaran bersifat
            opsional.
          </p>
        </div>

        <div role="status" aria-live="polite" className="shrink-0">
          <Badge
            variant="outline"
            className={`text-[11px] font-bold gap-1.5 px-2.5 py-1 ${liveStageBadge.badgeClass}`}
          >
            {liveStageBadge.icon}
            {liveStageBadge.label}
          </Badge>
        </div>
      </div>

      {/* Persetujuan Sukarela / Wali (Phase 8 Biometric Privacy) */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-bold text-slate-800">
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
            Persetujuan Biometrik Sukarela (Wajib sebelum aktifkan rekam wajah)
          </div>
          <span className="text-[11px] bg-slate-100 border border-slate-200 rounded-lg px-2 py-0.5 text-slate-700">
            Pemilik Wajah (Generus): <strong>{generusName || "-"}</strong>
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-center">
          <div>
            <label
              htmlFor="face-consent-signer"
              className="text-[11px] font-semibold text-slate-600 block mb-1"
            >
              Nama Pemberi Persetujuan (Orang Tua / Wali / Admin Pendamping)
            </label>
            <Input
              id="face-consent-signer"
              value={consentedBy}
              onChange={(e) => setConsentedBy(e.target.value)}
              placeholder={parentName || "Contoh: Nama Orang Tua / Wali"}
              className="h-9 text-xs bg-white"
            />
          </div>
          <label className="flex items-start gap-2 text-[11px] font-semibold text-slate-700 cursor-pointer pt-3 sm:pt-4">
            <input
              type="checkbox"
              checked={consentChecked}
              onChange={(e) => setConsentChecked(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              Setuju sukarela memproses fitur wajah untuk presensi PPG Magtim (opsi Manual/RFID
              tetap tersedia).
            </span>
          </label>
        </div>
      </div>

      {/* Area Kamera / Preview */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-start">
        <div className="relative rounded-xl overflow-hidden bg-slate-900 aspect-[4/3] border border-slate-300 flex items-center justify-center">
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
            <div className="relative z-20 w-full h-full">
              <img
                src={captured.previewDataUrl}
                alt={`Preview wajah ${generusName || "Generus"}`}
                className="w-full h-full object-cover"
                style={{ transform: "scaleX(-1)" }}
              />
              <div className="absolute bottom-2 left-2 right-2 bg-emerald-950/85 text-white text-[11px] px-2.5 py-1.5 rounded-lg flex items-center justify-between">
                <span className="font-bold flex items-center gap-1">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                  Template 128-D siap disimpan
                </span>
                <span className="font-mono">Mutu {captured.qualityScore}%</span>
              </div>
            </div>
          ) : !cameraActive ? (
            <div className="relative z-20 text-center p-4 text-slate-300 space-y-2">
              <Camera className="h-9 w-9 mx-auto text-slate-400" />
              <p className="text-xs font-medium">
                {initialStatus === "BERHASIL_TERDAFTAR"
                  ? "Wajah sudah terdaftar. Aktifkan kamera bila ingin mendaftarkan ulang."
                  : "Kamera belum aktif. Klik 'Aktifkan Kamera' untuk mulai."}
              </p>
            </div>
          ) : (
            <div
              className={`pointer-events-none absolute inset-4 rounded-full border-2 border-dashed transition-colors ${
                quality?.isValid ? "border-emerald-400" : "border-amber-300/80"
              }`}
            />
          )}
        </div>

        {/* Indikator Kualitas, Panduan, dan Tombol Kontrol */}
        <div className="space-y-2.5 text-xs">
          <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
            <div className="font-bold text-slate-800">Panduan &amp; Indikator Kualitas Wajah</div>
            <ul className="text-[11px] text-slate-600 space-y-1 list-disc pl-4">
              <li>Pastikan hanya 1 wajah berada di dalam bingkai oval kamera.</li>
              <li>Hadapkan wajah lurus dengan cahaya terang dan tidak silau.</li>
              <li>Kedipkan mata atau gerak wajar untuk pemeriksaan keaslian (liveness).</li>
            </ul>

            {cameraActive && quality && (
              <div
                className={`p-2 rounded-lg border text-[11px] font-semibold space-y-1 ${
                  quality.isValid
                    ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                    : "bg-amber-50 border-amber-200 text-amber-800"
                }`}
              >
                <div>{quality.message}</div>
                {quality.guidance && <div className="text-[10px] opacity-90">{quality.guidance}</div>}
                <div className="flex flex-wrap gap-2 pt-1 font-mono text-[10px]">
                  <span>Wajah: {quality.faceCount}</span>
                  <span>Cahaya: {quality.brightness}</span>
                  <span>Ketajaman: {quality.sharpness}%</span>
                  <span>Liveness: {livenessVerified ? "OK" : "Menunggu"}</span>
                </div>
                <div className="text-[10px] text-slate-600">{livenessText}</div>
              </div>
            )}

            {(externalStatusOverride === "BERHASIL_TERDAFTAR" ||
              (initialStatus === "BERHASIL_TERDAFTAR" && !externalStatusOverride && !captured)) && (
              <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-300 text-emerald-950 text-[11px] space-y-0.5">
                <div className="font-black text-emerald-800">PENDAFTARAN WAJAH BERHASIL</div>
                <div className="font-bold">{generusName || "Generus"}</div>
                <div className="font-mono text-[10px] text-emerald-700">Status: TEMPLATE TERSIMPAN</div>
              </div>
            )}

            {captured && (
              <div className="p-2 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-900 text-[11px]">
                <strong>Sampel Siap Disimpan:</strong> Klik tombol{" "}
                <strong>Simpan Data Generus</strong> di bawah agar biodata dan template wajah
                terhubung ke ID Generus di database.
              </div>
            )}

            {displayError && (
              <div
                role="alert"
                className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[11px] font-semibold space-y-2"
              >
                <div>{displayError}</div>
                {duplicateReviewNotice && !duplicateReviewNotice.isHighConfidenceMatch && (
                  <div className="bg-white border border-amber-300 rounded-lg p-2 text-slate-800 space-y-1.5 font-normal">
                    <div className="font-bold text-amber-900">
                      Pemeriksaan Kemiripan Borderline ({duplicateReviewNotice.confidence}%)
                    </div>
                    <p className="text-[10px] text-slate-600">
                      Jika Anda sudah memverifikasi secara langsung bahwa{" "}
                      <strong>{generusName || "Generus ini"}</strong> benar-benar berbeda dari{" "}
                      <strong>{duplicateReviewNotice.ownerLabel}</strong> (misal saudara kandung / kemiripan pencahayaan), centang verifikasi berikut lalu klik{" "}
                      <strong>Ambil / Gunakan Wajah</strong> lagi:
                    </p>
                    <label className="flex items-start gap-1.5 text-[10px] font-semibold text-slate-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={adminOverrideChecked}
                        onChange={(e) => setAdminOverrideChecked(e.target.checked)}
                        className="mt-0.5"
                      />
                      <span>Konfirmasi manual admin: bukan orang yang sama (dicatat di log audit).</span>
                    </label>
                    {adminOverrideChecked && (
                      <Input
                        value={adminOverrideReason}
                        onChange={(e) => setAdminOverrideReason(e.target.value)}
                        placeholder="Alasan verifikasi manual (min. 5 karakter, misal: Saudara / anak berbeda)..."
                        className="h-8 text-[11px] bg-slate-50"
                      />
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            {!cameraActive && !captured && (
              <Button
                type="button"
                variant="outline"
                onClick={handleActivateCamera}
                disabled={modelLoading}
                className="min-h-[44px] rounded-xl text-xs font-bold gap-1.5 bg-white border-indigo-300 text-indigo-800 hover:bg-indigo-50"
              >
                {modelLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Camera className="h-4 w-4" />
                )}
                {initialStatus === "BERHASIL_TERDAFTAR"
                  ? "Aktifkan Kamera (Daftar Ulang)"
                  : "Aktifkan Kamera"}
              </Button>
            )}

            {cameraActive && !captured && (
              <>
                <Button
                  type="button"
                  onClick={handleCaptureFace}
                  disabled={!quality?.isValid || isCapturing || !modelReady}
                  className="min-h-[44px] rounded-xl text-xs font-bold gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white"
                >
                  {isCapturing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4" />
                  )}
                  Ambil / Gunakan Wajah
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={stopCamera}
                  className="min-h-[44px] rounded-xl text-xs font-bold"
                >
                  Tutup Kamera
                </Button>
              </>
            )}

            {captured && (
              <Button
                type="button"
                variant="outline"
                onClick={handleRetry}
                className="min-h-[44px] rounded-xl text-xs font-bold gap-1.5 bg-white"
              >
                <RefreshCw className="h-4 w-4" />
                Ulangi Pengambilan
              </Button>
            )}

            {initialStatus === "BERHASIL_TERDAFTAR" && onRevokeExisting && !captured && (
              <Button
                type="button"
                variant="outline"
                onClick={handleRevoke}
                disabled={revoking}
                className="min-h-[44px] rounded-xl text-xs font-bold gap-1.5 text-rose-700 border-rose-200 hover:bg-rose-50 bg-white"
              >
                <Trash2 className="h-4 w-4" />
                {revoking ? "Menghapus..." : "Hapus Data Wajah"}
              </Button>
            )}
          </div>
        </div>
      </div>
    </fieldset>
  );
}
