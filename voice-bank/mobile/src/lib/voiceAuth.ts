import AsyncStorage from "@react-native-async-storage/async-storage";
import { PermissionsAndroid, Platform } from "react-native";
import {
  averagePrints,
  base64ToBytes,
  cosineSimilarity,
  DEFAULT_VOICE_THRESHOLD,
  extractVoiceprint,
  pcm16ToFloat,
  VOICEPRINT_SAMPLE_RATE,
} from "./voiceprint";

/**
 * Voice authentication: the account owner enrolls a voiceprint; afterwards
 * every mic interaction is verified against it and a different speaker is
 * politely refused. Everything runs and stays on the device.
 */

const PRINT_KEY = "voicebank.voiceprint.v1";

export const POLITE_REFUSAL =
  "I'm sorry, but I don't recognize this voice, so I can't share any account " +
  "information right now. If you're the account owner, please try again in a " +
  "quiet place — or manage voice authentication in Settings.";

export const TYPED_REFUSAL =
  "I'm sorry — voice authentication is on, so I can only share account " +
  "details right after verifying the owner's voice. Please tap the mic and " +
  "ask by voice.";

// Lazy require keeps Node/Jest from loading the native recorder.
function recorder() {
  return require("react-native-audio-record").default;
}

let recorderReady = false;
function initRecorder(): void {
  if (recorderReady) return;
  recorder().init({
    sampleRate: VOICEPRINT_SAMPLE_RATE,
    channels: 1,
    bitsPerSample: 16,
    audioSource: 6, // Android VOICE_RECOGNITION
    wavFile: "voiceauth-sample.wav",
  });
  recorderReady = true;
}

async function ensureMicPermission(): Promise<boolean> {
  if (Platform.OS !== "android") return true;
  const granted = await PermissionsAndroid.request(
    PermissionsAndroid.PERMISSIONS.RECORD_AUDIO
  );
  return granted === PermissionsAndroid.RESULTS.GRANTED;
}

/** Record `seconds` of raw PCM from the mic and return normalized floats. */
export async function recordSample(seconds = 2): Promise<Float32Array> {
  if (!(await ensureMicPermission())) throw new Error("Microphone permission denied");
  initRecorder();
  const AudioRecord = recorder();
  const chunks: Uint8Array[] = [];
  const onData = (b64: string) => chunks.push(base64ToBytes(b64));
  AudioRecord.on("data", onData);
  AudioRecord.start();
  await new Promise<void>((r) => setTimeout(r, seconds * 1000));
  await AudioRecord.stop();

  const total = chunks.reduce((s, c) => s + c.length, 0);
  const bytes = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    bytes.set(c, o);
    o += c.length;
  }
  return pcm16ToFloat(bytes);
}

export async function getEnrolledPrint(): Promise<number[] | null> {
  try {
    const raw = await AsyncStorage.getItem(PRINT_KEY);
    return raw ? (JSON.parse(raw) as number[]) : null;
  } catch {
    return null;
  }
}

export async function isEnrolled(): Promise<boolean> {
  return (await getEnrolledPrint()) !== null;
}

export async function clearEnrollment(): Promise<void> {
  await AsyncStorage.removeItem(PRINT_KEY).catch(() => {});
}

/**
 * Enroll from several recorded samples (call recordSample 2-3 times while
 * the owner speaks naturally). Throws when a sample has too little speech.
 */
export async function enrollFromSamples(samples: Float32Array[]): Promise<void> {
  const prints: number[][] = [];
  for (const sample of samples) {
    const print = extractVoiceprint(sample);
    if (!print) {
      throw new Error("I couldn't hear enough speech — please speak for the whole sample.");
    }
    prints.push(print);
  }
  await AsyncStorage.setItem(PRINT_KEY, JSON.stringify(averagePrints(prints)));
}

export interface VerifyResult {
  ok: boolean;
  similarity: number;
}

/** Compare a fresh sample against the enrolled print. */
export async function verifySample(
  sample: Float32Array,
  threshold = DEFAULT_VOICE_THRESHOLD
): Promise<VerifyResult> {
  const enrolled = await getEnrolledPrint();
  if (!enrolled) return { ok: true, similarity: 1 }; // nothing enrolled → nothing to enforce
  const print = extractVoiceprint(sample);
  if (!print) return { ok: false, similarity: 0 }; // no speech → don't unlock
  const similarity = cosineSimilarity(enrolled, print);
  return { ok: similarity >= threshold, similarity };
}
