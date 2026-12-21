import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  CreditCard,
  Gauge,
  Link2,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  Smartphone,
  Square,
  Users,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { syncAttendanceTransactionToServer } from "@/lib/presensi/presensiClient";
import {
  getEnrichedParticipantsPool,
  processRfidScan,
  registerRfidCard,
  replaceRfidCard,
  resolveEventTargetParticipants,
  revokeRfidCard,
  rollbackLocalTransaction,
  saveAttendanceDevice,
} from "@/lib/presensi/presensiService";
import { canActorAccessKelompok, type PresensiActor } from "@/lib/presensi/rbac";
import { RfidTapDeduplicator } from "@/lib/rfid/readerAdapters";
import { useRfidCardReader } from "@/lib/rfid/useRfidCardReader";
import { recordRfidDiagnostic, WEB_NFC_DEVICE_ID } from "@/lib/rfid/rfidDiagnostics";
import { rfidMetricsCollector, type RfidMetricsSnapshot } from "@/lib/rfid/rfidMetrics";
import {
  checkRfidUidOnServer,
  fetchRfidCardsFromServer,
  logRfidScanOnServer,
  registerRfidCardOnServer,
  replaceRfidCardOnServer,
  revokeRfidCardOnServer,
  saveDeviceOnServer,
} from "@/lib/rfid/rfidClient";
import {
  formatCardFrequencyLabel,
  normalizeRfidUid,
  type CardFrequencyBand,
  type RfidReaderType,
} from "@/lib/rfid/uidNormalizer";
import {
  attendanceVoiceQueue,
  getVoiceProfileConfig,
  listAvailableIndonesianVoices,
  resolveSpokenName,
  type AvailableWebVoiceInfo,
  type VoiceProfileId,
} from "@/lib/voiceQueue";
import {
  buildRfidSuccessSpeechParts,
  buildRfidSuccessVoiceText,
  deletePronunciationEntry,
  loadPronunciationDictionary,
  loadRfidAudioPreferences,
  savePronunciationEntry,
  saveRfidAudioPreferences,
  type PronunciationDictionaryEntry,
} from "@/lib/rfid/namePronunciation";
import type {
  AttendanceDevice,
  AttendanceEvent,
  AttendanceTransaction,
  DeviceKind,
  EventScope,
  RfidCardRecord,
  RfidScanLog,
} from "@/lib/presensi/types";

export type RfidScannerVisualState =
  | "IDLE"
  | "READY"
  | "PAUSED"
  | "CARD_DETECTED"
  | "VALIDATING"
  | "SAVING"
  | "SUCCESS"
  | "DUPLICATE"
  | "UNKNOWN_CARD"
  | "ERROR";

interface RfidTerminalAndCardsViewProps {
  actor: PresensiActor;
  event: AttendanceEvent | undefined;
  devices: AttendanceDevice[];
  cards: RfidCardRecord[];
  scanLogs: RfidScanLog[];
  transactions?: AttendanceTransaction[];
  isOffline: boolean;
  onRefresh: () => void;
  onLocalRefresh?: () => void;
}

interface ScanBannerState {
  status: "SUCCESS" | "DUPLICATE" | "UNKNOWN_CARD" | "ERROR";
  headline: string;
  participantName?: string;
  participantGroup?: string;
  attendanceStatus?: string;
  message: string;
  timeText: string;
  syncedToCloud?: boolean;
  unregisteredUid?: string;
  frequencyLabel?: string;
  latencyMs?: number;
}

const PAGE_SIZE = 15;

function formatNowClock(): string {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}.${mm}.${ss}`;
}

export function RfidTerminalAndCardsView({
  actor,
  event,
  devices,
  cards: localCards,
  scanLogs,
  transactions = [],
  isOffline,
  onRefresh,
  onLocalRefresh,
}: RfidTerminalAndCardsViewProps) {
  const [selectedDeviceId, setSelectedDeviceId] = useState(
    devices.find((d) => (d.jenisPerangkat.startsWith("RFID") || d.jenisPerangkat === "WEB_NFC") && d.isActive)?.id ||
      devices[0]?.id ||
      "",
  );
  const [serverCards, setServerCards] = useState<RfidCardRecord[] | null>(null);
  const [uidInput, setUidInput] = useState("");
  const [scannerPaused, setScannerPaused] = useState(false);
  const [scannerState, setScannerState] = useState<RfidScannerVisualState>("READY");
  const [inFlightCount, setInFlightCount] = useState(0);
  const [audioPrefs, setAudioPrefs] = useState(() => loadRfidAudioPreferences());
  const [audioEnabled, setAudioEnabled] = useState(audioPrefs.enabled);
  const [audioVolume, setAudioVolume] = useState(audioPrefs.volume);
  const [audioRate, setAudioRate] = useState(audioPrefs.rate);
  const [preferredVoiceName, setPreferredVoiceName] = useState(audioPrefs.preferredVoiceName);
  const [audioSettingsOpen, setAudioSettingsOpen] = useState(false);
  const [availableVoices, setAvailableVoices] = useState<AvailableWebVoiceInfo[]>([]);
  const [pronunciationDict, setPronunciationDict] = useState<
    Record<string, PronunciationDictionaryEntry>
  >(() => loadPronunciationDictionary());
  const [testNameInput, setTestNameInput] = useState("Ahmad Fulan");
  const [dictSpokenInput, setDictSpokenInput] = useState("");
  const [voiceQueueLen, setVoiceQueueLen] = useState(0);
  const [banner, setBanner] = useState<ScanBannerState | null>(null);
  const [metricsSnapshot, setMetricsSnapshot] = useState<RfidMetricsSnapshot>(() =>
    rfidMetricsCollector.getSnapshot(),
  );

  // Operational Dashboard Sub-Tabs
  const [dashTab, setDashTab] = useState<"recent" | "absent" | "issues">("recent");
  const [recentSearch, setRecentSearch] = useState("");
  const [recentStatusFilter, setRecentStatusFilter] = useState<string>("ALL");
  const [recentPage, setRecentPage] = useState(1);
  const [absentSearch, setAbsentSearch] = useState("");
  const [absentPage, setAbsentPage] = useState(1);

  const usbInputRef = useRef<HTMLInputElement>(null);
  const dedupRef = useRef(new RfidTapDeduplicator());
  const inFlightKeysRef = useRef(new Set<string>());

  // Khusus Presensi RFID V7: satu profil suara dewasa hangat & profesional (Scan Wajah tetap V2/V4)
  const activeVoiceProfile: VoiceProfileId = "rfid_adult_warm";
  const activeVoiceConfig = useMemo(
    () => getVoiceProfileConfig(activeVoiceProfile),
    [activeVoiceProfile],
  );

  useEffect(() => {
    attendanceVoiceQueue.setVoiceProfile(activeVoiceProfile);
    attendanceVoiceQueue.setRateOverride(audioRate);
    attendanceVoiceQueue.setPreferredVoiceName(preferredVoiceName);
  }, [activeVoiceProfile, audioRate, preferredVoiceName]);

  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const loadVoices = () => {
      setAvailableVoices(listAvailableIndonesianVoices("rfid_adult_warm"));
    };
    loadVoices();
    window.speechSynthesis.addEventListener?.("voiceschanged", loadVoices);
    return () => {
      window.speechSynthesis.removeEventListener?.("voiceschanged", loadVoices);
    };
  }, [audioSettingsOpen]);

  useEffect(() => {
    saveRfidAudioPreferences({
      enabled: audioEnabled,
      volume: audioVolume,
      rate: audioRate,
      preferredVoiceName,
    });
    setAudioPrefs({
      enabled: audioEnabled,
      volume: audioVolume,
      rate: audioRate,
      preferredVoiceName,
    });
  }, [audioEnabled, audioVolume, audioRate, preferredVoiceName]);

  useEffect(() => {
    attendanceVoiceQueue.setVolume(audioVolume);
  }, [audioVolume]);

  useEffect(() => {
    const unsub = attendanceVoiceQueue.subscribeQueueLength(setVoiceQueueLen);
    attendanceVoiceQueue.setLifecycleListener((ev) => {
      if (ev.kind === "END" && ev.endedAtMs) {
        rfidMetricsCollector.recordTtsTiming(ev.startedAtMs, ev.endedAtMs);
        setMetricsSnapshot(rfidMetricsCollector.getSnapshot());
      }
    });
    return () => {
      unsub();
      attendanceVoiceQueue.setLifecycleListener(null);
    };
  }, []);

  const cards = serverCards ?? localCards;

  const refreshServerCards = useCallback(async () => {
    if (isOffline) return;
    const res = await fetchRfidCardsFromServer();
    if (res.ok) {
      setServerCards(res.cards);
    }
  }, [isOffline]);

  useEffect(() => {
    void refreshServerCards();
  }, [refreshServerCards]);

  // Register / Link Card Dialog
  const [cardDialogOpen, setCardDialogOpen] = useState(false);
  const [cardUidToRegister, setCardUidToRegister] = useState("");
  const [cardFreqToRegister, setCardFreqToRegister] = useState<CardFrequencyBand>("UNKNOWN");
  const [cardReaderType, setCardReaderType] = useState<RfidReaderType>("MANUAL_ADMIN");
  const [uidCheckStatus, setUidCheckStatus] = useState<string | null>(null);
  const [selectedParticipantId, setSelectedParticipantId] = useState("");
  const [cardNotes, setCardNotes] = useState("");
  const [isSavingCard, setIsSavingCard] = useState(false);

  // Replace Card Dialog
  const [replaceDialogOpen, setReplaceDialogOpen] = useState(false);
  const [oldCardToReplace, setOldCardToReplace] = useState<RfidCardRecord | null>(null);
  const [replacementUid, setReplacementUid] = useState("");
  const [markAsLost, setMarkAsLost] = useState(true);
  const [isReplacing, setIsReplacing] = useState(false);

  // Device Management Dialog
  const [deviceDialogOpen, setDeviceDialogOpen] = useState(false);
  const [devCode, setDevCode] = useState("");
  const [devName, setDevName] = useState("");
  const [devKind, setDevKind] = useState<DeviceKind>("RFID_USB");
  const [devLocation, setDevLocation] = useState("");
  const [isSavingDevice, setIsSavingDevice] = useState(false);

  // KPI & Operational Lists derived from unique eligible participants (NEVER raw scan count!)
  const eventStats = useMemo(() => {
    if (!event) {
      return {
        targets: [] as ReturnType<typeof resolveEventTargetParticipants>,
        eventTxs: [] as AttendanceTransaction[],
        absentList: [] as ReturnType<typeof resolveEventTargetParticipants>,
        totalTarget: 0,
        sudahHadir: 0,
        belumHadir: 0,
        persen: "0,0",
      };
    }
    const targets = resolveEventTargetParticipants(event);
    const eventTxs = transactions
      .filter((t) => t.eventId === event.id && t.statusKehadiran !== "BELUM_ADA_KETERANGAN")
      .sort((a, b) => (b.waktuTap || b.transactionTime || b.createdAt || "").localeCompare(a.waktuTap || a.transactionTime || a.createdAt || ""));
    const attendedSet = new Set(
      eventTxs
        .filter((t) => t.statusKehadiran === "HADIR" || t.statusKehadiran === "TERLAMBAT")
        .map((t) => t.participantId),
    );
    const anyTxSet = new Set(eventTxs.map((t) => t.participantId));
    const absentList = targets.filter((p) => !anyTxSet.has(p.id));
    const totalTarget = targets.length;
    const sudahHadir = targets.filter((p) => attendedSet.has(p.id)).length;
    const belumHadir = absentList.length;
    const pctNum = totalTarget > 0 ? (sudahHadir / totalTarget) * 100 : 0;
    return {
      targets,
      eventTxs,
      absentList,
      totalTarget,
      sudahHadir,
      belumHadir,
      persen: pctNum.toFixed(1).replace(".", ","),
    };
  }, [event, transactions]);

  const filteredRecent = useMemo(() => {
    const q = recentSearch.trim().toLowerCase();
    return eventStats.eventTxs.filter((tx) => {
      if (recentStatusFilter !== "ALL" && tx.statusKehadiran !== recentStatusFilter) return false;
      if (!q) return true;
      return (
        tx.participantName.toLowerCase().includes(q) ||
        tx.namaKelompokAtTime.toLowerCase().includes(q)
      );
    });
  }, [eventStats.eventTxs, recentSearch, recentStatusFilter]);

  const filteredAbsent = useMemo(() => {
    const q = absentSearch.trim().toLowerCase();
    return eventStats.absentList.filter((p) => {
      if (!q) return true;
      return (
        p.namaLengkap.toLowerCase().includes(q) ||
        p.namaKelompok.toLowerCase().includes(q)
      );
    });
  }, [absentSearch, eventStats.absentList]);

  const cardIssueLogs = useMemo(
    () =>
      scanLogs.filter((l) =>
        ["UNREGISTERED_CARD", "INACTIVE_CARD", "DUPLICATE_REJECTED", "NOT_IN_TARGET"].includes(
          l.result,
        ),
      ),
    [scanLogs],
  );
  const systemIssueLogs = useMemo(
    () =>
      scanLogs.filter((l) =>
        ["METHOD_DISABLED", "EVENT_CLOSED", "UNAUTHORIZED"].includes(l.result),
      ),
    [scanLogs],
  );

  // Enqueue voice strictly asynchronously — NEVER blocks next card scan!
  const announceVoice = useCallback(
    (params: {
      dedupKey: string;
      kind: "SUCCESS" | "ALREADY_PRESENT" | "UNRECOGNIZED" | "PROCESS_FAILED";
      spokenName?: string;
      jenisKelamin?: "Laki-laki" | "Perempuan";
      speechParts?: string[];
      customText?: string;
      cooldownMs?: number;
    }) => {
      if (!audioEnabled) return;
      attendanceVoiceQueue.setEnabled(true);
      attendanceVoiceQueue.setVolume(audioVolume);
      attendanceVoiceQueue.setVoiceProfile(activeVoiceProfile);
      attendanceVoiceQueue.setRateOverride(audioRate);
      attendanceVoiceQueue.setPreferredVoiceName(preferredVoiceName);
      attendanceVoiceQueue.enqueue({
        ...params,
        voiceProfile: activeVoiceProfile,
        rateOverride: audioRate,
        preferredVoiceName: preferredVoiceName || undefined,
      });
    },
    [activeVoiceProfile, audioEnabled, audioRate, audioVolume, preferredVoiceName],
  );

  // High-speed non-blocking per-card scan pipeline (reader stays READY while DB & TTS run!)
  const processNormalizedTap = useCallback(
    async (
      rawUid: string,
      opts?: { deviceId?: string; frequencyHint?: CardFrequencyBand; readerType?: RfidReaderType },
    ) => {
      if (!event || scannerPaused) return;
      const sample = rfidMetricsCollector.startSample(Date.now());
      const norm = normalizeRfidUid(rawUid, {
        frequencyHint: opts?.frequencyHint,
        readerType: opts?.readerType,
      });
      if (!norm.ok) {
        sample.outcome = "ERROR";
        sample.uiUpdatedAtMs = Date.now();
        rfidMetricsCollector.commitSample(sample);
        setMetricsSnapshot(rfidMetricsCollector.getSnapshot());
        setScannerState("ERROR");
        setBanner({
          status: "ERROR",
          headline: "FORMAT KARTU TIDAK VALID",
          message: norm.error || "Format UID tidak valid.",
          timeText: formatNowClock(),
        });
        toast.error(norm.error || "Format UID tidak valid.");
        return;
      }

      // Per-card cooldown (does NOT drop a DIFFERENT participant's card tapped immediately after!)
      if (!dedupRef.current.shouldAccept(norm.normalized, event.id, 2200)) {
        return;
      }
      const flightKey = `${event.id}::${norm.normalized}`;
      if (inFlightKeysRef.current.has(flightKey)) {
        return;
      }

      inFlightKeysRef.current.add(flightKey);
      setInFlightCount(inFlightKeysRef.current.size);
      setScannerState("VALIDATING");

      const freqLabel = formatCardFrequencyLabel(norm.cardFrequency);
      const effectiveDeviceId = opts?.deviceId || selectedDeviceId;

      try {
        sample.validationStartedAtMs = Date.now();
        const res = processRfidScan(actor, {
          cardUid: norm.normalized,
          eventId: event.id,
          deviceId: effectiveDeviceId,
          isOffline,
          overrideCards: serverCards ?? undefined,
        });
        sample.validationCompletedAtMs = Date.now();

        // Fire-and-forget audit log (non-blocking)
        logRfidScanOnServer({
          cardUid: norm.normalized,
          generusId: res.participantId,
          eventId: event.id,
          deviceId: effectiveDeviceId,
          resultStatus: res.resultStatus,
          message: res.message,
        });

        if (res.ok && res.transaction) {
          setScannerState("SAVING");
          sample.saveStartedAtMs = Date.now();
          recordRfidDiagnostic({
            stage: "DATABASE_SAVE_STARTED",
            context: "ATTENDANCE",
            readerType: opts?.readerType || "UNKNOWN",
            cardFrequency: norm.cardFrequency,
          });
          const syncRes = await syncAttendanceTransactionToServer(actor, res.transaction);
          sample.saveCompletedAtMs = Date.now();

          if (!syncRes.ok && !syncRes.offline) {
            recordRfidDiagnostic({
              stage: "DATABASE_SAVE_FAILED",
              context: "ATTENDANCE",
              readerType: opts?.readerType || "UNKNOWN",
              status: "DB_ERROR",
            });
            rollbackLocalTransaction(res.transaction.idempotencyKey);
            sample.outcome = "ERROR";
            sample.uiUpdatedAtMs = Date.now();
            rfidMetricsCollector.commitSample(sample);
            setMetricsSnapshot(rfidMetricsCollector.getSnapshot());

            const errMsg = syncRes.error || "Koneksi terganggu. Presensi belum tersimpan.";
            setScannerState("ERROR");
            setBanner({
              status: "ERROR",
              headline: "PRESENSI BELUM TERSIMPAN",
              participantName: res.participantName,
              message: errMsg,
              timeText: formatNowClock(),
              frequencyLabel: freqLabel,
            });
            announceVoice({
              dedupKey: `rfid-fail::${norm.normalized}::${event.id}`,
              kind: "PROCESS_FAILED",
              cooldownMs: 3000,
            });
            toast.error(errMsg);
            if (onLocalRefresh) { onLocalRefresh(); } else { onRefresh(); }
            return;
          }

          recordRfidDiagnostic({
            stage: "DATABASE_SAVE_SUCCESS",
            context: "ATTENDANCE",
            readerType: opts?.readerType || "UNKNOWN",
            cardFrequency: norm.cardFrequency,
            latencyMs: Date.now() - sample.scanStartedAtMs,
          });

          sample.outcome = "SUCCESS";
          sample.uiUpdatedAtMs = Date.now();
          rfidMetricsCollector.commitSample(sample);
          setMetricsSnapshot(rfidMetricsCollector.getSnapshot());

          const nowClock = formatNowClock();
          setScannerState("SUCCESS");
          setBanner({
            status: "SUCCESS",
            headline: "ALHAMDULILLAH, PRESENSI BERHASIL",
            participantName: res.participantName || res.transaction.participantName,
            participantGroup: res.transaction.namaKelompokAtTime,
            attendanceStatus: res.transaction.statusKehadiran,
            message: `Berhasil mengisi presensi • Metode: RFID`,
            timeText: nowClock,
            syncedToCloud: !syncRes.offline,
            frequencyLabel: freqLabel,
            latencyMs: sample.uiUpdatedAtMs - sample.scanStartedAtMs,
          });

          // Voice announcement STRICTLY AFTER server confirmation — V7 exact format & pronunciation!
          if (res.participantName) {
            const speechParts = buildRfidSuccessSpeechParts({
              namaLengkap: res.participantName,
              generusId: res.participantId,
              pronunciationAlias: res.participantAlias,
              jenisKelamin: res.participantGender,
              dictionary: pronunciationDict,
            });
            announceVoice({
              dedupKey: `rfid-ok::${res.participantId || norm.normalized}::${event.id}`,
              kind: "SUCCESS",
              spokenName: resolveSpokenName({
                namaLengkap: res.participantName,
                pronunciationAlias: res.participantAlias,
              }),
              jenisKelamin: res.participantGender,
              speechParts,
              customText: speechParts.join(" "),
              cooldownMs: 4500,
            });
          }
          toast.success(`Alhamdulillah, ${res.participantName} berhasil presensi via RFID.`);
          // Incremental local UI refresh — NO redundant full SYNC_STATE upload!
          if (onLocalRefresh) { onLocalRefresh(); } else { onRefresh(); }
          return;
        }

        // Non-success outcomes
        sample.uiUpdatedAtMs = Date.now();
        if (res.resultStatus === "DUPLICATE_REJECTED") {
          sample.outcome = "DUPLICATE";
          rfidMetricsCollector.commitSample(sample);
          setMetricsSnapshot(rfidMetricsCollector.getSnapshot());
          setScannerState("DUPLICATE");
          setBanner({
            status: "DUPLICATE",
            headline: "SUDAH MELAKUKAN PRESENSI",
            participantName: res.participantName,
            message: res.message,
            timeText: res.existingTransaction?.waktuTap || formatNowClock(),
            frequencyLabel: freqLabel,
            latencyMs: sample.uiUpdatedAtMs - sample.scanStartedAtMs,
          });
          announceVoice({
            dedupKey: `rfid-dup::${res.participantId || norm.normalized}::${event.id}`,
            kind: "ALREADY_PRESENT",
            spokenName: res.participantName ? resolveSpokenName({ namaLengkap: res.participantName }) : undefined,
            jenisKelamin: res.participantGender,
            cooldownMs: 4500,
          });
          toast.warning(res.message);
        } else if (res.resultStatus === "UNREGISTERED_CARD") {
          sample.outcome = "UNKNOWN_CARD";
          rfidMetricsCollector.commitSample(sample);
          setMetricsSnapshot(rfidMetricsCollector.getSnapshot());
          setScannerState("UNKNOWN_CARD");
          setBanner({
            status: "UNKNOWN_CARD",
            headline: "KARTU BELUM TERDAFTAR",
            message: `UID ${norm.normalized} belum tertaut ke data Generus.`,
            timeText: formatNowClock(),
            unregisteredUid: res.unregisteredUid || norm.normalized,
            frequencyLabel: freqLabel,
          });
          toast.error("Kartu belum terdaftar.");
        } else {
          sample.outcome = "ERROR";
          rfidMetricsCollector.commitSample(sample);
          setMetricsSnapshot(rfidMetricsCollector.getSnapshot());
          setScannerState("ERROR");
          setBanner({
            status: "ERROR",
            headline: res.resultStatus === "INACTIVE_CARD" ? "KARTU TIDAK AKTIF" : "PRESENSI BELUM TERSIMPAN",
            message: res.message,
            timeText: formatNowClock(),
            frequencyLabel: freqLabel,
          });
          toast.error(res.message);
        }
        if (onLocalRefresh) { onLocalRefresh(); } else { onRefresh(); }
      } finally {
        inFlightKeysRef.current.delete(flightKey);
        setInFlightCount(inFlightKeysRef.current.size);
        setScannerState((prev) =>
          scannerPaused ? "PAUSED" : inFlightKeysRef.current.size > 0 ? "SAVING" : prev === "VALIDATING" || prev === "SAVING" ? "READY" : prev,
        );
      }
    },
    [
      actor,
      announceVoice,
      event,
      isOffline,
      onLocalRefresh,
      onRefresh,
      scannerPaused,
      selectedDeviceId,
      serverCards,
    ],
  );

  // Unified shared reader hook for Attendance Terminal (Web NFC Android)
  const attendanceReader = useRfidCardReader({
    context: "ATTENDANCE",
    eventId: event?.id,
    onCardRead: (ev) => {
      if (scannerPaused) return;
      void processNormalizedTap(ev.normalizedUid, {
        deviceId: ev.readerType === "WEB_NFC" ? WEB_NFC_DEVICE_ID : selectedDeviceId,
        frequencyHint: ev.cardFrequency,
        readerType: ev.readerType,
      });
    },
    onError: (msg) => {
      toast.error(msg);
      setBanner({
        status: "ERROR",
        headline: "PEMBACAAN NFC GAGAL",
        message: msg,
        timeText: formatNowClock(),
      });
    },
  });

  // Unified shared reader hook for Registrasi Kartu modal
  const registerReader = useRfidCardReader({
    context: "REGISTRATION",
    stopAfterRead: true,
    onCardRead: async (ev) => {
      setCardUidToRegister(ev.normalizedUid);
      setCardFreqToRegister(ev.cardFrequency);
      setCardReaderType(ev.readerType);
      recordRfidDiagnostic({
        stage: "UID_ALREADY_REGISTERED_CHECK",
        context: "REGISTRATION",
        readerType: ev.readerType,
      });
      const chk = await checkRfidUidOnServer(ev.normalizedUid, selectedParticipantId || undefined);
      setUidCheckStatus(chk.message || chk.status);
      if (chk.ok && (chk.status === "AVAILABLE" || chk.status === "INACTIVE")) {
        recordRfidDiagnostic({
          stage: "UID_READY_TO_SAVE",
          context: "REGISTRATION",
          readerType: ev.readerType,
          cardFrequency: ev.cardFrequency,
        });
      }
      toast.success(`Kartu terbaca: ${ev.normalizedUid}`);
    },
    onError: (msg) => {
      setUidCheckStatus(msg);
      toast.error(msg);
    },
  });

  // Unified shared reader hook for Ganti Kartu modal
  const replaceReader = useRfidCardReader({
    context: "REPLACE",
    stopAfterRead: true,
    onCardRead: (ev) => {
      setReplacementUid(ev.normalizedUid);
      toast.success(`Kartu baru terbaca: ${ev.normalizedUid}`);
    },
    onError: (msg) => {
      toast.error(msg);
    },
  });

  const nfcActive = attendanceReader.nfcActive;
  const nfcCapability = attendanceReader.capability;

  useEffect(() => {
    if (cardDialogOpen || replaceDialogOpen) {
      attendanceReader.stopNfc();
    }
    if (!cardDialogOpen) {
      registerReader.stopAll();
    }
    if (!replaceDialogOpen) {
      replaceReader.stopAll();
    }
  }, [cardDialogOpen, replaceDialogOpen]);

  // Single deduplicated Supabase Realtime subscription for IoT gateway scans
  useEffect(() => {
    if (!event) return;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    try {
      channel = supabase
        .channel(`rfid-terminal-${event.id}`)
        .on("broadcast", { event: "scan" }, ({ payload }) => {
          const p = payload as {
            uid?: string;
            deviceId?: string;
            eventId?: string | null;
            cardFrequency?: CardFrequencyBand;
            validatedByServer?: boolean;
          };
          if (!p?.uid || !p.validatedByServer) return;
          if (p.eventId && p.eventId !== event.id) return;
          if (cardDialogOpen || replaceDialogOpen || scannerPaused) return;
          void processNormalizedTap(p.uid, {
            deviceId: p.deviceId || selectedDeviceId,
            frequencyHint: p.cardFrequency,
            readerType: "IOT_GATEWAY",
          });
        })
        .subscribe();
    } catch {
      // Realtime optional offline
    }
    return () => {
      if (channel) {
        supabase.removeChannel(channel).catch(() => undefined);
      }
    };
  }, [cardDialogOpen, event, processNormalizedTap, replaceDialogOpen, scannerPaused, selectedDeviceId]);

  const handleToggleWebNfc = async () => {
    attendanceVoiceQueue.unlock();
    if (scannerPaused) setScannerPaused(false);
    const started = await attendanceReader.startNfc();
    if (started) {
      setScannerState("READY");
      toast.info("NFC aktif — tempelkan kartu 13.56 MHz ke bagian belakang HP.");
    }
  };

  const handleTogglePause = () => {
    setScannerPaused((prev) => {
      const next = !prev;
      setScannerState(next ? "PAUSED" : "READY");
      toast.info(next ? "Scanner dijeda sementara." : "Scanner dilanjutkan — siap membaca kartu.");
      return next;
    });
  };

  const handleManualRfidSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!event || !uidInput.trim() || scannerPaused) return;
    attendanceVoiceQueue.unlock();
    const raw = uidInput.trim();
    setUidInput("");
    // Non-blocking! Input stays ready immediately for the next USB HID scan!
    void processNormalizedTap(raw, {
      deviceId: selectedDeviceId,
      readerType: "USB_HID",
    });
    usbInputRef.current?.focus();
  };

  const handleRegisterCard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingCard) return;
    const norm = normalizeRfidUid(cardUidToRegister, {
      frequencyHint: cardFreqToRegister,
      readerType: cardReaderType,
    });
    if (!norm.ok) {
      toast.error(norm.error || "UID kartu tidak valid.");
      return;
    }

    setIsSavingCard(true);
    try {
      if (!isOffline) {
        const srv = await registerRfidCardOnServer({
          generusId: selectedParticipantId,
          cardUid: norm.normalized,
          cardFrequency: norm.cardFrequency,
          readerType: cardReaderType,
          notes: cardNotes,
        });
        if (!srv.ok) {
          toast.error(srv.error || "Gagal menyimpan kartu RFID/NFC ke database.");
          return;
        }
      }

      const localRes = registerRfidCard(actor, {
        cardUid: norm.normalized,
        generusId: selectedParticipantId,
        notes: cardNotes,
        cardFrequency: norm.cardFrequency,
        readerType: cardReaderType,
      });
      if (!localRes.ok && isOffline) {
        toast.error(localRes.error || "Gagal menautkan kartu RFID.");
        return;
      }

      toast.success("Kartu RFID/NFC berhasil didaftarkan & tersinkron ke database.");
      setCardDialogOpen(false);
      setCardUidToRegister("");
      setSelectedParticipantId("");
      setCardNotes("");
      setUidCheckStatus(null);
      await refreshServerCards();
      if (onLocalRefresh) { onLocalRefresh(); } else { onRefresh(); }
    } finally {
      setIsSavingCard(false);
    }
  };

  const handleReplaceCardSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!oldCardToReplace || isReplacing) return;
    const norm = normalizeRfidUid(replacementUid);
    if (!norm.ok) {
      toast.error(norm.error || "UID kartu baru tidak valid.");
      return;
    }
    setIsReplacing(true);
    try {
      if (!isOffline) {
        const srv = await replaceRfidCardOnServer({
          generusId: oldCardToReplace.generusId,
          oldCardId: oldCardToReplace.id,
          newCardUid: norm.normalized,
          markOldAsLost: markAsLost,
          cardFrequency: norm.cardFrequency,
          reason: markAsLost ? "Kartu lama hilang" : "Penggantian kartu",
        });
        if (!srv.ok) {
          toast.error(srv.error || "Gagal mengganti kartu di server.");
          return;
        }
      }
      replaceRfidCard(actor, {
        oldCardId: oldCardToReplace.id,
        newCardUid: norm.normalized,
        markOldAsLost: markAsLost,
        reason: markAsLost ? "Kartu lama hilang" : "Penggantian kartu",
      });
      toast.success("Kartu berhasil diganti & kartu lama dinonaktifkan.");
      setReplaceDialogOpen(false);
      setReplacementUid("");
      await refreshServerCards();
      if (onLocalRefresh) { onLocalRefresh(); } else { onRefresh(); }
    } finally {
      setIsReplacing(false);
    }
  };

  const handleRevoke = async (card: RfidCardRecord) => {
    if (!isOffline) {
      const srv = await revokeRfidCardOnServer({
        generusId: card.generusId,
        cardId: card.id,
        status: "LOST",
        reason: "Dilaporkan hilang",
      });
      if (!srv.ok) {
        toast.error(srv.error || "Gagal menonaktifkan kartu di server.");
        return;
      }
    }
    revokeRfidCard(actor, card.id, "LOST", "Dilaporkan hilang");
    toast.success("Kartu ditandai HILANG & dinonaktifkan.");
    await refreshServerCards();
    if (onLocalRefresh) { onLocalRefresh(); } else { onRefresh(); }
  };

  const handleSaveDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingDevice) return;
    const cakupan: EventScope =
      actor.roleLevel === "ADMIN_DESA"
        ? "DESA"
        : actor.roleLevel === "ADMIN_KELOMPOK"
          ? "KELOMPOK"
          : "DAERAH";
    setIsSavingDevice(true);
    try {
      let persistedId: string | undefined;
      if (!isOffline) {
        const srv = await saveDeviceOnServer({
          deviceCode: devCode,
          namaPerangkat: devName,
          jenisPerangkat: devKind,
          lokasi: devLocation,
          cakupan,
          isActive: true,
        });
        if (!srv.ok) {
          toast.error(srv.error || "Gagal menyimpan perangkat ke database.");
          return;
        }
        persistedId = srv.device?.id;
      }

      const res = saveAttendanceDevice(actor, {
        id: persistedId,
        deviceCode: devCode,
        namaPerangkat: devName,
        jenisPerangkat: devKind,
        lokasi: devLocation,
        cakupan,
        desaName: actor.desaName,
        kelompokName: actor.kelompokName,
        isActive: true,
      });
      if (!res.ok) {
        toast.error(res.error || "Gagal menyimpan perangkat.");
        return;
      }
      toast.success("Perangkat pembaca RFID/NFC berhasil disimpan & tersinkron ke database.");
      setDeviceDialogOpen(false);
      setDevCode("");
      setDevName("");
      setDevLocation("");
      if (onLocalRefresh) { onLocalRefresh(); } else { onRefresh(); }
    } finally {
      setIsSavingDevice(false);
    }
  };

  const allParticipants = getEnrichedParticipantsPool();
  const scopedParticipants = allParticipants.filter(
    (j) =>
      !j.isDeleted &&
      !j.isMerged &&
      (j.statusJamaah === "Aktif" || !j.statusJamaah) &&
      canActorAccessKelompok(actor, j.namaKelompok),
  );
  const participantMap = new Map(allParticipants.map((j) => [j.id, j]));
  const activeDevice = devices.find((d) => d.id === selectedDeviceId);

  const recentTotalPages = Math.max(1, Math.ceil(filteredRecent.length / PAGE_SIZE));
  const recentSlice = filteredRecent.slice((recentPage - 1) * PAGE_SIZE, recentPage * PAGE_SIZE);
  const absentTotalPages = Math.max(1, Math.ceil(filteredAbsent.length / PAGE_SIZE));
  const absentSlice = filteredAbsent.slice((absentPage - 1) * PAGE_SIZE, absentPage * PAGE_SIZE);

  const statusBadgeText = scannerPaused
    ? "JEDA"
    : inFlightCount > 0
      ? `MEMPROSES (${inFlightCount})`
      : scannerState === "SUCCESS" || scannerState === "READY"
        ? "SIAP"
        : scannerState;

  return (
    <div className="space-y-4">
      {/* A. HEADER OPERASIONAL DASHBOARD */}
      <Card className="rounded-2xl border-slate-200 bg-white">
        <CardContent className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge className="bg-indigo-600 text-white text-[10px] font-black tracking-wide">
                PRESENSI RFID
              </Badge>
              <Badge
                className={`text-[10px] font-bold ${
                  scannerPaused
                    ? "bg-amber-100 text-amber-800"
                    : "bg-emerald-100 text-emerald-800"
                }`}
              >
                Status Scanner: {statusBadgeText}
              </Badge>
              <Badge
                variant="outline"
                className={`text-[10px] font-bold gap-1 ${
                  isOffline
                    ? "border-rose-300 text-rose-700"
                    : "border-emerald-300 text-emerald-700"
                }`}
              >
                {isOffline ? <WifiOff className="h-3 w-3" /> : <Wifi className="h-3 w-3" />}
                {isOffline ? "OFFLINE" : "TERHUBUNG"}
              </Badge>
            </div>
            <h3 className="text-base sm:text-lg font-black text-slate-900">
              {event ? event.namaKegiatan : "Belum ada kegiatan dipilih"}
            </h3>
            {event && (
              <p className="text-[11px] text-slate-500 font-medium">
                {event.kelompokName || event.desaName || event.cakupan}
                {event.desaName && event.kelompokName ? ` — ${event.desaName}` : ""} •{" "}
                {event.tanggal} ({event.waktuMulai || "-"}–{event.waktuSelesai || "-"}) •
                Perangkat:{" "}
                <strong className="text-slate-700">
                  {nfcActive
                    ? "NFC HP Android"
                    : activeDevice?.namaPerangkat || "Reader USB/IoT"}
                </strong>
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleTogglePause}
              disabled={!event}
              className="h-9 rounded-xl text-xs font-bold gap-1.5"
            >
              {scannerPaused ? (
                <>
                  <Play className="h-3.5 w-3.5 text-emerald-600" /> Lanjutkan
                </>
              ) : (
                <>
                  <Pause className="h-3.5 w-3.5 text-amber-600" /> Jeda Scanner
                </>
              )}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void refreshServerCards()}
              className="h-9 rounded-xl text-xs font-bold gap-1.5"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Refresh Kartu
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* B. 4 KARTU KPI UTAMA (Berbasis Peserta Sasaran Unik) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card className="rounded-2xl border-slate-200 bg-white">
          <CardContent className="p-3.5">
            <div className="flex items-center justify-between text-[11px] font-bold text-slate-500">
              <span>TOTAL GENERUS</span>
              <Users className="h-4 w-4 text-slate-400" />
            </div>
            <div className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
              {eventStats.totalTarget}
            </div>
          </CardContent>
        </Card>
        <Card className="rounded-2xl border-emerald-200 bg-emerald-50/50">
          <CardContent className="p-3.5">
            <div className="flex items-center justify-between text-[11px] font-bold text-emerald-700">
              <span>SUDAH HADIR</span>
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            </div>
            <div className="text-2xl font-black text-emerald-800 mt-1 tabular-nums">
              {eventStats.sudahHadir}
            </div>
          </CardContent>
        </Card>
        <Card className="rounded-2xl border-amber-200 bg-amber-50/50">
          <CardContent className="p-3.5">
            <div className="flex items-center justify-between text-[11px] font-bold text-amber-700">
              <span>BELUM HADIR</span>
              <Clock className="h-4 w-4 text-amber-600" />
            </div>
            <div className="text-2xl font-black text-amber-800 mt-1 tabular-nums">
              {eventStats.belumHadir}
            </div>
          </CardContent>
        </Card>
        <Card className="rounded-2xl border-indigo-200 bg-indigo-50/50">
          <CardContent className="p-3.5">
            <div className="flex items-center justify-between text-[11px] font-bold text-indigo-700">
              <span>KEHADIRAN</span>
              <Gauge className="h-4 w-4 text-indigo-600" />
            </div>
            <div className="text-2xl font-black text-indigo-800 mt-1 tabular-nums">
              {eventStats.persen}%
            </div>
          </CardContent>
        </Card>
      </div>

      {/* C. PANEL SCANNER UTAMA & BANNER KONFIRMASI BESAR */}
      <Card className="rounded-2xl border-indigo-200 bg-gradient-to-br from-indigo-50/40 via-white to-emerald-50/30">
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-sm font-black text-slate-800 flex items-center gap-2">
              <CreditCard className="h-4 w-4 text-indigo-600" />
              {scannerPaused ? "SCANNER DIJEDA" : "SIAP MEMBACA KARTU RFID / NFC"}
              {inFlightCount > 0 && (
                <Badge className="bg-indigo-100 text-indigo-800 text-[10px] gap-1">
                  <Loader2 className="h-3 w-3 animate-spin" /> Menyimpan {inFlightCount}
                </Badge>
              )}
            </CardTitle>

            {/* Kontrol Suara (Konsisten dengan Scan Wajah) */}
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              {voiceQueueLen > 0 && (
                <Badge className="bg-emerald-100 text-emerald-800 text-[10px] font-mono">
                  Antrean Suara: {voiceQueueLen}
                </Badge>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  const parts = buildRfidSuccessSpeechParts({
                    namaLengkap: "Ahmad Fulan",
                    jenisKelamin: "Laki-laki",
                    dictionary: pronunciationDict,
                  });
                  attendanceVoiceQueue.unlock();
                  attendanceVoiceQueue.clear();
                  attendanceVoiceQueue.setEnabled(true);
                  attendanceVoiceQueue.setVolume(audioVolume);
                  attendanceVoiceQueue.setVoiceProfile(activeVoiceProfile);
                  attendanceVoiceQueue.setRateOverride(audioRate);
                  attendanceVoiceQueue.setPreferredVoiceName(preferredVoiceName);
                  attendanceVoiceQueue.enqueue({
                    dedupKey: `rfid-test-${Date.now()}`,
                    kind: "SUCCESS",
                    speechParts: parts,
                    customText: parts.join(" "),
                    voiceProfile: activeVoiceProfile,
                    rateOverride: audioRate,
                    preferredVoiceName: preferredVoiceName || undefined,
                    cooldownMs: 0,
                    playToneCue: true,
                  });
                }}
                className="h-7 px-2 text-[10px] font-bold bg-white"
              >
                Tes Suara
              </Button>
              {actor.roleLevel === "SUPERADMIN" && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setAudioSettingsOpen(true)}
                  className="h-7 px-2 text-[10px] font-bold bg-white gap-1"
                >
                  <Settings className="h-3 w-3" /> Audio
                </Button>
              )}
              <input
                type="range"
                min={0}
                max={1}
                step={0.1}
                value={audioVolume}
                aria-label="Volume suara"
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setAudioVolume(v);
                  attendanceVoiceQueue.setVolume(v);
                }}
                className="w-16 accent-emerald-600"
              />
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  const next = !audioEnabled;
                  setAudioEnabled(next);
                  attendanceVoiceQueue.setEnabled(next);
                  if (next) attendanceVoiceQueue.unlock();
                }}
                aria-label={audioEnabled ? "Matikan suara" : "Aktifkan suara"}
                className="h-7 w-7 p-0"
              >
                {audioEnabled ? (
                  <Volume2 className="h-4 w-4 text-emerald-600" />
                ) : (
                  <VolumeX className="h-4 w-4 text-slate-400" />
                )}
              </Button>
            </div>
          </div>
          <p className="text-[11px] text-slate-500">
            Suara RFID: <strong>{activeVoiceConfig.label}</strong> (Web Speech gratis •{" "}
            {audioPrefs.preferredVoiceName || "Pilihan otomatis terbaik"}) • Scan berikutnya tetap
            siap tanpa menunggu suara selesai.
          </p>
        </CardHeader>

        <CardContent className="space-y-3">
          {!event ? (
            <div className="text-xs text-slate-500">
              Pilih kegiatan yang mengaktifkan metode RFID terlebih dahulu.
            </div>
          ) : !event.enabledMethods.includes("RFID") ? (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800 flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              Metode RFID tidak aktif pada kegiatan <strong>{event.namaKegiatan}</strong>.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  onClick={() => void handleToggleWebNfc()}
                  className={`min-h-[44px] px-4 rounded-xl text-xs font-black gap-1.5 ${
                    nfcActive
                      ? "bg-rose-600 hover:bg-rose-700 text-white"
                      : "bg-emerald-600 hover:bg-emerald-700 text-white"
                  }`}
                >
                  {nfcActive ? (
                    <>
                      <Square className="h-3.5 w-3.5" /> Hentikan NFC HP
                    </>
                  ) : (
                    <>
                      <Smartphone className="h-4 w-4" /> Scan NFC HP (13.56 MHz)
                    </>
                  )}
                </Button>
                <span className="text-[11px] text-slate-600">
                  {nfcActive
                    ? "Tempelkan kartu NFC ke bagian belakang HP secara berurutan..."
                    : nfcCapability.supported
                      ? "Siap baca kartu 13.56 MHz langsung dari HP Android."
                      : nfcCapability.reason}
                </span>
              </div>

              <form
                onSubmit={handleManualRfidSubmit}
                className="grid grid-cols-1 sm:grid-cols-3 gap-2"
              >
                <select
                  value={selectedDeviceId}
                  onChange={(e) => setSelectedDeviceId(e.target.value)}
                  className="h-10 rounded-xl border border-slate-200 px-3 text-xs bg-white font-semibold"
                >
                  {devices
                    .filter(
                      (d) =>
                        (d.jenisPerangkat.startsWith("RFID") || d.jenisPerangkat === "WEB_NFC") &&
                        d.isActive,
                    )
                    .map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.namaPerangkat} ({d.deviceCode})
                      </option>
                    ))}
                </select>
                <Input
                  ref={usbInputRef}
                  value={uidInput}
                  onChange={(e) => setUidInput(e.target.value)}
                  disabled={scannerPaused}
                  placeholder="Tap USB Reader (125 kHz / 13.56 MHz) atau isi UID..."
                  className="h-10 rounded-xl text-xs bg-white font-mono"
                />
                <Button
                  type="submit"
                  disabled={scannerPaused || !uidInput.trim()}
                  className="h-10 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white"
                >
                  Validasi &amp; Catat Scan
                </Button>
              </form>
            </>
          )}

          {/* Banner Hasil Scan Besar (Konsisten dengan Scan Wajah) */}
          {banner && (
            <div
              role="status"
              aria-live="polite"
              className={`rounded-2xl p-4 border-2 transition-colors ${
                banner.status === "SUCCESS"
                  ? "bg-emerald-950 text-white border-emerald-400"
                  : banner.status === "DUPLICATE"
                    ? "bg-amber-950 text-amber-50 border-amber-400"
                    : "bg-rose-950 text-rose-50 border-rose-400"
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-black tracking-wide">
                    {banner.status === "SUCCESS" ? (
                      <CheckCircle2 className="h-5 w-5 text-emerald-300" />
                    ) : banner.status === "DUPLICATE" ? (
                      <AlertTriangle className="h-5 w-5 text-amber-300" />
                    ) : (
                      <XCircle className="h-5 w-5 text-rose-300" />
                    )}
                    <span>{banner.headline}</span>
                    {banner.attendanceStatus && (
                      <Badge className="bg-emerald-500/30 text-emerald-100 border border-emerald-300/40 text-[10px]">
                        {banner.attendanceStatus}
                      </Badge>
                    )}
                    {banner.status === "SUCCESS" && (
                      <Badge className="bg-white/15 text-white text-[10px]">
                        {banner.syncedToCloud ? "Tersimpan Cloud" : "Antrean Offline"}
                      </Badge>
                    )}
                  </div>
                  {banner.participantName && (
                    <div className="text-xl sm:text-2xl font-black tracking-tight">
                      {banner.participantName}
                    </div>
                  )}
                  <div className="text-xs opacity-90 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span>{banner.message}</span>
                    {banner.participantGroup && <span>• {banner.participantGroup}</span>}
                    <span className="font-mono font-bold">• {banner.timeText}</span>
                    {banner.frequencyLabel && (
                      <span className="font-mono opacity-80">• {banner.frequencyLabel}</span>
                    )}
                    {typeof banner.latencyMs === "number" && (
                      <span className="font-mono opacity-80">• {banner.latencyMs} ms</span>
                    )}
                  </div>
                </div>
                {banner.unregisteredUid && actor.permissions.canManageRfidCards && (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-8 text-xs font-bold"
                    onClick={() => {
                      const norm = normalizeRfidUid(banner.unregisteredUid);
                      setCardUidToRegister(norm.normalized || banner.unregisteredUid || "");
                      setCardFreqToRegister(norm.cardFrequency);
                      setCardDialogOpen(true);
                    }}
                  >
                    <Link2 className="h-3.5 w-3.5 mr-1" /> Daftarkan Kartu Ini
                  </Button>
                )}
              </div>
            </div>
          )}

          {/* Ringkasan Telemetri Performa (Zero PII) */}
          {metricsSnapshot.sampleCount > 0 && (
            <div className="flex flex-wrap items-center gap-3 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-[10px] font-mono text-slate-600">
              <span>Sampel: {metricsSnapshot.sampleCount}</span>
              <span>
                Server p50/p95: {metricsSnapshot.serverSave.p50 ?? "-"} /{" "}
                {metricsSnapshot.serverSave.p95 ?? "-"} ms
              </span>
              <span>
                UI p50/p95: {metricsSnapshot.detectToUi.p50 ?? "-"} /{" "}
                {metricsSnapshot.detectToUi.p95 ?? "-"} ms
              </span>
              <span>
                Jeda scan p50: {metricsSnapshot.interScanGap.p50 ?? "-"} ms
              </span>
            </div>
          )}
        </CardContent>
      </Card>

      {/* D-F. PANEL OPERASIONAL: PRESENSI TERBARU / BELUM HADIR / SCAN BERMASALAH */}
      <Card className="rounded-2xl border-slate-200 bg-white">
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={dashTab === "recent" ? "default" : "outline"}
                onClick={() => setDashTab("recent")}
                className="h-8 rounded-xl text-xs font-bold"
              >
                Presensi Terbaru ({eventStats.eventTxs.length})
              </Button>
              <Button
                type="button"
                size="sm"
                variant={dashTab === "absent" ? "default" : "outline"}
                onClick={() => setDashTab("absent")}
                className="h-8 rounded-xl text-xs font-bold"
              >
                Belum Hadir ({eventStats.belumHadir})
              </Button>
              <Button
                type="button"
                size="sm"
                variant={dashTab === "issues" ? "default" : "outline"}
                onClick={() => setDashTab("issues")}
                className="h-8 rounded-xl text-xs font-bold"
              >
                Scan Bermasalah ({cardIssueLogs.length + systemIssueLogs.length})
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-3 text-xs">
          {dashTab === "recent" && (
            <>
              <div className="flex flex-wrap gap-2">
                <div className="relative flex-1 min-w-[180px]">
                  <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                  <Input
                    value={recentSearch}
                    onChange={(e) => {
                      setRecentSearch(e.target.value);
                      setRecentPage(1);
                    }}
                    placeholder="Cari nama atau kelompok..."
                    className="pl-8 h-8 text-xs rounded-xl"
                  />
                </div>
                <select
                  value={recentStatusFilter}
                  onChange={(e) => {
                    setRecentStatusFilter(e.target.value);
                    setRecentPage(1);
                  }}
                  className="h-8 rounded-xl border border-slate-200 px-2.5 text-xs bg-white font-semibold"
                >
                  <option value="ALL">Semua Status</option>
                  <option value="HADIR">Hadir</option>
                  <option value="TERLAMBAT">Terlambat</option>
                  <option value="IZIN">Izin</option>
                  <option value="SAKIT">Sakit</option>
                </select>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-[10px] font-black text-slate-500 uppercase">
                      <th className="py-2 pr-2">#</th>
                      <th className="py-2 pr-2">Nama Generus</th>
                      <th className="py-2 pr-2">Kelompok</th>
                      <th className="py-2 pr-2">Waktu</th>
                      <th className="py-2 pr-2">Metode</th>
                      <th className="py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recentSlice.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-slate-400">
                          Belum ada data presensi untuk kegiatan ini.
                        </td>
                      </tr>
                    ) : (
                      recentSlice.map((tx, idx) => (
                        <tr key={tx.id} className="border-b border-slate-100">
                          <td className="py-2 pr-2 font-mono text-slate-400">
                            {(recentPage - 1) * PAGE_SIZE + idx + 1}
                          </td>
                          <td className="py-2 pr-2 font-bold text-slate-800">{tx.participantName}</td>
                          <td className="py-2 pr-2 text-slate-600">{tx.namaKelompokAtTime}</td>
                          <td className="py-2 pr-2 font-mono text-slate-600">{tx.waktuTap || "-"}</td>
                          <td className="py-2 pr-2">
                            <Badge variant="outline" className="text-[9px] font-mono">
                              {tx.attendanceMethod}
                            </Badge>
                          </td>
                          <td className="py-2">
                            <Badge
                              className={`text-[9px] ${
                                tx.statusKehadiran === "HADIR"
                                  ? "bg-emerald-100 text-emerald-800"
                                  : tx.statusKehadiran === "TERLAMBAT"
                                    ? "bg-amber-100 text-amber-800"
                                    : "bg-slate-100 text-slate-700"
                              }`}
                            >
                              {tx.statusKehadiran}
                            </Badge>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              {recentTotalPages > 1 && (
                <div className="flex items-center justify-between pt-1 text-[11px]">
                  <span className="text-slate-500">
                    Hal {recentPage} / {recentTotalPages}
                  </span>
                  <div className="flex gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={recentPage <= 1}
                      onClick={() => setRecentPage((p) => p - 1)}
                      className="h-7 text-[11px]"
                    >
                      Sebelumnya
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={recentPage >= recentTotalPages}
                      onClick={() => setRecentPage((p) => p + 1)}
                      className="h-7 text-[11px]"
                    >
                      Berikutnya
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}

          {dashTab === "absent" && (
            <>
              <div className="relative max-w-sm">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                <Input
                  value={absentSearch}
                  onChange={(e) => {
                    setAbsentSearch(e.target.value);
                    setAbsentPage(1);
                  }}
                  placeholder="Cari peserta belum hadir..."
                  className="pl-8 h-8 text-xs rounded-xl"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {absentSlice.length === 0 ? (
                  <div className="col-span-full py-6 text-center text-slate-400">
                    Semua peserta sasaran sudah tercatat atau tidak ditemukan.
                  </div>
                ) : (
                  absentSlice.map((p) => (
                    <div
                      key={p.id}
                      className="border border-slate-200 rounded-xl p-2.5 flex items-center justify-between gap-2 bg-slate-50/50"
                    >
                      <div>
                        <div className="font-bold text-slate-800">{p.namaLengkap}</div>
                        <div className="text-[10px] text-slate-500">{p.namaKelompok}</div>
                      </div>
                      <Badge variant="outline" className="text-[9px] text-amber-700 border-amber-300">
                        Belum Hadir
                      </Badge>
                    </div>
                  ))
                )}
              </div>
              {absentTotalPages > 1 && (
                <div className="flex items-center justify-between pt-1 text-[11px]">
                  <span className="text-slate-500">
                    Hal {absentPage} / {absentTotalPages}
                  </span>
                  <div className="flex gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={absentPage <= 1}
                      onClick={() => setAbsentPage((p) => p - 1)}
                      className="h-7 text-[11px]"
                    >
                      Sebelumnya
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={absentPage >= absentTotalPages}
                      onClick={() => setAbsentPage((p) => p + 1)}
                      className="h-7 text-[11px]"
                    >
                      Berikutnya
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}

          {dashTab === "issues" && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="border border-amber-200 bg-amber-50/40 rounded-xl p-3 space-y-1.5">
                <div className="font-black text-amber-900 text-[11px]">
                  Kesalahan Kartu ({cardIssueLogs.length})
                </div>
                {cardIssueLogs.length === 0 ? (
                  <p className="text-slate-400 text-[11px]">Tidak ada kartu bermasalah.</p>
                ) : (
                  cardIssueLogs.slice(0, 12).map((l) => (
                    <div key={l.id} className="text-[11px] border-b border-amber-100 pb-1 flex justify-between gap-2">
                      <span>
                        <strong className="font-mono">{l.cardUid}</strong> — {l.message}
                      </span>
                      <Badge variant="outline" className="text-[9px] shrink-0">
                        {l.result}
                      </Badge>
                    </div>
                  ))
                )}
              </div>
              <div className="border border-rose-200 bg-rose-50/40 rounded-xl p-3 space-y-1.5">
                <div className="font-black text-rose-900 text-[11px]">
                  Kesalahan Sistem / Izin / Sesi ({systemIssueLogs.length})
                </div>
                {systemIssueLogs.length === 0 ? (
                  <p className="text-slate-400 text-[11px]">Tidak ada error sistem.</p>
                ) : (
                  systemIssueLogs.slice(0, 12).map((l) => (
                    <div key={l.id} className="text-[11px] border-b border-rose-100 pb-1 flex justify-between gap-2">
                      <span>{l.message}</span>
                      <Badge variant="outline" className="text-[9px] shrink-0">
                        {l.result}
                      </Badge>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Manajemen Kartu RFID/NFC & Perangkat Pembaca */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="rounded-2xl border-slate-200">
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <CardTitle className="text-xs font-black text-slate-800">
              Manajemen Kartu RFID/NFC Peserta ({cards.length})
            </CardTitle>
            {actor.permissions.canManageRfidCards && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-[11px] gap-1"
                onClick={() => {
                  setCardUidToRegister("");
                  setUidCheckStatus(null);
                  setCardDialogOpen(true);
                }}
              >
                <Plus className="h-3 w-3" /> Registrasi Kartu
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-2 max-h-72 overflow-y-auto text-xs">
            {cards.map((c) => {
              const participant = participantMap.get(c.generusId);
              if (participant && !canActorAccessKelompok(actor, participant.namaKelompok)) {
                return null;
              }
              return (
                <div
                  key={c.id}
                  className="border rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-2 bg-white"
                >
                  <div>
                    <div className="font-bold text-slate-800">
                      {participant?.namaLengkap || c.generusId}
                    </div>
                    <div className="text-[10px] text-slate-500 font-mono flex flex-wrap items-center gap-1.5">
                      <span>UID: {c.uidNormalized || c.cardUid}</span>
                      <span>• {participant?.namaKelompok || "-"}</span>
                      {c.cardFrequency && c.cardFrequency !== "UNKNOWN" && (
                        <Badge variant="outline" className="text-[9px] px-1.5 py-0">
                          {formatCardFrequencyLabel(c.cardFrequency)}
                        </Badge>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Badge
                      className={`text-[9px] ${
                        c.status === "ACTIVE"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-slate-200 text-slate-700"
                      }`}
                    >
                      {c.status}
                    </Badge>
                    {c.status === "ACTIVE" && actor.permissions.canManageRfidCards && (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-6 px-2 text-[10px]"
                          onClick={() => {
                            setOldCardToReplace(c);
                            setReplaceDialogOpen(true);
                          }}
                        >
                          <RefreshCw className="h-2.5 w-2.5 mr-1" /> Ganti
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-6 px-2 text-[10px] text-rose-700 border-rose-200"
                          onClick={() => void handleRevoke(c)}
                        >
                          Hilang
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>

        <Card className="rounded-2xl border-slate-200">
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <CardTitle className="text-xs font-black text-slate-800 flex items-center gap-1.5">
              <Cpu className="h-3.5 w-3.5 text-slate-600" />
              Perangkat Integrasi Presensi ({devices.length})
            </CardTitle>
            {actor.permissions.canManageDevices && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-[11px] gap-1"
                onClick={() => setDeviceDialogOpen(true)}
              >
                <Plus className="h-3 w-3" /> Tambah Perangkat
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-2 max-h-72 overflow-y-auto text-xs">
            {devices.map((d) => (
              <div
                key={d.id}
                className="border rounded-xl p-2.5 flex items-center justify-between gap-2 bg-white"
              >
                <div>
                  <div className="font-bold text-slate-800">{d.namaPerangkat}</div>
                  <div className="text-[10px] text-slate-500">
                    <span className="font-mono">{d.deviceCode}</span> • {d.jenisPerangkat} •{" "}
                    {d.lokasi}
                  </div>
                </div>
                <Badge
                  variant="outline"
                  className="text-[9px] gap-1 text-emerald-700 border-emerald-200"
                >
                  <Wifi className="h-2.5 w-2.5" /> {d.connectivityStatus}
                </Badge>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      {/* Register RFID/NFC Card Modal */}
      <Dialog open={cardDialogOpen} onOpenChange={setCardDialogOpen}>
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="font-black">Registrasi &amp; Tautkan Kartu RFID/NFC</DialogTitle>
            <DialogDescription>
              Mendukung 13.56 MHz (NFC) &amp; 125 kHz (RFID). Satu kartu aktif hanya untuk satu
              Generus.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleRegisterCard} className="space-y-3 text-xs">
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                onClick={() => void registerReader.startNfc()}
                className={`flex-1 min-h-[40px] text-xs font-bold gap-1.5 ${
                  registerReader.nfcActive
                    ? "bg-rose-600 hover:bg-rose-700 text-white"
                    : "bg-emerald-600 hover:bg-emerald-700 text-white"
                }`}
              >
                <Smartphone className="h-3.5 w-3.5" />
                {registerReader.nfcActive ? "Hentikan NFC" : "Scan NFC HP"}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={registerReader.toggleIot}
                className="min-h-[40px] text-xs font-bold"
              >
                {registerReader.iotActive ? "Batal IoT" : "Pindai IoT"}
              </Button>
            </div>
            {registerReader.statusMessage && (
              <p className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5">
                {registerReader.statusMessage}
              </p>
            )}
            <div>
              <label className="font-bold block mb-1">UID Kartu RFID/NFC</label>
              <div className="flex gap-1.5">
                <Input
                  value={cardUidToRegister}
                  onChange={(e) => {
                    setCardUidToRegister(e.target.value);
                    setUidCheckStatus(null);
                  }}
                  placeholder="Contoh: 04A1B2C3 atau 0012345678"
                  className="font-mono flex-1"
                  required
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={async () => {
                    const check = await checkRfidUidOnServer(
                      cardUidToRegister,
                      selectedParticipantId || undefined,
                    );
                    setUidCheckStatus(check.message || check.status);
                    if (check.cardFrequency) setCardFreqToRegister(check.cardFrequency);
                  }}
                  className="shrink-0 text-[11px]"
                >
                  Cek UID
                </Button>
              </div>
              {uidCheckStatus && (
                <p className="text-[10px] font-semibold text-indigo-700 mt-1">{uidCheckStatus}</p>
              )}
            </div>
            <div>
              <label className="font-bold block mb-1">Frekuensi Kartu</label>
              <select
                value={cardFreqToRegister}
                onChange={(e) => setCardFreqToRegister(e.target.value as CardFrequencyBand)}
                className="w-full h-9 rounded-md border border-slate-200 px-2.5 bg-white"
              >
                <option value="UNKNOWN">Deteksi Otomatis</option>
                <option value="13.56MHZ">13.56 MHz (NFC / MIFARE / NTAG)</option>
                <option value="125KHZ">125 kHz (RFID EM4100 / TK4100)</option>
              </select>
            </div>
            <div>
              <label className="font-bold block mb-1">Pilih Peserta (Database Generus)</label>
              <select
                value={selectedParticipantId}
                onChange={(e) => setSelectedParticipantId(e.target.value)}
                className="w-full h-9 rounded-md border border-slate-200 px-2.5 bg-white"
                required
              >
                <option value="">-- Pilih Peserta --</option>
                {scopedParticipants.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.namaLengkap} ({p.nisInternal} - {p.namaKelompok})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="font-bold block mb-1">Catatan (Opsional)</label>
              <Input
                value={cardNotes}
                onChange={(e) => setCardNotes(e.target.value)}
                placeholder="Keterangan pendaftaran kartu"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setCardDialogOpen(false)}>
                Batal
              </Button>
              <Button type="submit" disabled={isSavingCard} className="bg-indigo-600 text-white">
                {isSavingCard ? "Menyimpan..." : "Simpan Kartu"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Replace RFID Card Modal */}
      <Dialog open={replaceDialogOpen} onOpenChange={setReplaceDialogOpen}>
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="font-black">Ganti Kartu RFID/NFC</DialogTitle>
            <DialogDescription>
              Kartu lama ({oldCardToReplace?.uidNormalized || oldCardToReplace?.cardUid}) akan
              otomatis dinonaktifkan dan dicatat di riwayat.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleReplaceCardSubmit} className="space-y-3 text-xs">
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                onClick={() => void replaceReader.startNfc()}
                className={`flex-1 min-h-[40px] text-xs font-bold gap-1.5 ${
                  replaceReader.nfcActive
                    ? "bg-rose-600 hover:bg-rose-700 text-white"
                    : "bg-emerald-600 hover:bg-emerald-700 text-white"
                }`}
              >
                <Smartphone className="h-3.5 w-3.5" />
                {replaceReader.nfcActive ? "Hentikan NFC" : "Scan NFC HP"}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={replaceReader.toggleIot}
                className="min-h-[40px] text-xs font-bold"
              >
                {replaceReader.iotActive ? "Batal IoT" : "Pindai IoT"}
              </Button>
            </div>
            {replaceReader.statusMessage && (
              <p className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5">
                {replaceReader.statusMessage}
              </p>
            )}
            <div>
              <label className="font-bold block mb-1">UID Kartu Baru</label>
              <Input
                value={replacementUid}
                onChange={(e) => setReplacementUid(e.target.value)}
                className="font-mono"
                required
              />
            </div>
            <label className="flex items-center gap-2 font-semibold">
              <input
                type="checkbox"
                checked={markAsLost}
                onChange={(e) => setMarkAsLost(e.target.checked)}
              />
              Tandai kartu lama sebagai HILANG (LOST)
            </label>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setReplaceDialogOpen(false)}>
                Batal
              </Button>
              <Button type="submit" disabled={isReplacing} className="bg-slate-900 text-white">
                {isReplacing ? "Memproses..." : "Ganti Kartu"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Device Modal */}
      <Dialog open={deviceDialogOpen} onOpenChange={setDeviceDialogOpen}>
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="font-black">Daftarkan Perangkat Pembaca</DialogTitle>
            <DialogDescription>
              Pisahkan perangkat keras dari aplikasi melalui Device Registry.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveDevice} className="space-y-3 text-xs">
            <Input
              placeholder="Kode Perangkat (mis. RFID-USB-02)"
              value={devCode}
              onChange={(e) => setDevCode(e.target.value)}
              required
            />
            <Input
              placeholder="Nama Perangkat"
              value={devName}
              onChange={(e) => setDevName(e.target.value)}
              required
            />
            <select
              value={devKind}
              onChange={(e) => setDevKind(e.target.value as DeviceKind)}
              className="w-full h-9 rounded-md border border-slate-200 px-2.5 bg-white"
            >
              <option value="RFID_USB">RFID Reader USB (125 kHz / 13.56 MHz)</option>
              <option value="RFID_NETWORK">RFID Reader Network</option>
              <option value="RFID_GATEWAY">RFID Gateway IoT (ESP32/MCU)</option>
              <option value="WEB_NFC">NFC Perangkat HP (Android Chrome Web NFC)</option>
              <option value="CAMERA_LOCAL">Kamera Perangkat</option>
              <option value="CAMERA_EXTERNAL">Kamera Eksternal</option>
              <option value="FACE_TERMINAL">Perangkat Pemroses Face Recognition</option>
            </select>
            <Input
              placeholder="Lokasi Pemasangan"
              value={devLocation}
              onChange={(e) => setDevLocation(e.target.value)}
              required
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setDeviceDialogOpen(false)}>
                Batal
              </Button>
              <Button type="submit" disabled={isSavingDevice} className="bg-emerald-600 text-white">
                {isSavingDevice ? "Menyimpan..." : "Simpan Perangkat"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      {/* Superadmin Audio & Name Pronunciation Settings Dialog (V7) */}
      <Dialog open={audioSettingsOpen} onOpenChange={setAudioSettingsOpen}>
        <DialogContent className="max-w-lg max-h-[88vh] overflow-y-auto rounded-2xl">
          <DialogHeader>
            <DialogTitle className="font-black">Pengaturan Suara &amp; Pelafalan Nama (RFID V7)</DialogTitle>
            <DialogDescription className="text-xs">
              Mengoptimalkan suara gratis bawaan perangkat (pitch natural 1.0, jeda frasa jelas).
              Kamus pelafalan hanya memengaruhi cara pengucapan dan <strong>tidak mengubah</strong>{" "}
              nama asli di database.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 text-xs">
            <div className="space-y-1.5">
              <label className="font-bold block">Pilihan Suara Bahasa Indonesia di Perangkat</label>
              <select
                value={preferredVoiceName}
                onChange={(e) => setPreferredVoiceName(e.target.value)}
                className="w-full h-9 rounded-xl border border-slate-200 px-2.5 bg-white text-xs"
              >
                <option value="">Otomatis (Pilih skor kualitas terbaik)</option>
                {availableVoices.map((v) => (
                  <option key={v.name} value={v.name}>
                    {v.name} [{v.qualityTier}] ({v.lang})
                  </option>
                ))}
              </select>
              {availableVoices.length === 0 && (
                <p className="text-[10px] text-amber-700">
                  Tidak ada voice id-ID terdeteksi di browser ini; sistem memakai voice default OS.
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="font-bold block mb-1">
                  Kecepatan Bicara: <span className="font-mono">{audioRate.toFixed(2)}x</span>
                </label>
                <input
                  type="range"
                  min={0.8}
                  max={1.15}
                  step={0.02}
                  value={audioRate}
                  onChange={(e) => setAudioRate(Number(e.target.value))}
                  className="w-full accent-indigo-600"
                />
              </div>
              <div>
                <label className="font-bold block mb-1">
                  Volume: <span className="font-mono">{Math.round(audioVolume * 100)}%</span>
                </label>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.1}
                  value={audioVolume}
                  onChange={(e) => setAudioVolume(Number(e.target.value))}
                  className="w-full accent-emerald-600"
                />
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
              <label className="font-bold block">Uji Pengucapan Nama Generus</label>
              <Input
                value={testNameInput}
                onChange={(e) => setTestNameInput(e.target.value)}
                placeholder="Contoh: Ahmad Fulan / Fariza Qalima Akmal"
                className="h-9 text-xs bg-white"
              />
              <div className="text-[11px] text-slate-600 space-y-1">
                <div>
                  <strong>Pratinjau L:</strong>{" "}
                  {buildRfidSuccessVoiceText({
                    namaLengkap: testNameInput,
                    jenisKelamin: "Laki-laki",
                    dictionary: pronunciationDict,
                  })}
                </div>
                <div>
                  <strong>Pratinjau P:</strong>{" "}
                  {buildRfidSuccessVoiceText({
                    namaLengkap: testNameInput,
                    jenisKelamin: "Perempuan",
                    dictionary: pronunciationDict,
                  })}
                </div>
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                {(["Laki-laki", "Perempuan"] as const).map((g) => (
                  <Button
                    key={g}
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const parts = buildRfidSuccessSpeechParts({
                        namaLengkap: testNameInput,
                        jenisKelamin: g,
                        dictionary: pronunciationDict,
                      });
                      attendanceVoiceQueue.unlock();
                      attendanceVoiceQueue.clear();
                      attendanceVoiceQueue.setEnabled(true);
                      attendanceVoiceQueue.setVolume(audioVolume);
                      attendanceVoiceQueue.setVoiceProfile("rfid_adult_warm");
                      attendanceVoiceQueue.setRateOverride(audioRate);
                      attendanceVoiceQueue.setPreferredVoiceName(preferredVoiceName);
                      attendanceVoiceQueue.enqueue({
                        dedupKey: `rfid-preview-${g}-${Date.now()}`,
                        kind: "SUCCESS",
                        speechParts: parts,
                        customText: parts.join(" "),
                        voiceProfile: "rfid_adult_warm",
                        rateOverride: audioRate,
                        preferredVoiceName: preferredVoiceName || undefined,
                        cooldownMs: 0,
                        playToneCue: true,
                      });
                    }}
                    className="h-8 text-[11px] font-bold bg-white"
                  >
                    Uji {g}
                  </Button>
                ))}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-indigo-50/40 border border-indigo-200 space-y-2">
              <div className="font-bold text-indigo-900">
                Kamus Pelafalan Opsional ({Object.keys(pronunciationDict).length})
              </div>
              <div className="flex gap-1.5">
                <Input
                  value={dictSpokenInput}
                  onChange={(e) => setDictSpokenInput(e.target.value)}
                  placeholder="Pelafalan fonetik untuk nama di atas..."
                  className="h-8 text-xs bg-white flex-1"
                />
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    if (!testNameInput.trim() || !dictSpokenInput.trim()) return;
                    const updated = savePronunciationEntry({
                      key: testNameInput.trim(),
                      originalName: testNameInput.trim(),
                      spokenAs: dictSpokenInput.trim(),
                      updatedBy: actor.username,
                    });
                    setPronunciationDict({ ...updated });
                    setDictSpokenInput("");
                    toast.success("Kamus pelafalan disimpan (nama asli DB tidak berubah).");
                  }}
                  className="h-8 text-[11px] bg-indigo-600 text-white"
                >
                  Simpan
                </Button>
              </div>
              {Object.values(pronunciationDict).length > 0 && (
                <div className="space-y-1 max-h-28 overflow-y-auto pt-1">
                  {Object.values(pronunciationDict).map((entry) => (
                    <div
                      key={entry.key}
                      className="flex items-center justify-between gap-2 bg-white border rounded-lg px-2 py-1 text-[11px]"
                    >
                      <span>
                        <strong>{entry.originalName}</strong> → {entry.spokenAs}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          const updated = deletePronunciationEntry(entry.key);
                          setPronunciationDict({ ...updated });
                        }}
                        className="h-6 px-2 text-[10px] text-rose-600"
                      >
                        Hapus
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex justify-end">
              <Button type="button" onClick={() => setAudioSettingsOpen(false)} className="h-8 text-xs">
                Tutup
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
