import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";

import { getJamaahStore, resetJamaahStoreToSeed } from "../src/lib/jamaah/jamaahService";
import { resolvePresensiActor } from "../src/lib/presensi/rbac";
import { resolveActorWilayahIds } from "../src/lib/presensi/serverSupabaseHydrator";
import {
  insertAttendanceTransactionRelational,
  loadScopedPresensiRelational,
} from "../src/lib/presensi/relationalPresensiSync";

test("1. resolveActorWilayahIds membatasi cakupan Admin Kelompok dan Admin Desa (tidak muat 950+)", () => {
  resetJamaahStoreToSeed();
  const store = getJamaahStore();
  const karas = store.kelompoks.find((k) => k.namaKelompok === "Kelompok Karas");
  assert.ok(karas, "Kelompok Karas harus ada di seed");

  const adminKlp = resolvePresensiActor("adminkaras1", "Admin Kelompok", "Kelompok Karas");
  const scopeKlp = resolveActorWilayahIds(adminKlp);
  assert.equal(scopeKlp.isDaerahWide, false);
  assert.equal(scopeKlp.kelompokId, karas.id);
  assert.deepEqual(scopeKlp.kelompokIds, [karas.id]);

  const adminDesa = resolvePresensiActor("desaselatan1", "Admin Desa", "Desa Selatan");
  const scopeDesa = resolveActorWilayahIds(adminDesa);
  assert.equal(scopeDesa.isDaerahWide, false);
  assert.ok(scopeDesa.kelompokIds.length > 1 && scopeDesa.kelompokIds.length < store.kelompoks.length);
  assert.ok(scopeDesa.kelompokIds.includes(karas.id));

  const adminDaerah = resolvePresensiActor("daerah1", "Admin Daerah", "Daerah Magetan Timur");
  const scopeDaerah = resolveActorWilayahIds(adminDaerah);
  assert.equal(scopeDaerah.isDaerahWide, true);
});

test("2. insertAttendanceTransactionRelational memetakan PostgreSQL 23505 menjadi duplicate=true (HTTP 409)", async () => {
  const adminKlp = resolvePresensiActor("adminkaras1", "Admin Kelompok", "Kelompok Karas");

  const createMockDb = (mode: "FRESH" | "IDEMPOTENT_HIT" | "PG_23505" | "MISSING_COL"): SupabaseClient => {
    const mockFrom = (table: string) => {
      assert.equal(table, "presensi");
      return {
        select: () => {
          const filters: Record<string, string> = {};
          const chain = {
            eq: (col: string, val: string) => {
              filters[col] = val;
              return chain;
            },
            maybeSingle: async () => {
              if (mode === "IDEMPOTENT_HIT" && filters.idempotency_key === "evt-1::gen-1") {
                return { data: { id: "tx-existing" }, error: null };
              }
              if (mode === "PG_23505" && filters.generus_id === "gen-1") {
                return {
                  data: {
                    id: "tx-other",
                    idempotency_key: "evt-1::gen-1::other",
                    sumber_presensi: "FACE_RECOGNITION",
                    waktu_tap: "16:05",
                    status_kehadiran: "Hadir",
                  },
                  error: null,
                };
              }
              return { data: null, error: null };
            },
          };
          return chain;
        },
        insert: async (payload: Record<string, unknown>) => {
          if (mode === "PG_23505") {
            return {
              error: {
                code: "23505",
                message: 'duplicate key value violates unique constraint "uq_presensi_generus_kegiatan"',
              },
            };
          }
          if (mode === "MISSING_COL" && "session_id" in payload) {
            return {
              error: {
                code: "42703",
                message: 'column "session_id" of relation "presensi" does not exist',
              },
            };
          }
          return { error: null };
        },
      };
    };
    return { from: mockFrom } as unknown as SupabaseClient;
  };

  const sampleTx = {
    id: "tx-new-1",
    eventId: "evt-1",
    participantId: "gen-1",
    participantName: "Ahmad Fauzi",
    tanggal: "2026-12-14",
    statusKehadiran: "HADIR" as const,
    attendanceMethod: "FACE_RECOGNITION" as const,
    waktuTap: "16:06",
    isTerlambat: false,
    menitTerlambat: 0,
    sessionId: "ses-1",
    deviceInfo: "Android Chrome",
    idempotencyKey: "evt-1::gen-1",
    keterangan: "Scan Wajah",
  };

  const fresh = await insertAttendanceTransactionRelational(
    createMockDb("FRESH"),
    adminKlp,
    sampleTx,
    true,
    { kelompokId: "klp-1", desaId: "desa-selatan" },
  );
  assert.equal(fresh.ok, true);

  const idem = await insertAttendanceTransactionRelational(
    createMockDb("IDEMPOTENT_HIT"),
    adminKlp,
    sampleTx,
    true,
    { kelompokId: "klp-1", desaId: "desa-selatan" },
  );
  assert.equal(idem.ok, true);
  assert.equal(idem.idempotentHit, true);

  const dup = await insertAttendanceTransactionRelational(
    createMockDb("PG_23505"),
    adminKlp,
    sampleTx,
    true,
    { kelompokId: "klp-1", desaId: "desa-selatan" },
  );
  assert.equal(dup.ok, false);
  assert.equal(dup.duplicate, true);
  assert.ok(dup.error?.includes("sudah tercatat hadir"));

  const fallbackCol = await insertAttendanceTransactionRelational(
    createMockDb("MISSING_COL"),
    adminKlp,
    sampleTx,
    true,
    { kelompokId: "klp-1", desaId: "desa-selatan" },
  );
  assert.equal(fallbackCol.ok, true);
});

test("3. loadScopedPresensiRelational query langsung ke tabel relasional terfilter kelompok tanpa presensi_main_state", async () => {
  resetJamaahStoreToSeed();
  const store = getJamaahStore();
  const karas = store.kelompoks.find((k) => k.namaKelompok === "Kelompok Karas");
  const genKaras = store.jamaah.find((j) => j.kelompokId === karas?.id);
  assert.ok(karas && genKaras);

  const queriedFilters: Array<{ table: string; filters: Array<string> }> = [];
  let requestedMainStateBlob = false;

  const mockDb = {
    from: (table: string) => {
      const filters: Array<string> = [];
      queriedFilters.push({ table, filters });
      const chain: Record<string, unknown> = {
        select: () => chain,
        order: () => chain,
        limit: async () => {
          if (table === "kegiatan") {
            return {
              data: [
                {
                  id: "evt-rel-1",
                  nama_kegiatan: "Pengajian Caberawit",
                  jenis_kegiatan: "Pengajian kelompok",
                  tanggal: "2026-12-14",
                  waktu_mulai: "16:00:00",
                  waktu_selesai: "17:30:00",
                  toleransi_menit: 15,
                  lokasi: "Masjid Karas",
                  cakupan: "KELOMPOK",
                  desa_id: karas.desaId,
                  kelompok_id: karas.id,
                  status: "Berjalan",
                },
              ],
              error: null,
            };
          }
          if (table === "presensi") {
            return {
              data: [
                {
                  id: "pres-rel-1",
                  generus_id: genKaras.id,
                  kegiatan_id: "evt-rel-1",
                  kelompok_id_at_time: karas.id,
                  desa_id_at_time: karas.desaId,
                  tanggal: "2026-12-14",
                  jenis_pengajian: "evt-rel-1",
                  status_kehadiran: "Hadir",
                  sumber_presensi: "FACE_RECOGNITION",
                  waktu_tap: "16:03",
                  session_id: "ses-rel-1",
                },
              ],
              error: null,
            };
          }
          return { data: [], error: null };
        },
        eq: (col: string, val: string) => {
          filters.push(`${col}=${val}`);
          if (table === "presensi_state_store" && col === "key" && val === "presensi_main_state") {
            requestedMainStateBlob = true;
          }
          return chain;
        },
        or: (expr: string) => {
          filters.push(`or(${expr})`);
          return chain;
        },
        maybeSingle: async () => {
          if (table === "presensi_state_store") {
            return {
              data: {
                payload: {
                  config: {
                    faceRecognitionGlobalApproved: true,
                    faceConfidenceThreshold: 0.6,
                    faceRequireLiveness: true,
                    biometricRetentionDays: 365,
                    allowOfflineQueue: true,
                  },
                },
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
      };
      return chain;
    },
  } as unknown as SupabaseClient;

  const adminKlp = resolvePresensiActor("adminkaras1", "Admin Kelompok", "Kelompok Karas");
  const res = await loadScopedPresensiRelational(mockDb, adminKlp);

  assert.equal(res.synced, true);
  assert.equal(requestedMainStateBlob, false);
  assert.equal(res.data.events?.length, 1);
  assert.equal(res.data.transactions?.length, 1);
  assert.equal(res.data.transactions?.[0].sessionId, "ses-rel-1");
  assert.equal(res.data.config?.faceConfidenceThreshold, 0.6);

  const presensiCall = queriedFilters.find((q) => q.table === "presensi");
  assert.ok(presensiCall?.filters.includes(`kelompok_id_at_time=${karas.id}`));
});
