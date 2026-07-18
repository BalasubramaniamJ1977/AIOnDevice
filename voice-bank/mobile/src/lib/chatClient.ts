import { BankStore, StreamEvent } from "./types";
import { handleMessage } from "./bankEngine";

export type StreamCallback = (ev: StreamEvent) => void;
export type CancelFn = () => void;

/**
 * Streams a reply for `message`, emitting SSE-shaped events. The embedded
 * engine and the remote server produce identical event sequences:
 *   meta -> token* -> data? -> done
 */
export function streamLocal(
  store: BankStore,
  message: string,
  onEvent: StreamCallback,
  tokenDelayMs = 30
): CancelFn {
  let cancelled = false;

  (async () => {
    try {
      const result = handleMessage(store, message);
      onEvent({ event: "meta", data: { intent: result.intent } });
      for (const word of result.reply.split(" ")) {
        if (cancelled) return;
        onEvent({ event: "token", data: { text: word + " " } });
        if (tokenDelayMs > 0) await new Promise<void>((r) => setTimeout(r, tokenDelayMs));
      }
      if (cancelled) return;
      if (result.data) onEvent({ event: "data", data: result.data });
      onEvent({ event: "done", data: { reply: result.reply } });
    } catch (e) {
      onEvent({ event: "error", data: { message: String(e) } });
    }
  })();

  return () => (cancelled = true);
}

/** Streams from the SSE server using react-native-sse. `model` selects the
 *  engine server-side: "rules" or an Ollama model name for LLM replies. */
export function streamRemote(
  serverUrl: string,
  message: string,
  onEvent: StreamCallback,
  model = "rules"
): CancelFn {
  // Imported lazily so unit tests (Node) never load the RN dependency.
  const EventSource = require("react-native-sse").default;
  const url = `${serverUrl}/api/chat/stream?q=${encodeURIComponent(message)}&model=${encodeURIComponent(model)}`;
  const es = new EventSource(url);

  const forward = (event: StreamEvent["event"]) => (e: { data: string }) => {
    onEvent({ event, data: JSON.parse(e.data) } as StreamEvent);
    if (event === "done") es.close();
  };

  es.addEventListener("meta", forward("meta"));
  es.addEventListener("token", forward("token"));
  es.addEventListener("data", forward("data"));
  es.addEventListener("done", forward("done"));
  es.addEventListener("error", (e: unknown) => {
    onEvent({ event: "error", data: { message: `Connection failed: ${JSON.stringify(e)}` } });
    es.close();
  });

  return () => es.close();
}
