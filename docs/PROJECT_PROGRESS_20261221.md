# Checkpoint Progress Project PPG MaGTIm — 21 Desember 2026

- **Repository:** `https://github.com/aslabar313/ppgmagtim.git` (`branch: main`)
- **Production URL:** `https://ppgmagtim-354.vercel.app`
- **Commit Kode Terbaru:** `6b02bca` (`main...origin/main` tersinkron penuh)
- **Status Build & Pengujian Terakhir:**
  - `11 / 11` test suite (**55 / 55 test lulus**)
  - `tsc --noEmit`: `0` error
  - `vite build` (Nitro Vercel, `--max-old-space-size=4096`): sukses (`3088 modules transformed`)

---

## 1. Riwayat Milestone yang Sudah Selesai & LIVE

| Commit | Ringkasan |
|---|---|
| `9a01f59` | **Master Prompt V2 & V4 (Face Recognition, Voice UX, DB Slim Sync):** Membuka blokir enrollment Fariza (`classifyDuplicateFaceCheck`), multi-sample outlier trimming, temporal consensus 2 frame, pemetaan `voice_profile` dinamis per ID kegiatan DB (`child_cheerful` / `male_adult` / `legacy_default`), ucapan syukur tepat `khaira`, form pendaftaran wajah 2-tahap zero-scroll, dan slim projection `GENERUS_OPERATIONAL_COLS` (`-70,7%` payload). |
| `a3d2e18` | **RFID/NFC Dual-Frequency (13,56 MHz & 125 kHz):** `uidNormalizer.ts`, `readerAdapters.ts` (Web NFC + `RfidTapDeduplicator`), `rfidClient.ts`, endpoint atomik `/api/rfid-cards` (RBAC + anti-leak lintas wilayah + `rfid_card_history`), dan pencabutan non-destruktif kartu anomali `card-g-1`. |
| `692d9bc` | **Master Prompt V5 (Fix `presensi_device_id_fk` & Unified Reader):** Validasi defensif `resolveValidAttendanceDeviceId()`, pesan error PostgreSQL ramah admin, hook bersama `useRfidCardReader` di 4 titik UI (Form Generus, Quick Link, Modal Registrasi/Ganti Kartu, Terminal RFID), sinkronisasi `formRfidUid` → `public.rfid_cards`, `SAVE_DEVICE` ke server, `overrideCards` di `processRfidScan()`, dan telemetri diagnostik aman `rfidDiagnostics.ts`. |
| `6b02bca` | **Master Prompt V6 (High-Performance RFID, Smart Voice Queue & Dashboard Modern):** Antrean suara FIFO anti-drop (`voiceQueue.ts`) dengan indikator `Antrean Suara: N`, fast fallback Web Speech API (timeout `/api/tts` `800 ms`, backoff `503` `30 menit`), TTL cache `60s` untuk `device_id`, `generus`, dan `kegiatan`, update inkremental tanpa `SYNC_STATE` penuh setelah tiap tap, banner konfirmasi besar konsisten dengan Scan Wajah, 4 KPI unik, sub-tab `Presensi Terbaru` / `Belum Hadir` / `Scan Bermasalah` (terpisah: kartu vs sistem), serta telemetri `p50/p95/p99` (`rfidMetrics.ts`). |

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

- **TTS tanpa biaya API (`GEMINI_API_KEY` tidak ditambahkan):** Aplikasi tetap menggunakan **Web Speech API bawaan browser** (Rp 0). Backoff `503` `30 menit` memastikan tidak ada jeda `/api/tts` berulang pada scan berikutnya.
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

1. **Uji Presensi RFID V6 di HP Android Chrome:** Hard refresh `https://ppgmagtim-354.vercel.app`, tekan `Scan NFC HP`, tap kartu fisik berurutan, dan pantau banner `"ALHAMDULILLAH, PRESENSI BERHASIL"`, badge `Antrean Suara: N`, serta telemetri `Server p50/p95`.
2. **Konfirmasi Jenis Kartu (`49ADA5C3`) & GoPay:** Pastikan apakah GoPay masih menyela saat mode `Scan NFC` aktif (e-Money/ISO-DEP vs NTAG/MIFARE polos). Jika kartu payment tetap memicu intent sistem Android, pertimbangkan kartu NTAG/MIFARE, USB reader, atau evaluasi Android native (Capacitor `enableReaderMode`).
3. **Uji Silang USB Reader (13,56 MHz & 125 kHz):** Pastikan urutan byte (*endianness*) UID 13,56 MHz identik antara Chrome Android Web NFC dan USB reader.
4. **Opsional Gateway ESP32:** Bila memakai pembaca jaringan `/api/rfid-scan`, tambahkan `RFID_SECRET_TOKEN` pada Environment Variables Vercel.
5. **Evaluasi Lanjutan Face Recognition (jika diperlukan):** Jika di lapangan masih terjadi kemiripan dekat antar wajah anak-anak pada model `dlib 128-D`, jadwalkan benchmark **InsightFace/ArcFace (512-D ONNX)**.
