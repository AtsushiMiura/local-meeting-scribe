/**
 * Cohere Transcribe 2 / Nano Audio Frontend:
 * - 16 kHz mono Float32 PCM in [-1, 1]
 * - Pre-emphasis 0.97
 * - n_fft = 512, win_length = 400 (25 ms), hop_length = 160 (10 ms), Hann window
 * - 128-bin log-Mel spectrogram with per-feature mean/std normalization
 */

export const SAMPLE_RATE = 16000;
export const N_FFT = 512;
export const WIN_LENGTH = 400;
export const HOP_LENGTH = 160;
export const N_MELS = 128;
export const PRE_EMPHASIS = 0.97;

const hannWindow = (() => {
  const w = new Float32Array(WIN_LENGTH);
  for (let i = 0; i < WIN_LENGTH; i++) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / WIN_LENGTH));
  }
  return w;
})();

function hzToMel(hz: number): number {
  return 2595 * Math.log10(1 + hz / 700);
}

function melToHz(mel: number): number {
  return 700 * (Math.pow(10, mel / 2595) - 1);
}

function createMelFilterbank(sampleRate: number, nFft: number, nMels: number): Float32Array[] {
  const nFreqs = Math.floor(nFft / 2) + 1;
  const fMin = 0;
  const fMax = sampleRate / 2;
  const melMin = hzToMel(fMin);
  const melMax = hzToMel(fMax);

  const melPoints = new Float32Array(nMels + 2);
  for (let i = 0; i < nMels + 2; i++) {
    melPoints[i] = melMin + ((melMax - melMin) * i) / (nMels + 1);
  }
  const hzPoints = Array.from(melPoints, melToHz);
  const binFreqs = new Float32Array(nFreqs);
  for (let k = 0; k < nFreqs; k++) {
    binFreqs[k] = (sampleRate * k) / nFft;
  }

  const filters: Float32Array[] = [];
  for (let m = 0; m < nMels; m++) {
    const fLeft = hzPoints[m];
    const fCenter = hzPoints[m + 1];
    const fRight = hzPoints[m + 2];
    const filter = new Float32Array(nFreqs);
    const enorm = 2.0 / Math.max(fRight - fLeft, 1e-8);
    for (let k = 0; k < nFreqs; k++) {
      const f = binFreqs[k];
      if (f >= fLeft && f <= fCenter && fCenter > fLeft) {
        filter[k] = ((f - fLeft) / (fCenter - fLeft)) * enorm;
      } else if (f > fCenter && f <= fRight && fRight > fCenter) {
        filter[k] = ((fRight - f) / (fRight - fCenter)) * enorm;
      }
    }
    filters.push(filter);
  }
  return filters;
}

const melFilters = createMelFilterbank(SAMPLE_RATE, N_FFT, N_MELS);

/**
 * In-place radix-2 Cooley-Tukey FFT for power-of-2 length arrays.
 */
function fftRadix2(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      const half = len >> 1;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextWRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextWRe;
      }
    }
  }
}

export interface MelSpectrogramResult {
  /** Flattened [1, numFrames, N_MELS] in row-major order */
  data: Float32Array;
  numFrames: number;
  nMels: number;
}

export function computeLogMelSpectrogram(samples: Float32Array): MelSpectrogramResult {
  const n = samples.length;
  if (n === 0) {
    return { data: new Float32Array(0), numFrames: 0, nMels: N_MELS };
  }

  // Pre-emphasis
  const pre = new Float32Array(n);
  pre[0] = samples[0];
  for (let i = 1; i < n; i++) {
    pre[i] = samples[i] - PRE_EMPHASIS * samples[i - 1];
  }

  const numFrames = Math.max(1, Math.floor((n - WIN_LENGTH) / HOP_LENGTH) + 1);
  const nFreqs = Math.floor(N_FFT / 2) + 1;
  const re = new Float32Array(N_FFT);
  const im = new Float32Array(N_FFT);
  const power = new Float32Array(nFreqs);

  // The encoder consumes frame-major features.
  const mel = new Float32Array(N_MELS * numFrames);
  const padOffset = Math.floor((N_FFT - WIN_LENGTH) / 2);

  for (let frame = 0; frame < numFrames; frame++) {
    const start = frame * HOP_LENGTH;
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < WIN_LENGTH; i++) {
      const idx = start + i;
      const val = idx < n ? pre[idx] : 0;
      re[padOffset + i] = val * hannWindow[i];
    }
    fftRadix2(re, im);

    for (let k = 0; k < nFreqs; k++) {
      power[k] = re[k] * re[k] + im[k] * im[k];
    }

    for (let m = 0; m < N_MELS; m++) {
      const filt = melFilters[m];
      let energy = 0;
      for (let k = 0; k < nFreqs; k++) {
        energy += filt[k] * power[k];
      }
      mel[frame * N_MELS + m] = Math.log(Math.max(energy, 1e-10));
    }
  }

  // Per-feature normalization (zero mean, unit variance across frames)
  for (let m = 0; m < N_MELS; m++) {
    let sum = 0;
    for (let t = 0; t < numFrames; t++) {
      sum += mel[t * N_MELS + m];
    }
    const mean = sum / numFrames;
    let sqSum = 0;
    for (let t = 0; t < numFrames; t++) {
      const d = mel[t * N_MELS + m] - mean;
      sqSum += d * d;
    }
    const std = Math.sqrt(sqSum / Math.max(numFrames - 1, 1)) + 1e-5;
    for (let t = 0; t < numFrames; t++) {
      mel[t * N_MELS + m] = (mel[t * N_MELS + m] - mean) / std;
    }
  }

  return { data: mel, numFrames, nMels: N_MELS };
}
