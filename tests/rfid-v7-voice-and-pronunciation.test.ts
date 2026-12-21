import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRfidGenderGratitude,
  buildRfidSuccessSpeechParts,
  buildRfidSuccessVoiceText,
  normalizeNameForTts,
} from "../src/lib/rfid/namePronunciation";
import {
  buildGenderThanksPhrase,
  getVoiceProfileConfig,
  scoreIndonesianVoice,
} from "../src/lib/voiceQueue";

test("V7: Format notifikasi suara RFID tepat sesuai jenis kelamin (Jazakallahu / Jazakillahu khairan)", () => {
  assert.equal(buildRfidGenderGratitude("Laki-laki"), "Jazakallahu khairan.");
  assert.equal(buildRfidGenderGratitude("Perempuan"), "Jazakillahu khairan.");
  assert.equal(buildRfidGenderGratitude(undefined), "");

  const male = buildRfidSuccessVoiceText({
    namaLengkap: "Ahmad Fulan",
    jenisKelamin: "Laki-laki",
  });
  assert.equal(
    male,
    "Alhamdulillah, Ahmad Fulan berhasil melakukan presensi. Jazakallahu khairan.",
  );

  const female = buildRfidSuccessVoiceText({
    namaLengkap: "Siti Aisyah",
    jenisKelamin: "Perempuan",
  });
  assert.equal(
    female,
    "Alhamdulillah, Siti Aisyah berhasil melakukan presensi. Jazakillahu khairan.",
  );

  // Gender kosong -> tidak menebak dari nama!
  const unknownGender = buildRfidSuccessVoiceText({
    namaLengkap: "Siti Aisyah",
    jenisKelamin: undefined,
  });
  assert.equal(unknownGender, "Alhamdulillah, Siti Aisyah berhasil melakukan presensi.");

  // Pastikan 2 potongan frasa berjeda alami terbentuk
  const parts = buildRfidSuccessSpeechParts({
    namaLengkap: "Ahmad Fulan",
    jenisKelamin: "Laki-laki",
  });
  assert.equal(parts.length, 2);
  assert.equal(parts[0], "Alhamdulillah, Ahmad Fulan berhasil melakukan presensi.");
  assert.equal(parts[1], "Jazakallahu khairan.");
});

test("V7: Name Pronunciation Handler menangani variasi nama Indonesia dengan aman", () => {
  // 1 kata
  assert.equal(normalizeNameForTts("Ahmad"), "Ahmad");
  assert.equal(normalizeNameForTts("Tisha"), "Tisha");

  // 2 & 3+ kata
  assert.equal(normalizeNameForTts("Fariza Qalima Akmal"), "Fariza Qalima Akmal");
  assert.equal(normalizeNameForTts("Giska Khifdi Muyasaroh"), "Giska Khifdi Muyasaroh");

  // Vokal berurutan & konsonan tidak umum tetap utuh
  assert.equal(normalizeNameForTts("Aulia Faiqah"), "Aulia Faiqah");
  assert.equal(normalizeNameForTts("Dzakiyyah Tsabita Qonita"), "Dzakiyyah Tsabita Qonita");

  // Tanda hubung & karakter teknis dibersihkan tanpa menggabung kata
  assert.equal(normalizeNameForTts("Al-Fatih   Nur-Aini"), "Al Fatih Nur Aini");
  assert.equal(normalizeNameForTts("Syafiq_#01|Test"), "Syafiq 01 Test");

  // Singkatan Indonesia baku bertanda titik
  assert.equal(normalizeNameForTts("M. Rizki"), "Muhammad Rizki");
  assert.equal(normalizeNameForTts("Muh. Fadil"), "Muhammad Fadil");
  assert.equal(normalizeNameForTts("Abd. Rahman"), "Abdul Rahman");
  assert.equal(normalizeNameForTts("H. Ahmad"), "Haji Ahmad");

  // Kamus pelafalan Superadmin & alias resmi memengaruhi TTS tanpa mengubah nama asli
  const dict = {
    "g-123": {
      key: "g-123",
      originalName: "Qonita",
      spokenAs: "Ko nita",
      updatedBy: "superadminaldi",
      updatedAt: "2026-12-21T00:00:00.000Z",
    },
  };
  assert.equal(normalizeNameForTts("Qonita", { generusId: "g-123", dictionary: dict }), "Ko nita");
  assert.equal(normalizeNameForTts("Qonita", { pronunciationAlias: "Qo nita", dictionary: {} }), "Qo nita");

  // Tidak membaca UID/kode kelompok pada kalimat notifikasi
  const msg = buildRfidSuccessVoiceText({
    namaLengkap: "Ahmad Fulan",
    jenisKelamin: "Laki-laki",
  });
  assert.equal(msg.includes("49ADA5C3"), false);
  assert.equal(msg.includes("UID"), false);
});

test("V7: Profil suara rfid_adult_warm natural (pitch 1.0) & skor voice memilih suara terbaik", () => {
  const cfg = getVoiceProfileConfig("rfid_adult_warm");
  assert.equal(cfg.pitch, 1.0);
  assert.ok(cfg.rate >= 0.9 && cfg.rate <= 1.05);

  const natural = scoreIndonesianVoice(
    { name: "Microsoft Ardi Online (Natural) - Indonesian (Indonesia)", lang: "id-ID", localService: false },
    "rfid_adult_warm",
  );
  const google = scoreIndonesianVoice(
    { name: "Google Bahasa Indonesia", lang: "id-ID", localService: false },
    "rfid_adult_warm",
  );
  const compact = scoreIndonesianVoice(
    { name: "eSpeak Indonesian compact", lang: "id", localService: true },
    "rfid_adult_warm",
  );
  const english = scoreIndonesianVoice(
    { name: "Google US English", lang: "en-US", localService: false },
    "rfid_adult_warm",
  );

  assert.ok(natural > google, "Voice Neural/Natural harus mengalahkan Google biasa");
  assert.ok(google > compact, "Google Bahasa Indonesia harus mengalahkan eSpeak compact");
  assert.ok(compact > english, "Voice Indonesia harus mengalahkan non-Indonesia");
});

test("V7: Regresi Scan Wajah V2/V4 tetap terjaga (khaira tidak berubah)", () => {
  assert.equal(buildGenderThanksPhrase("Laki-laki"), "Alhamdulillahi jaza qallahu khaira");
  assert.equal(buildGenderThanksPhrase("Perempuan"), "Alhamdulillahi jazaillahu khaira");
});
