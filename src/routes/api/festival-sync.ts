// ============================================================================
// SERVER API ROUTE: /api/festival-sync
// LAYER 2 SECURITY: Server-Side Auth, Strict RBAC, Zod Validation, CSPRNG Draw,
// Supabase Persistence (`fg_state_store` + `fg_draw_*`), & Realtime Broadcast
// ============================================================================

import { createFileRoute } from "@tanstack/react-router";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { resolveAuthenticatedRequestUser } from "@/lib/serverAuth";
import {
  getServerSupabaseClient,
  hydrateJamaahStoreFromSupabase,
} from "@/lib/presensi/serverSupabaseHydrator";
import { getJamaahStore } from "@/lib/jamaah/jamaahService";
import {
  canAccessFestivalOrg,
  canJudgeAccessCompetition,
  findVillageForGroup,
  hasFestivalPermission,
  normalizeGroupCanonical,
  resolveCanonicalFestivalActor,
  type CanonicalFestivalActor,
} from "@/lib/festival/festivalAuth";
import {
  completeParticipantBiodata,
  createCompetitionRegistration,
  enrollParticipantFromGenerus,
  getFestivalStore,
  getScopedCompetitions,
  getScopedContingents,
  getScopedParticipants,
  getScopedRegistrations,
  mergeRemoteFestivalStore,
  registerGenerusToCompetition,
  registerTeamForCompetition,
  removeFestivalRegistration,
  saveFestivalStore,
  submitJudgeScore,
  updateArenaParticipantQueue,
  updateRegistrationStatus,
} from "@/lib/festival/festivalService";
import {
  cancelDrawSession,
  createOrPrepareDrawSession,
  executeRandomDraw,
  lockDrawParticipantList,
  publishDrawResults,
} from "@/lib/festival/drawEngine";
import type {
  ArenaCallStatus,
  CompetitionRound,
  DrawScopeLevel,
  EducationLevel,
  FestivalStoreState,
  FgDrawEntry,
  FgDrawSession,
  RegistrationStatus,
} from "@/lib/festival/types";

const FESTIVAL_STORE_KEY = "main_store_v3";

const festivalPostSchema = z.object({
  action: z.string().min(1).max(80),
  payload: z.record(z.unknown()).optional(),
  storeSnapshot: z.record(z.unknown()).optional(),
});

async function hydrateFestivalStoreFromSupabase(db: SupabaseClient | null): Promise<FestivalStoreState> {
  if (!db) return getFestivalStore();
  try {
    await hydrateJamaahStoreFromSupabase(db, { includeFullState: false });
    const { data, error } = await db
      .from("fg_state_store")
      .select("payload, updated_at")
      .eq("key", FESTIVAL_STORE_KEY)
      .maybeSingle();

    if (!error && data && data.payload && typeof data.payload === "object") {
      return mergeRemoteFestivalStore({
        ...(data.payload as Partial<FestivalStoreState>),
        updatedAt: typeof data.updated_at === "string" ? data.updated_at : undefined,
      });
    }
  } catch {
    // Non-fatal fallback to seeded/in-memory store when table not yet migrated
  }
  return getFestivalStore();
}

async function persistFestivalStoreToSupabase(
  db: SupabaseClient | null,
  actor: CanonicalFestivalActor,
  store: FestivalStoreState,
  updatedDrawSession?: { session: FgDrawSession; entries?: FgDrawEntry[] }
): Promise<void> {
  if (!db) return;
  try {
    await db.from("fg_state_store").upsert(
      {
        key: FESTIVAL_STORE_KEY,
        payload: store,
        updated_by: actor.username,
        updated_role: actor.role,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "key" }
    );

    // Best-effort normalized table sync for fg_draw_sessions & fg_draw_entries
    if (updatedDrawSession) {
      const s = updatedDrawSession.session;
      await db.from("fg_draw_sessions").upsert(
        {
          id: s.id,
          event_id: s.eventId,
          competition_id: s.competitionId,
          stage_id: s.stageId,
          round_label: s.roundLabel,
          draw_scope_level: s.drawScopeLevel,
          scope_village_name: s.scopeVillageName,
          scope_group_name: s.scopeGroupName,
          entity_type: s.entityType,
          status: s.status,
          participant_snapshot: s.participantSnapshot,
          participant_snapshot_hash: s.participantSnapshotHash,
          result_hash: s.resultHash,
          algorithm: s.algorithm,
          total_participants: s.totalParticipants,
          locked_by: s.lockedBy || null,
          locked_at: s.lockedAt || null,
          drawn_by: s.drawnBy || null,
          drawn_at: s.drawnAt || null,
          published_by: s.publishedBy || null,
          published_at: s.publishedAt || null,
          cancelled_by: s.cancelledBy || null,
          cancelled_at: s.cancelledAt || null,
          cancellation_reason: s.cancellationReason || null,
          queue_synced_at: s.queueSyncedAt || null,
          created_by: s.createdBy,
          created_at: s.createdAt,
          updated_at: s.updatedAt,
        },
        { onConflict: "id" }
      );

      if (updatedDrawSession.entries && updatedDrawSession.entries.length > 0) {
        await db.from("fg_draw_entries").upsert(
          updatedDrawSession.entries.map((e) => ({
            id: e.id,
            draw_session_id: e.drawSessionId,
            event_id: e.eventId,
            competition_id: e.competitionId,
            stage_id: e.stageId,
            round_label: e.roundLabel,
            registration_id: e.registrationId,
            participant_id: e.participantId,
            team_id: e.teamId,
            generus_id: e.generusId,
            nis: e.nis,
            display_name: e.displayName,
            village_name: e.villageName,
            group_name: e.groupName,
            gender: e.gender,
            initial_order: e.initialOrder,
            draw_sequence_number: e.drawSequenceNumber,
            display_number: e.displayNumber,
            drawn_at: e.drawnAt,
          })),
          { onConflict: "id" }
        );
      }
    }
  } catch {
    // Non-fatal if normalized draw tables have not been migrated in Supabase SQL Editor yet
  }
}

async function broadcastFestivalRealtimeUpdate(payload: {
  action: string;
  sessionId?: string;
  competitionId?: string;
}): Promise<void> {
  const supabaseUrl =
    process.env.SUPABASE_URL ||
    process.env.MONEV_SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    "";
  const token =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.MONEV_SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    "";
  if (!supabaseUrl || !token) return;
  try {
    await fetch(`${supabaseUrl}/realtime/v1/api/broadcast`, {
      method: "POST",
      headers: {
        apikey: token,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messages: [
          {
            topic: "festival-updates",
            event: "update",
            payload: { ...payload, at: new Date().toISOString() },
          },
          {
            topic: "realtime:festival-updates",
            event: "update",
            payload: { ...payload, at: new Date().toISOString() },
          },
        ],
      }),
    });
  } catch {
    // Best-effort realtime broadcast
  }
}

function buildFilteredStoreForActor(
  actor: CanonicalFestivalActor,
  fullStore: FestivalStoreState
): Partial<FestivalStoreState> {
  const scopedComps = getScopedCompetitions(actor);
  const scopedContingents = getScopedContingents(actor);
  const scopedParticipants = getScopedParticipants(actor);
  const scopedRegistrations = getScopedRegistrations(actor);

  // Non-privileged actors cannot see DRAFT/unpublished private state details unless needed
  const visibleDrawSessions = (fullStore.drawSessions || []).filter((s) => {
    if (
      ["Superadmin", "Admin Daerah", "Admin Festival", "Ketua Panitia", "Sekretaris", "Operator Arena", "Ketua Dewan Juri"].includes(
        actor.role
      )
    ) {
      return true;
    }
    return ["LOCKED", "DRAWING", "COMPLETED", "PUBLISHED"].includes(s.status);
  });

  const visibleSessionIds = new Set(visibleDrawSessions.map((s) => s.id));
  const visibleDrawEntries = (fullStore.drawEntries || []).filter((e) =>
    visibleSessionIds.has(e.drawSessionId)
  );

  return {
    ...fullStore,
    competitions: scopedComps,
    contingents: scopedContingents,
    participants: scopedParticipants,
    registrations: scopedRegistrations,
    drawSessions: visibleDrawSessions,
    drawEntries: visibleDrawEntries,
  };
}

export const Route = createFileRoute("/api/festival-sync")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const url = new URL(request.url);
          const requestedRegion = url.searchParams.get("region_id") || undefined;
          const requestedVillage = url.searchParams.get("village_id") || undefined;
          const requestedGroup = url.searchParams.get("group_id") || undefined;
          const requestedCompetition = url.searchParams.get("competition_id") || undefined;

          const sessionUser = resolveAuthenticatedRequestUser(request);
          if (!sessionUser) {
            return new Response(
              JSON.stringify({
                success: false,
                error: "Unauthorized (401): Sesi login tidak valid atau belum login.",
              }),
              { status: 401, headers: { "Content-Type": "application/json" } }
            );
          }

          let actor: CanonicalFestivalActor;
          try {
            actor = resolveCanonicalFestivalActor(sessionUser.username);
          } catch (err) {
            return new Response(
              JSON.stringify({
                success: false,
                error: err instanceof Error ? err.message : "Unauthorized",
              }),
              { status: 401, headers: { "Content-Type": "application/json" } }
            );
          }

          const orgCheck = canAccessFestivalOrg(
            actor,
            requestedRegion,
            requestedVillage,
            requestedGroup
          );
          if (!orgCheck.allowed) {
            return new Response(
              JSON.stringify({
                success: false,
                error: orgCheck.reason || "Forbidden (403): Cross-scope access denied.",
              }),
              { status: 403, headers: { "Content-Type": "application/json" } }
            );
          }

          const db = getServerSupabaseClient();
          const store = await hydrateFestivalStoreFromSupabase(db);

          if (actor.role === "Juri" && requestedCompetition) {
            const allowedJudge = canJudgeAccessCompetition(
              actor,
              requestedCompetition,
              store.judgeAssignments,
              store.judges
            );
            if (!allowedJudge) {
              return new Response(
                JSON.stringify({
                  success: false,
                  error: `Forbidden (403): Juri '${actor.username}' tidak ditugaskan pada lomba '${requestedCompetition}'.`,
                }),
                { status: 403, headers: { "Content-Type": "application/json" } }
              );
            }
          }

          const filteredStore = buildFilteredStoreForActor(actor, store);

          // Also return RBAC-scoped Generus hierarchy hydrated from public.generus (Single Source of Truth)
          let jamaahHierarchy: {
            desas: unknown[];
            kelompoks: unknown[];
            jamaah: unknown[];
          } | null = null;
          let jamaahDbSynced = false;
          try {
            const jStore = getJamaahStore();
            const desaById = new Map(jStore.desas.map((d) => [d.id, d.nama]));
            const klpById = new Map(jStore.kelompoks.map((k) => [k.id, k]));
            const scopedKelompoks = jStore.kelompoks.filter((k) => {
              const gCanon = normalizeGroupCanonical(k.namaKelompok);
              const dName = desaById.get(k.desaId) || findVillageForGroup(gCanon) || undefined;
              return canAccessFestivalOrg(actor, undefined, dName, gCanon).allowed;
            });
            const allowedKlpIds = new Set(scopedKelompoks.map((k) => k.id));
            const scopedJamaah = jStore.jamaah.filter((j) => {
              if (j.isDeleted || j.isMerged) return false;
              if (allowedKlpIds.has(j.kelompokId)) return true;
              const klp = klpById.get(j.kelompokId);
              if (!klp) return false;
              const gCanon = normalizeGroupCanonical(klp.namaKelompok);
              return canAccessFestivalOrg(actor, undefined, undefined, gCanon).allowed;
            });
            jamaahHierarchy = {
              desas: jStore.desas,
              kelompoks: scopedKelompoks,
              jamaah: scopedJamaah,
            };
            jamaahDbSynced = Boolean(db && jStore.jamaah.some((j) => j.createdBy !== "system_seed"));
          } catch {
            // Optional fallback
          }

          return new Response(
            JSON.stringify({
              success: true,
              actor: {
                username: actor.username,
                role: actor.role,
                regionName: actor.regionName,
                villageName: actor.villageName,
                groupName: actor.groupName,
                permissions: hasFestivalPermission(
                  actor,
                  "festival.participant.register_without_birth_date"
                )
                  ? ["festival.participant.register_without_birth_date"]
                  : [],
              },
              store: filteredStore,
              jamaahHierarchy,
              jamaahDbSynced,
              data: {
                events: store.events,
                stages: store.stages,
                categories: store.categories,
                arenas: store.arenas,
                competitions: filteredStore.competitions,
                contingents: filteredStore.contingents,
                participants: filteredStore.participants,
                registrations: getScopedRegistrations(actor, {
                  competitionId: requestedCompetition,
                  regionName: requestedRegion,
                  villageName: requestedVillage,
                  groupName: requestedGroup,
                }),
                drawSessions: filteredStore.drawSessions,
                drawEntries: filteredStore.drawEntries,
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        } catch (err) {
          return new Response(
            JSON.stringify({
              success: false,
              error: err instanceof Error ? err.message : "Internal Server Error",
            }),
            { status: 500, headers: { "Content-Type": "application/json" } }
          );
        }
      },

      POST: async ({ request }) => {
        try {
          const sessionUser = resolveAuthenticatedRequestUser(request);
          if (!sessionUser) {
            return new Response(
              JSON.stringify({
                success: false,
                error: "Unauthorized (401): Sesi login wajib diverifikasi server.",
              }),
              { status: 401, headers: { "Content-Type": "application/json" } }
            );
          }

          const rawJson = await request.json();
          const parsed = festivalPostSchema.safeParse(rawJson);
          if (!parsed.success) {
            return new Response(
              JSON.stringify({
                success: false,
                error: `Invalid payload: ${parsed.error.issues[0]?.message || "Bad Request"}`,
              }),
              { status: 400, headers: { "Content-Type": "application/json" } }
            );
          }

          let actor: CanonicalFestivalActor;
          try {
            actor = resolveCanonicalFestivalActor(sessionUser.username);
          } catch (err) {
            return new Response(
              JSON.stringify({
                success: false,
                error: err instanceof Error ? err.message : "Unauthorized",
              }),
              { status: 401, headers: { "Content-Type": "application/json" } }
            );
          }

          const db = getServerSupabaseClient();
          await hydrateFestivalStoreFromSupabase(db);

          const { action, payload = {}, storeSnapshot } = parsed.data;
          let responseData: unknown = null;
          let updatedDrawSession: { session: FgDrawSession; entries?: FgDrawEntry[] } | undefined;
          let broadcastSessionId: string | undefined;
          let broadcastCompId: string | undefined;

          if (action === "REGISTER_GENERUS_TO_COMPETITION") {
            responseData = registerGenerusToCompetition(actor, {
              generusId: String(payload.generusId || ""),
              competitionId: String(payload.competitionId || ""),
              overrideEducationLevel: payload.overrideEducationLevel as EducationLevel | undefined,
              initialStatus: (payload.initialStatus as "DRAFT" | "SUBMITTED") || "SUBMITTED",
            });
            broadcastCompId = String(payload.competitionId || "");
          } else if (action === "ENROLL_PARTICIPANT") {
            responseData = enrollParticipantFromGenerus(
              actor,
              String(payload.generusId || ""),
              payload.targetGroup ? String(payload.targetGroup) : undefined,
              payload.overrideEducationLevel as EducationLevel | undefined
            );
          } else if (action === "REGISTER_TEAM") {
            const team = registerTeamForCompetition(actor, {
              competitionId: String(payload.competitionId || ""),
              teamName: String(payload.teamName || ""),
              memberParticipantIds: Array.isArray(payload.memberParticipantIds)
                ? payload.memberParticipantIds.map(String)
                : undefined,
              memberGenerusIds: Array.isArray(payload.memberGenerusIds)
                ? payload.memberGenerusIds.map(String)
                : undefined,
              groupName: payload.groupName ? String(payload.groupName) : undefined,
              allowCrossGroup: payload.allowCrossGroup === true,
            });
            const reg = createCompetitionRegistration(actor, {
              competitionId: team.competitionId,
              participantId: null,
              teamId: team.id,
            });
            responseData = { team, registration: reg };
            broadcastCompId = team.competitionId;
          } else if (action === "COMPLETE_PARTICIPANT_BIODATA") {
            responseData = completeParticipantBiodata(actor, {
              participantId: String(payload.participantId || ""),
              birthDate:
                typeof payload.birthDate === "string" ? payload.birthDate : undefined,
              birthPlace:
                typeof payload.birthPlace === "string" ? payload.birthPlace : undefined,
            });
          } else if (action === "CREATE_REGISTRATION") {
            const registration = createCompetitionRegistration(actor, {
              competitionId: String(payload.competitionId || ""),
              participantId: payload.participantId ? String(payload.participantId) : null,
              teamId: payload.teamId ? String(payload.teamId) : null,
            });
            responseData = registration;
            broadcastCompId = registration.competitionId;
          } else if (action === "UPDATE_REGISTRATION_STATUS") {
            responseData = updateRegistrationStatus(actor, {
              registrationId: String(payload.registrationId || ""),
              newStatus: String(payload.newStatus || "VERIFIED") as RegistrationStatus,
              rejectionReason: payload.rejectionReason ? String(payload.rejectionReason) : undefined,
            });
          } else if (action === "REMOVE_REGISTRATION") {
            responseData = removeFestivalRegistration(
              actor,
              String(payload.registrationId || ""),
              payload.reason ? String(payload.reason) : undefined
            );
          } else if (action === "PREPARE_DRAW_SESSION") {
            const session = createOrPrepareDrawSession(actor, {
              competitionId: String(payload.competitionId || ""),
              roundLabel: (payload.roundLabel as CompetitionRound) || "PRELIMINARY",
              drawScopeLevel: (payload.drawScopeLevel as DrawScopeLevel) || "DAERAH",
              scopeVillageName: payload.scopeVillageName ? String(payload.scopeVillageName) : undefined,
              scopeGroupName: payload.scopeGroupName ? String(payload.scopeGroupName) : undefined,
              markReady: payload.markReady !== false,
            });
            updatedDrawSession = { session };
            responseData = session;
            broadcastSessionId = session.id;
            broadcastCompId = session.competitionId;
          } else if (action === "LOCK_DRAW_PARTICIPANTS") {
            const session = lockDrawParticipantList(actor, String(payload.sessionId || ""));
            updatedDrawSession = { session };
            responseData = session;
            broadcastSessionId = session.id;
            broadcastCompId = session.competitionId;
          } else if (action === "EXECUTE_RANDOM_DRAW") {
            const res = executeRandomDraw(actor, String(payload.sessionId || ""));
            updatedDrawSession = { session: res.session, entries: res.entries };
            responseData = res;
            broadcastSessionId = res.session.id;
            broadcastCompId = res.session.competitionId;
          } else if (action === "PUBLISH_DRAW_RESULT") {
            const res = publishDrawResults(actor, String(payload.sessionId || ""));
            updatedDrawSession = { session: res.session };
            responseData = res;
            broadcastSessionId = res.session.id;
            broadcastCompId = res.session.competitionId;
          } else if (action === "CANCEL_DRAW_SESSION") {
            const res = cancelDrawSession(actor, {
              sessionId: String(payload.sessionId || ""),
              reason: String(payload.reason || ""),
            });
            updatedDrawSession = { session: res.cancelledSession };
            responseData = res;
            broadcastSessionId = res.cancelledSession.id;
            broadcastCompId = res.cancelledSession.competitionId;
          } else if (action === "UPDATE_ARENA_QUEUE") {
            const queueItem = updateArenaParticipantQueue(actor, {
              registrationId: String(payload.registrationId || ""),
              callStatus: payload.callStatus as ArenaCallStatus | undefined,
              elapsedSeconds:
                typeof payload.elapsedSeconds === "number" ? payload.elapsedSeconds : undefined,
              notes: payload.notes ? String(payload.notes) : undefined,
            });
            responseData = queueItem;
            broadcastCompId = queueItem.competitionId;
          } else if (action === "SUBMIT_SCORE") {
            const result = submitJudgeScore(actor, {
              registrationId: String(payload.registrationId || ""),
              stageId: String(payload.stageId || "stg-penyisihan"),
              judgePosition: (Number(payload.judgePosition) || 1) as 1 | 2 | 3,
              rawScore: Number(payload.rawScore || 0),
              penaltyDeduction: Number(payload.penaltyDeduction || 0),
              judgeNotes: String(payload.judgeNotes || ""),
            });
            responseData = result;
          } else if (action === "SYNC_STORE_STATE" && storeSnapshot) {
            // Preserve existing server drawSessions if non-Superadmin tries to overwrite published draws
            const current = getFestivalStore();
            const incoming = storeSnapshot as Partial<FestivalStoreState>;
            if (actor.role !== "Superadmin") {
              delete incoming.drawSessions;
              delete incoming.drawEntries;
            }
            const merged = mergeRemoteFestivalStore({
              ...incoming,
              events: current.events,
            });
            saveFestivalStore(merged);
            responseData = { syncedAt: merged.updatedAt };
          } else {
            return new Response(
              JSON.stringify({ success: false, error: `Action '${action}' tidak dikenali.` }),
              { status: 400, headers: { "Content-Type": "application/json" } }
            );
          }

          const latestStore = getFestivalStore();
          await persistFestivalStoreToSupabase(db, actor, latestStore, updatedDrawSession);
          await broadcastFestivalRealtimeUpdate({
            action,
            sessionId: broadcastSessionId,
            competitionId: broadcastCompId,
          });

          return new Response(
            JSON.stringify({
              success: true,
              data: responseData,
              store: buildFilteredStoreForActor(actor, latestStore),
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Forbidden";
          const status = msg.includes("DENY") || msg.includes("Akses ditolak") ? 403 : 400;
          return new Response(JSON.stringify({ success: false, error: msg }), {
            status,
            headers: { "Content-Type": "application/json" },
          });
        }
      },
    },
  },
});
