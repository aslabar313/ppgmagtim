import React, { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Lock, ScanFace, ShieldCheck, Trash2, UserCheck } from "lucide-react";
import { toast } from "sonner";
import { FaceAttendanceScanner } from "@/components/FaceAttendance/FaceAttendanceScanner";
import { FaceAttendanceDashboard } from "@/components/FaceAttendance/FaceAttendanceDashboard";
import type { Generus, Presensi } from "@/lib/mockData";
import {
  BIOMETRIC_CONSENT_NOTICE,
  getBiometricReadinessSummary,
  hasValidBiometricConsent,
  recordBiometricConsent,
  revokeAndEraseBiometricData,
} from "@/lib/presensi/facePrivacyAdapter";
import { updateFaceSystemConfig } from "@/lib/presensi/presensiService";
import type { PresensiActor } from "@/lib/presensi/rbac";
import type { AttendanceEvent } from "@/lib/presensi/types";

interface FaceAttendancePrivacyPanelProps {
  actor: PresensiActor;
  event: AttendanceEvent | undefined;
  selectedKelompok: string;
  activeDate: string;
  jenisPengajian: string;
  generusList: Generus[];
  presensiList: Presensi[];
  mode: "scan" | "manage";
  onRecordFaceAttendance: (studentId: string) => void;
  onFallbackToManual: (student: Generus) => void;
  onOpenEnrollmentModal: (student: Generus) => void;
  onSwitchToManualTab: () => void;
  onRefresh: () => void;
}

export function FaceAttendancePrivacyPanel({
  actor,
  event,
  selectedKelompok,
  activeDate,
  jenisPengajian,
  generusList,
  presensiList,
  mode,
  onRecordFaceAttendance,
  onFallbackToManual,
  onOpenEnrollmentModal,
  onSwitchToManualTab,
  onRefresh,
}: FaceAttendancePrivacyPanelProps) {
  const readiness = getBiometricReadinessSummary(actor);
  const [consentStudentId, setConsentStudentId] = useState("");
  const [consentedBy, setConsentedBy] = useState("");
  const [consentChecked, setConsentChecked] = useState(false);

  const isFaceEnabledOnEvent =
    Boolean(event?.enabledMethods.includes("FACE_RECOGNITION")) &&
    readiness.globalApproved &&
    Boolean(event?.faceRecognitionApproved);

  const handleConsentSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const res = recordBiometricConsent(actor, {
      generusId: consentStudentId,
      consentGiven: consentChecked,
      consentedBy,
    });
    if (!res.ok) {
      toast.error(res.error || "Gagal menyimpan persetujuan biometrik.");
      return;
    }
    toast.success("Persetujuan sukarela & retensi biometrik tercatat.");
    setConsentChecked(false);
    setConsentedBy("");
    onRefresh();
  };

  const handleToggleStagingApproval = () => {
    const res = updateFaceSystemConfig(actor, {
      faceRecognitionGlobalApproved: !readiness.globalApproved,
    });
    if (!res.ok) {
      toast.error(res.error || "Gagal mengubah status kesiapan Face Recognition.");
      return;
    }
    toast.success(
      res.config?.faceRecognitionGlobalApproved
        ? "Mode Uji Terbatas Face Recognition diaktifkan oleh Super Admin."
        : "Face Recognition dikunci kembali (Production Safe Gate).",
    );
    onRefresh();
  };

  const scopedStudents = generusList.filter(
    (g) => !selectedKelompok || g.namaKelompok === selectedKelompok,
  );

  return (
    <div className="space-y-4">
      <Card className="rounded-2xl border-slate-200 bg-slate-50">
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-sm font-black text-slate-800 flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
              Tata Kelola Privasi & Kesiapan Face Recognition (Tahap Lanjutan)
            </CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                className={`text-[10px] font-bold ${
                  readiness.globalApproved
                    ? "bg-amber-100 text-amber-800"
                    : "bg-slate-200 text-slate-700"
                }`}
              >
                {readiness.globalApproved
                  ? "Uji Terbatas Aktif"
                  : "Terkunci (Menunggu Uji Akurasi & Privasi)"}
              </Badge>
              {readiness.canConfigure && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-[11px] bg-white"
                  onClick={handleToggleStagingApproval}
                >
                  <Lock className="h-3 w-3 mr-1" />
                  {readiness.globalApproved
                    ? "Kunci Mode Produksi"
                    : "Aktifkan Uji Terbatas (Staging)"}
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-[11px] bg-white gap-1"
                onClick={onSwitchToManualTab}
              >
                <UserCheck className="h-3 w-3 text-emerald-600" />
                Fallback ke Manual / RFID
              </Button>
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

      {/* Persetujuan Sukarela & Penghapusan Data Biometrik */}
      <Card className="rounded-2xl border-slate-200">
        <CardHeader className="pb-2">
          <CardTitle className="text-xs font-black text-slate-800">
            Persetujuan Biometrik Sukarela & Hak Penghapusan Data
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <form
            onSubmit={handleConsentSubmit}
            className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs items-center"
          >
            <select
              value={consentStudentId}
              onChange={(e) => setConsentStudentId(e.target.value)}
              className="h-9 rounded-md border border-slate-200 px-2 bg-white"
              required
            >
              <option value="">-- Pilih Peserta --</option>
              {scopedStudents.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.namaLengkap}{" "}
                  {hasValidBiometricConsent(s.id) ? "[Consent Aktif]" : "[Belum Consent]"}
                </option>
              ))}
            </select>
            <Input
              value={consentedBy}
              onChange={(e) => setConsentedBy(e.target.value)}
              placeholder="Nama pemberi persetujuan (peserta/wali)"
              required
            />
            <label className="flex items-center gap-2 font-semibold text-slate-700">
              <input
                type="checkbox"
                checked={consentChecked}
                onChange={(e) => setConsentChecked(e.target.checked)}
              />
              Setuju sukarela
            </label>
            <div className="flex gap-1.5">
              <Button type="submit" size="sm" className="bg-emerald-600 text-white text-xs">
                Simpan Consent
              </Button>
              {consentStudentId && hasValidBiometricConsent(consentStudentId) && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="text-rose-700 border-rose-200 text-xs"
                  onClick={() => {
                    revokeAndEraseBiometricData(
                      actor,
                      consentStudentId,
                      "Pencabutan persetujuan peserta",
                    );
                    toast.success("Data biometrik dicabut & dihapus permanen.");
                    onRefresh();
                  }}
                >
                  <Trash2 className="h-3 w-3 mr-1" /> Hapus
                </Button>
              )}
            </div>
          </form>
        </CardContent>
      </Card>

      {mode === "scan" && !isFaceEnabledOnEvent ? (
        <div className="p-6 border border-dashed border-amber-300 bg-amber-50/60 rounded-2xl text-xs text-amber-900 space-y-2">
          <div className="font-black flex items-center gap-1.5">
            <ScanFace className="h-4 w-4 text-amber-700" />
            Pemindaian Face Recognition Belum Diaktifkan untuk Kegiatan Ini
          </div>
          <p>
            Sesuai standar keamanan biometrik, Face Recognition hanya dijalankan pada lingkungan uji
            terbatas yang telah disetujui Super Admin dan diaktifkan pada kegiatan terkait. Silakan
            gunakan <strong>Input Manual</strong> atau <strong>Scan RFID</strong>.
          </p>
        </div>
      ) : mode === "scan" ? (
        <FaceAttendanceScanner
          selectedKelompok={selectedKelompok}
          activeDate={activeDate}
          jenisPengajian={jenisPengajian}
          generusList={generusList}
          presensiList={presensiList}
          currentUser={actor.username}
          onRecordAttendance={(studentId) => {
            if (!hasValidBiometricConsent(studentId)) {
              toast.error(
                "Peserta belum memiliki persetujuan biometrik aktif. Gunakan Manual atau RFID.",
              );
              return;
            }
            onRecordFaceAttendance(studentId);
          }}
          onOpenManualModal={onFallbackToManual}
          onOpenEnrollmentModal={(student) => {
            if (!hasValidBiometricConsent(student.id)) {
              toast.error("Catat persetujuan sukarela terlebih dahulu sebelum registrasi wajah.");
              return;
            }
            onOpenEnrollmentModal(student);
          }}
        />
      ) : (
        <FaceAttendanceDashboard
          selectedKelompok={selectedKelompok}
          activeDate={activeDate}
          jenisPengajian={jenisPengajian}
          generusList={generusList}
          presensiList={presensiList}
          onOpenEnrollmentModal={(student) => {
            if (!hasValidBiometricConsent(student.id)) {
              toast.error("Catat persetujuan sukarela terlebih dahulu sebelum registrasi wajah.");
              return;
            }
            onOpenEnrollmentModal(student);
          }}
        />
      )}
    </div>
  );
}
