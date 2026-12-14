// ============================================================================
// INDONESIAN TEXT-TO-SPEECH (TTS) & AUDIO QUEUE FOR FACE ATTENDANCE
// Mendukung antrean suara berurutan, volume, unlock autoplay Android/iOS,
// anti-pengulangan untuk wajah yang sama, & alias pelafalan nama Generus.
// ============================================================================

export type VoiceMessageKind = "SUCCESS" | "ALREADY_PRESENT" | "UNRECOGNIZED";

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

export function buildAttendanceVoiceText(kind: VoiceMessageKind, spokenName?: string): string {
  const cleanName = (spokenName || "").trim();
  if (kind === "SUCCESS") {
    return cleanName
      ? `${cleanName}, berhasil melakukan presensi.`
      : "Presensi berhasil dicatat.";
  }
  if (kind === "ALREADY_PRESENT") {
    return cleanName
      ? `${cleanName}, Anda sudah melakukan presensi.`
      : "Anda sudah melakukan presensi.";
  }
  return "Wajah tidak dikenali. Silakan mencoba kembali.";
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
      const vol = Math.max(0.02, 0.14 * this.volume);
      osc.type = success ? "sine" : "triangle";
      osc.frequency.setValueAtTime(success ? 880 : 340, ctx.currentTime);
      if (success) {
        osc.frequency.setValueAtTime(1174, ctx.currentTime + 0.08);
      }
      gain.gain.setValueAtTime(vol, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.005, ctx.currentTime + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.24);
    } catch {
      // Ignore WebAudio failure
    }
  }

  public enqueue(params: {
    dedupKey: string;
    kind: VoiceMessageKind;
    spokenName?: string;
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

    // Keep queue bounded so fast queues stay responsive
    if (this.queue.length >= 4) {
      this.queue.shift();
    }

    if (params.playToneCue !== false) {
      this.playTone(params.kind === "SUCCESS");
    }

    const text = params.customText || buildAttendanceVoiceText(params.kind, params.spokenName);
    this.queue.push({
      dedupKey: params.dedupKey,
      text,
      kind: params.kind,
      enqueuedAtMs: now,
    });
    this.processNext();
    return true;
  }

  public testVoice(sampleName = "Ahmad Fauzi"): void {
    this.unlock();
    this.clear();
    this.recentSpokenAt.delete("test-voice");
    this.enqueue({
      dedupKey: `test-voice-${Date.now()}`,
      kind: "SUCCESS",
      spokenName: sampleName,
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
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
  }

  private pickIndonesianVoice(): SpeechSynthesisVoice | null {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
    const voices = window.speechSynthesis.getVoices();
    if (!voices || voices.length === 0) return null;
    return (
      voices.find((v) => v.lang.toLowerCase() === "id-id") ||
      voices.find((v) => v.lang.toLowerCase().startsWith("id")) ||
      null
    );
  }

  private processNext(): void {
    if (this.isSpeaking || !this.enabled || this.queue.length === 0) return;
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      this.queue = [];
      return;
    }

    const next = this.queue.shift();
    if (!next) return;

    this.isSpeaking = true;
    try {
      const utterance = new SpeechSynthesisUtterance(next.text);
      utterance.lang = "id-ID";
      utterance.volume = this.volume;
      utterance.rate = 0.96;
      utterance.pitch = 1.03;
      const idVoice = this.pickIndonesianVoice();
      if (idVoice) {
        utterance.voice = idVoice;
      }

      const finish = () => {
        if (this.activeTimeout) {
          clearTimeout(this.activeTimeout);
          this.activeTimeout = null;
        }
        this.isSpeaking = false;
        this.processNext();
      };

      utterance.onend = finish;
      utterance.onerror = finish;

      // Guard against mobile browsers where SpeechSynthesis.onend occasionally fails to fire
      this.activeTimeout = setTimeout(finish, 5500);
      window.speechSynthesis.speak(utterance);
    } catch {
      this.isSpeaking = false;
      this.processNext();
    }
  }
}

export const attendanceVoiceQueue = new VoiceNotificationQueue();
