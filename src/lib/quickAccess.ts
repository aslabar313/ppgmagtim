import { ROLE_HIERARCHY } from "./mockData";

export type QuickAccessIconKey = "database" | "monev" | "presensi" | "pendanaan" | "kurikulum";

export interface QuickAccessDefinition {
  readonly id: string;
  readonly order: number;
  readonly label: string;
  readonly description: string;
  readonly icon: QuickAccessIconKey;
  readonly targetTab: string;
  readonly fallbackTargetTab?: string;
}

export interface ResolvedQuickAccessItem extends QuickAccessDefinition {
  readonly resolvedTargetTab: string;
}

export const VALID_ADMIN_TABS = new Set<string>([
  "dashboard",
  "festival_generus",
  "database",
  "siswa",
  "guru",
  "kegiatan",
  "pendanaan",
  "kemubalighan",
  "monitoring_mubaligh",
  "presensi",
  "raport",
  "kurikulum",
  "map",
  "sarpras",
  "galeri",
  "pengumuman",
  "ranking",
  "sertifikat",
  "feedback",
  "ai_assistant",
  "whatsapp",
  "analitik",
  "safety",
  "laporan_perubahan",
  "inventaris",
]);

/**
 * Exact 5 Quick Access (Kendali Cepat) shortcuts in the required display order.
 */
export const QUICK_ACCESS_ITEMS: readonly QuickAccessDefinition[] = [
  {
    id: "database",
    order: 1,
    label: "Database",
    description: "Data santri, mubaligh & wilayah",
    icon: "database",
    targetTab: "database",
  },
  {
    id: "monev_ppg",
    order: 2,
    label: "Monev PPG",
    description: "Monitoring & evaluasi bulanan",
    icon: "monev",
    targetTab: "monitoring_mubaligh",
  },
  {
    id: "presensi_kehadiran",
    order: 3,
    label: "Presensi Kehadiran",
    description: "Absensi harian, QR & wajah",
    icon: "presensi",
    targetTab: "presensi",
  },
  {
    id: "pendanaan",
    order: 4,
    label: "Pendanaan",
    description: "Dana PPG & laporan siar-siar",
    icon: "pendanaan",
    targetTab: "pendanaan",
  },
  {
    id: "rapor_kalender_kurikulum",
    order: 5,
    label: "Rapor Kurikulum & Kalender Kurikulum",
    description: "Penilaian rapor & jadwal kurikulum",
    icon: "kurikulum",
    targetTab: "raport",
    fallbackTargetTab: "kurikulum",
  },
] as const;

export interface RoleTabAccessParams {
  role: string;
  actualMaxRole: string;
  tabName: string;
  isAldi?: boolean;
}

/**
 * Evaluates whether the active role may access a given AdminPanel tab.
 * Preserves existing role configuration without expanding or altering role matrices.
 */
export function canRoleAccessTab({
  role,
  actualMaxRole,
  tabName,
  isAldi = false,
}: RoleTabAccessParams): boolean {
  if (!VALID_ADMIN_TABS.has(tabName)) {
    return false;
  }

  if (tabName === "laporan_perubahan") {
    return isAldi;
  }

  const roleLower = String(role).toLowerCase();
  const maxRoleLower = String(actualMaxRole).toLowerCase();

  // Least-privilege isolation for singleton Bendahara Daerah account:
  // Allowed ONLY on Dashboard and Pendanaan (Kas PPG & Verifikasi Setoran).
  // Strictly denied from Database Jamaah/KK, Admin/Superadmin config, Role/Safety, etc.
  if (
    roleLower === "bendahara_daerah" ||
    roleLower === "bendahara daerah" ||
    maxRoleLower === "bendahara_daerah" ||
    maxRoleLower === "bendahara daerah" ||
    roleLower === "admin_dana_ppg" ||
    roleLower === "admin dana ppg" ||
    maxRoleLower === "admin_dana_ppg" ||
    maxRoleLower === "admin dana ppg"
  ) {
    return tabName === "dashboard" || tabName === "pendanaan";
  }

  if (
    tabName === "monitoring_mubaligh" ||
    tabName === "kemubalighan" ||
    tabName === "festival_generus" ||
    tabName === "dashboard" ||
    tabName === "pendanaan"
  ) {
    return true;
  }

  if (tabName === "analitik") {
    return (
      roleLower.includes("admin") ||
      roleLower.includes("super") ||
      maxRoleLower.includes("admin") ||
      maxRoleLower.includes("super")
    );
  }

  if (tabName === "database") {
    return (
      canRoleAccessTab({ role, actualMaxRole, tabName: "siswa", isAldi }) ||
      canRoleAccessTab({ role, actualMaxRole, tabName: "guru", isAldi })
    );
  }

  const allowedRoles = ROLE_HIERARCHY[actualMaxRole] || ["Viewer"];
  const currentRole = allowedRoles.includes(role) ? role : actualMaxRole;

  if (currentRole === "Viewer") {
    return [
      "dashboard",
      "siswa",
      "guru",
      "kurikulum",
      "map",
      "galeri",
      "ranking",
      "monitoring_mubaligh",
      "pendanaan",
      "festival_generus",
    ].includes(tabName);
  }

  if (currentRole === "Pengajar") {
    return [
      "dashboard",
      "siswa",
      "presensi",
      "raport",
      "kurikulum",
      "kegiatan",
      "sertifikat",
      "monitoring_mubaligh",
      "pendanaan",
      "festival_generus",
    ].includes(tabName);
  }

  if (currentRole === "Admin Kelompok" || currentRole === "Admin Desa") {
    return [
      "dashboard",
      "siswa",
      "guru",
      "presensi",
      "raport",
      "kurikulum",
      "kegiatan",
      "map",
      "sarpras",
      "galeri",
      "ranking",
      "inventaris",
      "sertifikat",
      "feedback",
      "ai_assistant",
      "monitoring_mubaligh",
      "analitik",
      "pendanaan",
      "festival_generus",
    ].includes(tabName);
  }

  if (currentRole === "Super Admin" || currentRole === "Admin Daerah") {
    return true;
  }

  // Festival-specific roles (Juri, Pendamping, Operator Arena, etc.) cannot access unrelated admin tabs
  return ["dashboard", "festival_generus"].includes(tabName);
}

/**
 * Filters Quick Access shortcuts according to the caller's permissions and
 * resolves the target feature page without duplicating modules.
 */
export function getAccessibleQuickAccessItems(
  hasAccess: (tabName: string) => boolean,
): ResolvedQuickAccessItem[] {
  const result: ResolvedQuickAccessItem[] = [];

  for (const item of QUICK_ACCESS_ITEMS) {
    if (hasAccess(item.targetTab)) {
      result.push({ ...item, resolvedTargetTab: item.targetTab });
    } else if (item.fallbackTargetTab && hasAccess(item.fallbackTargetTab)) {
      result.push({ ...item, resolvedTargetTab: item.fallbackTargetTab });
    }
  }

  return result;
}

export type DatabaseSubTab =
  | "administrasi"
  | "monitoring"
  | "laporan"
  | "arsip"
  | "quality"
  | "presensi";

export const VALID_DATABASE_SUBTABS = new Set<DatabaseSubTab>([
  "administrasi",
  "monitoring",
  "laporan",
  "arsip",
  "quality",
  "presensi",
]);

export const LEGACY_DATABASE_TAB_REDIRECTS: Record<
  string,
  { subTab: DatabaseSubTab; adminSubView?: "jamaah" | "wilayah" | "mubaligh" }
> = {
  jamaah_monitoring: { subTab: "monitoring" },
  administrasi_laporan: { subTab: "laporan" },
  arsip_laporan: { subTab: "arsip" },
  data_quality: { subTab: "quality" },
  wilayah_management: { subTab: "administrasi", adminSubView: "wilayah" },
};

export interface DatabaseSubResolution {
  isLegacyRedirect: boolean;
  subTab: DatabaseSubTab;
  adminSubView?: "jamaah" | "wilayah" | "mubaligh";
}

/**
 * Resolves the requested DATABASE subfeature from `?sub=` or legacy standalone
 * tab URLs (`?tab=jamaah_monitoring`, etc.) so bookmarks keep working safely.
 */
export function resolveDatabaseSubFromSearch(
  search: string,
  canAccessQuality: boolean,
  canAccessAdministrasi: boolean
): DatabaseSubResolution {
  const params = new URLSearchParams(search);
  const tabParam = params.get("tab")?.trim() || "";
  const subParam = params.get("sub")?.trim() || "";

  let resolved: DatabaseSubResolution = {
    isLegacyRedirect: false,
    subTab: canAccessAdministrasi ? "administrasi" : "monitoring",
  };

  const legacy = LEGACY_DATABASE_TAB_REDIRECTS[tabParam];
  if (legacy) {
    resolved = {
      isLegacyRedirect: true,
      subTab: legacy.subTab,
      adminSubView: legacy.adminSubView,
    };
  } else if (VALID_DATABASE_SUBTABS.has(subParam as DatabaseSubTab)) {
    resolved = {
      isLegacyRedirect: false,
      subTab: subParam as DatabaseSubTab,
    };
  }

  if (resolved.subTab === "quality" && !canAccessQuality) {
    resolved.subTab = "monitoring";
  }
  if (resolved.subTab === "administrasi" && !canAccessAdministrasi) {
    resolved.subTab = "monitoring";
  }

  return resolved;
}

export interface TabUrlResolution {
  tab: string;
  denied: boolean;
  requestedTab: string | null;
}

/**
 * Resolves a `?tab=...` query string against valid tabs and role permissions so
 * unauthorized direct URL visits are blocked cleanly.
 */
export function resolveTabFromSearch(
  search: string,
  hasAccess: (tabName: string) => boolean,
): TabUrlResolution {
  const params = new URLSearchParams(search);
  const requested = params.get("tab")?.trim() || null;

  if (!requested || requested === "dashboard") {
    return { tab: "dashboard", denied: false, requestedTab: requested };
  }

  if (requested === "face_attendance") {
    if (!hasAccess("presensi")) {
      return { tab: "dashboard", denied: true, requestedTab: requested };
    }
    return { tab: "presensi", denied: false, requestedTab: requested };
  }

  if (LEGACY_DATABASE_TAB_REDIRECTS[requested]) {
    if (!hasAccess("database")) {
      return { tab: "dashboard", denied: true, requestedTab: requested };
    }
    return { tab: "database", denied: false, requestedTab: requested };
  }

  if (!VALID_ADMIN_TABS.has(requested) || !hasAccess(requested)) {
    return { tab: "dashboard", denied: true, requestedTab: requested };
  }

  return { tab: requested, denied: false, requestedTab: requested };
}

/**
 * Builds the synchronized URL path + query for a given tab, keeping `/` clean
 * when returning to the dashboard.
 */
export function buildTabUrlPath(
  tab: string,
  pathname = "/",
  currentSearch = "",
  databaseSubTab?: DatabaseSubTab
): string {
  const params = new URLSearchParams(currentSearch);
  if (!tab || tab === "dashboard") {
    params.delete("tab");
    params.delete("sub");
  } else {
    params.set("tab", tab);
    if (tab === "database" && databaseSubTab && VALID_DATABASE_SUBTABS.has(databaseSubTab)) {
      params.set("sub", databaseSubTab);
    } else {
      params.delete("sub");
    }
  }
  const qs = params.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}
