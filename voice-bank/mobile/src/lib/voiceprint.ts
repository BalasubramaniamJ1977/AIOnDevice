/**
 * Lightweight on-device speaker voiceprint — pure TypeScript, no native
 * code, fully offline and unit-testable.
 *
 * The print is a compact acoustic signature: average log-mel band energies
 * over voiced frames plus pitch statistics. Enrollment averages several
 * samples; verification is cosine similarity against the enrolled print.
 *
 * This is a privacy-preserving convenience check, NOT banking-grade
 * biometrics — swap `extractVoiceprint` for a real speaker-embedding model
 * (e.g. sherpa-onnx ECAPA-TDNN) behind the same interface for production.
 */

export const VOICEPRINT_SAMPLE_RATE = 16000;
/** Cosine similarity at or above this counts as the same speaker. */
export const DEFAULT_VOICE_THRESHOLD = 0.86;

const FRAME = 512;
const HOP = 256;
const MEL_BANDS = 20;
const FMIN = 80;
const FMAX = 6000;

/** 16-bit little-endian PCM → normalized floats. */
export function pcm16ToFloat(bytes: Uint8Array): Float32Array {
  const n = Math.floor(bytes.length / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = bytes[2 * i] | (bytes[2 * i + 1] << 8);
    if (v >= 0x8000) v -= 0x10000;
    out[i] = v / 32768;
  }
  return out;
}

/** Minimal base64 → bytes decoder (no Buffer dependency in RN/Hermes). */
export function base64ToBytes(b64: string): Uint8Array {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i + 3 < clean.length || (i < clean.length && clean.length % 4 !== 1); i += 4) {
    const n =
      (alphabet.indexOf(clean[i]) << 18) |
      (alphabet.indexOf(clean[i + 1]) << 12) |
      ((i + 2 < clean.length ? alphabet.indexOf(clean[i + 2]) : 0) << 6) |
      (i + 3 < clean.length ? alphabet.indexOf(clean[i + 3]) : 0);
    out[o++] = (n >> 16) & 0xff;
    if (i + 2 < clean.length) out[o++] = (n >> 8) & 0xff;
    if (i + 3 < clean.length) out[o++] = n & 0xff;
  }
  return out.subarray(0, o);
}

/** In-place iterative radix-2 FFT (re/im length must be a power of two). */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let curR = 1;
      let curI = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k];
        const ui = im[i + k];
        const vr = re[i + k + len / 2] * curR - im[i + k + len / 2] * curI;
        const vi = re[i + k + len / 2] * curI + im[i + k + len / 2] * curR;
        re[i + k] = ur + vr;
        im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr;
        im[i + k + len / 2] = ui - vi;
        const nr = curR * wr - curI * wi;
        curI = curR * wi + curI * wr;
        curR = nr;
      }
    }
  }
}

const mel = (f: number) => 2595 * Math.log10(1 + f / 700);
const melInv = (m: number) => 700 * (Math.pow(10, m / 2595) - 1);

function melFilterCenters(sampleRate: number): number[] {
  const centers: number[] = [];
  const lo = mel(FMIN);
  const hi = mel(Math.min(FMAX, sampleRate / 2));
  for (let b = 0; b < MEL_BANDS + 2; b++) {
    centers.push(melInv(lo + ((hi - lo) * b) / (MEL_BANDS + 1)));
  }
  return centers;
}

/** Estimate pitch (Hz) of one frame via normalized autocorrelation; null if unvoiced. */
function framePitch(frame: Float64Array, sampleRate: number): number | null {
  const minLag = Math.floor(sampleRate / 400);
  const maxLag = Math.min(Math.floor(sampleRate / 50), frame.length - 1);
  let energy = 0;
  for (let i = 0; i < frame.length; i++) energy += frame[i] * frame[i];
  if (energy === 0) return null;
  let bestLag = 0;
  let bestCorr = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0;
    for (let i = 0; i + lag < frame.length; i++) corr += frame[i] * frame[i + lag];
    corr /= energy;
    if (corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
  }
  return bestCorr > 0.3 && bestLag > 0 ? sampleRate / bestLag : null;
}

/**
 * Extract a voiceprint vector from mono float samples. Returns null when
 * there is too little voiced audio to characterize the speaker.
 */
export function extractVoiceprint(
  samples: Float32Array,
  sampleRate = VOICEPRINT_SAMPLE_RATE
): number[] | null {
  if (samples.length < FRAME * 4) return null;

  // Global RMS to separate speech frames from silence.
  let rms = 0;
  for (let i = 0; i < samples.length; i++) rms += samples[i] * samples[i];
  rms = Math.sqrt(rms / samples.length);
  const gate = Math.max(rms * 0.5, 1e-4);

  const centers = melFilterCenters(sampleRate);
  const bands = new Float64Array(MEL_BANDS);
  const pitches: number[] = [];
  let voiced = 0;

  const re = new Float64Array(FRAME);
  const im = new Float64Array(FRAME);

  for (let start = 0; start + FRAME <= samples.length; start += HOP) {
    let frameRms = 0;
    for (let i = 0; i < FRAME; i++) {
      const s = samples[start + i];
      frameRms += s * s;
    }
    frameRms = Math.sqrt(frameRms / FRAME);
    if (frameRms < gate) continue;
    voiced++;

    for (let i = 0; i < FRAME; i++) {
      // Hann window
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1));
      re[i] = samples[start + i] * w;
      im[i] = 0;
    }
    const p = framePitch(re, sampleRate);
    if (p) pitches.push(p);

    fft(re, im);
    const binHz = sampleRate / FRAME;
    for (let b = 0; b < MEL_BANDS; b++) {
      const fLo = centers[b];
      const fC = centers[b + 1];
      const fHi = centers[b + 2];
      let e = 0;
      for (let k = Math.ceil(fLo / binHz); k * binHz <= fHi && k < FRAME / 2; k++) {
        const f = k * binHz;
        const weight = f <= fC ? (f - fLo) / (fC - fLo || 1) : (fHi - f) / (fHi - fC || 1);
        if (weight <= 0) continue;
        const mag = re[k] * re[k] + im[k] * im[k];
        e += mag * weight;
      }
      bands[b] += Math.log10(1 + e);
    }
  }

  if (voiced < 8) return null;

  const vector: number[] = [];
  for (let b = 0; b < MEL_BANDS; b++) vector.push(bands[b] / voiced);
  // L2-normalize the spectral part so loudness cancels out.
  const norm = Math.sqrt(vector.reduce((s, v) => s + v * v, 0)) || 1;
  for (let b = 0; b < MEL_BANDS; b++) vector[b] /= norm;

  const pitchMean = pitches.length
    ? pitches.reduce((s, v) => s + v, 0) / pitches.length
    : 0;
  const pitchStd = pitches.length
    ? Math.sqrt(pitches.reduce((s, v) => s + (v - pitchMean) ** 2, 0) / pitches.length)
    : 0;
  vector.push(pitchMean / 400);
  vector.push(pitchStd / 100);

  return vector;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** Enrollment averages several sample prints into one. */
export function averagePrints(prints: number[][]): number[] {
  const out = new Array(prints[0].length).fill(0);
  for (const p of prints) for (let i = 0; i < p.length; i++) out[i] += p[i] / prints.length;
  return out;
}
