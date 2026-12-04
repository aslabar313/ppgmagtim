import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { getRoleFromUsername, ROLE_HIERARCHY, verifyCredentials } from "../src/lib/mockData.ts";
import { canRoleAccessTab, resolveTabFromSearch } from "../src/lib/quickAccess.ts";
import {
  canMutateJamaah,
  createJamaahRecord,
  resetJamaahStoreToSeed,
  resolveJamaahActor,
} from "../src/lib/jamaah/jamaahService.ts";
import {
  createManualKasTransactionInStore,
  createSetoranInStore,
  filterPendanaanSnapshot,
  getPendanaanStore,
  recordIndividualSiarInStore,
  rejectSetoranInStore,
  resolvePendanaanActor,
  reverseKasTransactionInStore,
  savePendanaanStore,
  upsertDanaPpgMonthlyInStore,
  verifySetoranToKasInStore,
} from "../src/lib/pendanaan/pendanaanService.ts";
import {
  generatePendanaanExcelBytes,
  generatePendanaanPdfBytes,
} from "../src/lib/pendanaan/reportExporter.ts";
import {
  issueSessionToken,
  issueSupabaseSessionForTrustedActor,
  verifySessionToken,
} from "../src/lib/serverAuth.ts";
import {
  authenticateBendaharaByUsernamePassword,
  hashAccountPassword,
  provisionBendaharaDaerahAccount,
  setBendaharaUsernamePassword,
  verifyAccountPasswordHash,
} from "../src/lib/bendaharaAuth.ts";
import { handlePendanaanPost } from "../src/routes/api/pendanaan-sync.ts";
import {
  handleBendaharaOnboardingGet,
  handleBendaharaOnboardingPost,
} from "../src/routes/api/bendahara-onboarding.ts";

function setupSeedAndMtDeposit() {
  resetJamaahStoreToSeed();
  const superActor = resolveJamaahActor("superadminaldi", "Super Admin", "Semua");
  const jKaras = createJamaahRecord(superActor, {
    id: "j-bd-karas-1",
    namaLengkap: "Jamaah Karas Bendahara Test",
    nisInternal: "NIS-BD01",
    kelompokId: "klp-1",
    jenisKelamin: "Laki-laki",
    tanggalLahir: "1995-04-12",
  });
  const jCandi = createJamaahRecord(superActor, {
    id: "j-bd-candi-1",
    namaLengkap: "Jamaah Candi Bendahara Test",
    nisInternal: "NIS-BD02",
    kelompokId: "klp-8",
    jenisKelamin: "Perempuan",
    tanggalLahir: "1994-08-20",
  });

  const pStore = getPendanaanStore();
  pStore.kunjunganStatuses = [];
  pStore.siarTransactions = [];
  pStore.setorans = [];
  pStore.kasTransactions = [];
  pStore.auditLogs = [];

  const mtKaras = resolvePendanaanActor("mubalighkaras");
  const mtCandi = resolvePendanaanActor("mubalighcandi");

  const tx1 = recordIndividualSiarInStore(pStore, mtKaras, {
    generusId: jKaras.id,
    periodeId: "per-2026-12-05",
    nominal: 100000,
    idempotencyKey: "bd-tx1",
  }).transaction;
  const tx2 = recordIndividualSiarInStore(pStore, mtCandi, {
    generusId: jCandi.id,
    periodeId: "per-2026-12-05",
    nominal: 150000,
    idempotencyKey: "bd-tx2",
  }).transaction;

  const str1 = createSetoranInStore(pStore, mtKaras, {
    kelompokId: "klp-1",
    periodeId: "per-2026-12-05",
    transactionIds: [tx1.id],
    idempotencyKey: "bd-str1",
  }).setoran;
  const str2 = createSetoranInStore(pStore, mtCandi, {
    kelompokId: "klp-8",
    periodeId: "per-2026-12-05",
    transactionIds: [tx2.id],
    idempotencyKey: "bd-str2",
  }).setoran;

  savePendanaanStore(pStore);
  return { jKaras, jCandi, tx1, tx2, str1, str2 };
}

test("1 & 2. Auth security: zero shared default password, app_metadata-only trust, & no self role escalation", () => {
  // No default admin123 login for bendahara_daerah
  assert.strictEqual(verifyCredentials("bendahara_daerah", "admin123"), null);
  assert.strictEqual(verifyCredentials("bendaharadaerah", "admin123"), null);

  // Locked single role in hierarchy
  assert.deepStrictEqual(ROLE_HIERARCHY["bendahara_daerah"], ["bendahara_daerah"]);

  // Trusted session ONLY issued when BOTH app_metadata AND protected app_user_accounts match
  const rejectedMismatch = issueSupabaseSessionForTrustedActor({
    authUserId: "uuid-1",
    username: "bendahara.resmi@org.id",
    appMetadataRole: "Viewer", // app_metadata tampered/wrong even if account claims bendahara
    accountRoleCode: "bendahara_daerah",
    accountStatus: "ACTIVE",
  });
  assert.strictEqual(rejectedMismatch.ok, false);

  const rejectedPending = issueSupabaseSessionForTrustedActor({
    authUserId: "uuid-1",
    username: "bendahara.resmi@org.id",
    appMetadataRole: "bendahara_daerah",
    accountRoleCode: "bendahara_daerah",
    accountStatus: "PENDING_ACTIVATION",
  });
  assert.strictEqual(rejectedPending.ok, false);

  const issued = issueSupabaseSessionForTrustedActor({
    authUserId: "uuid-bendahara-1",
    username: "bendahara.resmi@org.id",
    appMetadataRole: "bendahara_daerah",
    accountRoleCode: "bendahara_daerah",
    accountStatus: "ACTIVE",
  });
  assert.strictEqual(issued.ok, true);
  assert.ok(issued.token);
  const verified = verifySessionToken(issued.token);
  assert.strictEqual(verified?.role, "bendahara_daerah");
  assert.strictEqual(verified?.level, "daerah");
});

test("3 & 4. Singleton enforcement & official contact guard on provisionBendaharaDaerahAccount", async () => {
  const resNonSuper = await provisionBendaharaDaerahAccount({
    db: null,
    actorUsername: "adminkaras1",
    actorRole: "Admin Kelompok",
    fullName: "Calon Bendahara",
    email: "resmi.bendahara@magtim.org",
  });
  assert.strictEqual(resNonSuper.ok, false);
  assert.strictEqual(resNonSuper.httpStatus, 403);

  // Fake placeholder contact rejection (simulated with stub client)
  const stubDb = {} as any;
  const dummyRes = await provisionBendaharaDaerahAccount({
    db: stubDb,
    actorUsername: "superadminaldi",
    actorRole: "Super Admin",
    fullName: "Calon Bendahara",
    email: "dummy@example.com",
  });
  assert.strictEqual(dummyRes.ok, false);
  assert.strictEqual(dummyRes.httpStatus, 400);
});

test("5. Bendahara Daerah End-to-End Flow: verify & reject across Daerah, Kas integration, & audit trail", () => {
  const { str1, str2 } = setupSeedAndMtDeposit();
  const bendahara = resolvePendanaanActor("bendahara@magtim.id", "bendahara_daerah", "Daerah Magetan Timur");
  const pStore = getPendanaanStore();

  assert.strictEqual(bendahara.isDaerahTreasurer, true);
  assert.strictEqual(bendahara.canVerifySetoran, true);
  assert.strictEqual(bendahara.canExportReports, true);
  assert.strictEqual(bendahara.canRecordSiar, false);
  assert.strictEqual(bendahara.canMutateKas, false);
  assert.strictEqual(bendahara.canReverseFinance, false);

  // Before verification -> Kas PPG official balance MUST be 0
  let snap = filterPendanaanSnapshot(pStore, bendahara);
  assert.strictEqual(snap.indicators.totalDanaSudahDisetorkanMenunggu, 250000);
  assert.strictEqual(snap.indicators.kasSaldoResmi, 0);

  // Verify setoran 1 (Kelompok Karas) -> enters Kas PPG officially
  const { setoran: verifiedStr1, kasTransaction: kas1 } = verifySetoranToKasInStore(pStore, bendahara, {
    setoranId: str1.id,
    nominalFisik: 100000,
    catatanBendahara: "Diterima resmi Bendahara Daerah",
  });
  assert.strictEqual(verifiedStr1.status, "DIVERIFIKASI");
  assert.strictEqual(verifiedStr1.verifiedByRole, "bendahara_daerah");
  assert.ok(verifiedStr1.verifiedAt);
  assert.strictEqual(kas1.nominal, 100000);

  // Double verify blocked
  assert.throws(
    () => verifySetoranToKasInStore(pStore, bendahara, { setoranId: str1.id }),
    /SETORAN_ALREADY_PROCESSED/
  );

  // Reject setoran 2 (Kelompok Candi) with reason -> MUST NOT increase Kas PPG
  const rejectedStr2 = rejectSetoranInStore(
    pStore,
    bendahara,
    str2.id,
    "Nominal uang fisik belum diserahkan"
  );
  assert.strictEqual(rejectedStr2.status, "DITOLAK");

  snap = filterPendanaanSnapshot(pStore, bendahara);
  assert.strictEqual(snap.indicators.kasSaldoResmi, 100000);
  assert.strictEqual(snap.indicators.totalDanaDipegangMt, 150000);

  // Export PDF & Excel allowed
  const pdf = generatePendanaanPdfBytes(pStore, bendahara, "INTEGRASI_KAS_PPG");
  const xlsx = generatePendanaanExcelBytes(pStore, bendahara, "RIWAYAT_PENYETORAN");
  assert.strictEqual(pdf.ok, true);
  assert.strictEqual(xlsx.ok, true);
});

test("6. Forbidden Actions Matrix (Backend + RBAC): blocked from Siar edit, Kas delete/reversal, KK edit, Roles & Superadmin tabs", async () => {
  const { jKaras, tx1, str1 } = setupSeedAndMtDeposit();
  const bendahara = resolvePendanaanActor("bendahara@magtim.id", "bendahara_daerah", "Daerah Magetan Timur");
  const pStore = getPendanaanStore();

  // Forbidden domain mutations
  assert.throws(
    () =>
      recordIndividualSiarInStore(pStore, bendahara, {
        generusId: jKaras.id,
        periodeId: "per-2026-12-05",
        nominal: 50000,
        idempotencyKey: "bd-forbid-siar",
      }),
    /FORBIDDEN/
  );
  assert.throws(
    () =>
      createManualKasTransactionInStore(pStore, bendahara, {
        kelompokId: "klp-1",
        tipe: "PENGELUARAN",
        kategori: "Pengeluaran kelompok",
        nominal: 10000,
        uraian: "Coba pengeluaran",
      }),
    /FORBIDDEN/
  );
  assert.throws(
    () =>
      upsertDanaPpgMonthlyInStore(pStore, bendahara, {
        kelompokId: "klp-1",
        tahun: 2026,
        bulanan: {
          januari: 1000, februari: 0, maret: 0, april: 0, mei: 0, juni: 0,
          juli: 0, agustus: 0, september: 0, oktober: 0, november: 0, desember: 0,
        },
      }),
    /FORBIDDEN/
  );
  const { kasTransaction } = verifySetoranToKasInStore(pStore, bendahara, { setoranId: str1.id });
  assert.throws(
    () => reverseKasTransactionInStore(pStore, bendahara, kasTransaction.id, "Coba hapus"),
    /FORBIDDEN/
  );
  savePendanaanStore(pStore);

  // Blocked from KK / Database Jamaah mutations
  const bdJamaahActor = resolveJamaahActor("bendahara@magtim.id", "bendahara_daerah", "Daerah Magetan Timur");
  assert.strictEqual(canMutateJamaah(bdJamaahActor), false);

  // Blocked from Database, Safety, Role, & Superadmin tabs
  const checkTab = (tab: string) =>
    canRoleAccessTab({ role: "bendahara_daerah", actualMaxRole: "bendahara_daerah", tabName: tab });
  assert.strictEqual(checkTab("pendanaan"), true);
  assert.strictEqual(checkTab("dashboard"), true);
  assert.strictEqual(checkTab("database"), false);
  assert.strictEqual(checkTab("siswa"), false);
  assert.strictEqual(checkTab("safety"), false);
  assert.strictEqual(checkTab("laporan_perubahan"), false);
  assert.strictEqual(resolveTabFromSearch("?tab=safety", checkTab).denied, true);
  assert.strictEqual(resolveTabFromSearch("?tab=database", checkTab).denied, true);

  // API HTTP 403 checks with signed supabase_auth token for bendahara_daerah
  const bdToken = issueSupabaseSessionForTrustedActor({
    authUserId: "uuid-bd-test",
    username: "bendahara@magtim.id",
    appMetadataRole: "bendahara_daerah",
    accountRoleCode: "bendahara_daerah",
    accountStatus: "ACTIVE",
  }).token!;

  const postForbidSiar = await handlePendanaanPost(
    new Request("http://localhost/api/pendanaan-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bdToken}` },
      body: JSON.stringify({
        action: "RECORD_SIAR_INDIVIDUAL",
        generusId: jKaras.id,
        periodeId: "per-2026-12-05",
        nominal: 50000,
        idempotencyKey: "http-forbid-1",
      }),
    })
  );
  assert.strictEqual(postForbidSiar.status, 403);

  const postForbidReverse = await handlePendanaanPost(
    new Request("http://localhost/api/pendanaan-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bdToken}` },
      body: JSON.stringify({
        action: "REVERSE_FINANCE",
        targetType: "SIAR_TX",
        targetId: tx1.id,
        reason: "Coba ubah",
      }),
    })
  );
  assert.strictEqual(postForbidReverse.status, 403);

  // Non-superadmin cannot call bendahara onboarding API -> 403
  const onboardingGet = await handleBendaharaOnboardingGet(
    new Request("http://localhost/api/bendahara-onboarding", {
      headers: { Authorization: `Bearer ${bdToken}` },
    })
  );
  assert.strictEqual(onboardingGet.status, 403);

  const mtToken = issueSessionToken("mubalighkaras")?.token!;
  const onboardingPostMt = await handleBendaharaOnboardingPost(
    new Request("http://localhost/api/bendahara-onboarding", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${mtToken}` },
      body: JSON.stringify({ fullName: "MT", email: "mt@magtim.org" }),
    })
  );
  assert.strictEqual(onboardingPostMt.status, 403);
});

test("7. SQL Migration & RLS integrity: singleton index, current_trusted_role reads app_metadata only", async () => {
  const migPath = path.resolve(
    process.cwd(),
    "supabase/migrations/20261208_bendahara_daerah_role_and_security.sql"
  );
  const rbPath = path.resolve(process.cwd(), "docs/bendahara_daerah_rollback.sql");
  assert.ok(fs.existsSync(migPath));
  assert.ok(fs.existsSync(rbPath));

  const sql = fs.readFileSync(migPath, "utf8");
  assert.ok(sql.includes("uq_single_bendahara_daerah_account"));
  assert.ok(sql.includes("current_trusted_role()"));
  assert.ok(sql.includes("app_metadata"));
  // Verify user_metadata is NOT used as authorization condition in SQL statements
  const nonCommentSql = sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n");
  assert.ok(!nonCommentSql.includes("user_metadata"));
  assert.ok(nonCommentSql.includes("FORBIDDEN_ROLE"));

  // Check username-only credential migration & scrypt password guard
  const migCredPath = path.resolve(
    process.cwd(),
    "supabase/migrations/20261209_bendahara_username_credentials.sql"
  );
  const rbCredPath = path.resolve(
    process.cwd(),
    "docs/bendahara_username_credentials_rollback.sql"
  );
  assert.ok(fs.existsSync(migCredPath));
  assert.ok(fs.existsSync(rbCredPath));
  const sqlCred = fs.readFileSync(migCredPath, "utf8");
  assert.ok(sqlCred.includes("app_user_credentials"));
  assert.ok(sqlCred.includes("bendaharadaerah"));

  assert.throws(() => hashAccountPassword("admin123"), /WEAK_PASSWORD/);
  assert.throws(() => hashAccountPassword("short"), /WEAK_PASSWORD/);
  const h = hashAccountPassword("Bendahara#Magtim2026!");
  assert.ok(h.startsWith("scrypt$"));
  assert.strictEqual(verifyAccountPasswordHash("Bendahara#Magtim2026!", h), true);
  assert.strictEqual(verifyAccountPasswordHash("admin123", h), false);

  // Non-superadmin cannot call setBendaharaUsernamePassword
  const forbidSet = await setBendaharaUsernamePassword({
    db: null,
    actorUsername: "adminkaras1",
    actorRole: "Admin Kelompok",
    password: "Bendahara#Magtim2026!",
  });
  assert.strictEqual(forbidSet.ok, false);
  assert.strictEqual(forbidSet.httpStatus, 403);
});

test("8. Username alias normalization & getRoleFromUsername for bendaharadaerah", async () => {
  assert.strictEqual(getRoleFromUsername("bendaharadaerah"), "bendahara_daerah");
  assert.strictEqual(getRoleFromUsername("bendahara_daerah"), "bendahara_daerah");
  assert.strictEqual(getRoleFromUsername("Bendahara Daerah"), "bendahara_daerah");

  const storedHash = hashAccountPassword("Bendahara#Magtim2026!");
  const capturedInArgs: string[][] = [];

  const mockDb = {
    from(table: string) {
      return {
        select() {
          return this;
        },
        in(_col: string, vals: string[]) {
          capturedInArgs.push(vals);
          return this;
        },
        eq() {
          return this;
        },
        async maybeSingle() {
          if (table === "app_user_accounts") {
            const queried = capturedInArgs[capturedInArgs.length - 1] || [];
            if (!queried.includes("bendaharadaerah")) {
              return { data: null, error: null };
            }
            return {
              data: {
                id: "850e4f27-cdee-492f-bd35-30c90cf8f189",
                username: "bendaharadaerah",
                role_code: "bendahara_daerah",
                status: "ACTIVE",
              },
              error: null,
            };
          }
          if (table === "app_user_credentials") {
            return {
              data: { password_hash: storedHash },
              error: null,
            };
          }
          return { data: null, error: null };
        },
      };
    },
  };

  for (const alias of ["bendaharadaerah", "bendahara_daerah", "Bendahara Daerah"]) {
    const res = await authenticateBendaharaByUsernamePassword({
      db: mockDb as never,
      username: alias,
      password: "Bendahara#Magtim2026!",
    });
    assert.strictEqual(res.ok, true, `Expected alias "${alias}" to authenticate`);
    assert.strictEqual(res.user?.username, "bendaharadaerah");
    assert.strictEqual(res.user?.role, "bendahara_daerah");
    assert.ok(res.setCookieHeader && res.setCookieHeader.includes("ppg_session="));
  }

  const wrongPw = await authenticateBendaharaByUsernamePassword({
    db: mockDb as never,
    username: "bendahara_daerah",
    password: "WrongPassword#123",
  });
  assert.strictEqual(wrongPw.ok, false);
});
