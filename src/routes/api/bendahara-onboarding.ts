// ============================================================================
// SERVER API ROUTE: /api/bendahara-onboarding
// Strictly Super Admin only: inspects singleton Bendahara Daerah account state
// and provisions an invite-based Supabase Auth user ONLY when official contact
// information is provided by the administrator.
// ============================================================================

import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { resolveAuthenticatedRequestUser } from "@/lib/serverAuth";
import { getServerSupabaseClient } from "@/lib/presensi/serverSupabaseHydrator";
import {
  getBendaharaDaerahStatus,
  provisionBendaharaDaerahAccount,
} from "@/lib/bendaharaAuth";

const inviteSchema = z.object({
  fullName: z.string().min(3).max(120),
  email: z.string().email().max(160),
  phone: z.string().min(8).max(30).optional(),
  redirectTo: z.string().url().optional(),
});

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
      { success: false, error: "FORBIDDEN: Hanya Super Admin yang dapat mengelola akun Bendahara Daerah." },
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
      { success: false, error: "FORBIDDEN: Hanya Super Admin yang dapat mengundang akun Bendahara Daerah." },
      403
    );
  }

  const raw = await request.json().catch(() => null);
  const parsed = inviteSchema.safeParse(raw);
  if (!parsed.success) {
    return jsonResp(
      {
        success: false,
        error: parsed.error.issues[0]?.message || "Format nama/email/telepon tidak valid.",
      },
      400
    );
  }

  const res = await provisionBendaharaDaerahAccount({
    db: getServerSupabaseClient(),
    actorUsername: actor.username,
    actorRole: actor.role,
    fullName: parsed.data.fullName,
    email: parsed.data.email,
    phone: parsed.data.phone,
    redirectTo: parsed.data.redirectTo,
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
