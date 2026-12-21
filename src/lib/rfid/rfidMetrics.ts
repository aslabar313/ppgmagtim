// ============================================================================
// PRIVACY-SAFE RFID / NFC PERFORMANCE TELEMETRY (p50 / p95 / p99)
// Never stores participant names, UIDs, tokens, or personal data.
// ============================================================================

export interface RfidPerformanceSample {
  scanStartedAtMs: number;
  cardDetectedAtMs?: number;
  uidExtractedAtMs?: number;
  validationStartedAtMs?: number;
  validationCompletedAtMs?: number;
  saveStartedAtMs?: number;
  saveCompletedAtMs?: number;
  uiUpdatedAtMs?: number;
  ttsStartedAtMs?: number;
  ttsCompletedAtMs?: number;
  detectToUiMs?: number;
  serverSaveMs?: number;
  validationMs?: number;
  totalMs?: number;
  interScanGapMs?: number;
  ttsDurationMs?: number;
  outcome: "SUCCESS" | "DUPLICATE" | "UNKNOWN_CARD" | "INACTIVE_CARD" | "ERROR";
}

export interface PercentileSummary {
  count: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
}

export interface RfidMetricsSnapshot {
  sampleCount: number;
  detectToUi: PercentileSummary;
  serverSave: PercentileSummary;
  total: PercentileSummary;
  interScanGap: PercentileSummary;
  ttsDuration: PercentileSummary;
}

function computePercentile(values: number[], pct: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]);
}

export function summarizePercentiles(values: number[]): PercentileSummary {
  const valid = values.filter((v) => Number.isFinite(v) && v >= 0);
  return {
    count: valid.length,
    p50: computePercentile(valid, 50),
    p95: computePercentile(valid, 95),
    p99: computePercentile(valid, 99),
  };
}

export class RfidMetricsCollector {
  private samples: RfidPerformanceSample[] = [];
  private lastScanStartedAtMs: number | null = null;
  private maxSamples: number;

  constructor(maxSamples = 200) {
    this.maxSamples = maxSamples;
  }

  public startSample(nowMs = Date.now()): RfidPerformanceSample {
    const gap =
      this.lastScanStartedAtMs !== null ? Math.max(0, nowMs - this.lastScanStartedAtMs) : undefined;
    this.lastScanStartedAtMs = nowMs;
    return {
      scanStartedAtMs: nowMs,
      cardDetectedAtMs: nowMs,
      uidExtractedAtMs: nowMs,
      interScanGapMs: gap,
      outcome: "SUCCESS",
    };
  }

  public commitSample(sample: RfidPerformanceSample): void {
    const finalized: RfidPerformanceSample = {
      ...sample,
      validationMs:
        sample.validationStartedAtMs !== undefined && sample.validationCompletedAtMs !== undefined
          ? Math.max(0, sample.validationCompletedAtMs - sample.validationStartedAtMs)
          : sample.validationMs,
      serverSaveMs:
        sample.saveStartedAtMs !== undefined && sample.saveCompletedAtMs !== undefined
          ? Math.max(0, sample.saveCompletedAtMs - sample.saveStartedAtMs)
          : sample.serverSaveMs,
      detectToUiMs:
        sample.cardDetectedAtMs !== undefined && sample.uiUpdatedAtMs !== undefined
          ? Math.max(0, sample.uiUpdatedAtMs - sample.cardDetectedAtMs)
          : sample.detectToUiMs,
      totalMs:
        sample.uiUpdatedAtMs !== undefined
          ? Math.max(0, sample.uiUpdatedAtMs - sample.scanStartedAtMs)
          : sample.saveCompletedAtMs !== undefined
            ? Math.max(0, sample.saveCompletedAtMs - sample.scanStartedAtMs)
            : sample.totalMs,
      ttsDurationMs:
        sample.ttsStartedAtMs !== undefined && sample.ttsCompletedAtMs !== undefined
          ? Math.max(0, sample.ttsCompletedAtMs - sample.ttsStartedAtMs)
          : sample.ttsDurationMs,
    };
    this.samples.push(finalized);
    if (this.samples.length > this.maxSamples) {
      this.samples.shift();
    }
  }

  public recordTtsTiming(startedAtMs: number, completedAtMs: number): void {
    for (let i = this.samples.length - 1; i >= 0; i--) {
      if (this.samples[i].ttsStartedAtMs === undefined && this.samples[i].outcome === "SUCCESS") {
        this.samples[i].ttsStartedAtMs = startedAtMs;
        this.samples[i].ttsCompletedAtMs = completedAtMs;
        this.samples[i].ttsDurationMs = Math.max(0, completedAtMs - startedAtMs);
        break;
      }
    }
  }

  public getSnapshot(): RfidMetricsSnapshot {
    const collect = (fn: (s: RfidPerformanceSample) => number | undefined): number[] =>
      this.samples.map(fn).filter((v): v is number => typeof v === "number" && Number.isFinite(v));

    return {
      sampleCount: this.samples.length,
      detectToUi: summarizePercentiles(collect((s) => s.detectToUiMs)),
      serverSave: summarizePercentiles(collect((s) => s.serverSaveMs)),
      total: summarizePercentiles(collect((s) => s.totalMs)),
      interScanGap: summarizePercentiles(collect((s) => s.interScanGapMs)),
      ttsDuration: summarizePercentiles(collect((s) => s.ttsDurationMs)),
    };
  }

  public clear(): void {
    this.samples = [];
    this.lastScanStartedAtMs = null;
  }
}

export const rfidMetricsCollector = new RfidMetricsCollector();
