// ============================================================================
// SEED CONTENT PART 1: KATEGORI, AKADEMI BCM & AKADEMI ILMU ISLAMI
// Seluruh konten berstatus Published di sini sudah melalui referensi yang
// dapat diperiksa (Al-Qur'an, Hadis Shahih, atau panduan kurikuler PPG Magtim).
// ============================================================================

import type { LearningCategoryRecord, LearningContentRecord } from "./types";

const BASE_TIME = "2026-12-01T08:00:00.000Z";

export const INITIAL_LEARNING_CATEGORIES: LearningCategoryRecord[] = [
  // BCM
  {
    id: "cat-bcm-bermain",
    slug: "bcm-bermain",
    name: "BCM: Bermain",
    pillar: "bcm",
    subGroup: "bermain",
    description: "Permainan edukatif Islami interaktif untuk anak & Caberawit.",
    icon: "Gamepad2",
    sortOrder: 1,
    isActive: true,
  },
  {
    id: "cat-bcm-cerita",
    slug: "bcm-cerita",
    name: "BCM: Cerita",
    pillar: "bcm",
    subGroup: "cerita",
    description: "Perpustakaan cerita Islami sesuai usia dilengkapi panduan MT/MS.",
    icon: "BookOpen",
    sortOrder: 2,
    isActive: true,
  },
  {
    id: "cat-bcm-menyanyi",
    slug: "bcm-menyanyi",
    name: "BCM: Menyanyi",
    pillar: "bcm",
    subGroup: "menyanyi",
    description: "Nyanyian edukatif Islami & sholawat ramah anak dengan panduan gerak.",
    icon: "Music",
    sortOrder: 3,
    isActive: true,
  },
  // Ilmu Islami
  {
    id: "cat-islam-aqidah",
    slug: "islam-aqidah",
    name: "Aqidah & Rukun Iman/Islam",
    pillar: "ilmu_islami",
    subGroup: "aqidah",
    description: "Dasar keimanan, Rukun Iman, dan Rukun Islam.",
    icon: "ShieldCheck",
    sortOrder: 4,
    isActive: true,
  },
  {
    id: "cat-islam-sirah",
    slug: "islam-sirah",
    name: "Kisah Nabi, Rasul & Sahabat",
    pillar: "ilmu_islami",
    subGroup: "sirah",
    description: "Sirah 25 Nabi, Nabi Muhammad SAW, sahabat, dan peradaban Islam.",
    icon: "ScrollText",
    sortOrder: 5,
    isActive: true,
  },
  {
    id: "cat-islam-akhlak",
    slug: "islam-akhlak",
    name: "Akhlak, Adab & Doa Harian",
    pillar: "ilmu_islami",
    subGroup: "akhlak",
    description: "Akhlakul karimah, adab orang tua/guru, dan doa sehari-hari.",
    icon: "HeartHandshake",
    sortOrder: 6,
    isActive: true,
  },
  {
    id: "cat-islam-ibadah",
    slug: "islam-ibadah",
    name: "Fikih Ibadah & Al-Qur'an",
    pillar: "ilmu_islami",
    subGroup: "ibadah",
    description: "Fikih ibadah dasar, pengenalan Al-Qur'an, dan huruf Hijaiyah.",
    icon: "BookMarked",
    sortOrder: 7,
    isActive: true,
  },
  // Games
  {
    id: "cat-games-arena",
    slug: "islamic-learning-games",
    name: "Islamic Learning Games",
    pillar: "games",
    subGroup: "games",
    description: "10 mode permainan edukasi & kompetisi Islami.",
    icon: "Trophy",
    sortOrder: 8,
    isActive: true,
  },
  // Upgrade Skill
  {
    id: "cat-skill-speaking",
    slug: "skill-public-speaking",
    name: "Public Speaking & Storytelling",
    pillar: "upgrade_skill",
    subGroup: "public_speaking",
    description: "Percaya diri, artikulasi, intonasi, dan mengisi pengajian.",
    icon: "Mic",
    sortOrder: 9,
    isActive: true,
  },
  {
    id: "cat-skill-time",
    slug: "skill-manajemen-waktu",
    name: "Manajemen Waktu",
    pillar: "upgrade_skill",
    subGroup: "manajemen_waktu",
    description: "Prioritas, jadwal, disiplin, dan evaluasi produktivitas.",
    icon: "Clock",
    sortOrder: 10,
    isActive: true,
  },
  {
    id: "cat-skill-psikologi",
    slug: "skill-psikologi-pembinaan",
    name: "Psikologi Perkembangan & Pembinaan Generus",
    pillar: "upgrade_skill",
    subGroup: "psikologi_pembinaan",
    description: "Pendekatan edukatif anak/remaja dan batas kewenangan pembina.",
    icon: "Users",
    sortOrder: 11,
    isActive: true,
  },
  {
    id: "cat-skill-lead",
    slug: "skill-kepemimpinan",
    name: "Kepemimpinan & Kerja Sama",
    pillar: "upgrade_skill",
    subGroup: "kepemimpinan",
    description: "Leadership, komunikasi asertif, manajemen kegiatan, dan kolaborasi.",
    icon: "Compass",
    sortOrder: 12,
    isActive: true,
  },
  {
    id: "cat-skill-digital",
    slug: "skill-literasi-digital",
    name: "Literasi Digital & AI Bertanggung Jawab",
    pillar: "upgrade_skill",
    subGroup: "literasi_digital",
    description: "Etika digital, keamanan akun, cek fakta anti-hoaks, dan AI.",
    icon: "Laptop",
    sortOrder: 13,
    isActive: true,
  },
  // Wirausaha
  {
    id: "cat-wirausaha-kurikulum",
    slug: "wirausaha-kurikulum",
    name: "Kurikulum Akademi Wirausaha (7 Level)",
    pillar: "wirausaha",
    subGroup: "kurikulum",
    description: "Mindset, ide usaha, HPP, arus kas, pemasaran, operasional, dan pertumbuhan.",
    icon: "Briefcase",
    sortOrder: 14,
    isActive: true,
  },
];

function makePublishedBase(
  partial: Omit<
    LearningContentRecord,
    | "status"
    | "currentVersion"
    | "authorUsername"
    | "reviewerUsername"
    | "approverUsername"
    | "reviewNotes"
    | "publishedAt"
    | "archivedAt"
    | "viewCount"
    | "aiAssistedDraft"
    | "createdAt"
    | "updatedAt"
  >,
): LearningContentRecord {
  return {
    ...partial,
    status: "Published",
    currentVersion: 1,
    authorUsername: "kurikulum_daerah",
    reviewerUsername: "reviewer_daerah",
    approverUsername: "daerah1",
    reviewNotes: "Disetujui tim kurikulum & penjaminan mutu PPG Magtim.",
    publishedAt: BASE_TIME,
    archivedAt: null,
    viewCount: 42,
    aiAssistedDraft: false,
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
  };
}

export const BCM_AND_ISLAM_CONTENTS: LearningContentRecord[] = [
  // ==========================================================================
  // AKADEMI BCM — A. BERMAIN (10 Panduan Permainan Interaktif)
  // ==========================================================================
  makePublishedBase({
    id: "bcm-play-01",
    slug: "bcm-tebak-gambar-islami",
    title: "Tebak Gambar Islami",
    description: "Mengenali benda ibadah, tempat suci, dan aktivitas adab lewat petunjuk visual.",
    pillar: "bcm",
    categoryId: "cat-bcm-bermain",
    subType: "game_guide",
    targetUsers: ["Generus", "MT", "MS", "Umum"],
    ageGroup: "caberawit",
    difficulty: "pemula",
    bodyMarkdown:
      "Permainan visual interaktif yang menampilkan simbol/emoji benda ibadah (Ka'bah, Al-Qur'an, sajadah, bulan sabit, air wudhu) agar anak mengenali fungsi dan adabnya dengan gembira.",
    learningObjectives: [
      "Anak mampu menyebutkan nama 5 benda/simbol ibadah utama.",
      "Anak memahami kapan dan bagaimana adab menggunakannya.",
    ],
    moralMessage:
      "Mengenal simbol dan sarana ibadah menumbuhkan rasa cinta kepada Islam sejak dini.",
    facilitatorGuide:
      "Tampilkan kartu atau layar tebak gambar, beri waktu 15 detik, lalu diskusikan fungsi benda tersebut sebelum lanjut ke gambar berikutnya.",
    movementGuide: "",
    rightsInfo: "Modul permainan edukatif internal PPG Magtim.",
    durationMinutes: 10,
    isReligiousContent: true,
    religiousVerificationLevel: "sumber_kuat",
    illustrationKey: "mosque-stars",
    sources: [
      {
        id: "src-play-01",
        contentId: "bcm-play-01",
        sourceType: "modul_kurikulum",
        citationTitle: "Panduan BCM Caberawit PPG Magtim — Pengenalan Ibadah Dasar",
        quranSurahAyat: "QS. Al-Baqarah: 125 (Ka'bah sebagai pusat ibadah)",
        hadisNarratorAndQuality: "",
        reliabilityNote: "Disusun untuk pengenalan dasar anak.",
        url: "",
      },
    ],
    media: [],
  }),
  makePublishedBase({
    id: "bcm-play-02",
    slug: "bcm-puzzle-huruf-hijaiyah",
    title: "Puzzle Huruf Hijaiyah",
    description:
      "Mengenal bentuk dasar huruf Hijaiyah (Alif sampai Ya) serta makhraj sederhananya.",
    pillar: "bcm",
    categoryId: "cat-bcm-bermain",
    subType: "game_guide",
    targetUsers: ["Generus", "MT", "MS", "Umum"],
    ageGroup: "caberawit",
    difficulty: "pemula",
    bodyMarkdown:
      "Anak mencocokkan bentuk huruf Hijaiyah dengan pelafalan Latin dan posisi titiknya (seperti Ba, Ta, Tsa, Jim, Ha, Kha).",
    learningObjectives: [
      "Membedakan huruf Hijaiyah yang mirip bentuknya lewat jumlah dan letak titik.",
      "Melatih pelafalan awal huruf Al-Qur'an.",
    ],
    moralMessage:
      "Semangat mengenal huruf Al-Qur'an adalah langkah awal menjadi generasi yang mencintai Al-Qur'an.",
    facilitatorGuide:
      "Ajak anak melafalkan bersama setiap kali satu pasangan huruf berhasil disusun.",
    movementGuide: "",
    rightsInfo: "Modul edukatif internal PPG Magtim.",
    durationMinutes: 12,
    isReligiousContent: true,
    religiousVerificationLevel: "sumber_kuat",
    illustrationKey: "hijaiyah-blocks",
    sources: [
      {
        id: "src-play-02",
        contentId: "bcm-play-02",
        sourceType: "hadis",
        citationTitle: "Keutamaan Belajar dan Mengajarkan Al-Qur'an",
        quranSurahAyat: "",
        hadisNarratorAndQuality:
          "HR. Bukhari no. 5027 (Sebaik-baik kalian adalah yang belajar Al-Qur'an dan mengajarkannya)",
        reliabilityNote: "Hadis shahih diriwayatkan Imam Bukhari.",
        url: "",
      },
    ],
    media: [],
  }),
  makePublishedBase({
    id: "bcm-play-03",
    slug: "bcm-mencocokkan-nama-nabi-rasul",
    title: "Mencocokkan Nama Nabi & Rasul",
    description: "Permainan pasangan nama Nabi/Rasul dengan gelar atau mukjizat utamanya.",
    pillar: "bcm",
    categoryId: "cat-bcm-bermain",
    subType: "game_guide",
    targetUsers: ["Generus", "MT", "MS", "Umum"],
    ageGroup: "caberawit",
    difficulty: "pemula",
    bodyMarkdown:
      "Peserta mencocokkan pasangan nama Nabi (Nuh AS, Ibrahim AS, Musa AS, Isa AS, Muhammad SAW) dengan fakta kisahnya dalam Al-Qur'an.",
    learningObjectives: ["Mengenal 5 Rasul Ulul Azmi dan keteladanannya."],
    moralMessage: "Kesabaran dan keteguhan para Rasul menjadi teladan sepanjang masa.",
    facilitatorGuide: "Gunakan kartu berpasangan atau mode interaktif di layar.",
    movementGuide: "",
    rightsInfo: "Modul internal PPG Magtim.",
    durationMinutes: 10,
    isReligiousContent: true,
    religiousVerificationLevel: "sumber_kuat",
    illustrationKey: "scroll-stars",
    sources: [
      {
        id: "src-play-03",
        contentId: "bcm-play-03",
        sourceType: "quran",
        citationTitle: "Kesabaran Para Rasul Ulul Azmi",
        quranSurahAyat: "QS. Al-Ahqaf: 35 & QS. Al-Ahzab: 7",
        hadisNarratorAndQuality: "",
        reliabilityNote: "Referensi langsung Al-Qur'an.",
        url: "",
      },
    ],
    media: [],
  }),
  makePublishedBase({
    id: "bcm-play-04",
    slug: "bcm-rukun-islam-dan-iman",
    title: "Tebak Rukun Islam, Rukun Iman & Urutan Wudhu",
    description:
      "Kumpulan mini-game menyusun Rukun Islam (5), Rukun Iman (6), urutan wudhu, adab harian, memory match, dan susun kata Islami.",
    pillar: "bcm",
    categoryId: "cat-bcm-bermain",
    subType: "game_guide",
    targetUsers: ["Generus", "MT", "MS", "Umum"],
    ageGroup: "caberawit",
    difficulty: "pemula",
    bodyMarkdown:
      "Mencakup 7 latihan cepat BCM Bermain: (1) Urutan Rukun Islam, (2) Susunan Rukun Iman, (3) Mencocokkan Nabi & Kisah, (4) Permainan Adab Sehari-hari, (5) Urutan Gerakan Wudhu & Sholat, (6) Memory Match, dan (7) Susun Kata Islami.",
    learningObjectives: [
      "Menghafal urutan Rukun Islam dan Rukun Iman dengan tepat.",
      "Mengurutkan tata cara wudhu dan memilih adab yang benar.",
    ],
    moralMessage: "Belajar ibadah terasa ringan ketika dilakukan bersama dengan penuh kegembiraan.",
    facilitatorGuide: "Jalankan mode permainan interaktif langsung pada panel Bermain di bawah.",
    movementGuide: "",
    rightsInfo: "Modul internal PPG Magtim.",
    durationMinutes: 15,
    isReligiousContent: true,
    religiousVerificationLevel: "sumber_kuat",
    illustrationKey: "kaaba-pillars",
    sources: [
      {
        id: "src-play-04",
        contentId: "bcm-play-04",
        sourceType: "hadis",
        citationTitle: "Hadis Jibril tentang Islam, Iman, dan Ihsan serta Rukun Islam",
        quranSurahAyat: "QS. Al-Maidah: 6 (Tata cara wudhu)",
        hadisNarratorAndQuality: "HR. Muslim no. 8 & HR. Bukhari no. 8 (Shahih)",
        reliabilityNote: "Hadis shahih mutafaq 'alaih / shahih Muslim.",
        url: "",
      },
    ],
    media: [],
  }),

  // ==========================================================================
  // AKADEMI BCM — B. CERITA (7 Kategori Lengkap)
  // ==========================================================================
  makePublishedBase({
    id: "bcm-story-01",
    slug: "kisah-nabi-nuh-as-kapal-dan-kesabaran",
    title: "Nabi Nuh AS: Kesabaran Membangun Kapal Penyelamat",
    description:
      "Kisah kesabaran Nabi Nuh AS mengajak kaumnya beriman kepada Allah dan membuat kapal besar atas perintah-Nya.",
    pillar: "bcm",
    categoryId: "cat-bcm-cerita",
    subType: "story",
    targetUsers: ["Generus", "MT", "MS", "Umum"],
    ageGroup: "caberawit",
    difficulty: "pemula",
    bodyMarkdown:
      "Nabi Nuh AS berdakwah ratusan tahun dengan penuh kesabaran dan kasih sayang, namun sebagian besar kaumnya menolak. Allah memerintahkan Nabi Nuh AS membuat kapal besar di daratan agar orang-orang beriman selamat ketika banjir besar datang. Ketika hujan turun deras dan air memancar dari bumi, Nabi Nuh AS mengajak pengikutnya naik kapal dengan menyebut nama Allah (Bismillahi majreha wa mursaha). Akhirnya orang-orang beriman diselamatkan Allah SWT.",
    learningObjectives: [
      "Meneladani kesabaran Nabi Nuh AS saat berbuat kebaikan meski diejek.",
      "Memahami pentingnya taat kepada perintah Allah SWT.",
    ],
    moralMessage:
      "Jangan mudah menyerah saat berbuat baik; kesabaran dan ketaatan kepada Allah selalu membawa pertolongan.",
    facilitatorGuide:
      "MT/MS dapat mengajak anak memperagakan gerakan memalu kayu saat membuat kapal, lalu bertanya: 'Bagaimana sikap Nabi Nuh saat ditertawakan?'",
    movementGuide: "",
    rightsInfo: "Naskah edukatif PPG Magtim berdasarkan kisah Al-Qur'an.",
    durationMinutes: 8,
    isReligiousContent: true,
    religiousVerificationLevel: "sumber_kuat",
    illustrationKey: "noah-ark",
    sources: [
      {
        id: "src-story-01",
        contentId: "bcm-story-01",
        sourceType: "quran",
        citationTitle: "Kisah Nabi Nuh AS & Perintah Membuat Kapal",
        quranSurahAyat: "QS. Hud: 36–48 & QS. Nuh: 1–28",
        hadisNarratorAndQuality: "",
        reliabilityNote: "Sumber kuat langsung dari Al-Qur'an.",
        url: "",
      },
    ],
    media: [],
  }),
  makePublishedBase({
    id: "bcm-story-02",
    slug: "kisah-nabi-muhammad-saw-al-amin-yang-jujur",
    title: "Nabi Muhammad SAW: Gelar Al-Amin Karena Kejujuran",
    description:
      "Teladan kejujuran dan amanah Rasulullah SAW sejak muda hingga dicintai kawan maupun lawan.",
    pillar: "bcm",
    categoryId: "cat-bcm-cerita",
    subType: "story",
    targetUsers: ["Generus", "MT", "MS", "Umum"],
    ageGroup: "caberawit",
    difficulty: "pemula",
    bodyMarkdown:
      "Sejak usia muda, Nabi Muhammad SAW dikenal sebagai pribadi yang tidak pernah berdusta dan selalu menjaga titipan orang lain. Ketika berdagang maupun bermasyarakat di Makkah, penduduk setempat mempercayakan barang berharga kepada beliau dan memberi gelar Al-Amin (yang paling dapat dipercaya). Ketika kabilah-kabilah berselisih tentang peletakan Hajar Aswad saat renovasi Ka'bah, mereka sepakat menerima keputusan beliau karena keadilan dan kebijaksanaannya.",
    learningObjectives: ["Membiasakan berkata jujur dan menjaga amanah di rumah maupun TPQ."],
    moralMessage: "Kejujuran adalah kunci kepercayaan dan bagian utama dari 6 Tabiat Luhur.",
    facilitatorGuide:
      "Ajak anak menyebutkan contoh amanah sederhana, seperti mengembalikan pensil teman yang dipinjam.",
    movementGuide: "",
    rightsInfo: "Naskah edukatif PPG Magtim.",
    durationMinutes: 7,
    isReligiousContent: true,
    religiousVerificationLevel: "sumber_kuat",
    illustrationKey: "makkah-light",
    sources: [
      {
        id: "src-story-02",
        contentId: "bcm-story-02",
        sourceType: "kitab",
        citationTitle: "Sirah Nabawiyah (Periode Makkah — Gelar Al-Amin & Peletakan Hajar Aswad)",
        quranSurahAyat: "QS. Al-Ahzab: 21 (Uswatun Hasanah)",
        hadisNarratorAndQuality: "HR. Bukhari no. 6094 (Anjuran berkata jujur)",
        reliabilityNote: "Riwayat sirah masyhur dan hadis kejujuran shahih.",
        url: "",
      },
    ],
    media: [],
  }),
  makePublishedBase({
    id: "bcm-story-03",
    slug: "kisah-sahabat-abu-bakar-ash-shiddiq-dermawan",
    title: "Kisah Sahabat: Abu Bakar Ash-Shiddiq RA Berlomba dalam Kebaikan",
    description:
      "Keteladanan Abu Bakar RA dalam membenarkan dakwah, menjaga sholat, dan membantu sesama.",
    pillar: "bcm",
    categoryId: "cat-bcm-cerita",
    subType: "story",
    targetUsers: ["Generus", "MT", "MS", "Umum"],
    ageGroup: "pra_remaja",
    difficulty: "pemula",
    bodyMarkdown:
      "Abu Bakar Ash-Shiddiq RA adalah sahabat terdekat Rasulullah SAW yang segera beriman tanpa ragu. Dalam riwayat hadis shahih, suatu pagi Rasulullah SAW bertanya kepada para sahabat siapa di antara mereka yang berpuasa, mengantar jenazah, memberi makan orang miskin, dan menjenguk orang sakit pada hari yang sama. Pada keempat amal kebaikan itu, Abu Bakar RA selalu menjawab hadir dan melakukannya dengan ikhlas.",
    learningObjectives: [
      "Semangat berlomba-lomba dalam kebaikan (fastabiqul khairat) setiap hari.",
    ],
    moralMessage:
      "Kebaikan kecil yang dilakukan konsisten dan ikhlas bernilai besar di sisi Allah.",
    facilitatorGuide: "Diskusikan 4 amal kebaikan sederhana yang bisa dilakukan anak setiap pekan.",
    movementGuide: "",
    rightsInfo: "Naskah edukatif PPG Magtim.",
    durationMinutes: 8,
    isReligiousContent: true,
    religiousVerificationLevel: "sumber_kuat",
    illustrationKey: "lantern-charity",
    sources: [
      {
        id: "src-story-03",
        contentId: "bcm-story-03",
        sourceType: "hadis",
        citationTitle: "Empat Amal Kebaikan Abu Bakar RA dalam Satu Hari",
        quranSurahAyat: "QS. Al-Baqarah: 148 (Fastabiqul khairat)",
        hadisNarratorAndQuality: "HR. Muslim no. 1028 (Shahih)",
        reliabilityNote: "Sumber hadis shahih Imam Muslim.",
        url: "",
      },
    ],
    media: [],
  }),
  makePublishedBase({
    id: "bcm-story-04",
    slug: "kisah-teladan-anak-saleh-dan-adab-harian",
    title: "Teladan Anak Saleh, Adab Berkata Baik, & Sejarah Masjid Nabawi",
    description:
      "Kumpulan cerita singkat untuk kategori Teladan Anak Saleh, Akhlak & Adab, Kehidupan Islami, dan Sejarah Peradaban Islam.",
    pillar: "bcm",
    categoryId: "cat-bcm-cerita",
    subType: "story",
    targetUsers: ["Generus", "MT", "MS", "Umum"],
    ageGroup: "caberawit",
    difficulty: "pemula",
    bodyMarkdown:
      "Di sebuah kelompok TPQ yang rukun, Ahmad dan Aisyah belajar empat kebiasaan indah setiap hari: mengucapkan salam saat masuk rumah, meminta izin sebelum meminjam barang, membantu ibu merapikan sepatu, dan menabung sebagian uang jajan untuk infak. Sebagaimana Masjid Nabawi di Madinah dibangun dengan gotong royong kaum Muhajirin dan Anshar menjadi pusat ilmu dan persaudaraan, kelompok TPQ kita juga menjadi tempat tumbuhnya anak-anak saleh yang rukun dan kompak.",
    learningObjectives: [
      "Menerapkan salam, izin, dan tolong-menolong di rumah dan TPQ.",
      "Mengenal fungsi Masjid Nabawi sebagai pusat ibadah dan belajar umat Islam.",
    ],
    moralMessage:
      "Anak saleh selalu menjaga lisan yang lembut, tangan yang suka menolong, dan hati yang kompak bersama teman.",
    facilitatorGuide:
      "Minta anak mempraktikkan cara mengucapkan salam dan berjabat tangan sopan dengan guru serta orang tua.",
    movementGuide: "",
    rightsInfo: "Cerita fiksi edukatif original PPG Magtim + fakta sejarah Masjid Nabawi.",
    durationMinutes: 6,
    isReligiousContent: true,
    religiousVerificationLevel: "sumber_kuat",
    illustrationKey: "nabawi-community",
    sources: [
      {
        id: "src-story-04",
        contentId: "bcm-story-04",
        sourceType: "hadis",
        citationTitle: "Menebarkan Salam, Berkata Baik, dan Persaudaraan di Madinah",
        quranSurahAyat: "QS. Al-Maidah: 2 (Tolong-menolong dalam kebaikan)",
        hadisNarratorAndQuality: "HR. Bukhari no. 6018 & HR. Muslim no. 54 (Shahih)",
        reliabilityNote:
          "Cerita ilustrasi anak dipadukan dalil shahih dan sejarah pembangunan Masjid Nabawi.",
        url: "",
      },
    ],
    media: [],
  }),

  // ==========================================================================
  // AKADEMI BCM — C. MENYANYI (7 Kategori dengan Hak Penggunaan Jelas)
  // ==========================================================================
  makePublishedBase({
    id: "bcm-song-01",
    slug: "lagu-mengenal-hijaiyah-dan-rukun",
    title: "Nyanyian Edukatif: Mengenal Huruf Hijaiyah, Rukun Islam & Rukun Iman",
    description:
      "Kumpulan lirik lagu pembinaan Caberawit untuk Hijaiyah, Rukun Islam, Rukun Iman, Adab, Doa, dan Sholawat.",
    pillar: "bcm",
    categoryId: "cat-bcm-menyanyi",
    subType: "song",
    targetUsers: ["Generus", "MT", "MS", "Umum"],
    ageGroup: "caberawit",
    difficulty: "pemula",
    bodyMarkdown:
      "1) LAGU RUKUN ISLAM (Nada Tepuk Semangat):\nRukun Islam ada lima, ayo kita hafalkan!\nSatu syahadat, dua sholat, tiga berzakat,\nEmpat puasa Ramadan, lima naik haji bagi yang mampu.\n\n2) LAGU RUKUN IMAN:\nRukun Iman ada enam, mari kita yakini:\nIman kepada Allah, malaikat, dan kitab-Nya,\nIman kepada rasul, hari akhir, serta qada dan qadar.\n\n3) LAGU ADAB & KEBIASAAN BAIK:\nBangun pagi baca doa, senyum sapa ayah bunda,\nCuci tangan sebelum makan, baca Bismillah jangan lupa.",
    learningObjectives: ["Anak menghafal Rukun Islam, Rukun Iman, dan adab harian dengan ceria."],
    moralMessage:
      "Lirik sederhana membantu anak mengingat pokok ajaran agama dan adab baik setiap hari.",
    facilitatorGuide:
      "Nyanyikan bersama menggunakan tepuk tangan berirama. Catatan: tombol pemutar audio hanya tampil bila berkas audio resmi telah diunggah dan diverifikasi.",
    movementGuide:
      "Bait 1: Acungkan 5 jari. Bait 2: Bentuk lingkaran tangan saat menyanyikan 'Rukun Iman ada enam'. Bait 3: Gerakan mencuci tangan & menengadahkan tangan berdoa.",
    rightsInfo:
      "Karya lirik edukatif internal PPG Magetan Timur — bebas digunakan untuk kegiatan pembinaan TPQ/Generus tanpa pelanggaran hak cipta.",
    durationMinutes: 5,
    isReligiousContent: true,
    religiousVerificationLevel: "sumber_kuat",
    illustrationKey: "sing-notes",
    sources: [
      {
        id: "src-song-01",
        contentId: "bcm-song-01",
        sourceType: "hadis",
        citationTitle: "Materi Rukun Islam & Rukun Iman",
        quranSurahAyat: "",
        hadisNarratorAndQuality: "HR. Muslim no. 8 (Hadis Jibril)",
        reliabilityNote: "Substansi lirik merujuk pada hadis shahih.",
        url: "",
      },
    ],
    media: [],
  }),
  makePublishedBase({
    id: "bcm-song-02",
    slug: "sholawat-dan-lagu-doa-harian-ppg",
    title: "Sholawat Nabi & Lagu Doa Kebiasaan Baik",
    description:
      "Bacaan Sholawat Badar/Ummiyah serta lagu pengingat doa sebelum makan, belajar, dan tidur.",
    pillar: "bcm",
    categoryId: "cat-bcm-menyanyi",
    subType: "song",
    targetUsers: ["Generus", "MT", "MS", "Umum"],
    ageGroup: "caberawit",
    difficulty: "pemula",
    bodyMarkdown:
      "SHOLAWAT NABI (Shalatullah Salamullah):\nShalatullah salamullah 'ala Thaha Rasulillah,\nShalatullah salamullah 'ala Yasin Habibillah.\n\nLAGU DOA KEBIASAAN BAIK:\nSebelum belajar kita berdoa: Rabbi zidni 'ilman warzuqni fahman.\nSebelum makan ucap Bismillah, selesai makan Alhamdulillah.",
    learningObjectives: [
      "Membiasakan anak bersholawat dengan adab yang tenang.",
      "Mengingat doa belajar dan doa makan sehari-hari.",
    ],
    moralMessage: "Mengawali setiap aktivitas dengan doa dan cinta kepada Rasulullah SAW.",
    facilitatorGuide:
      "Pimpin dengan tempo pelan agar anak-anak dapat mengikuti pelafalan Arab dan artinya secara jelas.",
    movementGuide:
      "Duduk rapi (ijlis/tawarruk santun) saat bersholawat, lalu angkat kedua telapak tangan saat membaca doa belajar.",
    rightsInfo: "Teks sholawat tradisi Islam umum & lirik doa internal PPG Magtim (bebas royalti).",
    durationMinutes: 6,
    isReligiousContent: true,
    religiousVerificationLevel: "sumber_kuat",
    illustrationKey: "crescent-melody",
    sources: [
      {
        id: "src-song-02",
        contentId: "bcm-song-02",
        sourceType: "quran",
        citationTitle: "Perintah Bersholawat & Doa Tambah Ilmu",
        quranSurahAyat: "QS. Al-Ahzab: 56 & QS. Taha: 114 (Rabbi zidni 'ilma)",
        hadisNarratorAndQuality: "",
        reliabilityNote: "Ayat Al-Qur'an terverifikasi.",
        url: "",
      },
    ],
    media: [],
  }),

  // ==========================================================================
  // AKADEMI ILMU ISLAMI (14 Topik Terstruktur & Tervalidasi)
  // ==========================================================================
  makePublishedBase({
    id: "islam-01",
    slug: "aqidah-dasar-dan-tauhid",
    title: "1. Aqidah Dasar & Mengenal Allah (Tauhid)",
    description:
      "Pokok keimanan kepada Allah SWT Yang Maha Esa, Pencipta dan Pemelihara alam semesta.",
    pillar: "ilmu_islami",
    categoryId: "cat-islam-aqidah",
    subType: "article",
    targetUsers: ["Generus", "MT", "MS", "Pengurus", "Umum"],
    ageGroup: "semua",
    difficulty: "pemula",
    bodyMarkdown:
      "Aqidah adalah ikatan keyakinan yang kokoh di dalam hati seorang muslim. Inti ajaran aqidah Islam adalah Tauhid: meyakini bahwa Allah SWT adalah Tuhan Yang Maha Esa, tidak beranak dan tidak diperanakkan, serta hanya kepada-Nya kita beribadah dan memohon pertolongan. Melalui pengamatan ciptaan Allah (langit, bumi, pergantian siang dan malam), Generus diajak menumbuhkan rasa syukur dan ketaatan.",
    learningObjectives: [
      "Memahami makna kalimat syahadat dan keesaan Allah SWT.",
      "Menjaga kemurnian niat ibadah hanya karena Allah SWT.",
    ],
    moralMessage: "Iman yang benar melahirkan ketenangan hati dan keberanian berbuat kebaikan.",
    facilitatorGuide:
      "Gunakan diskusi tanya jawab: sebutkan nikmat Allah di sekitar kita hari ini.",
    movementGuide: "",
    rightsInfo: "Modul Resmi Kurikulum Ilmu Islami PPG Magtim.",
    durationMinutes: 12,
    isReligiousContent: true,
    religiousVerificationLevel: "sumber_kuat",
    sources: [
      {
        id: "src-islam-01",
        contentId: "islam-01",
        sourceType: "quran",
        citationTitle: "Keesaan Allah SWT & Ibadah Hanya kepada-Nya",
        quranSurahAyat: "QS. Al-Ikhlas: 1–4 & QS. Al-Fatihah: 5",
        hadisNarratorAndQuality:
          "HR. Bukhari no. 2856 (Hak Allah atas hamba-Nya adalah menyembah-Nya dan tidak menyekutukan-Nya)",
        reliabilityNote: "Dalil qath'i Al-Qur'an dan hadis shahih.",
        url: "",
      },
    ],
    media: [],
  }),
  makePublishedBase({
    id: "islam-02",
    slug: "rukun-iman-dan-rukun-islam",
    title: "2–3. Rukun Iman (6) & Rukun Islam (5) Lengkap",
    description:
      "Penjelasan terstruktur 6 Rukun Iman dan 5 Rukun Islam sebagai fondasi amal muslim.",
    pillar: "ilmu_islami",
    categoryId: "cat-islam-aqidah",
    subType: "article",
    targetUsers: ["Generus", "MT", "MS", "Umum"],
    ageGroup: "semua",
    difficulty: "pemula",
    bodyMarkdown:
      "RUKUN IMAN (6 Perkara): (1) Iman kepada Allah, (2) Iman kepada Malaikat-malaikat-Nya, (3) Iman kepada Kitab-kitab-Nya, (4) Iman kepada Rasul-rasul-Nya, (5) Iman kepada Hari Akhir, (6) Iman kepada Qada dan Qadar (ketetapan baik maupun buruk).\n\nRUKUN ISLAM (5 Perkara): (1) Mengucapkan dua kalimat syahadat, (2) Mendirikan sholat lima waktu, (3) Menunaikan zakat, (4) Berpuasa di bulan Ramadan, (5) Menunaikan ibadah haji bagi yang mampu.",
    learningObjectives: [
      "Menyebutkan 6 Rukun Iman dan 5 Rukun Islam secara urut.",
      "Membedakan aspek keyakinan hati (Iman) dan amal lahiriah (Islam).",
    ],
    moralMessage: "Iman dan amal ibadah harus berjalan beriringan dalam kehidupan Generus.",
    facilitatorGuide: "",
    movementGuide: "",
    rightsInfo: "Modul Ilmu Islami PPG Magtim.",
    durationMinutes: 15,
    isReligiousContent: true,
    religiousVerificationLevel: "sumber_kuat",
    sources: [
      {
        id: "src-islam-02",
        contentId: "islam-02",
        sourceType: "hadis",
        citationTitle: "Hadis Jibril tentang Rukun Iman & Rukun Islam",
        quranSurahAyat: "QS. Al-Baqarah: 177 & 285",
        hadisNarratorAndQuality: "HR. Muslim no. 8 & HR. Bukhari no. 8 (Shahih)",
        reliabilityNote: "Sumber shahih utama.",
        url: "",
      },
    ],
    media: [],
  }),
  makePublishedBase({
    id: "islam-03",
    slug: "kisah-25-nabi-rasul-sirah-nabi-dan-sahabat",
    title: "4–6. Ringkasan 25 Nabi & Rasul, Sirah Nabi Muhammad SAW & Sahabat",
    description:
      "Peta ringkas 25 Nabi yang disebut dalam Al-Qur'an, fase dakwah Rasulullah SAW, dan teladan Khulafaur Rasyidin.",
    pillar: "ilmu_islami",
    categoryId: "cat-islam-sirah",
    subType: "article",
    targetUsers: ["Generus", "MT", "MS", "Umum"],
    ageGroup: "pra_remaja",
    difficulty: "menengah",
    bodyMarkdown:
      "Al-Qur'an menyebut 25 Nabi dan Rasul mulai dari Nabi Adam AS hingga Nabi Muhammad SAW sebagai penutup para nabi (Khatamun Nabiyyin). Di antara mereka terdapat 5 Rasul Ulul Azmi yang memiliki ketabahan luar biasa: Nuh AS, Ibrahim AS, Musa AS, Isa AS, dan Muhammad SAW. Dalam sirah Nabi Muhammad SAW, pembinaan dimulai dari penguatan akidah di Makkah (13 tahun) dan pembangunan masyarakat madani yang adil serta persaudaraan di Madinah (10 tahun), diteruskan oleh para sahabat utama seperti Abu Bakar Ash-Shiddiq RA, Umar bin Khattab RA, Utsman bin Affan RA, dan Ali bin Abi Thalib RA.",
    learningObjectives: [
      "Mengenal garis besar perjalanan dakwah 25 Nabi & Rasul.",
      "Membedakan periode dakwah Makkah dan Madinah.",
    ],
    moralMessage:
      "Dakwah yang berhasil selalu dibangun di atas ilmu, kesabaran, akhlak mulia, dan persatuan.",
    facilitatorGuide: "",
    movementGuide: "",
    rightsInfo: "Modul Ilmu Islami PPG Magtim.",
    durationMinutes: 18,
    isReligiousContent: true,
    religiousVerificationLevel: "sumber_kuat",
    sources: [
      {
        id: "src-islam-03",
        contentId: "islam-03",
        sourceType: "quran",
        citationTitle: "Para Rasul dalam Al-Qur'an & Penutup Para Nabi",
        quranSurahAyat: "QS. Al-An'am: 83–86 & QS. Al-Ahzab: 40",
        hadisNarratorAndQuality: "",
        reliabilityNote:
          "Terverifikasi langsung dari nash Al-Qur'an; kisah non-Al-Qur'an ditandai terpisah bila dicantumkan.",
        url: "",
      },
    ],
    media: [],
  }),
  makePublishedBase({
    id: "islam-04",
    slug: "akhlakul-karimah-adab-orang-tua-guru-doa",
    title: "7–10. Akhlakul Karimah, Adab Orang Tua & Guru, serta Doa Harian",
    description:
      "Penerapan 6 Tabiat Luhur, adab birrul walidain, memuliakan guru/mubaligh, dan kumpulan doa harian shahih.",
    pillar: "ilmu_islami",
    categoryId: "cat-islam-akhlak",
    subType: "article",
    targetUsers: ["Generus", "MT", "MS", "Umum"],
    ageGroup: "semua",
    difficulty: "pemula",
    bodyMarkdown:
      "• Akhlakul Karimah (6 Tabiat Luhur): Jujur, Amanah, Mujhid-Muzhid (hemat & bersungguh-sungguh), Rukun, Kompak, dan Kerjasama yang baik.\n• Adab kepada Orang Tua: Berkata lemah lembut (tidak berkata 'ah'), mentaati perintah baik, serta mendoakan keduanya.\n• Adab kepada Guru/Pembina: Mendengarkan saat majelis, mengucapkan salam, mencatat ilmu, dan menjaga sopan santun.\n• Doa Sehari-hari: Doa kedua orang tua (Rabbighfirli waliwalidayya...), doa sebelum tidur (Bismika Allahumma amutu wa ahya), doa keluar rumah (Bismillahi tawakkaltu 'alallah...).",
    learningObjectives: [
      "Mempraktikkan adab berbicara sopan kepada orang tua dan guru.",
      "Menghafal minimal 3 doa harian beserta artinya.",
    ],
    moralMessage: "Ilmu yang berkah selalu diawali dengan adab yang luhur.",
    facilitatorGuide: "",
    movementGuide: "",
    rightsInfo: "Modul Ilmu Islami PPG Magtim.",
    durationMinutes: 14,
    isReligiousContent: true,
    religiousVerificationLevel: "sumber_kuat",
    sources: [
      {
        id: "src-islam-04",
        contentId: "islam-04",
        sourceType: "quran",
        citationTitle: "Berbakti kepada Orang Tua & Akhlak Mulia",
        quranSurahAyat: "QS. Al-Isra: 23–24 & QS. Luqman: 14",
        hadisNarratorAndQuality:
          "HR. Bukhari no. 6324 & HR. Abu Dawud no. 5095 (Doa harian shahih)",
        reliabilityNote: "Ayat Al-Qur'an dan hadis shahih.",
        url: "",
      },
    ],
    media: [],
  }),
  makePublishedBase({
    id: "islam-05",
    slug: "fikih-ibadah-alquran-hijaiyah-dan-peradaban",
    title: "11–14. Fikih Ibadah Dasar, Pengenalan Al-Qur'an, Hijaiyah & Peradaban Islam",
    description:
      "Tata cara thaharah & sholat dasar, mengenal struktur Al-Qur'an (30 Juz, 114 Surah), huruf Hijaiyah, dan kontribusi peradaban Islam.",
    pillar: "ilmu_islami",
    categoryId: "cat-islam-ibadah",
    subType: "article",
    targetUsers: ["Generus", "MT", "MS", "Pengurus", "Umum"],
    ageGroup: "semua",
    difficulty: "pemula",
    bodyMarkdown:
      "1. Fikih Ibadah Dasar: Syarat sah sholat meliputi suci dari hadas (wudhu/tayammum) dan najis, menutup aurat, menghadap kiblat, dan masuk waktu sholat.\n2. Pengenalan Al-Qur'an: Al-Qur'an terdiri dari 30 Juz, 114 Surah (Makkiyah dan Madaniyah), dimulai dari Surah Al-Fatihah dan diakhiri Surah An-Nas.\n3. Huruf Hijaiyah: Terdiri dari 28–29 huruf pokok (Alif hingga Ya) sebagai dasar membaca Al-Qur'an dengan tartil.\n4. Sejarah Peradaban Islam: Dari masa Khulafaur Rasyidin hingga berkembangnya pusat-pusat keilmuan Islam (Bayt al-Hikmah) yang melahirkan ilmuwan muslim di bidang matematika, kedokteran, dan astronomi dengan landasan iman dan adab keilmuan.",
    learningObjectives: [
      "Memahami urutan wudhu dan syarat sah sholat lima waktu.",
      "Mengenal struktur umum Al-Qur'an dan kontribusi peradaban Islam bagi ilmu pengetahuan.",
    ],
    moralMessage:
      "Umat Islam adalah umat yang mencintai kebersihan, keteraturan ibadah, dan ilmu pengetahuan.",
    facilitatorGuide: "",
    movementGuide: "",
    rightsInfo: "Modul Ilmu Islami PPG Magtim.",
    durationMinutes: 16,
    isReligiousContent: true,
    religiousVerificationLevel: "sumber_kuat",
    sources: [
      {
        id: "src-islam-05",
        contentId: "islam-05",
        sourceType: "quran",
        citationTitle: "Perintah Wudhu, Sholat, dan Membaca Al-Qur'an dengan Tartil",
        quranSurahAyat: "QS. Al-Maidah: 6, QS. Al-Muzzammil: 4, QS. Al-Alaq: 1–5",
        hadisNarratorAndQuality:
          "HR. Bukhari no. 135 & HR. Muslim no. 224 (Bersuci adalah setengah dari iman / syarat diterimanya sholat)",
        reliabilityNote: "Sumber primer Al-Qur'an dan hadis shahih.",
        url: "",
      },
    ],
    media: [],
  }),
];
