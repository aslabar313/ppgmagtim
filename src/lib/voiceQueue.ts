// ============================================================================
// INDONESIAN TEXT-TO-SPEECH (TTS) & AUDIO QUEUE FOR FACE ATTENDANCE & ENROLLMENT
// Karakter suara ceria, ramah, lembut (anak-anak/edukatif), berbasis API backend
// (/api/tts - Gemini 3.8 Flash-Lite TTS) dengan cache lokal & fallback Web Speech.
// Mengatur ucapan Laki-laki (Jazakallahu khairan) vs Perempuan (Jazakillahu khairan)
// STRICTLY dari field jenisKelamin biodata (per BAGIAN 7).
// ============================================================================

export type VoiceMessageKind =
  | "SUCCESS"
  | "REGISTRATION_SUCCESS"
  | "ALREADY_PRESENT"
  | "ALREADY_REGISTERED"
  | "UNRECOGNIZED"
  | "PROCESS_FAILED";

export type VoiceGender = "Laki-laki" | "Perempuan" | string | undefined | null;

export interface QueuedVoiceMessage {
  dedupKey: string;
  text: string;
  kind: VoiceMessageKind;
  enqueuedAtMs: number;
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
    const g = normalizeGenderForVoice(jenisKelamin);
    const thanks =
      g === "L"
        ? " Jazakallahu khairan!"
        : g === "P"
          ? " Jazakillahu khairan!"
          : "";
    return cleanName
      ? `Alhamdulillah! ${cleanName} sudah berhasil mengisi presensi.${thanks}`
      : `Alhamdulillah! Presensi berhasil dicatat.${thanks}`;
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

  return "Maaf, wajah belum dikenali. Silakan mencoba kembali.";
}

export class VoiceNotificationQueue {
  private queue: QueuedVoiceMessage[] = [];
  private isSpeaking = false;
  private enabled = true;
  private volume = 1;
  private unlocked = false;
  private recentSpokenAt = new Map<string, number>();
  private audioCtx: AudioContext | null = null;
  private activeTimeout: ReturnType<typeof setTimeout> | null = null;
  private activeAudioEl: HTMLAudioElement | null = null;
  private cloudAudioCache = new Map<string, string>();
  private serverTtsUnavailableUntilMs = 0;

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
        // Gentle cheerful two-note marimba chime (C6 -> E6)
        osc.frequency.setValueAtTime(1046.5, ctx.currentTime);
        osc.frequency.setValueAtTime(1318.5, ctx.currentTime + 0.09);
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
    customText?: string;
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

    // Keep queue bounded so fast queues stay responsive without lagging scanner
    if (this.queue.length >= 4) {
      this.queue.shift();
    }

    if (params.playToneCue !== false) {
      this.playTone(params.kind === "SUCCESS" || params.kind === "REGISTRATION_SUCCESS");
    }

    const text =
      params.customText ||
      buildAttendanceVoiceText(params.kind, params.spokenName, params.jenisKelamin);
    this.queue.push({
      dedupKey: params.dedupKey,
      text,
      kind: params.kind,
      enqueuedAtMs: now,
    });
    void this.processNext();
    return true;
  }

  public testVoice(sampleName = "Ahmad Fauzi", jenisKelamin: VoiceGender = "Laki-laki"): void {
    this.unlock();
    this.clear();
    this.recentSpokenAt.delete("test-voice");
    this.enqueue({
      dedupKey: `test-voice-${Date.now()}`,
      kind: "SUCCESS",
      spokenName: sampleName,
      jenisKelamin,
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
  }

  private pickIndonesianChildFriendlyVoice(): SpeechSynthesisVoice | null {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
    const voices = window.speechSynthesis.getVoices();
    if (!voices || voices.length === 0) return null;
    const idVoices = voices.filter((v) => v.lang.toLowerCase().startsWith("id"));
    if (idVoices.length === 0) return null;
    // Prefer warm female/natural local voices (Google Bahasa Indonesia / Damayanti / Gadis) for bright pitch clarity
    return (
      idVoices.find((v) => /gadis|damayanti|google|natural|online/i.test(v.name)) ||
      idVoices[0] ||
      null
    );
  }

  private async resolveCloudTtsAudioUrl(text: string): Promise<string | null> {
    if (typeof window === "undefined" || typeof fetch === "undefined") return null;
    if (Date.now() < this.serverTtsUnavailableUntilMs) return null;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return null;

    const cached = this.cloudAudioCache.get(text);
    if (cached) return cached;

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1800);
      const res = await fetch("/api/tts", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, persona: "cheerful_child" }),
      });
      clearTimeout(timer);

      if (res.status === 503 || res.status === 401) {
        // Server TTS not configured or no auth cookie; avoid spamming calls for 2 minutes
        this.serverTtsUnavailableUntilMs = Date.now() + 120_000;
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
      this.cloudAudioCache.set(text, dataUrl);
      return dataUrl;
    } catch {
      return null;
    }
  }

  private async playAudioElement(url: string): Promise<boolean> {
    if (typeof window === "undefined" || typeof Audio === "undefined") return false;
    return new Promise((resolve) => {
      try {
        const audio = new Audio(url);
        this.activeAudioEl = audio;
        audio.volume = this.volume;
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
        this.activeTimeout = setTimeout(() => done(false), 7000);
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

    this.isSpeaking = true;
    const finish = () => {
      if (this.activeTimeout) {
        clearTimeout(this.activeTimeout);
        this.activeTimeout = null;
      }
      this.isSpeaking = false;
      void this.processNext();
    };

    try {
      // 1. Prioritaskan Gemini Neural TTS dari backend (/api/tts) bila tersedia agar suara seragam di semua HP
      const audioUrl = await this.resolveCloudTtsAudioUrl(next.text);
      if (audioUrl && this.enabled) {
        const played = await this.playAudioElement(audioUrl);
        if (played) {
          finish();
          return;
        }
      }

      // 2. Fallback Web Speech API dikalibrasi ramah & ceria (pitch ceria 1.28, tempo jelas 0.94)
      if (!("speechSynthesis" in window)) {
        finish();
        return;
      }

      const utterance = new SpeechSynthesisUtterance(next.text);
      utterance.lang = "id-ID";
      utterance.volume = this.volume;
      utterance.rate = 0.94;
      utterance.pitch = 1.28;
      const pickedVoice = this.pickIndonesianChildFriendlyVoice();
      if (pickedVoice) {
        utterance.voice = pickedVoice;
      }

      utterance.onend = finish;
      utterance.onerror = finish;
      this.activeTimeout = setTimeout(finish, 6000);
      window.speechSynthesis.speak(utterance);
    } catch {
      finish();
    }
  }
}

export const attendanceVoiceQueue = new VoiceNotificationQueue();
