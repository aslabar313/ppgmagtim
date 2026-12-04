// ============================================================================
// SERVER-ONLY BENDAHARA DAERAH SINGLETON ONBOARDING & AUTHENTICATION HELPER
// Security invariants:
//   * Uses service_role strictly on server (never imported by client bundles).
//   * Enforces exact singleton count (max 1 non-suspended bendahara_daerah).
//   * Never creates dummy emails/phones or shared default passwords (`admin123`).
//   * Supports both username+private-scrypt-password AND email invite flows.
//   * Authorizes strictly via protected DB tables / `app_metadata`
//     (NEVER trusts user-editable `user_metadata`).
// ============================================================================

import crypto from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { issueSupabaseSessionForTrustedActor } from "./serverAuth";

export interface BendaharaSingletonStatus {
  roleCode: "bendahara_daerah";
  roleConfigured: boolean;
  exists: boolean;
  count: number;
  hasPasswordConfigured: boolean;
  awaitingContactInfo: boolean;
  accounts: Array<{
    username: string;
    fullName: string;
    emailMasked: string | null;
    phoneMasked: string | null;
    status: string;
    activationMethod: string;
    invitedAt: string | null;
    activatedAt: string | null;
  }>;
}

const FORBIDDEN_DEFAULT_PASSWORDS = new Set([
  "admin123",
  "password",
  "12345678",
  "bendahara",
  "bendahara123",
]);

export function hashAccountPassword(password: string): string {
  const clean = String(password || "");
  if (clean.length < 8) {
    throw new Error("WEAK_PASSWORD: Password minimal 8 karakter.");
  }
  if (FORBIDDEN_DEFAULT_PASSWORDS.has(clean.toLowerCase())) {
    throw new Error(
      "WEAK_PASSWORD: Tidak boleh menggunakan password default/umum (seperti admin123)."
    );
  }
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(clean, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function verifyAccountPasswordHash(password: string, storedHash: string): boolean {
  if (!password || !storedHash) return false;
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hexDigest] = parts;
  if (!salt || !hexDigest) return false;
  const expected = Buffer.from(hexDigest, "hex");
  const actual = crypto.scryptSync(password, salt, expected.length);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

function maskEmail(email?: string | null): string | null {
  if (!email) return null;
  return email.replace(/(^.{2}).*(@.*$)/, "$1***$2");
}

function maskPhone(phone?: string | null): string | null {
  if (!phone) return null;
  return phone.replace(/.(?=.{4})/g, "*");
}

function isSuspiciousDummyContact(email: string, phone?: string): boolean {
  const lower = email.trim().toLowerCase();
  const dummyDomains = ["@example.com", "@example.org", "@test.com", "@dummy.com", "@localhost"];
  if (dummyDomains.some((d) => lower.endsWith(d))) return true;
  if (lower.startsWith("test@") || lower.startsWith("dummy@") || lower.startsWith("fake@")) {
    return true;
  }
  if (phone && /^(081234567890|0000|123456)/.test(phone.trim())) return true;
  return false;
}

export async function getBendaharaDaerahStatus(
  db: SupabaseClient | null
): Promise<BendaharaSingletonStatus> {
  if (!db) {
    return {
      roleCode: "bendahara_daerah",
      roleConfigured: true,
      exists: false,
      count: 0,
      hasPasswordConfigured: false,
      awaitingContactInfo: true,
      accounts: [],
    };
  }

  const [roleRes, accRes, usersRes] = await Promise.all([
    db.from("app_roles").select("kode").eq("kode", "bendahara_daerah").maybeSingle(),
    db
      .from("app_user_accounts")
      .select("id, username, full_name, email, phone, status, activation_method, invited_at, activated_at")
      .eq("role_code", "bendahara_daerah")
      .neq("status", "SUSPENDED"),
    db.auth.admin.listUsers({ page: 1, perPage: 200 }),
  ]);

  const dbAccounts = Array.isArray(accRes.data) ? accRes.data : [];
  const authBendahara = (usersRes.data?.users || []).filter(
    (u) => u.app_metadata?.role === "bendahara_daerah"
  );

  let hasPasswordConfigured = false;
  if (dbAccounts[0]?.id) {
    const credRes = await db
      .from("app_user_credentials")
      .select("account_id")
      .eq("account_id", dbAccounts[0].id)
      .maybeSingle();
    hasPasswordConfigured = Boolean(credRes.data?.account_id);
  }

  const count = Math.max(dbAccounts.length, authBendahara.length);

  return {
    roleCode: "bendahara_daerah",
    roleConfigured: Boolean(roleRes.data?.kode),
    exists: count > 0,
    count,
    hasPasswordConfigured,
    awaitingContactInfo: count === 0,
    accounts: dbAccounts.map((a: Record<string, unknown>) => ({
      username: String(a.username || ""),
      fullName: String(a.full_name || ""),
      emailMasked: maskEmail(a.email ? String(a.email) : null),
      phoneMasked: maskPhone(a.phone ? String(a.phone) : null),
      status: String(a.status || "PENDING_ACTIVATION"),
      activationMethod: String(a.activation_method || "USERNAME_PASSWORD"),
      invitedAt: a.invited_at ? String(a.invited_at) : null,
      activatedAt: a.activated_at ? String(a.activated_at) : null,
    })),
  };
}

export async function setBendaharaUsernamePassword(params: {
  db: SupabaseClient | null;
  actorUsername: string;
  actorRole: string;
  password: string;
  fullName?: string;
}): Promise<{
  ok: boolean;
  httpStatus?: number;
  error?: string;
  username?: string;
}> {
  if (params.actorRole !== "Super Admin" && params.actorRole !== "Superadmin") {
    return {
      ok: false,
      httpStatus: 403,
      error: "FORBIDDEN: Hanya Super Admin yang berwenang mengatur password Bendahara Daerah.",
    };
  }
  if (!params.db) {
    return {
      ok: false,
      httpStatus: 503,
      error: "Koneksi Supabase server belum tersedia.",
    };
  }

  let hashed: string;
  try {
    hashed = hashAccountPassword(params.password);
  } catch (err) {
    return {
      ok: false,
      httpStatus: 400,
      error: err instanceof Error ? err.message : "Password tidak valid.",
    };
  }

  const existingAccRes = await params.db
    .from("app_user_accounts")
    .select("id, username, status")
    .eq("role_code", "bendahara_daerah")
    .neq("status", "SUSPENDED")
    .maybeSingle();

  let accountId = existingAccRes.data?.id ? String(existingAccRes.data.id) : "";
  let username = existingAccRes.data?.username
    ? String(existingAccRes.data.username)
    : "bendaharadaerah";

  if (!accountId) {
    const nowIso = new Date().toISOString();
    const ins = await params.db
      .from("app_user_accounts")
      .insert({
        username: "bendaharadaerah",
        full_name: (params.fullName || "Bendahara Daerah PPG Magetan Timur").trim(),
        email: null,
        phone: null,
        role_code: "bendahara_daerah",
        level: "daerah",
        scope: "Daerah Magetan Timur",
        status: "ACTIVE",
        activation_method: "USERNAME_PASSWORD",
        activated_at: nowIso,
        created_by: params.actorUsername,
        updated_by: params.actorUsername,
      })
      .select("id, username")
      .single();

    if (ins.error || !ins.data) {
      return {
        ok: false,
        httpStatus: ins.error?.code === "23505" ? 409 : 500,
        error: ins.error?.message || "Gagal membuat akun Bendahara Daerah.",
      };
    }
    accountId = String(ins.data.id);
    username = String(ins.data.username);
  }

  const { error: credErr } = await params.db.from("app_user_credentials").upsert(
    {
      account_id: accountId,
      password_hash: hashed,
      updated_by: params.actorUsername,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "account_id" }
  );

  if (credErr) {
    return {
      ok: false,
      httpStatus: 500,
      error: credErr.message,
    };
  }

  await params.db.from("audit_logs").insert({
    actor_username: params.actorUsername,
    actor_role: params.actorRole,
    entity_type: "app_user_credentials",
    entity_id: accountId,
    action: "SET_BENDAHARA_DAERAH_PASSWORD",
    details: { username, roleCode: "bendahara_daerah" },
  });

  return { ok: true, username };
}

export async function authenticateBendaharaByUsernamePassword(params: {
  db: SupabaseClient | null;
  username: string;
  password: string;
  request?: Request;
}) {
  if (!params.db) {
    return { ok: false, error: "Autentikasi server belum tersedia." };
  }

  const trimmed = params.username.trim().toLowerCase();
  const normalized = trimmed.replace(/[^a-z0-9]/g, "");
  const candidates = Array.from(new Set([trimmed, normalized].filter(Boolean)));
  if (candidates.length === 0 || !params.password) {
    return { ok: false, error: "Username atau password tidak valid." };
  }

  const { data: acc, error: accErr } = await params.db
    .from("app_user_accounts")
    .select("id, username, role_code, status")
    .in("username", candidates)
    .eq("role_code", "bendahara_daerah")
    .maybeSingle();

  if (accErr || !acc) {
    return { ok: false, error: "Akun Bendahara Daerah tidak ditemukan." };
  }

  const { data: cred, error: credErr } = await params.db
    .from("app_user_credentials")
    .select("password_hash")
    .eq("account_id", acc.id)
    .maybeSingle();

  if (credErr || !cred?.password_hash) {
    return {
      ok: false,
      error: "Password akun Bendahara Daerah belum diatur oleh Super Admin.",
    };
  }

  if (!verifyAccountPasswordHash(params.password, String(cred.password_hash))) {
    return { ok: false, error: "Username atau password Bendahara Daerah salah." };
  }

  return issueSupabaseSessionForTrustedActor({
    authUserId: String(acc.id),
    username: String(acc.username),
    appMetadataRole: "bendahara_daerah",
    accountRoleCode: String(acc.role_code),
    accountStatus: String(acc.status),
    request: params.request,
  });
}

export async function provisionBendaharaDaerahAccount(params: {
  db: SupabaseClient | null;
  actorUsername: string;
  actorRole: string;
  fullName: string;
  email: string;
  phone?: string;
  redirectTo?: string;
}): Promise<{
  ok: boolean;
  error?: string;
  httpStatus?: number;
  account?: {
    authUserId: string;
    emailMasked: string | null;
    phoneMasked: string | null;
    status: string;
    activationMethod: string;
  };
}> {
  if (params.actorRole !== "Super Admin" && params.actorRole !== "Superadmin") {
    return {
      ok: false,
      httpStatus: 403,
      error: "FORBIDDEN: Hanya Super Admin yang berwenang menyiapkan akun Bendahara Daerah.",
    };
  }
  if (!params.db) {
    return {
      ok: false,
      httpStatus: 503,
      error: "Koneksi Supabase server belum tersedia.",
    };
  }

  const cleanName = params.fullName.trim();
  const cleanEmail = params.email.trim().toLowerCase();
  const cleanPhone = (params.phone || "").trim();

  if (cleanName.length < 3) {
    return { ok: false, httpStatus: 400, error: "Nama lengkap Bendahara Daerah wajib diisi." };
  }
  if (isSuspiciousDummyContact(cleanEmail, cleanPhone)) {
    return {
      ok: false,
      httpStatus: 400,
      error:
        "Email/nomor telepon harus merupakan kontak resmi yang valid, bukan data placeholder atau fiktif.",
    };
  }

  const currentStatus = await getBendaharaDaerahStatus(params.db);
  if (currentStatus.exists) {
    return {
      ok: false,
      httpStatus: 409,
      error:
        "SINGLETON_ALREADY_EXISTS: Akun khusus Bendahara Daerah sudah ada. Tidak diperbolehkan membuat akun ganda.",
    };
  }

  // Send secure Supabase invite link (no default password created!)
  const inviteRes = await params.db.auth.admin.inviteUserByEmail(cleanEmail, {
    redirectTo: params.redirectTo,
    data: { full_name: cleanName },
  });

  if (inviteRes.error || !inviteRes.data?.user) {
    return {
      ok: false,
      httpStatus: 400,
      error: inviteRes.error?.message || "Gagal membuat undangan Supabase Auth.",
    };
  }

  const createdAuthUser = inviteRes.data.user;

  // Bind admin-controlled `app_metadata` ONLY (never user_metadata for roles!)
  const metaRes = await params.db.auth.admin.updateUserById(createdAuthUser.id, {
    app_metadata: {
      role: "bendahara_daerah",
      level: "daerah",
      scope: "Daerah Magetan Timur",
      singleton: true,
    },
  });

  if (metaRes.error) {
    await params.db.auth.admin.deleteUser(createdAuthUser.id).catch(() => {});
    return {
      ok: false,
      httpStatus: 500,
      error: `Gagal menetapkan app_metadata role: ${metaRes.error.message}`,
    };
  }

  const nowIso = new Date().toISOString();
  const { error: dbErr } = await params.db.from("app_user_accounts").insert({
    auth_user_id: createdAuthUser.id,
    username: cleanEmail,
    full_name: cleanName,
    email: cleanEmail,
    phone: cleanPhone || null,
    role_code: "bendahara_daerah",
    level: "daerah",
    scope: "Daerah Magetan Timur",
    status: "PENDING_ACTIVATION",
    activation_method: "SUPABASE_INVITE",
    invited_at: nowIso,
    created_by: params.actorUsername,
    updated_by: params.actorUsername,
  });

  if (dbErr) {
    await params.db.auth.admin.deleteUser(createdAuthUser.id).catch(() => {});
    return {
      ok: false,
      httpStatus: dbErr.code === "23505" ? 409 : 500,
      error:
        dbErr.code === "23505"
          ? "SINGLETON_ALREADY_EXISTS: Batas 1 akun Bendahara Daerah sudah terpakai."
          : dbErr.message,
    };
  }

  await params.db.from("audit_logs").insert({
    actor_username: params.actorUsername,
    actor_role: params.actorRole,
    entity_type: "app_user_accounts",
    entity_id: createdAuthUser.id,
    action: "PROVISION_BENDAHARA_DAERAH_INVITE",
    details: {
      roleCode: "bendahara_daerah",
      emailMasked: maskEmail(cleanEmail),
      activationMethod: "SUPABASE_INVITE",
    },
  });

  return {
    ok: true,
    account: {
      authUserId: createdAuthUser.id,
      emailMasked: maskEmail(cleanEmail),
      phoneMasked: maskPhone(cleanPhone),
      status: "PENDING_ACTIVATION",
      activationMethod: "SUPABASE_INVITE",
    },
  };
}

export async function authenticateBendaharaViaSupabase(params: {
  db: SupabaseClient | null;
  email?: string;
  password?: string;
  supabaseAccessToken?: string;
  request?: Request;
}) {
  const url = process.env.SUPABASE_URL || "";
  const anonKey =
    process.env.SUPABASE_PUBLISHABLE_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";

  if (!params.db || !url || !anonKey) {
    return { ok: false, error: "Autentikasi Supabase tidak tersedia." };
  }

  let verifiedUser: { id: string; email?: string; app_metadata?: Record<string, unknown> } | null =
    null;

  if (params.supabaseAccessToken) {
    const userRes = await params.db.auth.getUser(params.supabaseAccessToken);
    if (userRes.error || !userRes.data?.user) {
      return { ok: false, error: "Token sesi Supabase tidak valid." };
    }
    verifiedUser = userRes.data.user;
  } else if (params.email && params.password) {
    const anonClient = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const signRes = await anonClient.auth.signInWithPassword({
      email: params.email.trim().toLowerCase(),
      password: params.password,
    });
    if (signRes.error || !signRes.data?.user) {
      return { ok: false, error: "Email atau password tidak valid." };
    }
    verifiedUser = signRes.data.user;
  } else {
    return { ok: false, error: "Kredensial login tidak lengkap." };
  }

  // Strictly ignore user_metadata; require admin-managed app_metadata.role === 'bendahara_daerah'
  const appMetaRole = String(verifiedUser.app_metadata?.role || "");
  if (appMetaRole !== "bendahara_daerah") {
    return {
      ok: false,
      error: "Akun tidak memiliki hak akses role terproteksi bendahara_daerah pada app_metadata.",
    };
  }

  const { data: acc, error: accErr } = await params.db
    .from("app_user_accounts")
    .select("id, username, role_code, status")
    .eq("auth_user_id", verifiedUser.id)
    .maybeSingle();

  if (accErr || !acc) {
    return { ok: false, error: "Profil akun terlindungi tidak ditemukan." };
  }

  let effectiveStatus = String(acc.status);
  if (effectiveStatus === "PENDING_ACTIVATION") {
    const nowIso = new Date().toISOString();
    await params.db
      .from("app_user_accounts")
      .update({ status: "ACTIVE", activated_at: nowIso, updated_at: nowIso })
      .eq("id", acc.id);
    effectiveStatus = "ACTIVE";
  }

  return issueSupabaseSessionForTrustedActor({
    authUserId: verifiedUser.id,
    username: String(acc.username || verifiedUser.email || "bendahara_daerah"),
    appMetadataRole: appMetaRole,
    accountRoleCode: String(acc.role_code),
    accountStatus: effectiveStatus,
    request: params.request,
  });
}
