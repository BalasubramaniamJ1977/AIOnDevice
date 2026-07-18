import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import { SERVER_URL } from "../config";
import { MODELS, modelForEngine } from "./models";

/** Emulators rarely have a working offline speech pack — default to the
 *  online recognizer there for usable transcription accuracy. */
const IS_EMULATOR =
  Platform.OS === "android" &&
  /generic|emulator|sdk_gphone|goldfish|ranchu/i.test(
    String((Platform.constants as { Fingerprint?: string } | undefined)?.Fingerprint ?? "")
  );

/**
 * engine "rules"        — instant deterministic answers, fully on-device.
 * engine "device:<id>"  — a GGUF model from models.json running inside the
 *                         app via llama.rn (bundled or downloaded).
 * engine "<model>"      — an Ollama model name (gemma3:latest, …) reached
 *                         through the active API server for LLM reasoning.
 */
export interface ApiServer {
  id: string;
  name: string;
  url: string;
}

export interface McpServerConfig {
  id: string;
  name: string;
  /** Streamable HTTP endpoint, e.g. https://host/mcp */
  url: string;
  /** Optional bearer token sent as Authorization header. */
  authToken?: string;
  enabled: boolean;
  /** Voice out data this server pushes to the app. */
  speakIncoming: boolean;
}

export interface VoiceAuthSettings {
  /** When true, only the enrolled voice can ask for account information. */
  enabled: boolean;
  /** Cosine-similarity threshold for accepting a speaker (0..1). */
  threshold: number;
}

export interface Settings {
  engine: string;
  apiServers: ApiServer[];
  activeApiServerId: string;
  mcpServers: McpServerConfig[];
  voiceAuth: VoiceAuthSettings;
  /** Force the on-device speech recognizer. Turn off on devices/emulators
   *  without the offline language pack for far better transcription. */
  preferOfflineStt: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  engine: "rules",
  apiServers: [{ id: "default", name: "Local mock server", url: SERVER_URL }],
  activeApiServerId: "default",
  mcpServers: [],
  voiceAuth: { enabled: false, threshold: 0.86 },
  preferOfflineStt: !IS_EMULATOR,
};

const KEY = "voicebank.settings.v2";
const LEGACY_KEY = "voicebank.settings.v1";

export function newId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export function activeApiServer(settings: Settings): ApiServer {
  return (
    settings.apiServers.find((s) => s.id === settings.activeApiServerId) ??
    settings.apiServers[0] ??
    DEFAULT_SETTINGS.apiServers[0]
  );
}

export async function loadSettings(): Promise<Settings> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (raw) return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
    // Migrate v1 ({engine, serverUrl}) to the multi-server shape.
    const legacy = await AsyncStorage.getItem(LEGACY_KEY);
    if (legacy) {
      const v1 = JSON.parse(legacy) as { engine?: string; serverUrl?: string };
      const migrated: Settings = {
        ...DEFAULT_SETTINGS,
        engine: v1.engine ?? "rules",
        apiServers: [
          { id: "default", name: "API server", url: v1.serverUrl ?? SERVER_URL },
        ],
      };
      await saveSettings(migrated);
      return migrated;
    }
    return DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(settings: Settings): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // non-fatal: settings simply won't survive a restart
  }
}

/** Engines the active API server offers ("rules" + whatever Ollama has).
 *  Falls back to rules-only when the server is unreachable. */
export async function fetchEngines(serverUrl: string): Promise<string[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(`${serverUrl}/api/models`, { signal: controller.signal });
    if (!res.ok) return ["rules"];
    const json = (await res.json()) as { engines: string[] };
    return json.engines.length ? json.engines : ["rules"];
  } catch {
    return ["rules"];
  } finally {
    clearTimeout(timer);
  }
}

/** Human label for an engine id. */
export function engineLabel(engine: string): string {
  if (engine === "rules") return "Instant";
  const device = modelForEngine(engine);
  if (device) return `${device.name} (on-device)`;
  return engine.replace(/:latest$/, "");
}

export { MODELS };
