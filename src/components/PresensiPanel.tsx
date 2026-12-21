import React, { useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  BarChart3,
  Calendar,
  CreditCard,
  RefreshCw,
  ScanFace,
  ShieldCheck,
  UserCheck,
  Wifi,
  WifiOff,
} from "lucide-react";
import { toast } from "sonner";
import { EventAndActivityManager } from "@/components/Presensi/EventAndActivityManager";
import { ActivityScheduleSetupView } from "@/components/Presensi/ActivityScheduleSetupView";
import { MasterActivityManagerView } from "@/components/Presensi/MasterActivityManagerView";
import { ManualAttendanceView } from "@/components/Presensi/ManualAttendanceView";
import { RfidTerminalAndCardsView } from "@/components/Presensi/RfidTerminalAndCardsView";
import { AttendanceDashboardAndReports } from "@/components/Presensi/AttendanceDashboardAndReports";
import { FaceAttendancePrivacyPanel } from "@/components/Presensi/FaceAttendancePrivacyPanel";
import { SuperadminMonitoringDashboard } from "@/components/Presensi/SuperadminMonitoringDashboard";
import { Settings2, Play } from "lucide-react";
import { getJakartaTodayIso } from "@/lib/jamaah/ageAndPeriod";
import { recordFaceScanEvent } from "@/lib/faceStorage";
import {
  fetchPresensiSnapshotFromServer,
  flushPendingAttendanceQueue,
  isBrowserOnline,
  subscribePresensiRealtime,
  syncAttendanceTransactionToServer,
  syncPresensiStateToServer,
} from "@/lib/presensi/presensiClient";
import {
  computeEventSummary,
  findResumableSessionForActor,
  getPendingSyncTransactions,
  getPresensiStore,
  listApprovalRequests,
  listScopedEvents,
  recordUnifiedAttendance,
  rollbackLocalTransaction,
} from "@/lib/presensi/presensiService";
import { getBrowserPresensiActor, isDaerahLevelActor, isSuperadminAldi } from "@/lib/presensi/rbac";
import { normalizeEventStatus, type AttendanceSessionRecord } from "@/lib/presensi/types";

interface PresensiPanelProps {
  userRole: string;
  initialMode?: "setup" | "log" | "input" | "rfid" | "face" | "monitoring" | "master";
}

type PresensiTab = "setup" | "events" | "input" | "rfid" | "face" | "log" | "monitoring" | "master";

export function PresensiPanel({ userRole, initialMode = "setup" }: PresensiPanelProps) {
  const actor = useMemo(() => getBrowserPresensiActor(userRole), [userRole]);
  const [activeTab, setActiveTab] = useState<PresensiTab>(initialMode);
  const [activeSession, setActiveSession] = useState<AttendanceSessionRecord | undefined>(undefined);
  const [autoStartKioskCamera, setAutoStartKioskCamera] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [online, setOnline] = useState(() => isBrowserOnline());
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    setActiveTab(initialMode);
  }, [initialMode]);

  useEffect(() => {
    let active = true;
    void fetchPresensiSnapshotFromServer(actor).then((res) => {
      if (active && res.ok) {
        setRefreshTick((t) => t + 1);
      }
    });
    return () => {
      active = false;
    };
  }, [actor]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOnline = async () => {
      setOnline(true);
      const res = await flushPendingAttendanceQueue(actor);
      if (res.flushedCount > 0) {
        toast.success(res.message);
        setRefreshTick((t) => t + 1);
      }
    };
    const onOffline = () => {
      setOnline(false);
      toast.warning("Koneksi terputus: presensi dicatat ke antrean lokal ber-ID idempoten.");
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [actor]);

  const store = useMemo(() => getPresensiStore(), [refreshTick]);
  const scopedEvents = useMemo(() => listScopedEvents(actor), [actor, refreshTick]);
  const pendingApprovalCount = useMemo(
    () => (isDaerahLevelActor(actor) ? listApprovalRequests(actor, "PENDING").length : 0),
    [actor, refreshTick],
  );
  const [selectedEventId, setSelectedEventId] = useState<string>(
    scopedEvents.find((e) => {
      const s = normalizeEventStatus(e.status);
      return s === "ACTIVE" || s === "READY";
    })?.id ||
      scopedEvents[0]?.id ||
      "",
  );

  useEffect(() => {
    if (
      scopedEvents.length > 0 &&
      (!selectedEventId || !scopedEvents.some((e) => e.id === selectedEventId))
    ) {
      setSelectedEventId(scopedEvents[0].id);
    }
  }, [scopedEvents, selectedEventId]);

  const activeEvent = useMemo(
    () => scopedEvents.find((e) => e.id === selectedEventId) || scopedEvents[0],
    [scopedEvents, selectedEventId],
  );

  // Keep activeSession synced with store updates / resumable sessions for the active event
  const effectiveActiveSession = useMemo(() => {
    if (
      activeSession &&
      activeEvent &&
      activeSession.kegiatanId === activeEvent.id &&
      activeSession.status !== "ENDED"
    ) {
      return (
        (store.sessions || []).find((s) => s.id === activeSession.id) || activeSession
      );
    }
    return activeEvent
      ? findResumableSessionForActor(actor, { eventId: activeEvent.id })
      : undefined;
  }, [activeSession, activeEvent, store.sessions, actor, refreshTick]);

  // Subscribe to Supabase Realtime presensi updates across devices & admins
  useEffect(() => {
    return subscribePresensiRealtime(actor, {
      eventId: activeEvent?.id,
      onUpdate: () => setRefreshTick((t) => t + 1),
    });
  }, [actor, activeEvent?.id]);

  const eventSummary = useMemo(
    () => (activeEvent ? computeEventSummary(activeEvent) : null),
    [activeEvent, refreshTick],
  );

  const pendingSyncCount = useMemo(() => getPendingSyncTransactions().length, [refreshTick]);

  const triggerRefresh = () => {
    setRefreshTick((t) => t + 1);
    void syncPresensiStateToServer(actor);
  };

  const handleManualSyncFlush = async () => {
    setSyncing(true);
    try {
      const res = await flushPendingAttendanceQueue(actor);
      if (res.ok) {
        toast.info(res.message || "Sinkronisasi selesai.");
      } else {
        toast.error(res.error || res.message || "Gagal sinkronisasi.");
      }
      triggerRefresh();
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="space-y-5 text-left">
      {/* Top Header + Connection & Sync Indicator */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <h2 className="font-display text-2xl font-black text-slate-900 tracking-tight flex items-center gap-2">
            <UserCheck className="h-7 w-7 text-emerald-600" />
            Sistem Presensi Terpadu PPG Magetan Timur
          </h2>
          <p className="text-xs text-slate-500 font-medium mt-0.5">
            Satu identitas peserta (Database Generus), tiga metode presensi (Manual, RFID, Scan
            Wajah), dan sinkronisasi terpusat ke Supabase.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="text-[11px] font-bold bg-white">
            {actor.rawRole} • {actor.scopeLabel}
          </Badge>
          <Badge
            className={`text-[11px] font-bold gap-1 ${
              online ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"
            }`}
          >
            {online ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
            {online ? "Online" : "Offline Mode"}
          </Badge>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={syncing}
            onClick={handleManualSyncFlush}
            className="h-8 rounded-xl text-[11px] font-bold gap-1.5 bg-white"
          >
            <RefreshCw className={`h-3 w-3 ${syncing ? "animate-spin" : ""}`} />
            Sync ({pendingSyncCount} antrean)
          </Button>
        </div>
      </div>

      {/* Active Event Bar */}
      <Card className="rounded-2xl border-slate-200 bg-slate-50/80">
        <CardHeader className="py-3 px-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="active-event-select" className="text-xs font-black text-slate-700">
                Kegiatan Aktif:
              </label>
              <select
                id="active-event-select"
                value={activeEvent?.id || ""}
                onChange={(e) => setSelectedEventId(e.target.value)}
                className="h-9 rounded-xl border border-slate-200 px-3 text-xs font-bold bg-white min-w-[240px]"
              >
                {scopedEvents.length === 0 ? (
                  <option value="">Belum ada kegiatan pada wilayah Anda</option>
                ) : (
                  scopedEvents.map((evt) => (
                    <option key={evt.id} value={evt.id}>
                      [{evt.cakupan}] {evt.namaKegiatan} — {evt.tanggal || getJakartaTodayIso()} (
                      {evt.status})
                    </option>
                  ))
                )}
              </select>
              {activeEvent && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {activeEvent.enabledMethods.map((m) => (
                    <Badge key={m} variant="secondary" className="text-[10px] font-mono">
                      {m}
                    </Badge>
                  ))}
                  {activeEvent.enabledMethods.includes("FACE_RECOGNITION") &&
                    (normalizeEventStatus(activeEvent.status) === "ACTIVE" ||
                      normalizeEventStatus(activeEvent.status) === "READY") && (
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => setActiveTab("face")}
                        className="h-8 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold gap-1.5"
                      >
                        <ScanFace className="h-3.5 w-3.5" /> Buka Kiosk Scan Wajah
                      </Button>
                    )}
                </div>
              )}
            </div>

            {eventSummary && (
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                <span className="px-2.5 py-1 rounded-lg bg-white border border-slate-200">
                  Sasaran: {eventSummary.totalTarget}
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200">
                  Hadir: {eventSummary.hadir}
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-700 border border-amber-200">
                  Telat: {eventSummary.terlambat}
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 border border-slate-200">
                  Belum: {eventSummary.belumPresensi}
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white">
                  {eventSummary.persentaseKehadiran}%
                </span>
              </div>
            )}
          </div>
        </CardHeader>
      </Card>

      {/* Main Module Navigation Tabs (Kegiatan + 3 Metode Presensi + Rekap/Laporan) */}
      <div className="flex flex-wrap gap-1.5 bg-slate-100 p-1.5 rounded-2xl border border-slate-200">
        <Button
          type="button"
          size="sm"
          variant={activeTab === "setup" ? "default" : "ghost"}
          onClick={() => setActiveTab("setup")}
          className="rounded-xl text-xs font-bold gap-1.5"
        >
          <Play className="h-3.5 w-3.5" /> Mulai &amp; Jadwal Presensi
        </Button>
        <Button
          type="button"
          size="sm"
          variant={activeTab === "events" ? "default" : "ghost"}
          onClick={() => setActiveTab("events")}
          className="rounded-xl text-xs font-bold gap-1.5"
        >
          <Calendar className="h-3.5 w-3.5" /> Kegiatan &amp; Metode
        </Button>
        <Button
          type="button"
          size="sm"
          variant={activeTab === "input" ? "default" : "ghost"}
          onClick={() => setActiveTab("input")}
          className="rounded-xl text-xs font-bold gap-1.5"
        >
          <UserCheck className="h-3.5 w-3.5" /> Presensi Manual
        </Button>
        <Button
          type="button"
          size="sm"
          variant={activeTab === "rfid" ? "default" : "ghost"}
          onClick={() => setActiveTab("rfid")}
          className="rounded-xl text-xs font-bold gap-1.5"
        >
          <CreditCard className="h-3.5 w-3.5" /> Presensi RFID
        </Button>
        <Button
          type="button"
          size="sm"
          variant={activeTab === "face" ? "default" : "ghost"}
          onClick={() => setActiveTab("face")}
          className="rounded-xl text-xs font-bold gap-1.5"
        >
          <ScanFace className="h-3.5 w-3.5" /> Presensi Scan Wajah
        </Button>
        <Button
          type="button"
          size="sm"
          variant={activeTab === "log" ? "default" : "ghost"}
          onClick={() => setActiveTab("log")}
          className="rounded-xl text-xs font-bold gap-1.5"
        >
          <BarChart3 className="h-3.5 w-3.5" /> Rekap, Dashboard &amp; Laporan
        </Button>
        {isDaerahLevelActor(actor) && (
          <Button
            type="button"
            size="sm"
            variant={activeTab === "monitoring" ? "default" : "ghost"}
            onClick={() => setActiveTab("monitoring")}
            className="rounded-xl text-xs font-bold gap-1.5"
          >
            <ShieldCheck className="h-3.5 w-3.5" /> Monitoring &amp; Permohonan
            {pendingApprovalCount > 0 && (
              <Badge className="ml-1 bg-amber-500 text-white text-[10px] px-1.5 py-0">
                {pendingApprovalCount}
              </Badge>
            )}
          </Button>
        )}
        {isSuperadminAldi(actor) && (
          <Button
            type="button"
            size="sm"
            variant={activeTab === "master" ? "default" : "ghost"}
            onClick={() => setActiveTab("master")}
            className="rounded-xl text-xs font-bold gap-1.5"
          >
            <Settings2 className="h-3.5 w-3.5" /> Manajemen Master Kegiatan
          </Button>
        )}
      </div>

      {/* Tab Content */}
      <Card className="rounded-2xl border-slate-200 shadow-sm">
        <CardContent className="p-4 sm:p-5">
          {activeTab === "setup" && (
            <ActivityScheduleSetupView
              actor={actor}
              onSessionStarted={({ event: startedEvt, session, method }) => {
                setSelectedEventId(startedEvt.id);
                setActiveSession(session);
                setAutoStartKioskCamera(method === "FACE_RECOGNITION");
                setRefreshTick((t) => t + 1);
                setActiveTab(
                  method === "MANUAL"
                    ? "input"
                    : method === "RFID"
                      ? "rfid"
                      : "face",
                );
              }}
              onOpenMasterManager={
                isSuperadminAldi(actor) ? () => setActiveTab("master") : undefined
              }
              onRefresh={triggerRefresh}
            />
          )}

          {activeTab === "master" && isSuperadminAldi(actor) && (
            <MasterActivityManagerView actor={actor} onRefresh={triggerRefresh} />
          )}

          {activeTab === "events" && (
            <EventAndActivityManager
              actor={actor}
              events={scopedEvents}
              devices={store.devices}
              selectedEventId={activeEvent?.id || ""}
              onSelectEvent={setSelectedEventId}
              onRefresh={triggerRefresh}
            />
          )}

          {activeTab === "input" && (
            <ManualAttendanceView
              actor={actor}
              event={activeEvent}
              transactions={store.transactions}
              isOffline={!online}
              onRefresh={triggerRefresh}
            />
          )}

          {activeTab === "rfid" && (
            <RfidTerminalAndCardsView
              actor={actor}
              event={activeEvent}
              devices={store.devices}
              cards={store.rfidCards}
              scanLogs={store.rfidScanLogs}
              transactions={store.transactions}
              isOffline={!online}
              onRefresh={triggerRefresh}
              onLocalRefresh={() => setRefreshTick((t) => t + 1)}
            />
          )}

          {activeTab === "face" && (
            <FaceAttendancePrivacyPanel
              actor={actor}
              event={activeEvent}
              activeSession={effectiveActiveSession}
              autoStartCamera={autoStartKioskCamera}
              transactions={store.transactions}
              isOnline={online}
              onRequireScheduleSetup={() => {
                setAutoStartKioskCamera(false);
                setActiveTab("setup");
              }}
              onRecordFaceAttendance={async (studentId, meta) => {
                if (!activeEvent) {
                  return { ok: false, error: "Kegiatan aktif belum dipilih." };
                }
                const res = recordUnifiedAttendance(actor, {
                  eventId: activeEvent.id,
                  participantId: studentId,
                  method: "FACE_RECOGNITION",
                  sessionId: meta.sessionId,
                  deviceInfo: meta.deviceInfo,
                  keterangan: `Scan Wajah (${meta.confidence}%)`,
                  validationMetadata: {
                    confidenceScore: meta.confidence,
                    livenessScore: meta.livenessScore,
                    livenessVerified: meta.livenessVerified,
                  },
                  isOffline: !online,
                });
                if (!res.ok || !res.transaction) {
                  if (res.error) toast.error(res.error);
                  return {
                    ok: false,
                    duplicate: res.duplicate,
                    statusKehadiran: res.existingTransaction?.statusKehadiran,
                    error: res.error || "Gagal mencatat presensi wajah.",
                  };
                }

                // Tunggu konfirmasi server/antrean offline sebelum UI menyatakan berhasil
                const syncRes = await syncAttendanceTransactionToServer(actor, res.transaction);
                triggerRefresh();

                if (syncRes.offline) {
                  toast.warning(
                    `${res.transaction.participantName} dicatat ke antrean offline (PENDING_SYNC).`,
                  );
                  return {
                    ok: true,
                    syncedToServer: false,
                    offline: true,
                    statusKehadiran: res.transaction.statusKehadiran,
                    waktuTap: res.transaction.waktuTap,
                  };
                }

                if (!syncRes.ok) {
                  // Rollback uncommitted local record so failed DB commits never inflate recap or block retry
                  rollbackLocalTransaction(res.transaction.idempotencyKey);
                  triggerRefresh();
                  toast.error(
                    syncRes.error ||
                      "Gagal menyimpan transaksi scan wajah ke Supabase. Silakan coba lagi atau gunakan Manual/RFID.",
                  );
                  return {
                    ok: false,
                    duplicate: syncRes.duplicate,
                    syncedToServer: false,
                    error: syncRes.error || "Gagal menyimpan transaksi ke server.",
                  };
                }

                toast.success(
                  `${res.transaction.participantName} tersimpan ke database (${res.transaction.statusKehadiran} via Scan Wajah).`,
                );
                return {
                  ok: true,
                  syncedToServer: syncRes.syncedToServer,
                  statusKehadiran: res.transaction.statusKehadiran,
                  waktuTap: res.transaction.waktuTap,
                };
              }}
              onFallbackToManual={async (student) => {
                if (!activeEvent) return;
                const res = recordUnifiedAttendance(actor, {
                  eventId: activeEvent.id,
                  participantId: student.id,
                  method: "MANUAL",
                  keterangan: "Manual Fallback dari Scan Wajah",
                  isOffline: !online,
                  allowBiometricFallback: true,
                });
                if (res.ok && res.transaction) {
                  const syncRes = await syncAttendanceTransactionToServer(actor, res.transaction);
                  if (syncRes.ok || syncRes.offline) {
                    recordFaceScanEvent({
                      kegiatanId: activeEvent.id,
                      sessionName: activeEvent.namaKegiatan,
                      kelompok: activeEvent.kelompokName || activeEvent.desaName || activeEvent.cakupan,
                      tanggal: activeEvent.tanggal,
                      matchedGenerusId: student.id,
                      statusResult: "manual_fallback",
                      scannedBy: actor.username,
                    });
                    toast.success(`${student.namaLengkap} dicatat via Manual Fallback.`);
                  } else {
                    rollbackLocalTransaction(res.transaction.idempotencyKey);
                    toast.error(syncRes.error || "Gagal menyinkronkan Manual Fallback.");
                  }
                  triggerRefresh();
                } else if (res.error) {
                  toast.error(res.error);
                }
              }}
              onSwitchToManualTab={() => setActiveTab("input")}
              onSwitchToRfidTab={() => setActiveTab("rfid")}
              onExitKiosk={() => {
                setAutoStartKioskCamera(false);
                setActiveTab("setup");
              }}
              onNavigateToReports={() => {
                setAutoStartKioskCamera(false);
                setActiveTab("log");
              }}
              onRefresh={triggerRefresh}
            />
          )}

          {activeTab === "log" && (
            <AttendanceDashboardAndReports
              actor={actor}
              events={scopedEvents}
              selectedEventId={activeEvent?.id || ""}
            />
          )}

          {activeTab === "monitoring" && isDaerahLevelActor(actor) && (
            <SuperadminMonitoringDashboard
              actor={actor}
              events={scopedEvents}
              onSelectEvent={(evtId) => {
                setSelectedEventId(evtId);
                setActiveTab("events");
              }}
              onRefresh={triggerRefresh}
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
