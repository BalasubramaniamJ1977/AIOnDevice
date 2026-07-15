const request = require("supertest");
const Database = require("better-sqlite3");
const { seed } = require("../src/seed");
const { createApp } = require("../src/app");
const { createThinkFilter, buildMessages } = require("../src/ollama");

function freshDb() {
  const db = new Database(":memory:");
  seed(db);
  return db;
}

function parseSse(text) {
  return text
    .split("\n\n")
    .filter(Boolean)
    .map((block) => ({
      event: block.match(/^event: (.+)$/m)?.[1],
      data: JSON.parse(block.match(/^data: (.+)$/m)?.[1] ?? "null"),
    }));
}

describe("think-tag filter (qwen3 reasoning removal)", () => {
  test("strips a whole think block in one chunk", () => {
    const f = createThinkFilter();
    expect(f("<think>secret reasoning</think>The answer is 42.") + f.flush())
      .toBe("The answer is 42.");
  });

  test("strips a think block split across chunks", () => {
    const f = createThinkFilter();
    const out = f("Hello <th") + f("ink>hidden") + f(" stuff</thi") + f("nk> world") + f.flush();
    expect(out).toBe("Hello  world");
  });

  test("passes text with no tags through unchanged", () => {
    const f = createThinkFilter();
    expect(f("Your balance is ") + f("$2,543.75.") + f.flush()).toBe("Your balance is $2,543.75.");
  });

  test("keeps a literal < that is not a tag", () => {
    const f = createThinkFilter();
    expect(f("a < b") + f.flush()).toBe("a < b");
  });
});

describe("LLM prompt grounding", () => {
  test("system prompt embeds the real account snapshot", () => {
    const messages = buildMessages(freshDb(), "what is my balance");
    expect(messages[0].role).toBe("system");
    expect(messages[0].content).toContain("2543.75");
    expect(messages[0].content).toContain("Rainy Day Savings");
    expect(messages[1]).toEqual({ role: "user", content: "what is my balance" });
  });
});

describe("SSE with an LLM engine (Ollama faked)", () => {
  const fakeOllama = {
    listModels: async () => ["gemma3:latest", "qwen3:latest"],
    // eslint-disable-next-line require-yield
    chatStream: async function* (db, model, text) {
      yield "Your checking balance ";
      yield "is $2,543.75.";
    },
  };

  test("GET /api/models lists rules plus Ollama models", async () => {
    const app = createApp(freshDb(), { tokenDelayMs: 0, ollama: fakeOllama });
    const res = await request(app).get("/api/models");
    expect(res.body.engines).toEqual(["rules", "gemma3:latest", "qwen3:latest"]);
  });

  test("model param routes to the LLM and streams its tokens", async () => {
    const app = createApp(freshDb(), { tokenDelayMs: 0, ollama: fakeOllama });
    const res = await request(app)
      .get("/api/chat/stream")
      .query({ q: "what is my balance", model: "gemma3:latest" });

    const events = parseSse(res.text);
    expect(events[0].data).toEqual({ intent: "balance", engine: "llm", model: "gemma3:latest" });
    const done = events.find((e) => e.event === "done");
    expect(done.data.reply).toBe("Your checking balance is $2,543.75.");
  });

  test("transfers bypass the LLM even when a model is selected", async () => {
    const db = freshDb();
    const app = createApp(db, { tokenDelayMs: 0, ollama: fakeOllama });
    const res = await request(app)
      .get("/api/chat/stream")
      .query({ q: "transfer 200 to savings", model: "qwen3:latest" });

    const events = parseSse(res.text);
    expect(events[0].data.engine).toBe("rules");
    const checking = db.prepare("SELECT balance FROM accounts WHERE id = 1").get().balance;
    expect(checking).toBeCloseTo(2343.75);
  });

  test("falls back to rules when Ollama is down", async () => {
    const deadOllama = {
      listModels: async () => [],
      chatStream: async function* () {
        throw new Error("connection refused");
      },
    };
    const app = createApp(freshDb(), { tokenDelayMs: 0, ollama: deadOllama });
    const res = await request(app)
      .get("/api/chat/stream")
      .query({ q: "what is my balance", model: "gemma3:latest" });

    const events = parseSse(res.text);
    const done = events.find((e) => e.event === "done");
    expect(done.data.reply).toContain("$2,543.75");
    expect(done.data.fallback).toContain("connection refused");
  });

  test("GET /api/models still answers when Ollama is down", async () => {
    const app = createApp(freshDb(), { tokenDelayMs: 0, ollama: { listModels: async () => [] } });
    const res = await request(app).get("/api/models");
    expect(res.body.engines).toEqual(["rules"]);
  });
});
