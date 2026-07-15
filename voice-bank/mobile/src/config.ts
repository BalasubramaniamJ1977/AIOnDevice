import { Platform } from "react-native";

/**
 * "local"  — fully offline: banking queries answered by the embedded
 *            engine against on-device SQLite. This is the default.
 * "remote" — stream from the mock SSE server (server/). Same event
 *            contract, so lift-and-shift to a real backend later means
 *            flipping this flag and pointing SERVER_URL at production.
 */
export const API_MODE: "local" | "remote" = "local";

// 10.0.2.2 reaches the host machine from the Android emulator.
export const SERVER_URL =
  Platform.OS === "android" ? "http://10.0.2.2:4000" : "http://localhost:4000";

/** Delay between streamed words in local mode, to mimic a real stream. */
export const LOCAL_TOKEN_DELAY_MS = 30;
