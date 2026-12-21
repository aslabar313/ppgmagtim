import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  AlertCircle,
  Calendar,
  Camera,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  UserCheck,
  Users,
  UserX,
  Volume2,
  VolumeX,
} from "lucide-react";
import { toast } from "sonner";
import {
  checkFrameQualityAsync,
  confidenceThresholdToMaxDistance,
  drawFaceDetectionOverlay,
  evaluateLivenessSequence,
  evaluateTemporalMatchConsensus,
  findBestMatchFloat32,
  initFaceApiModels,
  isFullLandmarkModelReady,
  type LivenessObservation,
  type TemporalMatchObservation,
} from "@/lib/faceRecognitionEngine";
import {
  getFaceScanEvents,
  getInMemoryFloat32Templates,
  hydrateFaceTemplateCacheFromIdb,
  recordFaceScanEvent,
  syncFaceDataFromCloud,
} from "@/lib/faceStorage";
import {
  attendanceVoiceQueue,
  resolveSpokenName,
  resolveVoiceProfileForActivity,
} from "@/lib/voiceQueue";
import type { JamaahEnriched } from "@/lib/jamaah/types";
import type { AttendanceEvent, AttendanceTransaction } from "@/lib/presensi/types";
import type { FaceScanStatusResult } from "@/components/FaceAttendance/types";

export interface FaceAttendanceRecordOutcome {
  ok: boolean;
  duplicate?: boolean;
  syncedToServer?: boolean;
  offline?: boolean;
  statusKehadiran?: string;
  waktuTap?: string;
  error?: string;
}

interface FaceAttendanceScannerProps {
  event: AttendanceEvent;
  targetParticipants: JamaahEnriched[];
  eventTransactions: AttendanceTransaction[];
  currentUser: string;
  confidenceThreshold: number;
  requireLiveness: boolean;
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
}

type VerificationOutcomeBanner =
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
      kind: "POOR_QUALITY";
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

export function FaceAttendanceScanner({
  event,
  targetParticipants,
  eventTransactions,
  currentUser,
  confidenceThreshold,
  requireLiveness,
  onRecordAttendance,
  onFallbackToManual,
}: FaceAttendanceScannerProps) {
  const [isScanning, setIsScanning] = useState(false);
  const [audioFeedback, setAudioFeedback] = useState(true);
  const [audioVolume, setAudioVolume] = useState(1);
  const [modelReady, setModelReady] = useState(false);
  const [cloudSyncTick, setCloudSyncTick] = useState(0);

  const [qualityText, setQualityText] = useState("Menyiapkan model Face Recognition...");
  const [isQualityGood, setIsQualityGood] = useState(false);
  const [faceCount, setFaceCount] = useState(0);
  const [livenessInfo, setLivenessInfo] = useState<{ verified: boolean; text: string; score: number }>({
    verified: !requireLiveness,
    text: requireLiveness
      ? "Kedipkan mata atau gerak wajah perlahan untuk verifikasi keaslian."
      : "Liveness opsional",
    score: requireLiveness ? 0 : 1,
  });

  const [outcome, setOutcome] = useState<VerificationOutcomeBanner | null>(null);
  const [unrecognizedStreak, setUnrecognizedStreak] = useState(0);
  const [scanHistoryTick, setScanHistoryTick] = useState(0);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cooldownRef = useRef<Record<string, number>>({});
  const isLoopRunningRef = useRef(false);
  const livenessObsRef = useRef<LivenessObservation[]>([]);
  const temporalConsensusRef = useRef<TemporalMatchObservation[]>([]);

  const activityVoiceProfile = useMemo(
    () => resolveVoiceProfileForActivity({ activityTypeId: event.activityTypeId }),
    [event.activityTypeId],
  );

  useEffect(() => {
    attendanceVoiceQueue.setVoiceProfile(activityVoiceProfile);
  }, [activityVoiceProfile]);

  useEffect(() => {
    let active = true;
    void hydrateFaceTemplateCacheFromIdb().then(() => {
      if (active) setCloudSyncTick((t) => t + 1);
    });
    void initFaceApiModels().then((ready) => {
      if (!active) return;
      setModelReady(ready);
      setQualityText(
        ready
          ? "Model AI wajah siap. Klik 'Aktifkan Kamera Scan' untuk memulai."
          : "Gagal memuat model deteksi wajah dari /models.",
      );
    });

    void syncFaceDataFromCloud({
      includeTemplates: true,
      kelompokId: event.kelompokId,
      desaId: event.desaId,
    }).then((res) => {
      if (active && res.success) {
        setCloudSyncTick((t) => t + 1);
      }
    });

    return () => {
      active = false;
    };
  }, [event.kelompokId, event.desaId]);

  const targetIdSet = useMemo(
    () => new Set(targetParticipants.map((p) => p.id)),
    [targetParticipants],
  );

  const relevantTemplates = useMemo(() => {
    return getInMemoryFloat32Templates(targetIdSet);
  }, [targetIdSet, isScanning, cloudSyncTick]);

  const txByParticipantId = useMemo(() => {
    const map = new Map<string, AttendanceTransaction>();
    for (const tx of eventTransactions) {
      if (tx.eventId === event.id && tx.statusKehadiran !== "BELUM_ADA_KETERANGAN") {
        map.set(tx.participantId, tx);
      }
    }
    return map;
  }, [eventTransactions, event.id]);

  const sessionScanHistory = useMemo(() => {
    return getFaceScanEvents()
      .filter((ev) => ev.kegiatanId === event.id || ev.sessionName === event.namaKegiatan)
      .slice(0, 12);
  }, [event.id, event.namaKegiatan, scanHistoryTick, cloudSyncTick]);

  // Attach stream whenever <video> mounts
  useEffect(() => {
    if (isScanning && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      void videoRef.current.play().catch(() => {});
    }
  }, [isScanning]);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    livenessObsRef.current = [];
    setIsScanning(false);
  }, []);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  const startCamera = async () => {
    attendanceVoiceQueue.setEnabled(audioFeedback);
    attendanceVoiceQueue.setVolume(audioVolume);
    attendanceVoiceQueue.unlock();
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      toast.error("Browser tidak mendukung akses kamera.");
      return;
    }
    const ready = modelReady || (await initFaceApiModels());
    setModelReady(ready);
    if (!ready) {
      toast.error("Model AI wajah belum siap. Coba muat ulang halaman.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      streamRef.current = stream;
      livenessObsRef.current = [];
      setOutcome(null);
      setUnrecognizedStreak(0);
      setIsScanning(true);
      toast.info("Kamera pemindai aktif.");
    } catch (err) {
      const msg =
        err instanceof Error && err.name === "NotAllowedError"
          ? "Izin kamera ditolak oleh browser atau kebijakan situs."
          : "Kamera tidak dapat diakses. Pastikan tidak digunakan aplikasi lain.";
      toast.error(msg);
      setIsScanning(false);
    }
  };

  const playBeep = (success = true) => {
    attendanceVoiceQueue.setEnabled(audioFeedback);
    attendanceVoiceQueue.setVolume(audioVolume);
    if (!audioFeedback) return;
    attendanceVoiceQueue.playTone(success);
  };

  const logEvent = useCallback(
    (params: {
      matchedGenerusId?: string;
      matchedNama?: string;
      confidenceScore?: number;
      livenessScore?: number;
      statusResult: FaceScanStatusResult;
      failureReason?: string;
    }) => {
      recordFaceScanEvent({
        kegiatanId: event.id,
        sessionName: event.namaKegiatan,
        kelompok: event.kelompokName || event.desaName || event.cakupan,
        tanggal: event.tanggal,
        matchedGenerusId: params.matchedGenerusId,
        matchedNama: params.matchedNama,
        confidenceScore: params.confidenceScore,
        livenessScore: params.livenessScore,
        statusResult: params.statusResult,
        failureReason: params.failureReason,
        scannedBy: currentUser,
      });
      setScanHistoryTick((t) => t + 1);
    },
    [event, currentUser],
  );

  // Continuous detection, quality gate, liveness evaluation & 1:N matching
  useEffect(() => {
    if (!isScanning) return;

    const maxDistance = confidenceThresholdToMaxDistance(confidenceThreshold);

    const interval = setInterval(async () => {
      if (!videoRef.current || !canvasRef.current || isLoopRunningRef.current) return;

      isLoopRunningRef.current = true;
      try {
        const quality = await checkFrameQualityAsync(videoRef.current, canvasRef.current, {
          inputSize: 320,
          scoreThreshold: 0.36,
          useFullLandmarks: isFullLandmarkModelReady(),
        });
        setIsQualityGood(quality.isValid);
        setFaceCount(quality.faceCount);
        setQualityText(quality.message || "Memeriksa wajah...");

        const nowLabel = new Date().toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta" });

        if (quality.faceCount > 1) {
          drawFaceDetectionOverlay(overlayCanvasRef.current, {
            video: videoRef.current,
            quality,
            mirrored: true,
            livenessVerified: false,
          });
          setOutcome({
            kind: "MULTI_FACE",
            faceCount: quality.faceCount,
            message: quality.message || `Ditemukan ${quality.faceCount} wajah dalam satu frame.`,
            time: nowLabel,
          });
          livenessObsRef.current = [];
          return;
        }

        if (quality.livenessObservation) {
          livenessObsRef.current.push(quality.livenessObservation);
          if (livenessObsRef.current.length > 20) {
            livenessObsRef.current.shift();
          }
        }
        const liveEval = evaluateLivenessSequence(livenessObsRef.current);
        const livePass = !requireLiveness || liveEval.verified;
        setLivenessInfo({
          verified: livePass,
          text: requireLiveness ? liveEval.statusText : "Mode liveness opsional",
          score: liveEval.score,
        });

        drawFaceDetectionOverlay(overlayCanvasRef.current, {
          video: videoRef.current,
          quality: quality.faceDetected ? quality : null,
          mirrored: true,
          livenessVerified: livePass,
        });

        if (!quality.isValid || !quality.faceDetected || !quality.embedding) {
          if (
            quality.faceDetected &&
            quality.qualityReason &&
            ["BLURRY", "TOO_DARK", "TOO_BRIGHT", "CROPPED", "POSE_OFF", "TOO_SMALL", "TOO_CLOSE"].includes(
              quality.qualityReason,
            )
          ) {
            setOutcome({
              kind: "POOR_QUALITY",
              message: `${quality.message || "Kualitas wajah tidak memenuhi standar"}. ${quality.guidance || ""}`.trim(),
              time: nowLabel,
            });
          }
          return;
        }

        if (relevantTemplates.length === 0) {
          setQualityText("Wajah terdeteksi, belum ada template terdaftar untuk peserta sasaran.");
          return;
        }

        // 1:N Face Matching (Float32Array cache + consensus multi-frame temporal)
        const match = findBestMatchFloat32(quality.embedding, relevantTemplates, maxDistance, 0.045);
        if (!match) {
          temporalConsensusRef.current = [];
          setUnrecognizedStreak((prev) => {
            const next = prev + 1;
            if (next === 4 || next % 10 === 0) {
              setOutcome({
                kind: "UNRECOGNIZED",
                message: "WAJAH TIDAK DIKENALI",
                time: nowLabel,
              });
              attendanceVoiceQueue.setEnabled(audioFeedback);
              attendanceVoiceQueue.setVolume(audioVolume);
              attendanceVoiceQueue.setVoiceProfile(activityVoiceProfile);
              attendanceVoiceQueue.enqueue({
                dedupKey: `unrecognized::${event.id}`,
                kind: "UNRECOGNIZED",
                voiceProfile: activityVoiceProfile,
                cooldownMs: 5500,
              });
              logEvent({
                statusResult: "unrecognized",
                livenessScore: liveEval.score,
                failureReason: "Tidak cocok dengan template peserta sasaran",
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
        temporalConsensusRef.current.push({
          generusId: student.id,
          confidence: match.confidence,
          distance: match.distance,
          timestampMs: Date.now(),
        });
        if (temporalConsensusRef.current.length > 6) {
          temporalConsensusRef.current.shift();
        }
        const consensus = evaluateTemporalMatchConsensus(temporalConsensusRef.current, {
          requiredFrames: 2,
          maxGapMs: 2500,
        });
        if (!consensus.confirmed || consensus.generusId !== student.id) {
          setQualityText(
            `Memverifikasi identitas (${consensus.streakCount}/${consensus.requiredFrames})...`,
          );
          return;
        }

        // Cooldown 4.5s per participant
        const nowMs = Date.now();
        if (cooldownRef.current[student.id] && nowMs - cooldownRef.current[student.id] < 4500) {
          return;
        }

        // Enforce liveness when required before committing attendance (~1.5s fast verification)
        if (requireLiveness && !liveEval.verified) {
          if (livenessObsRef.current.length >= 6) {
            cooldownRef.current[student.id] = nowMs;
            temporalConsensusRef.current = [];
            setOutcome({
              kind: "VERIFICATION_FAILED",
              participant: student,
              message:
                "Verifikasi keaslian (liveness) gagal. Kedipkan mata atau gerakkan wajah perlahan lalu coba lagi.",
              time: nowLabel,
            });
            logEvent({
              matchedGenerusId: student.id,
              matchedNama: student.namaLengkap,
              confidenceScore: consensus.avgConfidence,
              livenessScore: liveEval.score,
              statusResult: "liveness_failed",
              failureReason: "Tidak terdeteksi kedipan/gerakan natural (dugaan foto/video statis)",
            });
            livenessObsRef.current = [];
            playBeep(false);
          }
          return;
        }

        cooldownRef.current[student.id] = nowMs;
        temporalConsensusRef.current = [];
        setUnrecognizedStreak(0);

        // Pre-check local transaction duplicate
        const existingTx = txByParticipantId.get(student.id);
        if (existingTx) {
          setOutcome({
            kind: "ALREADY_PRESENT",
            participant: student,
            confidence: consensus.avgConfidence,
            time: existingTx.waktuTap || nowLabel,
            existingStatus: existingTx.statusKehadiran,
          });
          attendanceVoiceQueue.setEnabled(audioFeedback);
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
          toast.info(`${student.namaLengkap} sudah tercatat (${existingTx.statusKehadiran}).`);
          logEvent({
            matchedGenerusId: student.id,
            matchedNama: student.namaLengkap,
            confidenceScore: consensus.avgConfidence,
            livenessScore: liveEval.score,
            statusResult: "already_present",
          });
          return;
        }

        // Commit attendance and WAIT for server confirmation before showing success!
        const res = await onRecordAttendance(student.id, {
          confidence: consensus.avgConfidence,
          livenessScore: liveEval.score,
          livenessVerified: liveEval.verified,
        });

        if (!res.ok) {
          if (res.duplicate) {
            setOutcome({
              kind: "ALREADY_PRESENT",
              participant: student,
              confidence: consensus.avgConfidence,
              time: nowLabel,
              existingStatus: res.statusKehadiran || "HADIR",
            });
            attendanceVoiceQueue.setEnabled(audioFeedback);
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
            logEvent({
              matchedGenerusId: student.id,
              matchedNama: student.namaLengkap,
              confidenceScore: consensus.avgConfidence,
              livenessScore: liveEval.score,
              statusResult: "duplicate_rejected",
              failureReason: res.error,
            });
          } else {
            setOutcome({
              kind: "VERIFICATION_FAILED",
              participant: student,
              message: res.error || "Gagal menyimpan presensi ke database.",
              time: nowLabel,
            });
            attendanceVoiceQueue.setEnabled(audioFeedback);
            attendanceVoiceQueue.setVolume(audioVolume);
            attendanceVoiceQueue.setVoiceProfile(activityVoiceProfile);
            attendanceVoiceQueue.enqueue({
              dedupKey: `fail::${student.id}::${event.id}`,
              kind: "PROCESS_FAILED",
              voiceProfile: activityVoiceProfile,
              cooldownMs: 4000,
            });
            logEvent({
              matchedGenerusId: student.id,
              matchedNama: student.namaLengkap,
              confidenceScore: consensus.avgConfidence,
              livenessScore: liveEval.score,
              statusResult: "verification_failed",
              failureReason: res.error,
            });
          }
          playBeep(false);
          return;
        }

        // Confirmed saved (to Supabase OR explicitly queued offline)
        livenessObsRef.current = [];
        temporalConsensusRef.current = [];
        setOutcome({
          kind: "MATCHED_SAVED",
          participant: student,
          confidence: consensus.avgConfidence,
          time: res.waktuTap || nowLabel,
          statusKehadiran: res.statusKehadiran || "HADIR",
          syncedToServer: Boolean(res.syncedToServer),
          offline: res.offline,
        });
        attendanceVoiceQueue.setEnabled(audioFeedback);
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
        logEvent({
          matchedGenerusId: student.id,
          matchedNama: student.namaLengkap,
          confidenceScore: match.confidence,
          livenessScore: liveEval.score,
          statusResult: "success",
        });
      } finally {
        isLoopRunningRef.current = false;
      }
    }, 250);

    return () => clearInterval(interval);
  }, [
    isScanning,
    relevantTemplates,
    targetParticipants,
    txByParticipantId,
    confidenceThreshold,
    requireLiveness,
    audioFeedback,
    audioVolume,
    event.id,
    onRecordAttendance,
    logEvent,
    activityVoiceProfile,
  ]);

  return (
    <div className="space-y-4">
      {/* Info Kegiatan & Jadwal Aktif (Phase 9) */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="font-black text-slate-900 text-sm sm:text-base flex items-center gap-2">
              <Camera className="w-5 h-5 text-indigo-600" />
              Scan Wajah — {event.namaKegiatan}
            </h4>
            <Badge className="bg-indigo-100 text-indigo-800 border-indigo-200 text-[10px]">
              {event.cakupan}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 font-medium">
            <span className="flex items-center gap-1">
              <Calendar className="w-3.5 h-3.5 text-slate-400" /> {event.tanggal}
            </span>
            <span className="flex items-center gap-1">
              <Clock className="w-3.5 h-3.5 text-slate-400" /> {event.waktuMulai} –{" "}
              {event.waktuSelesai} WIB (Toleransi {event.toleransiMenit} mnt)
            </span>
            <span className="flex items-center gap-1">
              <Users className="w-3.5 h-3.5 text-slate-400" /> {relevantTemplates.length} dari{" "}
              {targetParticipants.length} sasaran terdaftar wajah
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={async () => {
              const res = await syncFaceDataFromCloud({
                includeTemplates: true,
                kelompokId: event.kelompokId,
                desaId: event.desaId,
                force: true,
              });
              setCloudSyncTick((t) => t + 1);
              if (res.success) toast.success(`${res.count} template wajah disinkronkan.`);
              else toast.warning(res.error || "Menggunakan cache biometrik lokal.");
            }}
            className="text-xs gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Muat Template
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              const next = !audioFeedback;
              setAudioFeedback(next);
              attendanceVoiceQueue.setEnabled(next);
              if (next) attendanceVoiceQueue.unlock();
            }}
            aria-label={audioFeedback ? "Matikan suara" : "Aktifkan suara"}
          >
            {audioFeedback ? (
              <Volume2 className="w-4 h-4 text-emerald-600" />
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
              const vol = Number(e.target.value);
              setAudioVolume(vol);
              attendanceVoiceQueue.setVolume(vol);
            }}
            aria-label="Volume suara presensi"
            className="w-16 accent-emerald-600"
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setAudioFeedback(true);
              attendanceVoiceQueue.setEnabled(true);
              attendanceVoiceQueue.setVolume(audioVolume);
              attendanceVoiceQueue.setVoiceProfile(activityVoiceProfile);
              attendanceVoiceQueue.testVoice("Ahmad Fauzi", "Laki-laki", activityVoiceProfile);
            }}
            className="text-xs bg-white"
          >
            Tes Suara
          </Button>
          {isScanning ? (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={stopCamera}
              className="min-h-[40px] rounded-xl font-bold"
            >
              Hentikan Kamera
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              onClick={startCamera}
              className="min-h-[40px] bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold shadow-md shadow-indigo-600/20"
            >
              <Camera className="w-4 h-4 mr-1.5" />
              Aktifkan Kamera Scan
            </Button>
          )}
        </div>
      </div>

      {/* Main Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Kamera Viewport */}
        <div className="lg:col-span-7 space-y-3">
          <div className="relative rounded-3xl overflow-hidden bg-slate-950 aspect-[4/3] flex items-center justify-center border-4 border-slate-800 shadow-xl">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`absolute inset-0 w-full h-full object-cover transform -scale-x-100 transition-opacity duration-150 ${isScanning ? "opacity-100" : "opacity-0 pointer-events-none"}`}
            />
            <canvas ref={canvasRef} className="hidden" />
            <canvas
              ref={overlayCanvasRef}
              className={`pointer-events-none absolute inset-0 w-full h-full z-10 ${isScanning ? "opacity-100" : "opacity-0"}`}
            />

            {isScanning ? (
              <>
                <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                  <div
                    className={`w-56 h-64 rounded-full border-2 transition-all duration-300 flex flex-col items-center justify-between p-3 ${
                      isQualityGood
                        ? "border-emerald-400 bg-emerald-500/10 shadow-[0_0_28px_rgba(16,185,129,0.3)]"
                        : faceCount > 1
                          ? "border-rose-400 bg-rose-500/10"
                          : "border-amber-400/80 bg-amber-500/5 border-dashed"
                    }`}
                  >
                    <div className="text-[10px] uppercase tracking-wider font-extrabold px-3 py-1 bg-black/75 text-white rounded-full">
                      {faceCount > 1
                        ? `${faceCount} Wajah Terdeteksi`
                        : isQualityGood
                          ? "Wajah Siap Dicocokkan"
                          : "Posisikan Wajah di Bingkai"}
                    </div>
                    <div className="text-[10px] font-mono text-white/90 bg-black/65 px-2.5 py-0.5 rounded-full flex items-center gap-1">
                      <ShieldCheck className="w-3 h-3 text-emerald-400" />
                      {livenessInfo.verified ? "Liveness OK" : "Cek Liveness..."}
                    </div>
                  </div>
                </div>

                <div
                  role="status"
                  aria-live="polite"
                  className="absolute bottom-3 inset-x-3 bg-slate-900/90 backdrop-blur text-white text-xs py-2.5 px-4 rounded-2xl flex items-center justify-between gap-2 shadow-lg"
                >
                  <span className="flex items-center gap-2 truncate font-medium">
                    {isQualityGood ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
                    )}
                    <span className="truncate">{qualityText}</span>
                  </span>
                  <Badge
                    variant="outline"
                    className="text-emerald-300 border-emerald-400/40 text-[10px] shrink-0 font-mono"
                  >
                    Wajah: {faceCount}
                  </Badge>
                </div>
              </>
            ) : (
              <div className="text-center p-6 text-slate-300 space-y-3">
                <div className="w-16 h-16 rounded-full bg-slate-900 mx-auto flex items-center justify-center text-slate-400 border border-slate-800">
                  <Camera className="w-8 h-8" />
                </div>
                <div>
                  <h5 className="font-bold text-white text-base">Kamera Pemindai Nonaktif</h5>
                  <p className="text-xs text-slate-400 max-w-xs mx-auto mt-1">
                    Klik &ldquo;Aktifkan Kamera Scan&rdquo; untuk memulai identifikasi wajah dan
                    pencatatan presensi otomatis.
                  </p>
                </div>
                <Button
                  type="button"
                  onClick={startCamera}
                  className="min-h-[44px] bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold"
                >
                  Aktifkan Kamera Sekarang
                </Button>
              </div>
            )}
          </div>

          {isScanning && requireLiveness && (
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-2xl text-[11px] text-slate-700 flex items-center justify-between gap-2">
              <span>
                <strong>Pemeriksaan Keaslian (Liveness):</strong> {livenessInfo.text}
              </span>
              <Badge
                className={
                  livenessInfo.verified
                    ? "bg-emerald-100 text-emerald-800"
                    : "bg-amber-100 text-amber-800"
                }
              >
                {livenessInfo.verified ? "Terverifikasi" : "Menunggu Kedipan/Gerak"}
              </Badge>
            </div>
          )}

          {relevantTemplates.length === 0 && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-2xl text-xs text-amber-900 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-amber-600" />
              <span>
                Belum ada Generus pada sasaran kegiatan ini yang memiliki registrasi wajah.
                Daftarkan wajah melalui menu <strong>Database &rarr; Tambah / Edit Data Generus</strong>.
              </span>
            </div>
          )}
        </div>

        {/* Status Verifikasi, Identitas, & Riwayat Scan */}
        <div className="lg:col-span-5 flex flex-col gap-4">
          <Card className="rounded-3xl border-slate-200 shadow-sm overflow-hidden">
            <div className="bg-slate-900 text-white p-3.5 flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-emerald-400" />
                Status Verifikasi &amp; Identitas
              </span>
              <span className="text-[10px] text-slate-400 font-mono">
                {outcome ? outcome.time : "--:--:--"}
              </span>
            </div>
            <CardContent className="p-4" aria-live="polite">
              {!outcome ? (
                <div className="text-center py-7 text-slate-400 space-y-2">
                  <UserCheck className="w-9 h-9 mx-auto text-slate-300" />
                  <p className="text-xs font-medium">
                    Menunggu pemindaian wajah pada kegiatan <strong>{event.namaKegiatan}</strong>.
                  </p>
                </div>
              ) : outcome.kind === "MATCHED_SAVED" ? (
                <div className="space-y-2.5 p-3 rounded-2xl bg-emerald-50 border border-emerald-200">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Badge className="bg-emerald-600 text-white font-bold">
                      IDENTITAS DITEMUKAN • {outcome.statusKehadiran}
                    </Badge>
                    <Badge
                      variant="outline"
                      className={
                        outcome.syncedToServer
                          ? "bg-white text-emerald-700 border-emerald-300 text-[10px]"
                          : "bg-amber-50 text-amber-800 border-amber-300 text-[10px]"
                      }
                    >
                      {outcome.syncedToServer
                        ? "Tersimpan di Supabase (SYNCED)"
                        : "Antrean Offline (PENDING)"}
                    </Badge>
                  </div>
                  <div>
                    <h5 className="font-black text-slate-900 text-base">
                      {outcome.participant.namaLengkap}
                    </h5>
                    <p className="text-xs text-slate-600">
                      {outcome.participant.nisInternal} • {outcome.participant.namaKelompok} (
                      {outcome.participant.namaDesa})
                    </p>
                    <p className="text-[11px] font-mono font-bold text-emerald-700 mt-1">
                      Confidence: {outcome.confidence}% • Metode: FACE_RECOGNITION
                    </p>
                  </div>
                </div>
              ) : outcome.kind === "ALREADY_PRESENT" ? (
                <div className="space-y-2 p-3 rounded-2xl bg-amber-50 border border-amber-200">
                  <Badge className="bg-amber-600 text-white font-bold">
                    SUDAH TERCATAT PRESENSI
                  </Badge>
                  <h5 className="font-black text-slate-900 text-base">
                    {outcome.participant.namaLengkap}
                  </h5>
                  <p className="text-xs text-amber-900">
                    Sudah tercatat <strong>{outcome.existingStatus}</strong> pada pukul{" "}
                    {outcome.time}. Duplikasi presensi dicegah.
                  </p>
                </div>
              ) : outcome.kind === "MULTI_FACE" ? (
                <div className="space-y-1.5 p-3 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-900">
                  <div className="font-black flex items-center gap-1.5">
                    <Users className="w-4 h-4 text-rose-600" />
                    Ditemukan Lebih Dari Satu Wajah ({outcome.faceCount})
                  </div>
                  <p>{outcome.message}</p>
                </div>
              ) : outcome.kind === "POOR_QUALITY" ? (
                <div className="space-y-1.5 p-3 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
                  <div className="font-black flex items-center gap-1.5">
                    <AlertCircle className="w-4 h-4 text-amber-600" />
                    Kualitas Wajah Tidak Memenuhi Standar
                  </div>
                  <p>{outcome.message}</p>
                </div>
              ) : outcome.kind === "UNRECOGNIZED" ? (
                <div className="space-y-1.5 p-3 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-900">
                  <div className="font-black flex items-center gap-1.5">
                    <UserX className="w-4 h-4 text-rose-600" />
                    Wajah Tidak Dikenali
                  </div>
                  <p>{outcome.message}</p>
                </div>
              ) : (
                <div className="space-y-1.5 p-3 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-900">
                  <div className="font-black flex items-center gap-1.5">
                    <AlertCircle className="w-4 h-4 text-rose-600" />
                    Proses Verifikasi Gagal
                  </div>
                  {outcome.participant && (
                    <div className="font-bold">{outcome.participant.namaLengkap}</div>
                  )}
                  <p>{outcome.message}</p>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Daftar Sasaran & Fallback Manual */}
          <div className="bg-slate-50 rounded-3xl p-4 border border-slate-200 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black text-slate-700 uppercase">
                Peserta Sasaran ({targetParticipants.length})
              </span>
              {unrecognizedStreak >= 4 && (
                <span className="text-[10px] font-bold text-rose-700">
                  Gunakan fallback manual bila perlu
                </span>
              )}
            </div>
            <div className="overflow-y-auto max-h-44 divide-y divide-slate-200/70">
              {targetParticipants.map((p) => {
                const tx = txByParticipantId.get(p.id);
                const hasTemplate = relevantTemplates.some((t) => t.generusId === p.id);
                return (
                  <div key={p.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <span className="font-bold text-slate-800 truncate block">
                        {p.namaLengkap}
                      </span>
                      <span className="text-[10px] text-slate-500">
                        {p.namaKelompok} • {hasTemplate ? "Wajah Siap" : "Belum Daftar Wajah"}
                      </span>
                    </div>
                    {tx ? (
                      <Badge className="bg-emerald-100 text-emerald-800 text-[10px] shrink-0">
                        {tx.statusKehadiran} ({tx.attendanceMethod})
                      </Badge>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 text-[10px] px-2 bg-white shrink-0"
                        onClick={() => void onFallbackToManual(p)}
                      >
                        Manual Fallback
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Riwayat Scan Sesi Ini */}
          <div className="bg-white rounded-3xl p-4 border border-slate-200 space-y-2">
            <div className="text-xs font-black text-slate-700 uppercase">
              Riwayat Scan Wajah ({sessionScanHistory.length})
            </div>
            {sessionScanHistory.length === 0 ? (
              <p className="text-xs text-slate-400">Belum ada riwayat scan pada kegiatan ini.</p>
            ) : (
              <div className="overflow-y-auto max-h-36 divide-y divide-slate-100 text-[11px]">
                {sessionScanHistory.map((ev) => (
                  <div key={ev.id} className="py-1.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-bold text-slate-800 truncate block">
                        {ev.matchedNama || ev.matchedGenerusId || "Tidak Dikenali"}
                      </span>
                      <span className="text-[10px] text-slate-500 truncate block">
                        {ev.failureReason || ev.sessionName}
                      </span>
                    </div>
                    <Badge
                      variant="outline"
                      className={`text-[9px] shrink-0 ${
                        ev.statusResult === "success"
                          ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                          : ev.statusResult === "already_present" ||
                              ev.statusResult === "duplicate_rejected"
                            ? "bg-amber-50 text-amber-800 border-amber-200"
                            : "bg-rose-50 text-rose-700 border-rose-200"
                      }`}
                    >
                      {ev.statusResult}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
