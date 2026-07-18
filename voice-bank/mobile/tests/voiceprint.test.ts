import {
  averagePrints,
  base64ToBytes,
  cosineSimilarity,
  DEFAULT_VOICE_THRESHOLD,
  extractVoiceprint,
  pcm16ToFloat,
} from "../src/lib/voiceprint";

/** Synthesize a vowel-like voice: harmonics of f0 shaped by a formant
 *  envelope. Different f0 + envelope ≈ a different speaker. */
function synthVoice(
  f0: number,
  formants: { freq: number; width: number }[],
  seconds = 1.2,
  sampleRate = 16000,
  seed = 1
): Float32Array {
  const n = Math.floor(seconds * sampleRate);
  const out = new Float32Array(n);
  let noise = seed;
  const rand = () => {
    noise = (noise * 1103515245 + 12345) % 2147483648;
    return noise / 2147483648 - 0.5;
  };
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    let s = 0;
    for (let h = 1; h * f0 < 6000; h++) {
      const f = h * f0;
      let gain = 0.02;
      for (const fm of formants) {
        gain += Math.exp(-((f - fm.freq) ** 2) / (2 * fm.width ** 2));
      }
      s += gain * Math.sin(2 * Math.PI * f * t);
    }
    out[i] = s * 0.05 + rand() * 0.002;
  }
  return out;
}

const OWNER = () =>
  synthVoice(120, [
    { freq: 500, width: 120 },
    { freq: 1500, width: 200 },
  ]);
const STRANGER = () =>
  synthVoice(235, [
    { freq: 900, width: 150 },
    { freq: 2400, width: 300 },
  ]);

describe("voiceprint extraction", () => {
  test("produces a normalized feature vector from speech-like audio", () => {
    const print = extractVoiceprint(OWNER());
    expect(print).not.toBeNull();
    expect(print!.length).toBe(22); // 20 mel bands + pitch mean + pitch std
  });

  test("returns null for near-silence", () => {
    expect(extractVoiceprint(new Float32Array(16000))).toBeNull();
  });

  test("same speaker scores above the acceptance threshold", () => {
    const a = extractVoiceprint(OWNER())!;
    const b = extractVoiceprint(synthVoice(122, [
      { freq: 510, width: 120 },
      { freq: 1480, width: 200 },
    ], 1.2, 16000, 7))!;
    expect(cosineSimilarity(a, b)).toBeGreaterThanOrEqual(DEFAULT_VOICE_THRESHOLD);
  });

  test("a different voice scores below the acceptance threshold", () => {
    const owner = extractVoiceprint(OWNER())!;
    const stranger = extractVoiceprint(STRANGER())!;
    expect(cosineSimilarity(owner, stranger)).toBeLessThan(DEFAULT_VOICE_THRESHOLD);
  });

  test("averaging enrollment prints keeps the owner similar", () => {
    const prints = [OWNER(), OWNER(), OWNER()].map((s) => extractVoiceprint(s)!);
    const enrolled = averagePrints(prints);
    expect(cosineSimilarity(enrolled, prints[0])).toBeGreaterThan(0.99);
  });
});

describe("PCM plumbing", () => {
  test("base64ToBytes decodes standard base64", () => {
    // "AQID" = bytes 1,2,3
    expect(Array.from(base64ToBytes("AQID"))).toEqual([1, 2, 3]);
    expect(Array.from(base64ToBytes("AQIDBA=="))).toEqual([1, 2, 3, 4]);
  });

  test("pcm16ToFloat converts little-endian samples to [-1, 1)", () => {
    // 0x0000 = 0, 0xFF7F = 32767, 0x0080 = -32768
    const bytes = new Uint8Array([0x00, 0x00, 0xff, 0x7f, 0x00, 0x80]);
    const floats = pcm16ToFloat(bytes);
    expect(floats[0]).toBe(0);
    expect(floats[1]).toBeCloseTo(1, 3);
    expect(floats[2]).toBe(-1);
  });
});
