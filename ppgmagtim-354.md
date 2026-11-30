# ppgmagtim-354 - Panduan & Catatan Progress Utama

Dokumentasi status aktual, arsitektur, dan checkpoint pengembangan aplikasi **PPG MAGETAN TIMUR CENTER (`ppgmagtim-354`)**.

## Ringkasan Aplikasi & Tech Stack

- **Frontend**: React 19, Vite 7, TanStack Router & TanStack Start (`@tanstack/react-start@1.168.61`), TanStack Query, Tailwind CSS v4, Radix UI, Recharts
- **Backend / API Routes**: TanStack Start server routes (`src/routes/api/jamaah-sync.ts`, `monev-sync.ts`, `festival-sync.ts`, `rfid-scan.ts`)
- **Database / Storage**: Supabase (`@supabase/supabase-js`) dengan fallback cache lokal (`localStorage`) + sinkronisasi non-destruktif (`mergeRemoteJamaahStore`)
- **Deployment**: Vercel (Nitro `preset: "vercel"`), terhubung ke repository GitHub `aslabar313/ppgmagtim` branch `main`

## Struktur Utama Project

- `src/routes/`: Entry route (`index.tsx`, `__root.tsx`) dan server API routes (`src/routes/api/`).
- `src/components/`: UI panel utama (`AdminPanel.tsx`, `PortalPublic.tsx`, `QuickAccessMenu.tsx`, `SiswaPanel.tsx`, dll.) serta modul `Jamaah/`, `Monev/`, `FestivalGenerus/`, `FaceAttendance/`.
- `src/lib/`: Service domain (`jamaah/`, `monev/`, `festival/`, `quickAccess.ts`, `mockData.ts`).
- `supabase/migrations/`: Skema migrasi SQL (`20261129_jamaah_database_system.sql`).
- `docs/`: Catatan arsitektur dan script rollback SQL (`jamaah_database_rollback.sql`, dll.).
- `tests/`: Pengujian unit & integrasi (`quick-access.test.ts`, `jamaah-system.test.ts`, `monev.test.ts`, `festival-generus.test.ts`).

## Checkpoint Progress (30 November 2026)

- **Navigasi Dashboard & Submenu DATABASE**:
  - Dashboard utama disederhanakan menjadi 5 pintasan *Kendali Cepat* (`Database`, `Monev PPG`, `Presensi Kehadiran`, `Pendanaan`, `Rapor Kurikulum & Kalender Kurikulum`) di `QuickAccessMenu.tsx`.
  - Menu utama `DATABASE` di sidebar & drawer `AdminPanel.tsx` menampilkan 6 submenu bersarang:
    1. `Administrasi Jama'ah`
    2. `Monitoring Jama'ah`
    3. `Laporan & Ekspor`
    4. `Riwayat & Arsip`
    5. `Validasi Kualitas Data`
    6. `Monitoring Presensi`
  - Mendukung deep-link `?tab=database&sub=...` dan redirect aman dari URL lama (`jamaah_monitoring`, `administrasi_laporan`, `arsip_laporan`, `data_quality`, `wilayah_management`).
- **Formulir Tambah & Edit Generus/Jama'ah (`SiswaPanel.tsx`)**:
  - Cascading `Desa Internal` -> `Kelompok Binaan` dengan validasi kecocokan wilayah.
  - Perhitungan usia & kategori usia dinamis dari `Tanggal Lahir`.
  - Mendukung pengubahan `Desa Internal`, `Kelompok Binaan`, dan `Status Keaktifan` pada mode Edit (mencatat riwayat mutasi dengan ID permanen).
  - `Nama Sekolah` dan `Kelas` bersifat opsional, validasi inline berbahasa Indonesia, dan normalisasi nomor WhatsApp.
- **Integrasi Backend & Deployment**:
  - `/api/jamaah-sync` mendukung pembacaan/penulisan `jamaah_state_store`, payload `statusJamaah` & `rfidUid`, dan sinkronisasi relasional best-effort.
  - `@tanstack/react-start` diperbarui ke `1.168.61` untuk mengatasi blokir keamanan Vercel `CVE-2026-102989`.
  - Domain produksi aktif: `https://ppgmagtim-seven.vercel.app` & `https://ppgmagtim-354.vercel.app`.

## Tindak Lanjut Lintas-Perangkat (Supabase Live)

Agar sinkronisasi `/api/jamaah-sync` aktif penuh ke Supabase (tidak hanya `Mode Cache Lokal`):
1. Jalankan SQL pada `supabase/migrations/20261129_jamaah_database_system.sql` melalui Supabase SQL Editor pada project Supabase aktif.
2. Tambahkan `SUPABASE_SERVICE_ROLE_KEY` pada Environment Variables project Vercel (Production & Preview), lalu lakukan redeploy.
