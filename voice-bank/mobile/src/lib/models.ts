/**
 * On-device GGUF model catalog. The single source of truth is models.json
 * at the project root, shared with scripts/fetch-models.mjs so the models
 * that get bundled into the binaries and the models the app knows about
 * can never drift apart.
 */
export interface ModelSpec {
  id: string;
  name: string;
  file: string;
  url: string;
  sizeLabel: string;
  /** true — shipped inside the app binary by `npm run fetch-models`;
   *  false — optional in-app download. */
  bundled: boolean;
  /** Model family for prompt/stop-token quirks (e.g. "qwen" reasons in
   *  <think> tags and stops on <|im_end|>). Default: gemma-style. */
  family?: "qwen";
}

// require() keeps this importable from plain ts-jest tests without
// resolveJsonModule gymnastics in every tsconfig.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const manifest = require("../../models.json") as { models: ModelSpec[] };

export const MODELS: ModelSpec[] = manifest.models;

export const DEVICE_ENGINE_PREFIX = "device:";

export const deviceEngineId = (model: ModelSpec) => DEVICE_ENGINE_PREFIX + model.id;

export const modelForEngine = (engine: string): ModelSpec | undefined =>
  engine.startsWith(DEVICE_ENGINE_PREFIX)
    ? MODELS.find((m) => m.id === engine.slice(DEVICE_ENGINE_PREFIX.length))
    : undefined;
