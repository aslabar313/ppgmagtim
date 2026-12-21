import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  invalidateAttendanceDeviceCache,
  resolveValidAttendanceDeviceId,
} from "../src/lib/presensi/relationalPresensiSync";
import {
  formatPresensiDbErrorForAdmin,
  getRecentRfidDiagnostics,
  isWebNfcDeviceReference,
  recordRfidDiagnostic,
  WEB_NFC_DEVICE_CODE,
  WEB_NFC_DEVICE_ID,
} from "../src/lib/rfid/rfidDiagnostics";
import {
  createOrUpdateEvent,
  getPresensiStore,
  processRfidScan,
  resetPresensiStoreForTests,
} from "../src/lib/presensi/presensiService";
import { resolvePresensiActor } from "../src/lib/presensi/rbac";
import { getJamaahStore } from "../src/lib/jamaah/jamaahService";

function makeMockDeviceDb(
  rows: Array<{ id: string; device_code: string; is_active: boolean }>,
): SupabaseClient {
  return {
    from: (table: string) => {
      assert.equal(table, "attendance_devices");
      return {
        select: () => ({
          or: (expr: string) => ({
            limit: () => ({
              maybeSingle: async () => {
                // Parse `id.eq.X,device_code.eq.X`
                const match = expr.match(/id\.eq\.([^,]+)/);
                const val = match?.[1] || "";
                const found = rows.find((r) => r.id === val || r.device_code === val) || null;
                return { data: found, error: null };
              },
            }),
          }),
        }),
      };
    },
  } as unknown as SupabaseClient;
}

test("V5: resolveValidAttendanceDeviceId menjaga FK presensi_device_id_fk", async () => {
  const dbWithWebNfc = makeMockDeviceDb([
    { id: "dev-rfid-usb-01", device_code: "RFID-USB-01", is_active: true },
    { id: WEB_NFC_DEVICE_ID, device_code: WEB_NFC_DEVICE_CODE, is_active: true },
    { id: "dev-inactive-01", device_code: "RFID-OLD", is_active: false },
  ]);

  // 1. Empty/null valid
  const emptyRes = await resolveValidAttendanceDeviceId(dbWithWebNfc, null);
  assert.equal(emptyRes.ok, true);
  assert.equal(emptyRes.resolvedDeviceId, null);

  // 2. Active USB device
  const usbRes = await resolveValidAttendanceDeviceId(dbWithWebNfc, "dev-rfid-usb-01");
  assert.equal(usbRes.ok, true);
  assert.equal(usbRes.resolvedDeviceId, "dev-rfid-usb-01");

  // 3. Web NFC resolved via device_code -> official DB id
  const nfcRes = await resolveValidAttendanceDeviceId(dbWithWebNfc, "WEB-NFC-ANDROID");
  assert.equal(nfcRes.ok, true);
  assert.equal(nfcRes.resolvedDeviceId, WEB_NFC_DEVICE_ID);
  assert.equal(isWebNfcDeviceReference("WEB-NFC-ANDROID"), true);

  // 4. Web NFC fallback ke null bila migrasi 20261223 belum dijalankan (tidak pernah kirim string fiktif!)
  invalidateAttendanceDeviceCache();
  const dbWithoutWebNfc = makeMockDeviceDb([
    { id: "dev-rfid-usb-01", device_code: "RFID-USB-01", is_active: true },
  ]);
  const fallbackRes = await resolveValidAttendanceDeviceId(dbWithoutWebNfc, "WEB-NFC-ANDROID");
  assert.equal(fallbackRes.ok, true);
  assert.equal(fallbackRes.resolvedDeviceId, null);
  assert.equal(fallbackRes.fallbackUsed, true);

  // 5. Device ID tidak dikenal harus ditolak dengan pesan ramah admin
  const unknownRes = await resolveValidAttendanceDeviceId(dbWithWebNfc, "dev-hantu-999");
  assert.equal(unknownRes.ok, false);
  assert.ok(unknownRes.error?.includes("belum terdaftar"));
  assert.ok(!unknownRes.error?.includes("presensi_device_id_fk"));

  // 6. Device nonaktif harus ditolak
  const inactiveRes = await resolveValidAttendanceDeviceId(dbWithWebNfc, "dev-inactive-01");
  assert.equal(inactiveRes.ok, false);
  assert.ok(inactiveRes.error?.includes("dinonaktifkan"));
});

test("V5: formatPresensiDbErrorForAdmin menyembunyikan error teknis PostgreSQL", () => {
  const friendly = formatPresensiDbErrorForAdmin({
    code: "23503",
    message: 'insert or update on table "presensi" violates foreign key constraint "presensi_device_id_fk"',
  });
  assert.equal(
    friendly,
    "Perangkat presensi belum terdaftar atau tidak valid. Silakan hubungi administrator.",
  );
  assert.ok(!friendly.includes("presensi_device_id_fk"));

  const dup = formatPresensiDbErrorForAdmin({ code: "23505", message: "duplicate key" });
  assert.ok(dup.includes("sudah tercatat"));
});

test("V5: log diagnostik aman mencatat tahapan lifecycle tanpa data rahasia", () => {
  recordRfidDiagnostic({ stage: "NFC_SESSION_STARTED", context: "REGISTRATION", readerType: "WEB_NFC" });
  recordRfidDiagnostic({ stage: "CARD_DETECTED", context: "REGISTRATION", readerType: "WEB_NFC" });
  recordRfidDiagnostic({ stage: "UID_NORMALIZED", context: "REGISTRATION", uidLength: 8, cardFrequency: "13.56MHZ" });
  recordRfidDiagnostic({ stage: "DATABASE_SAVE_SUCCESS", context: "REGISTRATION", latencyMs: 120 });

  const recent = getRecentRfidDiagnostics(4);
  const stages = recent.map((e) => e.stage);
  assert.ok(stages.includes("DATABASE_SAVE_SUCCESS"));
  assert.ok(stages.includes("UID_NORMALIZED"));
  assert.ok(stages.includes("CARD_DETECTED"));
  assert.ok(stages.includes("NFC_SESSION_STARTED"));
});

test("V5: processRfidScan memakai overrideCards server-synced saat cache lokal stale", () => {
  resetPresensiStoreForTests?.();
  const actor = resolvePresensiActor("superadminaldi", "Super Admin");
  const jStore = getJamaahStore();
  const participant = jStore.jamaah.find((j) => !j.isDeleted && !j.isMerged && j.statusJamaah === "Aktif");
  assert.ok(participant, "Perlu minimal 1 generus aktif");
  const klp = jStore.kelompoks.find((k) => k.id === participant.kelompokId);

  const evtRes = createOrUpdateEvent(actor, {
    activityTypeId: "cat-klp-08",
    namaKegiatan: "Uji RFID V5",
    cakupan: "KELOMPOK",
    kelompokName: klp?.namaKelompok,
    tanggal: "2026-12-21",
    waktuMulai: "08:00",
    waktuSelesai: "10:00",
    toleransiMenit: 15,
    lokasi: "Masjid Uji V5",
    sasaranKategori: ["Caberawit", "Pra Remaja", "Muda-mudi", "Usia Nikah", "Belum Diisi"],
    methodPreset: "RFID_ONLY",
    allowedDeviceIds: [WEB_NFC_DEVICE_ID],
    status: "ACTIVE",
  });
  assert.equal(evtRes.ok, true);
  assert.ok(evtRes.data);

  // Pastikan kartu TIDAK ada di localStorage cache
  const uid = "49:ad:a5:c3";
  assert.equal(
    getPresensiStore().rfidCards.some((c) => c.cardUid === "49ADA5C3"),
    false,
  );

  // Tanpa overrideCards -> belum terdaftar
  const miss = processRfidScan(actor, {
    cardUid: uid,
    eventId: evtRes.data.id,
    deviceId: WEB_NFC_DEVICE_ID,
  });
  assert.equal(miss.ok, false);
  assert.equal(miss.resultStatus, "UNREGISTERED_CARD");

  // Dengan overrideCards tersinkron server -> langsung cocok & memakai deviceId resmi!
  const hit = processRfidScan(actor, {
    cardUid: uid,
    eventId: evtRes.data.id,
    deviceId: WEB_NFC_DEVICE_ID,
    overrideCards: [
      {
        id: "rfid-v5-test",
        cardUid: "49ADA5C3",
        uidNormalized: "49ADA5C3",
        cardFrequency: "13.56MHZ",
        uidFormat: "HEX",
        generusId: participant.id,
        status: "ACTIVE",
        issuedAt: "2026-12-21T14:26:00.000Z",
        registeredBy: "superadminaldi",
      },
    ],
  });
  assert.equal(hit.ok, true);
  assert.equal(hit.participantId, participant.id);
  assert.equal(hit.transaction?.deviceId, WEB_NFC_DEVICE_ID);
});

test("V5: migrasi 20261223 aditif dan TIDAK menghapus constraint FK", () => {
  const migPath = path.resolve(
    process.cwd(),
    "supabase/migrations/20261223_rfid_device_registry_and_web_nfc.sql",
  );
  const rbPath = path.resolve(
    process.cwd(),
    "docs/rollback_20261223_rfid_device_registry_and_web_nfc.sql",
  );
  const sql = fs.readFileSync(migPath, "utf8");
  const rb = fs.readFileSync(rbPath, "utf8");

  assert.ok(sql.includes("dev-web-nfc-android"));
  assert.ok(sql.includes("WEB-NFC-ANDROID"));
  assert.ok(sql.includes("'WEB_NFC'"));
  assert.ok(!/DROP\s+CONSTRAINT\s+.*presensi_device_id_fk/i.test(sql));
  assert.ok(rb.includes("is_active = false"));
});
