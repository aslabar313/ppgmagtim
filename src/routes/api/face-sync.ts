// ============================================================================
// SERVER API ROUTE: /api/face-sync
// Server-Side Biometric Profile, Consent, & Scan Event Sync via service_role
// Never exposes raw embeddings to unauthorized roles or public/anon clients.
// ============================================================================

import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { resolveAuthenticatedRequestUser } from "@/lib/serverAuth";
import { getJamaahStore } from "@/lib/jamaah/jamaahService";
import {
  canActorAccessDesa,
  canActorAccessKelompok,
  isDaerahLevelActor,
  resolvePresensiActor,
  type PresensiActor,
} from "@/lib/presensi/rbac";
import {
  ensureGenerusExistsInSupabase,
  getServerSupabaseClient,
  hydrateScopedJamaahForActor,
} from "@/lib/presensi/serverSupabaseHydrator";
import { FACE_MODEL_VERSION, findDuplicateFaceOwner } from "@/lib/faceRecognitionEngine";

const faceSyncActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("ENROLL_FACE"),
    username: z.string().min(1),
    generusId: z.string().min(1),
    embedding: z.array(z.number().finite()).length(128),
    modelVersion: z.string().min(1).max(80).default(FACE_MODEL_VERSION),
    qualityScore: z.number().min(0).max(100),
    livenessVerified: z.boolean().default(false),
    consentGiven: z.literal(true),
    consentedBy: z.string().min(2).max(120),
    retentionDays: z.number().int().min(30).max(3650).optional(),
  }),
  z.object({
    action: z.literal("MARK_FACE_STATUS"),
    username: z.string().min(1),
    generusId: z.string().min(1),
    registrationStatus: z.enum(["BELUM_TERDAFTAR", "GAGAL", "PERLU_REGISTRASI_ULANG"]),
    reason: z.string().max(300).optional(),
  }),
  z.object({
    action: z.literal("REVOKE_FACE"),
    username: z.string().min(1),
    generusId: z.string().min(1),
    reason: z.string().min(2).max(300),
  }),
  z.object({
    action: z.literal("RECORD_SCAN_EVENT"),
    username: z.string().min(1),
    kegiatanId: z.string().optional(),
    sessionName: z.string().min(1).max(200),
    kelompok: z.string().min(1).max(120),
    tanggal: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    matchedGenerusId: z.string().optional(),
    confidenceScore: z.number().min(0).max(100).optional(),
    livenessScore: z.number().min(0).max(1).optional(),
    statusResult: z.enum([
      "success",
      "already_present",
      "duplicate_rejected",
      "unrecognized",
      "poor_quality",
      "multi_face",
      "liveness_failed",
      "verification_failed",
      "manual_fallback",
    ]),
    failureReason: z.string().max(300).optional(),
    deviceInfo: z.string().max(200).optional(),
  }),
]);

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function authenticateActor(request: Request): PresensiActor {
  const details = resolveAuthenticatedRequestUser(request);
  if (!details) {
    throw new Error("UNAUTHORIZED: Sesi login tidak valid atau belum login.");
  }
  return resolvePresensiActor(details.username, details.role, details.scope);
}

function canActorManageBiometrics(actor: PresensiActor): boolean {
  return (
    actor.permissions.canOperateAttendance ||
    actor.permissions.canManageEvents ||
    actor.permissions.canManageFaceConfig
  );
}

function parseNumericArray(raw: unknown): number[] {
  if (Array.isArray(raw)) return raw.map(Number).filter((n) => Number.isFinite(n));
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map(Number).filter((n) => Number.isFinite(n)) : [];
    } catch {
      return [];
    }
  }
  return [];
}

export const Route = createFileRoute("/api/face-sync")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const url = new URL(request.url);
          const includeTemplates = url.searchParams.get("includeTemplates") === "1";
          const kelompokId = url.searchParams.get("kelompokId") || undefined;
          const desaId = url.searchParams.get("desaId") || undefined;

          let actor: PresensiActor;
          try {
            actor = authenticateActor(request);
          } catch (err) {
            return jsonResponse(
              { success: false, error: err instanceof Error ? err.message : "Unauthorized" },
              401,
            );
          }

          if (!canActorManageBiometrics(actor)) {
            return jsonResponse(
              {
                success: false,
                error: "FORBIDDEN: Peran Anda tidak berwenang mengakses data biometrik.",
              },
              403,
            );
          }

          const db = getServerSupabaseClient();
          if (!db) {
            return jsonResponse({
              success: true,
              supabaseConfigured: false,
              data: {
                profiles: [],
                enrollments: [],
                templates: [],
                consents: [],
                scanEvents: [],
              },
            });
          }

          const scope = await hydrateScopedJamaahForActor(db, actor, { kelompokId, desaId });
          const jamaahStore = getJamaahStore();
          const klpObjById = new Map(jamaahStore.kelompoks.map((k) => [k.id, k]));
          const klpById = new Map(jamaahStore.kelompoks.map((k) => [k.id, k.namaKelompok]));
          const desaById = new Map(jamaahStore.desas.map((d) => [d.id, d.nama]));
          const jamaahById = new Map(jamaahStore.jamaah.map((j) => [j.id, j]));

          const scopedGenerusIds = !scope.isDaerahWide
            ? jamaahStore.jamaah
                .filter((j) => scope.kelompokIds.includes(j.kelompokId))
                .map((j) => j.id)
            : null;

          const isAllowedGenerus = (generusId: string): boolean => {
            if (isDaerahLevelActor(actor)) {
              if (scopedGenerusIds) return scopedGenerusIds.includes(generusId);
              return true;
            }
            const j = jamaahById.get(generusId);
            if (!j) return false;
            const klp = klpObjById.get(j.kelompokId);
            const klpName = klp?.namaKelompok || "";
            const desaName = klp ? desaById.get(klp.desaId) || "" : "";
            return canActorAccessKelompok(actor, klpName, desaName);
          };

          const emptyList = Promise.resolve({ data: [], error: null });
          const hasEmptyScope = Array.isArray(scopedGenerusIds) && scopedGenerusIds.length === 0;

          const [profilesRes, enrollmentsRes, templatesRes, consentsRes, eventsRes] =
            hasEmptyScope
              ? await Promise.all([emptyList, emptyList, emptyList, emptyList, emptyList])
              : await Promise.all([
                  scopedGenerusIds
                    ? db.from("face_profiles").select("*").in("generus_id", scopedGenerusIds).limit(1000)
                    : db.from("face_profiles").select("*").limit(3000),
                  scopedGenerusIds
                    ? db.from("face_enrollments").select("*").in("generus_id", scopedGenerusIds).limit(1000)
                    : db.from("face_enrollments").select("*").limit(3000),
                  !includeTemplates
                    ? emptyList
                    : scopedGenerusIds
                      ? db
                          .from("face_templates")
                          .select("*")
                          .eq("is_active", true)
                          .in("generus_id", scopedGenerusIds)
                          .limit(1000)
                      : db.from("face_templates").select("*").eq("is_active", true).limit(3000),
                  scopedGenerusIds
                    ? db.from("biometric_consents").select("*").in("generus_id", scopedGenerusIds).limit(1000)
                    : db.from("biometric_consents").select("*").limit(3000),
                  db
                    .from("face_scan_events")
                    .select("*")
                    .order("created_at", { ascending: false })
                    .limit(200),
                ]);

          const profilesFromTable = (!profilesRes.error && profilesRes.data ? profilesRes.data : [])
            .filter((p: Record<string, unknown>) => isAllowedGenerus(String(p.generus_id)))
            .map((p: Record<string, unknown>) => ({
              id: String(p.id),
              generusId: String(p.generus_id),
              registrationStatus: String(p.registration_status || "BELUM_TERDAFTAR"),
              modelVersion: String(p.model_version || FACE_MODEL_VERSION),
              qualityScore: Number(p.quality_score || 0),
              livenessVerified: Boolean(p.liveness_verified),
              consentGiven: Boolean(p.consent_given),
              registeredAt: p.registered_at ? String(p.registered_at) : undefined,
              updatedAt: String(p.updated_at || new Date().toISOString()),
              createdBy: p.created_by ? String(p.created_by) : undefined,
              ...(includeTemplates
                ? { faceTemplate: parseNumericArray(p.face_template) }
                : {}),
            }));

          const enrollments = (!enrollmentsRes.error && enrollmentsRes.data ? enrollmentsRes.data : [])
            .filter((e: Record<string, unknown>) => isAllowedGenerus(String(e.generus_id)))
            .map((e: Record<string, unknown>) => ({
              id: String(e.id),
              generusId: String(e.generus_id),
              status: String(e.status || "active"),
              modelVersion: String(e.model_version || FACE_MODEL_VERSION),
              enrolledBy: String(e.enrolled_by || "admin"),
              consentAcknowledged: Boolean(e.consent_acknowledged),
              createdAt: String(e.created_at),
              updatedAt: String(e.updated_at),
            }));

          const templates = includeTemplates
            ? (!templatesRes.error && templatesRes.data ? templatesRes.data : [])
                .filter((t: Record<string, unknown>) => isAllowedGenerus(String(t.generus_id)))
                .map((t: Record<string, unknown>) => ({
                  id: String(t.id),
                  enrollmentId: String(t.enrollment_id || ""),
                  generusId: String(t.generus_id),
                  embedding: parseNumericArray(t.embedding),
                  qualityScore: Number(t.quality_score || 0.85),
                  isActive: Boolean(t.is_active),
                  createdAt: String(t.created_at),
                }))
            : [];

          // If face_profiles table isn't created yet, synthesize profile metadata from face_enrollments + face_templates
          const profiles =
            profilesFromTable.length > 0 || !profilesRes.error
              ? profilesFromTable
              : enrollments
                  .filter((e) => e.status === "active")
                  .map((e) => {
                    const tpl = templates.find((t) => t.generusId === e.generusId && t.isActive);
                    return {
                      id: e.id,
                      generusId: e.generusId,
                      registrationStatus: "BERHASIL_TERDAFTAR",
                      modelVersion: e.modelVersion,
                      qualityScore: tpl ? Math.round(tpl.qualityScore * 100) : 85,
                      livenessVerified: true,
                      consentGiven: e.consentAcknowledged,
                      registeredAt: e.createdAt,
                      updatedAt: e.updatedAt,
                      createdBy: e.enrolledBy,
                      ...(includeTemplates && tpl ? { faceTemplate: tpl.embedding } : {}),
                    };
                  });

          const consents = (!consentsRes.error && consentsRes.data ? consentsRes.data : [])
            .filter((c: Record<string, unknown>) => isAllowedGenerus(String(c.generus_id)))
            .map((c: Record<string, unknown>) => ({
              generusId: String(c.generus_id),
              consentGiven: Boolean(c.consent_given),
              consentPurpose: String(c.consent_purpose || ""),
              consentedBy: String(c.consented_by || ""),
              recordedBy: String(c.recorded_by || ""),
              consentedAt: String(c.consented_at || ""),
              retentionUntil: String(c.retention_until || ""),
              status: String(c.status || "ACTIVE"),
              revokedAt: c.revoked_at ? String(c.revoked_at) : undefined,
              revokedReason: c.revoked_reason ? String(c.revoked_reason) : undefined,
            }));

          const scanEvents = (!eventsRes.error && eventsRes.data ? eventsRes.data : [])
            .filter((ev: Record<string, unknown>) => {
              if (isDaerahLevelActor(actor)) return true;
              const evScope = String(ev.kelompok || "");
              if (canActorAccessKelompok(actor, evScope)) return true;
              if (actor.scopeType === "DESA" && canActorAccessDesa(actor, evScope)) return true;
              if (ev.matched_generus_id) return isAllowedGenerus(String(ev.matched_generus_id));
              return false;
            })
            .map((ev: Record<string, unknown>) => ({
              id: String(ev.id),
              kegiatanId: ev.kegiatan_id ? String(ev.kegiatan_id) : undefined,
              sessionName: String(ev.session_name),
              kelompok: String(ev.kelompok),
              tanggal: String(ev.tanggal),
              matchedGenerusId: ev.matched_generus_id ? String(ev.matched_generus_id) : undefined,
              matchedNama: ev.matched_generus_id
                ? jamaahById.get(String(ev.matched_generus_id))?.namaLengkap
                : undefined,
              confidenceScore:
                typeof ev.confidence_score === "number" ? ev.confidence_score : undefined,
              livenessScore:
                typeof ev.liveness_score === "number" ? ev.liveness_score : undefined,
              statusResult: String(ev.status_result),
              failureReason: ev.failure_reason ? String(ev.failure_reason) : undefined,
              scannedBy: ev.scanned_by ? String(ev.scanned_by) : undefined,
              deviceInfo: ev.device_info ? String(ev.device_info) : undefined,
              createdAt: String(ev.created_at),
            }));

          return jsonResponse({
            success: true,
            supabaseConfigured: true,
            data: {
              profiles,
              enrollments,
              templates,
              consents,
              scanEvents,
            },
          });
        } catch (err) {
          return jsonResponse(
            {
              success: false,
              error: err instanceof Error ? err.message : "Internal server error",
            },
            500,
          );
        }
      },

      POST: async ({ request }) => {
        try {
          const rawBody = await request.json().catch(() => null);
          const parsed = faceSyncActionSchema.safeParse(rawBody);
          if (!parsed.success) {
            return jsonResponse(
              {
                success: false,
                error: parsed.error.issues[0]?.message || "Payload biometrik tidak valid.",
                issues: parsed.error.issues,
              },
              400,
            );
          }

          let actor: PresensiActor;
          try {
            actor = authenticateActor(request);
          } catch (err) {
            return jsonResponse(
              { success: false, error: err instanceof Error ? err.message : "Unauthorized" },
              401,
            );
          }

          if (!canActorManageBiometrics(actor)) {
            return jsonResponse(
              {
                success: false,
                error: "FORBIDDEN: Peran Anda tidak berwenang mengelola data biometrik.",
              },
              403,
            );
          }

          const db = getServerSupabaseClient();
          await hydrateScopedJamaahForActor(db, actor);
          const jamaahStore = getJamaahStore();
          const klpById = new Map(jamaahStore.kelompoks.map((k) => [k.id, k]));
          const desaById = new Map(jamaahStore.desas.map((d) => [d.id, d]));

          const payload = parsed.data;
          if (payload.action === "RECORD_SCAN_EVENT") {
            const ev = payload;
            const scopeAllowed =
              canActorAccessKelompok(actor, ev.kelompok) ||
              (actor.scopeType === "DESA" && canActorAccessDesa(actor, ev.kelompok));
            if (!scopeAllowed) {
              return jsonResponse(
                { success: false, error: "FORBIDDEN: Akses lintas wilayah ditolak." },
                403,
              );
            }
            if (ev.matchedGenerusId) {
              const matched = jamaahStore.jamaah.find((j) => j.id === ev.matchedGenerusId);
              const matchedKlp = matched ? klpById.get(matched.kelompokId) : undefined;
              const matchedDesa = matchedKlp ? desaById.get(matchedKlp.desaId) : undefined;
              if (
                matched &&
                !canActorAccessKelompok(actor, matchedKlp?.namaKelompok || "", matchedDesa?.nama || "")
              ) {
                return jsonResponse(
                  { success: false, error: "FORBIDDEN: Peserta hasil scan di luar cakupan wilayah Anda." },
                  403,
                );
              }
            }
            if (!db) {
              return jsonResponse({ success: true, dbSynced: false });
            }
            let { error } = await db.from("face_scan_events").insert({
              kegiatan_id: ev.kegiatanId || null,
              session_name: ev.sessionName,
              kelompok: ev.kelompok,
              tanggal: ev.tanggal,
              matched_generus_id: ev.matchedGenerusId || null,
              confidence_score: ev.confidenceScore ?? null,
              liveness_score: ev.livenessScore ?? null,
              status_result: ev.statusResult,
              failure_reason: ev.failureReason || null,
              scanned_by: actor.username,
              device_info: ev.deviceInfo || "Web Browser Camera",
            });
            // Fallback to 20261011 base schema if 20261202 columns/check not yet applied
            if (error) {
              const legacyStatus =
                ev.statusResult === "success" ||
                ev.statusResult === "already_present" ||
                ev.statusResult === "unrecognized" ||
                ev.statusResult === "poor_quality" ||
                ev.statusResult === "manual_fallback"
                  ? ev.statusResult
                  : ev.statusResult === "duplicate_rejected"
                    ? "already_present"
                    : "poor_quality";
              const fallbackRes = await db.from("face_scan_events").insert({
                session_name: ev.sessionName,
                kelompok: ev.kelompok,
                tanggal: ev.tanggal,
                matched_generus_id: ev.matchedGenerusId || null,
                confidence_score: ev.confidenceScore ?? null,
                status_result: legacyStatus,
                scanned_by: actor.username,
                device_info: ev.deviceInfo || "Web Browser Camera",
              });
              error = fallbackRes.error;
            }
            if (error) {
              return jsonResponse(
                { success: false, dbSynced: false, error: error.message },
                500,
              );
            }
            return jsonResponse({ success: true, dbSynced: true });
          }

          const targetGenerusId = payload.generusId;
          const generus = jamaahStore.jamaah.find(
            (j) => j.id === targetGenerusId && !j.isMerged,
          );
          if (!generus) {
            return jsonResponse(
              {
                success: false,
                error: `Generus dengan ID '${targetGenerusId}' tidak ditemukan di database utama.`,
              },
              404,
            );
          }
          const klp = klpById.get(generus.kelompokId);
          const desa = klp ? desaById.get(klp.desaId) : undefined;
          if (!canActorAccessKelompok(actor, klp?.namaKelompok || "", desa?.nama || "")) {
            return jsonResponse(
              {
                success: false,
                error: `FORBIDDEN: Anda tidak berwenang mengelola biometrik untuk '${generus.namaLengkap}'.`,
              },
              403,
            );
          }

          if (!db) {
            const fallbackNow = new Date().toISOString();
            const fallbackRetention = new Date();
            fallbackRetention.setDate(fallbackRetention.getDate() + 365);
            return jsonResponse({
              success: true,
              dbSynced: false,
              consent:
                payload.action === "ENROLL_FACE"
                  ? {
                      generusId: generus.id,
                      consentGiven: true,
                      consentPurpose: "Presensi kegiatan PPG Magtim menggunakan pengenalan wajah (128-D embedding lokal & terenkripsi)",
                      consentedBy: payload.consentedBy,
                      recordedBy: actor.username,
                      consentedAt: fallbackNow,
                      retentionUntil: fallbackRetention.toISOString().slice(0, 10),
                      status: "ACTIVE",
                    }
                  : undefined,
              warning: "SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi di server.",
            });
          }

          const ensureRes = await ensureGenerusExistsInSupabase(db, generus.id);
          if (!ensureRes.ok) {
            return jsonResponse(
              { success: false, dbSynced: false, error: ensureRes.error },
              400,
            );
          }

          const now = new Date();
          const nowStr = now.toISOString();

          if (payload.action === "MARK_FACE_STATUS") {
            const { generusId, registrationStatus } = payload;
            try {
              const { data: existingProfile } = await db
                .from("face_profiles")
                .select("id")
                .eq("generus_id", generusId)
                .maybeSingle();

              if (existingProfile?.id) {
                const { error } = await db
                  .from("face_profiles")
                  .update({
                    registration_status: registrationStatus,
                    updated_at: nowStr,
                  })
                  .eq("generus_id", generusId);
                if (error) {
                  return jsonResponse({ success: false, error: error.message }, 500);
                }
              }
            } catch {
              // face_profiles table optional until 20261202 applied
            }
            return jsonResponse({
              success: true,
              dbSynced: true,
              registrationStatus,
            });
          }

          if (payload.action === "REVOKE_FACE") {
            const { generusId, reason } = payload;
            await db.from("face_templates").delete().eq("generus_id", generusId);
            await db
              .from("face_enrollments")
              .update({ status: "revoked", updated_at: nowStr })
              .eq("generus_id", generusId);
            await db.from("face_profiles").delete().eq("generus_id", generusId);
            await db
              .from("biometric_consents")
              .upsert(
                {
                  generus_id: generusId,
                  consent_given: false,
                  consent_purpose:
                    "Pencabutan persetujuan & penghapusan permanen template wajah.",
                  consented_by: actor.username,
                  recorded_by: actor.username,
                  consented_at: nowStr,
                  retention_until: nowStr.slice(0, 10),
                  status: "REVOKED",
                  revoked_at: nowStr,
                  revoked_reason: reason,
                },
                { onConflict: "generus_id" },
              );

            return jsonResponse({
              success: true,
              dbSynced: true,
              registrationStatus: "BELUM_TERDAFTAR",
            });
          }

          // ENROLL_FACE
          const {
            generusId,
            embedding,
            modelVersion,
            qualityScore,
            livenessVerified,
            consentedBy,
            retentionDays = 365,
          } = payload;

          // Server-side 1:N anti-duplicate face enrollment check across active templates
          const existingTplRes = await db
            .from("face_templates")
            .select("generus_id, embedding, is_active")
            .eq("is_active", true)
            .neq("generus_id", generusId)
            .limit(3000);

          const otherTemplates = (!existingTplRes.error && existingTplRes.data ? existingTplRes.data : [])
            .map((row: Record<string, unknown>) => ({
              generusId: String(row.generus_id),
              embedding: parseNumericArray(row.embedding),
              isActive: Boolean(row.is_active),
            }))
            .filter((t) => {
              if (t.embedding.length !== 128) return false;
              const owner = jamaahStore.jamaah.find((j) => j.id === t.generusId);
              return !owner?.isMerged && !owner?.isDeleted;
            });

          const dupOwner = findDuplicateFaceOwner(embedding, otherTemplates, generusId, 0.42);
          if (dupOwner) {
            const ownerRecord = jamaahStore.jamaah.find((j) => j.id === dupOwner.matchedGenerusId);
            const ownerLabel = ownerRecord
              ? `${ownerRecord.namaLengkap} (${ownerRecord.nisInternal})`
              : dupOwner.matchedGenerusId;
            return jsonResponse(
              {
                success: false,
                duplicateFace: true,
                matchedGenerusId: dupOwner.matchedGenerusId,
                dbSynced: false,
                error: `Wajah ini sudah terdaftar atas nama ${ownerLabel} (kemiripan ${dupOwner.confidence}%). Pendaftaran wajah ganda ke biodata berbeda ditolak.`,
              },
              409,
            );
          }

          const retentionUntil = new Date(
            now.getTime() + retentionDays * 24 * 60 * 60 * 1000,
          )
            .toISOString()
            .slice(0, 10);

          const consentRes = await db.from("biometric_consents").upsert(
            {
              generus_id: generusId,
              consent_given: true,
              consent_purpose:
                "Vektor matematis wajah (tanpa foto mentah) untuk presensi kegiatan PPG Magetan Timur.",
              consented_by: consentedBy.trim(),
              recorded_by: actor.username,
              consented_at: nowStr,
              retention_until: retentionUntil,
              status: "ACTIVE",
              revoked_at: null,
              revoked_reason: null,
            },
            { onConflict: "generus_id" },
          );
          if (consentRes.error) {
            return jsonResponse(
              {
                success: false,
                dbSynced: false,
                error: `Gagal menyimpan persetujuan biometrik: ${consentRes.error.message}`,
              },
              500,
            );
          }

          const profileRes = await db
            .from("face_profiles")
            .upsert(
              {
                generus_id: generusId,
                face_template: embedding,
                model_version: modelVersion,
                registration_status: "BERHASIL_TERDAFTAR",
                quality_score: qualityScore,
                liveness_verified: livenessVerified,
                consent_given: true,
                registered_at: nowStr,
                updated_at: nowStr,
                created_by: actor.username,
              },
              { onConflict: "generus_id" },
            )
            .select("*")
            .single();

          // Save/update face_enrollments without relying on UNIQUE(generus_id)
          const existingEnroll = await db
            .from("face_enrollments")
            .select("id")
            .eq("generus_id", generusId)
            .maybeSingle();

          const enrollRes = existingEnroll.data?.id
            ? await db
                .from("face_enrollments")
                .update({
                  status: "active",
                  model_version: modelVersion,
                  enrolled_by: actor.username,
                  consent_acknowledged: true,
                  updated_at: nowStr,
                })
                .eq("id", existingEnroll.data.id)
                .select("*")
                .single()
            : await db
                .from("face_enrollments")
                .insert({
                  generus_id: generusId,
                  status: "active",
                  model_version: modelVersion,
                  enrolled_by: actor.username,
                  consent_acknowledged: true,
                  created_at: nowStr,
                  updated_at: nowStr,
                })
                .select("*")
                .single();

          if (enrollRes.error) {
            return jsonResponse(
              {
                success: false,
                dbSynced: false,
                error: `Gagal menyimpan face_enrollments ke Supabase: ${enrollRes.error.message}`,
              },
              500,
            );
          }

          await db.from("face_templates").delete().eq("generus_id", generusId);
          const tplRes = await db
            .from("face_templates")
            .insert({
              enrollment_id: enrollRes.data.id,
              generus_id: generusId,
              embedding,
              quality_score: Number((qualityScore / 100).toFixed(3)),
              is_active: true,
              created_at: nowStr,
            })
            .select("*")
            .single();

          if (tplRes.error) {
            return jsonResponse(
              {
                success: false,
                dbSynced: false,
                error: `Gagal menyimpan face_templates ke Supabase: ${tplRes.error.message}`,
              },
              500,
            );
          }

          return jsonResponse({
            success: true,
            dbSynced: true,
            profile: {
              id: String(profileRes.data?.id || enrollRes.data.id),
              generusId,
              registrationStatus: "BERHASIL_TERDAFTAR",
              modelVersion,
              qualityScore,
              livenessVerified,
              consentGiven: true,
              registeredAt: nowStr,
              updatedAt: nowStr,
              createdBy: actor.username,
            },
            enrollment: {
              id: String(enrollRes.data.id),
              generusId,
              status: "active",
              registrationStatus: "BERHASIL_TERDAFTAR",
              modelVersion,
              enrolledBy: actor.username,
              consentAcknowledged: true,
              qualityScore,
              livenessVerified,
              createdAt: String(enrollRes.data.created_at),
              updatedAt: nowStr,
            },
            template: {
              id: String(tplRes.data.id),
              enrollmentId: String(enrollRes.data.id),
              generusId,
              embedding,
              qualityScore: Number(tplRes.data.quality_score),
              isActive: true,
              createdAt: String(tplRes.data.created_at),
            },
            consent: {
              generusId,
              consentGiven: true,
              consentedBy: consentedBy.trim(),
              recordedBy: actor.username,
              consentedAt: nowStr,
              retentionUntil,
              status: "ACTIVE",
            },
          });
        } catch (err) {
          return jsonResponse(
            {
              success: false,
              error: err instanceof Error ? err.message : "Internal server error",
            },
            500,
          );
        }
      },
    },
  },
});
