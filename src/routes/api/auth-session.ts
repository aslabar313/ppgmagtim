// ============================================================================
// SERVER API ROUTE: /api/auth-session
// Issues & validates HttpOnly signed session cookies without adding login friction.
// Supports canonical PPG directory accounts AND Supabase Auth app_metadata
// singleton Bendahara Daerah accounts (with no shared default password).
// ============================================================================

import { createFileRoute } from "@tanstack/react-router";
import {
  authenticateLoginAndIssueCookie,
  buildLogoutCookieHeader,
  resolveAuthenticatedRequestUser,
} from "@/lib/serverAuth";
import {
  authenticateBendaharaByUsernamePassword,
  authenticateBendaharaViaSupabase,
} from "@/lib/bendaharaAuth";
import { getServerSupabaseClient } from "@/lib/presensi/serverSupabaseHydrator";

function jsonResp(payload: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...(extraHeaders || {}),
    },
  });
}

export const Route = createFileRoute("/api/auth-session")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const user = resolveAuthenticatedRequestUser(request);
        if (!user) {
          return jsonResp({ authenticated: false, actor: null }, 200);
        }
        return jsonResp({
          authenticated: true,
          actor: {
            username: user.username,
            role: user.role,
            level: user.level,
            scope: user.scope,
            adminNum: user.adminNum,
          },
        });
      },

      POST: async ({ request }) => {
        try {
          const body = (await request.json().catch(() => ({}))) as {
            username?: string;
            password?: string;
            supabaseAccessToken?: string;
          };

          if (body.supabaseAccessToken) {
            const sbRes = await authenticateBendaharaViaSupabase({
              db: getServerSupabaseClient(),
              supabaseAccessToken: String(body.supabaseAccessToken),
              request,
            });
            if (!sbRes.ok || !sbRes.user || !sbRes.setCookieHeader) {
              return jsonResp(
                { success: false, error: sbRes.error || "Token Supabase tidak valid." },
                401
              );
            }
            return jsonResp(
              { success: true, actor: sbRes.user },
              200,
              { "Set-Cookie": sbRes.setCookieHeader }
            );
          }

          const username = String(body.username || "").trim();
          const password = String(body.password || "");
          if (!username || !password) {
            return jsonResp({ success: false, error: "Username dan password wajib diisi." }, 400);
          }

          const res = authenticateLoginAndIssueCookie(username, password, request);
          if (res.ok && res.user && res.setCookieHeader) {
            return jsonResp(
              {
                success: true,
                actor: {
                  username: res.user.username,
                  role: res.user.role,
                  level: res.user.level,
                  scope: res.user.scope,
                  adminNum: res.user.adminNum,
                },
              },
              200,
              { "Set-Cookie": res.setCookieHeader }
            );
          }

          // Fallback to Supabase-backed Bendahara Daerah login (email or protected username)
          if (username.includes("@")) {
            const sbRes = await authenticateBendaharaViaSupabase({
              db: getServerSupabaseClient(),
              email: username,
              password,
              request,
            });
            if (sbRes.ok && sbRes.user && sbRes.setCookieHeader) {
              return jsonResp(
                { success: true, actor: sbRes.user },
                200,
                { "Set-Cookie": sbRes.setCookieHeader }
              );
            }
            return jsonResp(
              { success: false, error: sbRes.error || "Email atau password tidak valid." },
              401
            );
          }

          const unameRes = await authenticateBendaharaByUsernamePassword({
            db: getServerSupabaseClient(),
            username,
            password,
            request,
          });
          if (unameRes.ok && unameRes.user && unameRes.setCookieHeader) {
            return jsonResp(
              { success: true, actor: unameRes.user },
              200,
              { "Set-Cookie": unameRes.setCookieHeader }
            );
          }

          return jsonResp(
            { success: false, error: unameRes.error || res.error || "Autentikasi gagal." },
            401
          );
        } catch (err) {
          return jsonResp(
            { success: false, error: err instanceof Error ? err.message : "Auth server error" },
            500
          );
        }
      },

      DELETE: async ({ request }) => {
        return jsonResp(
          { success: true },
          200,
          { "Set-Cookie": buildLogoutCookieHeader(request) }
        );
      },
    },
  },
});
