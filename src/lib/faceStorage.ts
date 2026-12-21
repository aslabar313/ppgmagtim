import type {
  AttendanceCorrection,
  FaceEnrollment,
  FaceProfile,
  FaceRegistrationStatus,
  FaceScanEvent,
  FaceTemplate,
} from "@/components/FaceAttendance/types";
import { FACE_MODEL_VERSION } from "./faceRecognitionEngine";
import {
  clearFaceTemplateCache,
  getInMemoryFaceTemplates,
  getInMemoryFloat32Templates,
  hydrateFaceTemplateCacheFromIdb,
  reconcileFaceTemplateCacheWithActiveIds,
  removeFaceTemplateFromCache,
  setFaceTemplatesInCache,
} from "./faceTemplateCache";
import { loadData, saveData } from "./mockDataHelper";
import { getPresensiStore, savePresensiStore } from "./presensi/presensiService";
import type { BiometricPrivacyRecord } from "./presensi/types";

const ENROLLMENTS_KEY = "sim_tpq_face_enrollments";
const TEMPLATES_KEY = "sim_tpq_face_templates";
const PROFILES_KEY = "sim_tpq_face_profiles";
const SCAN_EVENTS_KEY = "sim_tpq_face_scan_events";
const CORRECTIONS_KEY = "sim_tpq_face_corrections";

function getLoggedUsername(): string {
  if (typeof window === "undefined") return "";
  return localStorage.getItem("sim_tpq_logged_user") || "";
}

export interface UnverifiedOrphanMetadata {
  generusId: string;
  reason: "MISSING_BIODATA" | "SOFT_DELETED_BIODATA" | "MERGED_BIODATA";
  sourceTables: string[];
  updatedAt: string;
}

export interface BiometricAuditSummary {
  activeTemplateCount: number;
  inactiveTemplateCount: number;
  orphanCount: number;
  syncedAt: string;
}

const ORPHANS_KEY = "sim_tpq_biometric_orphans";
const BIOMETRIC_AUDIT_KEY = "sim_tpq_biometric_audit_summary";

export function getUnverifiedOrphans(): UnverifiedOrphanMetadata[] {
  return loadData<UnverifiedOrphanMetadata[]>(ORPHANS_KEY, []);
}

export function getLastBiometricAuditSummary(): BiometricAuditSummary | null {
  return loadData<BiometricAuditSummary | null>(BIOMETRIC_AUDIT_KEY, null);
}

/**
 * Bersihkan seluruh template, profil, enrollment, & cache lokal untuk seorang Generus
 * setelah biodata dihapus (soft/hard delete) atau biometrik dicabut.
 */
export function purgeLocalBiometricsForGenerus(
  generusId: string,
  reason = "Biodata Generus dihapus atau dinonaktifkan",
): void {
  if (!generusId) return;
  saveFaceProfiles(getFaceProfiles().filter((p) => p.generusId !== generusId));
  saveFaceEnrollments(getFaceEnrollments().filter((e) => e.generusId !== generusId));
  removeFaceTemplateFromCache(generusId);
  invalidateFaceSyncCache();

  const store = getPresensiStore();
  const revNow = new Date().toISOString();
  store.biometricPrivacy = store.biometricPrivacy.map((b) =>
    b.generusId === generusId
      ? { ...b, status: "REVOKED" as const, revokedAt: revNow, revokedReason: reason }
      : b,
  );
  savePresensiStore(store);
}

export function getFaceProfiles(): FaceProfile[] {
  return loadData<FaceProfile[]>(PROFILES_KEY, []);
}

export function saveFaceProfiles(data: FaceProfile[]): void {
  saveData(PROFILES_KEY, data);
}

export function getFaceProfileByGenerusId(generusId: string): FaceProfile | undefined {
  return getFaceProfiles().find((p) => p.generusId === generusId);
}

export function getFaceRegistrationStatus(generusId: string): FaceRegistrationStatus {
  const profile = getFaceProfileByGenerusId(generusId);
  if (profile?.registrationStatus) return profile.registrationStatus;
  const activeEnrollment = getFaceEnrollments().find(
    (e) => e.generusId === generusId && e.status === "active",
  );
  const activeTemplate = getFaceTemplates().find(
    (t) => t.generusId === generusId && t.isActive && t.embedding.length === 128,
  );
  if (activeEnrollment && activeTemplate) return "BERHASIL_TERDAFTAR";
  if (activeEnrollment && !activeTemplate) return "PERLU_REGISTRASI_ULANG";
  return "BELUM_TERDAFTAR";
}

/**
 * Batch-computes registration statuses in O(P + E + T) once per render instead
 * of parsing localStorage 3 times per Generus row.
 */
export function getFaceRegistrationStatusMap(): Map<string, FaceRegistrationStatus> {
  const map = new Map<string, FaceRegistrationStatus>();
  const profiles = getFaceProfiles();
  const enrollments = getFaceEnrollments();
  const templates = getFaceTemplates();

  const activeEnrollSet = new Set<string>();
  for (const e of enrollments) {
    if (e && e.status === "active" && e.generusId) activeEnrollSet.add(e.generusId);
  }
  const activeTplSet = new Set<string>();
  for (const t of templates) {
    if (t && t.isActive && Array.isArray(t.embedding) && t.embedding.length === 128 && t.generusId) {
      activeTplSet.add(t.generusId);
    }
  }
  for (const gid of activeEnrollSet) {
    map.set(gid, activeTplSet.has(gid) ? "BERHASIL_TERDAFTAR" : "PERLU_REGISTRASI_ULANG");
  }
  for (const p of profiles) {
    if (p && p.generusId && p.registrationStatus) {
      map.set(p.generusId, p.registrationStatus);
    }
  }
  return map;
}

export function getFaceEnrollments(): FaceEnrollment[] {
  return loadData<FaceEnrollment[]>(ENROLLMENTS_KEY, []);
}

export function saveFaceEnrollments(data: FaceEnrollment[]): void {
  saveData(ENROLLMENTS_KEY, data);
}

export {
  clearFaceTemplateCache,
  getInMemoryFaceTemplates,
  getInMemoryFloat32Templates,
  hydrateFaceTemplateCacheFromIdb,
};

let legacyLocalTemplatesMigrated = false;

export function getFaceTemplates(): FaceTemplate[] {
  const mem = getInMemoryFaceTemplates();
  if (!legacyLocalTemplatesMigrated && typeof window !== "undefined") {
    legacyLocalTemplatesMigrated = true;
    const legacy = loadData<FaceTemplate[]>(TEMPLATES_KEY, []);
    if (Array.isArray(legacy) && legacy.length > 0) {
      setFaceTemplatesInCache(legacy);
      try {
        localStorage.removeItem(TEMPLATES_KEY);
      } catch {
        // ignore storage restrictions
      }
      return getInMemoryFaceTemplates();
    }
  }
  return mem;
}

export function saveFaceTemplates(data: FaceTemplate[]): void {
  setFaceTemplatesInCache(data, { replaceAll: true });
  if (typeof window !== "undefined") {
    try {
      localStorage.removeItem(TEMPLATES_KEY);
    } catch {
      // ignore
    }
  }
}

export function getFaceScanEvents(): FaceScanEvent[] {
  return loadData<FaceScanEvent[]>(SCAN_EVENTS_KEY, []);
}

export function getAttendanceCorrections(): AttendanceCorrection[] {
  return loadData<AttendanceCorrection[]>(CORRECTIONS_KEY, []);
}

const FACE_SYNC_TTL_MS = 15_000;
const faceSyncCache = new Map<string, { atMs: number; result: { success: boolean; count: number; error?: string } }>();
const inFlightFaceSync = new Map<string, Promise<{ success: boolean; count: number; error?: string }>>();

export function invalidateFaceSyncCache(): void {
  faceSyncCache.clear();
}

/**
 * Sinkronisasi data biometrik dari Supabase Cloud melalui API server (/api/face-sync)
 * Mematuhi RLS & scope RBAC (tidak pernah mengakses tabel biometrik langsung via anon key).
 */
export async function syncFaceDataFromCloud(options?: {
  includeTemplates?: boolean;
  kelompokId?: string;
  desaId?: string;
  force?: boolean;
}): Promise<{
  success: boolean;
  count: number;
  supabaseConfigured?: boolean;
  totalProfiles?: number;
  syncedAt?: string;
  error?: string;
}> {
  if (typeof window === "undefined") return { success: false, count: 0 };
  await hydrateFaceTemplateCacheFromIdb();
  const username = getLoggedUsername();
  if (!username) return { success: false, count: getFaceTemplates().length };

  const includeTemplates = options?.includeTemplates ?? true;
  const cacheKey = `${username}|${includeTemplates ? "1" : "0"}|${options?.kelompokId || ""}|${options?.desaId || ""}`;
  const cached = faceSyncCache.get(cacheKey);
  if (!options?.force && cached && Date.now() - cached.atMs < FACE_SYNC_TTL_MS) {
    return cached.result;
  }
  const existingFlight = inFlightFaceSync.get(cacheKey);
  if (!options?.force && existingFlight) {
    return existingFlight;
  }

  const task = (async () => {
    try {
      const qs = new URLSearchParams({
        username,
        includeTemplates: includeTemplates ? "1" : "0",
      });
      if (options?.kelompokId) qs.set("kelompokId", options.kelompokId);
      if (options?.desaId) qs.set("desaId", options.desaId);

      const res = await fetch(`/api/face-sync?${qs.toString()}`, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      const json = (await res.json().catch(() => null)) as {
        success?: boolean;
        supabaseConfigured?: boolean;
        error?: string;
        data?: {
          profiles?: FaceProfile[];
          enrollments?: FaceEnrollment[];
          templates?: FaceTemplate[];
          consents?: BiometricPrivacyRecord[];
          scanEvents?: FaceScanEvent[];
          unverifiedOrphans?: UnverifiedOrphanMetadata[];
          auditSummary?: {
            activeTemplateCount: number;
            inactiveTemplateCount: number;
            orphanCount: number;
          };
        };
      } | null;

      if (!res.ok || !json?.success || !json.data) {
        return {
          success: false,
          count: getFaceTemplates().length,
          error: json?.error || `HTTP ${res.status}`,
        };
      }

      const {
        profiles = [],
        enrollments = [],
        templates = [],
        consents = [],
        scanEvents = [],
        unverifiedOrphans = [],
        auditSummary,
      } = json.data;

      if (json.supabaseConfigured) {
        saveFaceProfiles(
          profiles.map((p) => ({
            ...p,
            faceTemplate: undefined, // Jangan simpan vektor mentah ganda di profil metadata
          })),
        );
        saveFaceEnrollments(enrollments);
        saveData(ORPHANS_KEY, unverifiedOrphans);
        saveData(BIOMETRIC_AUDIT_KEY, {
          activeTemplateCount: auditSummary?.activeTemplateCount ?? templates.length,
          inactiveTemplateCount: auditSummary?.inactiveTemplateCount ?? 0,
          orphanCount: auditSummary?.orphanCount ?? unverifiedOrphans.length,
          syncedAt: new Date().toISOString(),
        });
        if (includeTemplates) {
          const activeProfileGids = new Set(
            profiles
              .filter((p) => p.registrationStatus === "BERHASIL_TERDAFTAR")
              .map((p) => p.generusId),
          );
          const synthesizedFromProfiles: FaceTemplate[] =
            templates.length > 0
              ? templates.filter(
                  (t) =>
                    t.isActive &&
                    (profiles.length === 0 || activeProfileGids.has(t.generusId)),
                )
              : profiles
                  .filter(
                    (p) =>
                      p.registrationStatus === "BERHASIL_TERDAFTAR" &&
                      Array.isArray(p.faceTemplate) &&
                      p.faceTemplate.length === 128,
                  )
                  .map((p) => ({
                    id: `ft-${p.id}`,
                    enrollmentId: p.id,
                    generusId: p.generusId,
                    embedding: p.faceTemplate || [],
                    qualityScore: (p.qualityScore || 85) / 100,
                    isActive: true,
                    createdAt: p.registeredAt || p.updatedAt,
                  }));
          setFaceTemplatesInCache(synthesizedFromProfiles, {
            replaceAll: !options?.kelompokId && !options?.desaId,
          });
          if (!options?.kelompokId && !options?.desaId) {
            reconcileFaceTemplateCacheWithActiveIds(
              new Set(synthesizedFromProfiles.map((t) => t.generusId)),
            );
          } else {
            // Pada sync terfilter wilayah, tetap bersihkan template stale milik profil yang sudah tidak aktif/dihapus dalam respons server
            const activeInResp = new Set(synthesizedFromProfiles.map((t) => t.generusId));
            for (const p of profiles) {
              if (p.registrationStatus !== "BERHASIL_TERDAFTAR" || !activeInResp.has(p.generusId)) {
                removeFaceTemplateFromCache(p.generusId);
              }
            }
          }
        }

        if (consents.length > 0) {
          const store = getPresensiStore();
          const consentMap = new Map(store.biometricPrivacy.map((b) => [b.generusId, b]));
          for (const c of consents) {
            consentMap.set(c.generusId, c);
          }
          store.biometricPrivacy = Array.from(consentMap.values());
          savePresensiStore(store);
        }

        if (scanEvents.length > 0) {
          saveData(SCAN_EVENTS_KEY, scanEvents.slice(0, 200));
        }
      }

      const result = {
        success: true,
        count: includeTemplates ? getFaceTemplates().length : profiles.length,
        supabaseConfigured: Boolean(json.supabaseConfigured),
        totalProfiles: profiles.length,
        syncedAt: new Date().toISOString(),
      };
      faceSyncCache.set(cacheKey, { atMs: Date.now(), result });
      return result;
    } catch (err) {
      return {
        success: false,
        count: getFaceTemplates().length,
        error: err instanceof Error ? err.message : "Gagal sinkronisasi data biometrik.",
      };
    } finally {
      inFlightFaceSync.delete(cacheKey);
    }
  })();

  inFlightFaceSync.set(cacheKey, task);
  return task;
}

/**
 * Pendaftaran Wajah Baru / Perbarui Wajah Terintegrasi (Server-Verified)
 * Memastikan embedding terhubung ke generus_id dan tersimpan permanen di Supabase.
 */
export async function enrollGenerusFaceAsync(input: {
  generusId: string;
  embedding: number[];
  enrolledBy: string;
  qualityScore: number;
  livenessVerified: boolean;
  consentedBy: string;
  modelVersion?: string;
  overrideDuplicateCheck?: boolean;
  overrideReason?: string;
}): Promise<{
  ok: boolean;
  dbSynced: boolean;
  readBackVerified?: boolean;
  profile?: FaceProfile;
  enrollment?: FaceEnrollment;
  template?: FaceTemplate;
  duplicateStatus?: string;
  decisionCategory?: string;
  matchedGenerusId?: string;
  confidence?: number;
  cosineSimilarity?: number;
  needsAdminReview?: boolean;
  needsRetake?: boolean;
  error?: string;
}> {
  if (!input.generusId || !input.embedding || input.embedding.length !== 128) {
    return {
      ok: false,
      dbSynced: false,
      error: "Template wajah 128-D tidak valid atau belum terbentuk.",
    };
  }

  const username = getLoggedUsername() || input.enrolledBy;
  const modelVersion = input.modelVersion || FACE_MODEL_VERSION;

  try {
    const res = await fetch("/api/face-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "ENROLL_FACE",
        username,
        generusId: input.generusId,
        embedding: input.embedding,
        modelVersion,
        qualityScore: Math.max(0, Math.min(100, Math.round(input.qualityScore))),
        livenessVerified: input.livenessVerified,
        consentGiven: true,
        consentedBy: input.consentedBy.trim() || input.enrolledBy,
        ...(input.overrideDuplicateCheck
          ? {
              overrideDuplicateCheck: true,
              overrideReason: input.overrideReason || "Verifikasi manual admin berwenang",
            }
          : {}),
      }),
    });

    const json = (await res.json().catch(() => null)) as {
      success?: boolean;
      dbSynced?: boolean;
      readBackVerified?: boolean;
      duplicateStatus?: string;
      decisionCategory?: string;
      matchedGenerusId?: string;
      confidence?: number;
      cosineSimilarity?: number;
      needsAdminReview?: boolean;
      needsRetake?: boolean;
      error?: string;
      profile?: FaceProfile;
      enrollment?: FaceEnrollment;
      template?: FaceTemplate;
      consent?: BiometricPrivacyRecord;
    } | null;

    if (!res.ok || !json?.success) {
      return {
        ok: false,
        dbSynced: false,
        duplicateStatus: json?.duplicateStatus,
        decisionCategory: json?.decisionCategory,
        matchedGenerusId: json?.matchedGenerusId,
        confidence: json?.confidence,
        cosineSimilarity: json?.cosineSimilarity,
        needsAdminReview: json?.needsAdminReview,
        needsRetake: json?.needsRetake,
        error: json?.error || `Gagal menyimpan biometrik ke server (HTTP ${res.status}).`,
      };
    }

    const now = new Date().toISOString();
    const profile: FaceProfile = json.profile || {
      id: `fp-${Date.now()}`,
      generusId: input.generusId,
      registrationStatus: "BERHASIL_TERDAFTAR",
      modelVersion,
      qualityScore: input.qualityScore,
      livenessVerified: input.livenessVerified,
      consentGiven: true,
      registeredAt: now,
      updatedAt: now,
      createdBy: username,
    };
    const enrollment: FaceEnrollment = json.enrollment || {
      id: `fe-${Date.now()}`,
      generusId: input.generusId,
      status: "active",
      registrationStatus: "BERHASIL_TERDAFTAR",
      modelVersion,
      enrolledBy: username,
      consentAcknowledged: true,
      qualityScore: input.qualityScore,
      livenessVerified: input.livenessVerified,
      createdAt: now,
      updatedAt: now,
    };
    const template: FaceTemplate = json.template || {
      id: `ft-${Date.now()}`,
      enrollmentId: enrollment.id,
      generusId: input.generusId,
      embedding: input.embedding,
      qualityScore: input.qualityScore / 100,
      isActive: true,
      createdAt: now,
    };

    saveFaceProfiles([
      profile,
      ...getFaceProfiles().filter((p) => p.generusId !== input.generusId),
    ]);
    saveFaceEnrollments([
      enrollment,
      ...getFaceEnrollments().filter((e) => e.generusId !== input.generusId),
    ]);
    saveFaceTemplates([
      template,
      ...getFaceTemplates().filter((t) => t.generusId !== input.generusId),
    ]);
    invalidateFaceSyncCache();

    const store = getPresensiStore();
    const consentToSave = json.consent || {
      generusId: input.generusId,
      consentGiven: true,
      consentPurpose:
        "Presensi kegiatan PPG Magtim menggunakan pengenalan wajah (128-D embedding terenkripsi)",
      consentedBy: input.consentedBy,
      recordedBy: username || "admin",
      consentedAt: now,
      retentionUntil: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
      status: "ACTIVE" as const,
    };
    store.biometricPrivacy = [
      consentToSave,
      ...store.biometricPrivacy.filter((b) => b.generusId !== input.generusId),
    ];
    savePresensiStore(store);

    return {
      ok: true,
      dbSynced: Boolean(json.dbSynced),
      readBackVerified: Boolean(json.readBackVerified),
      profile,
      enrollment,
      template,
    };
  } catch (err) {
    return {
      ok: false,
      dbSynced: false,
      error:
        err instanceof Error
          ? err.message
          : "Koneksi server terputus saat mendaftarkan wajah.",
    };
  }
}

/**
 * Pencabutan & Penghapusan Data Biometrik secara aman via API server
 */
export async function deleteFaceEnrollmentAsync(
  generusId: string,
  reason = "Penghapusan atau registrasi ulang wajah oleh admin",
): Promise<{ ok: boolean; error?: string }> {
  const username = getLoggedUsername();
  try {
    if (username && typeof window !== "undefined") {
      const res = await fetch("/api/face-sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "REVOKE_FACE",
          username,
          generusId,
          reason,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        success?: boolean;
        error?: string;
      } | null;
      if (!res.ok || !json?.success) {
        return { ok: false, error: json?.error || `HTTP ${res.status}` };
      }
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Gagal menghubungi server untuk hapus biometrik.",
    };
  }

  purgeLocalBiometricsForGenerus(generusId, reason);
  return { ok: true };
}

export function deleteFaceEnrollment(generusId: string): boolean {
  saveFaceProfiles(getFaceProfiles().filter((p) => p.generusId !== generusId));
  saveFaceEnrollments(getFaceEnrollments().filter((e) => e.generusId !== generusId));
  removeFaceTemplateFromCache(generusId);
  void deleteFaceEnrollmentAsync(generusId);
  return true;
}

/**
 * Catat Event Pemindaian Wajah ke cache lokal + server /api/face-sync
 */
export function recordFaceScanEvent(
  event: Omit<FaceScanEvent, "id" | "createdAt">,
): FaceScanEvent {
  const events = getFaceScanEvents();
  const newEvent: FaceScanEvent = {
    ...event,
    id: `fse-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    createdAt: new Date().toISOString(),
  };
  events.unshift(newEvent);
  saveData(SCAN_EVENTS_KEY, events.slice(0, 200));

  const username = getLoggedUsername() || event.scannedBy || "";
  if (username && typeof window !== "undefined") {
    void fetch("/api/face-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "RECORD_SCAN_EVENT",
        username,
        kegiatanId: event.kegiatanId,
        sessionName: event.sessionName,
        kelompok: event.kelompok,
        tanggal: event.tanggal,
        matchedGenerusId: event.matchedGenerusId,
        confidenceScore: event.confidenceScore,
        livenessScore: event.livenessScore,
        statusResult: event.statusResult,
        failureReason: event.failureReason,
        deviceInfo:
          event.deviceInfo ||
          (typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 160) : "web"),
      }),
    }).catch(() => {});
  }

  return newEvent;
}

export function recordAttendanceCorrection(
  correction: Omit<AttendanceCorrection, "id" | "createdAt">,
): AttendanceCorrection {
  const corrections = getAttendanceCorrections();
  const newCorrection: AttendanceCorrection = {
    ...correction,
    id: `cor-${Date.now()}`,
    createdAt: new Date().toISOString(),
  };
  corrections.unshift(newCorrection);
  saveData(CORRECTIONS_KEY, corrections);
  return newCorrection;
}

export interface BiometricTemplateAuditRow {
  templateId: string;
  generusId: string;
  namaLengkap: string;
  nisInternal: string;
  isActive: boolean;
  profileStatus: string;
  modelVersion: string;
  activeEnrollmentCount: number;
  activeTemplateCountForOwner: number;
  vectorDim: number;
  vectorNorm: number;
  isVectorValid: boolean;
  qualityScore: number;
  nearestOtherGenerusId: string | null;
  nearestOtherName: string | null;
  nearestOtherDistance: number | null;
  nearestOtherCosine: number | null;
  meanCosineToOthers: number | null;
  anomalyFlags: string[];
  createdAt: string;
}

export async function fetchBiometricTemplateAudit(focusQuery = ""): Promise<{
  ok: boolean;
  auditGeneratedAt?: string;
  totalTemplates?: number;
  activeTemplates?: number;
  rows?: BiometricTemplateAuditRow[];
  error?: string;
}> {
  if (typeof window === "undefined") return { ok: false, error: "Client only" };
  try {
    const qs = new URLSearchParams({ action: "AUDIT_TEMPLATES" });
    if (focusQuery.trim()) qs.set("q", focusQuery.trim());
    const res = await fetch(`/api/face-sync?${qs.toString()}`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    const json = (await res.json().catch(() => null)) as {
      success?: boolean;
      auditGeneratedAt?: string;
      totalTemplates?: number;
      activeTemplates?: number;
      rows?: BiometricTemplateAuditRow[];
      error?: string;
    } | null;
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || `HTTP ${res.status}` };
    }
    return {
      ok: true,
      auditGeneratedAt: json.auditGeneratedAt,
      totalTemplates: json.totalTemplates,
      activeTemplates: json.activeTemplates,
      rows: Array.isArray(json.rows) ? json.rows : [],
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Gagal memuat audit template biometrik.",
    };
  }
}
