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
  Cpu,
  CreditCard,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Square,
  Volume2,
  VolumeX,
  Wifi,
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
  revokeRfidCard,
  rollbackLocalTransaction,
  saveAttendanceDevice,
} from "@/lib/presensi/presensiService";
import { canActorAccessKelompok, type PresensiActor } from "@/lib/presensi/rbac";
import {
  RfidTapDeduplicator,
} from "@/lib/rfid/readerAdapters";
import { useRfidCardReader } from "@/lib/rfid/useRfidCardReader";
import {
  recordRfidDiagnostic,
  WEB_NFC_DEVICE_ID,
} from "@/lib/rfid/rfidDiagnostics";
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
  resolveSpokenName,
  resolveVoiceProfileForActivity,
} from "@/lib/voiceQueue";
import type {
  AttendanceDevice,
  AttendanceEvent,
  DeviceKind,
  EventScope,
  RfidCardRecord,
  RfidScanLog,
} from "@/lib/presensi/types";

interface RfidTerminalAndCardsViewProps {
  actor: PresensiActor;
  event: AttendanceEvent | undefined;
  devices: AttendanceDevice[];
  cards: RfidCardRecord[];
  scanLogs: RfidScanLog[];
  isOffline: boolean;
  onRefresh: () => void;
}

export function RfidTerminalAndCardsView({
  actor,
  event,
  devices,
  cards: localCards,
  scanLogs,
  isOffline,
  onRefresh,
}: RfidTerminalAndCardsViewProps) {
  const [selectedDeviceId, setSelectedDeviceId] = useState(
    devices.find((d) => (d.jenisPerangkat.startsWith("RFID") || d.jenisPerangkat === "WEB_NFC") && d.isActive)?.id ||
      devices[0]?.id ||
      "",
  );
  const [serverCards, setServerCards] = useState<RfidCardRecord[] | null>(null);
  const [uidInput, setUidInput] = useState("");
  const [processingUid, setProcessingUid] = useState(false);
  const [audioEnabled, setAudioEnabled] = useState(true);
  const [lastResult, setLastResult] = useState<{
    status: "SUCCESS" | "DUPLICATE" | "ERROR";
    message: string;
    unregisteredUid?: string;
    frequencyLabel?: string;
    latencyMs?: number;
  } | null>(null);

  const usbInputRef = useRef<HTMLInputElement>(null);
  const dedupRef = useRef(new RfidTapDeduplicator());

  const activeVoiceProfile = useMemo(
    () => resolveVoiceProfileForActivity({ activityTypeId: event?.activityTypeId }),
    [event?.activityTypeId],
  );

  useEffect(() => {
    attendanceVoiceQueue.setVoiceProfile(activeVoiceProfile);
  }, [activeVoiceProfile]);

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

  const handleScanOutcome = useCallback(
    (
      res: ReturnType<typeof processRfidScan>,
      meta?: { frequencyLabel?: string; latencyMs?: number },
    ) => {
      if (res.ok) {
        setLastResult({
          status: "SUCCESS",
          message: res.message,
          frequencyLabel: meta?.frequencyLabel,
          latencyMs: meta?.latencyMs,
        });
        toast.success(res.message);
      } else if (res.resultStatus === "DUPLICATE_REJECTED") {
        setLastResult({
          status: "DUPLICATE",
          message: res.message,
          frequencyLabel: meta?.frequencyLabel,
          latencyMs: meta?.latencyMs,
        });
        toast.warning(res.message);
      } else {
        setLastResult({
          status: "ERROR",
          message: res.message,
          unregisteredUid: res.unregisteredUid,
          frequencyLabel: meta?.frequencyLabel,
          latencyMs: meta?.latencyMs,
        });
        toast.error(res.message);
      }
    },
    [],
  );

  const processNormalizedTap = useCallback(
    async (
      rawUid: string,
      opts?: { deviceId?: string; frequencyHint?: CardFrequencyBand; readerType?: RfidReaderType },
    ) => {
      if (!event) return;
      const norm = normalizeRfidUid(rawUid, {
        frequencyHint: opts?.frequencyHint,
        readerType: opts?.readerType,
      });
      if (!norm.ok) {
        setLastResult({ status: "ERROR", message: norm.error || "Format UID tidak valid." });
        toast.error(norm.error || "Format UID tidak valid.");
        return;
      }

      // Deduplikasi / debounce tap berulang pada kartu yang sama (tidak menghambat kartu peserta berikutnya!)
      if (!dedupRef.current.shouldAccept(norm.normalized, event.id, 2500)) {
        return;
      }

      const tapStartMs = Date.now();
      setProcessingUid(true);
      try {
        const res = processRfidScan(actor, {
          cardUid: norm.normalized,
          eventId: event.id,
          deviceId: opts?.deviceId || selectedDeviceId,
          isOffline,
          overrideCards: serverCards ?? undefined,
        });

        logRfidScanOnServer({
          cardUid: norm.normalized,
          generusId: res.participantId,
          eventId: event.id,
          deviceId: opts?.deviceId || selectedDeviceId,
          resultStatus: res.resultStatus,
          message: res.message,
        });

        if (res.ok && res.transaction) {
          recordRfidDiagnostic({
            stage: "DATABASE_SAVE_STARTED",
            context: "ATTENDANCE",
            readerType: opts?.readerType || "UNKNOWN",
            cardFrequency: norm.cardFrequency,
          });
          const syncRes = await syncAttendanceTransactionToServer(actor, res.transaction);
          if (!syncRes.ok && !syncRes.offline) {
            recordRfidDiagnostic({
              stage: "DATABASE_SAVE_FAILED",
              context: "ATTENDANCE",
              readerType: opts?.readerType || "UNKNOWN",
              status: "DB_ERROR",
            });
            rollbackLocalTransaction(res.transaction.idempotencyKey);
            const errMsg = syncRes.error || "Gagal menyimpan presensi RFID ke database.";
            setLastResult({ status: "ERROR", message: errMsg });
            toast.error(errMsg);
            onRefresh();
            return;
          }
          recordRfidDiagnostic({
            stage: "DATABASE_SAVE_SUCCESS",
            context: "ATTENDANCE",
            readerType: opts?.readerType || "UNKNOWN",
            cardFrequency: norm.cardFrequency,
            latencyMs: Date.now() - tapStartMs,
          });

          // Putar suara presensi HANYA setelah transaksi berhasil dikonfirmasi backend
          if (audioEnabled && res.participantName) {
            attendanceVoiceQueue.setEnabled(true);
            attendanceVoiceQueue.setVoiceProfile(activeVoiceProfile);
            attendanceVoiceQueue.enqueue({
              dedupKey: `rfid-ok::${res.participantId || norm.normalized}::${event.id}`,
              kind: "SUCCESS",
              spokenName: resolveSpokenName({ namaLengkap: res.participantName }),
              jenisKelamin: res.participantGender,
              voiceProfile: activeVoiceProfile,
              cooldownMs: 4500,
            });
          }
        }

        handleScanOutcome(res, {
          frequencyLabel: formatCardFrequencyLabel(norm.cardFrequency),
          latencyMs: Date.now() - tapStartMs,
        });
        onRefresh();
      } finally {
        setProcessingUid(false);
      }
    },
    [
      actor,
      activeVoiceProfile,
      audioEnabled,
      event,
      handleScanOutcome,
      isOffline,
      onRefresh,
      selectedDeviceId,
      serverCards,
    ],
  );

  // Unified shared reader hook for Attendance Terminal
  const attendanceReader = useRfidCardReader({
    context: "ATTENDANCE",
    eventId: event?.id,
    onCardRead: (ev) => {
      void processNormalizedTap(ev.normalizedUid, {
        deviceId: ev.readerType === "WEB_NFC" ? WEB_NFC_DEVICE_ID : selectedDeviceId,
        frequencyHint: ev.cardFrequency,
        readerType: ev.readerType,
      });
    },
    onError: (msg) => {
      toast.error(msg);
      setLastResult({ status: "ERROR", message: msg });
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

  // Ensure NFC stops in terminal whenever a modal opens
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

  // Subscribe to server-validated Supabase Realtime RFID/NFC gateway broadcast
  useEffect(() => {
    if (!event) return;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    try {
      channel = supabase
        .channel("rfid-scans")
        .on("broadcast", { event: "scan" }, async ({ payload }) => {
          const p = payload as {
            uid?: string;
            deviceId?: string;
            eventId?: string | null;
            cardFrequency?: CardFrequencyBand;
            validatedByServer?: boolean;
          };
          if (!p?.uid || !p.validatedByServer) return;
          if (p.eventId && p.eventId !== event.id) return;
          if (cardDialogOpen || replaceDialogOpen) return;
          await processNormalizedTap(p.uid, {
            deviceId: p.deviceId || selectedDeviceId,
            frequencyHint: p.cardFrequency,
            readerType: "IOT_GATEWAY",
          });
        })
        .subscribe();
    } catch {
      // Realtime optional when offline
    }

    return () => {
      if (channel) {
        supabase.removeChannel(channel).catch(() => undefined);
      }
    };
  }, [cardDialogOpen, event, processNormalizedTap, replaceDialogOpen, selectedDeviceId]);

  const handleToggleWebNfc = async () => {
    attendanceVoiceQueue.unlock();
    const started = await attendanceReader.startNfc();
    if (started) {
      toast.info("NFC aktif — tempelkan kartu 13.56 MHz ke bagian belakang HP.");
    }
  };

  const handleManualRfidSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!event || !uidInput.trim()) return;
    attendanceVoiceQueue.unlock();
    const raw = uidInput.trim();
    setUidInput("");
    await processNormalizedTap(raw, {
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
      // 1. Simpan secara atomik ke Supabase (/api/rfid-cards) agar sinkron di semua perangkat!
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

      // 2. Perbarui cache lokal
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
      onRefresh();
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
      onRefresh();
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
    onRefresh();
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
      onRefresh();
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

  return (
    <div className="space-y-5">
      {/* Terminal Scan RFID / NFC Dual-Frequency */}
      <Card className="rounded-2xl border-indigo-200 bg-indigo-50/30">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm font-black text-slate-800 flex items-center gap-2">
                <CreditCard className="h-4 w-4 text-indigo-600" />
                Terminal Scan RFID / NFC Terpadu (Dual-Frequency)
              </CardTitle>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Mendukung <strong>13.56 MHz (NFC HP Android / USB / IoT)</strong> dan{" "}
                <strong>125 kHz (USB HID / Gateway ESP32)</strong>.
              </p>
            </div>
            <div className="flex items-center gap-1.5">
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
                className="h-8 w-8 p-0"
              >
                {audioEnabled ? (
                  <Volume2 className="h-4 w-4 text-emerald-600" />
                ) : (
                  <VolumeX className="h-4 w-4 text-slate-400" />
                )}
              </Button>
              <Badge variant="outline" className="font-mono text-[10px] bg-white">
                {event ? `Kegiatan: ${event.namaKegiatan}` : "Belum ada kegiatan dipilih"}
              </Badge>
            </div>
          </div>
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
                  className={`min-h-[42px] rounded-xl text-xs font-black gap-1.5 ${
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
                    ? "Tempelkan kartu NFC ke bagian belakang HP..."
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
                    .filter((d) => (d.jenisPerangkat.startsWith("RFID") || d.jenisPerangkat === "WEB_NFC") && d.isActive)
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
                  placeholder="Tap USB Reader (125 kHz / 13.56 MHz) atau isi UID..."
                  className="h-10 rounded-xl text-xs bg-white font-mono"
                />
                <Button
                  type="submit"
                  disabled={processingUid}
                  className="h-10 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white gap-1.5"
                >
                  {processingUid && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Validasi &amp; Catat Scan
                </Button>
              </form>
            </>
          )}

          {lastResult && (
            <div
              role="status"
              aria-live="polite"
              className={`rounded-xl p-3 text-xs flex flex-wrap items-center justify-between gap-2 border ${
                lastResult.status === "SUCCESS"
                  ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                  : lastResult.status === "DUPLICATE"
                    ? "bg-amber-50 border-amber-200 text-amber-800"
                    : "bg-rose-50 border-rose-200 text-rose-800"
              }`}
            >
              <div className="flex items-center gap-2 font-bold">
                {lastResult.status === "SUCCESS" ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                ) : lastResult.status === "DUPLICATE" ? (
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                ) : (
                  <XCircle className="h-4 w-4 shrink-0" />
                )}
                <span>{lastResult.message}</span>
                {lastResult.frequencyLabel && (
                  <Badge variant="outline" className="text-[9px] bg-white font-mono">
                    {lastResult.frequencyLabel}
                  </Badge>
                )}
                {typeof lastResult.latencyMs === "number" && (
                  <span className="text-[10px] font-mono opacity-75">
                    {lastResult.latencyMs} ms
                  </span>
                )}
              </div>
              {lastResult.unregisteredUid && actor.permissions.canManageRfidCards && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-[11px] bg-white"
                  onClick={() => {
                    const norm = normalizeRfidUid(lastResult.unregisteredUid);
                    setCardUidToRegister(norm.normalized || lastResult.unregisteredUid || "");
                    setCardFreqToRegister(norm.cardFrequency);
                    setCardDialogOpen(true);
                  }}
                >
                  <Link2 className="h-3 w-3 mr-1" /> Daftarkan Kartu Ini
                </Button>
              )}
            </div>
          )}

          {/* Log Pemindaian Terbaru */}
          <div className="bg-white border border-slate-200 rounded-xl p-3">
            <div className="text-[11px] font-black text-slate-600 mb-2">
              Log Pemindaian RFID/NFC &amp; Deteksi Duplikasi / Kartu Tak Terdaftar
            </div>
            <div className="space-y-1 max-h-40 overflow-y-auto text-[11px]">
              {scanLogs.length === 0 ? (
                <div className="text-slate-400">Belum ada log scan RFID/NFC.</div>
              ) : (
                scanLogs.slice(0, 10).map((log) => (
                  <div
                    key={log.id}
                    className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-1"
                  >
                    <div>
                      <span className="font-mono font-bold text-slate-700 mr-2">{log.cardUid}</span>
                      <span className="text-slate-600">{log.message}</span>
                    </div>
                    <Badge
                      variant="outline"
                      className={`text-[9px] font-mono ${
                        log.result === "SUCCESS"
                          ? "text-emerald-700 border-emerald-300"
                          : log.result === "DUPLICATE_REJECTED"
                            ? "text-amber-700 border-amber-300"
                            : "text-rose-700 border-rose-300"
                      }`}
                    >
                      {log.result}
                    </Badge>
                  </div>
                ))
              )}
            </div>
          </div>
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
    </div>
  );
}
