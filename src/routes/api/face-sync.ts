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
import {
  FACE_MODEL_VERSION,
  calculateFloat32Distance,
  classifyDuplicateFaceCheck,
  computeFaceSimilarityMetrics,
  computeVectorNorm,
  ensureUnitVector,
  normalizeEmbedding,
} from "@/lib/faceRecognitionEngine";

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
    overrideDuplicateCheck: z.boolean().optional(),
    overrideReason: z.string().max(300).optional(),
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
          const queryAction = url.searchParams.get("action") || "";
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
          const activeJamaahById = new Map(
            jamaahStore.jamaah
              .filter((j) => !j.isMerged && !j.isDeleted)
              .map((j) => [j.id, j]),
          );
          const allJamaahById = new Map(jamaahStore.jamaah.map((j) => [j.id, j]));

          if (queryAction === "AUDIT_TEMPLATES") {
            if (!isDaerahLevelActor(actor) && !actor.permissions.canManageFaceConfig) {
              return jsonResponse(
                {
                  success: false,
                  error: "FORBIDDEN: Audit forensik template biometrik hanya untuk Admin berwenang.",
                },
                403,
              );
            }
            const focusQuery = (url.searchParams.get("q") || "").trim().toLowerCase();
            const [allTplRes, allProfRes, allEnrollRes] = await Promise.all([
              db.from("face_templates").select("id, enrollment_id, generus_id, embedding, quality_score, is_active, created_at").limit(3000),
              db.from("face_profiles").select("generus_id, registration_status, model_version, quality_score, updated_at").limit(3000),
              db.from("face_enrollments").select("id, generus_id, status, model_version, updated_at").limit(3000),
            ]);
            if (allTplRes.error) {
              return jsonResponse({ success: false, error: allTplRes.error.message }, 500);
            }
            const tplRows = Array.isArray(allTplRes.data) ? allTplRes.data : [];
            const profByGid = new Map(
              (!allProfRes.error && allProfRes.data ? allProfRes.data : []).map((p: Record<string, unknown>) => [
                String(p.generus_id),
                p,
              ]),
            );
            const enrollCountByGid = new Map<string, number>();
            for (const e of !allEnrollRes.error && allEnrollRes.data ? allEnrollRes.data : []) {
              const gid = String((e as Record<string, unknown>).generus_id || "");
              if ((e as Record<string, unknown>).status === "active") {
                enrollCountByGid.set(gid, (enrollCountByGid.get(gid) || 0) + 1);
              }
            }
            const tplCountByGid = new Map<string, number>();
            const parsedTemplates = tplRows.map((row: Record<string, unknown>) => {
              const gid = String(row.generus_id || "");
              const rawVec = parseNumericArray(row.embedding);
              const normVal = Number(computeVectorNorm(rawVec).toFixed(4));
              const unitVec = ensureUnitVector(rawVec);
              if (row.is_active) {
                tplCountByGid.set(gid, (tplCountByGid.get(gid) || 0) + 1);
              }
              return {
                templateId: String(row.id),
                generusId: gid,
                isActive: Boolean(row.is_active),
                vectorDim: rawVec.length,
                vectorNorm: normVal,
                isVectorValid: Boolean(unitVec),
                unitVec,
                qualityScore: Number(row.quality_score || 0),
                createdAt: String(row.created_at || ""),
              };
            });

            const activeParsed = parsedTemplates.filter((t) => t.isActive && t.unitVec);
            const auditedRows = parsedTemplates
              .map((t) => {
                const owner = allJamaahById.get(t.generusId);
                const prof = profByGid.get(t.generusId) as Record<string, unknown> | undefined;
                const anomalyFlags: string[] = [];
                if (!owner) anomalyFlags.push("ORPHAN_NO_GENERUS");
                else if (owner.isDeleted) anomalyFlags.push("DELETED_OWNER");
                else if (owner.isMerged) anomalyFlags.push("MERGED_OWNER");
                if (!t.isVectorValid || t.vectorDim !== 128) anomalyFlags.push("CORRUPT_VECTOR");
                if (t.vectorNorm > 1.15 || t.vectorNorm < 0.85) anomalyFlags.push("NON_UNIT_NORM");
                if ((tplCountByGid.get(t.generusId) || 0) > 1) anomalyFlags.push("DUPLICATE_TEMPLATE_FOR_OWNER");

                let nearestGid: string | null = null;
                let nearestName: string | null = null;
                let nearestDist: number | null = null;
                let nearestCos: number | null = null;
                let cosSum = 0;
                let otherCnt = 0;
                if (t.unitVec && t.isActive) {
                  for (const other of activeParsed) {
                    if (other.templateId === t.templateId || !other.unitVec) continue;
                    if (other.generusId === t.generusId) continue;
                    const d = calculateFloat32Distance(t.unitVec, other.unitVec);
                    const m = computeFaceSimilarityMetrics(d);
                    cosSum += m.cosineSimilarity;
                    otherCnt++;
                    if (nearestDist === null || d < nearestDist) {
                      nearestDist = m.euclideanDistance;
                      nearestCos = m.cosineSimilarity;
                      nearestGid = other.generusId;
                      nearestName = allJamaahById.get(other.generusId)?.namaLengkap || other.generusId;
                    }
                  }
                }
                const meanCos = otherCnt > 0 ? Number((cosSum / otherCnt).toFixed(4)) : null;
                if (otherCnt >= 3 && meanCos !== null && meanCos > 0.895) {
                  anomalyFlags.push("HUBNESS_CENTROID_RISK");
                }
                if (nearestDist !== null && nearestDist < 0.32) {
                  anomalyFlags.push("CLOSE_PAIR_COLLISION_RISK");
                }

                return {
                  templateId: t.templateId,
                  generusId: t.generusId,
                  namaLengkap: owner?.namaLengkap || "(Orphan / Tidak Ditemukan)",
                  nisInternal: owner?.nisInternal || "-",
                  isActive: t.isActive,
                  profileStatus: prof ? String(prof.registration_status || "-") : "MISSING_PROFILE",
                  modelVersion: prof ? String(prof.model_version || FACE_MODEL_VERSION) : FACE_MODEL_VERSION,
                  activeEnrollmentCount: enrollCountByGid.get(t.generusId) || 0,
                  activeTemplateCountForOwner: tplCountByGid.get(t.generusId) || 0,
                  vectorDim: t.vectorDim,
                  vectorNorm: t.vectorNorm,
                  isVectorValid: t.isVectorValid,
                  qualityScore: t.qualityScore,
                  nearestOtherGenerusId: nearestGid,
                  nearestOtherName: nearestName,
                  nearestOtherDistance: nearestDist,
                  nearestOtherCosine: nearestCos,
                  meanCosineToOthers: meanCos,
                  anomalyFlags,
                  createdAt: t.createdAt,
                };
              })
              .filter((r) => {
                if (!focusQuery) return true;
                return (
                  r.namaLengkap.toLowerCase().includes(focusQuery) ||
                  r.generusId.toLowerCase().includes(focusQuery) ||
                  r.nisInternal.toLowerCase().includes(focusQuery)
                );
              });

            return jsonResponse({
              success: true,
              auditGeneratedAt: new Date().toISOString(),
              totalTemplates: auditedRows.length,
              activeTemplates: auditedRows.filter((r) => r.isActive).length,
              rows: auditedRows,
            });
          }

          const scopedGenerusIds = !scope.isDaerahWide
            ? jamaahStore.jamaah
                .filter((j) => !j.isMerged && !j.isDeleted && scope.kelompokIds.includes(j.kelompokId))
                .map((j) => j.id)
            : null;

          // PENTING: Template tanpa pemilik aktif (yatim / terhapus / merged) TIDAK BOLEH
          // pernah masuk ke kandidat aktif untuk role mana pun, termasuk Superadmin/Daerah.
          const isAllowedGenerus = (generusId: string): boolean => {
            const j = activeJamaahById.get(generusId);
            if (!j) return false;
            if (isDaerahLevelActor(actor)) {
              if (scopedGenerusIds) return scopedGenerusIds.includes(generusId);
              return true;
            }
            const klp = klpObjById.get(j.kelompokId);
            const klpName = klp?.namaKelompok || "";
            const desaName = klp ? desaById.get(klp.desaId) || "" : "";
            return canActorAccessKelompok(actor, klpName, desaName);
          };

          const emptyList = Promise.resolve({ data: [], error: null });
          const hasEmptyScope = Array.isArray(scopedGenerusIds) && scopedGenerusIds.length === 0;

          const [profilesRes, enrollmentsRes, templatesRes, consentsRes, eventsRes, inactiveTplRes] =
            hasEmptyScope
              ? await Promise.all([emptyList, emptyList, emptyList, emptyList, emptyList, emptyList])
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
                  db.from("face_templates").select("id, generus_id, is_active").eq("is_active", false).limit(1000),
                ]);

          const rawProfiles = !profilesRes.error && profilesRes.data ? profilesRes.data : [];
          const rawEnrollments = !enrollmentsRes.error && enrollmentsRes.data ? enrollmentsRes.data : [];
          const rawTemplates = !templatesRes.error && templatesRes.data ? templatesRes.data : [];
          const inactiveTemplateCount =
            !inactiveTplRes.error && Array.isArray(inactiveTplRes.data) ? inactiveTplRes.data.length : 0;

          // Identifikasi data biometrik tanpa pemilik valid (yatim / biodata terhapus) hanya sebagai metadata audit
          const orphanMap = new Map<
            string,
            {
              generusId: string;
              reason: "MISSING_BIODATA" | "SOFT_DELETED_BIODATA" | "MERGED_BIODATA";
              sourceTables: string[];
              updatedAt: string;
            }
          >();
          const inspectOrphan = (rowGid: unknown, sourceTable: string, activeFlag: boolean, updatedAt: string) => {
            if (!activeFlag || !isDaerahLevelActor(actor)) return;
            const gid = String(rowGid || "");
            if (!gid || activeJamaahById.has(gid)) return;
            const knownRow = allJamaahById.get(gid);
            const reason = !knownRow
              ? "MISSING_BIODATA"
              : knownRow.isDeleted
                ? "SOFT_DELETED_BIODATA"
                : "MERGED_BIODATA";
            const existing = orphanMap.get(gid);
            if (existing) {
              if (!existing.sourceTables.includes(sourceTable)) existing.sourceTables.push(sourceTable);
            } else {
              orphanMap.set(gid, { generusId: gid, reason, sourceTables: [sourceTable], updatedAt });
            }
          };

          for (const p of rawProfiles as Array<Record<string, unknown>>) {
            inspectOrphan(
              p.generus_id,
              "face_profiles",
              String(p.registration_status || "") === "BERHASIL_TERDAFTAR",
              String(p.updated_at || ""),
            );
          }
          for (const e of rawEnrollments as Array<Record<string, unknown>>) {
            inspectOrphan(
              e.generus_id,
              "face_enrollments",
              String(e.status || "") === "active",
              String(e.updated_at || e.created_at || ""),
            );
          }
          for (const t of rawTemplates as Array<Record<string, unknown>>) {
            inspectOrphan(
              t.generus_id,
              "face_templates",
              Boolean(t.is_active),
              String(t.created_at || ""),
            );
          }

          const profilesFromTable = rawProfiles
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

          const enrollments = rawEnrollments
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
            ? rawTemplates
                .filter(
                  (t: Record<string, unknown>) =>
                    Boolean(t.is_active) && isAllowedGenerus(String(t.generus_id)),
                )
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
                ? activeJamaahById.get(String(ev.matched_generus_id))?.namaLengkap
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
              unverifiedOrphans: Array.from(orphanMap.values()),
              auditSummary: {
                activeTemplateCount: templates.length,
                inactiveTemplateCount,
                orphanCount: orphanMap.size,
              },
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
            (j) => j.id === targetGenerusId && !j.isMerged && !j.isDeleted,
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

          // ENROLL_FACE (Measured & non-destructive insert-before-deactivate)
          const enrollStartMs = Date.now();
          const {
            generusId,
            embedding: rawEmbedding,
            modelVersion,
            qualityScore,
            livenessVerified,
            consentedBy,
            retentionDays = 365,
            overrideDuplicateCheck = false,
            overrideReason = "",
          } = payload;

          const embedding = normalizeEmbedding(rawEmbedding);
          const normSq = embedding.reduce((acc, v) => acc + v * v, 0);
          if (embedding.length !== 128 || !Number.isFinite(normSq) || normSq < 0.5) {
            return jsonResponse(
              {
                success: false,
                duplicateStatus: "INCONCLUSIVE",
                needsRetake: true,
                dbSynced: false,
                error: "Vektor embedding 128-D tidak valid. Ulangi pemindaian wajah.",
              },
              422,
            );
          }

          // Server-side 1:N anti-duplicate face enrollment check across VALID, ACTIVE, NON-DELETED templates only
          // WAJIB fail-closed (BAGIAN 4): jika query template gagal, hentikan pendaftaran agar tidak membuat duplikat.
          const dbCheckStartMs = Date.now();
          const existingTplRes = await db
            .from("face_templates")
            .select("generus_id, embedding, is_active")
            .eq("is_active", true)
            .limit(3000);
          const dbCheckMs = Date.now() - dbCheckStartMs;

          if (existingTplRes.error) {
            return jsonResponse(
              {
                success: false,
                duplicateStatus: "INCONCLUSIVE",
                decisionCategory: "UNCERTAIN_MATCH",
                needsRetake: true,
                dbSynced: false,
                error:
                  "Pemeriksaan kandidat wajah di database sedang mengalami gangguan. Pendaftaran dihentikan sementara untuk menjaga keakuratan identitas.",
              },
              503,
            );
          }

          const activeCandidates = (
            existingTplRes.data || []
          )
            .map((row: Record<string, unknown>) => ({
              generusId: String(row.generus_id),
              embedding: parseNumericArray(row.embedding),
              isActive: Boolean(row.is_active),
            }))
            .filter((t) => {
              if (!t.isActive || t.embedding.length !== 128) return false;
              const owner = jamaahStore.jamaah.find((j) => j.id === t.generusId);
              return Boolean(owner) && !owner!.isMerged && !owner!.isDeleted;
            });

          const dupCheck = classifyDuplicateFaceCheck(embedding, activeCandidates, generusId);
          if (dupCheck.status === "POSSIBLE_OTHER_OWNER") {
            const canOverride =
              Boolean(overrideDuplicateCheck) &&
              overrideReason.trim().length >= 5 &&
              !dupCheck.isHighConfidenceMatch;
            if (!canOverride) {
              const ownerRecord = jamaahStore.jamaah.find(
                (j) => j.id === dupCheck.matchedGenerusId,
              );
              const ownerLabel = ownerRecord
                ? `${ownerRecord.namaLengkap} (${ownerRecord.nisInternal})`
                : dupCheck.matchedGenerusId || "Generus lain";
              return jsonResponse(
                {
                  success: false,
                  duplicateFace: true,
                  duplicateStatus: "POSSIBLE_OTHER_OWNER",
                  decisionCategory: "VERIFIED_DIFFERENT_IDENTITY",
                  matchedGenerusId: dupCheck.matchedGenerusId,
                  confidence: dupCheck.confidence,
                  cosineSimilarity: dupCheck.cosineSimilarity,
                  isHighConfidenceMatch: dupCheck.isHighConfidenceMatch,
                  needsAdminReview: true,
                  dbSynced: false,
                  error: `Wajah ini terindikasi sudah terdaftar pada biodata lain (${ownerLabel}, skor ${dupCheck.confidence}%). Pendaftaran dihentikan sementara untuk pemeriksaan admin.`,
                },
                409,
              );
            }
          } else if (dupCheck.status === "INCONCLUSIVE") {
            const canProceedBorderline =
              Boolean(overrideDuplicateCheck) && overrideReason.trim().length >= 5;
            if (!canProceedBorderline) {
              return jsonResponse(
                {
                  success: false,
                  duplicateFace: false,
                  duplicateStatus: "INCONCLUSIVE",
                  decisionCategory: "UNCERTAIN_MATCH",
                  confidence: dupCheck.confidence,
                  cosineSimilarity: dupCheck.cosineSimilarity,
                  needsAdminReview: true,
                  needsRetake: true,
                  dbSynced: false,
                  error: dupCheck.message,
                },
                422,
              );
            }
          }

          const retentionUntil = new Date(
            now.getTime() + retentionDays * 24 * 60 * 60 * 1000,
          )
            .toISOString()
            .slice(0, 10);

          // Jalankan upsert consent, upsert profile, & lookup enrollment secara PARALEL (pangkas 2 round-trip serial)
          const dbWriteStartMs = Date.now();
          const [consentRes, profileRes, existingEnroll] = await Promise.all([
            db.from("biometric_consents").upsert(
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
            ),
            db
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
              .single(),
            db
              .from("face_enrollments")
              .select("id")
              .eq("generus_id", generusId)
              .order("updated_at", { ascending: false })
              .limit(1)
              .maybeSingle(),
          ]);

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

          // Non-destructive atomic swap: INSERT template baru terlebih dahulu; template lama baru dinonaktifkan setelah read-back sukses!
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

          if (tplRes.error || !tplRes.data?.id) {
            return jsonResponse(
              {
                success: false,
                dbSynced: false,
                error: `Gagal menyimpan face_templates ke Supabase: ${tplRes.error?.message || "Record template tidak terbentuk."}`,
              },
              500,
            );
          }
          const dbWriteMs = Date.now() - dbWriteStartMs;

          // Verifikasi read-back untuk memastikan relasi generus_id & status aktif benar
          const readBackStartMs = Date.now();
          const verifyRes = await db
            .from("face_templates")
            .select("id, generus_id, is_active, enrollment_id")
            .eq("id", tplRes.data.id)
            .single();
          const readBackMs = Date.now() - readBackStartMs;

          if (
            verifyRes.error ||
            !verifyRes.data ||
            String(verifyRes.data.generus_id) !== generusId ||
            !verifyRes.data.is_active
          ) {
            return jsonResponse(
              {
                success: false,
                dbSynced: false,
                readBackVerified: false,
                error:
                  "Verifikasi baca-ulang template wajah gagal memastikan kepemilikan identitas di database.",
              },
              500,
            );
          }

          // Deactivate previous active templates for the SAME generusId (preserves backup & audit trail)
          const cleanupTasks: Array<PromiseLike<unknown>> = [
            db
              .from("face_templates")
              .update({ is_active: false })
              .eq("generus_id", generusId)
              .neq("id", tplRes.data.id),
          ];
          if (overrideDuplicateCheck && overrideReason.trim().length >= 5) {
            cleanupTasks.push(
              db.from("face_scan_events").insert({
                session_name: "ENROLLMENT_DUPLICATE_REVIEW_OVERRIDE",
                kelompok: klp?.namaKelompok || "-",
                tanggal: nowStr.slice(0, 10),
                matched_generus_id: generusId,
                confidence_score: dupCheck.confidence || null,
                status_result: "manual_fallback",
                failure_reason: `Override admin (${actor.username}): ${overrideReason.trim()}`.slice(0, 290),
                scanned_by: actor.username,
              }),
            );
          }
          await Promise.allSettled(cleanupTasks);

          return jsonResponse({
            success: true,
            dbSynced: true,
            readBackVerified: true,
            timingMs: {
              totalMs: Date.now() - enrollStartMs,
              dbCheckMs,
              dbWriteMs,
              readBackMs,
            },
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
