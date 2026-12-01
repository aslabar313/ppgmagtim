import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  QUICK_ACCESS_ITEMS,
  VALID_ADMIN_TABS,
  buildTabUrlPath,
  canRoleAccessTab,
  getAccessibleQuickAccessItems,
  resolveDatabaseSubFromSearch,
  resolveTabFromSearch,
} from "../src/lib/quickAccess.ts";

test("1. Kendali Cepat contains exactly 5 items in the exact specified order", () => {
  assert.strictEqual(QUICK_ACCESS_ITEMS.length, 5);
  assert.deepStrictEqual(
    QUICK_ACCESS_ITEMS.map((item) => ({ order: item.order, label: item.label })),
    [
      { order: 1, label: "Database" },
      { order: 2, label: "Monev PPG" },
      { order: 3, label: "Presensi Kehadiran" },
      { order: 4, label: "Pendanaan" },
      { order: 5, label: "Rapor Kurikulum & Kalender Kurikulum" },
    ]
  );
});

test("2. Every Quick Access shortcut points to a valid existing feature tab", () => {
  for (const item of QUICK_ACCESS_ITEMS) {
    assert.ok(
      VALID_ADMIN_TABS.has(item.targetTab),
      `targetTab '${item.targetTab}' must be a valid AdminPanel tab`
    );
    if (item.fallbackTargetTab) {
      assert.ok(
        VALID_ADMIN_TABS.has(item.fallbackTargetTab),
        `fallbackTargetTab '${item.fallbackTargetTab}' must be a valid AdminPanel tab`
      );
    }
  }
});

test("3. Role permissions filter Quick Access items without changing role config", () => {
  const fullRoles = [
    "Super Admin",
    "Admin Daerah",
    "Admin Desa",
    "Admin Kelompok",
    "Pengajar",
  ];

  for (const role of fullRoles) {
    const items = getAccessibleQuickAccessItems((tabName) =>
      canRoleAccessTab({ role, actualMaxRole: role, tabName })
    );
    assert.strictEqual(items.length, 5, `${role} should see all 5 items`);
    assert.deepStrictEqual(
      items.map((i) => i.resolvedTargetTab),
      ["database", "monitoring_mubaligh", "presensi", "pendanaan", "raport"]
    );
  }

  // Viewer cannot access presensi or raport, and item 5 falls back to kurikulum
  const viewerItems = getAccessibleQuickAccessItems((tabName) =>
    canRoleAccessTab({ role: "Viewer", actualMaxRole: "Viewer", tabName })
  );
  assert.deepStrictEqual(
    viewerItems.map((i) => ({
      label: i.label,
      resolvedTargetTab: i.resolvedTargetTab,
    })),
    [
      { label: "Database", resolvedTargetTab: "database" },
      { label: "Monev PPG", resolvedTargetTab: "monitoring_mubaligh" },
      { label: "Pendanaan", resolvedTargetTab: "pendanaan" },
      {
        label: "Rapor Kurikulum & Kalender Kurikulum",
        resolvedTargetTab: "kurikulum",
      },
    ]
  );
});

test("4. Direct URL guard blocks unauthorized or unknown tabs", () => {
  const viewerCheck = (tabName: string) =>
    canRoleAccessTab({ role: "Viewer", actualMaxRole: "Viewer", tabName });

  assert.deepStrictEqual(resolveTabFromSearch("?tab=presensi", viewerCheck), {
    tab: "dashboard",
    denied: true,
    requestedTab: "presensi",
  });
  assert.deepStrictEqual(resolveTabFromSearch("?tab=raport", viewerCheck), {
    tab: "dashboard",
    denied: true,
    requestedTab: "raport",
  });
  assert.deepStrictEqual(resolveTabFromSearch("?tab=whatsapp", viewerCheck), {
    tab: "dashboard",
    denied: true,
    requestedTab: "whatsapp",
  });
  assert.deepStrictEqual(resolveTabFromSearch("?tab=unknown_page", viewerCheck), {
    tab: "dashboard",
    denied: true,
    requestedTab: "unknown_page",
  });
  assert.deepStrictEqual(resolveTabFromSearch("?tab=kurikulum", viewerCheck), {
    tab: "kurikulum",
    denied: false,
    requestedTab: "kurikulum",
  });

  // laporan_perubahan stays restricted to superadminaldi
  const nonAldiSuperAdmin = (tabName: string) =>
    canRoleAccessTab({
      role: "Super Admin",
      actualMaxRole: "Super Admin",
      tabName,
      isAldi: false,
    });
  assert.strictEqual(
    resolveTabFromSearch("?tab=laporan_perubahan", nonAldiSuperAdmin).denied,
    true
  );

  // Dashboard URL cleanup
  assert.strictEqual(buildTabUrlPath("dashboard", "/", "?tab=presensi"), "/");
  assert.strictEqual(buildTabUrlPath("pendanaan", "/", ""), "/?tab=pendanaan");
});

test("5. AdminPanel preserves main navigation and uses QuickAccessMenu across all dashboard levels", () => {
  const adminPanelSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/AdminPanel.tsx"),
    "utf-8"
  );

  const quickAccessUses = adminPanelSrc.match(/<QuickAccessMenu\b/g) || [];
  assert.strictEqual(
    quickAccessUses.length,
    3,
    "All 3 dashboard levels (daerah, desa, kelompok) must render QuickAccessMenu"
  );

  // Ensure standalone face_attendance menu was removed & redirected to presensi
  assert.ok(
    !adminPanelSrc.includes('id: "face_attendance"'),
    "Standalone face_attendance menu must be removed from AdminPanel"
  );
  assert.deepStrictEqual(
    resolveTabFromSearch("?tab=face_attendance", (t) => t === "presensi"),
    { tab: "presensi", denied: false, requestedTab: "face_attendance" }
  );

  // Ensure main sidebar navigation features were not deleted
  for (const preservedNavId of [
    '"dashboard"',
    '"festival_generus"',
    '"database"',
    '"kegiatan"',
    '"pendanaan"',
    '"monitoring_mubaligh"',
    '"presensi"',
    '"raport"',
    '"kurikulum"',
    '"map"',
    '"sarpras"',
    '"galeri"',
    '"pengumuman"',
    '"ranking"',
    '"sertifikat"',
    '"feedback"',
    '"ai_assistant"',
    '"whatsapp"',
    '"analitik"',
    '"safety"',
  ]) {
    assert.ok(
      adminPanelSrc.includes(`id: ${preservedNavId}`),
      `Main nav item ${preservedNavId} must remain preserved in AdminPanel`
    );
  }
});

test("6. Legacy DATABASE URLs redirect cleanly and ?sub= resolves with RBAC", () => {
  const adminCheck = (tabName: string) =>
    canRoleAccessTab({ role: "Admin Desa", actualMaxRole: "Admin Desa", tabName });

  assert.deepStrictEqual(resolveTabFromSearch("?tab=jamaah_monitoring", adminCheck), {
    tab: "database",
    denied: false,
    requestedTab: "jamaah_monitoring",
  });
  assert.deepStrictEqual(resolveTabFromSearch("?tab=wilayah_management", adminCheck), {
    tab: "database",
    denied: false,
    requestedTab: "wilayah_management",
  });

  assert.deepStrictEqual(resolveDatabaseSubFromSearch("?tab=wilayah_management", true, true), {
    isLegacyRedirect: true,
    subTab: "administrasi",
    adminSubView: "wilayah",
  });
  assert.deepStrictEqual(resolveDatabaseSubFromSearch("?tab=database&sub=quality", false, true), {
    isLegacyRedirect: false,
    subTab: "monitoring",
  });
  assert.strictEqual(buildTabUrlPath("database", "/", "", "laporan"), "/?tab=database&sub=laporan");
  assert.strictEqual(buildTabUrlPath("dashboard", "/", "?tab=database&sub=laporan"), "/");
});
