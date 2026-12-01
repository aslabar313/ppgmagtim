import React, { useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  BarChart3,
  Calendar,
  CreditCard,
  RefreshCw,
  ScanFace,
  UserCheck,
  Wifi,
  WifiOff,
} from "lucide-react";
import { toast } from "sonner";
import { getGenerus, getPresensi, type Generus } from "@/lib/mockData";
import { FaceEnrollmentDialog } from "@/components/FaceAttendance/FaceEnrollmentDialog";
import { EventAndActivityManager } from "@/components/Presensi/EventAndActivityManager";
import { ManualAttendanceView } from "@/components/Presensi/ManualAttendanceView";
import { RfidTerminalAndCardsView } from "@/components/Presensi/RfidTerminalAndCardsView";
import { AttendanceDashboardAndReports } from "@/components/Presensi/AttendanceDashboardAndReports";
import { FaceAttendancePrivacyPanel } from "@/components/Presensi/FaceAttendancePrivacyPanel";
import {
  fetchPresensiSnapshotFromServer,
  flushPendingAttendanceQueue,
  isBrowserOnline,
  syncAttendanceTransactionToServer,
  syncPresensiStateToServer,
} from "@/lib/presensi/presensiClient";
import {
  computeEventSummary,
  getPendingSyncTransactions,
  getPresensiStore,
  listScopedEvents,
  recordUnifiedAttendance,
} from "@/lib/presensi/presensiService";
import { getBrowserPresensiActor } from "@/lib/presensi/rbac";

interface PresensiPanelProps {
  userRole: string;
  initialMode?: "log" | "input" | "rfid" | "face" | "face_manage";
}

type PresensiTab = "events" | "input" | "rfid" | "face" | "face_manage" | "log";

export function PresensiPanel({ userRole, initialMode = "input" }: PresensiPanelProps) {
  const actor = useMemo(() => getBrowserPresensiActor(userRole), [userRole]);
  const [activeTab, setActiveTab] = useState<PresensiTab>(initialMode);
  const [refreshTick, setRefreshTick] = useState(0);
  const [online, setOnline] = useState(() => isBrowserOnline());
  const [syncing, setSyncing] = useState(false);

  // Face enrollment modal compatibility
  const [enrollmentDialogOpen, setEnrollmentDialogOpen] = useState(false);
  const [selectedStudentForEnrollment, setSelectedStudentForEnrollment] = useState<Generus | null>(
    null,
  );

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
  const [selectedEventId, setSelectedEventId] = useState<string>(
    scopedEvents.find((e) => e.status === "OPEN" || e.status === "IN_PROGRESS")?.id ||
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

  const eventSummary = useMemo(
    () => (activeEvent ? computeEventSummary(activeEvent) : null),
    [activeEvent, refreshTick],
  );

  const pendingSyncCount = useMemo(() => getPendingSyncTransactions().length, [refreshTick]);

  const legacyGenerus = useMemo(() => getGenerus() || [], [refreshTick]);
  const legacyPresensi = useMemo(() => getPresensi() || [], [refreshTick]);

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
            Satu identitas peserta (Database Generus), multi-metode (Manual, RFID, Face
            Recognition), dan sinkronisasi terpusat.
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
              <span className="text-xs font-black text-slate-700">Kegiatan Aktif:</span>
              <select
                value={activeEvent?.id || ""}
                onChange={(e) => setSelectedEventId(e.target.value)}
                className="h-9 rounded-xl border border-slate-200 px-3 text-xs font-bold bg-white min-w-[240px]"
              >
                {scopedEvents.length === 0 ? (
                  <option value="">Belum ada kegiatan pada wilayah Anda</option>
                ) : (
                  scopedEvents.map((evt) => (
                    <option key={evt.id} value={evt.id}>
                      [{evt.cakupan}] {evt.namaKegiatan} — {evt.tanggal} ({evt.status})
                    </option>
                  ))
                )}
              </select>
              {activeEvent && (
                <div className="flex flex-wrap gap-1">
                  {activeEvent.enabledMethods.map((m) => (
                    <Badge key={m} variant="secondary" className="text-[10px] font-mono">
                      {m}
                    </Badge>
                  ))}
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

      {/* Main Module Navigation Tabs */}
      <div className="flex flex-wrap gap-1.5 bg-slate-100 p-1.5 rounded-2xl border border-slate-200">
        <Button
          size="sm"
          variant={activeTab === "events" ? "default" : "ghost"}
          onClick={() => setActiveTab("events")}
          className="rounded-xl text-xs font-bold gap-1.5"
        >
          <Calendar className="h-3.5 w-3.5" /> Kegiatan & Metode
        </Button>
        <Button
          size="sm"
          variant={activeTab === "input" ? "default" : "ghost"}
          onClick={() => setActiveTab("input")}
          className="rounded-xl text-xs font-bold gap-1.5"
        >
          <UserCheck className="h-3.5 w-3.5" /> Input Manual & Koreksi
        </Button>
        <Button
          size="sm"
          variant={activeTab === "rfid" ? "default" : "ghost"}
          onClick={() => setActiveTab("rfid")}
          className="rounded-xl text-xs font-bold gap-1.5"
        >
          <CreditCard className="h-3.5 w-3.5" /> Terminal & Kartu RFID
        </Button>
        <Button
          size="sm"
          variant={activeTab === "face" || activeTab === "face_manage" ? "default" : "ghost"}
          onClick={() => setActiveTab("face")}
          className="rounded-xl text-xs font-bold gap-1.5"
        >
          <ScanFace className="h-3.5 w-3.5" /> Face Recognition (Staging)
        </Button>
        <Button
          size="sm"
          variant={activeTab === "log" ? "default" : "ghost"}
          onClick={() => setActiveTab("log")}
          className="rounded-xl text-xs font-bold gap-1.5"
        >
          <BarChart3 className="h-3.5 w-3.5" /> Dashboard & Laporan PDF/Excel
        </Button>
      </div>

      {/* Tab Content */}
      <Card className="rounded-2xl border-slate-200 shadow-sm">
        <CardContent className="p-4 sm:p-5">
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
              isOffline={!online}
              onRefresh={triggerRefresh}
            />
          )}

          {(activeTab === "face" || activeTab === "face_manage") && (
            <div className="space-y-4">
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant={activeTab === "face" ? "default" : "outline"}
                  onClick={() => setActiveTab("face")}
                  className="text-xs rounded-xl"
                >
                  Kamera Scan Wajah
                </Button>
                <Button
                  size="sm"
                  variant={activeTab === "face_manage" ? "default" : "outline"}
                  onClick={() => setActiveTab("face_manage")}
                  className="text-xs rounded-xl"
                >
                  Kelola Biometrik & Consent
                </Button>
              </div>
              <FaceAttendancePrivacyPanel
                actor={actor}
                event={activeEvent}
                selectedKelompok={activeEvent?.kelompokName || actor.kelompokName || ""}
                activeDate={activeEvent?.tanggal || new Date().toISOString().slice(0, 10)}
                jenisPengajian={activeEvent?.namaKegiatan || "Pengajian Kelompok"}
                generusList={legacyGenerus}
                presensiList={legacyPresensi}
                mode={activeTab === "face_manage" ? "manage" : "scan"}
                onRecordFaceAttendance={async (studentId) => {
                  if (!activeEvent) return;
                  const res = recordUnifiedAttendance(actor, {
                    eventId: activeEvent.id,
                    participantId: studentId,
                    method: "FACE_RECOGNITION",
                    isOffline: !online,
                  });
                  if (!res.ok || !res.transaction) {
                    toast.error(res.error || "Gagal mencatat presensi wajah.");
                    return;
                  }
                  toast.success(
                    `${res.transaction.participantName} tercatat via Face Recognition.`,
                  );
                  await syncAttendanceTransactionToServer(actor, res.transaction);
                  triggerRefresh();
                }}
                onFallbackToManual={async (student) => {
                  if (!activeEvent) return;
                  const res = recordUnifiedAttendance(actor, {
                    eventId: activeEvent.id,
                    participantId: student.id,
                    method: "MANUAL",
                    keterangan: "Manual Fallback dari Face Recognition",
                    isOffline: !online,
                    allowBiometricFallback: true,
                  });
                  if (res.ok && res.transaction) {
                    toast.success(`${student.namaLengkap} dicatat via Manual Fallback.`);
                    await syncAttendanceTransactionToServer(actor, res.transaction);
                    triggerRefresh();
                  } else if (res.error) {
                    toast.error(res.error);
                  }
                }}
                onOpenEnrollmentModal={(student) => {
                  setSelectedStudentForEnrollment(student);
                  setEnrollmentDialogOpen(true);
                }}
                onSwitchToManualTab={() => setActiveTab("input")}
                onRefresh={triggerRefresh}
              />
            </div>
          )}

          {activeTab === "log" && (
            <AttendanceDashboardAndReports
              actor={actor}
              events={scopedEvents}
              selectedEventId={activeEvent?.id || ""}
            />
          )}
        </CardContent>
      </Card>

      {selectedStudentForEnrollment && (
        <FaceEnrollmentDialog
          isOpen={enrollmentDialogOpen}
          onClose={() => {
            setEnrollmentDialogOpen(false);
            setSelectedStudentForEnrollment(null);
          }}
          generus={selectedStudentForEnrollment}
          currentUser={actor.username}
          onEnrolled={() => {
            setSelectedStudentForEnrollment(null);
            triggerRefresh();
          }}
        />
      )}
    </div>
  );
}
