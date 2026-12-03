import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  getJamaahStore,
  resetJamaahStoreToSeed,
  upsertSingleJamaahInStore,
} from "../src/lib/jamaah/jamaahService";
import { buildAppreciationMessages } from "../src/components/Jamaah/GenerusAppreciationModal";
import type { JamaahMutationRecord, JamaahRecord } from "../src/lib/jamaah/types";

function readSource(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

test("upsertSingleJamaahInStore inserts and updates single Generus cleanly without dropping existing records or changing NIS", () => {
  const initialStore = resetJamaahStoreToSeed();
  const initialCount = initialStore.jamaah.length;
  assert.ok(initialCount > 0, "Seed store should contain initial Generus records");

  const firstExisting = initialStore.jamaah[0];
  const sampleKelompokId = firstExisting.kelompokId;

  const created: JamaahRecord = {
    id: "jam-test-single-001",
    nisInternal: "NIS-20269991",
    kelompokId: sampleKelompokId,
    namaLengkap: "Ahmad Uji Cepat",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "2014-05-10",
    alamat: "Magetan Timur",
    namaOrangTua: "Bapak Uji",
    whatsappOrangTua: "081234567890",
    namaSekolah: "SDN 1",
    kelas: "6",
    statusJamaah: "Aktif",
    rfidUid: "",
    catatan: "",
    mergedIntoId: null,
    isMerged: false,
    createdAt: "2026-12-02T10:00:00.000Z",
    updatedAt: "2026-12-02T10:00:00.000Z",
    createdBy: "admin_daerah",
    updatedBy: "admin_daerah",
  };

  const mutCreate: JamaahMutationRecord = {
    id: "mut-test-single-001",
    generusId: created.id,
    nisInternal: created.nisInternal,
    actionType: "CREATED",
    actorUsername: "admin_daerah",
    actorRole: "Admin Daerah",
    actorScopeLabel: "Daerah Magetan Timur",
    afterValue: created.namaLengkap,
    reason: "Uji single upsert",
    timestamp: "2026-12-02T10:00:00.000Z",
  };

  const afterInsert = upsertSingleJamaahInStore(created, mutCreate);
  assert.equal(afterInsert.jamaah.length, initialCount + 1);
  assert.equal(afterInsert.mutations[0]?.id, mutCreate.id);

  // Duplicate mutation ID must not be duplicated when retried
  const updated: JamaahRecord = {
    ...created,
    namaLengkap: "Ahmad Uji Cepat Terbarukan",
    alamat: "Desa Selatan",
    updatedAt: "2026-12-02T10:05:00.000Z",
  };
  const afterUpdate = upsertSingleJamaahInStore(updated, mutCreate);
  assert.equal(afterUpdate.jamaah.length, initialCount + 1);
  const storedUpdated = getJamaahStore().jamaah.find((j) => j.id === created.id);
  assert.ok(storedUpdated);
  assert.equal(storedUpdated.namaLengkap, "Ahmad Uji Cepat Terbarukan");
  assert.equal(storedUpdated.nisInternal, "NIS-20269991");
  assert.equal(
    afterUpdate.mutations.filter((m) => m.id === mutCreate.id).length,
    1,
    "Mutation ID must stay unique"
  );
});

test("buildAppreciationMessages returns exact Indonesian appreciation text for insert, update, combined, and partial outcomes", () => {
  const expectedTitle = "Terima Kasih! Kontribusi Anda Sangat Berarti.";
  const expectedContribution =
    "Alhamdulillahi Jaza Kumullahu Khoiro telah berkontribusi dalam menjaga ketertiban dan kualitas Database Generus Magetan Timur.";

  const insertMsg = buildAppreciationMessages({
    source: "MANUAL",
    insertedCount: 1,
    updatedCount: 0,
    failedCount: 0,
    persistedToSupabase: true,
  });
  assert.equal(insertMsg.isPartial, false);
  assert.equal(insertMsg.title, expectedTitle);
  assert.equal(insertMsg.successMessage, "Alhamdulillah, data Generus berhasil disimpan.");
  assert.equal(insertMsg.contributionMessage, expectedContribution);

  const updateMsg = buildAppreciationMessages({
    source: "MANUAL",
    insertedCount: 0,
    updatedCount: 1,
    failedCount: 0,
    persistedToSupabase: true,
  });
  assert.equal(updateMsg.isPartial, false);
  assert.equal(updateMsg.title, expectedTitle);
  assert.equal(updateMsg.successMessage, "Alhamdulillah, data Generus berhasil diperbarui.");
  assert.equal(updateMsg.contributionMessage, expectedContribution);

  const mixedImportMsg = buildAppreciationMessages({
    source: "FILE_IMPORT",
    fileName: "generus_magtim.xlsx",
    insertedCount: 5,
    updatedCount: 3,
    failedCount: 0,
    persistedToSupabase: true,
  });
  assert.equal(mixedImportMsg.isPartial, false);
  assert.equal(
    mixedImportMsg.successMessage,
    "Alhamdulillah, data Generus berhasil disimpan dan diperbarui."
  );

  const partialMsg = buildAppreciationMessages({
    source: "FILE_IMPORT",
    fileName: "generus_magtim.xlsx",
    insertedCount: 4,
    updatedCount: 0,
    failedCount: 2,
    persistedToSupabase: true,
  });
  assert.equal(partialMsg.isPartial, true);
  assert.ok(partialMsg.title.includes("Sebagian Data"));
});

test("GenerusAppreciationModal strictly gates display on persistedToSupabase and positive affected counts and renders MagtimMascot", () => {
  const modalSource = readSource("src/components/Jamaah/GenerusAppreciationModal.tsx");
  assert.ok(modalSource.includes("Boolean(payload?.persistedToSupabase)"));
  assert.ok(modalSource.includes("(payload?.insertedCount ?? 0) + (payload?.updatedCount ?? 0) > 0"));
  assert.ok(modalSource.includes("<MagtimMascot"));

  const mascotSource = readSource("src/components/Jamaah/MagtimMascot.tsx");
  assert.ok(mascotSource.includes("motion-reduce:animate-none"));
  assert.ok(mascotSource.includes('aria-hidden="true"'));
});

test("API jamaah-sync, actorClient, and SiswaPanel implement targeted fast paths without SELECT * or multi-POST waterfall", () => {
  const apiSource = readSource("src/routes/api/jamaah-sync.ts");
  assert.ok(apiSource.includes("GENERUS_SELECT_COLUMNS"));
  assert.ok(!apiSource.includes('.from("generus").select("*")'));
  assert.ok(apiSource.includes("loadOperationalWilayahFromSupabase"));
  assert.ok(apiSource.includes("fetchSingleGenerusFromSupabase"));
  assert.ok(apiSource.includes("skipStateBlobPersist"));
  assert.ok(apiSource.includes("kelompokId: z.string()"));
  assert.ok(apiSource.includes("statusJamaah:"));

  const clientSource = readSource("src/lib/jamaah/actorClient.ts");
  assert.ok(clientSource.includes("upsertSingleJamaahInStore"));

  const siswaSource = readSource("src/components/SiswaPanel.tsx");
  assert.ok(siswaSource.includes("GenerusDataTable = memo"));
  assert.ok(siswaSource.includes("searchInput"));
  assert.ok(siswaSource.includes("confirmedDb"));
  assert.ok(siswaSource.includes("persistedToSupabase"));
  assert.ok(siswaSource.includes("GenerusFaceRegistrationSection"));
  assert.ok(siswaSource.includes("Bagian 1"));
  assert.ok(siswaSource.includes("startTransition"));

  assert.ok(apiSource.includes("schedulePostSaveWork"));
  assert.ok(apiSource.includes("cachedServiceClient"));
  assert.match(
    apiSource,
    /loadOperationalWilayahFromSupabase\(serverClient\),\s+fetchSingleGenerusFromSupabase/
  );

  const hubSource = readSource("src/components/Jamaah/DatabaseHubContainer.tsx");
  assert.ok(!hubSource.includes("buildAttendanceDashboardMetrics"));
  assert.ok(hubSource.includes("startTransition"));
});
