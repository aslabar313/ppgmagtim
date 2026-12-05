import React, { useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  BookOpen,
  CheckCircle2,
  Gamepad2,
  Music,
  ShieldCheck,
  Sparkles,
  Volume2,
  VolumeX,
} from "lucide-react";
import { speak, stopSpeaking } from "@/lib/speech";
import type {
  LearningContentRecord,
  RuangBelajarActor,
  RuangBelajarStore,
} from "@/lib/ruangBelajar/types";

interface AkademiBcmViewProps {
  store: RuangBelajarStore;
  actor: RuangBelajarActor;
  initialContentId?: string;
  onMarkRead: (contentId: string) => void;
}

const BCM_PLAY_ACTIVITIES = [
  {
    id: "tebak-rukun-islam",
    title: "Tebak Rukun Islam (5 Perkara)",
    age: "Caberawit (6–9 th)",
    prompt: "Manakah yang merupakan Rukun Islam ke-2 setelah mengucapkan dua kalimat syahadat?",
    options: ["Mendirikan Sholat 5 Waktu", "Membaca Buku Cerita", "Bermain Bola"],
    answer: "Mendirikan Sholat 5 Waktu",
    explanation:
      "Urutan Rukun Islam: (1) Syahadat, (2) Sholat, (3) Zakat, (4) Puasa Ramadan, (5) Haji bagi yang mampu.",
  },
  {
    id: "tebak-rukun-iman",
    title: "Tebak Rukun Iman (6 Perkara)",
    age: "Caberawit (6–10 th)",
    prompt: "Beriman kepada Malaikat Allah adalah Rukun Iman urutan keberapa?",
    options: ["Ke-2", "Ke-4", "Ke-6"],
    answer: "Ke-2",
    explanation:
      "Rukun Iman ke-1 kepada Allah, ke-2 kepada Malaikat-malaikat Allah, ke-3 kepada Kitab-kitab Allah.",
  },
  {
    id: "puzzle-hijaiyah",
    title: "Puzzle Huruf Hijaiyah",
    age: "Caberawit (4–8 th)",
    prompt: "Huruf Hijaiyah manakah yang punya TIGA titik di atas seperti mangkuk?",
    options: ["Tsa (ث)", "Ba (ب)", "Jim (ج)"],
    answer: "Tsa (ث)",
    explanation: "Ba (ب) = 1 titik di bawah, Ta (ت) = 2 titik di atas, Tsa (ث) = 3 titik di atas.",
  },
  {
    id: "cocok-nabi",
    title: "Mencocokkan Nama Nabi & Kisahnya",
    age: "Caberawit (7–11 th)",
    prompt:
      "Nabi siapakah yang mukjizatnya membelah lautan atas izin Allah saat menyelamatkan Bani Israil?",
    options: ["Nabi Musa AS", "Nabi Nuh AS", "Nabi Idris AS"],
    answer: "Nabi Musa AS",
    explanation:
      "Allah SWT memerintahkan Nabi Musa AS memukulkan tongkatnya ke laut sehingga terbelah (QS. Asy-Syu'ara: 63).",
  },
  {
    id: "adab-harian",
    title: "Permainan Adab Sehari-hari",
    age: "Caberawit (5–9 th)",
    prompt: "Sebelum makan dan minum dengan tangan kanan, doa singkat apa yang kita ucapkan?",
    options: ["Bismillahirrahmanirrahim", "Subhanallah saja lalu lari", "Langsung makan tanpa doa"],
    answer: "Bismillahirrahmanirrahim",
    explanation:
      "Rasulullah SAW mengajarkan anak-anak: baca Bismillah, makan dengan tangan kanan, dan ambil dari yang terdekat (HR. Bukhari & Muslim).",
  },
  {
    id: "urutan-wudhu",
    title: "Urutan Gerakan & Tata Cara Ibadah (Wudhu)",
    age: "Caberawit (6–10 th)",
    prompt:
      "Dalam wudhu (QS. Al-Maidah: 6), setelah membasuh muka dan kedua tangan sampai siku, bagian mana yang diusap?",
    options: ["Kepala", "Lutut", "Punggung"],
    answer: "Kepala",
    explanation:
      "Urutan rukun wudhu: Niat & basuh wajah → kedua tangan hingga siku → mengusap kepala → membasuh kedua kaki hingga mata kaki.",
  },
  {
    id: "susun-kata",
    title: "Susun Kata & Tebak Gambar Islami",
    age: "Caberawit (6–10 th)",
    prompt: "Simbol 🕌 + 📖 + 🤲 menggambarkan kegiatan apakah di TPQ Magtim?",
    options: [
      "Mengaji & berdoa di masjid bersama ustadz/mubaligh",
      "Berbelanja di pasar",
      "Tidur siang",
    ],
    answer: "Mengaji & berdoa di masjid bersama ustadz/mubaligh",
    explanation:
      "Masjid adalah tempat suci untuk sholat, mengaji Al-Qur'an, dan berdoa bersama dengan tertib.",
  },
];

export function AkademiBcmView({ store, initialContentId, onMarkRead }: AkademiBcmViewProps) {
  const bcmContents = useMemo(
    () => store.contents.filter((c) => c.pillar === "bcm" && c.status === "Published"),
    [store.contents],
  );

  const initialItem = bcmContents.find((c) => c.id === initialContentId);
  const [activeTab, setActiveTab] = useState<"bermain" | "cerita" | "menyanyi">(
    initialItem?.subType === "song"
      ? "menyanyi"
      : initialItem?.subType === "story"
        ? "cerita"
        : "bermain",
  );
  const [kidMode, setKidMode] = useState(true);
  const [selectedStoryId, setSelectedStoryId] = useState<string>(
    initialItem?.subType === "story"
      ? initialItem.id
      : bcmContents.find((c) => c.subType === "story")?.id || "",
  );
  const [isSpeaking, setIsSpeaking] = useState(false);

  // Interactive mini-game state
  const [activeActivityIdx, setActiveActivityIdx] = useState(0);
  const [selectedPlayOption, setSelectedPlayOption] = useState<string | null>(null);
  const [playScore, setPlayScore] = useState(0);

  // Story quiz state
  const [storyQuizAns, setStoryQuizAns] = useState<string | null>(null);

  const stories = useMemo(() => bcmContents.filter((c) => c.subType === "story"), [bcmContents]);
  const songs = useMemo(() => bcmContents.filter((c) => c.subType === "song"), [bcmContents]);
  const playGuides = useMemo(
    () => bcmContents.filter((c) => c.subType === "game_guide"),
    [bcmContents],
  );

  const activeStory: LearningContentRecord | undefined =
    stories.find((s) => s.id === selectedStoryId) || stories[0];

  const activeActivity = BCM_PLAY_ACTIVITIES[activeActivityIdx];

  const handleToggleSpeech = (text: string) => {
    if (isSpeaking) {
      stopSpeaking();
      setIsSpeaking(false);
    } else {
      speak(text, { rate: 0.92, pitch: 1.08, lang: "id-ID" });
      setIsSpeaking(true);
    }
  };

  return (
    <div className="space-y-4">
      {/* Kid-Friendly Warm Header */}
      <Card className="rounded-3xl border-amber-200 bg-gradient-to-r from-amber-50 via-orange-50 to-yellow-50 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <Badge className="bg-amber-500 text-slate-950 font-black text-[10px]">
              AKADEMI BCM — BERMAIN • CERITA • MENYANYI
            </Badge>
            <h3 className="text-lg font-black text-amber-950">
              Pusat Pembinaan Ceria Caberawit & Anak PPG Magtim
            </h3>
            <p className="text-xs text-amber-900/80 max-w-2xl">
              Dirancang ramah anak dengan navigasi sederhana, ilustrasi tematik, panduan pembawaan
              untuk MT/MS, dan sumber kisah yang terverifikasi.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {(
              [
                { id: "bermain", label: "Bermain", icon: <Gamepad2 className="w-4 h-4" /> },
                { id: "cerita", label: "Cerita", icon: <BookOpen className="w-4 h-4" /> },
                { id: "menyanyi", label: "Menyanyi", icon: <Music className="w-4 h-4" /> },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  stopSpeaking();
                  setIsSpeaking(false);
                  setActiveTab(t.id);
                }}
                className={`px-4 py-2 rounded-2xl text-xs font-black flex items-center gap-1.5 transition cursor-pointer ${
                  activeTab === t.id
                    ? "bg-amber-500 text-slate-950 shadow-sm"
                    : "bg-white border border-amber-200 text-amber-900 hover:bg-amber-100"
                }`}
              >
                {t.icon}
                {t.label}
              </button>
            ))}
          </div>
        </div>
      </Card>

      {/* A. BERMAIN */}
      {activeTab === "bermain" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <Card className="lg:col-span-7 rounded-3xl border-amber-200 p-5 space-y-4 bg-white">
            <div className="flex items-center justify-between">
              <div>
                <Badge className="bg-indigo-100 text-indigo-900 text-[10px]">
                  {activeActivity.age}
                </Badge>
                <h4 className="text-base font-black text-slate-900 mt-1">{activeActivity.title}</h4>
              </div>
              <Badge className="bg-emerald-100 text-emerald-900 text-xs font-black">
                Skor Latihan: {playScore}
              </Badge>
            </div>

            <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-sm font-bold text-slate-900">
              {activeActivity.prompt}
            </div>

            <div className="grid grid-cols-1 gap-2">
              {activeActivity.options.map((opt) => {
                const chosen = selectedPlayOption === opt;
                const isCorrect = opt === activeActivity.answer;
                return (
                  <button
                    key={opt}
                    type="button"
                    disabled={selectedPlayOption !== null}
                    onClick={() => {
                      setSelectedPlayOption(opt);
                      if (opt === activeActivity.answer) {
                        setPlayScore((s) => s + 10);
                        toast.success("MasyaAllah, jawaban benar! +10 poin");
                      } else {
                        toast.info("Belum tepat, yuk baca pembahasannya!");
                      }
                    }}
                    className={`p-3.5 rounded-2xl border text-left text-sm font-bold transition cursor-pointer ${
                      selectedPlayOption === null
                        ? "border-slate-200 hover:border-amber-400 hover:bg-amber-50"
                        : isCorrect
                          ? "border-emerald-500 bg-emerald-50 text-emerald-950"
                          : chosen
                            ? "border-rose-400 bg-rose-50 text-rose-900"
                            : "border-slate-200 opacity-60"
                    }`}
                  >
                    {opt}
                  </button>
                );
              })}
            </div>

            {selectedPlayOption && (
              <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-950 space-y-2">
                <div className="font-black">Pembahasan Jawaban:</div>
                <div>{activeActivity.explanation}</div>
                <Button
                  size="sm"
                  onClick={() => {
                    setSelectedPlayOption(null);
                    setActiveActivityIdx((i) => (i + 1) % BCM_PLAY_ACTIVITIES.length);
                  }}
                  className="bg-amber-500 hover:bg-amber-600 text-slate-950 font-black text-xs rounded-xl"
                >
                  Permainan Berikutnya →
                </Button>
              </div>
            )}
          </Card>

          <Card className="lg:col-span-5 rounded-3xl border-slate-200 p-4 space-y-2.5">
            <div className="text-xs font-black text-slate-900">
              Daftar Modul Bermain BCM ({playGuides.length} panduan + {BCM_PLAY_ACTIVITIES.length}{" "}
              aktivitas)
            </div>
            <div className="space-y-2">
              {BCM_PLAY_ACTIVITIES.map((act, idx) => (
                <button
                  key={act.id}
                  type="button"
                  onClick={() => {
                    setActiveActivityIdx(idx);
                    setSelectedPlayOption(null);
                  }}
                  className={`w-full text-left p-2.5 rounded-2xl border text-xs transition cursor-pointer ${
                    activeActivityIdx === idx
                      ? "border-amber-400 bg-amber-50 font-bold"
                      : "border-slate-100 hover:bg-slate-50"
                  }`}
                >
                  <div>{act.title}</div>
                  <div className="text-[10px] text-slate-500">{act.age}</div>
                </button>
              ))}
            </div>
            <div className="pt-2 border-t border-slate-100 space-y-1.5">
              {playGuides.map((g) => (
                <div key={g.id} className="p-2.5 rounded-xl bg-slate-50 text-[11px] space-y-1">
                  <div className="font-bold text-slate-900">{g.title}</div>
                  <div className="text-slate-600">Panduan MT/MS: {g.facilitatorGuide}</div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {/* B. CERITA */}
      {activeTab === "cerita" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-4 space-y-2">
            <Card className="rounded-3xl border-slate-200 p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black text-slate-900">
                  Perpustakaan Cerita Islami ({stories.length})
                </span>
                <label className="text-[11px] font-bold text-amber-800 flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={kidMode}
                    onChange={(e) => setKidMode(e.target.checked)}
                  />
                  Mode Anak
                </label>
              </div>
              <div className="space-y-1.5">
                {stories.map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => {
                      stopSpeaking();
                      setIsSpeaking(false);
                      setSelectedStoryId(st.id);
                      setStoryQuizAns(null);
                    }}
                    className={`w-full text-left p-3 rounded-2xl border text-xs transition cursor-pointer ${
                      activeStory?.id === st.id
                        ? "border-amber-400 bg-amber-50 font-bold"
                        : "border-slate-100 hover:bg-slate-50"
                    }`}
                  >
                    <div className="text-slate-900">{st.title}</div>
                    <div className="text-[10px] text-slate-500 mt-0.5">
                      Usia: {st.ageGroup} • {st.durationMinutes} menit
                    </div>
                  </button>
                ))}
              </div>
            </Card>
          </div>

          {activeStory && (
            <Card className="lg:col-span-8 rounded-3xl border-amber-200 p-5 space-y-4 bg-white">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap gap-1.5 mb-1">
                    <Badge className="bg-amber-100 text-amber-950 text-[10px]">
                      Usia: {activeStory.ageGroup}
                    </Badge>
                    <Badge className="bg-emerald-100 text-emerald-900 text-[10px]">
                      <ShieldCheck className="w-3 h-3 mr-1" />{" "}
                      {activeStory.religiousVerificationLevel}
                    </Badge>
                  </div>
                  <h4 className="text-lg font-black text-slate-900">{activeStory.title}</h4>
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      handleToggleSpeech(`${activeStory.title}. ${activeStory.bodyMarkdown}`)
                    }
                    className="rounded-xl text-xs font-bold border-amber-300"
                  >
                    {isSpeaking ? (
                      <>
                        <VolumeX className="w-4 h-4 mr-1" /> Hentikan Suara
                      </>
                    ) : (
                      <>
                        <Volume2 className="w-4 h-4 mr-1" /> Dengarkan Cerita
                      </>
                    )}
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => {
                      onMarkRead(activeStory.id);
                      toast.success("Cerita ditandai selesai dibaca!");
                    }}
                    className="bg-emerald-600 hover:bg-emerald-700 text-xs font-bold rounded-xl"
                  >
                    <CheckCircle2 className="w-4 h-4 mr-1" /> Tandai Selesai
                  </Button>
                </div>
              </div>

              {/* Friendly SVG/Emoji Illustration Scene */}
              <div className="p-4 rounded-2xl bg-gradient-to-r from-sky-50 via-amber-50 to-emerald-50 border border-amber-200/80 flex items-center gap-4">
                <div className="text-4xl shrink-0" aria-hidden="true">
                  {activeStory.illustrationKey === "noah-ark"
                    ? "⛵🌧️🌈"
                    : activeStory.illustrationKey === "makkah-light"
                      ? "🕋✨🕊️"
                      : activeStory.illustrationKey === "lantern-charity"
                        ? "🏮🤲💛"
                        : "🕌📖🌟"}
                </div>
                <div className="text-xs text-slate-700">
                  <strong>Ilustrasi Tema:</strong> {activeStory.description}
                </div>
              </div>

              <div
                className={`leading-relaxed text-slate-800 whitespace-pre-line ${
                  kidMode ? "text-base font-medium bg-amber-50/30 p-4 rounded-2xl" : "text-sm"
                }`}
              >
                {activeStory.bodyMarkdown}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-1">
                  <div className="font-black text-emerald-950">Pesan Moral</div>
                  <p className="text-emerald-900">{activeStory.moralMessage}</p>
                </div>
                <div className="p-3.5 rounded-2xl bg-sky-50 border border-sky-200 space-y-1">
                  <div className="font-black text-sky-950">Panduan MT / MS Membawakan Cerita</div>
                  <p className="text-sky-900">{activeStory.facilitatorGuide}</p>
                </div>
              </div>

              {/* Reference & Comprehension Check */}
              <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-xs space-y-1">
                <div className="font-black text-slate-900">Sumber & Referensi Terverifikasi</div>
                {activeStory.sources.map((src) => (
                  <div key={src.id} className="text-slate-700">
                    • <strong>{src.citationTitle}</strong>
                    {src.quranSurahAyat ? ` (${src.quranSurahAyat})` : ""}
                    {src.hadisNarratorAndQuality ? ` — ${src.hadisNarratorAndQuality}` : ""}
                  </div>
                ))}
              </div>

              {/* Quick Post-Story Quiz */}
              <div className="p-3.5 rounded-2xl bg-indigo-50/70 border border-indigo-200 text-xs space-y-2">
                <div className="font-black text-indigo-950">Pertanyaan Pemahaman Cerita:</div>
                <div className="text-indigo-900">
                  Apa pesan utama yang dapat langsung kita praktikkan dari kisah "
                  {activeStory.title}"?
                </div>
                <div className="flex flex-wrap gap-2">
                  {[
                    "Meneladani akhlak mulia, jujur, dan taat kepada Allah",
                    "Hanya membaca tanpa mempraktikkan di rumah",
                  ].map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => setStoryQuizAns(opt)}
                      className={`px-3 py-1.5 rounded-xl border font-bold cursor-pointer ${
                        storyQuizAns === opt
                          ? opt.startsWith("Meneladani")
                            ? "bg-emerald-600 text-white border-emerald-600"
                            : "bg-rose-100 text-rose-900 border-rose-300"
                          : "bg-white border-indigo-200 hover:bg-indigo-100"
                      }`}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
                {storyQuizAns && (
                  <div className="font-bold text-emerald-800">
                    {storyQuizAns.startsWith("Meneladani")
                      ? "Tepat sekali! Mari amalkan pesan kebaikan ini hari ini."
                      : "Kurang tepat — tujuan mendengar kisah adalah meneladani dan mengamalkannya."}
                  </div>
                )}
              </div>
            </Card>
          )}
        </div>
      )}

      {/* C. MENYANYI (NO FAKE AUDIO PLAYER BUTTONS!) */}
      {activeTab === "menyanyi" && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {songs.map((song) => {
            const playableAudio = song.media.find(
              (m) => m.mediaType === "audio" && m.isVerifiedPlayable && Boolean(m.url),
            );
            return (
              <Card key={song.id} className="rounded-3xl border-amber-200 p-5 space-y-3 bg-white">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <Badge className="bg-purple-100 text-purple-900 text-[10px]">
                      Usia: {song.ageGroup}
                    </Badge>
                    <h4 className="text-base font-black text-slate-900 mt-1">{song.title}</h4>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      onMarkRead(song.id);
                      toast.success("Aktivitas menyanyi dicatat!");
                    }}
                    className="text-xs rounded-xl"
                  >
                    <Sparkles className="w-3.5 h-3.5 mr-1" /> Selesai
                  </Button>
                </div>

                <div className="p-3.5 rounded-2xl bg-amber-50/60 border border-amber-200 text-xs text-slate-900 whitespace-pre-line font-medium leading-relaxed">
                  {song.bodyMarkdown}
                </div>

                {song.movementGuide && (
                  <div className="p-3 rounded-2xl bg-sky-50 border border-sky-200 text-xs text-sky-950">
                    <strong>Panduan Gerakan:</strong> {song.movementGuide}
                  </div>
                )}

                {playableAudio ? (
                  <div className="p-3 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-1">
                    <div className="text-[11px] font-bold text-emerald-900">
                      Audio Resmi Terverifikasi
                    </div>
                    <audio controls className="w-full" src={playableAudio.url}>
                      Browser Anda tidak mendukung pemutar audio.
                    </audio>
                  </div>
                ) : (
                  <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 text-[11px] text-slate-600">
                    Rekaman audio MP3 belum diunggah di server. MT/MS dapat memandu langsung dengan
                    lirik dan gerakan di atas (tanpa tombol putar palsu).
                  </div>
                )}

                <div className="text-[11px] text-slate-500 border-t border-slate-100 pt-2">
                  <strong>Sumber & Hak Penggunaan:</strong> {song.rightsInfo}
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
