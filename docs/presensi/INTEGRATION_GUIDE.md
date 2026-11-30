# Panduan Integrasi Fitur Presensi Kehadiran (`feature/presensi-kehadiran`)

Dokumen ini disiapkan oleh **AI Agent 2 (Presensi Kehadiran)** untuk koordinasi penggabungan dengan pekerjaan **AI Agent 1 (Database)** dan review oleh **Product Owner**.

## 1. File Baru yang Dibuat
- `src/lib/presensi/types.ts` — Model tipe terpadu (`AttendanceMethod`, `AttendanceStatus`, `MasterActivityType`, `AttendanceEvent`, `AttendanceDevice`, `RfidCardRecord`, `AttendanceTransaction`, `AttendanceCorrectionRecord`, `PresensiAuditLog`, `BiometricPrivacyRecord`).
- `src/lib/presensi/rbac.ts` — RBAC & Scope-Based Access Control terpisah untuk kelola kegiatan, operasi presensi, laporan, dan koreksi.
- `src/lib/presensi/presensiService.ts` — Engine transaksi tunggal multi-metode (`MANUAL`, `RFID`, `FACE_RECOGNITION`) yang membaca peserta langsung dari database jamaah/generus (`getJamaahStore()`).
- `src/lib/presensi/facePrivacyAdapter.ts` — Tata kelola privasi biometrik (persetujuan sukarela, retensi, right-to-erasure, audit trail, dan *production gate*).
- `src/lib/presensi/reportExporter.ts` — Generator laporan **Excel (.xlsx)** dan **PDF (.pdf)** per kegiatan/desa/kelompok/individu.
- `src/lib/presensi/presensiClient.ts` — Client sinkronisasi idempoten & antrean offline.
- `src/routes/api/presensi-sync.ts` — Endpoint backend server-side tervalidasi Zod & RBAC untuk sinkronisasi presensi ke Supabase.
- `src/components/Presensi/EventAndActivityManager.tsx` — UI Manajemen Kegiatan & Master Jenis Kegiatan.
- `src/components/Presensi/ManualAttendanceView.tsx` — UI Input Manual, kalkulasi keterlambatan otomatis, dan Koreksi Data wajib alasan.
- `src/components/Presensi/RfidTerminalAndCardsView.tsx` — UI Terminal Scan RFID, Manajemen Kartu, dan Device Registry.
- `src/components/Presensi/AttendanceDashboardAndReports.tsx` — Dashboard monitoring per role, filter lengkap, audit trail, dan unduh PDF/Excel.
- `src/components/Presensi/FaceAttendancePrivacyPanel.tsx` — Panel tata kelola privasi & staging Face Recognition + tombol fallback wajib.
- `tests/presensi-system.test.ts` — Pengujian unit & integrasi fitur Presensi.
- `docs/presensi/PROPOSED_MIGRATION_FOR_AGENT1.sql` — Proposal migrasi SQL aditif untuk direview dan dijalankan oleh Agent 1.

## 2. File yang Dimodifikasi
- `src/components/PresensiPanel.tsx` — Diperbarui menjadi orkestrator modular dengan tetap menjaga props `{ userRole, initialMode }` agar kompatibel penuh dengan `AdminPanel.tsx`.
- `src/routes/api/rfid-scan.ts` — Hardening keamanan: menghapus hardcoded secret fallback, menambahkan validasi Zod (`uid`, `deviceId`, `eventId`, `token`), dan menyiapkan lookup/update device server-side.
- `src/routeTree.gen.ts` — Diperbarui otomatis saat build untuk mendaftarkan `/api/presensi-sync` (jika Vite build dijalankan).

## 3. File Shared yang Tidak Disentuh (Menghindari Konflik Agent 1)
- `src/components/AdminPanel.tsx`, `src/components/QuickAccessMenu.tsx`, `src/lib/quickAccess.ts`, `src/lib/mockData.ts`, `src/lib/jamaah/*`, `src/components/Jamaah/*`, `src/components/SiswaPanel.tsx`, `src/routes/api/jamaah-sync.ts`, `package.json`, `package-lock.json`.
- **Catatan Pasca-Merge:** Pada `src/components/AdminPanel.tsx` (baris 406, 430, 446, dan 1166–1172) masih terdapat tanggal/data statistik dashboard hardcoded (`"2026-07-06"` dan data chart statis). Setelah branch `main` aman dan disetujui PO, ringkasan dashboard `AdminPanel.tsx` disarankan disambungkan ke `filterDashboardTransactions` / `getJakartaTodayIso()`.

## 4. Environment Variables Server (Vercel / `.env`)
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY` (khusus server, jangan pernah memakai prefix `VITE_`)
- `RFID_SECRET_TOKEN` (token autentikasi perangkat gateway RFID IoT)
