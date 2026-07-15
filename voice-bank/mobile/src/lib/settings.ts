import AsyncStorage from "@react-native-async-storage/async-storage";
import { SERVER_URL } from "../config";

/**
 * engine "rules"  — instant deterministic answers, fully on-device.
 * engine "<model>" — an Ollama model name (gemma3:latest, qwen3:latest, …)
 *                    reached through the SSE server for LLM reasoning.
 */
export interface Settings {
  engine: string;
  serverUrl: string;
}

export const DEFAULT_SETTINGS: Settings = {
  engine: "rules",
  serverUrl: SERVER_URL,
};

const KEY = "voicebank.settings.v1";

export async function loadSettings(): Promise<Settings> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    return raw ? { ...DEFAULT_SETTINGS, ...JSON.parse(raw) } : DEFAULT_SETTINGS;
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

/** Engines the server offers right now ("rules" + whatever Ollama has).
 *  Falls back to rules-only when the server is unreachable. */
export async function fetchEngines(serverUrl: string): Promise<string[]> {
  try {
    const res = await fetch(`${serverUrl}/api/models`, {
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return ["rules"];
    const json = (await res.json()) as { engines: string[] };
    return json.engines.length ? json.engines : ["rules"];
  } catch {
    return ["rules"];
  }
}

/** Human label for an engine id. */
export function engineLabel(engine: string): string {
  if (engine === "rules") return "Instant";
  if (engine === "gemma3n:device") return "Gemma 3n (on-device)";
  return engine.replace(/:latest$/, "");
}
