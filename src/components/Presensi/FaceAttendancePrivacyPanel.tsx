import React, { useMemo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Lock, ScanFace, ShieldCheck, Trash2, UserCheck } from "lucide-react";
import { toast } from "sonner";
import { type FaceAttendanceRecordOutcome } from "@/components/FaceAttendance/FaceAttendanceScanner";
import { FaceAttendanceKiosk } from "@/components/FaceAttendance/FaceAttendanceKiosk";
import {
  BIOMETRIC_CONSENT_NOTICE,
  getBiometricReadinessSummary,
  hasValidBiometricConsent,
  revokeAndEraseBiometricData,
} from "@/lib/presensi/facePrivacyAdapter";
import {
  createOrUpdateEvent,
  getEnrichedParticipantsPool,
  resolveEventTargetParticipants,
  updateFaceSystemConfig,
} from "@/lib/presensi/presensiService";
import {
  canActorAccessKelompok,
  canActorOperateEventAttendance,
  type PresensiActor,
} from "@/lib/presensi/rbac";
import { normalizeEventStatus, type AttendanceEvent, type AttendanceSessionRecord, type AttendanceTransaction } from "@/lib/presensi/types";
import type { JamaahEnriched } from "@/lib/jamaah/types";
import { getFaceRegistrationStatus } from "@/lib/faceStorage";

interface FaceAttendancePrivacyPanelProps {
  actor: PresensiActor;
  event: AttendanceEvent | undefined;
  activeSession?: AttendanceSessionRecord;
  autoStartCamera?: boolean;
  transactions: AttendanceTransaction[];
  isOnline?: boolean;
  onRecordFaceAttendance: (
    studentId: string,
    meta: {
      confidence: number;
      livenessScore: number;
      livenessVerified: boolean;
      sessionId?: string;
      deviceInfo?: string;
    },
  ) => Promise<FaceAttendanceRecordOutcome>;
  onFallbackToManual: (student: JamaahEnriched) => Promise<void>;
  onSwitchToManualTab: () => void;
  onSwitchToRfidTab?: () => void;
  onRequireScheduleSetup?: () => void;
  onExitKiosk?: () => void;
  onNavigateToReports?: () => void;
  onRefresh: () => void;
}

export function FaceAttendancePrivacyPanel({
  actor,
  event,
  activeSession,
  autoStartCamera = false,
  transactions,
  isOnline = true,
  onRecordFaceAttendance,
  onFallbackToManual,
  onSwitchToManualTab,
  onSwitchToRfidTab,
  onRequireScheduleSetup,
  onExitKiosk,
  onNavigateToReports,
  onRefresh,
}: FaceAttendancePrivacyPanelProps) {
  const readiness = getBiometricReadinessSummary(actor);
  const [showPrivacyControls, setShowPrivacyControls] = useState(false);

  const targetParticipants = useMemo(() => {
    if (event) return resolveEventTargetParticipants(event);
    return getEnrichedParticipantsPool().filter(
      (j) =>
        (j.statusJamaah === "Aktif" || !j.statusJamaah) &&
        canActorAccessKelompok(actor, j.namaKelompok, j.namaDesa),
    );
  }, [event, actor]);

  const normalizedEventStatus = event ? normalizeEventStatus(event.status) : null;
  const canOperateThisEvent = event ? canActorOperateEventAttendance(actor, event) : false;
  const isEventClosedOrDraft =
    normalizedEventStatus === "DRAFT" ||
    normalizedEventStatus === "COMPLETED" ||
    normalizedEventStatus === "CANCELLED";

  const isFaceEnabledOnEvent =
    Boolean(event) &&
    canOperateThisEvent &&
    !isEventClosedOrDraft &&
    Boolean(event?.enabledMethods.includes("FACE_RECOGNITION")) &&
    readiness.globalApproved &&
    Boolean(event?.faceRecognitionApproved);

  const handleToggleGlobalApproval = () => {
    const res = updateFaceSystemConfig(actor, {
      faceRecognitionGlobalApproved: !readiness.globalApproved,
    });
    if (!res.ok) {
      toast.error(res.error || "Gagal mengubah status kesiapan Scan Wajah.");
      return;
    }
    toast.success(
      res.config?.faceRecognitionGlobalApproved
        ? "Metode Scan Wajah diaktifkan secara global oleh Super Admin."
        : "Scan Wajah dikunci kembali (Production Safe Gate).",
    );
    onRefresh();
  };

  const handleEnableForCurrentEvent = () => {
    if (!event) return;
    const res = createOrUpdateEvent(actor, {
      id: event.id,
      namaKegiatan: event.namaKegiatan,
      activityTypeId: event.activityTypeId,
      deskripsi: event.deskripsi,
      tanggal: event.tanggal,
      waktuMulai: event.waktuMulai,
      waktuSelesai: event.waktuSelesai,
      toleransiMenit: event.toleransiMenit,
      lokasi: event.lokasi,
      cakupan: event.cakupan,
      desaName: event.desaName,
      kelompokName: event.kelompokName,
      penanggungJawab: event.penanggungJawab,
      sasaranKategori: event.sasaranKategori,
      methodPreset: "ALL_METHODS",
      faceRecognitionApproved: true,
      allowedDeviceIds: event.allowedDeviceIds,
      status: event.status,
    });
    if (!res.ok) {
      toast.error(res.error || "Gagal mengaktifkan Scan Wajah pada kegiatan ini.");
      return;
    }
    toast.success(`Metode Scan Wajah diaktifkan untuk '${event.namaKegiatan}'.`);
    onRefresh();
  };

  return (
    <div className="space-y-4">
      {(!isFaceEnabledOnEvent || readiness.canConfigure) && (
        <Card className="rounded-2xl border-slate-200 bg-slate-50">
          <CardHeader className="pb-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-sm font-black text-slate-800 flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-600" />
                Metode Scan Wajah — Tata Kelola Biometrik &amp; Keamanan
              </CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  className={`text-[10px] font-bold ${
                    readiness.globalApproved
                      ? "bg-emerald-100 text-emerald-800"
                      : "bg-slate-200 text-slate-700"
                  }`}
                >
                  {readiness.globalApproved
                    ? "Scan Wajah Siap Digunakan"
                    : "Dinonaktifkan Global oleh Superadmin"}
                </Badge>
                {readiness.canConfigure && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-[11px] bg-white"
                    onClick={handleToggleGlobalApproval}
                  >
                    <Lock className="h-3 w-3 mr-1" />
                    {readiness.globalApproved ? "Kunci Global" : "Aktifkan Scan Wajah"}
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 text-[11px] bg-white"
                  onClick={() => setShowPrivacyControls((v) => !v)}
                >
                  {showPrivacyControls ? "Tutup Status Consent" : "Status Consent & Retensi"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 text-[11px] bg-white gap-1"
                  onClick={onSwitchToManualTab}
                >
                  <UserCheck className="h-3 w-3 text-emerald-600" />
                  Fallback Manual
                </Button>
                {onSwitchToRfidTab && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-[11px] bg-white gap-1"
                    onClick={onSwitchToRfidTab}
                  >
                    Fallback RFID
                  </Button>
                )}
              </div>
            </div>
          </CardHeader>
          <CardContent className="text-xs text-slate-600 space-y-2">
            <p>{BIOMETRIC_CONSENT_NOTICE}</p>
            <div className="flex flex-wrap gap-3 text-[11px] font-semibold">
              <span>Ambang Keyakinan: {(readiness.confidenceThreshold * 100).toFixed(0)}%</span>
              <span>Liveness Detection: {readiness.requireLiveness ? "Wajib" : "Opsional"}</span>
              <span>Retensi Default: {readiness.retentionDays} hari</span>
              <span>Persetujuan Aktif: {readiness.activeConsents}</span>
            </div>
          </CardContent>
        </Card>
      )}

      {showPrivacyControls && (
        <Card className="rounded-2xl border-slate-200">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-black text-slate-800">
              Status Persetujuan &amp; Hak Hapus Biometrik Peserta Sasaran (Registrasi dilakukan di
              Database &rarr; Tambah / Edit Data Generus)
            </CardTitle>
          </CardHeader>
          <CardContent className="max-h-56 overflow-y-auto divide-y divide-slate-100 text-xs">
            {targetParticipants.length === 0 ? (
              <p className="text-slate-400 py-2">Tidak ada peserta sasaran pada wilayah ini.</p>
            ) : (
              targetParticipants.map((p) => {
                const consentOk = hasValidBiometricConsent(p.id);
                const faceStatus = getFaceRegistrationStatus(p.id);
                return (
                  <div key={p.id} className="py-2 flex items-center justify-between gap-2">
                    <div>
                      <span className="font-bold text-slate-800">{p.namaLengkap}</span>
                      <span className="text-[11px] text-slate-500 ml-2">
                        {p.namaKelompok} • Status Wajah: {faceStatus}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Badge
                        variant="outline"
                        className={
                          consentOk
                            ? "bg-emerald-50 text-emerald-700 border-emerald-200 text-[10px]"
                            : "text-slate-500 text-[10px]"
                        }
                      >
                        {consentOk ? "Consent Aktif" : "Belum Consent"}
                      </Badge>
                      {(consentOk || faceStatus === "BERHASIL_TERDAFTAR") && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 text-[10px] text-rose-700 border-rose-200"
                          onClick={() => {
                            const res = revokeAndEraseBiometricData(
                              actor,
                              p.id,
                              "Pencabutan persetujuan peserta dari panel Presensi",
                            );
                            if (res.ok) {
                              toast.success(`Data biometrik ${p.namaLengkap} dihapus permanen.`);
                              onRefresh();
                            } else {
                              toast.error(res.error || "Gagal mencabut data biometrik.");
                            }
                          }}
                        >
                          <Trash2 className="h-3 w-3 mr-1" /> Cabut
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>
      )}

      {!event ? (
        <div className="p-6 border border-dashed border-slate-300 bg-slate-50 rounded-2xl text-xs text-slate-700">
          Pilih atau buat kegiatan terlebih dahulu di tab <strong>Kegiatan &amp; Metode</strong>{" "}
          sebelum menjalankan pemindaian wajah.
        </div>
      ) : !canOperateThisEvent ? (
        <div className="p-6 border border-dashed border-rose-300 bg-rose-50/70 rounded-2xl text-xs text-rose-900 space-y-2">
          <div className="font-black">Akses Scan Wajah Dibatasi</div>
          <p>
            Peran Anda ({actor.rawRole}) tidak memiliki izin mengoperasikan kamera presensi pada
            kegiatan &ldquo;{event.namaKegiatan}&rdquo;.
          </p>
        </div>
      ) : isEventClosedOrDraft ? (
        <div className="p-6 border border-dashed border-amber-300 bg-amber-50/70 rounded-2xl text-xs text-amber-900 space-y-2">
          <div className="font-black">
            Kegiatan Berstatus {normalizedEventStatus} — Kamera Scan Wajah Tidak Dibuka
          </div>
          <p>
            {normalizedEventStatus === "DRAFT"
              ? "Aktifkan kegiatan terlebih dahulu (READY / ACTIVE) pada tab Kegiatan & Metode sebelum memulai pemindaian wajah."
              : "Kegiatan sudah selesai atau dibatalkan. Gunakan menu Koreksi Data jika ada revisi presensi."}
          </p>
        </div>
      ) : !isFaceEnabledOnEvent ? (
        <div className="p-6 border border-dashed border-amber-300 bg-amber-50/60 rounded-2xl text-xs text-amber-900 space-y-3">
          <div className="font-black flex items-center gap-1.5">
            <ScanFace className="h-4 w-4 text-amber-700" />
            Metode Scan Wajah Belum Diaktifkan pada Kegiatan &ldquo;{event.namaKegiatan}&rdquo;
          </div>
          <p>
            {!readiness.globalApproved
              ? "Super Admin menonaktifkan Scan Wajah secara global. Gunakan Presensi Manual / RFID atau aktifkan kembali di pengaturan."
              : "Kegiatan ini belum mengaktifkan metode Scan Wajah. Aktifkan metode Scan Wajah untuk kegiatan ini atau gunakan Presensi Manual / RFID."}
          </p>
          {readiness.globalApproved && actor.permissions.canManageEvents && (
            <Button
              type="button"
              size="sm"
              onClick={handleEnableForCurrentEvent}
              className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs rounded-xl"
            >
              Aktifkan Scan Wajah untuk Kegiatan Ini
            </Button>
          )}
        </div>
      ) : !activeSession || activeSession.kegiatanId !== event.id || activeSession.status === "ENDED" ? (
        <div className="p-6 border border-dashed border-indigo-300 bg-indigo-50/70 rounded-2xl text-xs text-indigo-950 space-y-3">
          <div className="font-black flex items-center gap-1.5 text-sm">
            <ScanFace className="h-4 w-4 text-indigo-700" />
            Atur Kegiatan &amp; Jadwal Sebelum Membuka Kamera Presensi
          </div>
          <p>
            Sesuai alur resmi PPG Magtim, admin wajib memilih jenis kegiatan, tanggal, serta jam
            mulai dan selesai lalu menekan tombol <strong>MULAI PRESENSI</strong> sebelum kamera
            pemindaian wajah diaktifkan.
          </p>
          {onRequireScheduleSetup && (
            <Button
              type="button"
              onClick={onRequireScheduleSetup}
              className="h-11 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black px-4"
            >
              Pilih Kegiatan &amp; Jadwal Sekarang
            </Button>
          )}
        </div>
      ) : (
        <FaceAttendanceKiosk
          actor={actor}
          event={event}
          initialSession={activeSession}
          autoStartCamera={autoStartCamera}
          targetParticipants={targetParticipants}
          eventTransactions={transactions}
          confidenceThreshold={readiness.confidenceThreshold}
          requireLiveness={readiness.requireLiveness}
          isOnline={isOnline}
          onRecordAttendance={async (studentId, meta) => {
            if (!hasValidBiometricConsent(studentId)) {
              const errMsg =
                "Peserta belum memiliki persetujuan biometrik aktif. Gunakan Presensi Manual atau RFID.";
              toast.error(errMsg);
              return { ok: false, error: errMsg };
            }
            return onRecordFaceAttendance(studentId, meta);
          }}
          onFallbackToManual={onFallbackToManual}
          onExitKiosk={onExitKiosk}
          onNavigateToReports={onNavigateToReports}
          onRefresh={onRefresh}
        />
      )}
    </div>
  );
}
