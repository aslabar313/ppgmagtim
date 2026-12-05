// ============================================================================
// SEED CONTENT PART 2: UPGRADE SKILL (7 KATEGORI), AKADEMI WIRAUSAHA (7 LEVEL),
// BANK SOAL 10 GAME, LEARNING PATHS, TUGAS PRAKTIK & TANTANGAN MINGGUAN
// ============================================================================

import type {
  LearningAssignmentRecord,
  LearningChallengeRecord,
  LearningContentRecord,
  LearningPathRecord,
  LearningQuizRecord,
} from "./types";

const BASE_TIME = "2026-12-01T08:00:00.000Z";

function makePublished(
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
    reviewNotes: "Disetujui tim kurikulum PPG Magtim.",
    publishedAt: BASE_TIME,
    archivedAt: null,
    viewCount: 35,
    aiAssistedDraft: false,
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
  };
}

export const SKILL_AND_WIRAUSAHA_CONTENTS: LearningContentRecord[] = [
  // ==========================================================================
  // UPGRADE SKILL (7 KATEGORI WAJIB + LATIHAN PRAKTIK)
  // ==========================================================================
  makePublished({
    id: "skill-01",
    slug: "public-speaking-dan-mengajar-pengajian",
    title: "Public Speaking: Kepercayaan Diri, Artikulasi & Menyampaikan Pengajian",
    description:
      "Teknik dasar berbicara di depan umum, storytelling, bahasa tubuh, mengelola diskusi, dan berbicara di depan anak-anak.",
    pillar: "upgrade_skill",
    categoryId: "cat-skill-speaking",
    subType: "skill_module",
    targetUsers: ["Generus", "MT", "MS", "Pengurus"],
    ageGroup: "mt_ms",
    difficulty: "pemula",
    bodyMarkdown:
      "Public speaking bagi mubaligh dan Generus bukan sekadar berbicara lancar, melainkan menyampaikan pesan yang jelas, menyentuh hati, dan mudah dipahami audiens.\n\n• Fondasi Utama: Niat ikhlas, persiapan materi (Pembuka - 3 Poin Inti - Penutup), pernapasan tenang.\n• Artikulasi & Intonasi: Lafalkan huruf dengan jelas (tidak terburu-buru), gunakan variasi nada saat menekankan pesan penting.\n• Bahasa Tubuh & Kontak Mata: Berdiri tegak rileks, sapu pandangan ke seluruh peserta, dan gunakan gestur tangan yang wajar.\n• Berbicara di Depan Anak-Anak: Gunakan kalimat pendek, suara ekspresif, pertanyaan pemantik, dan ilustrasi visual.",
    learningObjectives: [
      "Menyusun kerangka materi 3–5 menit secara terstruktur.",
      "Mempraktikkan variasi intonasi, kontak mata, dan sesi tanya jawab.",
    ],
    moralMessage:
      "Kata-kata yang disampaikan dengan persiapan matang dan ketulusan lebih mudah diterima oleh hati.",
    facilitatorGuide:
      "Arahkan peserta melakukan latihan 3 menit menggunakan modul Praktik Public Speaking.",
    movementGuide: "",
    rightsInfo: "Modul Pengembangan Kompetensi PPG Magtim.",
    durationMinutes: 20,
    isReligiousContent: false,
    religiousVerificationLevel: "none",
    practicePrompt:
      "Susun kerangka materi 3 menit (Pembuka, 2 Poin Inti, Penutup + 1 pertanyaan diskusi) untuk audiens Caberawit atau Muda-mudi.",
    sources: [
      {
        id: "src-skill-01",
        contentId: "skill-01",
        sourceType: "referensi_umum",
        citationTitle: "Panduan Komunikasi Publik & Pedagogi Mubaligh PPG Magtim",
        quranSurahAyat:
          "QS. Thaha: 25–28 (Doa Nabi Musa AS memohon kelapangan dada dan kelancaran lisan)",
        hadisNarratorAndQuality: "",
        reliabilityNote: "Referensi keterampilan komunikasi.",
        url: "",
      },
    ],
    media: [],
  }),
  makePublished({
    id: "skill-02",
    slug: "manajemen-waktu-produktif",
    title: "Manajemen Waktu: Prioritas, Jadwal Mingguan & Evaluasi Produktivitas",
    description:
      "Mengatur prioritas (Penting vs Mendesak), membuat jadwal belajar & kegiatan dakwah, disiplin target, dan evaluasi harian.",
    pillar: "upgrade_skill",
    categoryId: "cat-skill-time",
    subType: "skill_module",
    targetUsers: ["Generus", "MT", "MS", "Pengurus"],
    ageGroup: "muda_mudi",
    difficulty: "pemula",
    bodyMarkdown:
      "Mubaligh dan Generus memiliki banyak amanah: ibadah, sekolah/kuliah/kerja, serta pembinaan kelompok.\n\n• Matriks Prioritas: Pisahkan tugas Penting-Mendesak, Penting-Terjadwal (seperti persiapan mengajar & belajar), dan Kurang Penting.\n• Time Blocking Mingguan: Tetapkan jam tetap untuk persiapan materi, murojaah, istirahat, dan evaluasi.\n• Evaluasi Akhir Pekan: Cek target mana yang tercapai dan apa penghambat terbesar (misal distraksi gawai).",
    learningObjectives: [
      "Memetakan prioritas mingguan ke dalam 4 kuadran.",
      "Menyusun jadwal mingguan yang realistis dan seimbang.",
    ],
    moralMessage: "Menjaga waktu adalah wujud amanah terhadap nikmat umur dan kesempatan berkarya.",
    facilitatorGuide: "",
    movementGuide: "",
    rightsInfo: "Modul Upgrade Skill PPG Magtim.",
    durationMinutes: 15,
    isReligiousContent: false,
    religiousVerificationLevel: "none",
    practicePrompt:
      "Buat daftar 5 aktivitas utama pekan ini, beri label prioritas (Tinggi/Sedang/Rendah), dan tentukan jam pelaksanaannya.",
    sources: [
      {
        id: "src-skill-02",
        contentId: "skill-02",
        sourceType: "referensi_umum",
        citationTitle: "Kerangka Produktivitas & Manajemen Waktu Pelajar/Pembina",
        quranSurahAyat: "QS. Al-Asr: 1–3",
        hadisNarratorAndQuality: "",
        reliabilityNote: "Referensi umum manajemen diri.",
        url: "",
      },
    ],
    media: [],
  }),
  makePublished({
    id: "skill-03",
    slug: "psikologi-perkembangan-dan-pembinaan-generus",
    title: "Psikologi Perkembangan & Pembinaan Generus (Dengan Batas Kewenangan Pembina)",
    description:
      "Memahami tahap perkembangan anak & remaja, emosi, empati, motivasi belajar, kesulitan belajar, dan kapan merujuk ke tenaga profesional.",
    pillar: "upgrade_skill",
    categoryId: "cat-skill-psikologi",
    subType: "skill_module",
    targetUsers: ["MT", "MS", "Pengurus"],
    ageGroup: "mt_ms",
    difficulty: "menengah",
    bodyMarkdown:
      "PENTING — BATAS KEWENANGAN PEMBINA:\nMateri ini disusun sebagai bekal edukatif pembinaan Generus. MT, MS, dan Pengurus BUKAN psikolog maupun tenaga medis, sehingga DILARANG melakukan diagnosis gangguan psikologis atau mengklaim dapat menggantikan tenaga profesional.\n\n• Tahap Perkembangan Anak (Caberawit): Belajar konkret lewat bermain, cerita, dan teladan visual; rentang fokus singkat (10–15 menit).\n• Tahap Remaja (Pra Remaja & Muda-mudi): Pencarian jati diri, sensitif terhadap penilaian teman sebaya, butuh didengar tanpa langsung dihakimi.\n• Komunikasi Empatik & Membangun Kepercayaan: Dengarkan aktif, validasi perasaan tanpa membenarkan perilaku keliru, jaga kerahasiaan masalah pribadi anak.\n• Mengenali Kesulitan Belajar & Konflik Sederhana: Bedakan antara kurang paham materi, kelelahan, atau dinamika kelompok.\n• Tanda Membutuhkan Bantuan Profesional: Penarikan diri ekstrem berkepanjangan, perubahan emosi drastis yang mengganggu aktivitas harian, atau indikasi bahaya diri/kekerasan — segera komunikasikan dengan orang tua dan rujuk ke psikolog/konselor/dokter profesional.",
    learningObjectives: [
      "Menyesuaikan metode mengajar dengan tahap perkembangan anak dan remaja.",
      "Memahami batas tegas kewenangan pembina dan alur rujukan ke profesional.",
    ],
    moralMessage:
      "Mendampingi Generus dengan kasih sayang, empati, dan kehati-hatian menjaga keselamatan anak.",
    facilitatorGuide:
      "Tegaskan di awal sesi bahwa modul ini adalah panduan pedagogi-edukatif, bukan alat diagnosis klinis.",
    movementGuide: "",
    rightsInfo: "Modul Pembinaan Edukatif PPG Magtim (terinspirasi prinsip Life Skills UNICEF).",
    durationMinutes: 25,
    isReligiousContent: false,
    religiousVerificationLevel: "none",
    practicePrompt:
      "Tuliskan studi kasus pendek: seorang remaja menjadi pendiam di kelompok. Langkah komunikasi empatik apa yang Anda lakukan dan kapan Anda melibatkan orang tua/profesional?",
    sources: [
      {
        id: "src-skill-03",
        contentId: "skill-03",
        sourceType: "referensi_umum",
        citationTitle: "UNICEF Life Skills Education & Panduan Perlindungan Anak dalam Pembinaan",
        quranSurahAyat: "",
        hadisNarratorAndQuality: "",
        reliabilityNote: "Pendekatan edukatif non-klinis dengan batas kewenangan pembina.",
        url: "",
      },
    ],
    media: [],
  }),
  makePublished({
    id: "skill-04",
    slug: "kepemimpinan-komunikasi-dan-manajemen-kegiatan",
    title: "Kepemimpinan, Komunikasi Asertif, Kerja Sama & Manajemen Kegiatan",
    description:
      "Pengambilan keputusan, problem solving, delegasi tugas, penyelesaian konflik, koordinasi tim, serta perencanaan & anggaran kegiatan.",
    pillar: "upgrade_skill",
    categoryId: "cat-skill-lead",
    subType: "skill_module",
    targetUsers: ["Generus", "MT", "MS", "Pengurus"],
    ageGroup: "mt_ms",
    difficulty: "menengah",
    bodyMarkdown:
      "• Kepemimpinan & Problem Solving: Pemimpin melayani tim dengan keteladanan, memetakan akar masalah sebelum memutuskan, dan mendelegasikan tugas sesuai kapasitas anggota.\n• Komunikasi Asertif & Penyelesaian Konflik: Sampaikan pendapat secara jujur, sopan, dan fokus pada solusi ('Saya merasa...' bukan menyalahkan), serta aktif mendengar pihak lain.\n• Manajemen Kegiatan PPG: Rancang tujuan kegiatan -> bagi kepanitiaan jelas -> susun timeline mundur (H-30, H-7, Hari H) -> siapkan rencana anggaran realistis -> lakukan evaluasi pasca-kegiatan.",
    learningObjectives: [
      "Merancang susunan panitia, jadwal, dan anggaran sederhana kegiatan kelompok/desa.",
      "Menerapkan komunikasi asertif dalam menyelesaikan perbedaan pendapat.",
    ],
    moralMessage:
      "Musyawarah yang tertib dan pembagian amanah yang adil memperkuat kekompakan organisasi.",
    facilitatorGuide: "",
    movementGuide: "",
    rightsInfo: "Modul Upgrade Skill PPG Magtim.",
    durationMinutes: 22,
    isReligiousContent: false,
    religiousVerificationLevel: "none",
    practicePrompt:
      "Rancang mini-proposal 1 kegiatan kelompok (Tujuan, Pembagian 4 Peran Tim, Timeline 3 Tahap, dan Estimasi Biaya Sederhana).",
    sources: [
      {
        id: "src-skill-04",
        contentId: "skill-04",
        sourceType: "referensi_umum",
        citationTitle: "Panduan Kepemimpinan, Kolaborasi & Tata Kelola Kegiatan PPG Magtim",
        quranSurahAyat: "",
        hadisNarratorAndQuality: "",
        reliabilityNote: "Referensi keterampilan organisasi & life skills.",
        url: "",
      },
    ],
    media: [],
  }),
  makePublished({
    id: "skill-05",
    slug: "literasi-digital-dan-ai-bertanggung-jawab",
    title: "Literasi Digital: Keamanan Akun, Anti-Hoaks & Pemanfaatan AI Bertanggung Jawab",
    description:
      "Etika bermedia sosial, perlindungan data pribadi anak, verifikasi informasi, dan batas penggunaan AI untuk materi pembinaan.",
    pillar: "upgrade_skill",
    categoryId: "cat-skill-digital",
    subType: "skill_module",
    targetUsers: ["Generus", "MT", "MS", "Pengurus", "Umum"],
    ageGroup: "semua",
    difficulty: "pemula",
    bodyMarkdown:
      "• Etika & Keamanan Digital: Jaga kata sandi, jangan bagikan data pribadi atau foto anak tanpa izin orang tua/wali, serta bersikap santun di grup komunikasi.\n• Verifikasi Informasi (Cek Fakta): Periksa sumber berita, tanggal, konteks kutipan, dan jangan meneruskan pesan berantai sebelum terverifikasi.\n• Pemanfaatan AI Secara Bertanggung Jawab: AI boleh membantu merapikan draft rencana belajar atau ide latihan, tetapi TIDAK BOLEH dijadikan sumber tunggal fakta agama atau menggantikan pemeriksaan reviewer yang berkompeten.",
    learningObjectives: [
      "Menerapkan prinsip cek fakta (Saring Sebelum Sharing) terhadap informasi keagamaan dan sosial.",
      "Menggunakan AI hanya sebagai asisten draft yang tetap diaudit manusia.",
    ],
    moralMessage:
      "Kecerdasan digital harus diiringi kejujuran, kehati-hatian menjaga amanah data, dan tanggung jawab moral.",
    facilitatorGuide: "",
    movementGuide: "",
    rightsInfo: "Modul Literasi Digital PPG Magtim.",
    durationMinutes: 15,
    isReligiousContent: false,
    religiousVerificationLevel: "none",
    practicePrompt:
      "Tuliskan 3 langkah cek fakta yang wajib dilakukan sebelum membagikan kutipan hadis atau berita viral di grup WhatsApp kelompok.",
    sources: [
      {
        id: "src-skill-05",
        contentId: "skill-05",
        sourceType: "referensi_umum",
        citationTitle: "Panduan Etika Digital, Keamanan Data Anak & Tata Kelola AI PPG Magtim",
        quranSurahAyat: "QS. Al-Hujurat: 6 (Tabayyun terhadap informasi)",
        hadisNarratorAndQuality: "",
        reliabilityNote: "Pedoman tabayyun dan keamanan digital.",
        url: "",
      },
    ],
    media: [],
  }),

  // ==========================================================================
  // AKADEMI WIRAUSAHA (7 LEVEL KURIKULUM LENGKAP)
  // ==========================================================================
  makePublished({
    id: "wira-01",
    slug: "wirausaha-level-1-mindset",
    title: "Level 1 — Mindset Kewirausahaan & Etika Bisnis Islami",
    description:
      "Mengenal jiwa wirausaha, tanggung jawab, kreativitas, disiplin, keberanian mencoba terukur, dan etika kejujuran.",
    pillar: "wirausaha",
    categoryId: "cat-wirausaha-kurikulum",
    subType: "entrepreneur_lesson",
    targetUsers: ["Generus", "MT", "MS", "Pengurus", "Umum"],
    ageGroup: "muda_mudi",
    difficulty: "pemula",
    bodyMarkdown:
      "Kewirausahaan bukan semata mencari keuntungan, melainkan menyelesaikan masalah orang lain melalui produk/jasa yang bermanfaat secara jujur dan amanah. Sikap inti wirausahawan Generus: disiplin waktu, berani memulai dari skala kecil, mencatat setiap rupiah secara rapi, tidak menipu takaran atau kualitas, dan mau belajar dari kegagalan.",
    learningObjectives: ["Memahami perbedaan pola pikir konsumtif dan produktif-amanah."],
    moralMessage:
      "Berdagang dengan jujur dan amanah merupakan jalan kemandirian ekonomi yang mulia.",
    facilitatorGuide: "",
    movementGuide: "",
    rightsInfo:
      "Kurikulum Akademi Wirausaha PPG Magtim (mengacu prinsip umum edukasi bisnis seperti ILO SIYB tanpa menyalin teks berhak cipta).",
    durationMinutes: 12,
    isReligiousContent: false,
    religiousVerificationLevel: "none",
    sources: [
      {
        id: "src-wira-01",
        contentId: "wira-01",
        sourceType: "referensi_umum",
        citationTitle: "Prinsip Dasar Kewirausahaan (Referensi Konsep ILO SIYB & Nilai Amanah PPG)",
        quranSurahAyat: "",
        hadisNarratorAndQuality: "",
        reliabilityNote: "Konten disusun mandiri untuk pembinaan kemandirian Generus.",
        url: "",
      },
    ],
    media: [],
  }),
  makePublished({
    id: "wira-02",
    slug: "wirausaha-level-2-dan-3-ide-produk",
    title: "Level 2 & 3 — Menemukan Ide Usaha, Pelanggan, Produk & Nilai Jual",
    description:
      "Mengenali kebutuhan pasar sekitar, memetakan masalah pelanggan, memilih produk/jasa, dan menghitung kebutuhan bahan.",
    pillar: "wirausaha",
    categoryId: "cat-wirausaha-kurikulum",
    subType: "entrepreneur_lesson",
    targetUsers: ["Generus", "MT", "MS", "Pengurus", "Umum"],
    ageGroup: "muda_mudi",
    difficulty: "pemula",
    bodyMarkdown:
      "• Level 2 (Menemukan Ide Usaha): Amati kebutuhan harian di lingkungan Magetan Timur (misal minuman sehat setelah pengajian, camilan bersih, jasa desain poster kegiatan). Tentukan siapa target pelanggan dan masalah apa yang dipecahkan.\n• Level 3 (Produk & Layanan): Tentukan standar kualitas bahan, hitung kebutuhan bahan per batch produksi, dan ciptakan nilai jual pembeda (kemasan rapi, rasa konsisten, pelayanan ramah).",
    learningObjectives: [
      "Merumuskan 1 ide usaha beserta target pelanggan dan nilai pembedanya.",
      "Menyusun daftar kebutuhan bahan baku untuk 1 batch produksi.",
    ],
    moralMessage: "Ide usaha terbaik dimulai dari kebutuhan nyata di sekitar kita.",
    facilitatorGuide: "",
    movementGuide: "",
    rightsInfo: "Kurikulum Akademi Wirausaha PPG Magtim.",
    durationMinutes: 15,
    isReligiousContent: false,
    religiousVerificationLevel: "none",
    sources: [],
    media: [],
  }),
  makePublished({
    id: "wira-03",
    slug: "wirausaha-level-4-manajemen-keuangan",
    title: "Level 4 — Manajemen Keuangan: Modal, HPP, Harga Jual, Laba & Arus Kas",
    description:
      "Memahami modal awal, biaya tetap vs biaya variabel, rumus HPP, penentuan harga jual sehat, dan pencatatan arus kas sederhana.",
    pillar: "wirausaha",
    categoryId: "cat-wirausaha-kurikulum",
    subType: "entrepreneur_lesson",
    targetUsers: ["Generus", "MT", "MS", "Pengurus", "Umum"],
    ageGroup: "muda_mudi",
    difficulty: "menengah",
    bodyMarkdown:
      "Banyak usaha kecil tutup bukan karena sepi pembeli, tetapi karena uang usaha tercampur uang pribadi dan salah menghitung Harga Pokok Penjualan (HPP).\n\n• Biaya Tetap (Fixed Cost): Biaya yang tidak berubah mengikuti jumlah produksi (sewa tempat, listrik dasar, kuota).\n• Biaya Variabel (Variable Cost): Biaya bahan baku dan kemasan per unit produk.\n• HPP per Unit = (Total Biaya Bahan + Kemasan) / Jumlah Produk Dihasilkan.\n• Arus Kas (Cashflow): Catat setiap uang masuk dan keluar harian; pisahkan kas usaha dari dompet pribadi. Catatan: seluruh angka latihan pada simulasi bukan transaksi nyata dan terpisah dari Kas PPG.",
    learningObjectives: [
      "Menghitung HPP, Break Even Point (BEP), dan margin keuntungan secara tepat.",
      "Membedakan laba akuntansi dengan ketersediaan uang tunai (arus kas).",
    ],
    moralMessage: "Pencatatan keuangan yang jujur dan tertib menjaga usaha tetap sehat dan amanah.",
    facilitatorGuide:
      "Ajak peserta langsung menguji rumus HPP & arus kas di Business Simulation Game.",
    movementGuide: "",
    rightsInfo: "Kurikulum Akademi Wirausaha PPG Magtim.",
    durationMinutes: 18,
    isReligiousContent: false,
    religiousVerificationLevel: "none",
    sources: [],
    media: [],
  }),
  makePublished({
    id: "wira-04",
    slug: "wirausaha-level-5-6-7-pemasaran-operasional-pengembangan",
    title: "Level 5–7 — Pemasaran, Operasional Stok & Strategi Pengembangan Usaha",
    description:
      "Branding, promosi terukur, pelayanan pelanggan, pengelolaan persediaan/stok, evaluasi bisnis, inovasi, dan manajemen risiko.",
    pillar: "wirausaha",
    categoryId: "cat-wirausaha-kurikulum",
    subType: "entrepreneur_lesson",
    targetUsers: ["Generus", "MT", "MS", "Pengurus", "Umum"],
    ageGroup: "muda_mudi",
    difficulty: "menengah",
    bodyMarkdown:
      "• Level 5 (Pemasaran): Bangun identitas produk (nama mudah diingat, foto jujur), manfaatkan media sosial dan testimoni pelanggan yang puas, serta jaga pelayanan purnajual.\n• Level 6 (Operasional): Kelola pembelian bahan tepat jumlah (hindari stok basi/menumpuk), jaga konsistensi kualitas, dan catat keluar-masuk persediaan.\n• Level 7 (Pengembangan Usaha): Lakukan evaluasi bulanan atas produk terlaris vs kurang laku, siapkan dana cadangan risiko, dan kembangkan usaha secara bertahap sesuai kapasitas modal.",
    learningObjectives: [
      "Menyusun rencana promosi hemat biaya tanpa menggerus modal kerja.",
      "Mengelola persediaan dan mengevaluasi risiko kelebihan stok.",
    ],
    moralMessage:
      "Pertumbuhan usaha yang berkelanjutan lahir dari mutu yang konsisten dan evaluasi yang jujur.",
    facilitatorGuide: "",
    movementGuide: "",
    rightsInfo: "Kurikulum Akademi Wirausaha PPG Magtim.",
    durationMinutes: 20,
    isReligiousContent: false,
    religiousVerificationLevel: "none",
    sources: [],
    media: [],
  }),
];

export const INITIAL_LEARNING_QUIZZES: LearningQuizRecord[] = [
  {
    id: "quiz-islami-dasar",
    contentId: "islam-02",
    title: "Kuis Ilmu Islami & Rukun Dasar (Terbuka Untuk Publik)",
    categorySlug: "islam-aqidah",
    ageGroup: "semua",
    difficulty: "pemula",
    timeLimitSeconds: 180,
    isPublic: true,
    status: "Published",
    createdBy: "kurikulum_daerah",
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
    questions: [
      {
        id: "q-isl-1",
        quizId: "quiz-islami-dasar",
        gameType: "pilihan_ganda",
        prompt: "Berapakah jumlah Rukun Islam yang wajib diketahui setiap muslim?",
        mediaHint: "🕌",
        options: ["4 perkara", "5 perkara", "6 perkara", "7 perkara"],
        correctAnswer: "5 perkara",
        explanation:
          "Berdasarkan HR. Bukhari no. 8 dan HR. Muslim, Rukun Islam berjumlah 5: Syahadat, Sholat, Zakat, Puasa Ramadan, dan Haji bagi yang mampu.",
        difficulty: "pemula",
        points: 10,
        sortOrder: 1,
      },
      {
        id: "q-isl-2",
        quizId: "quiz-islami-dasar",
        gameType: "tebak_tokoh",
        prompt:
          "Nabi manakah yang mendapat perintah Allah untuk membuat kapal besar dan mengajak kaumnya beriman dengan penuh kesabaran? (QS. Hud: 37)",
        mediaHint: "⛵",
        options: ["Nabi Nuh AS", "Nabi Dawud AS", "Nabi Sulaiman AS", "Nabi Yusuf AS"],
        correctAnswer: "Nabi Nuh AS",
        explanation:
          "Nabi Nuh AS diperintahkan Allah SWT membangun kapal di daratan dan menyelamatkan orang-orang beriman saat banjir besar tiba (QS. Hud: 36–48).",
        difficulty: "pemula",
        points: 10,
        sortOrder: 2,
      },
      {
        id: "q-isl-3",
        quizId: "quiz-islami-dasar",
        gameType: "benar_salah",
        prompt:
          "Gelar 'Al-Amin' yang diberikan penduduk Makkah kepada Nabi Muhammad SAW berarti orang yang paling dapat dipercaya dan jujur.",
        mediaHint: "✨",
        options: ["Benar", "Salah"],
        correctAnswer: "Benar",
        explanation:
          "Benar! Sejak sebelum diangkat menjadi Rasul, Nabi Muhammad SAW terkenal jujur dan amanah sehingga digelari Al-Amin.",
        difficulty: "pemula",
        points: 10,
        sortOrder: 3,
      },
      {
        id: "q-isl-4",
        quizId: "quiz-islami-dasar",
        gameType: "tebak_gambar",
        prompt:
          "Simbol 🕌 dan 🕋 berkaitan erat dengan Rukun Islam kedua dan kelima. Manakah pasangan ibadahnya yang paling tepat?",
        mediaHint: "🕌 🕋",
        options: ["Sholat dan Haji", "Zakat dan Puasa", "Puasa dan Sedekah", "Syahadat dan Adzan"],
        correctAnswer: "Sholat dan Haji",
        explanation:
          "Masjid adalah tempat menegakkan sholat berjamaah, sedangkan Ka'bah di Makkah adalah kiblat sholat serta pusat pelaksanaan ibadah Haji.",
        difficulty: "pemula",
        points: 10,
        sortOrder: 4,
      },
      {
        id: "q-isl-5",
        quizId: "quiz-islami-dasar",
        gameType: "puzzle_hijaiyah",
        prompt: "Huruf Hijaiyah manakah yang berbentuk seperti perahu dengan SATU titik di bawah?",
        mediaHint: "ب",
        options: ["Ba (ب)", "Ta (ت)", "Tsa (ث)", "Nun (ن)"],
        correctAnswer: "Ba (ب)",
        explanation:
          "Huruf Ba (ب) memiliki 1 titik di bawah. Ta (ت) memiliki 2 titik di atas, dan Tsa (ث) memiliki 3 titik di atas.",
        difficulty: "pemula",
        points: 10,
        sortOrder: 5,
      },
      {
        id: "q-isl-6",
        quizId: "quiz-islami-dasar",
        gameType: "susun_kisah",
        prompt: "Manakah urutan yang paling tepat dalam fase sirah Nabi Muhammad SAW?",
        mediaHint: "📜",
        options: [
          "Wahyu pertama di Gua Hira → Dakwah Makkah → Hijrah ke Madinah → Pembangunan Masjid Nabawi",
          "Hijrah ke Madinah → Wahyu pertama di Gua Hira → Dakwah Makkah → Pembangunan Masjid Nabawi",
          "Pembangunan Masjid Nabawi → Dakwah Makkah → Wahyu pertama → Hijrah",
          "Dakwah Makkah → Pembangunan Masjid Nabawi → Wahyu pertama → Hijrah",
        ],
        correctAnswer:
          "Wahyu pertama di Gua Hira → Dakwah Makkah → Hijrah ke Madinah → Pembangunan Masjid Nabawi",
        explanation:
          "Rasulullah SAW menerima wahyu pertama di Gua Hira, berdakwah di Makkah 13 tahun, lalu hijrah ke Madinah dan membangun Masjid Nabawi.",
        difficulty: "menengah",
        points: 15,
        sortOrder: 6,
      },
      {
        id: "q-isl-7",
        quizId: "quiz-islami-dasar",
        gameType: "cerdas_cermat",
        prompt:
          "Dalam QS. Al-Isra ayat 23, perintah akhlak apakah yang Allah tekankan setelah perintah hanya menyembah-Nya?",
        mediaHint: "💛",
        options: [
          "Berbuat baik kepada kedua orang tua (Birrul Walidain)",
          "Membangun rumah megah",
          "Mengumpulkan harta sebanyak-banyaknya",
          "Berdebat dengan teman",
        ],
        correctAnswer: "Berbuat baik kepada kedua orang tua (Birrul Walidain)",
        explanation:
          "QS. Al-Isra: 23 memerintahkan agar kita beribadah hanya kepada Allah dan berbuat baik sebaik-baiknya kepada ibu bapak.",
        difficulty: "pemula",
        points: 10,
        sortOrder: 7,
      },
      {
        id: "q-isl-8",
        quizId: "quiz-islami-dasar",
        gameType: "roda_ilmu",
        prompt:
          "Topik Roda Ilmu (Fikih): Manakah urutan awal wudhu yang benar setelah berniat dan membaca Bismillah?",
        mediaHint: "💧",
        options: [
          "Cuci telapak tangan → Berkumur → Membasuh wajah → Membasuh tangan hingga siku",
          "Membasuh kaki → Mengusap kepala → Membasuh wajah → Berkumur",
          "Mengusap kepala → Membasuh wajah → Berkumur → Cuci telapak tangan",
          "Membasuh tangan hingga siku → Cuci kaki → Berkumur → Membasuh wajah",
        ],
        correctAnswer:
          "Cuci telapak tangan → Berkumur → Membasuh wajah → Membasuh tangan hingga siku",
        explanation:
          "Rukun dan sunnah wudhu dimulai dengan niat, mencuci telapak tangan, berkumur/istinsyaq, membasuh wajah, lalu kedua tangan hingga siku (QS. Al-Maidah: 6).",
        difficulty: "pemula",
        points: 10,
        sortOrder: 8,
      },
      {
        id: "q-isl-9",
        quizId: "quiz-islami-dasar",
        gameType: "memory_match",
        prompt:
          "Pasangkan 6 Tabiat Luhur PPG dengan maknanya yang tepat: 'Mujhid-Muzhid' berarti...",
        mediaHint: "🧩",
        options: [
          "Bersungguh-sungguh dalam kebaikan serta hemat dan tidak boros",
          "Menunda-nunda tugas kelompok sampai akhir bulan",
          "Bekerja sendiri tanpa perlu musyawarah",
          "Membeli semua keinginan tanpa mencatat keuangan",
        ],
        correctAnswer: "Bersungguh-sungguh dalam kebaikan serta hemat dan tidak boros",
        explanation:
          "Mujhid-Muzhid adalah bagian dari 6 Tabiat Luhur: bersungguh-sungguh dan hidup hemat/qanaah.",
        difficulty: "menengah",
        points: 15,
        sortOrder: 9,
      },
      {
        id: "q-isl-10",
        quizId: "quiz-islami-dasar",
        gameType: "battle_quiz",
        prompt:
          "Tantangan Battle Quiz: Surah apakah dalam Al-Qur'an yang secara ringkas menegaskan kemurnian Tauhid dalam 4 ayat?",
        mediaHint: "📖",
        options: ["Surah Al-Ikhlas", "Surah Al-Fil", "Surah Al-Ma'un", "Surah Al-Kautsar"],
        correctAnswer: "Surah Al-Ikhlas",
        explanation:
          "Surah Al-Ikhlas (ayat 1–4) menegaskan bahwa Allah Maha Esa, tempat bergantung, tidak beranak dan tidak diperanakkan.",
        difficulty: "pemula",
        points: 15,
        sortOrder: 10,
      },
    ],
  },
];

export const INITIAL_LEARNING_PATHS: LearningPathRecord[] = [
  {
    id: "path-pemula",
    slug: "jalur-pemula",
    title: "Level 1: Pemula — Fondasi Ilmu & Adab Generus",
    description: "Mengenal Aqidah, Rukun Iman/Islam, Adab Harian, dan Kisah Teladan Nabi.",
    targetLevel: "Pemula",
    requiredContentIds: ["islam-01", "islam-02", "bcm-story-01"],
    requiredMinQuizScore: 60,
    requiresPractice: false,
    requiresMentorValidation: false,
    sortOrder: 1,
  },
  {
    id: "path-berkembang",
    slug: "jalur-berkembang",
    title: "Level 2: Berkembang — Pengamal Ibadah, Akhlak & BCM Dasar",
    description:
      "Menguasai fikih ibadah dasar, 6 Tabiat Luhur, literasi digital, dan permainan BCM.",
    targetLevel: "Berkembang",
    requiredContentIds: ["islam-04", "islam-05", "skill-05", "bcm-play-04"],
    requiredMinQuizScore: 70,
    requiresPractice: true,
    requiresMentorValidation: false,
    sortOrder: 2,
  },
  {
    id: "path-terampil",
    slug: "jalur-terampil",
    title: "Level 3: Terampil — Public Speaking, Manajemen Waktu & Wirausaha",
    description: "Terampil menyusun materi singkat, manajemen waktu, dan simulasi keuangan usaha.",
    targetLevel: "Terampil",
    requiredContentIds: ["skill-01", "skill-02", "wira-03"],
    requiredMinQuizScore: 75,
    requiresPractice: true,
    requiresMentorValidation: true,
    sortOrder: 3,
  },
  {
    id: "path-fasilitator",
    slug: "jalur-fasilitator",
    title: "Level 4: Fasilitator — Pembina BCM & Pengelola Kegiatan Generus",
    description:
      "Mampu membawakan BCM, menyusun Lesson Plan, dan memahami batas pembinaan anak/remaja.",
    targetLevel: "Fasilitator",
    requiredContentIds: ["skill-03", "skill-04", "bcm-story-02"],
    requiredMinQuizScore: 80,
    requiresPractice: true,
    requiresMentorValidation: true,
    sortOrder: 4,
  },
  {
    id: "path-mentor",
    slug: "jalur-mentor-pelatih",
    title: "Level 5: Mentor / Pelatih — Penggerak Kurikulum & Kaderisasi Daerah",
    description:
      "Kompetensi penuh membina MT/MS baru, mengevaluasi praktik, dan menjaga mutu dakwah PPG Magtim.",
    targetLevel: "Mentor/Pelatih",
    requiredContentIds: ["islam-03", "skill-01", "skill-03", "skill-04", "wira-04"],
    requiredMinQuizScore: 85,
    requiresPractice: true,
    requiresMentorValidation: true,
    sortOrder: 5,
  },
];

export const INITIAL_LEARNING_ASSIGNMENTS: LearningAssignmentRecord[] = [
  {
    id: "asg-public-speaking",
    title: "Praktik Public Speaking 3 Menit (Materi Pengajian Singkat)",
    description:
      "Susun naskah pembuka, 2 poin inti, dan penutup pengajian 3 menit. Lampiran rekaman video/audio bersifat OPSIONAL (tidak wajib).",
    pillar: "upgrade_skill",
    skillCategory: "Public Speaking",
    moduleContentId: "skill-01",
    requiresUpload: false,
    allowOptionalMedia: true,
    maxFileMb: 15,
    createdBy: "daerah1",
  },
  {
    id: "asg-bcm-story",
    title: "Praktik Rencana Pembelajaran & Bercerita BCM",
    description:
      "Buat rencana kegiatan BCM 30 menit (Permainan, Cerita, Menyanyi, Kuis) dan tuliskan refleksi cara penyampaiannya kepada Caberawit.",
    pillar: "bcm",
    skillCategory: "BCM & Storytelling",
    moduleContentId: "bcm-story-01",
    requiresUpload: false,
    allowOptionalMedia: true,
    maxFileMb: 15,
    createdBy: "daerah1",
  },
  {
    id: "asg-wirausaha-plan",
    title: "Presentasi Ide Bisnis & Evaluasi Simulasi Usaha",
    description:
      "Rangkum hasil simulasi pengelolaan usaha (HPP, target penjualan, perbaikan strategi) menjadi rencana usaha mini.",
    pillar: "wirausaha",
    skillCategory: "Akademi Wirausaha",
    moduleContentId: "wira-03",
    requiresUpload: false,
    allowOptionalMedia: true,
    maxFileMb: 10,
    createdBy: "daerah1",
  },
  {
    id: "asg-leadership-refleksi",
    title: "Tugas Kepemimpinan & Manajemen Kegiatan Kelompok",
    description:
      "Susun pembagian peran tim, timeline, dan rencana evaluasi untuk satu kegiatan pembinaan di kelompok.",
    pillar: "upgrade_skill",
    skillCategory: "Kepemimpinan",
    moduleContentId: "skill-04",
    requiresUpload: false,
    allowOptionalMedia: true,
    maxFileMb: 10,
    createdBy: "daerah1",
  },
];

export const INITIAL_LEARNING_CHALLENGES: LearningChallengeRecord[] = [
  {
    id: "chl-pekan-nabi",
    title: "Tantangan Pekan Ini: 1 Kisah Nabi & Pesan Moral",
    periodLabel: "Pekan 1 — Desember 2026",
    startDate: "2026-12-01",
    endDate: "2026-12-14",
    pillar: "bcm",
    instructions:
      "Baca salah satu kisah Nabi di Akademi BCM Cerita, lalu tuliskan 2 kalimat pesan moral dan 1 aksi kebaikan yang Anda praktikkan pekan ini.",
    maxPoints: 100,
    status: "ACTIVE",
    createdBy: "daerah1",
  },
  {
    id: "chl-speaking-3m",
    title: "Tantangan Public Speaking 3 Menit",
    periodLabel: "Pekan 1 — Desember 2026",
    startDate: "2026-12-01",
    endDate: "2026-12-14",
    pillar: "upgrade_skill",
    instructions:
      "Tulis naskah ringkas pembukaan + 1 kisah teladan berdurasi 3 menit dengan bahasa ramah remaja/anak.",
    maxPoints: 100,
    status: "ACTIVE",
    createdBy: "daerah1",
  },
  {
    id: "chl-ide-bisnis",
    title: "Tantangan Ide Bisnis & Manajemen Waktu",
    periodLabel: "Pekan 1 — Desember 2026",
    startDate: "2026-12-01",
    endDate: "2026-12-14",
    pillar: "wirausaha",
    instructions:
      "Jalankan 1 kali Business Simulation Game dan laporkan strategi terbaik Anda agar usaha surplus tanpa stok menumpuk.",
    maxPoints: 100,
    status: "ACTIVE",
    createdBy: "daerah1",
  },
];
