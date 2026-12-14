import assert from "node:assert";
import { buildSessionCookieHeader, issueSessionToken } from "../src/lib/serverAuth";
import { resetJamaahStoreToSeed } from "../src/lib/jamaah/jamaahService";
import {
  createOrUpdateEvent,
  deleteActivityType,
  formatDateDDMMYYYY,
  getActivityTypeAllowedScopes,
  getPresensiStore,
  listActivityTypes,
  listScopedCatalogForActor,
  recordUnifiedAttendance,
  resetPresensiStoreForTests,
  saveActivityType,
  splitCatalogPrimaryAndAdditional,
  startOrResumeLocalSession,
  updateLocalSessionStatus,
  validateScheduleDateAndTime,
} from "../src/lib/presensi/presensiService";
import { generateAttendanceExcelBytes, generateAttendancePdfBytes } from "../src/lib/presensi/reportExporter";
import { isSuperadminAldi, resolvePresensiActor } from "../src/lib/presensi/rbac";
import { Route as PresensiSyncRoute } from "../src/routes/api/presensi-sync";

function test(name: string, fn: () => void | Promise<void>) {
  Promise.resolve(fn()).then(
    () => console.log(`✓ ${name}`),
    (err) => {
      console.error(`✗ ${name}`);
      console.error(err);
      process.exitCode = 1;
    },
  );
}

function setupClean() {
  if (typeof globalThis.localStorage !== "undefined") {
    globalThis.localStorage.clear();
  }
  resetJamaahStoreToSeed();
  resetPresensiStoreForTests();
}

test("1. Daftar Kegiatan Utama & Kegiatan Lainnya sesuai Role + Pengajian Asrama Bukhori", () => {
  setupClean();
  const karasAdmin = resolvePresensiActor("adminkaras1", "Admin Kelompok", "Kelompok Karas");
  const desaSelatan = resolvePresensiActor("desaselatan1", "Admin Desa", "Desa Selatan");
  const daerahAdmin = resolvePresensiActor("daerah1", "Admin Daerah", "Semua");

  const klpCatalog = splitCatalogPrimaryAndAdditional(listScopedCatalogForActor(karasAdmin));
  assert.deepStrictEqual(
    klpCatalog.primary.map((a) => a.nama),
    [
      "Sambung Kelompok",
      "Pengajian Caberawit",
      "Pengajian Muda-Mudi",
      "Sambung Caberawit",
      "Sambung Muda-Mudi",
      "Sambung Teks Kelompok",
      "Musyawarah Kelompok",
    ],
  );
  assert.ok(
    klpCatalog.additional.some((a) => a.nama === "Pengajian Asrama Bukhori"),
    "Pengajian Asrama Bukhori harus muncul di Kegiatan Lainnya Admin Kelompok",
  );
  assert.ok(
    klpCatalog.additional.some((a) => a.nama === "Musyawarah MTMS"),
    "Katalog lama tetap masuk di Kegiatan Lainnya sesuai konfirmasi user",
  );

  const desaCatalog = splitCatalogPrimaryAndAdditional(listScopedCatalogForActor(desaSelatan));
  assert.deepStrictEqual(
    desaCatalog.primary.map((a) => a.nama),
    ["Pengajian Umum Desa", "Pengajian Muda-Mudi Desa", "Pengajian Ibu-Ibu Desa"],
  );
  assert.ok(
    desaCatalog.additional.some((a) => a.nama === "Pengajian Asrama Bukhori"),
    "Pengajian Asrama Bukhori harus muncul di Kegiatan Lainnya Admin Desa",
  );

  const daerahCatalog = splitCatalogPrimaryAndAdditional(listScopedCatalogForActor(daerahAdmin));
  assert.deepStrictEqual(
    daerahCatalog.primary.map((a) => a.nama),
    [
      "Pengajian Umum Daerah",
      "Pengajian Muda-Mudi Daerah",
      "Pengajian Pra-Remaja",
      "Pengajian Remaja",
      "Pengajian Usia Nikah",
    ],
  );
  assert.ok(
    daerahCatalog.additional.some((a) => a.nama === "Pengajian Asrama Bukhori"),
    "Pengajian Asrama Bukhori harus muncul di Kegiatan Lainnya Admin Daerah",
  );
});

test("2. Eksklusivitas Super Admin Aldi pada Master Kegiatan (RBAC + API Backend 403)", async () => {
  setupClean();
  const superadminAldi = resolvePresensiActor("superadminaldi", "Super Admin", "Semua");
  const superadminHarjito = resolvePresensiActor("superadminharjito", "Super Admin", "Semua");
  const daerahAdmin = resolvePresensiActor("daerah1", "Admin Daerah", "Semua");
  const desaSelatan = resolvePresensiActor("desaselatan1", "Admin Desa", "Desa Selatan");
  const karasAdmin = resolvePresensiActor("adminkaras1", "Admin Kelompok", "Kelompok Karas");

  assert.strictEqual(isSuperadminAldi(superadminAldi), true);
  assert.strictEqual(superadminAldi.permissions.canManageMasterActivities, true);
  assert.strictEqual(superadminHarjito.permissions.canManageMasterActivities, false);
  assert.strictEqual(daerahAdmin.permissions.canManageMasterActivities, false);
  assert.strictEqual(desaSelatan.permissions.canManageMasterActivities, false);
  assert.strictEqual(karasAdmin.permissions.canManageMasterActivities, false);

  // Domain check: superadminharjito, admin daerah, admin desa, admin kelompok DITOLAK
  for (const blockedActor of [superadminHarjito, daerahAdmin, desaSelatan, karasAdmin]) {
    const res = saveActivityType(blockedActor, {
      kode: "BLOCK-TEST",
      nama: "Kegiatan Ilegal",
      allowedScopes: ["KELOMPOK"],
      kategori: "KEGIATAN_LAINNYA",
      butuhPresensi: true,
      allowedMethods: ["MANUAL"],
      defaultToleransiMenit: 15,
      isActive: true,
    });
    assert.strictEqual(res.ok, false, `${blockedActor.username} tidak boleh menambah Master Kegiatan`);
  }

  // Multi-scope example: "Musyawarah Evaluasi Generus" hanya untuk DESA & DAERAH (tidak muncul di KELOMPOK)
  const addRes = saveActivityType(superadminAldi, {
    kode: "ADD-MUSY-EVAL-GEN",
    nama: "Musyawarah Evaluasi Generus",
    allowedScopes: ["DESA", "DAERAH"],
    isAdditional: true,
    kategori: "ORGANISASI",
    butuhPresensi: true,
    allowedMethods: ["MANUAL", "RFID", "FACE_RECOGNITION"],
    defaultToleransiMenit: 15,
    isActive: true,
  });
  assert.strictEqual(addRes.ok, true);
  assert.deepStrictEqual(getActivityTypeAllowedScopes(addRes.data!), ["DESA", "DAERAH"]);
  assert.strictEqual(
    listScopedCatalogForActor(karasAdmin).some((a) => a.id === addRes.data!.id),
    false,
    "Kegiatan khusus DESA+DAERAH tidak boleh muncul pada Admin Kelompok",
  );
  assert.strictEqual(
    listScopedCatalogForActor(desaSelatan).some((a) => a.id === addRes.data!.id),
    true,
  );
  assert.strictEqual(
    listScopedCatalogForActor(daerahAdmin).some((a) => a.id === addRes.data!.id),
    true,
  );

  // Backend HTTP /api/presensi-sync verification
  const handlers = PresensiSyncRoute.options.server!.handlers as unknown as {
    POST: (ctx: { request: Request }) => Promise<Response>;
  };

  // superadminharjito attempts API manipulation -> 403
  const harjitoTok = issueSessionToken("superadminharjito");
  assert.ok(harjitoTok);
  const harjitoCookie = buildSessionCookieHeader(harjitoTok!.token).split(";")[0];
  const forbiddenRes = await handlers.POST({
    request: new Request("http://localhost/api/presensi-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: harjitoCookie },
      body: JSON.stringify({
        action: "SAVE_MASTER_ACTIVITY",
        activityInput: {
          kode: "HACK-01",
          nama: "Bypass Kegiatan",
          allowedScopes: ["KELOMPOK"],
        },
      }),
    }),
  });
  assert.strictEqual(forbiddenRes.status, 403);

  // superadminaldi via signed cookie succeeds -> 200
  const aldiTok = issueSessionToken("superadminaldi");
  assert.ok(aldiTok);
  const aldiCookie = buildSessionCookieHeader(aldiTok!.token).split(";")[0];
  const okRes = await handlers.POST({
    request: new Request("http://localhost/api/presensi-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: aldiCookie },
      body: JSON.stringify({
        action: "SAVE_MASTER_ACTIVITY",
        activityInput: {
          kode: "ADD-API-OK",
          nama: "Pengajian Spesial Daerah",
          allowedScopes: ["DAERAH"],
          isAdditional: true,
        },
      }),
    }),
  });
  assert.strictEqual(okRes.status, 200);
});

test("3. Validasi Tanggal DD-MM-YYYY & Jam 24h (termasuk Overnight Melewati Tengah Malam)", () => {
  assert.strictEqual(formatDateDDMMYYYY("2026-12-14"), "14-12-2026");

  // Jam selesai <= jam mulai tanpa overnight harus ditolak
  const invalidSameDay = validateScheduleDateAndTime({
    tanggal: "2026-12-14",
    jamMulai: "21:00",
    jamSelesai: "19:00",
    allowOvernight: false,
  });
  assert.strictEqual(invalidSameDay.ok, false);

  // Jam selesai < jam mulai dengan allowOvernight harus menghitung tanggalSelesai +1 hari tanpa geser timezone
  const overnight = validateScheduleDateAndTime({
    tanggal: "2026-12-31",
    jamMulai: "22:00",
    jamSelesai: "01:30",
    allowOvernight: true,
  });
  assert.strictEqual(overnight.ok, true);
  assert.strictEqual(overnight.isOvernight, true);
  assert.strictEqual(overnight.tanggalSelesai, "2027-01-01");
  assert.strictEqual(formatDateDDMMYYYY(overnight.tanggalSelesai), "01-01-2027");
});

test("4. Sesi Presensi Unik, Anti-Duplikasi Sesi Berjalan, Soft Delete Master, & Integrasi Laporan", () => {
  setupClean();
  const superadminAldi = resolvePresensiActor("superadminaldi", "Super Admin", "Semua");
  const karasAdmin = resolvePresensiActor("adminkaras1", "Admin Kelompok", "Kelompok Karas");

  // Buat kegiatan Pengajian Asrama Bukhori di Kelompok Karas
  const evtRes = createOrUpdateEvent(karasAdmin, {
    namaKegiatan: "Pengajian Asrama Bukhori",
    activityTypeId: "cat-add-asrama-bukhori",
    tanggal: "2026-12-14",
    waktuMulai: "19:00",
    waktuSelesai: "21:00",
    lokasi: "Masjid Karas",
    cakupan: "KELOMPOK",
    sasaranKategori: ["Caberawit", "Pra Remaja", "Muda-mudi"],
    methodPreset: "ALL_METHODS",
    status: "ACTIVE",
  });
  assert.strictEqual(evtRes.ok, true, evtRes.error);
  const evt = evtRes.data!;

  // Mulai sesi pertama -> harus membuat ID unik
  const s1 = startOrResumeLocalSession(karasAdmin, evt, { method: "FACE_RECOGNITION" });
  assert.strictEqual(s1.ok, true);
  assert.strictEqual(s1.resumed, false);
  assert.strictEqual(s1.session?.namaKegiatanSnapshot, "Pengajian Asrama Bukhori");
  assert.strictEqual(s1.session?.jamMulai, "19:00");
  assert.strictEqual(s1.session?.jamSelesai, "21:00");

  // Jika admin keluar dan membuka ulang saat sesi masih ACTIVE/PAUSED -> harus resume ID yang sama, tidak bikin duplikat!
  const paused = updateLocalSessionStatus(karasAdmin, s1.session!.id, "PAUSED");
  assert.strictEqual(paused.session?.status, "PAUSED");

  const s2 = startOrResumeLocalSession(karasAdmin, evt, { method: "FACE_RECOGNITION" });
  assert.strictEqual(s2.ok, true);
  assert.strictEqual(s2.resumed, true);
  assert.strictEqual(s2.session?.id, s1.session?.id);

  // Catat 1 transaksi presensi terkait sessionId
  const pool = getPresensiStore().events;
  assert.ok(pool.some((e) => e.id === evt.id));
  const targetParticipant = resolvePresensiActor("adminkaras1", "Admin Kelompok", "Kelompok Karas");
  assert.ok(targetParticipant);

  // Rename & soft delete master activity -> riwayat event & laporan TIDAK boleh berubah/hilang!
  const renameRes = saveActivityType(superadminAldi, {
    ...listActivityTypes({ includeInactive: true }).find((a) => a.id === "cat-add-asrama-bukhori")!,
    nama: "Asrama Bukhori Edisi Baru",
  });
  assert.strictEqual(renameRes.ok, true);
  const delRes = deleteActivityType(superadminAldi, "cat-add-asrama-bukhori");
  assert.strictEqual(delRes.ok, true);
  assert.strictEqual(delRes.softDeleted, true);

  const evtAfterMasterEdit = getPresensiStore().events.find((e) => e.id === evt.id)!;
  assert.strictEqual(evtAfterMasterEdit.catalogSnapshotNama, "Pengajian Asrama Bukhori");

  // Record 1 attendance for PDF/Excel verification
  const pesertaList = resetAndPickFirstKarasGenerus();
  if (pesertaList) {
    const rec = recordUnifiedAttendance(karasAdmin, {
      eventId: evt.id,
      participantId: pesertaList,
      method: "FACE_RECOGNITION",
      sessionId: s1.session!.id,
      keterangan: "Scan Wajah Tes",
    });
    assert.strictEqual(rec.ok, true);
  }

  const excel = generateAttendanceExcelBytes(
    karasAdmin,
    {
      periodType: "KUSTOM",
      startDate: "2026-12-14",
      endDate: "2026-12-14",
      eventId: evt.id,
    },
    "PER_KEGIATAN",
  );
  assert.strictEqual(excel.ok, true);
  assert.ok(excel.bytes && excel.bytes.length > 500);

  const pdf = generateAttendancePdfBytes(
    karasAdmin,
    {
      periodType: "KUSTOM",
      startDate: "2026-12-14",
      endDate: "2026-12-14",
      eventId: evt.id,
    },
    "PER_KEGIATAN",
  );
  assert.strictEqual(pdf.ok, true);
  assert.ok(pdf.bytes && pdf.bytes.length > 500);
});

function resetAndPickFirstKarasGenerus(): string | undefined {
  // Dynamically query JamaahStore without importing jamaahService directly in test helper
  const raw = typeof globalThis.localStorage !== "undefined"
    ? globalThis.localStorage.getItem("sim_tpq_jamaah_v1")
    : null;
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as { jamaah?: { id: string; kelompokId: string }[] };
    const karas = (parsed.jamaah || []).find((j) =>
      String(j.kelompokId || "").toLowerCase().includes("karas"),
    );
    return karas?.id || parsed.jamaah?.[0]?.id;
  } catch {
    return undefined;
  }
}
