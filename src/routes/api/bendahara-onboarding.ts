// ============================================================================
// SERVER API ROUTE: /api/bendahara-onboarding
// Strictly Super Admin only: inspects singleton Bendahara Daerah account state
// and sets protected username+password OR sends Supabase invite without any
// dummy contacts or shared default password.
// ============================================================================

import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { resolveAuthenticatedRequestUser } from "@/lib/serverAuth";
import { getServerSupabaseClient } from "@/lib/presensi/serverSupabaseHydrator";
import {
  getBendaharaDaerahStatus,
  provisionBendaharaDaerahAccount,
  setBendaharaUsernamePassword,
} from "@/lib/bendaharaAuth";

const postBodySchema = z.union([
  z.object({
    mode: z.literal("SET_USERNAME_PASSWORD"),
    password: z.string().min(8).max(128),
    fullName: z.string().min(3).max(120).optional(),
  }),
  z.object({
    mode: z.literal("INVITE_EMAIL").optional(),
    fullName: z.string().min(3).max(120),
    email: z.string().email().max(160),
    phone: z.string().min(8).max(30).optional(),
    redirectTo: z.string().url().optional(),
  }),
]);

function jsonResp(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export async function handleBendaharaOnboardingGet(request: Request): Promise<Response> {
  const actor = resolveAuthenticatedRequestUser(request);
  if (!actor) {
    return jsonResp({ success: false, error: "UNAUTHORIZED" }, 401);
  }
  if (actor.role !== "Super Admin" && actor.role !== "Superadmin") {
    return jsonResp(
      {
        success: false,
        error: "FORBIDDEN: Hanya Super Admin yang dapat mengelola akun Bendahara Daerah.",
      },
      403
    );
  }

  const status = await getBendaharaDaerahStatus(getServerSupabaseClient());
  return jsonResp({ success: true, status });
}

export async function handleBendaharaOnboardingPost(request: Request): Promise<Response> {
  const actor = resolveAuthenticatedRequestUser(request);
  if (!actor) {
    return jsonResp({ success: false, error: "UNAUTHORIZED" }, 401);
  }
  if (actor.role !== "Super Admin" && actor.role !== "Superadmin") {
    return jsonResp(
      {
        success: false,
        error: "FORBIDDEN: Hanya Super Admin yang dapat mengelola akun Bendahara Daerah.",
      },
      403
    );
  }

  const raw = await request.json().catch(() => null);
  const parsed = postBodySchema.safeParse(raw);
  if (!parsed.success) {
    return jsonResp(
      {
        success: false,
        error: parsed.error.issues[0]?.message || "Data pengajuan akun tidak valid.",
      },
      400
    );
  }

  const db = getServerSupabaseClient();
  const data = parsed.data;

  if ("mode" in data && data.mode === "SET_USERNAME_PASSWORD") {
    const res = await setBendaharaUsernamePassword({
      db,
      actorUsername: actor.username,
      actorRole: actor.role,
      password: data.password,
      fullName: data.fullName,
    });
    if (!res.ok) {
      return jsonResp({ success: false, error: res.error }, res.httpStatus || 400);
    }
    return jsonResp({ success: true, username: res.username }, 200);
  }

  const inviteData = data as {
    fullName: string;
    email: string;
    phone?: string;
    redirectTo?: string;
  };
  const res = await provisionBendaharaDaerahAccount({
    db,
    actorUsername: actor.username,
    actorRole: actor.role,
    fullName: inviteData.fullName,
    email: inviteData.email,
    phone: inviteData.phone,
    redirectTo: inviteData.redirectTo,
  });

  if (!res.ok) {
    return jsonResp({ success: false, error: res.error }, res.httpStatus || 400);
  }

  return jsonResp({ success: true, account: res.account }, 201);
}

export const Route = createFileRoute("/api/bendahara-onboarding")({
  server: {
    handlers: {
      GET: ({ request }) => handleBendaharaOnboardingGet(request),
      POST: ({ request }) => handleBendaharaOnboardingPost(request),
    },
  },
});
