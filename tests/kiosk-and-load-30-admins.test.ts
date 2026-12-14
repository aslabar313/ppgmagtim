import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { getJamaahStore, resetJamaahStoreToSeed } from "../src/lib/jamaah/jamaahService";
import { resolvePresensiActor } from "../src/lib/presensi/rbac";
import {
  createOrUpdateEvent,
  recordUnifiedAttendance,
  resetPresensiStoreForTests,
  resolveEventTargetParticipants,
} from "../src/lib/presensi/presensiService";
import {
  dispatchWhatsAppSummaryStub,
  formatWhatsAppSessionReport,
} from "../src/lib/whatsapp/whatsappService";
import { authenticateLoginAndIssueCookie } from "../src/lib/serverAuth";
import { Route as PresensiSyncRoute } from "../src/routes/api/presensi-sync";

test("1. Simulasi 30 Admin Kelompok Bersamaan via /api/presensi-sync tidak saling blokir & menjaga isolasi", async () => {
  resetJamaahStoreToSeed();
  resetPresensiStoreForTests();
  const store = getJamaahStore();
  assert.equal(store.kelompoks.length, 30, "Harus tersedia 30 kelompok resmi");

  const handlers = PresensiSyncRoute.options.server!.handlers as unknown as {
    POST: (ctx: { request: Request }) => Promise<Response>;
  };

  // Jalankan 30 request login + START_SESSION secara paralel
  const sessionPromises = store.kelompoks.map(async (klp) => {
    const kShort = klp.namaKelompok
      .replace("Kelompok ", "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
    const username = `admin${kShort}1`;
    const login = authenticateLoginAndIssueCookie(username, "admin123");
    assert.equal(login.ok, true, `Login gagal untuk ${username}`);
    const cookie = login.setCookieHeader!.split(";")[0];

    const actor = resolvePresensiActor(username, "Admin Kelompok", klp.namaKelompok);
    const evtRes = createOrUpdateEvent(actor, {
      activityTypeId: "cat-klp-07",
      tanggal: "2026-12-14",
      waktuMulai: "16:00",
      waktuSelesai: "17:30",
      lokasi: `Masjid ${klp.namaKelompok}`,
      cakupan: "KELOMPOK",
      sasaranKategori: ["Caberawit", "Pra Remaja", "Muda-mudi"],
      methodPreset: "ALL_METHODS",
      status: "ACTIVE",
    });
    assert.equal(evtRes.ok, true);

    const req = new Request("http://localhost/api/presensi-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        action: "START_SESSION",
        eventId: evtRes.data!.id,
        method: "FACE_RECOGNITION",
        deviceLabel: `HP Admin ${klp.namaKelompok}`,
      }),
    });

    const resp = await handlers.POST({ request: req } as never);
    const json = (await resp.json()) as { success?: boolean; session?: { id: string; kelompokId?: string } };
    return { status: resp.status, json, klpId: klp.id };
  });

  const results = await Promise.all(sessionPromises);
  const uniqueSessionIds = new Set<string>();
  for (const r of results) {
    assert.equal(r.status, 200);
    assert.equal(r.json.success, true);
    assert.ok(r.json.session?.id);
    assert.equal(r.json.session?.kelompokId, r.klpId);
    uniqueSessionIds.add(r.json.session!.id);
  }
  assert.equal(uniqueSessionIds.size, 30, "Setiap kelompok mendapat ID sesi unik tanpa tabrakan");
});

test("2. recordUnifiedAttendance menyimpan sessionId & deviceInfo untuk audit perangkat Kiosk", () => {
  resetJamaahStoreToSeed();
  resetPresensiStoreForTests();
  const actor = resolvePresensiActor("adminkaras1", "Admin Kelompok", "Kelompok Karas");
  const evt = createOrUpdateEvent(actor, {
    activityTypeId: "cat-klp-07",
    tanggal: "2026-12-14",
    waktuMulai: "16:00",
    waktuSelesai: "17:30",
    lokasi: "Masjid Karas",
    cakupan: "KELOMPOK",
    sasaranKategori: ["Caberawit", "Pra Remaja", "Muda-mudi"],
    methodPreset: "ALL_METHODS",
    status: "ACTIVE",
  }).data!;

  const targets = resolveEventTargetParticipants(evt);
  assert.ok(targets.length > 0);

  const res = recordUnifiedAttendance(actor, {
    eventId: evt.id,
    participantId: targets[0].id,
    method: "FACE_RECOGNITION",
    sessionId: "ses-kiosk-123",
    deviceInfo: "Android Chrome 131",
  });
  assert.equal(res.ok, true);
  assert.equal(res.transaction?.sessionId, "ses-kiosk-123");
  assert.equal(res.transaction?.deviceInfo, "Android Chrome 131");
});

test("3. Abstraksi WhatsApp format laporan resmi & tidak mengklaim terkirim sebelum API dikonfigurasi", async () => {
  const text = formatWhatsAppSessionReport({
    namaKegiatan: "Pengajian Kelompok",
    kelompokName: "Karas",
    desaName: "Selatan",
    tanggalDisplay: "14 Desember 2026",
    totalGenerus: 35,
    hadirCount: 30,
    tidakHadirCount: 5,
  });
  assert.ok(text.includes("LAPORAN PRESENSI PPG MAGTIM"));
  assert.ok(text.includes("Persentase Kehadiran: 85,71%"));
  assert.ok(text.includes("Status: Presensi Selesai."));

  const stub = await dispatchWhatsAppSummaryStub({
    recipientPhone: "081234567890",
    recipientRole: "ADMIN_DESA",
    messageType: "SESSION_SUMMARY",
    body: text,
  });
  assert.equal(stub.queued, false);
  assert.equal(stub.providerStatus, "NOT_CONFIGURED");
});

test("4. FaceAttendanceKiosk menyediakan kontrol Wake Lock, Switch Camera, Zoom Manual, Jeda/Lanjut/Akhiri & Realtime", () => {
  const kioskPath = path.resolve(process.cwd(), "src/components/FaceAttendance/FaceAttendanceKiosk.tsx");
  const src = fs.readFileSync(kioskPath, "utf8");
  assert.ok(src.includes("wakeLock"), "Harus mendukung Screen Wake Lock API");
  assert.ok(src.includes("handleSwitchCamera"), "Harus mendukung ganti kamera");
  assert.ok(src.includes("applyCameraZoom"), "Harus mendukung kontrol zoom manual");
  assert.ok(src.includes("handlePauseSession") && src.includes("handleResumeSession") && src.includes("handleEndSession"));
  assert.ok(src.includes("subscribePresensiRealtime"), "Harus berlangganan pembaruan realtime");
});
