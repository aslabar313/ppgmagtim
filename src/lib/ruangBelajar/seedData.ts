// ============================================================================
// COMBINED SEED DATA BUILDER: RUANG BELAJAR MUBALIGH — PPG MAGTIM
// ============================================================================

import { BCM_AND_ISLAM_CONTENTS, INITIAL_LEARNING_CATEGORIES } from "./seedBcmAndIslam";
import {
  INITIAL_LEARNING_ASSIGNMENTS,
  INITIAL_LEARNING_CHALLENGES,
  INITIAL_LEARNING_PATHS,
  INITIAL_LEARNING_QUIZZES,
  SKILL_AND_WIRAUSAHA_CONTENTS,
} from "./seedSkillWirausahaGames";
import type { RuangBelajarStore } from "./types";

export function createInitialRuangBelajarStore(): RuangBelajarStore {
  const allContents = [...BCM_AND_ISLAM_CONTENTS, ...SKILL_AND_WIRAUSAHA_CONTENTS];
  return {
    version: 1,
    categories: [...INITIAL_LEARNING_CATEGORIES],
    contents: allContents,
    contentVersions: allContents.map((c) => ({
      id: `ver-${c.id}-v1`,
      contentId: c.id,
      versionNumber: 1,
      snapshot: c,
      changeSummary: "Publikasi kurikulum awal terverifikasi PPG Magtim.",
      changedBy: "daerah1",
      createdAt: c.createdAt,
    })),
    quizzes: [...INITIAL_LEARNING_QUIZZES],
    gameSessions: [],
    gameAnswers: [],
    gameResults: [],
    paths: [...INITIAL_LEARNING_PATHS],
    progress: [],
    assignments: [...INITIAL_LEARNING_ASSIGNMENTS],
    submissions: [],
    assessments: [],
    certificates: [],
    challenges: [...INITIAL_LEARNING_CHALLENGES],
    challengeSubmissions: [],
    lessonPlans: [],
    businessSimulations: [],
    cmsRoles: {
      reviewer_daerah: "reviewer",
      editor_daerah: "editor",
    },
    reviews: [],
    activityLogs: [],
    updatedAt: new Date().toISOString(),
  };
}
