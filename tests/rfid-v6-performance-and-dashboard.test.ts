import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { VoiceNotificationQueue } from "../src/lib/voiceQueue";
import { RfidMetricsCollector, summarizePercentiles } from "../src/lib/rfid/rfidMetrics";
import {
  invalidateAttendanceDeviceCache,
  resolveValidAttendanceDeviceId,
} from "../src/lib/presensi/relationalPresensiSync";
import {
  createOrUpdateEvent,
  getPresensiStore,
  processRfidScan,
  resetPresensiStoreForTests,
} from "../src/lib/presensi/presensiService";
import { resolvePresensiActor } from "../src/lib/presensi/rbac";
import { getJamaahStore, saveJamaahStore } from "../src/lib/jamaah/jamaahService";
import type { RfidCardRecord } from "../src/lib/presensi/types";

test("V6: VoiceNotificationQueue tidak membuang pengumuman saat antrean massal (30 peserta)", () => {
  const q = new VoiceNotificationQueue();
  const observedLengths: number[] = [];
  const unsub = q.subscribeQueueLength((len) => observedLengths.push(len));

  // In Node (no window), processNext clears queue immediately; test pure FIFO queue safety bound directly
  for (let i = 0; i < 30; i++) {
    const ok = q.enqueue({
      dedupKey: `mass-voice-${i}`,
      kind: "SUCCESS",
      spokenName: `Peserta ${i}`,
      jenisKelamin: i % 2 === 0 ? "Laki-laki" : "Perempuan",
      cooldownMs: 0,
      playToneCue: false,
    });
    assert.equal(ok, true);
  }
  // Every enqueue succeeded without throwing or blocking
  assert.ok(observedLengths.length >= 30);
  unsub();
});

test("V6: resolveValidAttendanceDeviceId memakai TTL cache & invalidasi bekerja", async () => {
  invalidateAttendanceDeviceCache();
  let dbCalls = 0;
  const mockDb = {
    from: () => ({
      select: () => ({
        or: () => ({
          limit: () => ({
            maybeSingle: async () => {
              dbCalls++;
              return {
                data: { id: "dev-web-nfc-android", device_code: "WEB-NFC-ANDROID", is_active: true },
                error: null,
              };
            },
          }),
        }),
      }),
    }),
  } as unknown as SupabaseClient;

  for (let i = 0; i < 10; i++) {
    const r = await resolveValidAttendanceDeviceId(mockDb, "WEB-NFC-ANDROID");
    assert.equal(r.ok, true);
    assert.equal(r.resolvedDeviceId, "dev-web-nfc-android");
  }
  assert.equal(dbCalls, 1, "10 panggilan berturut-turut hanya boleh 1 query DB berkat TTL cache");

  invalidateAttendanceDeviceCache("WEB-NFC-ANDROID");
  await resolveValidAttendanceDeviceId(mockDb, "WEB-NFC-ANDROID");
  assert.equal(dbCalls, 2, "Setelah invalidasi cache harus query DB ulang");
});

test("V6: Load test simulasi berurutan 10, 30, 50, dan 100 Generus (0 duplikat, 0 salah identitas, p50/p95/p99)", () => {
  resetPresensiStoreForTests?.();
  const actor = resolvePresensiActor("superadminaldi", "Super Admin");
  const jStore = getJamaahStore();
  const klp = jStore.kelompoks[0];
  assert.ok(klp, "Perlu minimal 1 kelompok");

  // Seed 100 synthetic participants & dual-frequency cards (isolated in-memory store)
  const syntheticStudents = Array.from({ length: 100 }, (_, i) => ({
    id: `v6-gen-${i}`,
    nisInternal: `NIS-V6-${String(i).padStart(4, "0")}`,
    kelompokId: klp.id,
    namaLengkap: `Generus Uji ${i}`,
    jenisKelamin: (i % 2 === 0 ? "Laki-laki" : "Perempuan") as "Laki-laki" | "Perempuan",
    tanggalLahir: "",
    alamat: "",
    namaOrangTua: "",
    whatsappOrangTua: "",
    statusJamaah: "Aktif" as const,
    catatan: "",
    isDeleted: false,
    isMerged: false,
    createdAt: "2026-12-21T00:00:00.000Z",
    updatedAt: "2026-12-21T00:00:00.000Z",
  }));
  const updatedJStore = { ...jStore, jamaah: [...jStore.jamaah, ...syntheticStudents] };
  saveJamaahStore(updatedJStore);

  const syntheticCards: RfidCardRecord[] = syntheticStudents.map((s, i) => {
    const uid =
      i % 2 === 0
        ? `A1B2${String(i).padStart(4, "0").toUpperCase()}` // 13.56 MHz HEX
        : `001234${String(i).padStart(4, "0")}`; // 125 kHz DEC
    return {
      id: `v6-card-${i}`,
      cardUid: uid,
      uidNormalized: uid,
      cardFrequency: i % 2 === 0 ? "13.56MHZ" : "125KHZ",
      uidFormat: i % 2 === 0 ? "HEX" : "DEC",
      generusId: s.id,
      status: "ACTIVE",
      issuedAt: "2026-12-21T00:00:00.000Z",
      registeredBy: "superadminaldi",
    };
  });

  const evt = createOrUpdateEvent(actor, {
    activityTypeId: "cat-klp-08",
    namaKegiatan: "Load Test V6 100 Generus",
    cakupan: "KELOMPOK",
    kelompokName: klp.namaKelompok,
    tanggal: "2026-12-21",
    waktuMulai: "18:30",
    waktuSelesai: "20:00",
    toleransiMenit: 30,
    lokasi: "Masjid Uji V6",
    sasaranKategori: ["Caberawit", "Pra Remaja", "Muda-mudi", "Usia Nikah", "Belum Diisi"],
    methodPreset: "RFID_ONLY",
    status: "ACTIVE",
  }).data!;

  const metrics = new RfidMetricsCollector(200);
  let duplicateCaught = 0;
  let identityMismatch = 0;
  let unknownFalseSuccess = 0;

  for (const tier of [10, 30, 50, 100]) {
    for (let i = 0; i < tier; i++) {
      const card = syntheticCards[i];
      const student = syntheticStudents[i];
      const sample = metrics.startSample();
      const res = processRfidScan(actor, {
        cardUid: card.cardUid,
        eventId: evt.id,
        deviceId: "dev-web-nfc-android",
        waktuTap: "18:35",
        overrideCards: syntheticCards,
      });
      sample.uiUpdatedAtMs = Date.now();
      if (tier === 10 || (i >= (tier === 30 ? 10 : tier === 50 ? 30 : 50))) {
        // First time scanning this participant -> MUST succeed with exact identity
        assert.equal(res.ok, true, `Kartu ${i} (tier ${tier}) wajib berhasil`);
        if (res.participantId !== student.id) identityMismatch++;
        sample.outcome = "SUCCESS";
      } else {
        // Re-tap from previous tier -> MUST reject duplicate!
        assert.equal(res.ok, false);
        assert.equal(res.resultStatus, "DUPLICATE_REJECTED");
        duplicateCaught++;
        sample.outcome = "DUPLICATE";
      }
      metrics.commitSample(sample);
    }
  }

  // Unknown card MUST NEVER succeed
  const unk = processRfidScan(actor, {
    cardUid: "DEADBEEF",
    eventId: evt.id,
    deviceId: "dev-web-nfc-android",
    overrideCards: syntheticCards,
  });
  if (unk.ok) unknownFalseSuccess++;
  assert.equal(unk.resultStatus, "UNREGISTERED_CARD");

  assert.equal(identityMismatch, 0, "Tidak boleh ada identitas tertukar");
  assert.equal(unknownFalseSuccess, 0, "Kartu tidak dikenal tidak boleh dianggap berhasil");
  assert.equal(duplicateCaught, 10 + 30 + 50, "Seluruh tap ulang wajib terdeteksi duplikat");

  // Pastikan tepat 100 transaksi unik untuk 100 peserta (bukan 190!)
  const uniqueTxs = getPresensiStore().transactions.filter((t) => t.eventId === evt.id);
  assert.equal(uniqueTxs.length, 100);

  const snap = metrics.getSnapshot();
  assert.ok(snap.sampleCount > 0);
  assert.ok(snap.total.p50 !== null && snap.total.p95 !== null && snap.total.p99 !== null);
  // Zero PII check
  assert.equal(JSON.stringify(snap).includes("Generus Uji"), false);
  assert.equal(JSON.stringify(snap).includes("A1B20000"), false);

  const pct = summarizePercentiles([10, 20, 30, 40, 100]);
  assert.equal(pct.p50, 30);
  assert.equal(pct.p95, 100);
});
