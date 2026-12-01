# ppgmagtim-354 - Panduan & Catatan Progress Utama

Dokumentasi status aktual, arsitektur, dan checkpoint pengembangan aplikasi **PPG MAGETAN TIMUR CENTER (`ppgmagtim-354`)**.

## Ringkasan Aplikasi & Tech Stack

- **Frontend**: React 19, Vite 7, TanStack Router & TanStack Start (`@tanstack/react-start@1.168.61`), TanStack Query, Tailwind CSS v4, Radix UI, Recharts
- **Face Recognition Client Engine**: `@vladmandic/face-api` dengan model bobot di `public/models/` (`tiny_face_detector`, `ssd_mobilenetv1`, `face_landmark_68`, `face_landmark_68_tiny`, `face_recognition_model`)
- **Backend / API Routes**: TanStack Start server routes (`src/routes/api/jamaah-sync.ts`, `presensi-sync.ts`, `face-sync.ts`, `monev-sync.ts`, `festival-sync.ts`, `rfid-scan.ts`)
- **Database / Storage**: Supabase (`@supabase/supabase-js`) dengan fallback cache lokal (`localStorage`) + sinkronisasi non-destruktif (`mergeRemoteJamaahStore`, `mergeRemotePresensiStore`)
- **Deployment**: Vercel (`aslabar/ppgmagtim-354`, Nitro `preset: "vercel"`), terhubung ke repository GitHub `aslabar313/ppgmagtim` branch `main`

## Struktur Utama Project

- `src/routes/`: Entry route (`index.tsx`, `__root.tsx`) dan server API routes (`src/routes/api/`).
- `src/components/`: UI panel utama (`AdminPanel.tsx`, `PortalPublic.tsx`, `QuickAccessMenu.tsx`, `SiswaPanel.tsx`, `PresensiPanel.tsx`, dll.) serta modul `Jamaah/`, `Presensi/`, `Monev/`, `FestivalGenerus/`, `FaceAttendance/`.
- `src/lib/`: Service domain (`jamaah/`, `presensi/`, `monev/`, `festival/`, `faceRecognitionEngine.ts`, `faceStorage.ts`, `quickAccess.ts`, `mockData.ts`).
- `supabase/migrations/`: Skema migrasi SQL (`20261129_jamaah_database_system.sql`, `20261130_jamaah_bulk_import_system.sql`, `20261201_presensi_unified_system.sql`, `20261202_face_attendance_v2_integration.sql`).
- `docs/`: Catatan arsitektur dan script rollback SQL (`jamaah_database_rollback.sql`, `jamaah_bulk_import_rollback.sql`, `presensi/presensi_unified_rollback.sql`, `presensi/face_v2_rollback.sql`).
- `tests/`: Pengujian unit & integrasi (`quick-access.test.ts`, `jamaah-system.test.ts`, `jamaah-bulk-import.test.ts`, `presensi-system.test.ts`, `face-attendance-v2.test.ts`, `monev.test.ts`, `festival-generus.test.ts`).

## Checkpoint Progress (1 Desember 2026 — Face Recognition V2 & Integrasi Penuh)

- **Restrukturisasi Menu Presensi & Penyatuan Alur Scan Wajah (`AdminPanel.tsx`, `PresensiPanel.tsx`, `quickAccess.ts`)**:
  - Menu mandiri `face_attendance` dan tab duplikat registrasi wajah mandiri dihapus; redirect aman `?tab=face_attendance` → `presensi` tetap terjaga (dengan proteksi RBAC `Viewer`).
  - Seluruh metode presensi (**Presensi Manual**, **Presensi RFID**, **Presensi Scan Wajah**, **Jadwal Kegiatan**, dan **Rekap, Dashboard & Laporan**) menyatu dalam `PresensiPanel.tsx` menggunakan satu identitas Generus dan satu database presensi utama.
  - Perbaikan filter `sasaranKategori` (`Muda-mudi`, `Pra Remaja`, `Usia Nikah`, `Belum Diisi`), perbaikan `selectedKelompok` untuk cakupan `DAERAH`/`DESA`, serta penambahan kontrol UI `faceRecognitionApproved` pada `EventAndActivityManager.tsx`.
  - Seluruh tanggal hero (`getJakartaTodayIso()`), KPI persentase, dan grafik tren dashboard `AdminPanel.tsx` sudah memakai data live store dinamis (tidak lagi statis/hardcoded).
- **Integrasi Registrasi Wajah ke Formulir Tambah/Edit Data Generus (`SiswaPanel.tsx`, `GenerusFaceRegistrationSection.tsx`)**:
  - Formulir disusun menjadi **Bagian 1 — Biodata Generus** dan **Bagian 2 — Daftarkan Wajah Generus** di bagian paling bawah.
  - ID Generus dibentuk/dikonfirmasi lebih dulu di Supabase (`/api/jamaah-sync`) sebelum template wajah disimpan; penyimpanan biodata tetap berhasil meskipun registrasi wajah dilewati/gagal (`non-blocking`).
  - Tanggal lahir dibuat opsional (menghapus default sintetis `"2015-05-12"` / `"2010-01-01"`) pada form `SiswaPanel.tsx`, `ageAndPeriod.ts`, maupun `BulkImportModal.tsx` (`tanggal_lahir = null` di database bila kosong).
- **Optimasi Face Recognition, Anti-False-Acceptance & Liveness Detection (`faceRecognitionEngine.ts`, `FaceAttendanceScanner.tsx`)**:
  - Penghapusan fallback kanvas sintetis (wajib descriptor neural 128-D asli).
  - Validasi kualitas frame real-time (deteksi multi-wajah, crop tepi, pose/simetri, blur Laplacian variance, pencahayaan, ukuran wajah), kalibrasi threshold (`0.58` → jarak Euclidean `0.44`), dan batas pemisahan kandidat terdekat (`minMargin = 0.04`).
  - Implementasi `evaluateLivenessSequence` berbasis kedipan (*Eye Aspect Ratio*) dan pergerakan kepala (*nose offset delta*) serta penundaan status sukses UI sampai transaksi presensi terkonfirmasi server/antrean offline.
- **Backend API Biometrik, Database Supabase V2 & Deployment Production**:
  - Server route `/api/face-sync` (`src/routes/api/face-sync.ts`) & penguatan `/api/presensi-sync` + `serverSupabaseHydrator.ts` memproses seluruh CRUD biometrik (`face_profiles`, `face_enrollments`, `face_templates`, `biometric_consents`, `face_scan_events`) dan transaksi presensi via `service_role` + validasi RBAC.
  - Migrasi SQL `20261202_face_attendance_v2_integration.sql` sudah dijalankan dan terverifikasi aktif di Supabase live (`bpzlklbgwvssdkebyahb.supabase.co`, `public.face_profiles` & kolom V2 `face_scan_events` mengembalikan `HTTP 200` via `service_role`).
  - `vercel.json` diperbarui menjadi `Permissions-Policy: camera=(self), microphone=(), geolocation=()` dan terverifikasi aktif di production Vercel (`https://ppgmagtim-354.vercel.app`, deployment `dpl_7EC9kKqTvxvBPWauh3XYQphf4Z6X`).
  - Pengujian terverifikasi setelah edit final: `tsc --noEmit` (0 error), `eslint` modul face/presensi (0 error), `35/35` unit & integration test lulus (`quick-access`, `presensi-system`, `jamaah-system`, `jamaah-bulk-import`, `face-attendance-v2`), serta live E2E API/Supabase check lulus.

## Catatan Tindak Lanjut (Jika Melanjutkan Nanti)

1. Lakukan uji coba kamera fisik langsung di browser pada **https://ppgmagtim-354.vercel.app** (registrasi wajah pada *Tambah/Edit Data Generus*, aktivasi izin Scan Wajah di *Jadwal Kegiatan*, pemindaian + *liveness* di *Presensi Scan Wajah*, serta cek hasil di *Rekap & Export PDF/Excel*).
2. Jika menghubungkan perangkat RFID hardware/ESP32 ke `/api/rfid-scan`, salin nilai `RFID_SECRET_TOKEN` dari Vercel Project Settings → Environment Variables (`aslabar/ppgmagtim-354`).
