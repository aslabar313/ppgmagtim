// ============================================================================
// PRESENSI KEHADIRAN — RBAC & SCOPE-BASED ACCESS CONTROL
// Memisahkan kewenangan kelola kegiatan, operasi presensi, laporan, & koreksi.
// ============================================================================

import { getUserDetails } from "../mockData";
import { getJamaahStore, normalizeDesaNameStr, normalizeGroupName } from "../jamaah/jamaahService";
import type { AttendanceEvent } from "./types";

export type PresensiRoleLevel =
  "SUPERADMIN" | "ADMIN_DAERAH" | "ADMIN_DESA" | "ADMIN_KELOMPOK" | "PENGAJAR" | "VIEWER";

export interface PresensiActorPermissions {
  canViewDashboard: boolean;
  canManageMasterActivities: boolean;
  canManageDevices: boolean;
  canManageRfidCards: boolean;
  canManageFaceConfig: boolean;
  canManageEvents: boolean;
  canOperateAttendance: boolean;
  canApplyDirectCorrection: boolean;
  canRequestCorrection: boolean;
  canExportReports: boolean;
  canViewAuditTrail: boolean;
}

export interface PresensiActor {
  username: string;
  rawRole: string;
  roleLevel: PresensiRoleLevel;
  scopeType: "DAERAH" | "DESA" | "KELOMPOK";
  scopeLabel: string;
  desaName?: string;
  kelompokName?: string;
  permissions: PresensiActorPermissions;
}

function resolveRoleLevel(rawRole: string): PresensiRoleLevel {
  const r = (rawRole || "").trim().toLowerCase();
  if (r === "super admin" || r === "superadmin") return "SUPERADMIN";
  if (r === "admin daerah") return "ADMIN_DAERAH";
  if (r === "admin desa") return "ADMIN_DESA";
  if (r === "admin kelompok") return "ADMIN_KELOMPOK";
  if (r === "pengajar" || r === "guru") return "PENGAJAR";
  return "VIEWER";
}

export const EXCLUSIVE_MASTER_ACTIVITY_MANAGER_USERNAME = "superadminaldi";

export function isSuperadminAldiUsername(username?: string | null): boolean {
  return (username || "").trim().toLowerCase() === EXCLUSIVE_MASTER_ACTIVITY_MANAGER_USERNAME;
}

export function isSuperadminAldi(actorOrUsername?: PresensiActor | string | null): boolean {
  if (!actorOrUsername) return false;
  if (typeof actorOrUsername === "string") {
    return isSuperadminAldiUsername(actorOrUsername);
  }
  return (
    actorOrUsername.roleLevel === "SUPERADMIN" &&
    isSuperadminAldiUsername(actorOrUsername.username)
  );
}

function buildPermissions(
  roleLevel: PresensiRoleLevel,
  canonicalUsername?: string,
): PresensiActorPermissions {
  switch (roleLevel) {
    case "SUPERADMIN":
      return {
        canViewDashboard: true,
        canManageMasterActivities: isSuperadminAldiUsername(canonicalUsername),
        canManageDevices: true,
        canManageRfidCards: true,
        canManageFaceConfig: true,
        canManageEvents: true,
        canOperateAttendance: true,
        canApplyDirectCorrection: true,
        canRequestCorrection: true,
        canExportReports: true,
        canViewAuditTrail: true,
      };
    case "ADMIN_DAERAH":
      return {
        canViewDashboard: true,
        canManageMasterActivities: false,
        canManageDevices: true,
        canManageRfidCards: true,
        canManageFaceConfig: false,
        canManageEvents: true,
        canOperateAttendance: true,
        canApplyDirectCorrection: true,
        canRequestCorrection: true,
        canExportReports: true,
        canViewAuditTrail: true,
      };
    case "ADMIN_DESA":
      return {
        canViewDashboard: true,
        canManageMasterActivities: false,
        canManageDevices: false,
        canManageRfidCards: true,
        canManageFaceConfig: false,
        canManageEvents: true,
        canOperateAttendance: true,
        canApplyDirectCorrection: true,
        canRequestCorrection: true,
        canExportReports: true,
        canViewAuditTrail: false,
      };
    case "ADMIN_KELOMPOK":
      return {
        canViewDashboard: true,
        canManageMasterActivities: false,
        canManageDevices: false,
        canManageRfidCards: true,
        canManageFaceConfig: false,
        canManageEvents: true,
        canOperateAttendance: true,
        canApplyDirectCorrection: true,
        canRequestCorrection: true,
        canExportReports: true,
        canViewAuditTrail: false,
      };
    case "PENGAJAR":
      return {
        canViewDashboard: true,
        canManageMasterActivities: false,
        canManageDevices: false,
        canManageRfidCards: false,
        canManageFaceConfig: false,
        canManageEvents: false,
        canOperateAttendance: true,
        canApplyDirectCorrection: false,
        canRequestCorrection: true,
        canExportReports: false,
        canViewAuditTrail: false,
      };
    case "VIEWER":
    default:
      return {
        canViewDashboard: true,
        canManageMasterActivities: false,
        canManageDevices: false,
        canManageRfidCards: false,
        canManageFaceConfig: false,
        canManageEvents: false,
        canOperateAttendance: false,
        canApplyDirectCorrection: false,
        canRequestCorrection: false,
        canExportReports: false,
        canViewAuditTrail: false,
      };
  }
}

export function resolvePresensiActor(
  username?: string,
  roleOverride?: string,
  scopeOverride?: string,
): PresensiActor {
  const cleanUser = (username || "").trim();
  const details = cleanUser ? getUserDetails(cleanUser) : undefined;
  const rawRole = details?.role || roleOverride || "Viewer";
  const rawScope = details?.scope || scopeOverride || "Semua";
  const roleLevel = resolveRoleLevel(rawRole);
  const store = getJamaahStore();

  let scopeType: "DAERAH" | "DESA" | "KELOMPOK" = "DAERAH";
  let desaName: string | undefined;
  let kelompokName: string | undefined;

  if (roleLevel === "SUPERADMIN" || roleLevel === "ADMIN_DAERAH") {
    scopeType = "DAERAH";
  } else if (roleLevel === "ADMIN_DESA") {
    scopeType = "DESA";
    const normalizedDesa = normalizeDesaNameStr(rawScope);
    const matchedDesa = store.desas.find(
      (d) => d.nama.toLowerCase() === normalizedDesa.toLowerCase(),
    );
    desaName = matchedDesa?.nama || normalizedDesa;
  } else if (roleLevel === "ADMIN_KELOMPOK" || roleLevel === "PENGAJAR") {
    scopeType = "KELOMPOK";
    const normalizedKlp = normalizeGroupName(rawScope);
    const matchedKlp = store.kelompoks.find(
      (k) => k.namaKelompok.toLowerCase() === normalizedKlp.toLowerCase(),
    );
    if (matchedKlp) {
      kelompokName = matchedKlp.namaKelompok;
      const matchedDesa = store.desas.find((d) => d.id === matchedKlp.desaId);
      desaName = matchedDesa?.nama;
    } else {
      // Strictly reject ambiguous "Desa ..." scope on kelompok-level roles (fix legacy bypass bug)
      kelompokName = /^desa\s+/i.test(rawScope.trim())
        ? "__UNASSIGNED_KELOMPOK__"
        : normalizedKlp || "__UNASSIGNED_KELOMPOK__";
    }
  } else {
    // Viewer scoped by active scope
    if (/^desa\s+/i.test(rawScope.trim())) {
      scopeType = "DESA";
      desaName = normalizeDesaNameStr(rawScope);
    } else if (
      rawScope.trim() &&
      rawScope.trim().toLowerCase() !== "semua" &&
      rawScope.trim().toLowerCase() !== "daerah magetan timur"
    ) {
      scopeType = "KELOMPOK";
      kelompokName = normalizeGroupName(rawScope);
    }
  }

  const canonicalUsername = details?.username || cleanUser || "guest";
  return {
    username: canonicalUsername,
    rawRole,
    roleLevel,
    scopeType,
    scopeLabel: kelompokName || desaName || "Daerah Magetan Timur",
    desaName,
    kelompokName,
    permissions: buildPermissions(roleLevel, canonicalUsername),
  };
}

export function getBrowserPresensiActor(userRole?: string): PresensiActor {
  if (typeof window === "undefined") {
    return resolvePresensiActor("viewer", userRole || "Viewer", "Semua");
  }
  const username = localStorage.getItem("sim_tpq_logged_user") || "";
  const storedRole = userRole || localStorage.getItem("sim_tpq_logged_role") || "Viewer";
  const scope = localStorage.getItem("sim_tpq_active_scope") || "Semua";
  return resolvePresensiActor(username, storedRole, scope);
}

export function isDaerahLevelActor(actor: PresensiActor): boolean {
  return actor.roleLevel === "SUPERADMIN" || actor.roleLevel === "ADMIN_DAERAH";
}

export function canActorAccessDesa(actor: PresensiActor, targetDesa?: string): boolean {
  if (isDaerahLevelActor(actor)) return true;
  if (actor.scopeType === "DAERAH" && actor.roleLevel === "VIEWER") return true;
  if (!targetDesa) return false;
  if (actor.desaName) {
    return (
      normalizeDesaNameStr(actor.desaName).toLowerCase() ===
      normalizeDesaNameStr(targetDesa).toLowerCase()
    );
  }
  return false;
}

export function canActorAccessKelompok(
  actor: PresensiActor,
  targetKelompok?: string,
  targetDesa?: string,
): boolean {
  if (isDaerahLevelActor(actor)) return true;
  if (actor.scopeType === "DAERAH" && actor.roleLevel === "VIEWER") return true;
  if (actor.scopeType === "DESA") {
    // Always verify targetKelompok belongs to actor's desa if targetKelompok is provided (prevent spoofed targetDesa)
    if (targetKelompok) {
      const store = getJamaahStore();
      const klp = store.kelompoks.find(
        (k) => k.namaKelompok.toLowerCase() === normalizeGroupName(targetKelompok).toLowerCase(),
      );
      if (klp) {
        const desa = store.desas.find((d) => d.id === klp.desaId);
        return desa ? canActorAccessDesa(actor, desa.nama) : false;
      }
      // If targetKelompok isn't a known kelompok name (e.g., DESA-level event summary), check targetDesa
      if (targetDesa) return canActorAccessDesa(actor, targetDesa);
      return false;
    }
    if (targetDesa) return canActorAccessDesa(actor, targetDesa);
    return false;
  }
  if (!targetKelompok || !actor.kelompokName) return false;
  return (
    normalizeGroupName(actor.kelompokName).toLowerCase() ===
    normalizeGroupName(targetKelompok).toLowerCase()
  );
}

export function canActorAccessEvent(actor: PresensiActor, event: AttendanceEvent): boolean {
  if (isDaerahLevelActor(actor)) return true;
  if (actor.scopeType === "DAERAH" && actor.roleLevel === "VIEWER") return true;
  if (event.petugasUsernames.includes(actor.username)) return true;

  if (actor.scopeType === "DESA") {
    if (event.cakupan === "DAERAH") return true; // Desa can view daerah events
    if (event.desaName) return canActorAccessDesa(actor, event.desaName);
    if (event.kelompokName) return canActorAccessKelompok(actor, event.kelompokName);
    return false;
  }

  // KELOMPOK / PENGAJAR
  if (event.cakupan === "KELOMPOK") {
    return canActorAccessKelompok(actor, event.kelompokName, event.desaName);
  }
  if (event.cakupan === "DESA") {
    return canActorAccessDesa(actor, event.desaName);
  }
  return event.cakupan === "DAERAH";
}

export function canActorManageEvent(actor: PresensiActor, event: AttendanceEvent): boolean {
  if (!actor.permissions.canManageEvents) return false;
  if (actor.roleLevel === "SUPERADMIN") return true;
  if (actor.roleLevel === "ADMIN_DAERAH") {
    return event.cakupan === "DAERAH";
  }
  if (actor.roleLevel === "ADMIN_DESA") {
    return (
      event.cakupan === "DESA" &&
      canActorAccessDesa(actor, event.desaName)
    );
  }
  if (actor.roleLevel === "ADMIN_KELOMPOK") {
    return (
      event.cakupan === "KELOMPOK" &&
      canActorAccessKelompok(actor, event.kelompokName, event.desaName)
    );
  }
  return false;
}

export function canActorOperateEventAttendance(
  actor: PresensiActor,
  event: AttendanceEvent,
): boolean {
  if (!actor.permissions.canOperateAttendance) return false;
  if (isDaerahLevelActor(actor)) return true;
  if (event.petugasUsernames.includes(actor.username)) return true;
  if (actor.roleLevel === "ADMIN_DESA") {
    return (
      event.cakupan !== "DAERAH" &&
      (event.kelompokName
        ? canActorAccessKelompok(actor, event.kelompokName, event.desaName)
        : canActorAccessDesa(actor, event.desaName))
    );
  }
  if (actor.roleLevel === "ADMIN_KELOMPOK" || actor.roleLevel === "PENGAJAR") {
    return (
      event.cakupan === "KELOMPOK" &&
      canActorAccessKelompok(actor, event.kelompokName, event.desaName)
    );
  }
  return false;
}
