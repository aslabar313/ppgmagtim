// ============================================================================
// LESSON PLAN GENERATOR — RUANG BELAJAR MUBALIGH PPG MAGTIM
// Membantu MT & MS menyusun rencana kegiatan BCM & pembinaan yang terstruktur
// dan dapat diedit. Jika memakai bantuan AI, wajib berstatus Draft & tidak
// otomatis diterbitkan sebagai fakta agama.
// ============================================================================

import type { LearningAgeGroup, LearningLessonPlanRecord, LessonPlanStep } from "./types";

export interface LessonPlanInput {
  title?: string;
  theme: string;
  bcmCategory: string;
  ageGroup: LearningAgeGroup;
  participantCount: number;
  durationMinutes: number;
  learningObjective: string;
  ownerUsername: string;
  aiAssisted?: boolean;
}

export function generateStructuredLessonPlan(input: LessonPlanInput): LearningLessonPlanRecord {
  const safeDuration = Math.max(15, Math.min(180, Math.round(input.durationMinutes || 30)));
  const openingMin = Math.max(3, Math.round(safeDuration * 0.16));
  const storyMin = Math.max(5, Math.round(safeDuration * 0.34));
  const songMin = Math.max(3, Math.round(safeDuration * 0.16));
  const quizMin = Math.max(3, Math.round(safeDuration * 0.17));
  const closingMin = Math.max(3, safeDuration - (openingMin + storyMin + songMin + quizMin));

  const theme = input.theme.trim() || "Akhlakul Karimah & Keteladanan Nabi";
  const bcmCategory = input.bcmCategory.trim() || "Bermain-Cerita-Menyanyi";
  const now = new Date().toISOString();

  const timelineSteps: LessonPlanStep[] = [
    {
      id: "step-1",
      durationMinutes: openingMin,
      phase: "Pembukaan & Permainan Pemantik",
      activity: `Salam, doa pembuka majelis, serta ice-breaking / permainan ringan pengenalan tema "${theme}".`,
      method: "Bermain interaktif & tanya jawab ringan",
      notes: "Pastikan seluruh peserta (termasuk anak pemalu) merasa nyaman dan dilibatkan.",
    },
    {
      id: "step-2",
      durationMinutes: storyMin,
      phase: "Penyampaian Cerita / Materi Inti",
      activity: `Menyampaikan pokok kisah atau materi "${theme}" dengan intonasi hangat, ekspresif, dan referensi yang terverifikasi.`,
      method: "Storytelling & visual kartu/papan",
      notes: "Tekankan pesan moral yang konkret sesuai kehidupan sehari-hari Generus.",
    },
    {
      id: "step-3",
      durationMinutes: songMin,
      phase: "Menyanyi & Gerak Edukatif",
      activity: `Mengajak peserta menyanyikan lagu Islami PPG Magtim yang relevan dengan "${theme}" disertai gerakan sederhana.`,
      method: "Menyanyi bersama & tepuk irama",
      notes:
        "Gunakan lirik berizin/original PPG Magtim tanpa memaksakan audio jika tidak tersedia.",
    },
    {
      id: "step-4",
      durationMinutes: quizMin,
      phase: "Kuis Pemahaman & Refleksi Cepat",
      activity: `Memberikan 3–5 pertanyaan lisan atau kartu kuis untuk memastikan peserta memahami pesan inti "${theme}".`,
      method: "Kuis interaktif / tebak benar-salah",
      notes: "Berikan apresiasi positif pada usaha peserta tanpa mempermalukan yang belum tepat.",
    },
    {
      id: "step-5",
      durationMinutes: closingMin,
      phase: "Kesimpulan, Pengamalan & Doa Penutup",
      activity: `Merangkum 1 aksi kebaikan pekan ini terkait "${theme}" lalu membaca doa penutup majelis bersama.`,
      method: "Refleksi singkat & doa bersama",
      notes: "Catat poin evaluasi pembinaan untuk pertemuan berikutnya.",
    },
  ];

  const ageLabelMap: Record<LearningAgeGroup, string> = {
    caberawit: "Caberawit (Anak-anak)",
    pra_remaja: "Pra Remaja",
    muda_mudi: "Muda-mudi",
    mt_ms: "MT / MS",
    pengurus: "Pengurus",
    semua: "Semua Kelompok Usia",
  };

  return {
    id: `lp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: (input.title || `Rencana Belajar: ${theme}`).trim(),
    theme,
    bcmCategory,
    ageGroup: input.ageGroup,
    participantCount: Math.max(1, Math.round(input.participantCount || 15)),
    durationMinutes: safeDuration,
    learningObjectives: [
      input.learningObjective.trim() ||
        `Peserta (${ageLabelMap[input.ageGroup]}) mampu memahami nilai inti dari "${theme}" dan mempraktikkan adab terkait.`,
      "Membangun suasana belajar Islami yang menyenangkan melalui pendekatan Bermain, Cerita, dan Menyanyi.",
    ],
    materialsNeeded: [
      "Catatan naskah cerita & referensi terverifikasi (Al-Qur'an / Hadis / modul resmi)",
      "Kartu bergambar atau papan tulis/spidol untuk aktivitas permainan",
      "Lembar lirik lagu Islami & daftar pertanyaan kuis cepat",
    ],
    timelineSteps,
    evaluationMethod:
      "Observasi keaktifan peserta selama bermain & bercerita, ketepatan menjawab 3–5 pertanyaan pemahaman, dan komitmen praktik adab di rumah.",
    closingMessage:
      "Semoga ilmu yang dipelajari hari ini menjadi amal shalih, menumbuhkan akhlakul karimah, dan membawa keberkahan bagi seluruh Generus.",
    isAiDraft: Boolean(input.aiAssisted),
    status: "Draft",
    ownerUsername: input.ownerUsername || "pengajar",
    createdAt: now,
    updatedAt: now,
  };
}
