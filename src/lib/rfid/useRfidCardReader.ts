// ============================================================================
// UNIFIED RFID / NFC READER HOOK
// Single reading layer reused across:
//   1. Form Tambah / Edit Generus (SiswaPanel)
//   2. Dialog Quick Link Identitas Kartu (SiswaPanel)
//   3. Modal Registrasi & Ganti Kartu (RfidTerminalAndCardsView)
//   4. Terminal Presensi RFID/NFC (RfidTerminalAndCardsView)
// Supports Android Chrome Web NFC (13.56 MHz) AND Supabase Realtime IoT ESP32.
// Automatically aborts/unsubscribes when component closes or unmounts.
// ============================================================================

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import {
  detectWebNfcCapability,
  startWebNfcScanSession,
  type ActiveNfcScanSession,
  type RfidReadEvent,
} from "./readerAdapters";
import { recordRfidDiagnostic, type RfidDiagnosticEvent } from "./rfidDiagnostics";
import {
  normalizeRfidUid,
  type CardFrequencyBand,
  type RfidReaderType,
} from "./uidNormalizer";

export interface UseRfidCardReaderOptions {
  context: RfidDiagnosticEvent["context"];
  eventId?: string;
  onCardRead: (ev: RfidReadEvent) => void;
  onError?: (message: string, code: "UNSUPPORTED" | "PERMISSION_DENIED" | "READ_ERROR" | "ABORTED") => void;
  /** Stop NFC automatically after first successful read (useful for registration modals). */
  stopAfterRead?: boolean;
}

export function useRfidCardReader({
  context,
  eventId,
  onCardRead,
  onError,
  stopAfterRead = false,
}: UseRfidCardReaderOptions) {
  const [nfcActive, setNfcActive] = useState(false);
  const [iotActive, setIotActive] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const nfcSessionRef = useRef<ActiveNfcScanSession | null>(null);
  const onCardReadRef = useRef(onCardRead);
  const onErrorRef = useRef(onError);
  onCardReadRef.current = onCardRead;
  onErrorRef.current = onError;

  const capability = useMemo(() => detectWebNfcCapability(), []);

  const stopNfc = useCallback(() => {
    if (nfcSessionRef.current) {
      nfcSessionRef.current.stop();
      nfcSessionRef.current = null;
    }
    setNfcActive(false);
  }, []);

  const stopIot = useCallback(() => {
    setIotActive(false);
  }, []);

  const stopAll = useCallback(() => {
    stopNfc();
    stopIot();
    setStatusMessage(null);
  }, [stopIot, stopNfc]);

  // Stop NFC automatically on unmount
  useEffect(() => {
    return () => {
      if (nfcSessionRef.current) {
        nfcSessionRef.current.stop();
        nfcSessionRef.current = null;
      }
    };
  }, []);

  // Realtime IoT ESP32/NodeMCU broadcast subscription
  useEffect(() => {
    if (!iotActive) return;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    try {
      channel = supabase
        .channel("rfid-scans")
        .on("broadcast", { event: "scan" }, ({ payload }) => {
          const p = payload as {
            uid?: string;
            eventId?: string | null;
            cardFrequency?: CardFrequencyBand;
            cardType?: string | null;
            validatedByServer?: boolean;
          };
          if (!p?.uid) return;
          if (eventId && p.eventId && p.eventId !== eventId) return;
          // In attendance mode, strictly require server validation flag
          if (context === "ATTENDANCE" && !p.validatedByServer) return;

          recordRfidDiagnostic({ stage: "CARD_DETECTED", context, readerType: "IOT_GATEWAY" });
          const rawUid = String(p.uid).trim();
          recordRfidDiagnostic({
            stage: "UID_EXTRACTED",
            context,
            readerType: "IOT_GATEWAY",
            uidLength: rawUid.length,
          });
          const norm = normalizeRfidUid(rawUid, {
            frequencyHint: p.cardFrequency,
            readerType: "IOT_GATEWAY",
          });
          if (!norm.ok) {
            recordRfidDiagnostic({
              stage: "DATABASE_SAVE_FAILED",
              context,
              readerType: "IOT_GATEWAY",
              status: "INVALID_UID",
            });
            onErrorRef.current?.(norm.error || "Format UID IoT tidak valid.", "READ_ERROR");
            return;
          }
          recordRfidDiagnostic({
            stage: "UID_NORMALIZED",
            context,
            readerType: "IOT_GATEWAY",
            cardFrequency: norm.cardFrequency,
            uidLength: norm.normalized.length,
          });
          recordRfidDiagnostic({
            stage: "UID_VALIDATED",
            context,
            readerType: "IOT_GATEWAY",
            cardFrequency: norm.cardFrequency,
            status: "OK",
          });

          const ev: RfidReadEvent = {
            rawUid,
            normalizedUid: norm.normalized,
            uidFormat: norm.uidFormat,
            cardFrequency: norm.cardFrequency,
            readerType: "IOT_GATEWAY" as RfidReaderType,
            cardType: p.cardType || undefined,
            readAt: new Date().toISOString(),
          };
          if (stopAfterRead) {
            setIotActive(false);
          }
          setStatusMessage(`UID terbaca via IoT: ${ev.normalizedUid}`);
          onCardReadRef.current(ev);
        })
        .subscribe();
    } catch {
      // Ignore offline realtime errors
    }

    return () => {
      if (channel) {
        supabase.removeChannel(channel).catch(() => undefined);
      }
    };
  }, [context, eventId, iotActive, stopAfterRead]);

  const startNfc = useCallback(async () => {
    if (nfcActive) {
      stopNfc();
      setStatusMessage(null);
      return false;
    }

    if (!capability.supported) {
      setStatusMessage(capability.reason);
      onErrorRef.current?.(capability.reason, "UNSUPPORTED");
      return false;
    }

    recordRfidDiagnostic({ stage: "NFC_SESSION_STARTED", context, readerType: "WEB_NFC" });
    const session = await startWebNfcScanSession({
      onRead: (ev) => {
        recordRfidDiagnostic({
          stage: "CARD_DETECTED",
          context,
          readerType: "WEB_NFC",
          latencyMs: ev.readLatencyMs,
        });
        recordRfidDiagnostic({
          stage: "UID_EXTRACTED",
          context,
          readerType: "WEB_NFC",
          uidLength: ev.rawUid.length,
        });
        recordRfidDiagnostic({
          stage: "UID_NORMALIZED",
          context,
          readerType: "WEB_NFC",
          cardFrequency: ev.cardFrequency,
          uidLength: ev.normalizedUid.length,
        });
        recordRfidDiagnostic({
          stage: "UID_VALIDATED",
          context,
          readerType: "WEB_NFC",
          cardFrequency: ev.cardFrequency,
          status: "OK",
        });

        if (stopAfterRead) {
          stopNfc();
        }
        setStatusMessage(`Kartu terbaca: ${ev.normalizedUid}`);
        onCardReadRef.current(ev);
      },
      onError: (msg, code) => {
        setStatusMessage(msg);
        if (code === "UNSUPPORTED" || code === "PERMISSION_DENIED") {
          setNfcActive(false);
        }
        if (code !== "ABORTED") {
          onErrorRef.current?.(msg, code);
        }
      },
    });

    if (session) {
      nfcSessionRef.current = session;
      setNfcActive(true);
      setStatusMessage("Menunggu kartu... Tempelkan kartu 13.56 MHz ke belakang HP.");
      return true;
    }
    return false;
  }, [capability.reason, capability.supported, context, nfcActive, stopAfterRead, stopNfc]);

  const toggleIot = useCallback(() => {
    setIotActive((prev) => {
      const next = !prev;
      setStatusMessage(next ? "Menunggu tap kartu dari Gateway IoT..." : null);
      if (next) {
        recordRfidDiagnostic({ stage: "NFC_SESSION_STARTED", context, readerType: "IOT_GATEWAY" });
      }
      return next;
    });
  }, [context]);

  return {
    capability,
    nfcActive,
    iotActive,
    isScanning: nfcActive || iotActive,
    statusMessage,
    setStatusMessage,
    startNfc,
    stopNfc,
    toggleIot,
    stopIot,
    stopAll,
  };
}
