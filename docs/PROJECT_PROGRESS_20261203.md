# Checkpoint Progres Project PPG Magtim — 2026-12-03

- **Repository**: `https://github.com/aslabar313/ppgmagtim.git` (`main`)
- **Commit HEAD Terverifikasi**: `eb5f005`
- **Waktu Checkpoint**: `2026-12-03`

---

## 1. Riwayat Milestone & Commit Utama (`963de79` .. `eb5f005`)

1. **`963de79`** — Root-cause fix skala 950+ data: `PanelErrorBoundary`, indexed Data Quality scan, paginasi tabel Generus (`25/50/100`), pemisahan payload arsip berat.
2. **`cb0607a`** — Migrasi SQL `supabase/migrations/20261205_archive_storage_separation.sql` (4 arsip laporan dipisahkan ke Supabase Storage & `report_archives` / `report_archive_snapshots`; `jamaah_main_state` menyusut dari 6.900.834 bytes menjadi 827.627 bytes).
3. **`929d730` & `6742f36`** — `GenerusAppreciationModal` & maskot SVG `MagtimMascot` ("Si Magtim", hanya tampil setelah konfirmasi `persistedToSupabase === true`), `upsertSingleJamaahInStore`, pencarian ter-debounce, `React.memo(GenerusDataTable)`, dan jalur cepat single-row di `/api/jamaah-sync`.
4. **`6dd2b44`** — Optimasi ekstrem putaran simpan/perbarui: paralelisasi preflight Supabase via `Promise.all` di `src/routes/api/jamaah-sync.ts`, `cachedServiceClient` singleton, TTL cache wilayah 5 menit, `schedulePostSaveWork` melalui `waitUntil` Vercel, `syncStoreToLegacyMockData` O(K+N), serta `startTransition` di `DatabaseHubContainer.tsx` & `SiswaPanel.tsx` (latensi putaran live di Vercel turun ~7 dtk -> ~4 dtk -> **2,38 dtk**).
5. **`76d7489`** — Checkpoint dokumen performa & UX apresiasi di [PERF_AND_UX_PROGRESS_20261203.md](./PERF_AND_UX_PROGRESS_20261203.md).
6. **`22da56f`** — Penyederhanaan formulir & tampilan:
   - Field input `Alamat` dihilangkan dari form Tambah & Edit Generus pada `SiswaPanel.tsx` dan dari daftar wajib `getMissingBiodataFields` (kolom DB & data alamat lama tetap dipertahankan).
   - Helper tampilan `src/lib/jamaah/displayFormat.ts`: label `Desa Selatan` -> `Selatan`, `Kelompok Karas` -> `Karas`, jenis kelamin `L`/`P` tanpa mengubah primary key/foreign key/data mentah DB.
   - Penyesuaian lebar 14 kolom export PDF landscape.
7. **`eb5f005`** — Fitur Hapus Aman, Pembersihan Template, Format Tanggal & Pengurutan Wilayah Global:
   - Migrasi SQL `supabase/migrations/20261206_generus_soft_delete.sql` (sudah dieksekusi di Supabase SQL Editor) & rollback plan `docs/generus_soft_delete_rollback.sql`: penambahan kolom soft delete (`is_deleted`, `deleted_at`, `deleted_by`, `delete_reason`), partial index `idx_generus_active_not_deleted`, dan constraint `mutation_type` mencakup `'DELETE'`.
   - Endpoint aksi `DELETE_JAMAAH` dengan validasi RBAC role/wilayah, pemeriksaan relasi FK lintas tabel, soft delete untuk data berelasi, audit trail, dan dialog konfirmasi hapus beridentitas + alasan wajib di `SiswaPanel.tsx`.
   - Format tanggal `formatDateDDMMYYYY` (`DD-MM-YYYY`) bebas pergeseran timezone, penghilangan kolom `alamat` dari export PDF, urutan wilayah tetap (`Selatan` -> `Tengah` -> `Utara` -> `Timur`), serta penomoran urut kelompok kontinu `1..30` (`sortDesasByConfig`, `sortKelompoksByDesaConfig`).
   - Proteksi anti-kebangkitan data `system_seed` via sinkronisasi `authoritativeJamaah` dan script pembersihan `scripts/cleanup_template_generus.mjs`.

---

## 2. Status Database Live Supabase (Terverifikasi Setelah Cleanup)

Verifikasi langsung terhadap database Supabase produksi menggunakan `verify_live_db_counts.mjs`:

| Metrik Tabel / Store | Nilai Terverifikasi |
| --- | --- |
| Generus aktif (`is_deleted = false`) | **940** |
| Generus soft-deleted (`is_deleted = true`) | **1** (`g-1`, *Ahmad Bagus Pratama*, riwayat `2 presensi`, `1 face_enrollments`, `1 face_templates` tetap aman) |
| Data `system_seed` tanpa relasi terhapus | **6** (`g-2` .. `g-7`, backup JSON tersimpan lokal) |
| Data kandidat review manual (belum dihapus otomatis) | **1** (`g-e2e-1796132526578` / *E2E Uji Tanpa DOB*, `created_by: superadminaldi`, memiliki 1 relasi `presensi`) |
| Desa resmi | **4** (`Selatan`, `Tengah`, `Utara`, `Timur`) |
| Kelompok resmi | **30** |
| Arsip laporan aktif (`report_archives`) | **7** |
| `stateStoreUpdatedAt` (`jamaah_main_state`) | `2026-12-03T10:38:36.327+00:00` |

---

## 3. Verifikasi Kode & Pengujian Terakhir (pada HEAD `eb5f005`)

- **TypeScript (`tsc --noEmit`)**: `TSC_EXIT=0` (0 error).
- **Test Suites (`run_tests.mjs`, 10 file test inti)**:
  - `tests/database-refinement-pdf.test.ts`
  - `tests/advanced-perf-appreciation.test.ts`
  - `tests/perf-root-cause-scale.test.ts`
  - `tests/generus-import-optimization.test.ts`
  - `tests/jamaah-system.test.ts`
  - `tests/face-attendance-v2.test.ts`
  - `tests/presensi-system.test.ts`
  - `tests/kegiatan-reform-e2e.test.ts`
  - `tests/quick-access.test.ts`
  - `tests/monev.test.ts`
  - **Hasil**: **66 / 66 test PASS** (`fail: 0`, `skipped: 0`, durasi `3841.82 ms`).

---

## 4. Catatan Tindak Lanjut Opsional (Jika Dibutuhkan Nanti)

1. Meninjau data `g-e2e-1796132526578` (*E2E Uji Tanpa DOB*) melalui menu Hapus Generus di aplikasi atau SQL jika dipastikan data uji lama.
2. Mengecek kesesuaian region Deployment Vercel (`sin1` / Singapura) dengan region database Supabase agar latensi tetap stabil ~1–2 detik.
