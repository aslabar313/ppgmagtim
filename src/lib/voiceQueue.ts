// ============================================================================
// INDONESIAN TEXT-TO-SPEECH (TTS) & AUDIO QUEUE FOR FACE ATTENDANCE & ENROLLMENT
// - Pemilihan karakter suara dinamis berdasarkan activityTypeId/kode DB:
//     * Pengajian Caberawit (cat-klp-07 / KLP-PGJ-CABERAWIT)      -> child_cheerful
//     * Pengajian Muda-Mudi (cat-klp-08, cat-desa-03, cat-drh-06) -> male_adult
//     * Pengajian Pra-Remaja (cat-drh-05 / DRH-PGJ-PRAREMAJA)     -> male_adult
//     * Sambung Kelompok (cat-klp-01 / KLP-SAMBUNG-KLP)           -> male_adult
//     * Kegiatan lain (belum tercantum)                           -> legacy_default
// - Ucapan syukur presensi STRICTLY dari field jenisKelamin biodata (ejaan 'khaira'):
//     * Laki-laki  : "Alhamdulillahi jaza qallahu khaira"
//     * Perempuan  : "Alhamdulillahi jazaillahu khaira"
// - Cache terpisah per voiceProfile, antrean FIFO anti-tumpuk, & fallback Web Speech.
// ============================================================================

export type VoiceMessageKind =
  | "SUCCESS"
  | "REGISTRATION_SUCCESS"
  | "ALREADY_PRESENT"
  | "ALREADY_REGISTERED"
  | "UNRECOGNIZED"
  | "PROCESS_FAILED";

export type VoiceProfileId = "child_cheerful" | "male_adult" | "legacy_default" | "rfid_adult_warm";

export type VoiceGender = "Laki-laki" | "Perempuan" | string | undefined | null;

export interface VoiceProfileConfig {
  id: VoiceProfileId;
  label: string;
  lang: string;
  rate: number;
  pitch: number;
  volumeMultiplier: number;
  geminiVoice: string;
  stylePrompt: string;
  preferredWebVoiceRegex: RegExp;
  preferMaleVoice: boolean;
}

/**
 * Konfigurasi audio terpusat untuk seluruh profil suara PPG MaGTIm.
 */
export const VOICE_PROFILE_CONFIGS: Record<VoiceProfileId, VoiceProfileConfig> = {
  child_cheerful: {
    id: "child_cheerful",
    label: "Suara Anak-Anak Ceria",
    lang: "id-ID",
    rate: 0.94,
    pitch: 1.28,
    volumeMultiplier: 1.0,
    geminiVoice: "Leda",
    stylePrompt:
      "Cute, warm, cheerful, friendly young Indonesian child voice, smiling polite tone, clear Indonesian articulation, natural light intonation, never stiff or robotic",
    preferredWebVoiceRegex: /gadis|damayanti|google|natural|online/i,
    preferMaleVoice: false,
  },
  male_adult: {
    id: "male_adult",
    label: "Suara Laki-Laki Dewasa Muslim",
    lang: "id-ID",
    rate: 0.95,
    pitch: 0.9,
    volumeMultiplier: 1.0,
    geminiVoice: "Orus",
    stylePrompt:
      "Calm, warm, friendly adult Indonesian Muslim male voice, clear and natural Indonesian articulation, polite and welcoming intonation, never overly formal or robotic",
    preferredWebVoiceRegex: /ardi|andika|pria|male|budi|dimas|indra/i,
    preferMaleVoice: true,
  },
  legacy_default: {
    id: "legacy_default",
    label: "Suara Bawaan Sistem",
    lang: "id-ID",
    rate: 0.94,
    pitch: 1.28,
    volumeMultiplier: 1.0,
    geminiVoice: "Leda",
    stylePrompt:
      "Warm, cheerful, gentle young Indonesian voice, smiling polite tone, clear Indonesian pronunciation, moderate friendly pace, never shouting or robotic",
    preferredWebVoiceRegex: /gadis|damayanti|google|natural|online/i,
    preferMaleVoice: false,
  },
  rfid_adult_warm: {
    id: "rfid_adult_warm",
    label: "Suara Dewasa Hangat & Profesional (RFID V7)",
    lang: "id-ID",
    rate: 0.96,
    pitch: 1.0, // Natural un-distorted pitch (no chipmunk/robotic warping!)
    volumeMultiplier: 1.0,
    geminiVoice: "Orus",
    stylePrompt:
      "Warm, friendly, clear adult Indonesian voice, natural human articulation, polite and welcoming intonation suitable for community attendance announcements, never robotic",
    preferredWebVoiceRegex: /google|natural|enhanced|premium|online|neural|ardi|gadis|damayanti/i,
    preferMaleVoice: false,
  },
};

export interface AvailableWebVoiceInfo {
  name: string;
  lang: string;
  localService: boolean;
  qualityTier: "NATURAL" | "ENHANCED" | "STANDARD";
  score: number;
}

/**
 * Memberi skor kualitas pada voice Bahasa Indonesia yang tersedia di perangkat
 * agar browser memilih suara paling natural & tidak robotik.
 */
export function scoreIndonesianVoice(
  voice: { name: string; lang: string; localService?: boolean },
  profile: VoiceProfileId = "rfid_adult_warm",
): number {
  const name = (voice.name || "").toLowerCase();
  const lang = (voice.lang || "").toLowerCase();
  if (!lang.startsWith("id")) return -100;

  let score = 10;
  if (lang === "id-id") score += 10;
  if (/natural|neural|online/i.test(name)) score += 60;
  if (/enhanced|premium|wavenet|studio/i.test(name)) score += 45;
  if (/google bahasa indonesia|google/i.test(name)) score += 35;
  if (/microsoft/i.test(name) && /ardi|gadis/i.test(name)) score += 30;
  if (/compact|espeak|festival|pico/i.test(name)) score -= 40;
  if (voice.localService === false) score += 12;

  if (profile === "male_adult") {
    if (/ardi|andika|pria|male|budi|dimas|indra/i.test(name)) score += 25;
    if (/gadis|damayanti|siti|female|wanita|putri/i.test(name)) score -= 30;
  } else if (profile === "rfid_adult_warm") {
    // Prefer warm clear adult voices over low-quality legacy compact voices
    if (/ardi|gadis|google bahasa indonesia|damayanti/i.test(name)) score += 15;
  }
  return score;
}

export function listAvailableIndonesianVoices(
  profile: VoiceProfileId = "rfid_adult_warm",
): AvailableWebVoiceInfo[] {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return [];
  const voices = window.speechSynthesis.getVoices() || [];
  return voices
    .filter((v) => v.lang.toLowerCase().startsWith("id"))
    .map((v) => {
      const score = scoreIndonesianVoice(v, profile);
      const qualityTier: AvailableWebVoiceInfo["qualityTier"] =
        /natural|neural|online|google bahasa indonesia/i.test(v.name)
          ? "NATURAL"
          : /enhanced|premium|ardi|gadis|damayanti/i.test(v.name)
            ? "ENHANCED"
            : "STANDARD";
      return {
        name: v.name,
        lang: v.lang,
        localService: Boolean(v.localService),
        qualityTier,
        score,
      };
    })
    .sort((a, b) => b.score - a.score);
}

/**
 * Pemetaan ketat identifier kategori kegiatan database (activityTypeId / kode)
 * ke voice_profile — TIDAK menggunakan pencocokan teks bebas.
 */
const ACTIVITY_ID_TO_VOICE_PROFILE: Record<string, VoiceProfileId> = {
  "cat-klp-07": "child_cheerful", // Pengajian Caberawit
  "cat-klp-08": "male_adult", // Pengajian Muda-Mudi (Kelompok)
  "cat-desa-03": "male_adult", // Pengajian Muda-Mudi Desa
  "cat-drh-06": "male_adult", // Pengajian Muda-Mudi Daerah
  "cat-drh-05": "male_adult", // Pengajian Pra-Remaja
  "cat-klp-01": "male_adult", // Sambung Kelompok
};

const ACTIVITY_CODE_TO_VOICE_PROFILE: Record<string, VoiceProfileId> = {
  "KLP-PGJ-CABERAWIT": "child_cheerful",
  "KLP-PGJ-MUDAMUDI": "male_adult",
  "DSA-PGJ-MUDAMUDI": "male_adult",
  "DRH-PGJ-MM": "male_adult",
  "DRH-PGJ-PRAREMAJA": "male_adult",
  "KLP-SAMBUNG-KLP": "male_adult",
};

export function resolveVoiceProfileForActivity(activity?: {
  activityTypeId?: string | null;
  activityTypeCode?: string | null;
}): VoiceProfileId {
  const cleanId = String(activity?.activityTypeId || "").trim().toLowerCase();
  if (cleanId && ACTIVITY_ID_TO_VOICE_PROFILE[cleanId]) {
    return ACTIVITY_ID_TO_VOICE_PROFILE[cleanId];
  }
  const cleanCode = String(activity?.activityTypeCode || "").trim().toUpperCase();
  if (cleanCode && ACTIVITY_CODE_TO_VOICE_PROFILE[cleanCode]) {
    return ACTIVITY_CODE_TO_VOICE_PROFILE[cleanCode];
  }
  // Pertahankan konfigurasi suara bawaan untuk kegiatan yang belum tercantum
  return "legacy_default";
}

export function getVoiceProfileConfig(profile: VoiceProfileId): VoiceProfileConfig {
  return VOICE_PROFILE_CONFIGS[profile] || VOICE_PROFILE_CONFIGS.legacy_default;
}

export interface QueuedVoiceMessage {
  dedupKey: string;
  text: string;
  speechParts?: string[];
  kind: VoiceMessageKind;
  voiceProfile: VoiceProfileId;
  enqueuedAtMs: number;
  rateOverride?: number;
  preferredVoiceName?: string;
}

export interface VoiceQueueMetrics {
  lastTtsGenMs: number | null;
  lastPlaybackLatencyMs: number | null;
  lastEngine: "cloud_tts" | "web_speech" | "none";
  lastVoiceProfile: VoiceProfileId;
  lastWebVoiceName: string | null;
}

export function resolveSpokenName(participant: {
  namaLengkap: string;
  pronunciationAlias?: string;
}): string {
  const alias = (participant.pronunciationAlias || "").trim();
  return alias || participant.namaLengkap.trim();
}

export function normalizeGenderForVoice(gender?: VoiceGender): "L" | "P" | null {
  const clean = String(gender || "")
    .trim()
    .toLowerCase();
  if (!clean) return null;
  if (clean === "l" || clean === "laki-laki" || clean === "laki" || clean === "pria") {
    return "L";
  }
  if (clean === "p" || clean === "perempuan" || clean === "wanita" || clean === "akhwat") {
    return "P";
  }
  return null;
}

/**
 * Teks ucapan resmi presensi & registrasi.
 * Aturan persis (BAGIAN 5E):
 *   - Laki-laki  : "Alhamdulillahi jaza qallahu khaira" (BUKAN khairan)
 *   - Perempuan  : "Alhamdulillahi jazaillahu khaira" (BUKAN khairan)
 */
export function buildGenderThanksPhrase(jenisKelamin?: VoiceGender): string {
  const g = normalizeGenderForVoice(jenisKelamin);
  if (g === "L") return "Alhamdulillahi jaza qallahu khaira";
  if (g === "P") return "Alhamdulillahi jazaillahu khaira";
  return "";
}

export function buildAttendanceVoiceText(
  kind: VoiceMessageKind,
  spokenName?: string,
  jenisKelamin?: VoiceGender,
): string {
  const cleanName = (spokenName || "").trim();
  if (kind === "REGISTRATION_SUCCESS") {
    return cleanName
      ? `Alhamdulillah! Wajah ${cleanName} berhasil didaftarkan.`
      : "Alhamdulillah! Wajah berhasil didaftarkan.";
  }

  if (kind === "SUCCESS") {
    const thanks = buildGenderThanksPhrase(jenisKelamin);
    if (cleanName) {
      return thanks
        ? `Alhamdulillah, ${cleanName}. ${thanks}.`
        : `Alhamdulillah, ${cleanName}.`;
    }
    return thanks
      ? `Alhamdulillah. ${thanks}.`
      : "Alhamdulillah, presensi berhasil dicatat.";
  }

  if (kind === "ALREADY_PRESENT") {
    return cleanName
      ? `Informasi, ${cleanName} sudah melakukan presensi sebelumnya.`
      : "Informasi, wajah ini sudah melakukan presensi sebelumnya.";
  }

  if (kind === "ALREADY_REGISTERED") {
    return "Informasi, wajah ini sudah terdaftar.";
  }

  if (kind === "PROCESS_FAILED") {
    return "Maaf, proses belum berhasil. Silakan mencoba kembali.";
  }

  return "WAJAH TIDAK DIKENALI. Silakan mencoba kembali.";
}

export class VoiceNotificationQueue {
  private queue: QueuedVoiceMessage[] = [];
  private isSpeaking = false;
  private enabled = true;
  private volume = 1;
  private unlocked = false;
  private activeProfile: VoiceProfileId = "legacy_default";
  private preferredVoiceName = "";
  private rateOverride: number | null = null;
  private recentSpokenAt = new Map<string, number>();
  private queueListeners = new Set<(len: number) => void>();
  private lifecycleListener: ((ev: { kind: "START" | "END"; startedAtMs: number; endedAtMs?: number }) => void) | null = null;
  private audioCtx: AudioContext | null = null;
  private activeTimeout: ReturnType<typeof setTimeout> | null = null;
  private activeAudioEl: HTMLAudioElement | null = null;
  private cloudAudioCache = new Map<string, string>();
  private serverTtsUnavailableUntilMs = 0;
  private metrics: VoiceQueueMetrics = {
    lastTtsGenMs: null,
    lastPlaybackLatencyMs: null,
    lastEngine: "none",
    lastVoiceProfile: "legacy_default",
    lastWebVoiceName: null,
  };

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(next: boolean): void {
    this.enabled = next;
    if (!next) {
      this.clear();
    }
  }

  public getVolume(): number {
    return this.volume;
  }

  public setVolume(next: number): void {
    this.volume = Math.max(0, Math.min(1, Number.isFinite(next) ? next : 1));
  }

  public getVoiceProfile(): VoiceProfileId {
    return this.activeProfile;
  }

  public setVoiceProfile(profile: VoiceProfileId): void {
    if (this.activeProfile !== profile) {
      this.activeProfile = profile;
      this.metrics.lastVoiceProfile = profile;
    }
  }

  public setPreferredVoiceName(name: string): void {
    this.preferredVoiceName = String(name || "").trim();
  }

  public getPreferredVoiceName(): string {
    return this.preferredVoiceName;
  }

  public setRateOverride(rate: number | null): void {
    this.rateOverride =
      rate === null || !Number.isFinite(rate)
        ? null
        : Math.max(0.8, Math.min(1.15, rate));
  }

  public getMetrics(): VoiceQueueMetrics {
    return { ...this.metrics };
  }

  public getQueueLength(): number {
    return this.queue.length + (this.isSpeaking ? 1 : 0);
  }

  public subscribeQueueLength(listener: (len: number) => void): () => void {
    this.queueListeners.add(listener);
    listener(this.getQueueLength());
    return () => {
      this.queueListeners.delete(listener);
    };
  }

  public setLifecycleListener(
    cb: ((ev: { kind: "START" | "END"; startedAtMs: number; endedAtMs?: number }) => void) | null,
  ): void {
    this.lifecycleListener = cb;
  }

  private emitQueueLength(): void {
    const len = this.getQueueLength();
    this.queueListeners.forEach((fn) => {
      try {
        fn(len);
      } catch {
        // Ignore listener error
      }
    });
  }

  public isUnlocked(): boolean {
    return this.unlocked;
  }

  /**
   * Dipanggil dalam event klik pertama admin agar browser Android Chrome & iOS Safari
   * mengizinkan pemutaran audio & Web Speech API secara otomatis selama sesi berlangsung.
   */
  public unlock(): void {
    if (typeof window === "undefined") return;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        if (!this.audioCtx) this.audioCtx = new AudioCtx();
        if (this.audioCtx.state === "suspended") {
          void this.audioCtx.resume();
        }
        // Silent 1-sample buffer unlock for iOS Safari
        const buf = this.audioCtx.createBuffer(1, 1, 22050);
        const src = this.audioCtx.createBufferSource();
        src.buffer = buf;
        src.connect(this.audioCtx.destination);
        src.start(0);
      }
      if ("speechSynthesis" in window) {
        window.speechSynthesis.getVoices();
      }
      this.unlocked = true;
    } catch {
      // Ignore browser restrictions
    }
  }

  public playTone(success = true): void {
    if (!this.enabled || typeof window === "undefined") return;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      if (!this.audioCtx) this.audioCtx = new AudioCtx();
      if (this.audioCtx.state === "suspended") {
        void this.audioCtx.resume();
      }
      const ctx = this.audioCtx;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const vol = Math.max(0.02, 0.13 * this.volume);
      osc.type = success ? "sine" : "triangle";
      if (success) {
        // Gentle chime (C6 -> E6 for child/legacy, warm G5 -> C6 for adult male)
        const baseFreq = this.activeProfile === "male_adult" ? 587.3 : 1046.5;
        const nextFreq = this.activeProfile === "male_adult" ? 784.0 : 1318.5;
        osc.frequency.setValueAtTime(baseFreq, ctx.currentTime);
        osc.frequency.setValueAtTime(nextFreq, ctx.currentTime + 0.09);
      } else {
        osc.frequency.setValueAtTime(440, ctx.currentTime);
        osc.frequency.setValueAtTime(349.2, ctx.currentTime + 0.1);
      }
      gain.gain.setValueAtTime(vol, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.004, ctx.currentTime + 0.25);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.25);
    } catch {
      // Ignore WebAudio failure
    }
  }

  public enqueue(params: {
    dedupKey: string;
    kind: VoiceMessageKind;
    spokenName?: string;
    jenisKelamin?: VoiceGender;
    voiceProfile?: VoiceProfileId;
    customText?: string;
    speechParts?: string[];
    rateOverride?: number;
    preferredVoiceName?: string;
    cooldownMs?: number;
    playToneCue?: boolean;
  }): boolean {
    if (!this.enabled) return false;
    const now = Date.now();
    const cooldownMs = params.cooldownMs ?? 5000;
    const prevAt = this.recentSpokenAt.get(params.dedupKey) || 0;
    if (cooldownMs > 0 && now - prevAt < cooldownMs) {
      return false;
    }
    this.recentSpokenAt.set(params.dedupKey, now);

    // Keep full FIFO queue up to safety ceiling (500) so mass-scan announcements are NEVER dropped silently
    if (this.queue.length >= 500) {
      this.queue.shift();
    }

    const effectiveProfile = params.voiceProfile || this.activeProfile || "legacy_default";

    if (params.playToneCue !== false) {
      this.playTone(params.kind === "SUCCESS" || params.kind === "REGISTRATION_SUCCESS");
    }

    const cleanParts = Array.isArray(params.speechParts)
      ? params.speechParts.map((s) => s.trim()).filter(Boolean)
      : undefined;
    const text =
      params.customText ||
      (cleanParts && cleanParts.length > 0
        ? cleanParts.join(" ")
        : buildAttendanceVoiceText(params.kind, params.spokenName, params.jenisKelamin));
    this.queue.push({
      dedupKey: params.dedupKey,
      text,
      speechParts: cleanParts,
      kind: params.kind,
      voiceProfile: effectiveProfile,
      enqueuedAtMs: now,
      rateOverride: params.rateOverride,
      preferredVoiceName: params.preferredVoiceName,
    });
    this.emitQueueLength();
    void this.processNext();
    return true;
  }

  public testVoice(
    sampleName = "Ahmad Fauzi",
    jenisKelamin: VoiceGender = "Laki-laki",
    voiceProfile?: VoiceProfileId,
  ): void {
    this.unlock();
    this.clear();
    this.enqueue({
      dedupKey: `test-voice-${Date.now()}`,
      kind: "SUCCESS",
      spokenName: sampleName,
      jenisKelamin,
      voiceProfile: voiceProfile || this.activeProfile,
      cooldownMs: 0,
      playToneCue: true,
    });
  }

  public clear(): void {
    this.queue = [];
    this.isSpeaking = false;
    if (this.activeTimeout) {
      clearTimeout(this.activeTimeout);
      this.activeTimeout = null;
    }
    if (this.activeAudioEl) {
      try {
        this.activeAudioEl.pause();
        this.activeAudioEl.src = "";
      } catch {
        // Ignore
      }
      this.activeAudioEl = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    this.emitQueueLength();
  }

  private pickWebVoiceForProfile(
    profile: VoiceProfileId,
    explicitVoiceName?: string,
  ): SpeechSynthesisVoice | null {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
    const voices = window.speechSynthesis.getVoices();
    if (!voices || voices.length === 0) return null;

    const targetName = (explicitVoiceName || this.preferredVoiceName || "").trim();
    if (targetName) {
      const exact = voices.find((v) => v.name === targetName);
      if (exact) return exact;
    }

    const idVoices = voices.filter((v) => v.lang.toLowerCase().startsWith("id"));
    if (idVoices.length === 0) return null;

    // Gunakan sistem skor kualitas suara Bahasa Indonesia (Natural/Google/Enhanced > Compact)
    const ranked = [...idVoices].sort(
      (a, b) => scoreIndonesianVoice(b, profile) - scoreIndonesianVoice(a, profile),
    );
    return ranked[0] || null;
  }

  private async resolveCloudTtsAudioUrl(
    text: string,
    profile: VoiceProfileId,
  ): Promise<string | null> {
    if (typeof window === "undefined" || typeof fetch === "undefined") return null;
    if (Date.now() < this.serverTtsUnavailableUntilMs) return null;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return null;

    const cacheKey = `${profile}::${text}`;
    const cached = this.cloudAudioCache.get(cacheKey);
    if (cached) {
      this.metrics.lastTtsGenMs = 0;
      return cached;
    }

    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 800);
      const persona =
        profile === "male_adult"
          ? "male_adult"
          : profile === "child_cheerful"
            ? "cheerful_child"
            : "gentle_announcement";
      const res = await fetch("/api/tts", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          persona,
          voice_profile: profile,
        }),
      });
      clearTimeout(timer);
      this.metrics.lastTtsGenMs = Math.round(
        (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0,
      );

      if (res.status === 503 || res.status === 401) {
        // Server TTS not configured (free Web Speech mode) — back off 30 min so scans have 0ms TTS delay
        this.serverTtsUnavailableUntilMs = Date.now() + 1_800_000;
        return null;
      }
      if (!res.ok) return null;

      const json = (await res.json().catch(() => null)) as {
        success?: boolean;
        audioBase64?: string;
        mimeType?: string;
      } | null;
      if (!json?.success || !json.audioBase64) return null;

      const dataUrl = `data:${json.mimeType || "audio/wav"};base64,${json.audioBase64}`;
      if (this.cloudAudioCache.size >= 40) {
        const firstKey = this.cloudAudioCache.keys().next().value;
        if (firstKey) this.cloudAudioCache.delete(firstKey);
      }
      this.cloudAudioCache.set(cacheKey, dataUrl);
      return dataUrl;
    } catch {
      this.metrics.lastTtsGenMs = Math.round(
        (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0,
      );
      return null;
    }
  }

  private async playAudioElement(url: string, volumeMultiplier = 1): Promise<boolean> {
    if (typeof window === "undefined" || typeof Audio === "undefined") return false;
    return new Promise((resolve) => {
      try {
        const audio = new Audio(url);
        this.activeAudioEl = audio;
        audio.volume = Math.max(0, Math.min(1, this.volume * volumeMultiplier));
        const done = (ok: boolean) => {
          if (this.activeTimeout) {
            clearTimeout(this.activeTimeout);
            this.activeTimeout = null;
          }
          this.activeAudioEl = null;
          resolve(ok);
        };
        audio.onended = () => done(true);
        audio.onerror = () => done(false);
        this.activeTimeout = setTimeout(() => done(false), 7500);
        void audio.play().catch(() => done(false));
      } catch {
        resolve(false);
      }
    });
  }

  private async processNext(): Promise<void> {
    if (this.isSpeaking || !this.enabled || this.queue.length === 0) return;
    if (typeof window === "undefined") {
      this.queue = [];
      return;
    }

    const next = this.queue.shift();
    if (!next) return;

    const cfg = getVoiceProfileConfig(next.voiceProfile);
    this.isSpeaking = true;
    const ttsStartedAtMs = Date.now();
    this.lifecycleListener?.({ kind: "START", startedAtMs: ttsStartedAtMs });
    this.emitQueueLength();
    this.metrics.lastVoiceProfile = next.voiceProfile;
    const finish = () => {
      if (this.activeTimeout) {
        clearTimeout(this.activeTimeout);
        this.activeTimeout = null;
      }
      const endedAtMs = Date.now();
      this.lifecycleListener?.({ kind: "END", startedAtMs: ttsStartedAtMs, endedAtMs });
      this.isSpeaking = false;
      this.emitQueueLength();
      void this.processNext();
    };

    try {
      // 1. Prioritaskan Neural TTS backend (/api/tts) sesuai voice_profile agar seragam di semua perangkat
      const audioUrl = await this.resolveCloudTtsAudioUrl(next.text, next.voiceProfile);
      if (audioUrl && this.enabled) {
        this.metrics.lastPlaybackLatencyMs = Date.now() - next.enqueuedAtMs;
        this.metrics.lastEngine = "cloud_tts";
        const played = await this.playAudioElement(audioUrl, cfg.volumeMultiplier);
        if (played) {
          finish();
          return;
        }
      }

      // 2. Fallback Web Speech API dikalibrasi per voice_profile
      if (!("speechSynthesis" in window)) {
        this.metrics.lastEngine = "none";
        finish();
        return;
      }

      const pickedVoice = this.pickWebVoiceForProfile(next.voiceProfile, next.preferredVoiceName);
      if (pickedVoice) {
        this.metrics.lastWebVoiceName = pickedVoice.name;
      } else {
        this.metrics.lastWebVoiceName = null;
      }

      const effectiveRate = next.rateOverride ?? this.rateOverride ?? cfg.rate;
      const effectiveVolume = Math.max(0, Math.min(1, this.volume * cfg.volumeMultiplier));
      const parts =
        next.speechParts && next.speechParts.length > 0 ? next.speechParts : [next.text];

      this.metrics.lastPlaybackLatencyMs = Date.now() - next.enqueuedAtMs;
      this.metrics.lastEngine = "web_speech";

      // Ucapkan berurutan per potongan frasa dengan jeda napas halus (~160 ms)
      // agar nama Generus dan frasa penutup tidak terpotong atau ditelan mesin TTS.
      let partIndex = 0;
      const speakNextPart = () => {
        if (!this.enabled || partIndex >= parts.length) {
          finish();
          return;
        }
        const utterance = new SpeechSynthesisUtterance(parts[partIndex++]);
        utterance.lang = cfg.lang;
        utterance.volume = effectiveVolume;
        utterance.rate = effectiveRate;
        utterance.pitch = cfg.pitch;
        if (pickedVoice) {
          utterance.voice = pickedVoice;
        }
        utterance.onend = () => {
          if (!this.enabled || partIndex >= parts.length) {
            finish();
            return;
          }
          this.activeTimeout = setTimeout(speakNextPart, 160);
        };
        utterance.onerror = finish;
        if (this.activeTimeout) clearTimeout(this.activeTimeout);
        this.activeTimeout = setTimeout(finish, 7500);
        window.speechSynthesis.speak(utterance);
      };
      speakNextPart();
    } catch {
      finish();
    }
  }
}

export const attendanceVoiceQueue = new VoiceNotificationQueue();
