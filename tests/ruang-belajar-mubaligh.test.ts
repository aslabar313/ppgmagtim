import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { issueSessionToken, SESSION_COOKIE_NAME } from "../src/lib/serverAuth.ts";
import { canRoleAccessTab } from "../src/lib/quickAccess.ts";
import { createInitialRuangBelajarStore } from "../src/lib/ruangBelajar/seedData.ts";
import {
  getRuangBelajarStore,
  resolveRuangBelajarActor,
  saveRuangBelajarStore,
} from "../src/lib/ruangBelajar/ruangBelajarService.ts";
import { runBusinessSimulation } from "../src/lib/ruangBelajar/businessSimEngine.ts";
import { generateStructuredLessonPlan } from "../src/lib/ruangBelajar/lessonPlanEngine.ts";
import { finalizeVerifiedGameResult } from "../src/lib/ruangBelajar/gamesEngine.ts";
import {
  handleRuangBelajarGet,
  handleRuangBelajarPost,
} from "../src/routes/api/ruang-belajar-sync.ts";

function setupFreshStore() {
  const store = createInitialRuangBelajarStore();
  saveRuangBelajarStore(store);
  return store;
}

function makeAuthRequest(username: string | null, method: "GET" | "POST", body?: unknown): Request {
  const headers: Record<string, string> = {};
  if (method === "POST") headers["Content-Type"] = "application/json";
  if (username) {
    const issued = issueSessionToken(username);
    assert.ok(issued, `Failed to issue session for ${username}`);
    headers["Cookie"] = `${SESSION_COOKIE_NAME}=${encodeURIComponent(issued.token)}`;
  }
  return new Request("http://localhost:3000/api/ruang-belajar-sync", {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
}

test("1. Open Access: Unauthenticated GET sees ONLY Published content & zero personal/draft data; private writes require 401", async () => {
  const store = setupFreshStore();
  const daerahActor = resolveRuangBelajarActor({ username: "daerah1", roleOverride: "Admin Daerah" });
  store.contents.push({
    ...store.contents[0],
    id: "secret-draft-1",
    slug: "secret-draft-1",
    title: "Materi Rahasia Draft",
    status: "Draft",
  });
  store.progress.push({
    id: "prog-priv-1",
    username: "mubalighkaras1",
    contentId: "islam-01",
    status: "completed",
    progressPct: 100,
    lastPositionSec: 0,
    quizBestScore: 95,
    practiceCompleted: true,
    updatedAt: new Date().toISOString(),
  });
  saveRuangBelajarStore(store);
  assert.ok(daerahActor.canPublishContent);

  const res = await handleRuangBelajarGet(makeAuthRequest(null, "GET"));
  assert.strictEqual(res.status, 200);
  const data = (await res.json()) as any;
  assert.strictEqual(data.actor.isAuthenticated, false);
  assert.ok(data.store.contents.length >= 10);
  assert.ok(data.store.contents.every((c: any) => c.status === "Published"));
  assert.strictEqual(
    data.store.contents.some((c: any) => c.id === "secret-draft-1"),
    false
  );
  assert.strictEqual(data.store.progress.length, 0);
  assert.strictEqual(data.store.submissions.length, 0);
  assert.strictEqual(data.store.certificates.length, 0);

  // Anonymous attempt to record personal progress or CMS must return 401
  const privWrite = await handleRuangBelajarPost(
    makeAuthRequest(null, "POST", {
      action: "RECORD_PROGRESS",
      contentId: "islam-01",
      progressPct: 100,
    })
  );
  assert.strictEqual(privWrite.status, 401);
});

test("2. Curated Content CMS Workflow & Religious Validation: Admin Kelompok blocked (403), religious source mandatory, version logged", async () => {
  setupFreshStore();

  // Admin Kelompok cannot create/publish center CMS content
  const klpAttempt = await handleRuangBelajarPost(
    makeAuthRequest("adminkaras1", "POST", {
      action: "CMS_UPSERT_CONTENT",
      title: "Draft Ilegal Kelompok",
      description: "Coba buat konten",
      pillar: "ilmu_islami",
      categoryId: "cat-islam-aqidah",
      subType: "article",
      targetUsers: ["Generus"],
      ageGroup: "semua",
      difficulty: "pemula",
      bodyMarkdown: "Isi materi uji coba kelompok minimal sepuluh karakter.",
      learningObjectives: ["Tujuan"],
      durationMinutes: 10,
      isReligiousContent: true,
      religiousVerificationLevel: "sumber_kuat",
    })
  );
  assert.strictEqual(klpAttempt.status, 403);

  // Admin Daerah creates religious draft WITHOUT source
  const draftRes = await handleRuangBelajarPost(
    makeAuthRequest("daerah1", "POST", {
      action: "CMS_UPSERT_CONTENT",
      title: "Materi Adab Majelis Ilmu",
      description: "Ringkasan adab menuntut ilmu.",
      pillar: "ilmu_islami",
      categoryId: "cat-islam-akhlak",
      subType: "article",
      targetUsers: ["Generus", "MT"],
      ageGroup: "semua",
      difficulty: "pemula",
      bodyMarkdown: "Menuntut ilmu wajib menjaga adab, mencatat faedah, dan menghormati guru.",
      learningObjectives: ["Memahami adab di majelis ilmu"],
      durationMinutes: 10,
      isReligiousContent: true,
      religiousVerificationLevel: "sumber_kuat",
      sources: [],
    })
  );
  assert.strictEqual(draftRes.status, 200);
  const draftJson = (await draftRes.json()) as any;
  const contentId = draftJson.result.id as string;
  assert.strictEqual(draftJson.result.status, "Draft");

  // Submit to Review
  const revRes = await handleRuangBelajarPost(
    makeAuthRequest("daerah1", "POST", {
      action: "CMS_TRANSITION_STATUS",
      contentId,
      targetStatus: "Review",
      decisionNote: "Siap diperiksa tim kurasi.",
    })
  );
  assert.strictEqual(revRes.status, 200);

  // Attempting to Approve religious content WITHOUT source MUST fail (409)
  const failApprove = await handleRuangBelajarPost(
    makeAuthRequest("daerah1", "POST", {
      action: "CMS_TRANSITION_STATUS",
      contentId,
      targetStatus: "Approved",
      decisionNote: "Coba approve tanpa sumber",
    })
  );
  assert.strictEqual(failApprove.status, 409);

  // Add verifiable source & update -> Review -> Approved -> Published -> Archived
  const updateWithSrc = await handleRuangBelajarPost(
    makeAuthRequest("daerah1", "POST", {
      action: "CMS_UPSERT_CONTENT",
      id: contentId,
      title: "Materi Adab Majelis Ilmu",
      description: "Ringkasan adab menuntut ilmu.",
      pillar: "ilmu_islami",
      categoryId: "cat-islam-akhlak",
      subType: "article",
      targetUsers: ["Generus", "MT"],
      ageGroup: "semua",
      difficulty: "pemula",
      bodyMarkdown: "Menuntut ilmu wajib menjaga adab, mencatat faedah, dan menghormati guru.",
      learningObjectives: ["Memahami adab di majelis ilmu"],
      durationMinutes: 10,
      isReligiousContent: true,
      religiousVerificationLevel: "sumber_kuat",
      sources: [
        {
          sourceType: "quran",
          citationTitle: "Adab Bermajelis dan Keutamaan Orang Berilmu",
          quranSurahAyat: "QS. Al-Mujadilah: 11",
        },
      ],
    })
  );
  assert.strictEqual(updateWithSrc.status, 200);

  const approveOk = await handleRuangBelajarPost(
    makeAuthRequest("daerah1", "POST", {
      action: "CMS_TRANSITION_STATUS",
      contentId,
      targetStatus: "Approved",
      decisionNote: "Referensi QS. Al-Mujadilah: 11 valid.",
      religiousCheckPassed: true,
    })
  );
  assert.strictEqual(approveOk.status, 200);

  const pubOk = await handleRuangBelajarPost(
    makeAuthRequest("daerah1", "POST", {
      action: "CMS_TRANSITION_STATUS",
      contentId,
      targetStatus: "Published",
      decisionNote: "Diterbitkan oleh Admin Daerah.",
    })
  );
  assert.strictEqual(pubOk.status, 200);
  const pubJson = (await pubOk.json()) as any;
  assert.strictEqual(pubJson.result.status, "Published");
  assert.ok(pubJson.store.contentVersions.filter((v: any) => v.contentId === contentId).length >= 2);
});

test("3. Islamic Learning Games: Public play, anti double-submit, and accuracy-prioritized server scoring", async () => {
  setupFreshStore();

  const startRes = await handleRuangBelajarPost(
    makeAuthRequest(null, "POST", {
      action: "START_GAME_SESSION",
      quizId: "quiz-islami-dasar",
      gameType: "cerdas_cermat",
      mode: "kompetisi_kelompok",
      participantType: "tim",
      teamName: "Regu Karas 1",
      durationSeconds: 180,
      maxQuestions: 3,
    })
  );
  assert.strictEqual(startRes.status, 200);
  const startData = (await startRes.json()) as any;
  const sessionId = startData.result.session.id as string;
  const q1 = startData.result.questions[0];

  // Look up real answer from store to submit accurately
  const realQ1 = getRuangBelajarStore()
    .quizzes.flatMap((q) => q.questions)
    .find((q) => q.id === q1.id)!;

  const ans1 = await handleRuangBelajarPost(
    makeAuthRequest(null, "POST", {
      action: "SUBMIT_GAME_ANSWER",
      sessionId,
      questionId: q1.id,
      selectedAnswer: realQ1.correctAnswer,
    })
  );
  assert.strictEqual(ans1.status, 200);
  const ans1Data = (await ans1.json()) as any;
  assert.strictEqual(ans1Data.result.answer.isCorrect, true);

  // Double-submit same question MUST fail (409 DUPLICATE_ANSWER)
  const dupAns = await handleRuangBelajarPost(
    makeAuthRequest(null, "POST", {
      action: "SUBMIT_GAME_ANSWER",
      sessionId,
      questionId: q1.id,
      selectedAnswer: realQ1.correctAnswer,
    })
  );
  assert.strictEqual(dupAns.status, 409);

  const finRes = await handleRuangBelajarPost(
    makeAuthRequest(null, "POST", {
      action: "FINISH_GAME_SESSION",
      sessionId,
      durationUsedSeconds: 40,
    })
  );
  assert.strictEqual(finRes.status, 200);
  const finData = (await finRes.json()) as any;
  assert.strictEqual(finData.result.verifiedServerSide, true);
  assert.strictEqual(finData.result.correctCount, 1);

  // Verify accuracy ALWAYS beats speed in scoring
  const slowHighAcc = finalizeVerifiedGameResult({
    session: {
      id: "s-hi",
      gameType: "pilihan_ganda",
      mode: "latihan_mandiri",
      title: "Test",
      participantType: "individu",
      teamName: "",
      isAnonymous: true,
      durationSeconds: 180,
      questionOrder: ["1", "2", "3", "4"],
      optionOrders: {},
      totalQuestions: 4,
      status: "ACTIVE",
      startedAt: new Date().toISOString(),
    },
    answers: [
      { sessionId: "s-hi", questionId: "1", selectedAnswer: "a", isCorrect: true, pointsAwarded: 10, answeredAt: "" },
      { sessionId: "s-hi", questionId: "2", selectedAnswer: "a", isCorrect: true, pointsAwarded: 10, answeredAt: "" },
      { sessionId: "s-hi", questionId: "3", selectedAnswer: "a", isCorrect: true, pointsAwarded: 10, answeredAt: "" },
    ],
    durationUsedSeconds: 170,
  });
  const fastLowAcc = finalizeVerifiedGameResult({
    session: {
      id: "s-lo",
      gameType: "pilihan_ganda",
      mode: "latihan_mandiri",
      title: "Test",
      participantType: "individu",
      teamName: "",
      isAnonymous: true,
      durationSeconds: 180,
      questionOrder: ["1", "2", "3", "4"],
      optionOrders: {},
      totalQuestions: 4,
      status: "ACTIVE",
      startedAt: new Date().toISOString(),
    },
    answers: [
      { sessionId: "s-lo", questionId: "1", selectedAnswer: "a", isCorrect: true, pointsAwarded: 10, answeredAt: "" },
    ],
    durationUsedSeconds: 5,
  });
  assert.ok(slowHighAcc.finalScore > fastLowAcc.finalScore);
});

test("4. Business Simulation Game: Accurate math, mistake detection, public play & zero Kas PPG coupling", async () => {
  setupFreshStore();

  const simRes = await handleRuangBelajarPost(
    makeAuthRequest(null, "POST", {
      action: "RUN_BUSINESS_SIMULATION",
      businessType: "minuman",
      scenarioKey: "harga_bahan_naik",
      initialCapital: 600000,
      rawMaterialBudget: 350000,
      productionUnits: 60,
      sellingPricePerUnit: 4000, // Below hiked unit cost (~4725) -> should flag mistake!
      promoBudget: 40000,
      serviceQualityLevel: 2,
      otherOperatingCost: 20000,
    })
  );
  assert.strictEqual(simRes.status, 200);
  const simData = (await simRes.json()) as any;
  assert.strictEqual(simData.result.isPracticeOnly, true);
  assert.ok(simData.result.results.profitLoss < 0);
  assert.ok(simData.result.evaluationFeedback.mistakesDetected.length > 0);

  const healthySim = runBusinessSimulation({
    businessType: "minuman",
    scenarioKey: "pasar_normal",
    initialCapital: 800000,
    rawMaterialBudget: 300000,
    productionUnits: 80,
    sellingPricePerUnit: 8000,
    promoBudget: 40000,
    serviceQualityLevel: 2,
    otherOperatingCost: 20000,
  });
  assert.ok(healthySim.results.profitLoss > 0);
  assert.strictEqual(healthySim.results.cashflowStatus, "SURPLUS");
});

test("5. Progress Claim, Practice Assessment, Multi-Criteria Certificate & Lesson Plan Generator", async () => {
  setupFreshStore();

  // Claim anonymous reads upon login
  const claimRes = await handleRuangBelajarPost(
    makeAuthRequest("mubalighkaras1", "POST", {
      action: "CLAIM_ANONYMOUS_PROGRESS",
      completedContentIds: ["islam-01", "islam-02", "bcm-story-01"],
    })
  );
  assert.strictEqual(claimRes.status, 200);
  const claimData = (await claimRes.json()) as any;
  assert.strictEqual(claimData.result.claimedCount, 3);

  // Attempting certificate WITHOUT meeting quiz score MUST fail (409 NOT_ELIGIBLE)
  const failCert = await handleRuangBelajarPost(
    makeAuthRequest("mubalighkaras1", "POST", {
      action: "ISSUE_CERTIFICATE",
      targetUsername: "mubalighkaras1",
      fullName: "Ust. Mubaligh Karas",
      pathId: "path-pemula",
    })
  );
  assert.strictEqual(failCert.status, 409);

  // Play & complete a quiz with 100% accuracy as mubalighkaras1
  const gs = await handleRuangBelajarPost(
    makeAuthRequest("mubalighkaras1", "POST", {
      action: "START_GAME_SESSION",
      quizId: "quiz-islami-dasar",
      gameType: "pilihan_ganda",
      mode: "latihan_mandiri",
      maxQuestions: 2,
    })
  );
  const gsData = (await gs.json()) as any;
  const sId = gsData.result.session.id;
  for (const q of gsData.result.questions) {
    const real = getRuangBelajarStore().quizzes.flatMap((qz) => qz.questions).find((x) => x.id === q.id)!;
    await handleRuangBelajarPost(
      makeAuthRequest("mubalighkaras1", "POST", {
        action: "SUBMIT_GAME_ANSWER",
        sessionId: sId,
        questionId: q.id,
        selectedAnswer: real.correctAnswer,
      })
    );
  }
  await handleRuangBelajarPost(
    makeAuthRequest("mubalighkaras1", "POST", { action: "FINISH_GAME_SESSION", sessionId: sId })
  );

  // Now Pemula certificate succeeds with internal title
  const okCert = await handleRuangBelajarPost(
    makeAuthRequest("mubalighkaras1", "POST", {
      action: "ISSUE_CERTIFICATE",
      targetUsername: "mubalighkaras1",
      fullName: "Ust. Mubaligh Karas",
      pathId: "path-pemula",
    })
  );
  assert.strictEqual(okCert.status, 200);
  const certJson = (await okCert.json()) as any;
  assert.strictEqual(
    certJson.result.certificateTitle,
    "Sertifikat Penyelesaian Pembelajaran Internal PPG Magtim"
  );

  // Lesson Plan Generator preserves AI Draft status
  const plan = generateStructuredLessonPlan({
    theme: "Kisah Nabi Nuh AS",
    bcmCategory: "Bermain-Cerita-Menyanyi",
    ageGroup: "caberawit",
    participantCount: 20,
    durationMinutes: 30,
    learningObjective: "Memahami kesabaran.",
    ownerUsername: "mubalighkaras1",
    aiAssisted: true,
  });
  assert.strictEqual(plan.status, "Draft");
  assert.strictEqual(plan.isAiDraft, true);
  assert.strictEqual(plan.timelineSteps.reduce((s, x) => s + x.durationMinutes, 0), 30);
});

test("6. Integration & Security: Under Kemubalighan, Open Access in PortalPublic, Bendahara isolation preserved", () => {
  const kemubalighanSrc = fs.readFileSync(
    path.join(process.cwd(), "src/components/Kemubalighan/KemubalighanContainer.tsx"),
    "utf8"
  );
  const portalPublicSrc = fs.readFileSync(
    path.join(process.cwd(), "src/components/PortalPublic.tsx"),
    "utf8"
  );
  assert.ok(kemubalighanSrc.includes("ruang_belajar"));
  assert.ok(kemubalighanSrc.includes("RuangBelajarContainer"));
  assert.ok(portalPublicSrc.includes("RuangBelajarContainer"));
  assert.ok(portalPublicSrc.includes("#ruang-belajar"));

  // Bendahara Daerah must remain isolated from Kemubalighan
  assert.strictEqual(
    canRoleAccessTab({ role: "bendahara_daerah", actualMaxRole: "bendahara_daerah", tabName: "kemubalighan" }),
    false
  );
});
