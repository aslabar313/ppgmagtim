// ============================================================================
// SERVER-ONLY SESSION & AUTHENTICATION HELPER
// Issues & verifies HMAC-SHA256 signed session tokens/cookies.
// Preserves frictionless Admin Kelompok login UX while preventing
// unauthenticated API impersonation (?username=superadminaldi) & scope tampering.
// ============================================================================

import crypto from "node:crypto";
import { getUserDetails, verifyCredentials, type UserDetails } from "./mockData";

export const SESSION_COOKIE_NAME = "ppg_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days for frictionless operational continuity

export interface SignedSessionPayload {
  username: string;
  role: string;
  scope: string;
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
    // Always re-resolve canonical role & scope from trusted server directory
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
  request?: Request,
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

  const isHttps =
    request?.url.startsWith("https://") ||
    request?.headers.get("x-forwarded-proto") === "https";
  const secureFlag = isHttps ? "; Secure" : "";
  const setCookieHeader = `${SESSION_COOKIE_NAME}=${encodeURIComponent(
    issued.token,
  )}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}${secureFlag}`;

  return {
    ok: true,
    user: issued.user,
    token: issued.token,
    setCookieHeader,
  };
}

export function buildLogoutCookieHeader(request?: Request): string {
  const isHttps =
    request?.url.startsWith("https://") ||
    request?.headers.get("x-forwarded-proto") === "https";
  const secureFlag = isHttps ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`;
}
