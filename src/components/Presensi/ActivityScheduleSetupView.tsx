import React, { useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  ChevronRight,
  Clock,
  CreditCard,
  MapPin,
  Moon,
  Play,
  RotateCcw,
  ScanFace,
  Settings2,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import { toast } from "sonner";
import { getJakartaTodayIso } from "@/lib/jamaah/ageAndPeriod";
import { getJamaahStore } from "@/lib/jamaah/jamaahService";
import {
  findResumableSessionForActor,
  formatDateDDMMYYYY,
  getAllowedOrganizationScopesForActor,
  getPresensiStore,
  listScopedCatalogForActor,
  resolveEventTargetParticipants,
  splitCatalogPrimaryAndAdditional,
  validateScheduleDateAndTime,
} from "@/lib/presensi/presensiService";
import {
  saveEventOnServer,
  startAttendanceSessionOnServer,
  updateAttendanceSessionOnServer,
} from "@/lib/presensi/presensiClient";
import { isSuperadminAldi, type PresensiActor } from "@/lib/presensi/rbac";
import type {
  AttendanceEvent,
  AttendanceMethod,
  AttendanceSessionRecord,
  EventScope,
  MasterActivityType,
} from "@/lib/presensi/types";

interface ActivityScheduleSetupViewProps {
  actor: PresensiActor;
  onSessionStarted: (payload: {
    event: AttendanceEvent;
    session: AttendanceSessionRecord;
    method: AttendanceMethod;
  }) => void;
  onOpenMasterManager?: () => void;
  onRefresh: () => void;
}

const SCOPE_LABELS: Record<EventScope, string> = {
  KELOMPOK: "Kelompok",
  DESA: "Desa",
  DAERAH: "Daerah",
};

const METHOD_OPTIONS: {
  id: AttendanceMethod;
  label: string;
  desc: string;
  icon: typeof ScanFace;
}[] = [
  {
    id: "FACE_RECOGNITION",
    label: "Scan Wajah (AI Kiosk)",
    desc: "Buka Mode Perangkat Presensi Kamera & Suara",
    icon: ScanFace,
  },
  {
    id: "MANUAL",
    label: "Presensi Manual",
    desc: "Centang kehadiran Generus oleh petugas",
    icon: UserCheck,
  },
  {
    id: "RFID",
    label: "Presensi Kartu RFID",
    desc: "Pemindaian kartu santri/generus",
    icon: CreditCard,
  },
];

export function ActivityScheduleSetupView({
  actor,
  onSessionStarted,
  onOpenMasterManager,
  onRefresh,
}: ActivityScheduleSetupViewProps) {
  const jamaahStore = getJamaahStore();
  const allowedScopes = useMemo(() => getAllowedOrganizationScopesForActor(actor), [actor]);
  const [selectedScope, setSelectedScope] = useState<EventScope>(allowedScopes[0] || "KELOMPOK");
  const [desaName, setDesaName] = useState<string>(
    actor.desaName || jamaahStore.desas[0]?.nama || "",
  );
  const [kelompokName, setKelompokName] = useState<string>(
    actor.kelompokName || jamaahStore.kelompoks[0]?.namaKelompok || "",
  );

  // IMPORTANT: Never auto-select an activity name on entry. Admin must explicitly choose.
  const [selectedActivityId, setSelectedActivityId] = useState<string>("");
  const [showOtherActivities, setShowOtherActivities] = useState(false);

  const [tanggal, setTanggal] = useState<string>(() => getJakartaTodayIso());
  const [jamMulai, setJamMulai] = useState<string>("19:00");
  const [jamSelesai, setJamSelesai] = useState<string>("21:00");
  const [allowOvernight, setAllowOvernight] = useState<boolean>(false);
  const [lokasi, setLokasi] = useState<string>("");
  const [selectedMethod, setSelectedMethod] = useState<AttendanceMethod>("FACE_RECOGNITION");
  const [step, setStep] = useState<"FORM" | "CONFIRM">("FORM");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (allowedScopes.length > 0 && !allowedScopes.includes(selectedScope)) {
      setSelectedScope(allowedScopes[0]);
    }
  }, [allowedScopes, selectedScope]);

  const scopedCatalog = useMemo(
    () => listScopedCatalogForActor(actor, selectedScope),
    [actor, selectedScope],
  );
  const { primary: primaryActivities, additional: additionalActivities } = useMemo(
    () => splitCatalogPrimaryAndAdditional(scopedCatalog),
    [scopedCatalog],
  );

  const selectedActivity: MasterActivityType | undefined = useMemo(
    () => scopedCatalog.find((a) => a.id === selectedActivityId),
    [scopedCatalog, selectedActivityId],
  );

  useEffect(() => {
    if (selectedActivityId && !scopedCatalog.some((a) => a.id === selectedActivityId)) {
      setSelectedActivityId("");
    }
  }, [scopedCatalog, selectedActivityId]);

  const storeSnapshot = getPresensiStore();
  const resumableSession = findResumableSessionForActor(actor);
  const resumableEvent = resumableSession
    ? storeSnapshot.events.find((e) => e.id === resumableSession.kegiatanId)
    : undefined;

  const scheduleCheck = useMemo(
    () =>
      validateScheduleDateAndTime({
        tanggal,
        jamMulai,
        jamSelesai,
        allowOvernight,
      }),
    [tanggal, jamMulai, jamSelesai, allowOvernight],
  );

  const effectiveLokasi = useMemo(() => {
    if (lokasi.trim()) return lokasi.trim();
    if (selectedScope === "KELOMPOK" && kelompokName) return `Masjid ${kelompokName}`;
    if (selectedScope === "DESA" && desaName) return `Masjid ${desaName}`;
    return "Masjid Daerah Magetan Timur";
  }, [lokasi, selectedScope, kelompokName, desaName]);

  const canContinueToConfirm =
    Boolean(selectedActivity) && scheduleCheck.ok && allowedScopes.length > 0;

  const handleGoToConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedActivity) {
      toast.error("Silakan pilih salah satu kegiatan dari daftar terlebih dahulu.");
      return;
    }
    if (!scheduleCheck.ok) {
      toast.error(scheduleCheck.error || "Periksa kembali tanggal dan jam kegiatan.");
      return;
    }
    setStep("CONFIRM");
  };

  const handleStartPresence = async () => {
    if (!selectedActivity || !scheduleCheck.ok || !scheduleCheck.tanggal) {
      toast.error("Informasi kegiatan atau jadwal belum lengkap.");
      return;
    }
    setSubmitting(true);
    try {
      // Prevent accidental duplicate active/paused sessions for identical activity+date+scope
      const existingSameSession = findResumableSessionForActor(actor, {
        scope: selectedScope,
        activityTypeId: selectedActivity.id,
        tanggal: scheduleCheck.tanggal,
      });
      if (existingSameSession) {
        const existingEvt = getPresensiStore().events.find(
          (e) => e.id === existingSameSession.kegiatanId,
        );
        if (existingEvt) {
          toast.info(
            `Melanjutkan sesi aktif yang sudah ada (${existingSameSession.id}) agar tidak terjadi sesi ganda.`,
          );
          onSessionStarted({
            event: existingEvt,
            session: existingSameSession,
            method: existingSameSession.method || selectedMethod,
          });
          return;
        }
      }

      const evtRes = await saveEventOnServer(actor, {
        namaKegiatan: selectedActivity.nama,
        activityTypeId: selectedActivity.id,
        deskripsi: `Sesi ${selectedActivity.nama} (${formatDateDDMMYYYY(scheduleCheck.tanggal)} ${scheduleCheck.jamMulai}-${scheduleCheck.jamSelesai} WIB)`,
        tanggal: scheduleCheck.tanggal,
        tanggalSelesai: scheduleCheck.tanggalSelesai,
        waktuMulai: scheduleCheck.jamMulai!,
        waktuSelesai: scheduleCheck.jamSelesai!,
        isOvernight: Boolean(scheduleCheck.isOvernight),
        allowOvernight,
        toleransiMenit: selectedActivity.defaultToleransiMenit ?? 15,
        lokasi: effectiveLokasi,
        cakupan: selectedScope,
        desaName: selectedScope === "DESA" ? desaName : undefined,
        kelompokName: selectedScope === "KELOMPOK" ? kelompokName : undefined,
        penyelenggara:
          selectedScope === "KELOMPOK"
            ? kelompokName
            : selectedScope === "DESA"
              ? desaName
              : "PPG Daerah Magetan Timur",
        penanggungJawab: actor.username,
        sasaranKategori: ["Caberawit", "Pra Remaja", "Muda-mudi", "Usia Nikah", "Jama'ah Dewasa"],
        methodPreset: "ALL_METHODS",
        faceRecognitionApproved: true,
        status: "ACTIVE",
      });

      if (!evtRes.ok || !evtRes.data) {
        toast.error(evtRes.error || "Gagal membuat jadwal kegiatan.");
        return;
      }

      const sesRes = await startAttendanceSessionOnServer(actor, {
        eventId: evtRes.data.id,
        method: selectedMethod,
        initialStatus: "ACTIVE",
        deviceLabel:
          typeof navigator !== "undefined"
            ? `Perangkat Presensi (${navigator.platform || "Web"})`
            : "Perangkat Presensi Web",
      });

      if (!sesRes.ok || !sesRes.session) {
        toast.error("Gagal membuat ID sesi presensi unik.");
        return;
      }

      const targetsCount = resolveEventTargetParticipants(evtRes.data).length;
      toast.success(
        sesRes.resumed
          ? `Melanjutkan sesi ${sesRes.session.id} (${targetsCount} Generus sasaran).`
          : `Sesi presensi ${sesRes.session.id} dimulai (${targetsCount} Generus sasaran).`,
      );
      onRefresh();
      onSessionStarted({
        event: evtRes.data,
        session: sesRes.session,
        method: selectedMethod,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleResumeExisting = async () => {
    if (!resumableSession || !resumableEvent) return;
    const sesRes = await startAttendanceSessionOnServer(actor, {
      eventId: resumableEvent.id,
      method: resumableSession.method,
      initialStatus: "ACTIVE",
    });
    toast.success(`Melanjutkan sesi '${resumableEvent.namaKegiatan}' (${sesRes.session.id}).`);
    onRefresh();
    onSessionStarted({
      event: resumableEvent,
      session: sesRes.session,
      method: sesRes.session.method || "FACE_RECOGNITION",
    });
  };

  const handleCloseAbandonedSession = async () => {
    if (!resumableSession) return;
    await updateAttendanceSessionOnServer(actor, {
      sessionId: resumableSession.id,
      status: "ENDED",
      unrecognizedCount: resumableSession.unrecognizedCount,
    });
    toast.success(`Sesi ${resumableSession.id} ditutup.`);
    onRefresh();
  };

  const filteredKelompoks = useMemo(() => {
    if (!desaName) return jamaahStore.kelompoks;
    const d = jamaahStore.desas.find(
      (item) => item.nama.toLowerCase() === desaName.toLowerCase(),
    );
    return d ? jamaahStore.kelompoks.filter((k) => k.desaId === d.id) : jamaahStore.kelompoks;
  }, [jamaahStore.kelompoks, jamaahStore.desas, desaName]);

  return (
    <div className="space-y-4 max-w-3xl mx-auto">
      {/* RESUME OPEN SESSION BANNER */}
      {resumableSession && resumableEvent && (
        <Card className="rounded-2xl border-emerald-300 bg-emerald-50/80 shadow-sm">
          <CardContent className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Badge className="bg-emerald-600 text-white text-[10px] font-black">
                  Sesi Masih Berjalan ({resumableSession.status === "PAUSED" ? "Dijeda" : "Berlangsung"})
                </Badge>
                <span className="text-[11px] font-mono text-emerald-800">
                  {resumableSession.id}
                </span>
              </div>
              <div className="text-sm font-black text-slate-900">
                {resumableSession.namaKegiatanSnapshot || resumableEvent.namaKegiatan}
              </div>
              <div className="text-xs text-slate-700 flex flex-wrap gap-x-3 gap-y-0.5">
                <span>Tingkat: {SCOPE_LABELS[resumableEvent.cakupan]}</span>
                {resumableEvent.kelompokName && <span>Kelompok: {resumableEvent.kelompokName}</span>}
                {resumableEvent.desaName && <span>Desa: {resumableEvent.desaName}</span>}
                <span>Tanggal: {formatDateDDMMYYYY(resumableEvent.tanggal)}</span>
                <span>
                  Jam: {resumableEvent.waktuMulai} - {resumableEvent.waktuSelesai} WIB
                </span>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 shrink-0">
              <Button
                type="button"
                onClick={handleResumeExisting}
                className="h-11 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs px-4 gap-1.5"
              >
                <RotateCcw className="w-4 h-4" />
                Lanjutkan Sesi Ini
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={handleCloseAbandonedSession}
                className="h-11 rounded-xl border-rose-200 text-rose-700 hover:bg-rose-50 text-xs font-bold"
              >
                Akhiri Sesi Lama
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {step === "FORM" ? (
        <form onSubmit={handleGoToConfirm} className="space-y-4">
          {/* Header card */}
          <Card className="rounded-2xl border-slate-200 shadow-sm">
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base sm:text-lg font-black text-slate-900">
                    Pengaturan Kegiatan &amp; Jadwal Presensi
                  </CardTitle>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Pilih kegiatan sesuai peran Anda ({actor.rawRole} • {actor.scopeLabel}), tentukan
                    tanggal dan jam (WIB), lalu konfirmasi sebelum membuka kamera.
                  </p>
                </div>
                {isSuperadminAldi(actor) && onOpenMasterManager && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={onOpenMasterManager}
                    className="rounded-xl text-xs font-bold gap-1.5 border-indigo-200 text-indigo-700 hover:bg-indigo-50"
                  >
                    <Settings2 className="w-3.5 h-3.5" />
                    Manajemen Master Kegiatan
                  </Button>
                )}
              </div>
            </CardHeader>

            <CardContent className="space-y-5">
              {/* SCOPE & WILAYAH SELECTOR (locked for non-superadmin) */}
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-black uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                    Wilayah &amp; Tingkat Kegiatan
                  </span>
                  <Badge variant="outline" className="text-[10px] font-bold bg-white">
                    {actor.rawRole}
                  </Badge>
                </div>

                {allowedScopes.length > 1 ? (
                  <div className="grid grid-cols-3 gap-2">
                    {allowedScopes.map((sc) => (
                      <button
                        key={sc}
                        type="button"
                        onClick={() => setSelectedScope(sc)}
                        className={`h-10 rounded-xl text-xs font-bold border transition-all ${
                          selectedScope === sc
                            ? "bg-slate-900 text-white border-slate-900 shadow-sm"
                            : "bg-white text-slate-700 border-slate-200 hover:bg-slate-100"
                        }`}
                      >
                        {SCOPE_LABELS[sc]}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="text-xs font-bold text-slate-800">
                    Tingkat {SCOPE_LABELS[selectedScope]} — {actor.scopeLabel}
                  </div>
                )}

                {actor.roleLevel === "SUPERADMIN" && selectedScope === "DESA" && (
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      Pilih Desa
                    </label>
                    <select
                      value={desaName}
                      onChange={(e) => setDesaName(e.target.value)}
                      className="w-full h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium"
                    >
                      {jamaahStore.desas.map((d) => (
                        <option key={d.id} value={d.nama}>
                          {d.nama}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {actor.roleLevel === "SUPERADMIN" && selectedScope === "KELOMPOK" && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">
                        Desa
                      </label>
                      <select
                        value={desaName}
                        onChange={(e) => {
                          const nextDesa = e.target.value;
                          setDesaName(nextDesa);
                          const dObj = jamaahStore.desas.find((x) => x.nama === nextDesa);
                          const firstKlp = dObj
                            ? jamaahStore.kelompoks.find((k) => k.desaId === dObj.id)
                            : undefined;
                          if (firstKlp) setKelompokName(firstKlp.namaKelompok);
                        }}
                        className="w-full h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium"
                      >
                        {jamaahStore.desas.map((d) => (
                          <option key={d.id} value={d.nama}>
                            {d.nama}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">
                        Kelompok
                      </label>
                      <select
                        value={kelompokName}
                        onChange={(e) => setKelompokName(e.target.value)}
                        className="w-full h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium"
                      >
                        {filteredKelompoks.map((k) => (
                          <option key={k.id} value={k.namaKelompok}>
                            {k.namaKelompok}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}
              </div>

              {/* STEP 1: ACTIVITY PICKER */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-black uppercase tracking-wide text-slate-800">
                    1. Pilih Nama Kegiatan <span className="text-rose-600">*</span>
                  </label>
                  <span className="text-[11px] text-slate-500">
                    {primaryActivities.length} Utama • {additionalActivities.length} Lainnya
                  </span>
                </div>

                {/* Accessible Native Select Dropdown (Mobile-friendly) */}
                <select
                  aria-label="Pilih Nama Kegiatan"
                  value={selectedActivityId}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === "__OTHER_GROUP__") {
                      setShowOtherActivities(true);
                      return;
                    }
                    setSelectedActivityId(val);
                    const picked = scopedCatalog.find((a) => a.id === val);
                    if (picked?.isAdditional) setShowOtherActivities(true);
                  }}
                  className="w-full h-12 rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="">-- Wajib Pilih Kegiatan --</option>
                  <optgroup label={`Kegiatan Utama (${SCOPE_LABELS[selectedScope]})`}>
                    {primaryActivities.map((act) => (
                      <option key={act.id} value={act.id}>
                        {act.nama}
                      </option>
                    ))}
                  </optgroup>
                  {additionalActivities.length > 0 && (
                    <optgroup label="Kegiatan Lainnya (Disetujui Superadmin Aldi)">
                      {additionalActivities.map((act) => (
                        <option key={act.id} value={act.id}>
                          {act.nama}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>

                {/* Touch-friendly quick pills for Utama + Kegiatan Lainnya toggle */}
                <div className="space-y-2">
                  <div className="flex flex-wrap gap-2">
                    {primaryActivities.map((act) => {
                      const active = selectedActivityId === act.id;
                      return (
                        <button
                          key={act.id}
                          type="button"
                          onClick={() => setSelectedActivityId(act.id)}
                          className={`min-h-[42px] px-3.5 py-2 rounded-xl text-xs font-bold border text-left transition-all ${
                            active
                              ? "bg-emerald-600 text-white border-emerald-600 shadow-sm"
                              : "bg-white text-slate-700 border-slate-200 hover:border-emerald-300 hover:bg-emerald-50/40"
                          }`}
                        >
                          {act.nama}
                        </button>
                      );
                    })}
                    {additionalActivities.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowOtherActivities((v) => !v)}
                        className={`min-h-[42px] px-3.5 py-2 rounded-xl text-xs font-bold border transition-all ${
                          showOtherActivities || selectedActivity?.isAdditional
                            ? "bg-indigo-600 text-white border-indigo-600"
                            : "bg-slate-100 text-slate-700 border-slate-300 hover:bg-slate-200"
                        }`}
                      >
                        Kegiatan Lainnya ({additionalActivities.length})
                      </button>
                    )}
                  </div>

                  {(showOtherActivities || selectedActivity?.isAdditional) &&
                    additionalActivities.length > 0 && (
                      <div className="p-3 rounded-xl bg-indigo-50/60 border border-indigo-200 space-y-2">
                        <div className="text-[11px] font-bold text-indigo-900">
                          Daftar Kegiatan Lainnya (Ditetapkan Super Admin Aldi):
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {additionalActivities.map((act) => {
                            const active = selectedActivityId === act.id;
                            return (
                              <button
                                key={act.id}
                                type="button"
                                onClick={() => setSelectedActivityId(act.id)}
                                className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${
                                  active
                                    ? "bg-indigo-600 text-white border-indigo-600 shadow-sm"
                                    : "bg-white text-indigo-900 border-indigo-200 hover:bg-indigo-100"
                                }`}
                              >
                                {act.nama}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                </div>
              </div>

              {/* STEP 2: DATE & TIME SCHEDULE (WIB) */}
              <div className="space-y-3 pt-2 border-t border-slate-200">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-black uppercase tracking-wide text-slate-800">
                    2. Tanggal &amp; Jam Kegiatan (WIB / Asia/Jakarta) <span className="text-rose-600">*</span>
                  </label>
                  <Badge className="bg-slate-100 text-slate-700 text-[10px] font-bold border border-slate-200">
                    Tampilan: {formatDateDDMMYYYY(tanggal)}
                  </Badge>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Tanggal Kegiatan ({formatDateDDMMYYYY(tanggal)})
                    </label>
                    <div className="relative">
                      <Calendar className="w-4 h-4 text-slate-400 absolute left-3 top-3.5 pointer-events-none" />
                      <Input
                        type="date"
                        value={tanggal}
                        onChange={(e) => setTanggal(e.target.value)}
                        required
                        className="h-11 pl-9 rounded-xl font-bold text-sm"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Jam Mulai (24 Jam WIB)
                    </label>
                    <div className="relative">
                      <Clock className="w-4 h-4 text-slate-400 absolute left-3 top-3.5 pointer-events-none" />
                      <Input
                        type="time"
                        value={jamMulai}
                        onChange={(e) => setJamMulai(e.target.value)}
                        required
                        className="h-11 pl-9 rounded-xl font-bold text-sm"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Jam Selesai (24 Jam WIB)
                    </label>
                    <div className="relative">
                      <Clock className="w-4 h-4 text-slate-400 absolute left-3 top-3.5 pointer-events-none" />
                      <Input
                        type="time"
                        value={jamSelesai}
                        onChange={(e) => setJamSelesai(e.target.value)}
                        required
                        className="h-11 pl-9 rounded-xl font-bold text-sm"
                      />
                    </div>
                  </div>
                </div>

                <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer select-none py-1">
                  <input
                    type="checkbox"
                    checked={allowOvernight}
                    onChange={(e) => setAllowOvernight(e.target.checked)}
                    className="w-4 h-4 rounded accent-indigo-600"
                  />
                  <Moon className="w-3.5 h-3.5 text-indigo-600" />
                  <span>
                    Kegiatan melewati tengah malam (selesai pada tanggal{" "}
                    <strong>
                      {formatDateDDMMYYYY(
                        validateScheduleDateAndTime({
                          tanggal,
                          jamMulai,
                          jamSelesai,
                          allowOvernight: true,
                        }).tanggalSelesai || tanggal,
                      )}
                    </strong>
                    )
                  </span>
                </label>

                {!scheduleCheck.ok && (
                  <div className="flex items-center gap-2 rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-800 font-semibold">
                    <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                    {scheduleCheck.error}
                  </div>
                )}

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Lokasi Pelaksanaan (Opsional)
                  </label>
                  <div className="relative">
                    <MapPin className="w-4 h-4 text-slate-400 absolute left-3 top-3.5 pointer-events-none" />
                    <Input
                      value={lokasi}
                      onChange={(e) => setLokasi(e.target.value)}
                      placeholder={effectiveLokasi}
                      className="h-11 pl-9 rounded-xl text-sm"
                    />
                  </div>
                </div>
              </div>

              {/* METHOD SELECTOR (Default Scan Wajah) */}
              <div className="space-y-2 pt-2 border-t border-slate-200">
                <label className="block text-xs font-black uppercase tracking-wide text-slate-800">
                  3. Metode Presensi yang Akan Dibuka
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {METHOD_OPTIONS.map((opt) => {
                    const Icon = opt.icon;
                    const active = selectedMethod === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setSelectedMethod(opt.id)}
                        className={`p-3 rounded-xl border text-left transition-all flex items-start gap-2.5 ${
                          active
                            ? "bg-emerald-50 border-emerald-500 ring-1 ring-emerald-500"
                            : "bg-white border-slate-200 hover:bg-slate-50"
                        }`}
                      >
                        <Icon
                          className={`w-4 h-4 mt-0.5 shrink-0 ${
                            active ? "text-emerald-700" : "text-slate-500"
                          }`}
                        />
                        <div>
                          <div className="text-xs font-black text-slate-900">{opt.label}</div>
                          <div className="text-[10px] text-slate-500">{opt.desc}</div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <Button
                type="submit"
                disabled={!canContinueToConfirm}
                className="w-full h-12 rounded-2xl bg-slate-900 hover:bg-slate-800 text-white font-black text-sm gap-2 shadow-sm"
              >
                Lanjutkan ke Konfirmasi Kegiatan
                <ChevronRight className="w-4 h-4" />
              </Button>
            </CardContent>
          </Card>
        </form>
      ) : (
        /* CONFIRMATION VIEW BEFORE CAMERA OPENS */
        <Card className="rounded-2xl border-emerald-300 shadow-md overflow-hidden">
          <CardHeader className="bg-slate-900 text-white pb-4">
            <div className="text-[11px] font-black uppercase tracking-widest text-emerald-400">
              Konfirmasi Jadwal Sesi Presensi
            </div>
            <CardTitle className="text-lg sm:text-xl font-black text-white">
              {selectedActivity?.nama}
            </CardTitle>
            <p className="text-xs text-slate-300">
              Periksa detail kegiatan berikut sebelum sistem membuat ID sesi dan membuka mode
              perangkat presensi.
            </p>
          </CardHeader>
          <CardContent className="p-4 sm:p-6 space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-slate-500 text-[10px] uppercase font-bold">Nama Kegiatan</div>
                <div className="font-black text-slate-900 text-sm mt-0.5">
                  {selectedActivity?.nama}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-slate-500 text-[10px] uppercase font-bold">Tingkat Kegiatan</div>
                <div className="font-black text-slate-900 text-sm mt-0.5">
                  {SCOPE_LABELS[selectedScope]}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-slate-500 text-[10px] uppercase font-bold">Desa / Kelompok</div>
                <div className="font-black text-slate-900 text-sm mt-0.5">
                  {selectedScope === "KELOMPOK"
                    ? `${kelompokName} (${desaName || "-"})`
                    : selectedScope === "DESA"
                      ? desaName
                      : "Daerah Magetan Timur"}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-slate-500 text-[10px] uppercase font-bold">Tanggal Kegiatan</div>
                <div className="font-black text-slate-900 text-sm mt-0.5">
                  {formatDateDDMMYYYY(scheduleCheck.tanggal)}
                  {scheduleCheck.isOvernight && scheduleCheck.tanggalSelesai
                    ? ` s/d ${formatDateDDMMYYYY(scheduleCheck.tanggalSelesai)}`
                    : ""}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-slate-500 text-[10px] uppercase font-bold">Jam Pelaksanaan (WIB)</div>
                <div className="font-black text-slate-900 text-sm mt-0.5 font-mono">
                  {scheduleCheck.jamMulai} - {scheduleCheck.jamSelesai} WIB
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-slate-500 text-[10px] uppercase font-bold">Admin Pembuat Sesi</div>
                <div className="font-black text-slate-900 text-sm mt-0.5">
                  {actor.username} ({actor.rawRole})
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs text-emerald-900 font-semibold">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>
                Metode aktif:{" "}
                <strong>
                  {METHOD_OPTIONS.find((m) => m.id === selectedMethod)?.label || selectedMethod}
                </strong>{" "}
                • Lokasi: <strong>{effectiveLokasi}</strong>
              </span>
            </div>

            <div className="flex flex-col-reverse sm:flex-row gap-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => setStep("FORM")}
                disabled={submitting}
                className="h-12 rounded-2xl font-bold text-xs sm:flex-1"
              >
                Kembali Ubah Jadwal
              </Button>
              <Button
                type="button"
                onClick={handleStartPresence}
                disabled={submitting}
                className="h-12 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-sm gap-2 sm:flex-[2] shadow-md"
              >
                <Play className="w-4 h-4" />
                {submitting ? "Menyiapkan Sesi Presensi..." : "MULAI PRESENSI"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
