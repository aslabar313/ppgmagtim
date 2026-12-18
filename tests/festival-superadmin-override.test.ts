// ============================================================================
// AUTOMATED QA TEST SUITE: SUPERADMIN REGISTRATION OVERRIDE & UNRESTRICTED
// CROSS-GROUP PARTICIPANT REGISTRATION (SECTION K)
// ============================================================================

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  completeParticipantBiodata,
  enrollParticipantFromGenerus,
  getEligibleGenerusDirectory,
  getFestivalStore,
  getFestivalVillageGroupDirectory,
  registerGenerusToCompetition,
  registerTeamForCompetition,
  resetFestivalStoreToSeed,
  resolveCanonicalFestivalActor,
  createCompetitionRegistration,
} from "@/lib/festival/festivalService";
import { hasFestivalPermission } from "@/lib/festival/festivalAuth";
import { createOrPrepareDrawSession } from "@/lib/festival/drawEngine";
import { generateFestivalAdminReport } from "@/lib/festival/reportingEngine";
import { getJamaahStore, saveJamaahStore } from "@/lib/jamaah/jamaahService";
import type { JamaahRecord } from "@/lib/jamaah/types";

function upsertTestJamaahInStore(record: JamaahRecord & { tempatLahir?: string }) {
  const jStore = getJamaahStore();
  const idx = jStore.jamaah.findIndex((j) => j.id === record.id);
  if (idx >= 0) jStore.jamaah[idx] = record;
  else jStore.jamaah.push(record);
  saveJamaahStore(jStore);
}

test("Section K 1 — SQL Migration 20261218 Override Schema Safety & Rollback Present", () => {
  const sqlPath = path.join(
    process.cwd(),
    "supabase/migrations/20261218_festival_superadmin_registration_override.sql"
  );
  const rbPath = path.join(
    process.cwd(),
    "docs/rollback_20261218_festival_superadmin_override.sql"
  );
  assert.ok(fs.existsSync(sqlPath));
  assert.ok(fs.existsSync(rbPath));

  const sql = fs.readFileSync(sqlPath, "utf8");
  assert.match(sql, /ALTER COLUMN snapshot_birth_date DROP NOT NULL/);
  assert.match(sql, /ALTER COLUMN snapshot_age DROP NOT NULL/);
  assert.match(sql, /PENDING_AGE_VERIFICATION/);
  assert.match(sql, /MENUNGGU_VERIFIKASI_USIA/);
  assert.match(sql, /is_cross_group/);
});

test("Section K 2 — Superadmin Override Permission, Null DOB / Null Birthplace, No Fake Dates & Late Biodata Completion", () => {
  resetFestivalStoreToSeed();
  const superAdmin = resolveCanonicalFestivalActor("superadminaldi");
  const adminDaerah = resolveCanonicalFestivalActor("daerah1");
  const adminDesa = resolveCanonicalFestivalActor("desaselatan1");
  const adminKaras = resolveCanonicalFestivalActor("adminkaras1");

  // 1. Permission boundary
  assert.equal(
    hasFestivalPermission(superAdmin, "festival.participant.register_without_birth_date"),
    true
  );
  assert.equal(
    hasFestivalPermission(adminDaerah, "festival.participant.register_without_birth_date"),
    false
  );
  assert.equal(
    hasFestivalPermission(adminDesa, "festival.participant.register_without_birth_date"),
    false
  );
  assert.equal(
    hasFestivalPermission(adminKaras, "festival.participant.register_without_birth_date"),
    false
  );

  // Seed 3 incomplete Generus records directly in Master Jamaah Store (no DOB, no birthplace, neither)
  const klpKaras = getJamaahStore().kelompoks.find((k) =>
    k.namaKelompok.toLowerCase().includes("karas")
  )!;
  const nowIso = new Date().toISOString();

  upsertTestJamaahInStore({
    id: "gen-no-dob-1",
    nisInternal: "NIS-TEST-NODOB-1",
    kelompokId: klpKaras.id,
    namaLengkap: "Peserta Tanpa Tgl Lahir",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "",
    alamat: "Karas",
    namaOrangTua: "H. Abdullah",
    whatsappOrangTua: "08120001",
    statusJamaah: "Aktif",
    catatan: "",
    isMerged: false,
    mergedIntoId: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    tempatLahir: "Magetan",
  });

  upsertTestJamaahInStore({
    id: "gen-no-place-1",
    nisInternal: "NIS-TEST-NOPLACE-1",
    kelompokId: klpKaras.id,
    namaLengkap: "Peserta Tanpa Tempat Lahir",
    jenisKelamin: "Perempuan",
    tanggalLahir: "2016-05-10",
    alamat: "Karas",
    namaOrangTua: "Ibu Aminah",
    whatsappOrangTua: "08120002",
    statusJamaah: "Aktif",
    catatan: "",
    isMerged: false,
    mergedIntoId: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    tempatLahir: "",
  });

  upsertTestJamaahInStore({
    id: "gen-missing-both-1",
    nisInternal: "NIS-TEST-BOTH-1",
    kelompokId: klpKaras.id,
    namaLengkap: "Peserta Tanpa Tgl & Tempat Lahir",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "",
    alamat: "Karas",
    namaOrangTua: "Bapak Salim",
    whatsappOrangTua: "08120003",
    statusJamaah: "Aktif",
    catatan: "",
    isMerged: false,
    mergedIntoId: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    tempatLahir: "",
  });

  // 2. Non-Superadmin roles MUST BE REJECTED when registering participant without birth date
  for (const nonSuper of [adminKaras, adminDesa, adminDaerah]) {
    assert.throws(() => {
      registerGenerusToCompetition(nonSuper, {
        generusId: "gen-no-dob-1",
        competitionId: "fg-comp-adzan-sd",
      });
    }, /Hanya Superadmin|Validasi Biodata Gagal/);
  }

  // 3. Superadmin succeeds WITHOUT tanggalLahir (no fake date injected!)
  const regNoDob = registerGenerusToCompetition(superAdmin, {
    generusId: "gen-no-dob-1",
    competitionId: "fg-comp-adzan-sd",
  });
  assert.equal(regNoDob.participant.snapshotBirthDate, null, "Tanggal lahir wajib tetap NULL, bukan palsu");
  assert.equal(regNoDob.participant.snapshotAge, null);
  assert.equal(regNoDob.participant.biodataCompletenessStatus, "MENUNGGU_VERIFIKASI_USIA");
  assert.equal(regNoDob.registration.eligibilityVerificationStatus, "PENDING_AGE_VERIFICATION");
  assert.equal(regNoDob.registration.superadminOverrideUsed, true);

  // 4. Superadmin succeeds WITHOUT tempatLahir (with valid DOB)
  const regNoPlace = registerGenerusToCompetition(superAdmin, {
    generusId: "gen-no-place-1",
    competitionId: "fg-comp-kaligrafi-sd46",
    overrideEducationLevel: "SD 4-6",
  });
  assert.equal(regNoPlace.participant.snapshotBirthPlace, null);
  assert.equal(regNoPlace.participant.biodataCompletenessStatus, "BELUM_LENGKAP");

  // 5. Superadmin succeeds WITHOUT BOTH tanggalLahir and tempatLahir
  const regMissingBoth = registerGenerusToCompetition(superAdmin, {
    generusId: "gen-missing-both-1",
    competitionId: "fg-comp-adzan-sd",
  });
  assert.equal(regMissingBoth.participant.snapshotBirthDate, null);
  assert.equal(regMissingBoth.participant.snapshotBirthPlace, null);
  assert.equal(regMissingBoth.participant.snapshotAge, null);
  assert.equal(regMissingBoth.registration.eligibilityVerificationStatus, "PENDING_AGE_VERIFICATION");

  // 6. Duplicate registration in SAME category STILL blocked even for Superadmin
  assert.throws(() => {
    registerGenerusToCompetition(superAdmin, {
      generusId: "gen-no-dob-1",
      competitionId: "fg-comp-adzan-sd",
    });
  }, /Duplikasi/);

  // 7. Participant without DOB appears cleanly in reports & lists
  const report = generateFestivalAdminReport(superAdmin, {
    mode: "BY_CATEGORY",
    competitionId: "fg-comp-adzan-sd",
  });
  assert.ok(
    report.rawRows.some((r) => r.generusId === "gen-no-dob-1" && r.eligibilityVerificationStatus === "PENDING_AGE_VERIFICATION")
  );

  // 8. Age-restricted Draw rejects unverified-only cohort until DOB is completed
  assert.throws(() => {
    createOrPrepareDrawSession(superAdmin, {
      competitionId: "fg-comp-adzan-sd",
      roundLabel: "PRELIMINARY",
    });
  }, /MENUNGGU VERIFIKASI USIA/);

  // 9. Completing biodata later updates age, completeness, and category eligibility cleanly
  const completed1 = completeParticipantBiodata(superAdmin, {
    participantId: regNoDob.participant.id,
    birthDate: "2016-06-15",
    birthPlace: "Magetan",
  });
  completeParticipantBiodata(superAdmin, {
    participantId: regMissingBoth.participant.id,
    birthDate: "2016-08-20",
    birthPlace: "Magetan",
  });
  assert.equal(completed1.biodataCompletenessStatus, "LENGKAP");
  assert.ok(completed1.snapshotAge !== null && completed1.snapshotAge >= 7 && completed1.snapshotAge <= 12);

  const updatedReg = getFestivalStore().registrations.find(
    (r) => r.id === regNoDob.registration.id
  )!;
  assert.equal(updatedReg.eligibilityVerificationStatus, "ELIGIBLE");

  // Now Draw succeeds cleanly!
  const drawReady = createOrPrepareDrawSession(superAdmin, {
    competitionId: "fg-comp-adzan-sd",
    roundLabel: "PRELIMINARY",
  });
  assert.equal(drawReady.totalParticipants, 2);
});

test("Section K 3 — Superadmin Unrestricted Cross-Group Registration Across ALL 30 Kelompok & 4 Desa + Cross-Group Team", () => {
  resetFestivalStoreToSeed();
  const superAdmin = resolveCanonicalFestivalActor("superadminaldi");
  const adminDesaSelatan = resolveCanonicalFestivalActor("desaselatan1");
  const adminKaras = resolveCanonicalFestivalActor("adminkaras1");

  const orgDir = getFestivalVillageGroupDirectory(superAdmin);
  const allGroups = orgDir.flatMap((v) => v.groups);
  assert.equal(orgDir.length, 4, "Harus mencakup semua 4 Desa");
  assert.ok(allGroups.length >= 30, `Harus mencakup seluruh 30 kelompok (terdeteksi ${allGroups.length})`);

  // Create and register one Generus without DOB in EVERY single one of the 30 groups via Superadmin
  const jStore = getJamaahStore();
  const nowIso = new Date().toISOString();
  const enrolledGenerusIds: string[] = [];

  jStore.kelompoks.slice(0, 30).forEach((klp, idx) => {
    const gId = `gen-30grp-${idx + 1}`;
    upsertTestJamaahInStore({
      id: gId,
      nisInternal: `NIS-30-${String(idx + 1).padStart(2, "0")}`,
      kelompokId: klp.id,
      namaLengkap: `Santri ${klp.namaKelompok}`,
      jenisKelamin: "Laki-laki",
      tanggalLahir: "",
      alamat: klp.namaKelompok,
      namaOrangTua: "Wali",
      whatsappOrangTua: "08123",
      statusJamaah: "Aktif",
      catatan: "",
      isMerged: false,
      mergedIntoId: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const res = registerGenerusToCompetition(superAdmin, {
      generusId: gId,
      competitionId: "fg-comp-tilawati-sd13",
    });
    assert.equal(res.participant.generusId, gId);
    assert.equal(res.participant.snapshotBirthDate, null);
    enrolledGenerusIds.push(gId);
  });

  const regCountAll30 = getFestivalStore().registrations.filter(
    (r) => r.competitionId === "fg-comp-tilawati-sd13"
  ).length;
  assert.equal(regCountAll30, 30, "Superadmin wajib berhasil mendaftarkan peserta dari seluruh 30 kelompok!");

  // Cross-group Team Registration by Superadmin (mixing Kelompok #1 Desa Selatan & Kelompok #8 Desa Tengah & missing DOB!)
  const crossTeam = registerTeamForCompetition(superAdmin, {
    competitionId: "fg-comp-cca-sd",
    teamName: "Regu Gabungan Superadmin",
    memberGenerusIds: [enrolledGenerusIds[0], enrolledGenerusIds[7]],
    allowCrossGroup: true,
  });
  assert.equal(crossTeam.isCrossGroup, true);
  assert.equal(crossTeam.memberCount, 2);

  const teamReg = createCompetitionRegistration(superAdmin, {
    competitionId: "fg-comp-cca-sd",
    participantId: null,
    teamId: crossTeam.id,
  });
  assert.equal(teamReg.superadminOverrideUsed, true);

  // Admin Desa & Admin Kelompok remain strictly restricted
  assert.throws(() => {
    enrollParticipantFromGenerus(adminKaras, enrolledGenerusIds[7]);
  }, /DENY/);
  assert.throws(() => {
    enrollParticipantFromGenerus(adminDesaSelatan, enrolledGenerusIds[7]);
  }, /DENY/);

  // Directory confirms Superadmin can view incomplete entries across all groups
  const dirSelatan = getEligibleGenerusDirectory(superAdmin, {
    villageName: "Desa Selatan",
    competitionId: "fg-comp-tilawati-sd13",
  });
  assert.ok(dirSelatan.some((d) => d.alreadyRegisteredInSelected && !d.hasBirthDate));
});
