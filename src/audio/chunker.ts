import { SAMPLE_RATE } from "./mel";

export interface AudioChunkEvent {
  samples: Float32Array;
  startSec: number;
  endSec: number;
}

export interface ChunkerOptions {
  /** Minimum speech duration before allowing a silence split (default: 4s) */
  minChunkSec?: number;
  /** Target chunk duration where silence split becomes eager (default: 20s) */
  targetChunkSec?: number;
  /** Hard maximum chunk duration (must stay under Cohere's 35s limit; default: 28s) */
  maxChunkSec?: number;
  /** RMS threshold below which a frame is considered silence */
  silenceThreshold?: number;
  /** Consecutive silence duration required to trigger a split (default: 0.65s) */
  silenceDurationSec?: number;
}

/**
 * Linearly resample Float32 mono audio from srcRate to 16 kHz.
 */
export function resampleTo16k(input: Float32Array, srcRate: number): Float32Array {
  if (srcRate === SAMPLE_RATE) return input;
  const ratio = srcRate / SAMPLE_RATE;
  const outLen = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[idx] ?? 0;
    const b = input[Math.min(idx + 1, input.length - 1)] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    sum += samples[i] * samples[i];
  }
  return Math.sqrt(sum / samples.length);
}

/**
 * Buffers 16 kHz mono PCM and emits speech chunks on silence boundaries or at maxChunkSec.
 */
export class VadAudioChunker {
  private readonly minSamples: number;
  private readonly targetSamples: number;
  private readonly maxSamples: number;
  private readonly silenceThreshold: number;
  private readonly silenceSamplesNeeded: number;

  private chunks: Float32Array[] = [];
  private bufferedSamples = 0;
  private silenceSamples = 0;
  private speechDetectedInBuffer = false;
  private totalEmittedSamples = 0;

  constructor(options: ChunkerOptions = {}) {
    this.minSamples = Math.round((options.minChunkSec ?? 4) * SAMPLE_RATE);
    this.targetSamples = Math.round((options.targetChunkSec ?? 20) * SAMPLE_RATE);
    this.maxSamples = Math.round(Math.min(options.maxChunkSec ?? 28, 33) * SAMPLE_RATE);
    this.silenceThreshold = options.silenceThreshold ?? 0.012;
    this.silenceSamplesNeeded = Math.round((options.silenceDurationSec ?? 0.65) * SAMPLE_RATE);
  }

  push(samples16k: Float32Array): AudioChunkEvent | null {
    if (samples16k.length === 0) return null;

    const rms = computeRms(samples16k);
    if (rms >= this.silenceThreshold) {
      this.speechDetectedInBuffer = true;
      this.silenceSamples = 0;
    } else {
      this.silenceSamples += samples16k.length;
    }

    this.chunks.push(samples16k);
    this.bufferedSamples += samples16k.length;

    const hitHardLimit = this.bufferedSamples >= this.maxSamples;
    const hitSilenceAfterMin =
      this.speechDetectedInBuffer &&
      this.bufferedSamples >= this.minSamples &&
      this.silenceSamples >= this.silenceSamplesNeeded;
    const hitTargetPause =
      this.speechDetectedInBuffer &&
      this.bufferedSamples >= this.targetSamples &&
      this.silenceSamples >= Math.round(this.silenceSamplesNeeded * 0.5);

    if (hitHardLimit || hitSilenceAfterMin || hitTargetPause) {
      return this.flush(false);
    }
    return null;
  }

  flush(forceKeepSilence = false): AudioChunkEvent | null {
    if (this.bufferedSamples === 0) return null;

    const merged = new Float32Array(this.bufferedSamples);
    let offset = 0;
    for (const c of this.chunks) {
      merged.set(c, offset);
      offset += c.length;
    }

    const startSec = this.totalEmittedSamples / SAMPLE_RATE;
    const endSec = (this.totalEmittedSamples + merged.length) / SAMPLE_RATE;
    this.totalEmittedSamples += merged.length;

    const hadSpeech = this.speechDetectedInBuffer;
    this.chunks = [];
    this.bufferedSamples = 0;
    this.silenceSamples = 0;
    this.speechDetectedInBuffer = false;

    if (!hadSpeech && !forceKeepSilence) {
      return null;
    }
    return { samples: merged, startSec, endSec };
  }

  reset(): void {
    this.chunks = [];
    this.bufferedSamples = 0;
    this.silenceSamples = 0;
    this.speechDetectedInBuffer = false;
    this.totalEmittedSamples = 0;
  }
}
