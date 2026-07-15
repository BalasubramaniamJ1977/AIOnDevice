import { Platform } from "react-native";
import { BankStore, StreamEvent } from "./types";
import { detectIntent, handleMessage } from "./bankEngine";
import { buildLlmMessages } from "./prompt";
import { streamLocal, StreamCallback, CancelFn } from "./chatClient";

/**
 * Gemma 3n running INSIDE the app via llama.rn (llama.cpp) — no server, no
 * PC, no network after the one-time model download. The GGUF weights are
 * ~3 GB, far too big to bundle in an app binary, so they download once to
 * the app's documents directory and load from there forever after.
 */
export const DEVICE_ENGINE = "gemma3n:device";

export const MODEL_URL =
  "https://huggingface.co/unsloth/gemma-3n-E2B-it-GGUF/resolve/main/gemma-3n-E2B-it-Q4_K_M.gguf";
export const MODEL_SIZE_LABEL = "3.0 GB";
const MODEL_FILENAME = "gemma-3n-E2B-it-Q4_K_M.gguf";

// Lazy requires keep web builds and Node tests from loading native modules.
function fs() {
  return require("expo-file-system/legacy");
}
function modelPath(): string {
  return fs().documentDirectory + MODEL_FILENAME;
}

export type ModelStatus = "unsupported" | "absent" | "ready";

export async function getModelStatus(): Promise<ModelStatus> {
  if (Platform.OS === "web") return "unsupported";
  try {
    const info = await fs().getInfoAsync(modelPath());
    return info.exists ? "ready" : "absent";
  } catch {
    return "unsupported";
  }
}

export async function downloadModel(onProgress: (fraction: number) => void): Promise<void> {
  const FileSystem = fs();
  const resumable = FileSystem.createDownloadResumable(
    MODEL_URL,
    modelPath(),
    {},
    (p: { totalBytesWritten: number; totalBytesExpectedToWrite: number }) =>
      onProgress(p.totalBytesWritten / Math.max(p.totalBytesExpectedToWrite, 1))
  );
  const result = await resumable.downloadAsync();
  if (!result || result.status >= 400) {
    throw new Error(`Model download failed (HTTP ${result?.status ?? "unknown"})`);
  }
}

export async function deleteModel(): Promise<void> {
  await releaseContext();
  await fs().deleteAsync(modelPath(), { idempotent: true });
}

// One llama context per app session — loading 3 GB of weights takes a few
// seconds, so it stays resident once the first question warms it up.
let contextPromise: Promise<LlamaContext> | null = null;

interface LlamaContext {
  completion(
    params: object,
    onToken: (data: { token: string }) => void
  ): Promise<{ text?: string }>;
  release(): Promise<void>;
}

function getContext(): Promise<LlamaContext> {
  if (!contextPromise) {
    contextPromise = (async () => {
      const { initLlama } = require("llama.rn");
      return initLlama({
        model: modelPath(),
        n_ctx: 2048,
        // Metal on iOS; ignored where no GPU backend is available (CPU is fine)
        n_gpu_layers: 99,
        use_mlock: true,
      });
    })();
    contextPromise.catch(() => (contextPromise = null));
  }
  return contextPromise;
}

async function releaseContext(): Promise<void> {
  if (!contextPromise) return;
  try {
    const ctx = await contextPromise;
    await ctx.release();
  } catch {
    // already gone
  }
  contextPromise = null;
}

/**
 * Streams a Gemma 3n reply with the same meta → token* → done contract as
 * the other engines. Transfers are delegated to the deterministic rules
 * engine — money movement never depends on LLM output — and any llama
 * failure degrades to the rules answer instead of erroring.
 */
export function streamDevice(store: BankStore, message: string, onEvent: StreamCallback): CancelFn {
  const intent = detectIntent(message);
  if (intent === "transfer") {
    return streamLocal(store, message, onEvent);
  }

  let cancelled = false;

  (async () => {
    const emit = (ev: StreamEvent) => {
      if (!cancelled) onEvent(ev);
    };
    emit({ event: "meta", data: { intent } });
    try {
      const ctx = await getContext();
      let reply = "";
      const result = await ctx.completion(
        {
          messages: buildLlmMessages(store, message),
          n_predict: 200,
          temperature: 0.3,
          stop: ["<end_of_turn>"],
        },
        (data) => {
          if (!data.token) return;
          reply += data.token;
          emit({ event: "token", data: { text: data.token } });
        }
      );
      emit({ event: "done", data: { reply: (result.text ?? reply).trim() } });
    } catch {
      // Model missing/corrupt or inference failed — deterministic fallback.
      const rules = handleMessage(store, message);
      const reply = `(offline assistant) ${rules.reply}`;
      emit({ event: "token", data: { text: reply } });
      emit({ event: "done", data: { reply } });
    }
  })();

  return () => (cancelled = true);
}
