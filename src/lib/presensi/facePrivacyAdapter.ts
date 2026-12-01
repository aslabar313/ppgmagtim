// ============================================================================
// PRIVACY-SAFE BIOMETRIC & FACE RECOGNITION GOVERNANCE LAYER
// Menegakkan persetujuan sukarela, kebijakan retensi, hak hapus (right to
// erasure), audit trail akses biometrik, dan wajib fallback non-biometrik.
// ============================================================================

import { loadData, saveData } from "../mockDataHelper";
import { getJakartaTodayIso } from "../jamaah/ageAndPeriod";
import { canActorAccessKelompok, type PresensiActor } from "./rbac";
import {
  getEnrichedParticipantsPool,
  getPresensiStore,
  savePresensiStore,
} from "./presensiService";
import type { BiometricPrivacyRecord, PresensiAuditAction } from "./types";

const FACE_ENROLLMENTS_KEY = "sim_tpq_face_enrollments";
const FACE_TEMPLATES_KEY = "sim_tpq_face_templates";
const FACE_PROFILES_KEY = "sim_tpq_face_profiles";

function getLocalFaceEnrollments(): Array<{ generusId: string }> {
  return loadData<Array<{ generusId: string }>>(FACE_ENROLLMENTS_KEY, []);
}

function eraseLocalFaceTemplatesForGenerus(generusId: string): void {
  const enrollments = getLocalFaceEnrollments().filter((e) => e.generusId !== generusId);
  const templates = loadData<Array<{ generusId: string }>>(FACE_TEMPLATES_KEY, []).filter(
    (t) => t.generusId !== generusId,
  );
  const profiles = loadData<Array<{ generusId: string }>>(FACE_PROFILES_KEY, []).filter(
    (p) => p.generusId !== generusId,
  );
  saveData(FACE_ENROLLMENTS_KEY, enrollments);
  saveData(FACE_TEMPLATES_KEY, templates);
  saveData(FACE_PROFILES_KEY, profiles);
}

export const BIOMETRIC_CONSENT_NOTICE =
  "Data fitur wajah (vektor matematis tanpa penyimpanan foto mentah) hanya digunakan untuk mempercepat presensi kegiatan PPG Magetan Timur. Kepesertaan bersifat sukarela; peserta tetap dapat menggunakan Manual atau RFID tanpa paksaan dan berhak mencabut persetujuan kapan saja.";

export function recordBiometricConsent(
  actor: PresensiActor,
  input: {
    generusId: string;
    consentGiven: boolean;
    consentedBy: string;
    retentionDays?: number;
  },
): { ok: boolean; data?: BiometricPrivacyRecord; error?: string } {
  if (!actor.permissions.canOperateAttendance && !actor.permissions.canManageEvents) {
    return { ok: false, error: "Anda tidak memiliki izin mencatat persetujuan biometrik." };
  }

  const participant = getEnrichedParticipantsPool().find((j) => j.id === input.generusId);
  if (!participant) {
    return { ok: false, error: "Peserta tidak ditemukan di database jamaah/generus." };
  }
  if (!canActorAccessKelompok(actor, participant.namaKelompok)) {
    return { ok: false, error: "Akses ditolak: peserta berada di luar wilayah tugas Anda." };
  }
  if (!input.consentGiven) {
    return {
      ok: false,
      error:
        "Persetujuan sukarela wajib diberikan sebelum registrasi wajah. Gunakan presensi Manual atau RFID.",
    };
  }
  const consentedBy = input.consentedBy.trim();
  if (consentedBy.length < 2) {
    return { ok: false, error: "Nama pemberi persetujuan (peserta/wali) wajib diisi." };
  }

  const store = getPresensiStore();
  const days = Math.max(30, input.retentionDays ?? store.config.biometricRetentionDays);
  const now = new Date();
  const retentionDate = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

  const record: BiometricPrivacyRecord = {
    generusId: participant.id,
    consentGiven: true,
    consentPurpose: BIOMETRIC_CONSENT_NOTICE,
    consentedBy,
    recordedBy: actor.username,
    consentedAt: now.toISOString(),
    retentionUntil: retentionDate.toISOString().slice(0, 10),
    status: "ACTIVE",
  };

  store.biometricPrivacy = [
    record,
    ...store.biometricPrivacy.filter((b) => b.generusId !== participant.id),
  ];
  store.auditLogs = [
    {
      id: `paudit-${Date.now()}`,
      action: "BIOMETRIC_CONSENT_RECORDED" as PresensiAuditAction,
      actorUsername: actor.username,
      actorRole: actor.rawRole,
      actorScope: actor.scopeLabel,
      targetId: participant.id,
      summary: `Persetujuan biometrik dicatat untuk ${participant.namaLengkap} oleh ${consentedBy} (retensi s.d. ${record.retentionUntil}).`,
      createdAt: now.toISOString(),
    },
    ...store.auditLogs,
  ].slice(0, 500);

  savePresensiStore(store);
  return { ok: true, data: record };
}

export function hasValidBiometricConsent(generusId: string): boolean {
  const store = getPresensiStore();
  const privacy = store.biometricPrivacy.find((b) => b.generusId === generusId);
  if (!privacy || !privacy.consentGiven || privacy.status !== "ACTIVE") {
    return false;
  }
  const today = getJakartaTodayIso();
  return privacy.retentionUntil >= today;
}

export function revokeAndEraseBiometricData(
  actor: PresensiActor,
  generusId: string,
  reason: string,
): { ok: boolean; error?: string } {
  if (
    !actor.permissions.canOperateAttendance &&
    !actor.permissions.canManageEvents &&
    !actor.permissions.canManageFaceConfig
  ) {
    return { ok: false, error: "Akses ditolak: peran Anda tidak berwenang menghapus data biometrik." };
  }
  const participant = getEnrichedParticipantsPool().find((j) => j.id === generusId);
  if (participant && !canActorAccessKelompok(actor, participant.namaKelompok, participant.namaDesa)) {
    return { ok: false, error: "Akses ditolak: peserta berada di luar wilayah tugas Anda." };
  }

  const now = new Date().toISOString();
  const store = getPresensiStore();
  const existing = store.biometricPrivacy.find((b) => b.generusId === generusId);
  if (existing) {
    store.biometricPrivacy = store.biometricPrivacy.map((b) =>
      b.generusId === generusId
        ? {
            ...b,
            status: "REVOKED",
            revokedAt: now,
            revokedReason: reason.trim() || "Pencabutan persetujuan / penghapusan retensi",
          }
        : b,
    );
  }

  // Delete stored biometric templates without exposing vectors in logs
  eraseLocalFaceTemplatesForGenerus(generusId);
  if (typeof window !== "undefined") {
    void fetch("/api/face-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "REVOKE_FACE",
        username: actor.username,
        generusId,
        reason: reason.trim() || "Pencabutan persetujuan peserta",
      }),
    }).catch(() => {});
  }

  store.auditLogs = [
    {
      id: `paudit-${Date.now()}`,
      action: "BIOMETRIC_REVOKED" as PresensiAuditAction,
      actorUsername: actor.username,
      actorRole: actor.rawRole,
      actorScope: actor.scopeLabel,
      targetId: generusId,
      summary: `Data biometrik ${participant?.namaLengkap || generusId} dinonaktifkan & dihapus (${reason || "permintaan peserta/retensi"}).`,
      createdAt: now,
    },
    ...store.auditLogs,
  ].slice(0, 500);

  savePresensiStore(store);
  return { ok: true };
}

export function getBiometricReadinessSummary(actor: PresensiActor) {
  const store = getPresensiStore();
  const enrollments = getLocalFaceEnrollments();
  const activeConsents = store.biometricPrivacy.filter((b) => b.status === "ACTIVE").length;
  const revokedConsents = store.biometricPrivacy.filter((b) => b.status === "REVOKED").length;
  return {
    globalApproved: store.config.faceRecognitionGlobalApproved,
    confidenceThreshold: store.config.faceConfidenceThreshold,
    requireLiveness: store.config.faceRequireLiveness,
    retentionDays: store.config.biometricRetentionDays,
    activeConsents,
    revokedConsents,
    localEnrollmentsCount: enrollments.length,
    canConfigure: actor.permissions.canManageFaceConfig,
  };
}
