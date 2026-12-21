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
  Activity,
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
  FACE_MODEL_VERSION,
  checkFrameQualityAsync,
  confidenceThresholdToMaxDistance,
  drawFaceDetectionOverlay,
  evaluateLivenessSequence,
  evaluateTemporalMatchConsensus,
  findBestMatchFloat32,
  getActiveTfBackend,
  getFaceModelError,
  getFaceModelLoadTimeMs,
  initFaceApiModels,
  inspectMatchDiagnosticFloat32,
  isFullLandmarkModelReady,
  isSsdFallbackReady,
  type LivenessObservation,
  type TemporalMatchObservation,
} from "@/lib/faceRecognitionEngine";
import {
  type BiometricTemplateAuditRow,
  fetchBiometricTemplateAudit,
  getFaceProfiles,
  getInMemoryFaceTemplates,
  getInMemoryFloat32Templates,
  getLastBiometricAuditSummary,
  getUnverifiedOrphans,
  hydrateFaceTemplateCacheFromIdb,
  recordFaceScanEvent,
  syncFaceDataFromCloud,
} from "@/lib/faceStorage";
import {
  attendanceVoiceQueue,
  getVoiceProfileConfig,
  resolveSpokenName,
  resolveVoiceProfileForActivity,
} from "@/lib/voiceQueue";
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
import type {
  FaceAuditStatus,
  FaceDiagnosticsSnapshot,
  FaceMatchAuditSnapshot,
} from "./types";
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
  const [cameraStreamReady, setCameraStreamReady] = useState(false);
  const [cameraLostWarning, setCameraLostWarning] = useState<string | null>(null);
  const canAccessDiagnostics =
    actor.roleLevel === "SUPERADMIN" ||
    actor.permissions.canManageFaceConfig ||
    actor.permissions.canOperateAttendance;
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [cloudFetchMeta, setCloudFetchMeta] = useState<{
    status: FaceAuditStatus;
    label: string;
    supabaseConfigured?: boolean;
    totalProfiles?: number;
    syncedAt?: string;
    error?: string;
  }>({
    status: "PERLU DIPERIKSA",
    label: "Mengambil data biometrik dari database...",
  });
  const [qualityAuditMeta, setQualityAuditMeta] = useState<{
    status: FaceAuditStatus;
    label: string;
    reason?: string;
    sharpness?: number;
    brightness?: number;
    embeddingDim: number;
  }>({
    status: "PERLU DIPERIKSA",
    label: "Menunggu pemeriksaan frame wajah",
    embeddingDim: 0,
  });
  const [matchAuditMeta, setMatchAuditMeta] = useState<FaceMatchAuditSnapshot | null>(null);
  const [livenessStageLabel, setLivenessStageLabel] = useState("Menunggu wajah");
  const [diagnostics, setDiagnostics] = useState<FaceDiagnosticsSnapshot>({
    cameraPermission: { status: "IDLE", label: "Menunggu Izin" },
    camera: { status: "IDLE", label: "Stopped" },
    videoReady: { status: "IDLE", label: "No" },
    videoResolution: { status: "IDLE", label: "0 x 0" },
    videoStream: { status: "IDLE", label: "Belum Aktif" },
    aiLibrary: { status: "IDLE", label: "Loading..." },
    aiModel: { status: "IDLE", label: "Memuat model..." },
    detectionLoop: { status: "IDLE", label: "Stopped" },
    faceDetection: { status: "IDLE", label: "Not Detected" },
    facialLandmark: { status: "IDLE", label: "Not Started" },
    livenessDetection: { status: "IDLE", label: "Not Started" },
    faceEmbedding: { status: "IDLE", label: "Not Started" },
    faceMatching: { status: "IDLE", label: "Not Started" },
    databaseConnection: { status: isOnline ? "OK" : "ERROR", label: isOnline ? "Connected" : "Failed (Offline)" },
    diagnosticLog: [],
  });
  const appendDiagLog = useCallback((entry: string) => {
    const ts = new Date().toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta", hour12: false });
    const line = `[${ts}] ${entry}`;
    setDiagnostics((prev) => {
      const prevLog = prev.diagnosticLog || [];
      if (prevLog[0] && prevLog[0].endsWith(entry)) return prev;
      return { ...prev, diagnosticLog: [line, ...prevLog].slice(0, 8) };
    });
  }, []);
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

  // Right-panel tab, End Session & Forensic Audit modal state
  const [listTab, setListTab] = useState<"present" | "missing">("present");
  const [endSummaryOpen, setEndSummaryOpen] = useState(false);
  const [auditRows, setAuditRows] = useState<BiometricTemplateAuditRow[] | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const isLoopRunningRef = useRef(false);
  const livenessObsRef = useRef<LivenessObservation[]>([]);
  const temporalConsensusRef = useRef<TemporalMatchObservation[]>([]);
  const cooldownRef = useRef<Record<string, number>>({});

  // Kunci profil suara otomatis berdasarkan identifier DB event.activityTypeId
  const activityVoiceProfile = useMemo(
    () => resolveVoiceProfileForActivity({ activityTypeId: event.activityTypeId }),
    [event.activityTypeId],
  );
  const activityVoiceConfig = useMemo(
    () => getVoiceProfileConfig(activityVoiceProfile),
    [activityVoiceProfile],
  );

  useEffect(() => {
    attendanceVoiceQueue.setVoiceProfile(activityVoiceProfile);
  }, [activityVoiceProfile]);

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
      const loadMs = getFaceModelLoadTimeMs() ?? undefined;
      if (!ready) {
        const err = getFaceModelError() || "Gagal memuat file model dari /models.";
        setGuidanceText("Model AI gagal dimuat. Periksa koneksi lalu muat ulang halaman.");
        setDiagnostics((prev) => ({
          ...prev,
          aiLibrary: { status: err.includes("Library") ? "ERROR" : "OK", label: err.includes("Library") ? "Failed" : "Loaded" },
          aiModel: { status: "ERROR", label: "Failed" },
          modelLoadTimeMs: loadMs,
          technicalError: err,
          updatedAt: new Date().toISOString(),
        }));
        appendDiagLog(`Model AI gagal dimuat: ${err}`);
      } else {
        const backend = getActiveTfBackend();
        setDiagnostics((prev) => ({
          ...prev,
          aiLibrary: { status: "OK", label: "Loaded (@vladmandic/face-api)" },
          aiModel: { status: "OK", label: `Loaded (${backend}${loadMs ? ` • ${loadMs} ms` : ""})` },
          backend,
          modelLoadTimeMs: loadMs,
          updatedAt: new Date().toISOString(),
        }));
        appendDiagLog(`Model AI Loaded (${backend}) dalam ${loadMs ?? "-"} ms`);
      }
    });
    void syncFaceDataFromCloud({
      includeTemplates: true,
      kelompokId: event.kelompokId,
      desaId: event.desaId,
    }).then((res) => {
      if (!active) return;
      if (res.success) {
        setCloudSyncTick((t) => t + 1);
        setCloudFetchMeta({
          status: res.supabaseConfigured === false ? "PERLU DIPERIKSA" : "BERHASIL",
          label:
            res.supabaseConfigured === false
              ? "Menggunakan cache lokal (Supabase tidak aktif pada mode ini)"
              : `Terambil dari Supabase (${res.count} template / ${res.totalProfiles ?? res.count} profil)`,
          supabaseConfigured: res.supabaseConfigured,
          totalProfiles: res.totalProfiles,
          syncedAt: res.syncedAt,
        });
      } else {
        setCloudFetchMeta({
          status: "GAGAL",
          label: `Gagal sinkronisasi DB (${res.error || "Network error"}) — memakai ${res.count} cache lokal`,
          error: res.error,
        });
      }
    });
    return () => {
      active = false;
    };
  }, [event.kelompokId, event.desaId, appendDiagLog]);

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
    if (overlayCanvasRef.current) {
      const ctx = overlayCanvasRef.current.getContext("2d");
      ctx?.clearRect(0, 0, overlayCanvasRef.current.width, overlayCanvasRef.current.height);
    }
    livenessObsRef.current = [];
    temporalConsensusRef.current = [];
    setHardwareZoomRange(null);
    setCameraStreamReady(false);
    setCameraActive(false);
    setFaceCount(0);
    setIsQualityGood(false);
    setLivenessStageLabel("Menunggu wajah");
    setDiagnostics((prev) => ({
      ...prev,
      camera: { status: "IDLE", label: "Stopped" },
      videoReady: { status: "IDLE", label: "No" },
      videoResolution: { status: "IDLE", label: "0 x 0" },
      videoStream: { status: "IDLE", label: "Terhenti" },
      detectionLoop: { status: "IDLE", label: "Stopped" },
      faceDetection: { status: "IDLE", label: "Not Detected" },
    }));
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
        const msg = "Browser tidak mendukung akses kamera.";
        toast.error(msg);
        setDiagnostics((prev) => ({
          ...prev,
          camera: { status: "ERROR", label: "Tidak Didukung" },
          technicalError: msg,
        }));
        return false;
      }
      setGuidanceText("Memuat model AI Face Recognition...");
      const ready = modelReady || (await initFaceApiModels());
      setModelReady(ready);
      if (!ready) {
        const err = getFaceModelError() || "Model AI wajah gagal dimuat.";
        toast.error("Model AI wajah belum siap. Coba muat ulang halaman.");
        setDiagnostics((prev) => ({
          ...prev,
          aiModel: { status: "ERROR", label: "Failed" },
          technicalError: err,
        }));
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
        setCameraStreamReady(false);
        setCameraActive(true);
        appendDiagLog("Kamera aktif (izin diberikan)");
        setDiagnostics((prev) => ({
          ...prev,
          cameraPermission: { status: "OK", label: "Granted" },
          camera: { status: "OK", label: "Active" },
          videoReady: { status: "WARN", label: "No (menunggu metadata)" },
          videoStream: { status: "WARN", label: "Menyiapkan metadata video..." },
          aiLibrary: { status: "OK", label: "Loaded" },
          aiModel: { status: "OK", label: `Loaded (${getActiveTfBackend()}${getFaceModelLoadTimeMs() ? ` • ${getFaceModelLoadTimeMs()} ms` : ""})` },
          detectionLoop: { status: "OK", label: "Running" },
          databaseConnection: { status: isOnline ? "OK" : "WARN", label: isOnline ? "Connected" : "Offline Queue" },
        }));

        const track = stream.getVideoTracks()[0];
        if (track) {
          track.onended = () => {
            setCameraStreamReady(false);
            setCameraActive(false);
            setCameraLostWarning("Kamera terhenti. Ketuk 'Pulihkan Kamera' untuk melanjutkan.");
            setDiagnostics((prev) => ({
              ...prev,
              camera: { status: "ERROR", label: "Terhenti" },
              videoStream: { status: "ERROR", label: "Track terputus" },
            }));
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

        const vid = videoRef.current;
        if (vid) {
          vid.srcObject = stream;
          await new Promise<void>((resolve) => {
            if (vid.readyState >= 2 && vid.videoWidth > 0) {
              resolve();
              return;
            }
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              vid.removeEventListener("loadedmetadata", finish);
              vid.removeEventListener("canplay", finish);
              resolve();
            };
            vid.addEventListener("loadedmetadata", finish);
            vid.addEventListener("canplay", finish);
            setTimeout(finish, 2500);
          });
          await vid.play().catch(() => {});
          const readyNow = Boolean(vid.videoWidth > 0 && vid.videoHeight > 0);
          setCameraStreamReady(readyNow);
          setDiagnostics((prev) => ({
            ...prev,
            videoReady: readyNow ? { status: "OK", label: "Yes" } : { status: "WARN", label: "No" },
            videoResolution: { status: readyNow ? "OK" : "WARN", label: `${vid.videoWidth} x ${vid.videoHeight}` },
            videoStream: readyNow
              ? { status: "OK", label: `Active (${vid.videoWidth}x${vid.videoHeight})` }
              : { status: "WARN", label: "Menunggu frame pertama..." },
          }));
        }
        return true;
      } catch (err) {
        const isDenied = err instanceof Error && err.name === "NotAllowedError";
        const msg = isDenied
          ? "Izin kamera ditolak oleh browser. Aktifkan izin kamera pada pengaturan situs lalu coba lagi."
          : "Kamera tidak dapat diakses. Pastikan tidak dipakai aplikasi lain.";
        toast.error(msg);
        setCameraLostWarning(msg);
        setCameraStreamReady(false);
        setCameraActive(false);
        appendDiagLog(isDenied ? "Izin kamera ditolak browser" : `Gagal akses kamera: ${err instanceof Error ? err.message : String(err)}`);
        setDiagnostics((prev) => ({
          ...prev,
          cameraPermission: { status: "ERROR", label: isDenied ? "Denied" : "Error" },
          camera: { status: "ERROR", label: "Failed" },
          videoReady: { status: "ERROR", label: "No" },
          videoStream: { status: "ERROR", label: "Failed" },
          detectionLoop: { status: "ERROR", label: "Stopped" },
          technicalError: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
        }));
        return false;
      }
    },
    [modelReady, stopCamera, isOnline, appendDiagLog],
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

  // Ensure stream attaches cleanly whenever <video> renders & marks stream ready on metadata
  useEffect(() => {
    const vid = videoRef.current;
    if (cameraActive && vid && streamRef.current) {
      if (vid.srcObject !== streamRef.current) {
        vid.srcObject = streamRef.current;
      }
      const onReady = () => {
        if (vid.videoWidth > 0 && vid.videoHeight > 0) {
          setCameraStreamReady(true);
          setDiagnostics((prev) => ({
            ...prev,
            videoStream: { status: "OK", label: `Siap (${vid.videoWidth}x${vid.videoHeight})` },
          }));
        }
      };
      vid.addEventListener("loadeddata", onReady);
      vid.addEventListener("loadedmetadata", onReady);
      void vid.play().then(onReady).catch(() => {});
      return () => {
        vid.removeEventListener("loadeddata", onReady);
        vid.removeEventListener("loadedmetadata", onReady);
      };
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
        } else if (
          sessionStatus === "PREPARATION" ||
          sessionStatus === "IDLE" ||
          sessionStatus === "PAUSED"
        ) {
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

  // Continuous Kiosk Face Recognition Loop (waits for video stream ready; NEVER skips detection when template count is 0)
  useEffect(() => {
    if (!cameraActive || sessionStatus !== "ACTIVE") return;

    const maxDistance = confidenceThresholdToMaxDistance(confidenceThreshold);

    const interval = setInterval(async () => {
      const vid = videoRef.current;
      const cvs = canvasRef.current;
      if (!vid || !cvs || isLoopRunningRef.current) return;

      isLoopRunningRef.current = true;
      try {
        const quality = await checkFrameQualityAsync(vid, cvs, {
          inputSize: 320,
          scoreThreshold: 0.36,
          useFullLandmarks: isFullLandmarkModelReady(),
        });
        const streamOk = Boolean(vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0);
        setCameraStreamReady(streamOk);
        setIsQualityGood(quality.isValid);
        setFaceCount(quality.faceCount);

        const nowLabel = new Date().toLocaleTimeString("id-ID", {
          timeZone: "Asia/Jakarta",
          hour12: false,
        });
        const ssdReady = isSsdFallbackReady();
        const backend = getActiveTfBackend();

        if (quality.qualityReason === "CAMERA_NOT_READY") {
          setGuidanceText("Menunggu stream video kamera siap...");
          drawFaceDetectionOverlay(overlayCanvasRef.current, { video: vid, quality: null });
          setDiagnostics((prev) => ({
            ...prev,
            videoReady: { status: "WARN", label: "No" },
            videoResolution: { status: "WARN", label: `${vid.videoWidth} x ${vid.videoHeight}` },
            videoStream: { status: "WARN", label: "Menunggu frame video (0x0)" },
            detectionLoop: { status: "OK", label: "Running" },
            faceDetection: { status: "IDLE", label: "Not Detected (waiting video)" },
          }));
          return;
        }

        if (quality.qualityReason === "MODEL_NOT_READY") {
          setGuidanceText(quality.message || "Model AI belum siap / gagal memproses frame.");
          drawFaceDetectionOverlay(overlayCanvasRef.current, { video: vid, quality: null });
          appendDiagLog(`Model gagal proses frame: ${quality.detectionError || getFaceModelError() || quality.message}`);
          setDiagnostics((prev) => ({
            ...prev,
            videoReady: { status: streamOk ? "OK" : "WARN", label: streamOk ? "Yes" : "No" },
            videoResolution: { status: streamOk ? "OK" : "WARN", label: `${vid.videoWidth} x ${vid.videoHeight}` },
            aiModel: { status: "ERROR", label: "Failed / Inference Error" },
            detectionLoop: { status: "WARN", label: "Running (model wait)" },
            faceDetection: { status: "ERROR", label: "Failed" },
            lastDetectionMs: quality.processingTimeMs,
            technicalError: quality.detectionError || getFaceModelError() || quality.message,
            updatedAt: new Date().toISOString(),
          }));
          return;
        }

        const hasLandmarks = Boolean(quality.landmarkPoints && quality.landmarkPoints.length > 0);
        const hasEmbedding = Boolean(quality.embedding && quality.embedding.length === 128);
        const procMs = quality.processingTimeMs;

        setQualityAuditMeta({
          status: !quality.faceDetected
            ? "PERLU DIPERIKSA"
            : quality.isValid
              ? "BERHASIL"
              : "GAGAL",
          label: !quality.faceDetected
            ? "Belum ada wajah di frame kamera"
            : quality.isValid
              ? `Memenuhi standar (Ketajaman ${quality.sharpness}%, Kecerahan ${quality.brightness})`
              : `${quality.message || "Kualitas belum memenuhi standar"} (${quality.qualityReason || "POSE"})`,
          reason: quality.qualityReason,
          sharpness: quality.sharpness,
          brightness: quality.brightness,
          embeddingDim: quality.embedding?.length || 0,
        });

        if (quality.faceCount > 1) {
          drawFaceDetectionOverlay(overlayCanvasRef.current, {
            video: vid,
            quality,
            mirrored: facingMode === "user",
            livenessVerified: false,
          });
          setLivenessStageLabel(`Wajah terdeteksi (${quality.faceCount})`);
          setGuidanceText("Terdeteksi lebih dari 1 wajah. Mohon maju satu per satu.");
          setBanner({
            kind: "MULTI_FACE",
            faceCount: quality.faceCount,
            message: `Terdeteksi ${quality.faceCount} wajah. Pastikan hanya satu wajah di depan kamera.`,
            time: nowLabel,
          });
          livenessObsRef.current = [];
          temporalConsensusRef.current = [];
          setDiagnostics((prev) => ({
            ...prev,
            cameraPermission: { status: "OK", label: "Granted" },
            camera: { status: "OK", label: "Active" },
            videoReady: { status: "OK", label: "Yes" },
            videoResolution: { status: "OK", label: `${vid.videoWidth} x ${vid.videoHeight}` },
            videoStream: { status: "OK", label: `Active (${vid.videoWidth}x${vid.videoHeight})` },
            aiLibrary: { status: "OK", label: "Loaded" },
            aiModel: { status: "OK", label: `Loaded (${backend}${ssdReady ? "+SSD" : ""})` },
            detectionLoop: { status: "OK", label: "Running" },
            faceDetection: { status: "WARN", label: `Detected (${quality.faceCount} wajah • ${procMs ?? "-"} ms)` },
            facialLandmark: { status: "WARN", label: "Waiting single face" },
            livenessDetection: { status: "WARN", label: "Not Started (multi-wajah)" },
            lastDetectionMs: procMs,
          }));
          return;
        }

        if (!quality.faceDetected) {
          temporalConsensusRef.current = [];
          drawFaceDetectionOverlay(overlayCanvasRef.current, { video: vid, quality: null });
          setLivenessStageLabel("Menunggu wajah");
          setLivenessOk(!requireLiveness);
          setGuidanceText("Kamera aktif, menunggu wajah...");
          setDiagnostics((prev) => ({
            ...prev,
            cameraPermission: { status: "OK", label: "Granted" },
            camera: { status: "OK", label: "Active" },
            videoReady: { status: "OK", label: "Yes" },
            videoResolution: { status: "OK", label: `${vid.videoWidth} x ${vid.videoHeight}` },
            videoStream: { status: "OK", label: `Active (${vid.videoWidth}x${vid.videoHeight})` },
            aiLibrary: { status: "OK", label: "Loaded" },
            aiModel: { status: "OK", label: `Loaded (${backend}${ssdReady ? "+SSD" : ""})` },
            detectionLoop: { status: "OK", label: "Running" },
            faceDetection: { status: "WARN", label: `Not Detected (${procMs ?? "-"} ms)` },
            facialLandmark: { status: "IDLE", label: "Not Started" },
            livenessDetection: { status: "IDLE", label: "Not Started" },
            faceEmbedding: { status: "IDLE", label: "Not Started" },
            faceMatching:
              relevantTemplates.length > 0
                ? { status: "OK", label: `Ready (${relevantTemplates.length} template)` }
                : { status: "WARN", label: "0 template terdaftar" },
            databaseConnection: { status: isOnline ? "OK" : "WARN", label: isOnline ? "Connected" : "Offline Queue" },
            detectorUsed: quality.detectorUsed,
            lastDetectionMs: procMs,
          }));
          return;
        }

        if (quality.livenessObservation) {
          livenessObsRef.current.push(quality.livenessObservation);
          if (livenessObsRef.current.length > 20) livenessObsRef.current.shift();
        }
        const liveEval = evaluateLivenessSequence(livenessObsRef.current);
        const livePass = !requireLiveness || liveEval.verified;
        setLivenessOk(livePass);

        const stageText = !hasLandmarks
          ? "Memproses landmark..."
          : !requireLiveness
            ? "Memproses identitas..."
            : liveEval.verified
              ? "Liveness berhasil"
              : livenessObsRef.current.length >= 6
                ? "Liveness gagal"
                : livenessObsRef.current.length >= 2
                  ? "Memeriksa liveness..."
                  : "Wajah terdeteksi";
        setLivenessStageLabel(stageText);

        drawFaceDetectionOverlay(overlayCanvasRef.current, {
          video: vid,
          quality,
          mirrored: facingMode === "user",
          livenessVerified: livePass,
        });

        setDiagnostics((prev) => ({
          ...prev,
          cameraPermission: { status: "OK", label: "Granted" },
          camera: { status: "OK", label: "Active" },
          videoReady: { status: "OK", label: "Yes" },
          videoResolution: { status: "OK", label: `${vid.videoWidth} x ${vid.videoHeight}` },
          videoStream: { status: "OK", label: `Active (${vid.videoWidth}x${vid.videoHeight})` },
          aiLibrary: { status: "OK", label: "Loaded" },
          aiModel: { status: "OK", label: `Loaded (${backend}${ssdReady ? "+SSD" : ""})` },
          detectionLoop: { status: "OK", label: "Running" },
          faceDetection: { status: "OK", label: `Detected (${quality.detectorUsed || "tiny"} • ${procMs ?? "-"} ms)` },
          facialLandmark: hasLandmarks
            ? { status: "OK", label: `Success (${quality.landmarkPoints?.length} titik)` }
            : { status: "ERROR", label: "Failed" },
          livenessDetection: {
            status: livePass ? "OK" : livenessObsRef.current.length >= 6 ? "ERROR" : "WARN",
            label: !requireLiveness
              ? "Success (opsional)"
              : liveEval.verified
                ? "Success"
                : livenessObsRef.current.length >= 6
                  ? "Failed (diam/statis)"
                  : "Memeriksa liveness...",
          },
          faceEmbedding: hasEmbedding
            ? { status: "OK", label: "Success (128-D)" }
            : { status: "ERROR", label: "Failed" },
          faceMatching:
            relevantTemplates.length > 0
              ? { status: "OK", label: `Success / Ready (${relevantTemplates.length} template)` }
              : { status: "WARN", label: "Failed (0 template pada kegiatan)" },
          databaseConnection: { status: isOnline ? "OK" : "WARN", label: isOnline ? "Connected" : "Offline Queue" },
          detectorUsed: quality.detectorUsed,
          lastDetectionMs: procMs,
          updatedAt: new Date().toISOString(),
        }));

        if (!quality.isValid || !hasEmbedding || !quality.embedding) {
          setGuidanceText(
            `${quality.message || "Wajah terdeteksi"} — ${quality.guidance || "posisikan di tengah"}`,
          );
          return;
        }

        if (relevantTemplates.length === 0) {
          setGuidanceText(
            "Wajah terdeteksi & liveness aktif, tetapi belum ada Generus yang mendaftarkan wajah pada kegiatan ini.",
          );
          return;
        }

        setGuidanceText(
          livePass
            ? quality.guidance || "Wajah terverifikasi, mencocokkan identitas..."
            : liveEval.statusText,
        );

        const matchEval = inspectMatchDiagnosticFloat32(
          quality.embedding,
          relevantTemplates,
          maxDistance,
          0.04,
        );
        const bestCandidateName = matchEval.bestGenerusId
          ? targetParticipants.find((s) => s.id === matchEval.bestGenerusId)?.namaLengkap
          : undefined;
        setMatchAuditMeta({
          attemptedAt: new Date().toISOString(),
          matched: matchEval.matched,
          matchedGenerusName: bestCandidateName,
          candidateCount: matchEval.candidateCount,
          bestSimilarityPercent: matchEval.bestSimilarityPercent,
          bestDistance: matchEval.bestDistance,
          thresholdPercent: matchEval.thresholdPercent,
          thresholdDistance: matchEval.thresholdDistance,
          livenessPassed: livePass,
          livenessLabel: liveEval.statusText,
          rejectionCode:
            matchEval.matched && !livePass ? "LIVENESS_FAILED" : matchEval.rejectionCode,
          rejectionReason:
            matchEval.matched && !livePass
              ? `Kemiripan kandidat memenuhi (${matchEval.bestSimilarityPercent}%), namun pemeriksaan liveness menolak (${liveEval.statusText}).`
              : matchEval.rejectionReason,
        });

        const match = findBestMatchFloat32(quality.embedding, relevantTemplates, maxDistance, 0.045);
        if (!match) {
          temporalConsensusRef.current = [];
          setLivenessStageLabel("WAJAH TIDAK DIKENALI");
          setDiagnostics((prev) => ({
            ...prev,
            faceMatching: { status: "WARN", label: `UNKNOWN / Tidak cocok (${relevantTemplates.length} template)` },
          }));
          setUnrecognizedStreak((prev) => {
            const next = prev + 1;
            if (next === 4 || next % 10 === 0) {
              setUnrecognizedCount((c) => c + 1);
              setBanner({
                kind: "UNRECOGNIZED",
                message: "WAJAH TIDAK DIKENALI",
                time: nowLabel,
              });
              attendanceVoiceQueue.setEnabled(audioEnabled);
              attendanceVoiceQueue.setVolume(audioVolume);
              attendanceVoiceQueue.setVoiceProfile(activityVoiceProfile);
              attendanceVoiceQueue.enqueue({
                dedupKey: `unrecognized::${event.id}`,
                kind: "UNRECOGNIZED",
                voiceProfile: activityVoiceProfile,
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
        if (!student) {
          temporalConsensusRef.current = [];
          return;
        }

        // Konsensus multi-frame temporal (wajib 2 frame berurutan menunjuk identitas yang SAMA)
        const nowObsMs = Date.now();
        temporalConsensusRef.current.push({
          generusId: student.id,
          confidence: match.confidence,
          distance: match.distance,
          timestampMs: nowObsMs,
        });
        if (temporalConsensusRef.current.length > 6) {
          temporalConsensusRef.current.shift();
        }
        const consensus = evaluateTemporalMatchConsensus(temporalConsensusRef.current, {
          requiredFrames: 2,
          maxGapMs: 2500,
        });
        if (!consensus.confirmed || consensus.generusId !== student.id) {
          setLivenessStageLabel(`Memverifikasi (${consensus.streakCount}/${consensus.requiredFrames})...`);
          setGuidanceText("Tahan wajah sejenak untuk verifikasi akhir identitas...");
          return;
        }

        const nowMs = Date.now();
        if (cooldownRef.current[student.id] && nowMs - cooldownRef.current[student.id] < 4500) {
          return;
        }

        if (requireLiveness && !liveEval.verified) {
          if (livenessObsRef.current.length >= 6) {
            cooldownRef.current[student.id] = nowMs;
            temporalConsensusRef.current = [];
            setLivenessStageLabel("Wajah gagal diverifikasi");
            setBanner({
              kind: "VERIFICATION_FAILED",
              participant: student,
              message: "Pemeriksaan liveness gagal (mohon berkedip atau gerak wajah wajar).",
              time: nowLabel,
            });
            setDiagnostics((prev) => ({
              ...prev,
              livenessDetection: { status: "ERROR", label: "Gagal diverifikasi (diam/statis)" },
            }));
            livenessObsRef.current = [];
          }
          return;
        }

        cooldownRef.current[student.id] = nowMs;
        temporalConsensusRef.current = [];
        setUnrecognizedStreak(0);
        setLivenessStageLabel("Identitas dikenali");
        setDiagnostics((prev) => ({
          ...prev,
          faceMatching: { status: "OK", label: `Success (${consensus.avgConfidence}%)` },
        }));

        const existingTx = txByParticipantId.get(student.id);
        if (existingTx) {
          setBanner({
            kind: "ALREADY_PRESENT",
            participant: student,
            confidence: consensus.avgConfidence,
            time: existingTx.waktuTap || nowLabel,
            existingStatus: existingTx.statusKehadiran,
          });
          attendanceVoiceQueue.setEnabled(audioEnabled);
          attendanceVoiceQueue.setVolume(audioVolume);
          attendanceVoiceQueue.setVoiceProfile(activityVoiceProfile);
          attendanceVoiceQueue.enqueue({
            dedupKey: `already::${student.id}::${event.id}`,
            kind: "ALREADY_PRESENT",
            spokenName: resolveSpokenName(student),
            jenisKelamin: student.jenisKelamin,
            voiceProfile: activityVoiceProfile,
            cooldownMs: 5000,
          });
          return;
        }

        const commitStartMs = Date.now();
        const res = await onRecordAttendance(student.id, {
          confidence: consensus.avgConfidence,
          livenessScore: liveEval.score,
          livenessVerified: liveEval.verified,
          sessionId: sessionId || undefined,
          deviceInfo:
            typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 120) : "Kiosk Web",
        });
        const commitDurationMs = Date.now() - commitStartMs;

        if (!res.ok) {
          if (res.duplicate) {
            setBanner({
              kind: "ALREADY_PRESENT",
              participant: student,
              confidence: consensus.avgConfidence,
              time: nowLabel,
              existingStatus: res.statusKehadiran || "HADIR",
            });
            attendanceVoiceQueue.setEnabled(audioEnabled);
            attendanceVoiceQueue.setVolume(audioVolume);
            attendanceVoiceQueue.setVoiceProfile(activityVoiceProfile);
            attendanceVoiceQueue.enqueue({
              dedupKey: `already::${student.id}::${event.id}`,
              kind: "ALREADY_PRESENT",
              spokenName: resolveSpokenName(student),
              jenisKelamin: student.jenisKelamin,
              voiceProfile: activityVoiceProfile,
              cooldownMs: 5000,
            });
          } else {
            setBanner({
              kind: "VERIFICATION_FAILED",
              participant: student,
              message: res.error || "Gagal menyimpan presensi.",
              time: nowLabel,
            });
            attendanceVoiceQueue.setEnabled(audioEnabled);
            attendanceVoiceQueue.setVolume(audioVolume);
            attendanceVoiceQueue.setVoiceProfile(activityVoiceProfile);
            attendanceVoiceQueue.enqueue({
              dedupKey: `fail::${student.id}::${event.id}`,
              kind: "PROCESS_FAILED",
              voiceProfile: activityVoiceProfile,
              cooldownMs: 4000,
            });
          }
          return;
        }

        // Suara keberhasilan diputar HANYA setelah backend/penyimpanan transaksi mengembalikan sukses
        livenessObsRef.current = [];
        temporalConsensusRef.current = [];
        appendDiagLog(
          `Presensi tersimpan (${student.namaLengkap}, ${consensus.avgConfidence}%, DB ${commitDurationMs} ms, suara: ${activityVoiceConfig.label})`,
        );
        setBanner({
          kind: "MATCHED_SAVED",
          participant: student,
          confidence: consensus.avgConfidence,
          time: res.waktuTap || nowLabel,
          statusKehadiran: res.statusKehadiran || "HADIR",
          syncedToServer: Boolean(res.syncedToServer),
          offline: res.offline,
        });
        attendanceVoiceQueue.setEnabled(audioEnabled);
        attendanceVoiceQueue.setVolume(audioVolume);
        attendanceVoiceQueue.setVoiceProfile(activityVoiceProfile);
        attendanceVoiceQueue.enqueue({
          dedupKey: `success::${student.id}::${event.id}`,
          kind: "SUCCESS",
          spokenName: resolveSpokenName(student),
          jenisKelamin: student.jenisKelamin,
          voiceProfile: activityVoiceProfile,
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
    facingMode,
    isOnline,
    appendDiagLog,
    activityVoiceProfile,
    activityVoiceConfig.label,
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
              className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-150 ${
                cameraActive ? "opacity-100" : "opacity-0 pointer-events-none"
              }`}
              style={{
                transform: `${facingMode === "user" ? "scaleX(-1) " : ""}scale(${
                  hardwareZoomRange ? 1 : zoomLevel
                })`,
              }}
            />
            <canvas ref={canvasRef} className="hidden" />
            <canvas
              ref={overlayCanvasRef}
              className={`pointer-events-none absolute inset-0 w-full h-full z-10 ${
                cameraActive ? "opacity-100" : "opacity-0"
              }`}
            />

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
                        : !cameraStreamReady
                          ? "Menyiapkan Video..."
                          : faceCount > 1
                            ? `${faceCount} Wajah Terdeteksi`
                            : faceCount === 1
                              ? livenessStageLabel
                              : "Wajah Belum Terdeteksi"}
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
              <div className="relative z-20 text-center p-6 space-y-4 max-w-sm">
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
                  disabled={!modelReady}
                  className="min-h-[48px] px-6 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm shadow-lg shadow-emerald-500/25"
                >
                  <Play className="w-4 h-4 mr-2 fill-current" />
                  {modelReady ? "Mulai Presensi" : "Memuat Model AI..."}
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

              {canAccessDiagnostics && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowDiagnostics((v) => !v)}
                  data-testid="btn-diagnostik-ai"
                  className={`min-h-[40px] rounded-xl text-xs font-bold ${
                    showDiagnostics
                      ? "bg-indigo-600 border-indigo-500 text-white hover:bg-indigo-500"
                      : "bg-slate-800 border-slate-700 text-slate-100 hover:bg-slate-700"
                  }`}
                >
                  <Activity className="w-4 h-4 mr-1.5" />
                  Diagnostik AI
                </Button>
              )}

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
                <span
                  className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-500/20 text-indigo-200 border border-indigo-400/30"
                  title="Profil suara otomatis berdasarkan jenis kegiatan"
                >
                  {activityVoiceConfig.label}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setAudioEnabled(true);
                    attendanceVoiceQueue.setEnabled(true);
                    attendanceVoiceQueue.setVolume(audioVolume);
                    attendanceVoiceQueue.setVoiceProfile(activityVoiceProfile);
                    attendanceVoiceQueue.testVoice("Ahmad Fauzi", "Laki-laki", activityVoiceProfile);
                  }}
                  className="h-7 px-2 text-[11px] font-bold text-emerald-300 hover:bg-slate-700"
                >
                  Tes Suara
                </Button>
              </div>
            </div>
          </div>

          {/* MODAL PANEL DIAGNOSTIK AI (LANGSUNG MUNCUL DI TENGAH LAYAR SAAT TOMBOL DIKLIK) */}
          <Dialog open={canAccessDiagnostics && showDiagnostics} onOpenChange={setShowDiagnostics}>
            <DialogContent className="w-[calc(100vw-1rem)] sm:max-w-[760px] max-h-[88dvh] overflow-y-auto bg-slate-950 border-slate-800 text-slate-100 p-4 sm:p-6 rounded-2xl">
              {(() => {
                const allActiveDbTemplates = getInMemoryFaceTemplates().filter(
                  (t) => t.isActive !== false && Array.isArray(t.embedding) && t.embedding.length === 128,
                );
                const auditSummary = getLastBiometricAuditSummary();
                const unverifiedOrphans = getUnverifiedOrphans();
                const scopedProfiles = getFaceProfiles().filter((p) => targetIdSet.has(p.generusId));
                const modelMismatchProfiles = scopedProfiles.filter(
                  (p) => p.modelVersion && p.modelVersion !== FACE_MODEL_VERSION,
                );
                const orphanOrOutOfScopeCount =
                  unverifiedOrphans.length +
                  Math.max(0, allActiveDbTemplates.length - relevantTemplates.length);
                const thresholdPct = Math.round(confidenceThreshold * 100);
                const maxDist = confidenceThresholdToMaxDistance(confidenceThreshold);

                const camStatus: FaceAuditStatus =
                  diagnostics.camera.status === "OK" && diagnostics.videoReady.status === "OK"
                    ? "BERHASIL"
                    : diagnostics.camera.status === "ERROR"
                      ? "GAGAL"
                      : "PERLU DIPERIKSA";
                const faceDetStatus: FaceAuditStatus =
                  diagnostics.faceDetection.status === "OK"
                    ? "BERHASIL"
                    : diagnostics.faceDetection.status === "ERROR"
                      ? "GAGAL"
                      : "PERLU DIPERIKSA";
                const embStatus: FaceAuditStatus =
                  qualityAuditMeta.embeddingDim === 128
                    ? "BERHASIL"
                    : diagnostics.faceEmbedding.status === "ERROR"
                      ? "GAGAL"
                      : "PERLU DIPERIKSA";
                const dbTplReadStatus: FaceAuditStatus =
                  relevantTemplates.length > 0
                    ? "BERHASIL"
                    : allActiveDbTemplates.length > 0
                      ? "PERLU DIPERIKSA"
                      : "GAGAL";
                const modelCompatStatus: FaceAuditStatus =
                  modelMismatchProfiles.length > 0
                    ? "GAGAL"
                    : relevantTemplates.length === 0
                      ? "PERLU DIPERIKSA"
                      : "BERHASIL";
                const matchStatus: FaceAuditStatus =
                  matchAuditMeta?.matched && matchAuditMeta?.livenessPassed
                    ? "BERHASIL"
                    : matchAuditMeta
                      ? "GAGAL"
                      : relevantTemplates.length === 0
                        ? "PERLU DIPERIKSA"
                        : "PERLU DIPERIKSA";
                const linkageStatus: FaceAuditStatus =
                  relevantTemplates.length === 0 && allActiveDbTemplates.length > 0
                    ? "PERLU DIPERIKSA"
                    : relevantTemplates.length === 0
                      ? "GAGAL"
                      : orphanOrOutOfScopeCount > 0
                        ? "PERLU DIPERIKSA"
                        : "BERHASIL";

                const diagnosticRows: Array<{
                  stage: string;
                  status: FaceAuditStatus;
                  detail: string;
                }> = [
                  {
                    stage: "Status Deteksi Kamera",
                    status: camStatus,
                    detail: `Izin: ${diagnostics.cameraPermission.label} • Stream: ${diagnostics.camera.label} • Video: ${diagnostics.videoResolution.label}`,
                  },
                  {
                    stage: "Status Deteksi Wajah",
                    status: faceDetStatus,
                    detail: `${diagnostics.faceDetection.label}${diagnostics.facialLandmark.status === "OK" ? ` • Landmark: ${diagnostics.facialLandmark.label}` : ""}`,
                  },
                  {
                    stage: "Status Pemeriksaan Kualitas Wajah",
                    status: qualityAuditMeta.status,
                    detail: qualityAuditMeta.label,
                  },
                  {
                    stage: "Status Pembuatan Embedding Wajah",
                    status: embStatus,
                    detail:
                      qualityAuditMeta.embeddingDim === 128
                        ? "Ekstraksi vektor biometrik aktif sukses (tanpa menampilkan nilai vektor mentah)"
                        : "Menunggu frame wajah memenuhi syarat untuk ekstraksi embedding",
                  },
                  {
                    stage: "Versi Model Pengenalan Wajah",
                    status: modelReady ? "BERHASIL" : diagnostics.aiModel.status === "ERROR" ? "GAGAL" : "PERLU DIPERIKSA",
                    detail: `${FACE_MODEL_VERSION} • Backend: ${diagnostics.backend || "webgl"}${diagnostics.modelLoadTimeMs ? ` (${diagnostics.modelLoadTimeMs} ms)` : ""}`,
                  },
                  {
                    stage: "Dimensi Embedding",
                    status: embStatus === "BERHASIL" ? "BERHASIL" : "PERLU DIPERIKSA",
                    detail: `Kamera: ${qualityAuditMeta.embeddingDim || 0}-D • Standar Template Database: 128-D (Float32Array)`,
                  },
                  {
                    stage: "Status Pengambilan Data Wajah dari Database",
                    status: cloudFetchMeta.status,
                    detail: cloudFetchMeta.label,
                  },
                  {
                    stage: "Jumlah Template Wajah Berhasil Dibaca",
                    status: dbTplReadStatus,
                    detail: `${relevantTemplates.length} template aktif terhubung ke ${targetParticipants.length} sasaran kegiatan (${allActiveDbTemplates.length} template aktif cache/DB • ${auditSummary?.inactiveTemplateCount ?? 0} non-aktif • ${unverifiedOrphans.length} template orphan dikecualikan)`,
                  },
                  {
                    stage: "Status Kecocokan Model Pendaftaran & Presensi",
                    status: modelCompatStatus,
                    detail:
                      modelMismatchProfiles.length > 0
                        ? `Ditemukan ${modelMismatchProfiles.length} profil lama dengan versi model berbeda`
                        : scopedProfiles.length > 0
                          ? `Seluruh ${scopedProfiles.length} profil terdaftar kompatibel dengan ${FACE_MODEL_VERSION}`
                          : "Belum ada profil terdaftar pada sasaran kegiatan ini untuk dibandingkan",
                  },
                  {
                    stage: "Hasil Pencocokan Identitas",
                    status: matchStatus,
                    detail: !matchAuditMeta
                      ? "Belum ada percobaan pencocokan pada sesi aktif"
                      : matchAuditMeta.matched && matchAuditMeta.livenessPassed
                        ? `COCOK • ${matchAuditMeta.matchedGenerusName || "Generus Terdaftar"}`
                        : matchAuditMeta.matched && !matchAuditMeta.livenessPassed
                          ? `DITOLAK LIVENESS (${matchAuditMeta.livenessLabel})`
                          : "IDENTITAS TIDAK DIKENALI / DITOLAK",
                  },
                  {
                    stage: "Skor Kemiripan & Ambang Batas",
                    status:
                      matchAuditMeta?.bestSimilarityPercent !== undefined
                        ? matchAuditMeta.bestSimilarityPercent >= thresholdPct
                          ? "BERHASIL"
                          : "GAGAL"
                        : "PERLU DIPERIKSA",
                    detail:
                      matchAuditMeta?.bestSimilarityPercent !== undefined
                        ? `Skor kemiripan tertinggi: ${matchAuditMeta.bestSimilarityPercent}% (jarak ${matchAuditMeta.bestDistance?.toFixed(3)}) • Ambang wajib: >= ${thresholdPct}% (jarak <= ${maxDist.toFixed(3)})`
                        : `Ambang batas wajib: >= ${thresholdPct}% (jarak Euclidean <= ${maxDist.toFixed(3)})`,
                  },
                  {
                    stage: "Alasan Sistem Menolak Identitas",
                    status:
                      matchAuditMeta && matchAuditMeta.matched && matchAuditMeta.livenessPassed
                        ? "BERHASIL"
                        : relevantTemplates.length === 0 || matchAuditMeta
                          ? "GAGAL"
                          : "PERLU DIPERIKSA",
                    detail: matchAuditMeta
                      ? matchAuditMeta.rejectionReason
                      : relevantTemplates.length === 0
                        ? `Dari ${targetParticipants.length} Generus sasaran, 0 Generus memiliki template wajah aktif di database sehingga tidak ada pembanding.`
                        : "Arahkan wajah ke kamera agar sistem menghitung perbandingan 1:N.",
                  },
                  {
                    stage: "Hubungan Identitas Wajah dengan Data Generus",
                    status: linkageStatus,
                    detail:
                      relevantTemplates.length === 0 && allActiveDbTemplates.length > 0
                        ? `${allActiveDbTemplates.length} template aktif ada di cache/DB, namun 0 yang terhubung ke peserta kegiatan ini (${unverifiedOrphans.length} data yatim dikecualikan).`
                        : orphanOrOutOfScopeCount > 0
                          ? `${relevantTemplates.length} template terhubung ke Generus sasaran; ${unverifiedOrphans.length} template yatim/terhapus telah dikecualikan dari pencarian.`
                          : `${relevantTemplates.length} template wajah terhubung valid ke ID Generus pada sasaran kegiatan.`,
                  },
                ];

                const failedOrWarnStages = diagnosticRows.filter((r) => r.status !== "BERHASIL");
                const primaryIssue =
                  failedOrWarnStages.find((r) => r.status === "GAGAL") || failedOrWarnStages[0];

                const badgeCls = (st: FaceAuditStatus) =>
                  st === "BERHASIL"
                    ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                    : st === "GAGAL"
                      ? "bg-rose-500/20 text-rose-300 border-rose-500/40"
                      : "bg-amber-500/20 text-amber-300 border-amber-500/40";

                return (
                  <div className="space-y-3 text-xs">
                    <DialogHeader className="space-y-1 text-left">
                      <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
                        <DialogTitle className="text-base sm:text-lg font-black text-white flex items-center gap-2">
                          <Activity className="w-5 h-5 text-emerald-400" />
                          Laporan Diagnostik AI — Presensi Wajah
                        </DialogTitle>
                        <div className="flex flex-wrap gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={auditLoading}
                            onClick={async () => {
                              setAuditLoading(true);
                              setAuditError(null);
                              const res = await fetchBiometricTemplateAudit();
                              setAuditLoading(false);
                              if (res.ok) {
                                setAuditRows(res.rows || []);
                              } else {
                                setAuditError(res.error || "Gagal menjalankan audit template DB.");
                              }
                            }}
                            className="h-8 text-[11px] bg-slate-800 border-slate-700 text-amber-300 hover:bg-slate-700"
                          >
                            <ShieldCheck className="w-3.5 h-3.5 mr-1.5" />
                            {auditLoading ? "Mengaudit..." : "Audit Template DB"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={async () => {
                              const res = await syncFaceDataFromCloud({
                                includeTemplates: true,
                                kelompokId: event.kelompokId,
                                desaId: event.desaId,
                                force: true,
                              });
                              setCloudSyncTick((t) => t + 1);
                              if (res.success) {
                                setCloudFetchMeta({
                                  status: res.supabaseConfigured === false ? "PERLU DIPERIKSA" : "BERHASIL",
                                  label:
                                    res.supabaseConfigured === false
                                      ? "Menggunakan cache lokal"
                                      : `Tersinkron (${res.count} template / ${res.totalProfiles ?? res.count} profil)`,
                                  supabaseConfigured: res.supabaseConfigured,
                                  totalProfiles: res.totalProfiles,
                                  syncedAt: res.syncedAt,
                                });
                                toast.success(`${res.count} template wajah dimuat ulang dari DB.`);
                              } else {
                                setCloudFetchMeta({
                                  status: "GAGAL",
                                  label: `Gagal sync DB: ${res.error || "Network error"}`,
                                  error: res.error,
                                });
                                toast.error(res.error || "Gagal memuat ulang template wajah.");
                              }
                            }}
                            className="h-8 text-[11px] bg-slate-800 border-slate-700 text-emerald-300 hover:bg-slate-700"
                          >
                            <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> Muat Ulang Data Wajah DB
                          </Button>
                        </div>
                      </div>
                      <DialogDescription className="text-xs text-slate-400">
                        Pemeriksaan pipeline biometrik real-time tanpa menampilkan nilai embedding mentah atau rahasia database.
                      </DialogDescription>
                    </DialogHeader>

                    {auditError && (
                      <div className="p-2.5 rounded-xl border border-rose-500/40 bg-rose-950/60 text-rose-200 text-[11px]">
                        {auditError}
                      </div>
                    )}
                    {auditRows && (
                      <div className="rounded-xl border border-amber-500/30 bg-slate-900 p-2.5 space-y-2">
                        <div className="font-bold text-[11px] text-amber-300">
                          Hasil Audit Forensik Template DB ({auditRows.length} baris, tanpa vektor mentah)
                        </div>
                        <div className="max-h-40 overflow-y-auto space-y-1 text-[10px]">
                          {auditRows.map((row) => (
                            <div key={row.templateId} className="p-2 rounded-lg bg-slate-950/80 border border-slate-800 flex flex-wrap justify-between gap-2">
                              <div>
                                <div className="font-bold text-white">
                                  {row.namaLengkap} <span className="font-mono text-slate-400">({row.nisInternal} • {row.generusId})</span>
                                </div>
                                <div className="text-slate-400">
                                  Status: {row.isActive ? "AKTIF" : "NON-AKTIF"} • Norm: {row.vectorNorm} • Dim: {row.vectorDim}-D • Tetangga terdekat: {row.nearestOtherName || "-"} ({row.nearestOtherCosine ?? "-"})
                                </div>
                              </div>
                              <div className="flex flex-wrap gap-1 items-center">
                                {row.anomalyFlags.length === 0 ? (
                                  <Badge className="bg-emerald-500/20 text-emerald-300 border-emerald-500/30 text-[9px]">VALID</Badge>
                                ) : (
                                  row.anomalyFlags.map((fl) => (
                                    <Badge key={fl} className="bg-rose-500/20 text-rose-300 border-rose-500/30 text-[9px]">{fl}</Badge>
                                  ))
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Ringkasan Tahap Gagal / Penyebab Utama */}
                    {primaryIssue ? (
                      <div
                        className={`p-3 rounded-xl border ${
                          primaryIssue.status === "GAGAL"
                            ? "bg-rose-950/60 border-rose-500/50 text-rose-100"
                            : "bg-amber-950/50 border-amber-500/40 text-amber-100"
                        }`}
                      >
                        <div className="font-black text-xs flex items-center gap-2">
                          <Badge className={`border text-[10px] font-black ${badgeCls(primaryIssue.status)}`}>
                            {primaryIssue.status}
                          </Badge>
                          <span>Tahap Terkendala: {primaryIssue.stage}</span>
                        </div>
                        <p className="text-[11px] mt-1 leading-relaxed">{primaryIssue.detail}</p>
                      </div>
                    ) : (
                      <div className="p-3 rounded-xl border bg-emerald-950/50 border-emerald-500/40 text-emerald-100">
                        <div className="font-black text-xs flex items-center gap-2">
                          <Badge className={`border text-[10px] font-black ${badgeCls("BERHASIL")}`}>
                            BERHASIL
                          </Badge>
                          <span>Seluruh tahap deteksi, embedding, database, dan pencocokan berjalan normal.</span>
                        </div>
                      </div>
                    )}

                    {/* Tabel Lengkap 13+ Pemeriksaan Diagnostik */}
                    <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900">
                      <table className="w-full text-[11px] text-left">
                        <thead className="text-slate-400 border-b border-slate-800 uppercase text-[10px] bg-slate-950/60">
                          <tr>
                            <th className="py-2 px-3">Tahap / Komponen</th>
                            <th className="py-2 px-2">Status</th>
                            <th className="py-2 px-3">Rincian Teknis</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/80">
                          {diagnosticRows.map((row) => (
                            <tr key={row.stage}>
                              <td className="py-2 px-3 text-slate-200 font-semibold whitespace-nowrap">
                                {row.stage}
                              </td>
                              <td className="py-2 px-2 whitespace-nowrap">
                                <span
                                  className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] font-black ${badgeCls(row.status)}`}
                                >
                                  {row.status}
                                </span>
                              </td>
                              <td className="py-2 px-3 text-slate-300 leading-snug">{row.detail}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {diagnostics.technicalError && (
                      <div className="p-2.5 rounded-xl bg-rose-950/60 border border-rose-500/40 text-rose-200 font-mono text-[10px] break-all">
                        Error Teknis: {diagnostics.technicalError}
                      </div>
                    )}

                    {diagnostics.diagnosticLog && diagnostics.diagnosticLog.length > 0 && (
                      <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-300 font-mono text-[10px] space-y-0.5 max-h-24 overflow-y-auto">
                        {diagnostics.diagnosticLog.map((entry, idx) => (
                          <div key={`${idx}-${entry}`}>{entry}</div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}
            </DialogContent>
          </Dialog>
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
                        ? `PRESENSI BERHASIL • Status: ${banner.statusKehadiran}`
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
                    <span className="font-mono text-emerald-300">Waktu: {banner.time}</span>
                  </div>
                  {banner.kind === "MATCHED_SAVED" && (
                    <div className="text-[11px] font-bold text-emerald-300">
                      Alhamdulillah, presensi berhasil dicatat.
                    </div>
                  )}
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
                        ? "WAJAH TIDAK DIKENALI"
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
