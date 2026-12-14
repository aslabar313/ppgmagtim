import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RefreshCw,
  ScanFace,
  ShieldCheck,
  Square,
  SwitchCamera,
  UserCheck,
  Users,
  UserX,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { toast } from "sonner";
import {
  checkFrameQualityAsync,
  confidenceThresholdToMaxDistance,
  evaluateLivenessSequence,
  findBestMatchFloat32,
  initFaceApiModels,
  type LivenessObservation,
} from "@/lib/faceRecognitionEngine";
import {
  getInMemoryFloat32Templates,
  hydrateFaceTemplateCacheFromIdb,
  recordFaceScanEvent,
  syncFaceDataFromCloud,
} from "@/lib/faceStorage";
import { attendanceVoiceQueue, resolveSpokenName } from "@/lib/voiceQueue";
import {
  startAttendanceSessionOnServer,
  subscribePresensiRealtime,
  updateAttendanceSessionOnServer,
} from "@/lib/presensi/presensiClient";
import {
  downloadAttendanceExcel,
  downloadAttendancePdf,
} from "@/lib/presensi/reportExporter";
import { formatWhatsAppSessionReport } from "@/lib/whatsapp/whatsappService";
import { formatDateDDMMYYYY } from "@/lib/presensi/presensiService";
import type { PresensiActor } from "@/lib/presensi/rbac";
import type { JamaahEnriched } from "@/lib/jamaah/types";
import type {
  AttendanceEvent,
  AttendanceMethod,
  AttendanceSessionRecord,
  AttendanceSessionStatus,
  AttendanceTransaction,
} from "@/lib/presensi/types";
import type { FaceAttendanceRecordOutcome } from "./FaceAttendanceScanner";

interface WakeLockSentinelLike {
  released: boolean;
  release: () => Promise<void>;
}

interface FaceAttendanceKioskProps {
  actor: PresensiActor;
  event: AttendanceEvent;
  initialSession?: AttendanceSessionRecord;
  autoStartCamera?: boolean;
  targetParticipants: JamaahEnriched[];
  eventTransactions: AttendanceTransaction[];
  confidenceThreshold: number;
  requireLiveness: boolean;
  isOnline: boolean;
  onRecordAttendance: (
    generusId: string,
    meta: {
      confidence: number;
      livenessScore: number;
      livenessVerified: boolean;
      sessionId?: string;
      deviceInfo?: string;
    },
  ) => Promise<FaceAttendanceRecordOutcome>;
  onFallbackToManual: (participant: JamaahEnriched) => Promise<void>;
  onExitKiosk?: () => void;
  onNavigateToReports?: () => void;
  onRefresh: () => void;
}

type KioskBannerState =
  | {
      kind: "MATCHED_SAVED";
      participant: JamaahEnriched;
      confidence: number;
      time: string;
      statusKehadiran: string;
      syncedToServer: boolean;
      offline?: boolean;
    }
  | {
      kind: "ALREADY_PRESENT";
      participant: JamaahEnriched;
      confidence: number;
      time: string;
      existingStatus: string;
    }
  | {
      kind: "UNRECOGNIZED";
      message: string;
      time: string;
    }
  | {
      kind: "MULTI_FACE";
      faceCount: number;
      message: string;
      time: string;
    }
  | {
      kind: "VERIFICATION_FAILED";
      participant?: JamaahEnriched;
      message: string;
      time: string;
    };

const METHOD_LABELS: Record<AttendanceMethod, string> = {
  FACE_RECOGNITION: "Scan Wajah",
  RFID: "RFID",
  MANUAL: "Manual",
};

function formatIndonesianDate(isoDate: string): string {
  try {
    const [y, m, d] = isoDate.split("-").map(Number);
    if (!y || !m || !d) return isoDate;
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("id-ID", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  } catch {
    return isoDate;
  }
}

function formatDurationClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hh = String(Math.floor(s / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function getParticipantInitials(name: string): string {
  const parts = (name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "G";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function FaceAttendanceKiosk({
  actor,
  event,
  initialSession,
  autoStartCamera = false,
  targetParticipants,
  eventTransactions,
  confidenceThreshold,
  requireLiveness,
  isOnline,
  onRecordAttendance,
  onFallbackToManual,
  onExitKiosk,
  onNavigateToReports,
  onRefresh,
}: FaceAttendanceKioskProps) {
  const matchingInitialSession =
    initialSession && initialSession.kegiatanId === event.id && initialSession.status !== "ENDED"
      ? initialSession
      : undefined;
  const [isFullscreenLayout, setIsFullscreenLayout] = useState(true);
  const [sessionId, setSessionId] = useState<string>(matchingInitialSession?.id || "");
  const [sessionStatus, setSessionStatus] = useState<"IDLE" | AttendanceSessionStatus>(
    matchingInitialSession?.status || "IDLE",
  );
  const [sessionStartedAtMs, setSessionStartedAtMs] = useState<number | null>(
    matchingInitialSession
      ? Date.parse(matchingInitialSession.actualStartedAt || matchingInitialSession.startedAt) ||
          Date.now()
      : null,
  );
  const [elapsedSec, setElapsedSec] = useState(0);
  const [nowClock, setNowClock] = useState("--:--:--");

  const [modelReady, setModelReady] = useState(false);
  const [cloudSyncTick, setCloudSyncTick] = useState(0);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraLostWarning, setCameraLostWarning] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<"user" | "environment">("user");
  const [availableCameras, setAvailableCameras] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("");

  // Hardware + Digital Zoom Manual
  const [zoomLevel, setZoomLevel] = useState(1);
  const [hardwareZoomRange, setHardwareZoomRange] = useState<{
    min: number;
    max: number;
    step: number;
  } | null>(null);

  // Audio & Wake Lock
  const [audioEnabled, setAudioEnabled] = useState(true);
  const [audioVolume, setAudioVolume] = useState(1);
  const [wakeLockActive, setWakeLockActive] = useState(false);

  // Detection & Verification State
  const [guidanceText, setGuidanceText] = useState("Tekan 'Mulai Presensi' untuk mengaktifkan kamera & suara");
  const [isQualityGood, setIsQualityGood] = useState(false);
  const [faceCount, setFaceCount] = useState(0);
  const [livenessOk, setLivenessOk] = useState(!requireLiveness);
  const [banner, setBanner] = useState<KioskBannerState | null>(null);
  const [unrecognizedCount, setUnrecognizedCount] = useState(0);
  const [unrecognizedStreak, setUnrecognizedStreak] = useState(0);

  // Right-panel tab & End Session modal
  const [listTab, setListTab] = useState<"present" | "missing">("present");
  const [endSummaryOpen, setEndSummaryOpen] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const isLoopRunningRef = useRef(false);
  const livenessObsRef = useRef<LivenessObservation[]>([]);
  const cooldownRef = useRef<Record<string, number>>({});

  // Live Jakarta clock & session duration timer
  useEffect(() => {
    const updateTime = () => {
      setNowClock(
        new Date().toLocaleTimeString("id-ID", {
          timeZone: "Asia/Jakarta",
          hour12: false,
        }),
      );
      if (sessionStartedAtMs && sessionStatus === "ACTIVE") {
        setElapsedSec(Math.floor((Date.now() - sessionStartedAtMs) / 1000));
      }
    };
    updateTime();
    const timer = setInterval(updateTime, 1000);
    return () => clearInterval(timer);
  }, [sessionStartedAtMs, sessionStatus]);

  // Pre-load AI models + IndexedDB Float32Array biometric templates
  useEffect(() => {
    let active = true;
    void hydrateFaceTemplateCacheFromIdb().then(() => {
      if (active) setCloudSyncTick((t) => t + 1);
    });
    void initFaceApiModels().then((ready) => {
      if (!active) return;
      setModelReady(ready);
      if (!ready) {
        setGuidanceText("Gagal memuat model deteksi wajah. Muat ulang halaman.");
      }
    });
    void syncFaceDataFromCloud({
      includeTemplates: true,
      kelompokId: event.kelompokId,
      desaId: event.desaId,
    }).then((res) => {
      if (active && res.success) setCloudSyncTick((t) => t + 1);
    });
    return () => {
      active = false;
    };
  }, [event.kelompokId, event.desaId]);

  // Subscribe to Supabase Realtime updates so other terminals/admins reflect live
  useEffect(() => {
    return subscribePresensiRealtime(actor, {
      eventId: event.id,
      onUpdate: () => {
        onRefresh();
      },
    });
  }, [actor, event.id, onRefresh]);

  const targetIdSet = useMemo(
    () => new Set(targetParticipants.map((p) => p.id)),
    [targetParticipants],
  );

  const relevantTemplates = useMemo(
    () => getInMemoryFloat32Templates(targetIdSet),
    [targetIdSet, cloudSyncTick, cameraActive],
  );

  const eventPresentTransactions = useMemo(() => {
    return eventTransactions
      .filter((tx) => tx.eventId === event.id && tx.statusKehadiran !== "BELUM_ADA_KETERANGAN")
      .sort((a, b) => {
        const ta = Date.parse(b.transactionTime || b.createdAt || "") || 0;
        const tb = Date.parse(a.transactionTime || a.createdAt || "") || 0;
        return ta - tb;
      });
  }, [eventTransactions, event.id]);

  const txByParticipantId = useMemo(() => {
    const map = new Map<string, AttendanceTransaction>();
    for (const tx of eventPresentTransactions) {
      if (!map.has(tx.participantId)) {
        map.set(tx.participantId, tx);
      }
    }
    return map;
  }, [eventPresentTransactions]);

  const attendanceStats = useMemo(() => {
    const total = targetParticipants.length;
    let present = 0;
    for (const p of targetParticipants) {
      const tx = txByParticipantId.get(p.id);
      if (tx && (tx.statusKehadiran === "HADIR" || tx.statusKehadiran === "TERLAMBAT")) {
        present++;
      }
    }
    const missing = Math.max(0, total - txByParticipantId.size);
    const percentage = total > 0 ? Number(((present / total) * 100).toFixed(1)) : 0;
    return { total, present, missing, percentage };
  }, [targetParticipants, txByParticipantId]);

  const missingParticipants = useMemo(
    () => targetParticipants.filter((p) => !txByParticipantId.has(p.id)),
    [targetParticipants, txByParticipantId],
  );

  const releaseWakeLock = useCallback(async () => {
    if (wakeLockRef.current && !wakeLockRef.current.released) {
      try {
        await wakeLockRef.current.release();
      } catch {
        // Ignore wakeLock release errors
      }
    }
    wakeLockRef.current = null;
    setWakeLockActive(false);
  }, []);

  const requestWakeLock = useCallback(async () => {
    if (typeof navigator === "undefined") return;
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinelLike> };
    };
    if (!nav.wakeLock?.request) return;
    try {
      const sentinel = await nav.wakeLock.request("screen");
      wakeLockRef.current = sentinel;
      setWakeLockActive(true);
    } catch {
      setWakeLockActive(false);
    }
  }, []);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        track.onended = null;
        track.stop();
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    livenessObsRef.current = [];
    setHardwareZoomRange(null);
    setCameraActive(false);
  }, []);

  // Cleanup camera & wake lock on unmount
  useEffect(() => {
    return () => {
      stopCamera();
      void releaseWakeLock();
      attendanceVoiceQueue.clear();
    };
  }, [stopCamera, releaseWakeLock]);

  const applyCameraZoom = useCallback(
    async (nextZoom: number) => {
      const clamped = Number(Math.max(1, Math.min(2.5, nextZoom)).toFixed(2));
      setZoomLevel(clamped);
      const track = streamRef.current?.getVideoTracks()[0];
      if (track && hardwareZoomRange) {
        const hwVal = Math.max(
          hardwareZoomRange.min,
          Math.min(hardwareZoomRange.max, clamped),
        );
        try {
          await track.applyConstraints({
            advanced: [{ zoom: hwVal } as MediaTrackConstraintSet],
          });
        } catch {
          // Digital CSS scale fallback remains active seamlessly
        }
      }
    },
    [hardwareZoomRange],
  );

  const openCameraStream = useCallback(
    async (preferredFacing: "user" | "environment", explicitDeviceId?: string) => {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        toast.error("Browser tidak mendukung akses kamera.");
        return false;
      }
      const ready = modelReady || (await initFaceApiModels());
      setModelReady(ready);
      if (!ready) {
        toast.error("Model AI wajah belum siap. Coba muat ulang halaman.");
        return false;
      }

      stopCamera();

      try {
        const videoConstraints: MediaTrackConstraints = explicitDeviceId
          ? {
              deviceId: { exact: explicitDeviceId },
              width: { ideal: 640 },
              height: { ideal: 480 },
            }
          : {
              facingMode: preferredFacing,
              width: { ideal: 640 },
              height: { ideal: 480 },
            };

        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });
        streamRef.current = stream;
        setCameraLostWarning(null);
        setCameraActive(true);

        const track = stream.getVideoTracks()[0];
        if (track) {
          track.onended = () => {
            setCameraActive(false);
            setCameraLostWarning("Kamera terhenti. Ketuk 'Pulihkan Kamera' untuk melanjutkan.");
          };
          const caps =
            typeof track.getCapabilities === "function"
              ? (track.getCapabilities() as MediaTrackCapabilities & {
                  zoom?: { min: number; max: number; step: number };
                })
              : null;
          if (caps?.zoom && caps.zoom.max > caps.zoom.min) {
            setHardwareZoomRange({
              min: caps.zoom.min,
              max: Math.min(3, caps.zoom.max),
              step: caps.zoom.step || 0.1,
            });
          } else {
            setHardwareZoomRange(null);
          }
        }

        if (navigator.mediaDevices.enumerateDevices) {
          const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
          setAvailableCameras(devices.filter((d) => d.kind === "videoinput"));
        }

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => {});
        }
        return true;
      } catch (err) {
        const msg =
          err instanceof Error && err.name === "NotAllowedError"
            ? "Izin kamera ditolak oleh browser. Aktifkan izin kamera pada pengaturan situs lalu coba lagi."
            : "Kamera tidak dapat diakses. Pastikan tidak dipakai aplikasi lain.";
        toast.error(msg);
        setCameraLostWarning(msg);
        setCameraActive(false);
        return false;
      }
    },
    [modelReady, stopCamera],
  );

  const autoStartedRef = useRef(false);

  // Sync if initialSession changes (e.g. from ActivityScheduleSetupView)
  useEffect(() => {
    if (initialSession && initialSession.kegiatanId === event.id && initialSession.status !== "ENDED") {
      setSessionId(initialSession.id);
      setSessionStatus(initialSession.status);
      setSessionStartedAtMs(
        Date.parse(initialSession.actualStartedAt || initialSession.startedAt) || Date.now(),
      );
    }
  }, [initialSession, event.id]);

  // Ensure stream attaches cleanly whenever <video> renders
  useEffect(() => {
    if (cameraActive && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      void videoRef.current.play().catch(() => {});
    }
  }, [cameraActive]);

  // Tab visibility / focus recovery
  useEffect(() => {
    if (typeof document === "undefined") return;
    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        if (sessionStatus === "ACTIVE") {
          setCameraLostWarning(
            "Halaman presensi berpindah ke latar belakang. Pastikan layar tetap terbuka agar kamera tetap memindai.",
          );
        }
      } else if (document.visibilityState === "visible" && sessionStatus === "ACTIVE") {
        void requestWakeLock();
        const track = streamRef.current?.getVideoTracks()[0];
        if (!track || track.readyState !== "live") {
          setCameraLostWarning("Kamera terputus saat halaman tidak aktif. Ketuk 'Pulihkan Kamera'.");
          setCameraActive(false);
        } else {
          setCameraLostWarning(null);
        }
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, [sessionStatus, requestWakeLock]);

  // Auto-open camera when launched right after Admin taps 'MULAI PRESENSI'
  useEffect(() => {
    if (!autoStartCamera || autoStartedRef.current || cameraActive || sessionStatus === "ENDED") {
      return;
    }
    autoStartedRef.current = true;
    void (async () => {
      attendanceVoiceQueue.setEnabled(audioEnabled);
      attendanceVoiceQueue.setVolume(audioVolume);
      attendanceVoiceQueue.unlock();
      const okCam = await openCameraStream(facingMode, selectedDeviceId || undefined);
      if (okCam) {
        await requestWakeLock();
        setGuidanceText("Arahkan wajah ke dalam lingkaran kamera");
        if (!sessionId) {
          const res = await startAttendanceSessionOnServer(actor, {
            eventId: event.id,
            method: "FACE_RECOGNITION",
            deviceLabel:
              typeof navigator !== "undefined"
                ? `Kiosk Web (${navigator.platform || "Device"})`
                : "Kiosk Web",
          });
          setSessionId(res.session.id);
          setSessionStatus("ACTIVE");
          setSessionStartedAtMs(Date.now());
        } else if (sessionStatus === "PREPARATION" || sessionStatus === "IDLE") {
          setSessionStatus("ACTIVE");
          await updateAttendanceSessionOnServer(actor, {
            sessionId,
            status: "ACTIVE",
            unrecognizedCount,
          });
        }
      }
    })();
  }, [
    autoStartCamera,
    cameraActive,
    sessionStatus,
    sessionId,
    audioEnabled,
    audioVolume,
    openCameraStream,
    facingMode,
    selectedDeviceId,
    requestWakeLock,
    actor,
    event.id,
    unrecognizedCount,
  ]);

  const handleStartSession = async () => {
    attendanceVoiceQueue.setEnabled(audioEnabled);
    attendanceVoiceQueue.setVolume(audioVolume);
    attendanceVoiceQueue.unlock();

    const okCam = await openCameraStream(facingMode, selectedDeviceId || undefined);
    if (!okCam) return;

    await requestWakeLock();
    const res = await startAttendanceSessionOnServer(actor, {
      eventId: event.id,
      method: "FACE_RECOGNITION",
      deviceLabel:
        typeof navigator !== "undefined"
          ? `Kiosk Web (${navigator.platform || "Device"})`
          : "Kiosk Web",
    });

    setSessionId(res.session.id);
    setSessionStatus("ACTIVE");
    setSessionStartedAtMs(Date.now());
    setElapsedSec(0);
    setBanner(null);
    setUnrecognizedStreak(0);
    setGuidanceText("Arahkan wajah ke dalam lingkaran kamera");
    toast.success("Sesi presensi wajah dimulai. Layar siap memindai.");
  };

  const handlePauseSession = async () => {
    setSessionStatus("PAUSED");
    setGuidanceText("Sesi dijeda sementara. Klik 'Lanjutkan' untuk memindai kembali.");
    if (sessionId) {
      await updateAttendanceSessionOnServer(actor, {
        sessionId,
        status: "PAUSED",
        unrecognizedCount,
      });
    }
  };

  const handleResumeSession = async () => {
    attendanceVoiceQueue.unlock();
    if (!cameraActive) {
      const okCam = await openCameraStream(facingMode, selectedDeviceId || undefined);
      if (!okCam) return;
    }
    await requestWakeLock();
    setSessionStatus("ACTIVE");
    setCameraLostWarning(null);
    setGuidanceText("Arahkan wajah ke dalam lingkaran kamera");
    if (sessionId) {
      await updateAttendanceSessionOnServer(actor, {
        sessionId,
        status: "ACTIVE",
        unrecognizedCount,
      });
    }
  };

  const handleEndSession = async () => {
    stopCamera();
    await releaseWakeLock();
    attendanceVoiceQueue.clear();
    setSessionStatus("ENDED");
    if (sessionId) {
      await updateAttendanceSessionOnServer(actor, {
        sessionId,
        status: "ENDED",
        unrecognizedCount,
      });
    }
    setEndSummaryOpen(true);
  };

  const handleSwitchCamera = async () => {
    if (availableCameras.length > 1) {
      const currentIdx = availableCameras.findIndex((c) => c.deviceId === selectedDeviceId);
      const nextCam = availableCameras[(currentIdx + 1) % availableCameras.length];
      setSelectedDeviceId(nextCam.deviceId);
      const label = nextCam.label.toLowerCase();
      const guessedFacing =
        label.includes("back") || label.includes("rear") || label.includes("environment")
          ? "environment"
          : "user";
      setFacingMode(guessedFacing);
      if (cameraActive) {
        await openCameraStream(guessedFacing, nextCam.deviceId);
      }
      return;
    }

    const nextFacing = facingMode === "user" ? "environment" : "user";
    setFacingMode(nextFacing);
    setSelectedDeviceId("");
    if (cameraActive) {
      await openCameraStream(nextFacing);
    }
  };

  // Continuous Kiosk Face Recognition Loop
  useEffect(() => {
    if (!cameraActive || sessionStatus !== "ACTIVE") return;

    const maxDistance = confidenceThresholdToMaxDistance(confidenceThreshold);
    const adaptiveInputSize: 224 | 320 =
      typeof window !== "undefined" && window.innerWidth < 768 ? 224 : 320;

    const interval = setInterval(async () => {
      if (!videoRef.current || !canvasRef.current || isLoopRunningRef.current) return;
      if (relevantTemplates.length === 0) {
        setGuidanceText("Belum ada wajah terdaftar untuk kegiatan ini.");
        return;
      }

      isLoopRunningRef.current = true;
      try {
        const quality = await checkFrameQualityAsync(videoRef.current, canvasRef.current, {
          inputSize: adaptiveInputSize,
        });
        setIsQualityGood(quality.isValid);
        setFaceCount(quality.faceCount);
        setGuidanceText(quality.guidance || quality.message || "Lihat ke kamera...");

        const nowLabel = new Date().toLocaleTimeString("id-ID", {
          timeZone: "Asia/Jakarta",
          hour12: false,
        });

        if (quality.faceCount > 1) {
          setBanner({
            kind: "MULTI_FACE",
            faceCount: quality.faceCount,
            message: `Terdeteksi ${quality.faceCount} wajah. Mohon maju satu per satu.`,
            time: nowLabel,
          });
          livenessObsRef.current = [];
          return;
        }

        if (!quality.isValid || !quality.faceDetected || !quality.embedding) {
          return;
        }

        if (quality.livenessObservation) {
          livenessObsRef.current.push(quality.livenessObservation);
          if (livenessObsRef.current.length > 20) livenessObsRef.current.shift();
        }
        const liveEval = evaluateLivenessSequence(livenessObsRef.current);
        setLivenessOk(!requireLiveness || liveEval.verified);

        const match = findBestMatchFloat32(quality.embedding, relevantTemplates, maxDistance, 0.04);
        if (!match) {
          setUnrecognizedStreak((prev) => {
            const next = prev + 1;
            if (next === 4 || next % 10 === 0) {
              setUnrecognizedCount((c) => c + 1);
              setBanner({
                kind: "UNRECOGNIZED",
                message: "Wajah tidak dikenali. Silakan posisikan ulang atau gunakan Manual.",
                time: nowLabel,
              });
              attendanceVoiceQueue.setEnabled(audioEnabled);
              attendanceVoiceQueue.setVolume(audioVolume);
              attendanceVoiceQueue.enqueue({
                dedupKey: `unrecognized::${event.id}`,
                kind: "UNRECOGNIZED",
                cooldownMs: 5500,
              });
              recordFaceScanEvent({
                kegiatanId: event.id,
                sessionName: event.namaKegiatan,
                kelompok: event.kelompokName || event.desaName || event.cakupan,
                tanggal: event.tanggal,
                livenessScore: liveEval.score,
                statusResult: "unrecognized",
                failureReason: "Tidak cocok dengan template peserta sasaran",
                scannedBy: actor.username,
              });
            }
            return next;
          });
          return;
        }

        const student = targetParticipants.find((s) => s.id === match.generusId);
        if (!student) return;

        const nowMs = Date.now();
        if (cooldownRef.current[student.id] && nowMs - cooldownRef.current[student.id] < 4500) {
          return;
        }

        if (requireLiveness && !liveEval.verified) {
          if (livenessObsRef.current.length >= 6) {
            cooldownRef.current[student.id] = nowMs;
            setBanner({
              kind: "VERIFICATION_FAILED",
              participant: student,
              message: "Mohon kedipkan mata atau gerakkan wajah sedikit lalu coba lagi.",
              time: nowLabel,
            });
            livenessObsRef.current = [];
          }
          return;
        }

        cooldownRef.current[student.id] = nowMs;
        setUnrecognizedStreak(0);

        const existingTx = txByParticipantId.get(student.id);
        if (existingTx) {
          setBanner({
            kind: "ALREADY_PRESENT",
            participant: student,
            confidence: match.confidence,
            time: existingTx.waktuTap || nowLabel,
            existingStatus: existingTx.statusKehadiran,
          });
          attendanceVoiceQueue.setEnabled(audioEnabled);
          attendanceVoiceQueue.setVolume(audioVolume);
          attendanceVoiceQueue.enqueue({
            dedupKey: `already::${student.id}::${event.id}`,
            kind: "ALREADY_PRESENT",
            spokenName: resolveSpokenName(student),
            cooldownMs: 5000,
          });
          return;
        }

        const res = await onRecordAttendance(student.id, {
          confidence: match.confidence,
          livenessScore: liveEval.score,
          livenessVerified: liveEval.verified,
          sessionId: sessionId || undefined,
          deviceInfo:
            typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 120) : "Kiosk Web",
        });

        if (!res.ok) {
          if (res.duplicate) {
            setBanner({
              kind: "ALREADY_PRESENT",
              participant: student,
              confidence: match.confidence,
              time: nowLabel,
              existingStatus: res.statusKehadiran || "HADIR",
            });
            attendanceVoiceQueue.setEnabled(audioEnabled);
            attendanceVoiceQueue.setVolume(audioVolume);
            attendanceVoiceQueue.enqueue({
              dedupKey: `already::${student.id}::${event.id}`,
              kind: "ALREADY_PRESENT",
              spokenName: resolveSpokenName(student),
              cooldownMs: 5000,
            });
          } else {
            setBanner({
              kind: "VERIFICATION_FAILED",
              participant: student,
              message: res.error || "Gagal menyimpan presensi.",
              time: nowLabel,
            });
          }
          return;
        }

        livenessObsRef.current = [];
        setBanner({
          kind: "MATCHED_SAVED",
          participant: student,
          confidence: match.confidence,
          time: res.waktuTap || nowLabel,
          statusKehadiran: res.statusKehadiran || "HADIR",
          syncedToServer: Boolean(res.syncedToServer),
          offline: res.offline,
        });
        attendanceVoiceQueue.setEnabled(audioEnabled);
        attendanceVoiceQueue.setVolume(audioVolume);
        attendanceVoiceQueue.enqueue({
          dedupKey: `success::${student.id}::${event.id}`,
          kind: "SUCCESS",
          spokenName: resolveSpokenName(student),
          cooldownMs: 5000,
        });
        recordFaceScanEvent({
          kegiatanId: event.id,
          sessionName: event.namaKegiatan,
          kelompok: event.kelompokName || event.desaName || event.cakupan,
          tanggal: event.tanggal,
          matchedGenerusId: student.id,
          matchedNama: student.namaLengkap,
          confidenceScore: match.confidence,
          livenessScore: liveEval.score,
          statusResult: "success",
          scannedBy: actor.username,
        });
      } finally {
        isLoopRunningRef.current = false;
      }
    }, 250);

    return () => clearInterval(interval);
  }, [
    cameraActive,
    sessionStatus,
    relevantTemplates,
    targetParticipants,
    txByParticipantId,
    confidenceThreshold,
    requireLiveness,
    audioEnabled,
    audioVolume,
    sessionId,
    event,
    actor.username,
    onRecordAttendance,
  ]);

  const whatsAppPreviewText = useMemo(
    () =>
      formatWhatsAppSessionReport({
        namaKegiatan: event.namaKegiatan,
        kelompokName: event.kelompokName || "-",
        desaName: event.desaName || "-",
        tanggalDisplay: formatIndonesianDate(event.tanggal),
        totalGenerus: attendanceStats.total,
        hadirCount: attendanceStats.present,
        tidakHadirCount: attendanceStats.missing,
        statusText: "Presensi Selesai.",
      }),
    [event, attendanceStats],
  );

  const reportFilter = useMemo(
    () => ({
      periodType: "HARIAN" as const,
      startDate: event.tanggal,
      endDate: event.tanggal,
      eventId: event.id,
    }),
    [event.id, event.tanggal],
  );

  const statusPillMeta =
    sessionStatus === "ACTIVE"
      ? { label: "Sedang Berlangsung", cls: "bg-emerald-500 text-white" }
      : sessionStatus === "PAUSED"
        ? { label: "Dijeda", cls: "bg-amber-500 text-slate-950" }
        : sessionStatus === "ENDED"
          ? { label: "Selesai", cls: "bg-slate-600 text-white" }
          : sessionStatus === "PREPARATION"
            ? { label: "Persiapan", cls: "bg-indigo-500 text-white" }
            : { label: "Siap Mulai", cls: "bg-indigo-500 text-white" };

  return (
    <div
      className={
        isFullscreenLayout
          ? "fixed inset-0 z-50 bg-slate-950 text-slate-100 overflow-y-auto flex flex-col"
          : "rounded-3xl bg-slate-950 text-slate-100 border border-slate-800 overflow-hidden flex flex-col"
      }
    >
      {/* A. KIOSK HEADER */}
      <header className="bg-slate-900/95 border-b border-slate-800 px-3 sm:px-5 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 shrink-0">
        <div className="flex items-start sm:items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center shrink-0">
            <ScanFace className="w-6 h-6 text-emerald-400" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-black uppercase tracking-widest text-emerald-400">
                PPG MAGTIM • PRESENSI WAJAH
              </span>
              <Badge className={`text-[10px] font-black ${statusPillMeta.cls}`}>
                {statusPillMeta.label}
              </Badge>
              {sessionId && (
                <span className="text-[10px] font-mono text-slate-400 hidden sm:inline">
                  ID Sesi: {sessionId}
                </span>
              )}
            </div>
            <h3 className="text-sm sm:text-lg font-black text-white truncate">
              {event.namaKegiatan}
            </h3>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-300">
              <span>
                {event.kelompokName || event.cakupan}
                {event.desaName ? ` • ${event.desaName}` : ""}
              </span>
              <span>{formatDateDDMMYYYY(event.tanggal)}</span>
              <span className="text-slate-300 font-mono">
                ({event.waktuMulai} - {event.waktuSelesai} WIB
                {event.isOvernight && event.tanggalSelesai
                  ? ` s/d ${formatDateDDMMYYYY(event.tanggalSelesai)}`
                  : ""}
                )
              </span>
              <span className="font-mono text-emerald-300 flex items-center gap-1">
                <Clock className="w-3 h-3" /> {nowClock} WIB
              </span>
              {sessionStartedAtMs && (
                <span className="font-mono text-slate-300">
                  Durasi: {formatDurationClock(elapsedSec)}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Badge
            className={`text-[10px] font-bold gap-1 ${
              isOnline ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40" : "bg-rose-500/20 text-rose-300 border border-rose-500/40"
            }`}
          >
            {isOnline ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
            {isOnline ? "Online Realtime" : "Mode Offline"}
          </Badge>
          {wakeLockActive && (
            <Badge className="bg-indigo-500/20 text-indigo-200 border border-indigo-400/40 text-[10px] font-bold">
              Layar Terjaga
            </Badge>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setIsFullscreenLayout((v) => !v)}
            className="h-8 text-xs text-slate-300 hover:text-white hover:bg-slate-800"
          >
            {isFullscreenLayout ? (
              <>
                <Minimize2 className="w-3.5 h-3.5 mr-1" /> Perkecil
              </>
            ) : (
              <>
                <Maximize2 className="w-3.5 h-3.5 mr-1" /> Layar Penuh
              </>
            )}
          </Button>
          {onExitKiosk && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                stopCamera();
                void releaseWakeLock();
                onExitKiosk();
              }}
              className="h-8 text-xs bg-slate-800 border-slate-700 text-slate-100 hover:bg-slate-700"
            >
              Keluar Kiosk
            </Button>
          )}
        </div>
      </header>

      {/* MAIN RESPONSIVE BODY (Portrait Stack / Landscape Split) */}
      <main className="flex-1 p-3 sm:p-5 grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 max-w-[1600px] w-full mx-auto">
        {/* LEFT COLUMN: B. LIVE CAMERA + F. SESSION CONTROLS */}
        <section className="lg:col-span-7 flex flex-col gap-3">
          {cameraLostWarning && (
            <div
              role="alert"
              className="p-3 rounded-2xl bg-amber-500/15 border border-amber-400/50 text-amber-200 text-xs flex flex-wrap items-center justify-between gap-2"
            >
              <span className="flex items-center gap-2 font-semibold">
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                {cameraLostWarning}
              </span>
              <Button
                type="button"
                size="sm"
                onClick={handleResumeSession}
                className="h-8 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs rounded-xl"
              >
                <RefreshCw className="w-3.5 h-3.5 mr-1" /> Pulihkan Kamera
              </Button>
            </div>
          )}

          {/* Video Viewport */}
          <div className="relative rounded-3xl overflow-hidden bg-slate-900 aspect-[4/3] sm:aspect-[16/11] border-2 border-slate-800 shadow-2xl flex items-center justify-center">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`w-full h-full object-cover transition-transform duration-150 ${
                cameraActive ? "block" : "hidden"
              }`}
              style={{
                transform: `${facingMode === "user" ? "scaleX(-1) " : ""}scale(${
                  hardwareZoomRange ? 1 : zoomLevel
                })`,
              }}
            />
            <canvas ref={canvasRef} className="hidden" />

            {cameraActive ? (
              <>
                {/* Face Guide Frame */}
                <div className="absolute inset-0 pointer-events-none flex items-center justify-center p-4">
                  <div
                    className={`w-52 h-64 sm:w-64 sm:h-76 rounded-full border-4 transition-all duration-200 flex flex-col items-center justify-between py-3 px-4 ${
                      sessionStatus === "PAUSED"
                        ? "border-amber-400 bg-amber-500/10"
                        : banner?.kind === "MATCHED_SAVED"
                          ? "border-emerald-400 bg-emerald-500/15 shadow-[0_0_40px_rgba(16,185,129,0.45)]"
                          : faceCount > 1
                            ? "border-rose-400 bg-rose-500/15"
                            : isQualityGood
                              ? "border-emerald-400 bg-emerald-500/10"
                              : "border-white/60 border-dashed"
                    }`}
                  >
                    <span className="text-[11px] font-black uppercase tracking-wide px-3 py-1 rounded-full bg-slate-950/80 text-white text-center">
                      {sessionStatus === "PAUSED"
                        ? "Sesi Dijeda"
                        : faceCount > 1
                          ? `${faceCount} Wajah Terdeteksi`
                          : isQualityGood
                            ? livenessOk
                              ? "Memindai Identitas..."
                              : "Kedip / Gerak Sedikit"
                            : "Posisikan Wajah"}
                    </span>
                    <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-slate-950/75 text-emerald-300 flex items-center gap-1">
                      <ShieldCheck className="w-3 h-3" />
                      {relevantTemplates.length} Wajah Terdaftar
                    </span>
                  </div>
                </div>

                {/* Live Guidance Pill */}
                <div
                  role="status"
                  aria-live="polite"
                  className="absolute bottom-3 inset-x-3 bg-slate-950/85 backdrop-blur border border-slate-800 text-white text-xs sm:text-sm py-2.5 px-4 rounded-2xl flex items-center justify-between gap-2"
                >
                  <span className="flex items-center gap-2 font-semibold truncate">
                    {isQualityGood ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                    )}
                    <span className="truncate">{guidanceText}</span>
                  </span>
                  {zoomLevel > 1 && (
                    <Badge className="bg-slate-800 text-emerald-300 font-mono text-[10px] shrink-0">
                      Zoom {zoomLevel.toFixed(1)}x
                    </Badge>
                  )}
                </div>
              </>
            ) : (
              <div className="text-center p-6 space-y-4 max-w-sm">
                <div className="w-20 h-20 rounded-full bg-slate-800/80 border border-slate-700 mx-auto flex items-center justify-center text-emerald-400">
                  <Camera className="w-10 h-10" />
                </div>
                <div className="space-y-1">
                  <h4 className="text-lg font-black text-white">Siap Melakukan Presensi Wajah</h4>
                  <p className="text-xs sm:text-sm text-slate-300">
                    Tekan tombol hijau di bawah ini untuk mengaktifkan kamera dan notifikasi suara
                    nama Generus.
                  </p>
                </div>
                <Button
                  type="button"
                  onClick={handleStartSession}
                  disabled={!modelReady && relevantTemplates.length === 0}
                  className="min-h-[48px] px-6 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm shadow-lg shadow-emerald-500/25"
                >
                  <Play className="w-4 h-4 mr-2 fill-current" />
                  Mulai Presensi
                </Button>
              </div>
            )}
          </div>

          {/* F. KONTROL SESI & KAMERA */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-3 flex flex-wrap items-center justify-between gap-2.5">
            {/* Session Controls */}
            <div className="flex flex-wrap items-center gap-2">
              {sessionStatus === "IDLE" || sessionStatus === "ENDED" ? (
                <Button
                  type="button"
                  onClick={handleStartSession}
                  className="min-h-[44px] rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs sm:text-sm"
                >
                  <Play className="w-4 h-4 mr-1.5 fill-current" /> Mulai Presensi
                </Button>
              ) : sessionStatus === "ACTIVE" ? (
                <Button
                  type="button"
                  onClick={handlePauseSession}
                  className="min-h-[44px] rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs sm:text-sm"
                >
                  <Pause className="w-4 h-4 mr-1.5" /> Jeda
                </Button>
              ) : (
                <Button
                  type="button"
                  onClick={handleResumeSession}
                  className="min-h-[44px] rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs sm:text-sm"
                >
                  <Play className="w-4 h-4 mr-1.5 fill-current" /> Lanjutkan
                </Button>
              )}

              {(sessionStatus === "ACTIVE" || sessionStatus === "PAUSED") && (
                <Button
                  type="button"
                  variant="destructive"
                  onClick={handleEndSession}
                  className="min-h-[44px] rounded-xl font-black text-xs sm:text-sm"
                >
                  <Square className="w-3.5 h-3.5 mr-1.5 fill-current" /> Akhiri Sesi
                </Button>
              )}
            </div>

            {/* Camera Switch, Manual Zoom & Audio Controls */}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={handleSwitchCamera}
                className="min-h-[40px] rounded-xl bg-slate-800 border-slate-700 text-slate-100 hover:bg-slate-700 text-xs font-bold"
                title="Ganti kamera depan / belakang"
              >
                <SwitchCamera className="w-4 h-4 mr-1.5" />
                {facingMode === "user" ? "Kamera Depan" : "Kamera Belakang"}
              </Button>

              {/* Zoom Manual */}
              <div className="flex items-center bg-slate-800 border border-slate-700 rounded-xl p-0.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void applyCameraZoom(zoomLevel - 0.25)}
                  disabled={zoomLevel <= 1}
                  aria-label="Perkecil zoom kamera"
                  className="h-8 w-8 p-0 text-slate-200 hover:bg-slate-700"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </Button>
                <button
                  type="button"
                  onClick={() => void applyCameraZoom(1)}
                  className="px-2 text-[11px] font-mono font-bold text-emerald-300"
                  title="Reset zoom ke 1.0x"
                >
                  {zoomLevel.toFixed(1)}x
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void applyCameraZoom(zoomLevel + 0.25)}
                  disabled={zoomLevel >= 2.5}
                  aria-label="Perbesar zoom kamera"
                  className="h-8 w-8 p-0 text-slate-200 hover:bg-slate-700"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </Button>
              </div>

              {/* Audio Controls */}
              <div className="flex items-center gap-1.5 bg-slate-800 border border-slate-700 rounded-xl px-2 py-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    const next = !audioEnabled;
                    setAudioEnabled(next);
                    attendanceVoiceQueue.setEnabled(next);
                    if (next) attendanceVoiceQueue.unlock();
                  }}
                  aria-label={audioEnabled ? "Matikan suara" : "Aktifkan suara"}
                  className="h-7 w-7 p-0 hover:bg-slate-700"
                >
                  {audioEnabled ? (
                    <Volume2 className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <VolumeX className="w-4 h-4 text-slate-400" />
                  )}
                </Button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.1}
                  value={audioVolume}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setAudioVolume(v);
                    attendanceVoiceQueue.setVolume(v);
                  }}
                  aria-label="Volume suara"
                  className="w-14 accent-emerald-400"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setAudioEnabled(true);
                    attendanceVoiceQueue.setEnabled(true);
                    attendanceVoiceQueue.setVolume(audioVolume);
                    attendanceVoiceQueue.testVoice();
                  }}
                  className="h-7 px-2 text-[11px] font-bold text-emerald-300 hover:bg-slate-700"
                >
                  Tes Suara
                </Button>
              </div>
            </div>
          </div>
        </section>

        {/* RIGHT COLUMN: C. IDENTITAS GENERUS + D. STATISTIK + E. DAFTAR PRESENSI REALTIME */}
        <section className="lg:col-span-5 flex flex-col gap-3 min-h-0">
          {/* C. IDENTITAS GENERUS */}
          <div
            aria-live="polite"
            className="bg-slate-900 border border-slate-800 rounded-3xl p-4 shadow-xl"
          >
            {!banner ? (
              <div className="flex items-center gap-3 text-slate-400 py-2">
                <div className="w-14 h-14 rounded-2xl bg-slate-800 border border-slate-700 flex items-center justify-center shrink-0">
                  <UserCheck className="w-7 h-7 text-slate-500" />
                </div>
                <div>
                  <div className="text-xs font-black uppercase tracking-wider text-slate-300">
                    Identitas Generus
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Foto, nama lengkap, NIS, dan status presensi akan tampil di sini saat wajah
                    dikenali.
                  </p>
                </div>
              </div>
            ) : banner.kind === "MATCHED_SAVED" || banner.kind === "ALREADY_PRESENT" ? (
              <div
                className={`flex items-center gap-3.5 p-3 rounded-2xl border ${
                  banner.kind === "MATCHED_SAVED"
                    ? "bg-emerald-500/15 border-emerald-400/50"
                    : "bg-amber-500/15 border-amber-400/50"
                }`}
              >
                {banner.participant.fotoUrl ? (
                  <img
                    src={banner.participant.fotoUrl}
                    alt={banner.participant.namaLengkap}
                    className="w-16 h-16 rounded-2xl object-cover border-2 border-white/30 shrink-0"
                  />
                ) : (
                  <div className="w-16 h-16 rounded-2xl bg-emerald-600 text-white font-black text-xl flex items-center justify-center shrink-0 border-2 border-white/20">
                    {getParticipantInitials(banner.participant.namaLengkap)}
                  </div>
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge
                      className={
                        banner.kind === "MATCHED_SAVED"
                          ? "bg-emerald-500 text-slate-950 font-black text-[10px]"
                          : "bg-amber-500 text-slate-950 font-black text-[10px]"
                      }
                    >
                      {banner.kind === "MATCHED_SAVED"
                        ? `BERHASIL • ${banner.statusKehadiran}`
                        : `SUDAH PRESENSI (${banner.existingStatus})`}
                    </Badge>
                    {banner.kind === "MATCHED_SAVED" && (
                      <Badge
                        variant="outline"
                        className="text-[10px] border-slate-600 text-slate-200"
                      >
                        {banner.syncedToServer ? "Tersimpan Cloud" : "Antrean Offline"}
                      </Badge>
                    )}
                  </div>
                  <h4 className="text-base sm:text-lg font-black text-white truncate">
                    {banner.participant.namaLengkap}
                  </h4>
                  <div className="text-xs text-slate-200 flex flex-wrap gap-x-2.5">
                    <span className="font-mono">{banner.participant.nisInternal}</span>
                    <span>
                      {banner.participant.namaKelompok} ({banner.participant.namaDesa})
                    </span>
                    <span className="font-mono text-emerald-300">Pukul {banner.time}</span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-3 p-3 rounded-2xl bg-rose-500/15 border border-rose-400/50">
                <div className="w-12 h-12 rounded-2xl bg-rose-500/20 flex items-center justify-center shrink-0">
                  {banner.kind === "MULTI_FACE" ? (
                    <Users className="w-6 h-6 text-rose-300" />
                  ) : (
                    <UserX className="w-6 h-6 text-rose-300" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-black text-rose-200 uppercase">
                    {banner.kind === "MULTI_FACE"
                      ? `Lebih Dari 1 Wajah (${banner.faceCount})`
                      : banner.kind === "UNRECOGNIZED"
                        ? "Wajah Tidak Dikenali"
                        : "Perlu Posisi Ulang"}
                  </div>
                  <p className="text-xs text-rose-100 mt-0.5">{banner.message}</p>
                </div>
              </div>
            )}
          </div>

          {/* D. INFORMASI KEHADIRAN (5 METRIK) */}
          <div className="grid grid-cols-5 gap-2">
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-2.5 text-center">
              <div className="text-[10px] text-slate-400 font-bold">Terdaftar</div>
              <div className="text-lg font-black text-white">{attendanceStats.total}</div>
            </div>
            <div className="bg-emerald-500/15 border border-emerald-500/30 rounded-2xl p-2.5 text-center">
              <div className="text-[10px] text-emerald-300 font-bold">Hadir</div>
              <div className="text-lg font-black text-emerald-300">{attendanceStats.present}</div>
            </div>
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-2.5 text-center">
              <div className="text-[10px] text-slate-400 font-bold">Belum</div>
              <div className="text-lg font-black text-amber-300">{attendanceStats.missing}</div>
            </div>
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-2.5 text-center">
              <div className="text-[10px] text-slate-400 font-bold">Persen</div>
              <div className="text-lg font-black text-white">{attendanceStats.percentage}%</div>
            </div>
            <div className="bg-rose-500/10 border border-rose-500/25 rounded-2xl p-2.5 text-center">
              <div className="text-[10px] text-rose-300 font-bold truncate">Tak Dikenal</div>
              <div className="text-lg font-black text-rose-300">{unrecognizedCount}</div>
            </div>
          </div>

          {/* E. DAFTAR PRESENSI REAL-TIME & FALLBACK MANUAL */}
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-3.5 flex-1 flex flex-col min-h-[260px] max-h-[430px]">
            <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-800">
              <div className="flex gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setListTab("present")}
                  className={`h-8 rounded-xl text-xs font-bold ${
                    listTab === "present"
                      ? "bg-emerald-500 text-slate-950 hover:bg-emerald-400"
                      : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                  }`}
                >
                  Sudah Presensi ({eventPresentTransactions.length})
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setListTab("missing")}
                  className={`h-8 rounded-xl text-xs font-bold ${
                    listTab === "missing"
                      ? "bg-amber-500 text-slate-950 hover:bg-amber-400"
                      : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                  }`}
                >
                  Manual / Belum ({missingParticipants.length})
                </Button>
              </div>
              {unrecognizedStreak >= 4 && (
                <span className="text-[10px] text-amber-300 font-semibold">
                  Bisa catat manual
                </span>
              )}
            </div>

            {listTab === "present" ? (
              <div className="overflow-y-auto flex-1 mt-2">
                {eventPresentTransactions.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-xs text-slate-500 py-8 text-center">
                    Belum ada Generus yang tercatat hadir pada sesi ini.
                  </div>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead className="text-[10px] uppercase text-slate-400 border-b border-slate-800 sticky top-0 bg-slate-900">
                      <tr>
                        <th className="py-2 pr-2">No</th>
                        <th className="py-2 pr-2">Nama</th>
                        <th className="py-2 pr-2">Jam</th>
                        <th className="py-2 pr-2">Status</th>
                        <th className="py-2">Metode</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      {eventPresentTransactions.map((tx, idx) => (
                        <tr key={tx.id}>
                          <td className="py-2 pr-2 font-mono text-slate-400">{idx + 1}</td>
                          <td className="py-2 pr-2 font-bold text-white truncate max-w-[140px]">
                            {tx.participantName}
                          </td>
                          <td className="py-2 pr-2 font-mono text-emerald-300">
                            {tx.waktuTap || "-"}
                          </td>
                          <td className="py-2 pr-2">
                            <Badge className="bg-emerald-500/20 text-emerald-300 text-[10px] border border-emerald-500/30">
                              {tx.statusKehadiran}
                            </Badge>
                          </td>
                          <td className="py-2 text-slate-300 text-[11px]">
                            {METHOD_LABELS[tx.attendanceMethod] || tx.attendanceMethod}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ) : (
              <div className="overflow-y-auto flex-1 mt-2 divide-y divide-slate-800/80">
                {missingParticipants.length === 0 ? (
                  <div className="py-8 text-center text-xs text-emerald-300 font-semibold">
                    Seluruh Generus sasaran sudah tercatat!
                  </div>
                ) : (
                  missingParticipants.map((p) => (
                    <div key={p.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-bold text-white truncate">{p.namaLengkap}</div>
                        <div className="text-[10px] text-slate-400">
                          {p.nisInternal} • {p.namaKelompok}
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => void onFallbackToManual(p)}
                        className="h-8 px-3 rounded-xl bg-slate-800 hover:bg-emerald-500 hover:text-slate-950 text-slate-100 text-[11px] font-bold shrink-0"
                      >
                        Catat Hadir
                      </Button>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </section>
      </main>

      {/* RINGKASAN AKHIR SESI & UNDUH LAPORAN */}
      <Dialog open={endSummaryOpen} onOpenChange={setEndSummaryOpen}>
        <DialogContent className="max-w-lg rounded-3xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-black text-slate-900">
              Sesi Presensi Selesai
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-600">
              {event.namaKegiatan} • {formatIndonesianDate(event.tanggal)} (Durasi{" "}
              {formatDurationClock(elapsedSec)})
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
                <div className="text-slate-500 font-bold">Total Generus</div>
                <div className="text-xl font-black text-slate-900">{attendanceStats.total}</div>
              </div>
              <div className="p-3 rounded-2xl bg-emerald-50 border border-emerald-200">
                <div className="text-emerald-700 font-bold">Hadir</div>
                <div className="text-xl font-black text-emerald-700">{attendanceStats.present}</div>
              </div>
              <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200">
                <div className="text-amber-700 font-bold">Kehadiran</div>
                <div className="text-xl font-black text-amber-800">
                  {attendanceStats.percentage}%
                </div>
              </div>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3 space-y-1.5">
              <div className="font-bold text-slate-800">
                Pratinjau Laporan WhatsApp (API Belum Terkonfigurasi / Siap Integrasi)
              </div>
              <pre className="text-[11px] whitespace-pre-wrap font-sans text-slate-700 bg-white p-2.5 rounded-xl border border-slate-200">
                {whatsAppPreviewText}
              </pre>
            </div>

            <div className="flex flex-wrap gap-2 justify-end">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const res = downloadAttendancePdf(actor, reportFilter, "PER_KEGIATAN");
                  if (res.ok) toast.success("Laporan PDF diunduh.");
                  else toast.error(res.error || "Gagal membuat PDF.");
                }}
                className="rounded-xl text-xs font-bold gap-1.5"
              >
                <Download className="w-3.5 h-3.5" /> Unduh PDF
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const res = downloadAttendanceExcel(actor, reportFilter, "PER_KEGIATAN");
                  if (res.ok) toast.success("Laporan Excel diunduh.");
                  else toast.error(res.error || "Gagal membuat Excel.");
                }}
                className="rounded-xl text-xs font-bold gap-1.5"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" /> Unduh Excel
              </Button>
              {onNavigateToReports && (
                <Button
                  type="button"
                  onClick={() => {
                    setEndSummaryOpen(false);
                    onNavigateToReports();
                  }}
                  className="rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                >
                  Buka Rekap Lengkap
                </Button>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
