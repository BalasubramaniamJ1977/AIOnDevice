import { BankStore, StreamEvent } from "./types";
import { detectIntent, handleMessage } from "./bankEngine";
import { buildLlmMessages, buildMcpSummaryMessages, buildSmallTalkMessages } from "./prompt";
import { streamLocal, StreamCallback, CancelFn } from "./chatClient";
import { ModelSpec } from "./models";

/**
 * GGUF models running INSIDE the app via llama.rn (llama.cpp) — no server,
 * no network. Bundled models ship inside the binary (android assets / iOS
 * bundle, see scripts/fetch-models.mjs) and are copied into the app's
 * documents directory on first use; non-bundled models download in-app.
 */

// Lazy requires keep Node/Jest from loading native modules.
function blob() {
  return require("react-native-blob-util").default;
}

const modelsDir = (): string => `${blob().fs.dirs.DocumentDir}/models`;
const modelPath = (model: ModelSpec): string => `${modelsDir()}/${model.file}`;

async function ensureModelsDir(): Promise<void> {
  const fs = blob().fs;
  if (!(await fs.exists(modelsDir()))) await fs.mkdir(modelsDir());
}

export type ModelStatus = "absent" | "ready";

/**
 * Bundled models are copied out of the app package (bundle-assets:// on
 * Android, the main bundle on iOS) into documents on first use — llama.cpp
 * needs a real file path. Returns the runnable path, or null.
 */
export async function resolveModel(model: ModelSpec): Promise<string | null> {
  const fs = blob().fs;
  const dest = modelPath(model);
  if (await fs.exists(dest)) return dest;
  if (!model.bundled) return null;
  try {
    await ensureModelsDir();
    await fs.cp(fs.asset(`models/${model.file}`), dest);
    return dest;
  } catch {
    // Binary was built without `npm run fetch-models` — fall back to
    // treating it as a downloadable model.
    return null;
  }
}

export async function getModelStatus(model: ModelSpec): Promise<ModelStatus> {
  try {
    return (await resolveModel(model)) ? "ready" : "absent";
  } catch {
    return "absent";
  }
}

export async function downloadModel(
  model: ModelSpec,
  onProgress: (fraction: number) => void
): Promise<void> {
  await ensureModelsDir();
  // Download to a .part file and move into place only on success, so an
  // interrupted download never masquerades as an installed model.
  const partPath = `${modelPath(model)}.part`;
  try {
    const res = await blob()
      .config({ path: partPath, timeout: 0 })
      .fetch("GET", model.url)
      .progress({ interval: 500 }, (received: number, total: number) =>
        onProgress(Number(received) / Math.max(Number(total), 1))
      );
    const status = res.info().status;
    if (status >= 400) throw new Error(`Model download failed (HTTP ${status})`);
    await blob().fs.mv(partPath, modelPath(model));
  } finally {
    await blob().fs.unlink(partPath).catch(() => {});
  }
}

export async function deleteModel(model: ModelSpec): Promise<void> {
  await releaseContext();
  await blob().fs.unlink(modelPath(model)).catch(() => {});
}

// One llama context per app session — loading weights takes seconds, so the
// model stays resident once the first question warms it up. Switching to a
// different model releases the old context first.
let contextPromise: Promise<LlamaContext> | null = null;
let contextModelId: string | null = null;

interface LlamaContext {
  completion(
    params: object,
    onToken: (data: { token: string }) => void
  ): Promise<{ text?: string }>;
  release(): Promise<void>;
}

async function getContext(model: ModelSpec): Promise<LlamaContext> {
  if (contextPromise && contextModelId !== model.id) await releaseContext();
  if (!contextPromise) {
    contextModelId = model.id;
    contextPromise = (async () => {
      const path = await resolveModel(model);
      if (!path) throw new Error(`Model ${model.name} is not on this device`);
      const { initLlama } = require("llama.rn");
      return initLlama({
        model: path,
        n_ctx: 2048,
        // Metal on iOS; ignored where no GPU backend is available (CPU is fine)
        n_gpu_layers: 99,
        use_mlock: true,
        // Leave CPU headroom for TTS/audio — saturating every core makes
        // speech output crackle while the model is generating.
        n_threads: 4,
      });
    })();
    contextPromise.catch(() => {
      contextPromise = null;
      contextModelId = null;
    });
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
  contextModelId = null;
}

/**
 * Reason over data an MCP server pushed to the app: the on-device model
 * rewrites the raw payload into a short spoken explanation, streamed with
 * the usual token contract. Falls back to the verbatim text when the model
 * cannot run, so incoming data is always voiced either way.
 */
export function streamMcpSummary(
  server: string,
  payloadText: string,
  onEvent: StreamCallback,
  model: ModelSpec
): CancelFn {
  let cancelled = false;

  (async () => {
    const emit = (ev: StreamEvent) => {
      if (!cancelled) onEvent(ev);
    };
    emit({ event: "meta", data: { intent: "unknown" } });
    try {
      const ctx = await getContext(model);
      const messages = buildMcpSummaryMessages(server, payloadText);
      if (model.family === "qwen") messages[0].content += "\n/no_think";
      let reply = "";
      const feed = createThinkFilter((token) => {
        reply += token;
        emit({ event: "token", data: { text: token } });
      });
      const result = await ctx.completion(
        {
          messages,
          n_predict: 120,
          temperature: 0.3,
          stop: STOP_TOKENS,
        },
        (data) => {
          if (data.token) feed(data.token);
        }
      );
      emit({ event: "done", data: { reply: stripThink(result.text ?? reply) } });
    } catch {
      // Model unavailable — voice the payload verbatim rather than dropping it.
      emit({ event: "token", data: { text: payloadText } });
      emit({ event: "done", data: { reply: payloadText } });
    }
  })();

  return () => (cancelled = true);
}

/** Minimal surface deviceLlm needs from the MCP layer (see mcp.ts). */
export interface McpToolRunner {
  getTools(): { server: string; name: string; description?: string }[];
  callTool(server: string, tool: string, args: unknown): Promise<{ text: string }>;
}

const TOOL_MARKER = "TOOL_CALL";

/** Stop tokens across supported model families (gemma, qwen). */
const STOP_TOKENS = ["<end_of_turn>", "<|im_end|>"];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Jul 18" — built by hand; Hermes' Intl date formatting can drop fields,
 *  plain arithmetic cannot. Date only: spoken replies end with
 *  "As of Jul 18." rather than reading out a full clock time. */
export function friendlyDate(date = new Date()): string {
  return `${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

/** Strip <think>…</think> reasoning (qwen) from a finished reply. */
export const stripThink = (text: string) =>
  text.replace(/<think>[\s\S]*?<\/think>/g, "").replace(/<\/?think>/g, "").trim();

/** Wrap a token sink so <think> blocks never reach the UI or the speaker. */
export function createThinkFilter(emit: (token: string) => void): (token: string) => void {
  let inThink = false;
  return (token) => {
    if (token.includes("<think>")) {
      inThink = true;
      const before = token.slice(0, token.indexOf("<think>"));
      if (before) emit(before);
      return;
    }
    if (token.includes("</think>")) {
      inThink = false;
      const after = token.slice(token.indexOf("</think>") + "</think>".length);
      if (after.trim()) emit(after.replace(/^\s+/, ""));
      return;
    }
    if (!inThink) emit(token);
  };
}

function parseToolCall(text: string): { server: string; tool: string; arguments: unknown } | null {
  const brace = text.indexOf("{");
  if (brace < 0) return null;
  try {
    const parsed = JSON.parse(text.slice(brace, text.lastIndexOf("}") + 1));
    if (typeof parsed.server === "string" && typeof parsed.tool === "string") return parsed;
  } catch {
    // fall through
  }
  return null;
}

/**
 * Streams an on-device LLM reply with the same meta → token* → done contract
 * as the other engines. When MCP tools are available the model may answer
 * with a single TOOL_CALL line; the call runs against the MCP server and the
 * result is fed back for a final spoken answer (one round, then answer).
 * Transfers are delegated to the deterministic rules engine — money movement
 * never depends on LLM output — and any llama/MCP failure degrades to the
 * rules answer instead of erroring.
 */
export function streamDevice(
  store: BankStore,
  message: string,
  onEvent: StreamCallback,
  model: ModelSpec,
  mcp?: McpToolRunner
): CancelFn {
  const intent = detectIntent(message);
  if (intent === "transfer") {
    return streamLocal(store, message, onEvent);
  }

  // Data-listing intents: the exact rows come from the deterministic engine
  // and render as a card/table; the LLM only narrates the human summary on
  // top instead of reading the table aloud.
  const structured = ["transactions", "accounts", "spending", "balance", "creditDue"].includes(intent);

  let cancelled = false;

  (async () => {
    const emit = (ev: StreamEvent) => {
      if (!cancelled) onEvent(ev);
    };
    // Structured answers: the card carries the facts on screen; the LLM's
    // words are voice-only narration.
    emit({ event: "meta", data: { intent, speakOnly: structured } });
    try {
      if (structured) {
        const rules = handleMessage(store, message);
        if (rules.data) emit({ event: "data", data: rules.data });
      }
      const ctx = await getContext(model);
      const tools = mcp?.getTools() ?? [];
      // Narrow the context by intent: greetings never see account data;
      // unmatched queries carry a guard against volunteering figures.
      const messages =
        intent === "help"
          ? buildSmallTalkMessages(message)
          : buildLlmMessages(store, message, tools, {
              narrateOnly: structured,
              offTopicGuard: intent === "unknown",
            });
      if (model.family === "qwen") {
        // Qwen 3 reasons out loud in <think> blocks — the soft switch
        // suppresses it; the think filter below catches any leftovers.
        messages[0].content += "\n/no_think";
      }

      // First pass: hold tokens back until we know the reply is not a
      // TOOL_CALL line, then stream live.
      let buffer = "";
      let decided = false;
      let isToolCall = false;
      const feed = createThinkFilter((token) => {
        buffer += token;
        if (!decided) {
          const head = buffer.trimStart();
          if (head.length >= TOOL_MARKER.length) {
            decided = true;
            isToolCall = head.startsWith(TOOL_MARKER);
            if (!isToolCall) emit({ event: "token", data: { text: buffer } });
          }
        } else if (!isToolCall) {
          emit({ event: "token", data: { text: token } });
        }
      });
      const result = await ctx.completion(
        {
          messages,
          n_predict: 200,
          temperature: 0.3,
          stop: STOP_TOKENS,
        },
        (data) => {
          if (data.token) feed(data.token);
        }
      );
      let reply = stripThink(result.text ?? buffer);

      if (!decided && !isToolCall && buffer) {
        emit({ event: "token", data: { text: buffer } });
      }

      const call = isToolCall ? parseToolCall(reply) : null;
      if (call && mcp) {
        emit({ event: "token", data: { text: `Fetching ${call.tool} from ${call.server}… ` } });
        const toolResult = await mcp.callTool(call.server, call.tool, call.arguments ?? {});
        emit({ event: "data", data: { mcp: { server: call.server, tool: call.tool, result: toolResult.text } } });
        let finalReply = "";
        const feedFinal = createThinkFilter((token) => {
          finalReply += token;
          emit({ event: "token", data: { text: token } });
        });
        const second = await ctx.completion(
          {
            messages: [
              ...messages,
              { role: "assistant", content: reply },
              {
                role: "user",
                content:
                  `TOOL_RESULT from ${call.tool}:\n${toolResult.text}\n\n` +
                  "Answer the original question in 1-3 short spoken sentences using this result. No markdown.",
              },
            ],
            n_predict: 200,
            temperature: 0.3,
            stop: STOP_TOKENS,
          },
          (data) => {
            if (data.token) feedFinal(data.token);
          }
        );
        reply = stripThink(second.text ?? finalReply);
      }

      emit({ event: "done", data: { reply } });
    } catch (e) {
      // Model missing/corrupt, inference or MCP failure — deterministic
      // fallback. The reply reads like a normal answer, stamped with when
      // the figures were read, instead of an odd "(offline assistant)" tag.
      console.log(
        "Device LLM unavailable, falling back to rules:",
        e instanceof Error ? e.message : String(e)
      );
      const rules = handleMessage(store, message);
      if (!structured && rules.data) emit({ event: "data", data: rules.data });
      const reply = structured
        ? `${rules.reply} As of ${friendlyDate()}.`
        : rules.reply;
      emit({ event: "token", data: { text: reply } });
      emit({ event: "done", data: { reply } });
    }
  })();

  return () => (cancelled = true);
}
