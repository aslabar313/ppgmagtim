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
- `supabase/migrations/`: Skema migrasi SQL (`20261129_jamaah_database_system.sql`, `20261130_jamaah_bulk_import_system.sql`, `20261201_presensi_unified_system.sql`, `20261202_face_attendance_v2_integration.sql`, `20261203_kegiatan_katalog_permohonan_security.sql`, `20261204_jamaah_import_perf_and_rls.sql`, `20261216_biometric_lifecycle_and_nis_sequence.sql`).
- `docs/`: Catatan arsitektur dan script rollback SQL (`jamaah_database_rollback.sql`, `jamaah_bulk_import_rollback.sql`, `jamaah_import_perf_rollback.sql`, `presensi/presensi_unified_rollback.sql`, `presensi/face_v2_rollback.sql`, `biometric_nis_rollback.sql`).
- `tests/`: Pengujian unit & integrasi (`quick-access.test.ts`, `jamaah-system.test.ts`, `jamaah-bulk-import.test.ts`, `generus-import-optimization.test.ts`, `presensi-system.test.ts`, `face-attendance-v2.test.ts`, `face-detection-and-wizard-e2e.test.ts`, `biometric-lifecycle-nis-e2e.test.ts`, `monev.test.ts`, `festival-generus.test.ts`, `kegiatan-reform-e2e.test.ts`).

## Checkpoint Progress (15 Desember 2026 — Total Repair Biometric Identity, Face Enrollment, Data Deletion & NIS Management — Commit `30e4342`, `968ce0e`)

- **Audit & Isolasi Kepemilikan Biometrik (`face-sync.ts`, `faceStorage.ts`, `FaceAttendanceKiosk.tsx`)**:
  - Memperketat filter `isAllowedGenerus` dan pengecekan duplikat server agar template yatim (*orphan* seperti `g-1`) dan biodata yang sudah di-soft-delete atau merged (`isDeleted` / `isMerged`) tidak pernah masuk ke kandidat pencocokan aktif untuk role mana pun, tanpa menautkan data orphan ke orang lain ataupun menghapus template valid eksisting (mis. Silvia).
  - Menambahkan metadata read-only `unverifiedOrphans` & `auditSummary` (`activeTemplateCount`, `inactiveTemplateCount`, `orphanCount`) yang ditampilkan pada modal **Diagnostik AI** tanpa mengekspos vektor mentah.
- **Pembersihan Biometrik Saat Hapus & Pemulihan Biodata (`jamaah-sync.ts`, `jamaahService.ts`, `actorClient.ts`, `SiswaPanel.tsx`)**:
  - `DELETE_JAMAAH` kini menonaktifkan `face_templates`, `face_enrollments`, dan `face_profiles` terkait di Supabase (atau menghapus/revoke pada hard delete) serta memanggil `invalidateServerHydrationCache()` tanpa menghapus riwayat `presensi`; di sisi klien, `purgeLocalBiometricsForGenerus()` langsung membersihkan RAM `Float32Array`, IndexedDB, profil, enrollment, dan cache sinkronisasi.
  - Menambahkan `RESTORE` pada `MutationType`, `restoreJamaahRecord()`, endpoint `GET ?action=DELETED_ARCHIVE` & `POST RESTORE_JAMAAH`, serta modal **Arsip Terhapus / Pulihkan** di `SiswaPanel.tsx` yang mempertahankan `id` internal & `nisInternal` asli serta hanya mengaktifkan kembali biometrik bila persetujuan masih `ACTIVE` dan dikonfirmasi admin.
- **Deteksi Wajah Ganda 4 Status & Presisi Enrollment (`faceRecognitionEngine.ts`, `GenerusFaceRegistrationSection.tsx`, `face-sync.ts`)**:
  - Mengimplementasikan `classifyDuplicateFaceCheck` dengan 4 status eksplisit (`SAME_OWNER`, `POSSIBLE_OTHER_OWNER`, `UNREGISTERED`, `INCONCLUSIVE`), menghentikan pendaftaran sementara dengan pemeriksaan admin berwenang (termasuk opsi konfirmasi manual teraudit untuk kemiripan borderline yang bukan *high-confidence*), dan memisahkan label **Pemilik Wajah (Generus)** vs **Pemberi Persetujuan**.
  - Menambahkan `ensureFullLandmarkModelLoaded()` (`/models/face_landmark_68_model*`) saat pengambilan 3 sampel pendaftaran, normalisasi vektor L2, serta verifikasi *read-back* di `ENROLL_FACE` sebelum mengonfirmasi `readBackVerified: true`.
- **Generator NIS Internal Monotonik (`jamaahService.ts`, `jamaah-sync.ts`, `SiswaPanel.tsx`, `20261216_biometric_lifecycle_and_nis_sequence.sql`)**:
  - Mengganti pola `length + 1` dengan `generateNextUniqueNis()` + `reservedNisRegistry` di klien/memori dan `allocateNextUniqueNisOnServer` (memanggil RPC `next_generus_nis(p_year)` dengan fallback pemindaian penuh tabel `public.generus` + retry transaksi bila `23505`).
  - Menambahkan migrasi aditif [20261216_biometric_lifecycle_and_nis_sequence.sql](supabase/migrations/20261216_biometric_lifecycle_and_nis_sequence.sql) (`generus_nis_seq`, `next_generus_nis(p_year)`, trigger `trg_generus_biometric_soft_delete`, view `v_active_biometric_templates`, dan `'RESTORE'` pada `jamaah_mutation_history`) beserta rollback [biometric_nis_rollback.sql](docs/biometric_nis_rollback.sql).
- **Verifikasi & Status Produksi**:
  - Setelah edit terakhir (`968ce0e`): `tsc --noEmit` (`0` error), ESLint (`0` error), `vite build` / Nitro Vercel (exit `0`), dan **42/42** test lulus (`biometric-lifecycle-nis-e2e` `6/6`, `face-detection-and-wizard-e2e` `5/5`, `face-attendance-v2` `6/6`, `face-recognition-prioritas2` `4/4`, `jamaah-system` `10/10`, `activity-schedule-master-e2e` `4/4`, `presensi-system` `7/7`). Endpoint produksi `https://ppgmagtim-354.vercel.app/` (`200`), `/models/face_landmark_68_model-weights_manifest.json` (`200`), proteksi unauth `/api/face-sync` & `/api/jamaah-sync?action=NEXT_NIS` (`401`), serta chunk `SiswaPanel-Cda0NOCc.js` (`200`) terverifikasi.
  - **Tindak Lanjut Operator**: jalankan [20261216_biometric_lifecycle_and_nis_sequence.sql](supabase/migrations/20261216_biometric_lifecycle_and_nis_sequence.sql) di **Supabase SQL Editor**, lalu lakukan uji kamera perangkat nyata (wajah fisik El Tasha/Silvia/Generus baru) di **https://ppgmagtim-354.vercel.app**.

## Checkpoint Progress (14–15 Desember 2026 — Kiosk AI Presensi Wajah, Master Kegiatan Terjadwal, Diagnostik 13 Indikator & Wizard 3-Langkah Generus)

- **Arsitektur Multi-Admin & Kiosk Layar Penuh (`presensiRelational.ts`, `FaceAttendanceKiosk.tsx`, `voiceQueue.ts`, `faceTemplateCache.ts`, `public/sw.js`)**:
  - Query presensi & sinkronisasi relasional langsung pada tabel `public.presensi` terfilter kelompok/kegiatan (`409` pada `23505`), cache template 128-D `Float32Array` via IndexedDB (`faceTemplateCache.ts`), pengecekan duplikasi 1:N, TTS nama Generus (`pronunciationAlias` & audio queue), kontrol Kiosk layar penuh (Wake Lock, switch kamera, zoom manual, Jeda/Lanjut/Akhiri sesi, Realtime sync, daftar hadir real-time), serta PWA Service Worker cache `v3` (`ppgmagtim-models-v3` & `ppgmagtim-assets-v3`).
- **Sistem Pengaturan Kegiatan & Jadwal Sebelum Kamera (`ActivityScheduleSetupView.tsx`, `MasterActivityManager.tsx`, `presensiService.ts`) — Commit `748425d`**:
  - Alur wajib pilih kegiatan sesuai role + tanggal (`DD-MM-YYYY`, default hari ini Asia/Jakarta) + jam mulai/selesai 24 jam + halaman konfirmasi sebelum kamera Kiosk aktif dan membuat `ID sesi` unik.
  - Pengelolaan *Master Kegiatan* (`Pengajian Asrama Bukhori` & kegiatan tambahan per cakupan Kelompok/Desa/Daerah) terkunci eksklusif untuk `superadminaldi` di backend & database, dengan soft-delete untuk menjaga riwayat presensi lama.
- **Perbaikan Akar Masalah Deteksi Wajah, Diagnostik 13 Indikator & Hardening SW (`faceRecognitionEngine.ts`, `FaceAttendanceKiosk.tsx`, `GenerusFaceRegistrationSection.tsx`, `FaceAttendanceScanner.tsx`, `public/sw.js`, `__root.tsx`) — Commit `72f9396`, `5b55872`**:
  - Menghapus `display: none` (`hidden`) pada `<video>` & overlay canvas (diganti `absolute inset-0 opacity-0/100` agar WebKit iOS Safari tidak macet saat inisialisasi frame), throttling fallback `SsdMobilenetv1` (`>= 1000 ms` agar CPU smartphone tidak jenuh), pemisahan status 9 tahap deteksi/landmark/liveness/matching, serta validasi respons cache `200` non-kosong & pembersihan cache `v1`/`v2` pada Service Worker.
  - Panel **Diagnostik AI (13 Komponen)** khusus admin berwenang (`SUPERADMIN` / `canManageFaceConfig`): *Camera Permission, Camera Stream, Video Ready, Video Resolution, AI Library, AI Model, Detection Loop, Face Detection, Facial Landmark, Liveness, Face Embedding, Face Matching, Database*, lengkap dengan durasi pemuatan model (`ms`), waktu proses frame (`ms`), dan log error teknis.
- **Redesain Form Tambah & Edit Generus menjadi Wizard 3-Langkah Zero-Scroll (`SiswaPanel.tsx`) — Commit `5b55872`**:
  - Formulir dipisah menjadi **`01. IDENTITAS`** → **`02. KELUARGA & WILAYAH`** → **`03. PENDAFTARAN WAJAH`** dengan tombol `NEXT` & `BACK` di tiap tahap, `LEWATI SEMENTARA`, penyimpanan state antar langkah, dan perlindungan template wajah eksisting pada mode Edit (`~939` data Generus tetap utuh).
- **Audit & Perbaikan Modal Diagnostik AI (`faceRecognitionEngine.ts`, `faceStorage.ts`, `FaceAttendance/types.ts`, `FaceAttendanceKiosk.tsx`) — Commit `6a07966`, `ff1b0ab`**:
  - Mengubah panel Diagnostik AI dari kotak *inline* bawah kamera menjadi **Modal Dialog** (`<Dialog>` dengan `data-testid="btn-diagnostik-ai"` dan tombol `Muat Ulang Data Wajah DB`) yang langsung terbuka di tengah layar tanpa perlu scroll, dapat diakses operator Kiosk (`canOperateAttendance`), serta menampilkan **13 tahap pemeriksaan** dengan badge **`BERHASIL`**, **`GAGAL`**, **`PERLU DIPERIKSA`**.
  - Menambahkan telemetri *read-only* `inspectMatchDiagnosticFloat32` (tanpa mengubah algoritma/threshold `58%` atau membocorkan vektor mentah) untuk menampilkan skor kemiripan kandidat tertinggi vs ambang batas, kecocokan versi model, jumlah template DB vs sasaran kegiatan, deteksi template *orphan* (`g-1`), serta alasan penolakan identitas; sekaligus memperbaiki auto-resume sesi `PAUSED -> ACTIVE` saat menekan `MULAI PRESENSI`.
- **Verifikasi Produksi (`https://ppgmagtim-354.vercel.app`)**:
  - Seluruh 8 suite E2E/unit utama (`face-detection-and-wizard-e2e` `5/5` pada `ff1b0ab`, plus `face-attendance-v2` `6/6`, `face-recognition-prioritas2` `4/4`, `activity-schedule-master-e2e` `4/4`, `kiosk-and-load-30-admins` `4/4`, `presensi-relational-concurrency` `3/3`, `presensi-system` `7/7`, `jamaah-system` `10/10`) & `tsc --noEmit` (`0` error) lulus.
  - Uji Chrome CDP langsung pada domain produksi `5b55872` & `ff1b0ab` (viewport `390×844`): Tambah Step 1 (`531/531 px`), Tambah Step 2 (`576/576 px`), Edit Step 1 (`493/493 px`) tampil tanpa scroll berlebih; pada Kiosk (`Sedang Berlangsung`), potret wajah terdeteksi (`Detected tiny • 85 ms`, `Landmark: Success 68 titik`, `Kamera: 128-D`, `AI Model: face-api-facenet-128d-v2`), modal Diagnostik AI langsung muncul (`openedVisibleModal: true`, `scrollYUnchanged: true`) menampilkan status `BERHASIL`/`GAGAL`/`PERLU DIPERIKSA`, skor `36% vs >= 58%`, dan catatan 1 template sasaran (`58` Generus) + 1 template luar sasaran/`orphan`, dengan `0` error konsol.

## Checkpoint Progress (5 Desember 2026 — Submodul Ruang Belajar Mubaligh di bawah Kemubalighan PPG Magtim)

- **Integrasi Submodul & Open Access (`KemubalighanContainer.tsx`, `PortalPublic.tsx`, `RuangBelajarContainer.tsx`)**:
  - Menambahkan tab **`Ruang Belajar Mubaligh`** (`ruang_belajar`) pada `src/components/Kemubalighan/KemubalighanContainer.tsx` tanpa mengganggu MONEV Kemubalighan, Database Mubaligh, maupun modul lainnya.
  - Menyediakan akses terbuka tanpa login (`#ruang-belajar`) pada `src/components/PortalPublic.tsx` untuk seluruh materi `Published`, cerita anak, permainan edukatif, kuis publik, dan simulasi usaha, serta mekanisme klaim progres anonim saat pengguna memilih login (`claimAnonymousProgressInStore`).
- **6 Pilar Pembelajaran & Fitur Pendukung (`src/components/Kemubalighan/RuangBelajar/`, `src/lib/ruangBelajar/`)**:
  - **Dashboard & CMS Kurasi (`RuangBelajarDashboard.tsx`, `RuangBelajarCmsView.tsx`, `ruangBelajarService.ts`)**: Alur kurasi `Draft → Review → Approved → Published → Archived`, pencatatan versi immutable (`contentVersions`), penugasan Editor/Reviewer oleh Admin Daerah/Superadmin, serta validasi wajib referensi Al-Qur'an/Hadis untuk konten keagamaan.
  - **Akademi BCM (`AkademiBcmView.tsx`, `seedBcmAndIslam.ts`)**: Aktivitas Bermain interaktif, perpustakaan Cerita (Mode Anak, ilustrasi tematik, narasi Web Speech API via `src/lib/speech.ts`, panduan MT/MS, kuis pemahaman), dan Menyanyi (lirik berizin, panduan gerakan, tanpa tombol play audio palsu bila berkas audio belum tersedia).
  - **Akademi Ilmu Islami (`AkademiIlmuIslamiView.tsx`)**: 14 topik kurikuler terstruktur beserta panel sumber terverifikasi dan tautan kuis.
  - **Islamic Learning Games (`IslamicLearningGamesView.tsx`, `gamesEngine.ts`)**: 10 jenis permainan & 4 mode permainan dengan pengacakan soal/opsi, timer hitung mundur, proteksi anti double-submit, penilaian backend yang memprioritaskan akurasi di atas kecepatan, dan papan peringkat terverifikasi.
  - **Upgrade Skill (`UpgradeSkillView.tsx`, `seedSkillWirausahaGames.ts`)**: 7 kategori kompetensi (termasuk *Psikologi Perkembangan & Pembinaan Generus* dengan batas tegas kewenangan non-diagnostik) beserta latihan praktik & pengumpulan tugas ke mentor.
  - **Akademi Wirausaha & Business Simulation Game (`AkademiWirausahaView.tsx`, `businessSimEngine.ts`)**: Kurikulum 7 level dan simulasi usaha (5 jenis usaha, 6 skenario pasar, grafik Recharts, evaluasi BEP/risiko/strategi) yang terisolasi penuh (`isPracticeOnly: true`) dari Kas PPG.
  - **Progress, Sertifikasi, Lesson Plan & Tantangan (`ProgressSertifikasiView.tsx`, `LessonPlanGeneratorView.tsx`, `lessonPlanEngine.ts`)**: Kenaikan level multi-kriteria (`Pemula` → `Mentor/Pelatih`), penerbitan *Sertifikat Penyelesaian Pembelajaran Internal PPG Magtim*, generator Lesson Plan MT/MS (rancangan AI berstatus `Draft`), dan tantangan mingguan.
- **Database, API Route, Verifikasi & Commit (`20261212_ruang_belajar_mubaligh.sql`, `ruang-belajar-sync.ts`, `ruang-belajar-mubaligh.test.ts`)**:
  - Migrasi SQL `supabase/migrations/20261212_ruang_belajar_mubaligh.sql` (24 tabel `learning_*`, RLS ketat `anon` read-only untuk konten `Published`, serta bucket `ruang-belajar-media` & `ruang-belajar-submissions`) telah dibuat dan dijalankan sukses di Supabase oleh pemilik project.
  - Server route `/api/ruang-belajar-sync` (`src/routes/api/ruang-belajar-sync.ts`) terdaftar pada `src/routeTree.gen.ts` dengan rate limiter publik dan proteksi `401`/`403`/`409`.
  - Verifikasi lokal pasca-edit terakhir: `18/18` test lulus (`tests/ruang-belajar-mubaligh.test.ts` `6/6`, `tests/kemubalighan-module.test.ts` `6/6`, `tests/quick-access.test.ts` `6/6`), `tsc --noEmit` (`0` error), ESLint file Ruang Belajar (`0` error), dan `vite build` (exit `0`, output `.vercel/output/nitro.json`).
  - Ter-commit & ter-push ke `origin/main` pada commit `f9496b4` dan `840046c`.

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

1. Lakukan pengujian nyata kamera & audio presensi wajah pada perangkat HP fisik **Android Chrome** dan **iPhone iOS Safari** terhadap `https://ppgmagtim-354.vercel.app` (hard-refresh/buka ulang PWA sekali agar Service Worker `v3` langsung aktif menggantikan `v1`).
2. Verifikasi hasil deployment terbaru pada domain **https://ppgmagtim-354.vercel.app** untuk memastikan bagian `#ruang-belajar` (Open Access) dan tab **KEMUBALIGHAN → Ruang Belajar Mubaligh** berjalan normal di produksi.
2. (Lanjutan Ruang Belajar Mubaligh): Perluas sinkronisasi tulis per-tabel ke Supabase pada `src/routes/api/ruang-belajar-sync.ts` untuk mutasi CRUD CMS, progres belajar, tugas praktik, penilaian mentor, sertifikat, dan lesson plan, serta tambahkan upload berkas ke bucket privat `ruang-belajar-submissions` agar data lintas perangkat tersinkron penuh di cloud.
3. Implementasikan perbaikan hasil investigasi ~950+ record (setelah disetujui): pisahkan blob arsip besar dari `jamaah_state_store`, hentikan unduhan ganda 6,88 MB di `serverSupabaseHydrator.ts` & client, optimalkan `runDataQualityScan` ($O(N^2)$ → terindeks/pruned), tambahkan paginasi tabel (`SiswaPanel.tsx` & `AdministrasiLaporanPanel.tsx`), serta guard `ErrorBoundary` per-panel + normalisasi default array di `getJamaahStore()`, lalu re-deploy ke Vercel.
4. (Opsional) Rapikan layout `exportReportToPdf` (`reportingEngine.ts`) dengan `columnStyles` agar tabel 15 kolom tidak terpotong di tengah kata.
5. Lakukan uji coba kamera fisik langsung di browser pada **https://ppgmagtim-354.vercel.app** (registrasi wajah pada *Tambah/Edit Data Generus*, aktivasi izin Scan Wajah di *Jadwal Kegiatan*, pemindaian + *liveness* di *Presensi Scan Wajah*, serta cek hasil di *Rekap & Export PDF/Excel*).
6. Jika menghubungkan perangkat RFID hardware/ESP32 ke `/api/rfid-scan`, salin nilai `RFID_SECRET_TOKEN` dari Vercel Project Settings → Environment Variables (`aslabar/ppgmagtim-354`).
