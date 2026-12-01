// ============================================================================
// SERVER API ROUTE: /api/auth-session
// Issues & validates HttpOnly signed session cookies without adding login friction.
// ============================================================================

import { createFileRoute } from "@tanstack/react-router";
import {
  authenticateLoginAndIssueCookie,
  buildLogoutCookieHeader,
  resolveAuthenticatedRequestUser,
} from "@/lib/serverAuth";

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
          };
          const username = String(body.username || "").trim();
          const password = String(body.password || "");
          if (!username || !password) {
            return jsonResp({ success: false, error: "Username dan password wajib diisi." }, 400);
          }

          const res = authenticateLoginAndIssueCookie(username, password, request);
          if (!res.ok || !res.user || !res.setCookieHeader) {
            return jsonResp({ success: false, error: res.error || "Autentikasi gagal." }, 401);
          }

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
            { "Set-Cookie": res.setCookieHeader },
          );
        } catch (err) {
          return jsonResp(
            { success: false, error: err instanceof Error ? err.message : "Auth server error" },
            500,
          );
        }
      },

      DELETE: async ({ request }) => {
        return jsonResp(
          { success: true },
          200,
          { "Set-Cookie": buildLogoutCookieHeader(request) },
        );
      },
    },
  },
});
