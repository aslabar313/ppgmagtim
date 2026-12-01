# ppgmagtim-354 - Panduan & Catatan Progress Utama

Dokumentasi status aktual, arsitektur, dan checkpoint pengembangan aplikasi **PPG MAGETAN TIMUR CENTER (`ppgmagtim-354`)**.

## Ringkasan Aplikasi & Tech Stack

- **Frontend**: React 19, Vite 7, TanStack Router & TanStack Start (`@tanstack/react-start@1.168.61`), TanStack Query, Tailwind CSS v4, Radix UI, Recharts
- **Backend / API Routes**: TanStack Start server routes (`src/routes/api/jamaah-sync.ts`, `presensi-sync.ts`, `monev-sync.ts`, `festival-sync.ts`, `rfid-scan.ts`)
- **Database / Storage**: Supabase (`@supabase/supabase-js`) dengan fallback cache lokal (`localStorage`) + sinkronisasi non-destruktif (`mergeRemoteJamaahStore`, `mergeRemotePresensiStore`)
- **Deployment**: Vercel (`aslabar/ppgmagtim-354`, Nitro `preset: "vercel"`), terhubung ke repository GitHub `aslabar313/ppgmagtim` branch `main`

## Struktur Utama Project

- `src/routes/`: Entry route (`index.tsx`, `__root.tsx`) dan server API routes (`src/routes/api/`).
- `src/components/`: UI panel utama (`AdminPanel.tsx`, `PortalPublic.tsx`, `QuickAccessMenu.tsx`, `SiswaPanel.tsx`, `PresensiPanel.tsx`, dll.) serta modul `Jamaah/`, `Presensi/`, `Monev/`, `FestivalGenerus/`, `FaceAttendance/`.
- `src/lib/`: Service domain (`jamaah/`, `presensi/`, `monev/`, `festival/`, `quickAccess.ts`, `mockData.ts`).
- `supabase/migrations/`: Skema migrasi SQL (`20261129_jamaah_database_system.sql`, `20261130_jamaah_bulk_import_system.sql`, `20261201_presensi_unified_system.sql`).
- `docs/`: Catatan arsitektur dan script rollback SQL (`jamaah_database_rollback.sql`, `jamaah_bulk_import_rollback.sql`, `presensi/presensi_unified_rollback.sql`).
- `tests/`: Pengujian unit & integrasi (`quick-access.test.ts`, `jamaah-system.test.ts`, `jamaah-bulk-import.test.ts`, `presensi-system.test.ts`, `monev.test.ts`, `festival-generus.test.ts`).

## Checkpoint Progress (1 Desember 2026)

- **Bulk Import Data Jama'ah/Generus (`BulkImportModal.tsx`)**:
  - Mendukung unggah Excel (`.xlsx`, `.xls`), `.csv`, `.pdf` (digital via `pdfjs-dist` & scan OCR via `tesseract.js`), dan gambar (`.jpg`, `.png`, `.webp`) dengan validasi keamanan file, auto-mapping kolom, deteksi duplikat, dan idempotency (`BULK_IMPORT_JAMAAH`).
  - Memanggil `fetchJamaahSnapshotFromServer()` setelah import sukses agar tabel `SiswaPanel.tsx` langsung terbarui.
- **Sistem Presensi Multi-Metode Terpadu (`feature/presensi-kehadiran` digabung ke `main`)**:
  - Input manual (`ManualAttendanceView.tsx`), terminal & manajemen kartu RFID (`RfidTerminalAndCardsView.tsx`, `/api/rfid-scan`), staging & tata kelola privasi biometrik Face Recognition (`FaceAttendancePrivacyPanel.tsx`, `facePrivacyAdapter.ts`), manajemen kegiatan (`EventAndActivityManager.tsx`), dan dashboard/ekspor PDF & Excel (`AttendanceDashboardAndReports.tsx`, `reportExporter.ts`).
  - `/api/presensi-sync` mendukung hydration `GET ?username=...`, `UPSERT_ATTENDANCE`, `SYNC_BATCH`, `SYNC_CORRECTION`, dan `SYNC_STATE` dengan verifikasi RBAC & scope wilayah server-side.
  - Kartu persentase presensi pada `AdminPanel.tsx` memakai tanggal Jakarta dinamis (`getJakartaTodayIso()`).
- **Database Supabase & Deployment Production**:
  - Seluruh **18 tabel** di Supabase (`bpzlklbgwvssdkebyahb.supabase.co`, termasuk migrasi `20261201_presensi_unified_system.sql`) telah diterapkan dan diverifikasi memblokir akses `anon` (`401 / 42501`).
  - Environment Variables Vercel Production (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_*`, `RFID_SECRET_TOKEN`) telah diselaraskan dan aktif.
  - Domain produksi utama aktif & terverifikasi: `https://ppgmagtim-354.vercel.app`.
  - Pengujian terverifikasi: `tsc --noEmit` (0 error), `eslint` modul presensi (0 error), `vite build` sukses, dan `29/29` test lulus (`presensi-system`, `jamaah-bulk-import`, `jamaah-system`, `quick-access`).

## Catatan Tindak Lanjut (Jika Melanjutkan Nanti)

1. Uji interaktif UI di browser pada `https://ppgmagtim-354.vercel.app` (login per role, input/koreksi presensi, ekspor laporan, & import PDF/CSV).
2. Jika menghubungkan perangkat RFID hardware/ESP32 ke `/api/rfid-scan`, salin nilai `RFID_SECRET_TOKEN` dari Vercel Project Settings → Environment Variables (`aslabar/ppgmagtim-354`).
3. Chart tren 7 hari pada `AdminPanel.tsx` (baris 1166–1172) masih memakai data array statis dan dapat disambungkan ke data presensi dinamis pada sesi berikutnya.
