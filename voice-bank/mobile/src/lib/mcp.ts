/**
 * Minimal Model Context Protocol (MCP) client over Streamable HTTP.
 *
 * Two jobs:
 *  1. Call tools on configured MCP servers (tools/list, tools/call) so the
 *     assistant can fetch external data.
 *  2. RECEIVE data other applications push through an MCP server — the
 *     client keeps a GET event stream open and surfaces every server →
 *     client notification, which the app renders as a card and voices out.
 *
 * Pure TypeScript over fetch + react-native-sse; no native code, works
 * identically on Android and iOS.
 */
import { McpServerConfig } from "./settings";

export const MCP_PROTOCOL_VERSION = "2025-06-18";

export interface McpToolInfo {
  server: string;
  name: string;
  description?: string;
  inputSchema?: unknown;
}

/** A piece of data pushed by (or fetched from) an MCP server. */
export interface McpIncoming {
  server: string;
  title: string;
  /** Human/spoken form of the payload. */
  text: string;
  payload: unknown;
}

interface JsonRpcMessage {
  jsonrpc: "2.0";
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
}

/** Extract a spoken sentence from an arbitrary MCP payload. */
export function speakableText(payload: unknown): string {
  if (payload == null) return "";
  if (typeof payload === "string") return payload;
  if (typeof payload !== "object") return String(payload);
  const obj = payload as Record<string, unknown>;
  for (const key of ["text", "message", "summary", "description", "data"]) {
    const v = obj[key];
    if (typeof v === "string") return v;
  }
  return JSON.stringify(payload);
}

/** Flatten MCP `content` blocks (tool results) into plain text. */
function contentToText(content: unknown): string {
  if (!Array.isArray(content)) return speakableText(content);
  return content
    .map((c) => {
      const block = c as Record<string, unknown>;
      if (block.type === "text" && typeof block.text === "string") return block.text;
      return JSON.stringify(block);
    })
    .join("\n");
}

/** Parse an SSE-formatted body (Streamable HTTP servers may answer POSTs
 *  with text/event-stream) and return the JSON-RPC response messages. */
function parseSseBody(body: string): JsonRpcMessage[] {
  const messages: JsonRpcMessage[] = [];
  for (const chunk of body.split(/\n\n+/)) {
    const data = chunk
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim())
      .join("\n");
    if (!data) continue;
    try {
      messages.push(JSON.parse(data));
    } catch {
      // ignore non-JSON keep-alives
    }
  }
  return messages;
}

export class McpClient {
  private nextId = 1;
  private sessionId: string | null = null;
  private stream: { close(): void } | null = null;
  serverInfo: { name?: string; version?: string } = {};

  constructor(readonly cfg: McpServerConfig) {}

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
      ...(this.sessionId ? { "Mcp-Session-Id": this.sessionId } : {}),
      ...(this.cfg.authToken ? { Authorization: `Bearer ${this.cfg.authToken}` } : {}),
      ...extra,
    };
  }

  private async post(message: JsonRpcMessage): Promise<JsonRpcMessage | null> {
    const res = await fetch(this.cfg.url, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(message),
    });
    const session = res.headers.get("mcp-session-id");
    if (session) this.sessionId = session;
    if (!res.ok) throw new Error(`MCP ${this.cfg.name}: HTTP ${res.status}`);
    if (res.status === 202) return null; // accepted notification
    const contentType = res.headers.get("content-type") ?? "";
    const body = await res.text();
    if (!body) return null;
    if (contentType.includes("text/event-stream")) {
      const replies = parseSseBody(body);
      return replies.find((m) => m.id === message.id) ?? replies[replies.length - 1] ?? null;
    }
    return JSON.parse(body);
  }

  private async rpc(method: string, params?: Record<string, unknown>): Promise<unknown> {
    const reply = await this.post({ jsonrpc: "2.0", id: this.nextId++, method, params });
    if (reply?.error) throw new Error(`MCP ${this.cfg.name}: ${reply.error.message}`);
    return reply?.result;
  }

  private async notify(method: string, params?: Record<string, unknown>): Promise<void> {
    await this.post({ jsonrpc: "2.0", method, params });
  }

  async initialize(): Promise<void> {
    const result = (await this.rpc("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "voice-bank", version: "1.0.0" },
    })) as { serverInfo?: { name?: string; version?: string } } | undefined;
    this.serverInfo = result?.serverInfo ?? {};
    await this.notify("notifications/initialized");
  }

  async listTools(): Promise<McpToolInfo[]> {
    const result = (await this.rpc("tools/list")) as
      | { tools?: { name: string; description?: string; inputSchema?: unknown }[] }
      | undefined;
    return (result?.tools ?? []).map((t) => ({
      server: this.cfg.name,
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    }));
  }

  async callTool(name: string, args: unknown): Promise<{ text: string; raw: unknown }> {
    const result = (await this.rpc("tools/call", {
      name,
      arguments: (args ?? {}) as Record<string, unknown>,
    })) as { content?: unknown; isError?: boolean } | undefined;
    const text = contentToText(result?.content);
    if (result?.isError) throw new Error(`MCP tool ${name} failed: ${text}`);
    return { text, raw: result };
  }

  /**
   * Open the server → client event stream (Streamable HTTP GET). Every
   * JSON-RPC notification the server pushes becomes an McpIncoming — this
   * is how other applications hand data to the app to be voiced out.
   */
  openStream(onIncoming: (msg: McpIncoming) => void): void {
    // Lazy require so Node/Jest never load the RN dependency.
    const EventSource = require("react-native-sse").default;
    const es = new EventSource(this.cfg.url, {
      headers: this.headers({ Accept: "text/event-stream" }),
      pollingInterval: 0, // keep a single long-lived stream, no re-polling
    });
    es.addEventListener("message", (e: { data: string | null }) => {
      if (!e.data) return;
      let msg: JsonRpcMessage;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!msg.method) return; // responses to our own requests
      const params = msg.params ?? {};
      onIncoming({
        server: this.cfg.name,
        title: msg.method.replace(/^notifications\//, ""),
        text: speakableText(
          (params as Record<string, unknown>).data ?? params
        ),
        payload: params,
      });
    });
    es.addEventListener("error", () => {
      // react-native-sse retries on its own; nothing to do
    });
    this.stream = es;
  }

  close(): void {
    this.stream?.close();
    this.stream = null;
  }
}

export interface McpConnection {
  client: McpClient;
  tools: McpToolInfo[];
  error?: string;
}

/**
 * Manages one McpClient per enabled configured server. Implements the
 * McpToolRunner surface deviceLlm.ts consumes.
 */
export class McpManager {
  private connections: McpConnection[] = [];

  static async connect(
    configs: McpServerConfig[],
    onIncoming: (cfg: McpServerConfig, msg: McpIncoming) => void
  ): Promise<McpManager> {
    const manager = new McpManager();
    await Promise.all(
      configs
        .filter((c) => c.enabled && c.url.trim())
        .map(async (cfg) => {
          const client = new McpClient(cfg);
          try {
            await client.initialize();
            const tools = await client.listTools().catch(() => []);
            client.openStream((msg) => onIncoming(cfg, msg));
            manager.connections.push({ client, tools });
          } catch (e) {
            manager.connections.push({
              client,
              tools: [],
              error: e instanceof Error ? e.message : String(e),
            });
          }
        })
    );
    return manager;
  }

  get status(): { name: string; tools: number; error?: string }[] {
    return this.connections.map((c) => ({
      name: c.client.cfg.name,
      tools: c.tools.length,
      error: c.error,
    }));
  }

  get connectedCount(): number {
    return this.connections.filter((c) => !c.error).length;
  }

  getTools(): McpToolInfo[] {
    return this.connections.flatMap((c) => c.tools);
  }

  async callTool(server: string, tool: string, args: unknown): Promise<{ text: string }> {
    const conn = this.connections.find((c) => c.client.cfg.name === server && !c.error);
    if (!conn) throw new Error(`MCP server "${server}" is not connected`);
    return conn.client.callTool(tool, args);
  }

  closeAll(): void {
    for (const c of this.connections) c.client.close();
    this.connections = [];
  }
}
