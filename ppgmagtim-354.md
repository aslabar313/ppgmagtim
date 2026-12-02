# ppgmagtim-354 - Panduan & Catatan Progress Utama

Dokumentasi status aktual, arsitektur, dan checkpoint pengembangan aplikasi **PPG MAGETAN TIMUR CENTER (`ppgmagtim-354`)**.

## Ringkasan Aplikasi & Tech Stack

- **Frontend**: React 19, Vite 7, TanStack Router & TanStack Start (`@tanstack/react-start@1.168.61`), TanStack Query, Tailwind CSS v4, Radix UI, Recharts
- **Face Recognition Client Engine**: `@vladmandic/face-api` dengan model bobot di `public/models/` (`tiny_face_detector`, `ssd_mobilenetv1`, `face_landmark_68`, `face_landmark_68_tiny`, `face_recognition_model`)
- **Backend / API Routes**: TanStack Start server routes (`src/routes/api/auth-session.ts`, `jamaah-sync.ts`, `presensi-sync.ts`, `face-sync.ts`, `monev-sync.ts`, `festival-sync.ts`, `rfid-scan.ts`)
- **Database / Storage**: Supabase (`@supabase/supabase-js`) dengan fallback cache lokal (`localStorage`) + sinkronisasi non-destruktif (`mergeRemoteJamaahStore`, `mergeRemotePresensiStore`)
- **Deployment**: Vercel (`aslabar/ppgmagtim-354`, Nitro `preset: "vercel"`), terhubung ke repository GitHub `aslabar313/ppgmagtim` branch `main`

## Struktur Utama Project

- `src/routes/`: Entry route (`index.tsx`, `__root.tsx`) dan server API routes (`src/routes/api/`).
- `src/components/`: UI panel utama (`AdminPanel.tsx`, `PortalPublic.tsx`, `QuickAccessMenu.tsx`, `SiswaPanel.tsx`, `PresensiPanel.tsx`, dll.) serta modul `Jamaah/`, `Presensi/`, `Monev/`, `FestivalGenerus/`, `FaceAttendance/`.
- `src/lib/`: Service domain (`jamaah/`, `presensi/`, `monev/`, `festival/`, `faceRecognitionEngine.ts`, `faceStorage.ts`, `quickAccess.ts`, `serverAuth.ts`, `mockData.ts`).
- `supabase/migrations/`: Skema migrasi SQL (`20261129_jamaah_database_system.sql`, `20261130_jamaah_bulk_import_system.sql`, `20261201_presensi_unified_system.sql`, `20261202_face_attendance_v2_integration.sql`, `20261203_kegiatan_katalog_permohonan_security.sql`, `20261204_jamaah_import_perf_and_rls.sql`).
- `docs/`: Catatan arsitektur dan script rollback SQL (`jamaah_database_rollback.sql`, `jamaah_bulk_import_rollback.sql`, `jamaah_import_perf_rollback.sql`, `presensi/presensi_unified_rollback.sql`, `presensi/face_v2_rollback.sql`).
- `tests/`: Pengujian unit & integrasi (`quick-access.test.ts`, `jamaah-system.test.ts`, `jamaah-bulk-import.test.ts`, `generus-import-optimization.test.ts`, `presensi-system.test.ts`, `face-attendance-v2.test.ts`, `monev.test.ts`, `festival-generus.test.ts`, `kegiatan-reform-e2e.test.ts`).

## Checkpoint Progress (2 Desember 2026 — Optimasi Fitur Tambah Data Generus, Modal Apresiasi DB-Confirmed, Deploy Vercel & Investigasi 950+ Record)

- **Optimasi Ekstraksi, Validasi & Eksekusi Impor Massal (`importFileExtractor.ts`, `dataQualityEngine.ts`, `importValidationEngine.ts`, `importService.ts`)**:
  - Substring CSV parser, pra-komputasi indeks kolom XLSX, pengecekan magic-byte `.xlsx`, serta single-row `Int32Array` Levenshtein DP.
  - Indeks validasi `ValidationIndexContext` & `IntraFileIndex` dengan histogram 36-slot L1 pruning + token buckets untuk deteksi duplikat cepat serta pemisahan `updateExistingCount`.
  - `executeJamaahBulkImport` direfaktor ke single-pass store persistence (1x `saveJamaahStore` di akhir batch, bukan per baris). Benchmark 500 baris (vs 300 record eksisting) turun dari `64.238,68 ms` → `590,39 ms` (**108,8x lebih cepat**).
- **Sinkronisasi Supabase Terchunk, Idempotensi & Audit Log (`jamaah-sync.ts`, `actorClient.ts`)**:
  - Parallel read wilayah + paginasi `.range(1000)` pada `generus` (`fetchAllGenerusFromSupabase`), chunked upsert 100 baris/batch (konkurensi maks 2, transient-only retry, isolasi kegagalan 10 baris), eliminasi double-upsert (`skipRelationalMirror`), rollback lokal jika create manual gagal di Supabase, serta pencatatan otomatis ke `jamaah_mutation_history` dan `audit_logs`.
- **Alur Impor 6 Tahap & Notifikasi Apresiasi (`BulkImportModal.tsx`, `GenerusAppreciationModal.tsx`, `SiswaPanel.tsx`, `styles.css`)**:
  - Wizard impor diperbarui ke 6 tahap dengan client chunking (`100` baris/chunk), `<progress>` bar progres nyata, dan resume-on-disconnect.
  - Modal apresiasi native `<dialog>` (`GenerusAppreciationModal`) hanya muncul setelah DB mengonfirmasi penyimpanan (`persistedToSupabase === true`), menampilkan angka aktual ditambahkan/diperbarui/gagal, dukungan hasil parsial, dan tombol *Lihat Data Generus* yang langsung menyorot baris terkait (Registrasi Wajah di `SiswaPanel.tsx` tetap utuh).
- **Migrasi Database, Verifikasi & Deployment Produksi**:
  - Migrasi `supabase/migrations/20261204_jamaah_import_perf_and_rls.sql` (index performa & hardening RLS Kelompok/Desa/Daerah/Superadmin) telah dieksekusi di Supabase live (rollback tersedia di `docs/jamaah_import_perf_rollback.sql`).
  - Verifikasi akhir setelah edit: `28/28` test lulus (`generus-import-optimization`, `jamaah-bulk-import`, `jamaah-system`, `face-attendance-v2`), `tsc --noEmit` (0 error), `vite build` (exit 0).
  - Ter-deploy ke domain utama Vercel **https://ppgmagtim-354.vercel.app** (`dpl_98LXxFFxUvLMfMF2q1A1iSVkXDoD`, `READY`, `HTTP 200`).
- **Hasil Investigasi Masalah Lambat & Blank Pasca ~947 Record (Belum Diubah — Menunggu Persetujuan)**:
  - Teridentifikasi penyebab utama dari data live Supabase (947 record): `jamaah_state_store` (`jamaah_main_state`) membengkak ke **6,88 MB** (5,36 MB berasal dari 1 arsip laporan `RPT-20261202-0001` dengan `fileBase64Content` + `dataSnapshot`) yang diunduh berulang 3–4x oleh `/api/jamaah-sync`, `/api/presensi-sync`, & `/api/face-sync` untuk semua role, ditambah `runDataQualityScan` $O(N^2)$ sinkron di `DatabaseHubContainer.tsx` (freeze 3–11 detik), render DOM tabel tanpa paginasi (hingga 15.747 DOM node), tekanan kuota `localStorage` (~5,16 MB UTF-16), serta tidak adanya `ErrorBoundary` per-panel.

## Checkpoint Progress (2 Desember 2026 — Reformasi Kewenangan Kegiatan, Katalog Berjenjang, Security Auth/RBAC, Scan Wajah & Audit Laporan)

- **Reformasi Kewenangan & Aktivasi Kegiatan Rutin (`presensiService.ts`, `EventAndActivityManager.tsx`, `KegiatanPanel.tsx`)**:
  - Prinsip *Decentralized Operation, Centralized Control*: Admin Kelompok, Admin Desa, dan Admin Daerah dapat langsung membuat serta mengaktifkan kegiatan rutin sesuai wilayahnya (`DRAFT` → `READY` → `ACTIVE` → `COMPLETED`/`CANCELLED`) tanpa menunggu persetujuan Superadmin.
  - Kegiatan khusus/lintas izin (`requiresSpecialApproval = true`) tertahan di `DRAFT` dan masuk ke antrean permohonan Superadmin.
- **Master Katalog Kegiatan Berdasarkan Tingkat Organisasi (`types.ts`, `presensiService.ts`, `EventAndActivityManager.tsx`)**:
  - Tersedia 24 item katalog resmi terpisah menurut tingkat: **Kelompok (10 item)**, **Desa (7 item)**, dan **Daerah (7 item unik)** (Pengajian Ibu-Ibu Daerah tergabung tunggal).
  - Dropdown form terkunci ke tingkat organisasi role, auto-fill wilayah/kelompok, Superadmin dapat CRUD master katalog, blokir hapus katalog yang sudah digunakan (`deleteActivityType`), serta menjaga nama historis via `catalogSnapshotNama`.
- **Permission Security, Server Auth & Isolasi Wilayah (`serverAuth.ts`, `auth-session.ts`, `rbac.ts`, `api/*.ts`)**:
  - Login `PortalPublic.tsx` tetap mudah bagi Admin Kelompok sambil menerbitkan signed `HttpOnly` cookie `ppg_session` (HMAC-SHA256). Seluruh API route memverifikasi `resolveAuthenticatedRequestUser` (`401` jika tanpa sesi) serta menolak manipulasi lintas-tingkat/lintas-wilayah (`403`).
  - Menghapus hardcoded `service_role` JWT fallback di `monev-sync.ts`, memperbaiki key hidrasi `serverSupabaseHydrator.ts` (`"jamaah_main_state"`), validasi regex `deviceId` + `timingSafeEqual` di `rfid-scan.ts`, menutup kebocoran fallthrough tab Festival di `quickAccess.ts`, dan mengunci `sim_tpq_active_scope` di `AdminPanel.tsx`.
- **Dashboard Superadmin, Presensi Wajah & Sinkronisasi (`SuperadminMonitoringDashboard.tsx`, `FaceAttendancePrivacyPanel.tsx`, `ManualAttendanceView.tsx`, `RfidTerminalAndCardsView.tsx`, `presensiClient.ts`, `faceStorage.ts`)**:
  - Tab baru `Monitoring & Permohonan` bagi Superadmin untuk memantau kegiatan seluruh wilayah & meninjau permohonan (*Lihat Detail*, *Setujui*, *Tolak dengan Catatan*).
  - `faceRecognitionGlobalApproved` default `true` untuk kegiatan rutin, standarisasi jam ke `Asia/Jakarta`, pembatasan kamera sebelum sesi `DRAFT`/`COMPLETED`/`CANCELLED`/role non-operasional, rollback lokal (`rollbackLocalTransaction`) bila sync server ditolak, dan pembersihan cache biometrik saat logout (`index.tsx`).
- **Audit & Peningkatan Seluruh Modul Laporan, PDF & Excel (`reportExporter.ts`, `reportingEngine.ts`, panel laporan)**:
  - Penyelarasan denominator multi-event pada `filterDashboardTransactions`, penggantian data mock/hardcoded pada `AdminPanel.tsx`, `AnalitikPanel.tsx`, `JurnalStats.tsx`, dan `KeuanganPanel.tsx`, serta perbaikan validasi tanda tangan `JurnalForm.tsx`.
  - Penggantian tombol ekspor palsu (`toast.success`) & `.csv` berlabel Excel menjadi generator **PDF (`jsPDF` + `autoTable`)** dan **Excel (`.xlsx`)** dengan `!cols`, `!autofilter`, dan struktur **A–G**.
- **Migrasi Supabase, Testing & Production Deployment**:
  - Migrasi SQL `supabase/migrations/20261203_kegiatan_katalog_permohonan_security.sql` sukses dijalankan di Supabase live `bpzlklbgwvssdkebyahb` (`24` katalog aktif, kolom `kegiatan` diperluas, `kegiatan_permohonan` & proteksi `anon` `HTTP 401` terverifikasi).
  - Deploy produksi ke **https://ppgmagtim-354.vercel.app** (commit `afe20dd`) aktif dan terverifikasi (`GET /` `200`, unauth `/api/*` `401`, login `200`, katalog terautentikasi `200`, eskalasi lintas-tier `403`).
  - Verifikasi terakhir: `tsc --noEmit` (`0` error), ESLint kode inti (`0` error), `vite build` (`0`), dan **65/66** unit/E2E test lulus (`7/8` suite 100%, termasuk `6/6` di `tests/kegiatan-reform-e2e.test.ts`; 1 kegagalan *pre-existing* di `tests/festival-generus.test.ts`).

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

1. Implementasikan perbaikan hasil investigasi ~950+ record (setelah disetujui): pisahkan blob arsip besar dari `jamaah_state_store`, hentikan unduhan ganda 6,88 MB di `serverSupabaseHydrator.ts` & client, optimalkan `runDataQualityScan` ($O(N^2)$ → terindeks/pruned), tambahkan paginasi tabel (`SiswaPanel.tsx` & `AdministrasiLaporanPanel.tsx`), serta guard `ErrorBoundary` per-panel + normalisasi default array di `getJamaahStore()`, lalu re-deploy ke Vercel.
2. (Opsional) Rapikan layout `exportReportToPdf` (`reportingEngine.ts`) dengan `columnStyles` agar tabel 15 kolom tidak terpotong di tengah kata.
3. Lakukan uji coba kamera fisik langsung di browser pada **https://ppgmagtim-354.vercel.app** (registrasi wajah pada *Tambah/Edit Data Generus*, aktivasi izin Scan Wajah di *Jadwal Kegiatan*, pemindaian + *liveness* di *Presensi Scan Wajah*, serta cek hasil di *Rekap & Export PDF/Excel*).
4. Jika menghubungkan perangkat RFID hardware/ESP32 ke `/api/rfid-scan`, salin nilai `RFID_SECRET_TOKEN` dari Vercel Project Settings → Environment Variables (`aslabar/ppgmagtim-354`).
