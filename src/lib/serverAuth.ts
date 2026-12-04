// ============================================================================
// SERVER-ONLY SESSION & AUTHENTICATION HELPER
// Issues & verifies HMAC-SHA256 signed session tokens/cookies.
// Supports both canonical PPG directory accounts AND Supabase Auth
// `app_metadata`-backed singleton accounts (e.g. `bendahara_daerah`).
// NEVER trusts `user_metadata` or client-supplied role/scope overrides.
// ============================================================================

import crypto from "node:crypto";
import { getUserDetails, verifyCredentials, type UserDetails } from "./mockData";

export const SESSION_COOKIE_NAME = "ppg_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days for operational continuity

export interface SignedSessionPayload {
  username: string;
  role: string;
  scope: string;
  authSource?: "directory" | "supabase_auth";
  authUserId?: string;
  iat: number;
  exp: number;
}

const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString("hex");

function getSigningSecret(): string {
  return (
    process.env.AUTH_SESSION_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.RFID_SECRET_TOKEN ||
    EPHEMERAL_FALLBACK_SECRET
  );
}

function base64UrlEncode(input: string): string {
  return Buffer.from(input, "utf8").toString("base64url");
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8");
}

function signData(encodedPayload: string): string {
  return crypto
    .createHmac("sha256", getSigningSecret())
    .update(encodedPayload)
    .digest("base64url");
}

export function buildSessionCookieHeader(token: string, request?: Request): string {
  const isHttps =
    request?.url.startsWith("https://") ||
    request?.headers.get("x-forwarded-proto") === "https";
  const secureFlag = isHttps ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(
    token
  )}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}${secureFlag}`;
}

export function issueSessionToken(username: string): {
  token: string;
  payload: SignedSessionPayload;
  user: UserDetails;
} | null {
  const user = getUserDetails(username);
  if (!user) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  const payload: SignedSessionPayload = {
    username: user.username,
    role: user.role,
    scope: user.scope,
    authSource: "directory",
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SECONDS,
  };

  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = signData(encoded);
  return {
    token: `${encoded}.${sig}`,
    payload,
    user,
  };
}

/**
 * Issues a signed session token for an authenticated Supabase Auth user
 * strictly verified against `app_metadata` and protected `app_user_accounts`.
 * NEVER reads `user_metadata`.
 */
export function issueSupabaseSessionForTrustedActor(params: {
  authUserId: string;
  username: string;
  appMetadataRole: string;
  accountRoleCode: string;
  accountStatus: string;
  request?: Request;
}): {
  ok: boolean;
  user?: UserDetails;
  token?: string;
  setCookieHeader?: string;
  error?: string;
} {
  if (params.accountStatus !== "ACTIVE") {
    return { ok: false, error: "Akun belum aktif atau sedang dinonaktifkan." };
  }
  if (
    params.appMetadataRole !== "bendahara_daerah" ||
    params.accountRoleCode !== "bendahara_daerah"
  ) {
    return {
      ok: false,
      error: "FORBIDDEN: Klaim app_metadata atau tabel role terlindungi tidak cocok.",
    };
  }

  const user: UserDetails = {
    username: params.username,
    role: "bendahara_daerah",
    level: "daerah",
    scope: "Daerah Magetan Timur",
    adminNum: 1,
  };

  const nowSec = Math.floor(Date.now() / 1000);
  const payload: SignedSessionPayload = {
    username: user.username,
    role: "bendahara_daerah",
    scope: user.scope,
    authSource: "supabase_auth",
    authUserId: params.authUserId,
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SECONDS,
  };

  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = signData(encoded);
  const token = `${encoded}.${sig}`;

  return {
    ok: true,
    user,
    token,
    setCookieHeader: buildSessionCookieHeader(token, params.request),
  };
}

export function verifySessionToken(token?: string | null): UserDetails | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.trim().split(".");
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSig = signData(encoded);
  const a = Buffer.from(providedSig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(base64UrlDecode(encoded)) as SignedSessionPayload;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!parsed.username || !parsed.exp || parsed.exp < nowSec) {
      return null;
    }
    if (
      parsed.authSource === "supabase_auth" &&
      parsed.role === "bendahara_daerah" &&
      parsed.authUserId
    ) {
      return {
        username: parsed.username,
        role: "bendahara_daerah",
        level: "daerah",
        scope: "Daerah Magetan Timur",
        adminNum: 1,
      };
    }
    // Re-resolve canonical directory role & scope from trusted server directory
    return getUserDetails(parsed.username);
  } catch {
    return null;
  }
}

export function parseCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const idx = pair.indexOf("=");
    if (idx === -1) continue;
    const k = pair.slice(0, idx).trim();
    if (k === name) {
      return decodeURIComponent(pair.slice(idx + 1).trim());
    }
  }
  return null;
}

export function extractRequestSessionToken(request: Request): string | null {
  const authHeader = request.headers.get("authorization");
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  return parseCookieValue(request.headers.get("cookie"), SESSION_COOKIE_NAME);
}

/**
 * Resolves the authenticated actor strictly from the signed session cookie or Bearer token.
 * Client-supplied username/role/scope parameters are NEVER trusted to escalate identity.
 */
export function resolveAuthenticatedRequestUser(request: Request): UserDetails | null {
  const token = extractRequestSessionToken(request);
  return verifySessionToken(token);
}

export function authenticateLoginAndIssueCookie(
  username: string,
  password: string,
  request?: Request
): {
  ok: boolean;
  user?: UserDetails;
  token?: string;
  setCookieHeader?: string;
  error?: string;
} {
  const auth = verifyCredentials(username, password);
  if (!auth || !auth.success) {
    return { ok: false, error: "Username atau password tidak valid." };
  }
  const issued = issueSessionToken(username);
  if (!issued) {
    return { ok: false, error: "Akun tidak ditemukan." };
  }

  return {
    ok: true,
    user: issued.user,
    token: issued.token,
    setCookieHeader: buildSessionCookieHeader(issued.token, request),
  };
}

export function buildLogoutCookieHeader(request?: Request): string {
  const isHttps =
    request?.url.startsWith("https://") ||
    request?.headers.get("x-forwarded-proto") === "https";
  const secureFlag = isHttps ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`;
}
