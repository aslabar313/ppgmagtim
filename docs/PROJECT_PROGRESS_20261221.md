# Checkpoint Progress Project PPG MaGTIm — 21 Desember 2026

- **Repository:** `https://github.com/aslabar313/ppgmagtim.git` (`branch: main`)
- **Production URL:** `https://ppgmagtim-354.vercel.app`
- **Commit Kode Terbaru:** `383931d` (`main...origin/main` tersinkron penuh)
- **Status Build & Pengujian Terakhir:**
  - `12 / 12` test suite (**59 / 59 test lulus**)
  - `tsc --noEmit`: `0` error
  - `vite build` (Nitro Vercel, `--max-old-space-size=4096`): sukses (`3089 modules transformed`, `41.66s`)

---

## 1. Riwayat Milestone yang Sudah Selesai & LIVE

| Commit | Ringkasan |
|---|---|
| `9a01f59` | **Master Prompt V2 & V4 (Face Recognition, Voice UX, DB Slim Sync):** Membuka blokir enrollment Fariza (`classifyDuplicateFaceCheck`), multi-sample outlier trimming, temporal consensus 2 frame, pemetaan `voice_profile` dinamis per ID kegiatan DB (`child_cheerful` / `male_adult` / `legacy_default`), ucapan syukur tepat `khaira`, form pendaftaran wajah 2-tahap zero-scroll, dan slim projection `GENERUS_OPERATIONAL_COLS` (`-70,7%` payload). |
| `a3d2e18` | **RFID/NFC Dual-Frequency (13,56 MHz & 125 kHz):** `uidNormalizer.ts`, `readerAdapters.ts` (Web NFC + `RfidTapDeduplicator`), `rfidClient.ts`, endpoint atomik `/api/rfid-cards` (RBAC + anti-leak lintas wilayah + `rfid_card_history`), dan pencabutan non-destruktif kartu anomali `card-g-1`. |
| `692d9bc` | **Master Prompt V5 (Fix `presensi_device_id_fk` & Unified Reader):** Validasi defensif `resolveValidAttendanceDeviceId()`, pesan error PostgreSQL ramah admin, hook bersama `useRfidCardReader` di 4 titik UI (Form Generus, Quick Link, Modal Registrasi/Ganti Kartu, Terminal RFID), sinkronisasi `formRfidUid` → `public.rfid_cards`, `SAVE_DEVICE` ke server, `overrideCards` di `processRfidScan()`, dan telemetri diagnostik aman `rfidDiagnostics.ts`. |
| `6b02bca` | **Master Prompt V6 (High-Performance RFID, Smart Voice Queue & Dashboard Modern):** Antrean suara FIFO anti-drop (`voiceQueue.ts`) dengan indikator `Antrean Suara: N`, fast fallback Web Speech API (timeout `/api/tts` `800 ms`, backoff `503` `30 menit`), TTL cache `60s` untuk `device_id`, `generus`, dan `kegiatan`, update inkremental tanpa `SYNC_STATE` penuh setelah tiap tap, banner konfirmasi besar konsisten dengan Scan Wajah, 4 KPI unik, sub-tab `Presensi Terbaru` / `Belum Hadir` / `Scan Bermasalah` (terpisah: kartu vs sistem), serta telemetri `p50/p95/p99` (`rfidMetrics.ts`). |
| `7e524e1` | **Checkpoint Dokumentasi:** Menyimpan ringkasan progress V2/V4, Dual-Frequency, V5, dan V6. |
| `383931d` | **Master Prompt V7 (Voice Optimization & Name Pronunciation):** Optimasi Web Speech API gratis (Rp 0) khusus RFID lewat profil `rfid_adult_warm` (`pitch: 1.0`, `rate: 0.96`), sistem skor kualitas voice `id-ID` (`NATURAL`/`ENHANCED`/`STANDARD`), `namePronunciation.ts` (normalisasi tanda hubung, karakter teknis, singkatan baku `M.`/`Muh.`/`Abd.`/`H.`/`Hj.`, + Kamus Pelafalan Opsional Superadmin tanpa mengubah DB), pengembalian `participantAlias` di `processRfidScan()`, kalimat berjeda `160 ms` (`"Alhamdulillah, [NAMA] berhasil melakukan presensi. Jazakallahu/Jazakillahu khairan."`), serta dialog `Audio` khusus Superadmin. Scan Wajah V2/V4 (`khaira`) tetap 100% terjaga. |

---

## 2. Migrasi SQL Supabase yang Sudah Aktif

1. `supabase/migrations/20261222_rfid_nfc_enterprise_upgrade.sql`
   - Status: **SUDAH DIJALANKAN & TERVERIFIKASI** (`card-g-1` = `REVOKED`, `rfid_card_history` aktif).
   - Rollback: `docs/rollback_20261222_rfid_nfc_upgrade.sql`.
2. `supabase/migrations/20261223_rfid_device_registry_and_web_nfc.sql`
   - Status: **SUDAH DIJALANKAN & TERVERIFIKASI** (`dev-web-nfc-android` | `WEB-NFC-ANDROID` | `WEB_NFC` | `is_active = true`).
   - Rollback: `docs/rollback_20261223_rfid_device_registry_and_web_nfc.sql`.

---

## 3. Keputusan Arsitektur & Catatan Penting

- **TTS tanpa biaya API (`GEMINI_API_KEY` tidak ditambahkan):** Aplikasi tetap menggunakan **Web Speech API bawaan browser** (Rp 0) yang kini dioptimalkan di V7 (`rfid_adult_warm`, `pitch: 1.0`, pemilih skor voice terbaik, dan pemutaran berjeda `160 ms`). Backoff `503` `30 menit` memastikan tidak ada jeda `/api/tts` berulang pada scan berikutnya.
- **Format Ucapan Resmi (Keputusan Pemilik Aplikasi V7):**
  - **Presensi RFID:** `"Alhamdulillah, [NAMA] berhasil melakukan presensi. Jazakallahu khairan."` (L) / `"Jazakillahu khairan."` (P).
  - **Scan Wajah (V2/V4):** Tetap memakai aturan suara per kegiatan dan ejaan `"Alhamdulillahi jaza qallahu/jazaillahu khaira"` (0 regresi).
- **Keamanan & Integritas Data:**
  - Constraint `presensi_device_id_fk` dan `rfid_scan_logs_device_id_fkey` **tetap utuh**.
  - `.env` dan `supabase/.temp/cli-latest` **tidak pernah di-commit** ke GitHub.
  - UID kartu fisik bukan autentikasi kriptografis (tetap memiliki risiko cloning).
  - iPhone Safari tidak mendukung Web NFC — gunakan USB/Bluetooth reader atau input UID admin berwenang.
- **Performa Baseline & Simulasi:**
  - Uji live V5 pertama berhasil tersimpan ke DB (`pr-1797864793999-f4v39`, `rlog-1797864795208-sw76z`) dengan jeda cold `~6,3 detik` sebelum optimasi cache V6.
  - Load test simulasi pipeline lokal in-memory V6 (`bench-v6.mjs`, bukan latency jaringan/NFC fisik): 10 Generus (`p50 2ms / p95 7ms`), 30 Generus (`p50 3ms / p95 6ms`), 50 Generus (`p50 4ms / p95 5ms`), 100 Generus (`p50 6ms / p95 8ms`), `0` duplikat, `0` salah identitas, `0` kartu tidak dikenal lolos.

---

## 4. Checklist Pengujian Fisik & Langkah Lanjutan

1. **Uji Dengar & Presensi RFID V7 di HP Android Chrome:** Hard refresh `https://ppgmagtim-354.vercel.app`, login Superadmin → klik tombol `Audio` → pilih voice `id-ID` terbaik → uji `Uji Laki-Laki` / `Uji Perempuan` dan tambahkan kamus pelafalan bila ada nama tertentu yang kurang pas. Lalu tap kartu fisik berurutan untuk memantau banner, antrean suara, dan telemetri `Server p50/p95`.
2. **Konfirmasi Jenis Kartu (`49ADA5C3`) & GoPay:** Pastikan apakah GoPay masih menyela saat mode `Scan NFC` aktif (e-Money/ISO-DEP vs NTAG/MIFARE polos). Jika kartu payment tetap memicu intent sistem Android, pertimbangkan kartu NTAG/MIFARE, USB reader, atau evaluasi Android native (Capacitor `enableReaderMode`).
3. **Uji Silang USB Reader (13,56 MHz & 125 kHz):** Pastikan urutan byte (*endianness*) UID 13,56 MHz identik antara Chrome Android Web NFC dan USB reader.
4. **Opsional Gateway ESP32:** Bila memakai pembaca jaringan `/api/rfid-scan`, tambahkan `RFID_SECRET_TOKEN` pada Environment Variables Vercel.
5. **Evaluasi Lanjutan Face Recognition (jika diperlukan):** Jika di lapangan masih terjadi kemiripan dekat antar wajah anak-anak pada model `dlib 128-D`, jadwalkan benchmark **InsightFace/ArcFace (512-D ONNX)**.
