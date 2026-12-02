import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

import {
  filterJamaahByCriteria,
  getJamaahMutationHistory,
  getJamaahStore,
  getScopedNotifications,
  mergeRemoteJamaahStore,
  normalizeJamaahStore,
  resetJamaahStoreToSeed,
  resolveJamaahActor,
  saveJamaahStore,
} from "../src/lib/jamaah/jamaahService";
import {
  computeNameSimilarity,
  getLightweightDataQualityStats,
  runDataQualityScan,
} from "../src/lib/jamaah/dataQualityEngine";
import {
  buildAdminReportDataset,
  getArchiveStorageStats,
  getScopedReportArchives,
  publishAndArchiveReport,
  stripArchiveHeavyPayload,
  verifyArchiveIntegrity,
} from "../src/lib/jamaah/reportingEngine";
import { createDefaultFilterState } from "../src/lib/jamaah/jamaahService";
import { getGenerus } from "../src/lib/mockData";
import {
  getLastStorageQuotaWarning,
  getRawCacheItem,
  onStorageQuotaWarning,
  saveDataWithStatus,
} from "../src/lib/mockDataHelper";

const FIRST_NAMES = [
  "Ahmad", "Muhammad", "Siti", "Aisyah", "Budi", "Dewi", "Rizky", "Putri",
  "Fajar", "Nadia", "Hendra", "Lestari", "Bagus", "Zahra", "Ilham", "Salma",
  "Dimas", "Fitri", "Yusuf", "Aulia", "Farhan", "Nabila", "Teguh", "Rahma",
];
const MIDDLE_NAMES = [
  "Pratama", "Saputra", "Rahmawati", "Hidayat", "Kusuma", "Wijaya", "Nugroho",
  "Santoso", "Utami", "Purnama", "Maulana", "Kurniawan", "Sari", "Wibowo",
  "Fauzan", "Permata", "Setiawan", "Handayani", "Hakim", "Anggraini",
];
const LAST_NAMES = [
  "Magetan", "Karas", "Takeran", "Bendo", "Kawedanan", "Maospati", "Sumberejo",
  "Pandeyan", "Waruk", "Panggung", "Sukomoro", "Barat", "Panekan", "Plaosan",
  "Parang", "Lembeyan", "Nguntoronadi", "Kartoharjo", "Ngariboyo",
];

function seedScaleRecords(count: number) {
  const store = resetJamaahStoreToSeed();
  const baseKlpIds = store.kelompoks.map((k) => k.id);
  const generated = [];
  for (let i = 0; i < count; i++) {
    const klpId = baseKlpIds[i % baseKlpIds.length];
    const f = FIRST_NAMES[i % FIRST_NAMES.length];
    const m = MIDDLE_NAMES[Math.floor(i / FIRST_NAMES.length) % MIDDLE_NAMES.length];
    const l = LAST_NAMES[Math.floor(i / (FIRST_NAMES.length * MIDDLE_NAMES.length)) % LAST_NAMES.length];
    const tag = Math.floor(i / 500) > 0 ? ` Bin ${MIDDLE_NAMES[(i * 7) % MIDDLE_NAMES.length]}` : "";
    generated.push({
      id: `g-scale-${i}`,
      nisInternal: `NIS-SCALE-${String(i).padStart(5, "0")}`,
      kelompokId: klpId,
      namaLengkap: `${f} ${m} ${l}${tag}`,
      jenisKelamin: (i % 2 === 0 ? "Laki-laki" : "Perempuan") as "Laki-laki" | "Perempuan",
      tanggalLahir: i % 5 === 0 ? "" : `${2005 + (i % 16)}-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`,
      alamat: `Alamat Uji ${i}`,
      namaOrangTua: `${MIDDLE_NAMES[(i * 3) % MIDDLE_NAMES.length]} ${LAST_NAMES[(i * 5) % LAST_NAMES.length]}`,
      whatsappOrangTua: `0812${String(10000000 + i)}`,
      namaSekolah: i % 3 === 0 ? "SDN Magetan" : "",
      kelas: i % 3 === 0 ? "5" : "",
      statusJamaah: "Aktif" as const,
      catatan: "",
      isMerged: false,
      mergedIntoId: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
  }
  // Inject 1 exact duplicate pair (same name + same DOB + same gender)
  generated[12].namaLengkap = generated[3].namaLengkap;
  generated[12].tanggalLahir = generated[3].tanggalLahir || "2012-05-15";
  generated[3].tanggalLahir = generated[12].tanggalLahir;
  generated[12].jenisKelamin = generated[3].jenisKelamin;

  store.jamaah = generated;
  saveJamaahStore(store);
  return store;
}

test("Phase 1: Defensive store normalization prevents undefined.filter crashes", () => {
  resetJamaahStoreToSeed();
  const partialRaw = {
    desas: [{ id: "desa-selatan", daerahId: "daerah-magtim", nama: "Desa Selatan", kode: "SEL", urutan: 1, isActive: true, createdAt: "", updatedAt: "" }],
    kelompoks: [{ id: "klp-1", desaId: "desa-selatan", namaKelompok: "Kelompok Karas", kode: "KRS", isActive: true, createdAt: "", updatedAt: "" }],
    jamaah: [],
    // Deliberately omit notifications, mutations, aliases, importBatches, archives, qualityReviews
  } as Record<string, unknown>;

  const normalized = normalizeJamaahStore(partialRaw);
  assert.ok(Array.isArray(normalized.notifications));
  assert.ok(Array.isArray(normalized.mutations));
  assert.ok(Array.isArray(normalized.aliases));
  assert.ok(Array.isArray(normalized.importBatches));
  assert.ok(Array.isArray(normalized.archives));
  assert.deepStrictEqual(normalized.qualityReviews, {});

  // Also test mergeRemoteJamaahStore with partial payload containing nulls
  const merged = mergeRemoteJamaahStore({
    notifications: undefined,
    mutations: undefined,
    archives: undefined,
  });
  assert.ok(Array.isArray(merged.notifications));

  const actor = resolveJamaahActor("admindesaselatan", "Admin Desa", "Desa Selatan");
  const notifs = getScopedNotifications(actor);
  const muts = getJamaahMutationHistory(actor);
  assert.ok(Array.isArray(notifs));
  assert.ok(Array.isArray(muts));
});

test("Phase 2 & 8: Data Quality Engine accuracy & scale benchmarks (950, 2000, 5000 records)", () => {
  const superAdmin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");

  for (const scaleCount of [950, 2000, 5000]) {
    const store = seedScaleRecords(scaleCount);
    const tLight0 = performance.now();
    const light = getLightweightDataQualityStats(superAdmin);
    const tLight = performance.now() - tLight0;

    const tScan0 = performance.now();
    const scan = runDataQualityScan(superAdmin, undefined, { forceRefresh: true });
    const tScan = performance.now() - tScan0;

    const tCache0 = performance.now();
    const cached = runDataQualityScan(superAdmin);
    const tCache = performance.now() - tCache0;

    assert.strictEqual(light.totalRecords, scaleCount);
    assert.strictEqual(scan.totalRecords, scaleCount);
    assert.ok(
      scan.duplicatePairs.some(
        (p) =>
          (p.primary.id === "g-scale-3" && p.candidate.id === "g-scale-12") ||
          (p.primary.id === "g-scale-12" && p.candidate.id === "g-scale-3")
      ),
      `Duplicate pair must be detected at scale ${scaleCount}`
    );
    assert.strictEqual(cached.duplicatePairs.length, scan.duplicatePairs.length);
    assert.ok(tScan < 2000, `Indexed DQ scan for ${scaleCount} records took ${tScan.toFixed(1)}ms (< 2000ms)`);
    console.log(
      JSON.stringify({
        scaleCount,
        lightMs: Number(tLight.toFixed(2)),
        scanMs: Number(tScan.toFixed(2)),
        cachedMs: Number(tCache.toFixed(2)),
        duplicates: scan.duplicatePairs.length,
        storeJamaahLen: store.jamaah.length,
      })
    );
  }
});

test("Phase 3 & 5: Archive heavy payloads are stripped from localStorage & store without breaking integrity or getGenerus()", async () => {
  seedScaleRecords(950);
  const superAdmin = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");
  const filter = createDefaultFilterState();

  const pub = await publishAndArchiveReport(superAdmin, {
    reportType: "DAFTAR_INDUK",
    format: "CSV",
    filter,
  });

  // Returned archive carries bytes/base64, while store/localStorage holds stripped metadata only
  assert.ok(pub.archive.fileBase64Content && pub.archive.fileBase64Content.length > 0);
  const storedArc = getScopedReportArchives(superAdmin).find((a) => a.id === pub.archive.id)!;
  assert.strictEqual(storedArc.fileBase64Content, undefined);
  assert.strictEqual(storedArc.dataSnapshot.length, 0);
  assert.strictEqual(storedArc.rowCount, 950);

  const stripped = stripArchiveHeavyPayload(pub.archive);
  assert.strictEqual(stripped.fileBase64Content, undefined);
  assert.strictEqual(stripped.dataSnapshot.length, 0);

  const integrity = await verifyArchiveIntegrity(storedArc);
  assert.strictEqual(integrity.valid, true, "Session payload integrity verification must pass");
  assert.ok(getArchiveStorageStats().usedBytes > 0);

  // Verify no duplicate sim_tpq_generus key stored in cache while getGenerus() still returns all 950 records
  assert.strictEqual(getRawCacheItem("sim_tpq_generus"), null);
  assert.strictEqual(getGenerus().length, 950);

  // Verify explicit QuotaExceededError listener API works
  let capturedWarning = "";
  const unsub = onStorageQuotaWarning((w) => {
    capturedWarning = w.message;
  });
  const ok = saveDataWithStatus("sim_tpq_test_light", { hello: "world" });
  assert.strictEqual(ok, true);
  assert.strictEqual(capturedWarning, "");
  assert.strictEqual(getLastStorageQuotaWarning(), null);
  unsub();
});

test("Phase 6, 7 & 8: All 4 roles RBAC scope & full-filter export across 950 records", () => {
  seedScaleRecords(950);

  const roles = [
    { name: "Super Admin", actor: resolveJamaahActor("superadminaldi", "Super Admin", "Semua"), expectAll: true },
    { name: "Admin Daerah", actor: resolveJamaahActor("admindaerah", "Admin Daerah", "Magetan Timur"), expectAll: true },
    { name: "Admin Desa", actor: resolveJamaahActor("admindesaselatan", "Admin Desa", "Desa Selatan"), expectAll: false },
    { name: "Admin Kelompok", actor: resolveJamaahActor("adminkaras", "Admin Kelompok", "Kelompok Karas"), expectAll: false },
  ];

  const filter = createDefaultFilterState();
  for (const r of roles) {
    const filtered = filterJamaahByCriteria(r.actor, filter);
    const report = buildAdminReportDataset(r.actor, "DAFTAR_INDUK", filter);
    assert.strictEqual(
      report.rows.length,
      filtered.length,
      `${r.name}: export row count must match full filtered list (not just 25-row page)`
    );
    if (r.expectAll) {
      assert.strictEqual(filtered.length, 950);
    } else if (r.name === "Admin Desa") {
      assert.ok(filtered.length > 0 && filtered.length < 950);
      assert.ok(filtered.every((j) => j.namaDesa === "Desa Selatan"));
    } else if (r.name === "Admin Kelompok") {
      assert.ok(filtered.length > 0 && filtered.length < 200);
      assert.ok(filtered.every((j) => j.namaKelompok === "Kelompok Karas"));
    }
  }

  // Structural verification of ErrorBoundary, additive migration, and rollback
  const adminSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/AdminPanel.tsx"), "utf8");
  const hubSrc = fs.readFileSync(path.resolve(process.cwd(), "src/components/Jamaah/DatabaseHubContainer.tsx"), "utf8");
  const syncSrc = fs.readFileSync(path.resolve(process.cwd(), "src/routes/api/jamaah-sync.ts"), "utf8");
  assert.ok(adminSrc.includes("PanelErrorBoundary"));
  assert.ok(hubSrc.includes("PanelErrorBoundary"));
  assert.ok(syncSrc.includes("ARCHIVE_DETAIL") && syncSrc.includes("ARCHIVE_DOWNLOAD"));
  assert.ok(fs.existsSync(path.resolve(process.cwd(), "supabase/migrations/20261205_archive_storage_separation.sql")));
  assert.ok(fs.existsSync(path.resolve(process.cwd(), "docs/archive_storage_separation_rollback.sql")));
});
