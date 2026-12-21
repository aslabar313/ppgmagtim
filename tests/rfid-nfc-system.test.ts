import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  areRfidUidsEqual,
  formatCardFrequencyLabel,
  normalizeRfidUid,
} from "../src/lib/rfid/uidNormalizer";
import {
  RfidTapDeduplicator,
  detectWebNfcCapability,
} from "../src/lib/rfid/readerAdapters";
import {
  createJamaahRecord,
  deleteJamaahRecord,
  resetJamaahStoreToSeed,
  resolveJamaahActor,
} from "../src/lib/jamaah/jamaahService";
import {
  createOrUpdateEvent,
  processRfidScan,
  registerRfidCard,
  replaceRfidCard,
  resetPresensiStoreForTests,
  revokeRfidCard,
} from "../src/lib/presensi/presensiService";
import { resolvePresensiActor } from "../src/lib/presensi/rbac";

test("1. Normalisasi UID Dual-Frequency (13.56 MHz HEX & 125 kHz DEC) tanpa membalik endianness", () => {
  // 13.56 MHz NFC dengan separator titik dua & huruf kecil
  const nfc = normalizeRfidUid("04:a1:b2:c3:d4:e5:f6", { readerType: "WEB_NFC" });
  assert.equal(nfc.ok, true);
  assert.equal(nfc.normalized, "04A1B2C3D4E5F6");
  assert.equal(nfc.uidFormat, "HEX");
  assert.equal(nfc.cardFrequency, "13.56MHZ");
  assert.equal(formatCardFrequencyLabel(nfc.cardFrequency), "13.56 MHz (NFC)");

  // Format berbeda dari kartu yang sama tetap dianggap sama
  assert.equal(areRfidUidsEqual("04:a1:b2:c3", "04-A1-B2-C3"), true);
  assert.equal(areRfidUidsEqual("04A1B2C3", "C3B2A104"), false, "Endianness tidak boleh dibalik sembarangan");

  // 125 kHz EM4100 desimal 10 digit mempertahankan leading zero
  const lf = normalizeRfidUid(" 0012345678 ", { readerType: "USB_HID" });
  assert.equal(lf.ok, true);
  assert.equal(lf.normalized, "0012345678");
  assert.equal(lf.uidFormat, "DEC");
  assert.equal(lf.cardFrequency, "125KHZ");
  assert.equal(formatCardFrequencyLabel(lf.cardFrequency), "125 kHz (RFID)");

  // Invalid UID ditolak
  assert.equal(normalizeRfidUid("").ok, false);
  assert.equal(normalizeRfidUid("ab").ok, false);
  assert.equal(normalizeRfidUid("04:A1;DROP").ok, false);
});

test("2. Debounce / deduplikasi tap tidak membuang kartu peserta berikutnya", () => {
  const dedup = new RfidTapDeduplicator();
  assert.equal(dedup.shouldAccept("04A1B2C3", "evt-1", 2500), true);
  assert.equal(dedup.shouldAccept("04A1B2C3", "evt-1", 2500), false); // hold/double-tap ditolak
  assert.equal(dedup.shouldAccept("0012345678", "evt-1", 2500), true); // peserta berikutnya langsung diterima!
  assert.equal(dedup.shouldAccept("04A1B2C3", "evt-2", 2500), true); // kegiatan berbeda tetap diterima
  dedup.clear();
});

test("3. Lifecycle kartu RFID/NFC: registrasi, normalisasi anti-duplikat lintas wilayah (non-leak), ganti, & tolak owner terhapus", () => {
  resetJamaahStoreToSeed();
  resetPresensiStoreForTests();

  const superAdmin = resolvePresensiActor("superadminaldi", "Super Admin", "Semua");
  const adminKlp1 = resolvePresensiActor("adminkaras1", "Admin Kelompok", "Kelompok Karas");
  const jActor = resolveJamaahActor("superadminaldi");

  const g1 = createJamaahRecord(jActor, {
    namaLengkap: "Ahmad RFID Satu",
    jenisKelamin: "Laki-laki",
    kelompokId: "klp-1",
    namaOrangTua: "Wali Satu",
  });
  const g2 = createJamaahRecord(jActor, {
    namaLengkap: "Fatimah RFID Dua",
    jenisKelamin: "Perempuan",
    kelompokId: "klp-2",
    namaOrangTua: "Wali Dua",
  });
  const g3 = createJamaahRecord(jActor, {
    namaLengkap: "Budi RFID Dihapus",
    jenisKelamin: "Laki-laki",
    kelompokId: "klp-1",
    namaOrangTua: "Wali Tiga",
  });

  // Daftar kartu NFC 13.56 MHz untuk g2 (kelompok lain)
  const regG2 = registerRfidCard(superAdmin, {
    cardUid: "04:aa:bb:cc",
    generusId: g2.id,
    readerType: "WEB_NFC",
  });
  assert.equal(regG2.ok, true);
  assert.equal(regG2.data?.uidNormalized, "04AABBCC");

  // Admin Kelompok 1 mencoba memakai UID sama dengan format berbeda -> DITOLAK tanpa membocorkan nama Fatimah!
  const clash = registerRfidCard(adminKlp1, {
    cardUid: "04-AA-BB-CC",
    generusId: g1.id,
  });
  assert.equal(clash.ok, false);
  assert.equal(clash.error, "Kartu sudah digunakan oleh Generus lain.");
  assert.ok(!clash.error?.includes("Fatimah"), "Tidak boleh membocorkan nama Generus lintas wilayah!");

  // Daftar kartu 125 kHz untuk g1 -> sukses & ganti kartu atomik
  const regG1 = registerRfidCard(adminKlp1, {
    cardUid: "0099887766",
    generusId: g1.id,
    readerType: "USB_HID",
  });
  assert.equal(regG1.ok, true);
  assert.equal(regG1.data?.cardFrequency, "125KHZ");

  const repG1 = replaceRfidCard(adminKlp1, {
    oldCardId: regG1.data!.id,
    newCardUid: "0099887799",
    markOldAsLost: true,
    reason: "Kartu lama hilang",
  });
  assert.equal(repG1.ok, true);

  // Buat kegiatan aktif RFID
  const evt = createOrUpdateEvent(superAdmin, {
    namaKegiatan: "Pengajian Caberawit",
    activityTypeId: "cat-klp-07",
    tanggal: "2026-12-21",
    waktuMulai: "16:00",
    waktuSelesai: "17:30",
    toleransiMenit: 15,
    lokasi: "Masjid Karas",
    cakupan: "KELOMPOK",
    kelompokName: "Kelompok Karas",
    sasaranKategori: ["Caberawit", "Pra Remaja", "Muda-mudi", "Usia Nikah", "Belum Diisi"],
    methodPreset: "ALL_METHODS",
    status: "ACTIVE",
  }).data!;

  // Kartu lama (LOST) wajib ditolak
  const scanOld = processRfidScan(adminKlp1, {
    cardUid: "0099887766",
    eventId: evt.id,
    waktuTap: "16:05",
  });
  assert.equal(scanOld.ok, false);
  assert.equal(scanOld.resultStatus, "INACTIVE_CARD");

  // Kartu baru berhasil presensi & mengembalikan gender + nama untuk suara dinamis
  const scanNew = processRfidScan(adminKlp1, {
    cardUid: "0099887799",
    eventId: evt.id,
    waktuTap: "16:06",
  });
  assert.equal(scanNew.ok, true);
  assert.equal(scanNew.participantName, "Ahmad RFID Satu");
  assert.equal(scanNew.participantGender, "Laki-laki");

  // Tap ulang -> DUPLICATE_REJECTED ("Sudah melakukan presensi")
  const scanDup = processRfidScan(adminKlp1, {
    cardUid: "0099887799",
    eventId: evt.id,
    waktuTap: "16:07",
  });
  assert.equal(scanDup.ok, false);
  assert.equal(scanDup.resultStatus, "DUPLICATE_REJECTED");
  assert.ok(scanDup.message.includes("Sudah melakukan presensi"));

  // Kartu tak terdaftar
  const scanUnknown = processRfidScan(adminKlp1, {
    cardUid: "0011223344",
    eventId: evt.id,
    waktuTap: "16:08",
  });
  assert.equal(scanUnknown.ok, false);
  assert.equal(scanUnknown.resultStatus, "UNREGISTERED_CARD");
  assert.equal(scanUnknown.message, "Kartu belum terdaftar");

  // Pemilik soft-deleted tidak boleh dipakai presensi
  const regG3 = registerRfidCard(adminKlp1, {
    cardUid: "04:de:ad:be:ef",
    generusId: g3.id,
  });
  assert.equal(regG3.ok, true);
  deleteJamaahRecord(jActor, { generusId: g3.id, reason: "Uji hapus pemilik kartu" });
  const scanDeletedOwner = processRfidScan(adminKlp1, {
    cardUid: "04-DE-AD-BE-EF",
    eventId: evt.id,
    waktuTap: "16:09",
  });
  assert.equal(scanDeletedOwner.ok, false);
  assert.equal(scanDeletedOwner.resultStatus, "INACTIVE_CARD");

  // Nonaktifkan kartu valid
  const rev = revokeRfidCard(adminKlp1, repG1.data!.id, "REVOKED", "Uji nonaktif");
  assert.equal(rev.ok, true);
});

test("4. Deteksi kapabilitas Web NFC aman di Node/non-Android & migration SQL aditif + rollback tersedia", () => {
  const cap = detectWebNfcCapability();
  assert.equal(cap.supported, false);

  const migPath = path.join(process.cwd(), "supabase/migrations/20261222_rfid_nfc_enterprise_upgrade.sql");
  const rbPath = path.join(process.cwd(), "docs/rollback_20261222_rfid_nfc_upgrade.sql");
  assert.ok(fs.existsSync(migPath));
  assert.ok(fs.existsSync(rbPath));

  const migSql = fs.readFileSync(migPath, "utf8");
  assert.match(migSql, /uid_normalized/);
  assert.match(migSql, /card_frequency/);
  assert.match(migSql, /rfid_card_history/);
  assert.match(migSql, /desa_id/);
  assert.match(migSql, /DEACTIVATED_OWNER_DELETED/);
});
