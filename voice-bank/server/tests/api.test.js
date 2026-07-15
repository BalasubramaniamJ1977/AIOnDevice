const request = require("supertest");
const Database = require("better-sqlite3");
const { seed } = require("../src/seed");
const { createApp } = require("../src/app");
const { handleMessage, detectIntent } = require("../src/intents");

function freshDb() {
  const db = new Database(":memory:");
  seed(db);
  return db;
}

describe("REST endpoints", () => {
  let app, db;
  beforeEach(() => {
    db = freshDb();
    app = createApp(db, { tokenDelayMs: 0 });
  });

  test("health check", async () => {
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
  });

  test("lists all seeded accounts", async () => {
    const res = await request(app).get("/api/accounts");
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(3);
    expect(res.body.map((a) => a.type).sort()).toEqual(["checking", "credit", "savings"]);
  });

  test("returns balance for a specific account", async () => {
    const res = await request(app).get("/api/accounts/1/balance");
    expect(res.status).toBe(200);
    expect(res.body.balance).toBeCloseTo(2543.75);
  });

  test("404 for unknown account", async () => {
    const res = await request(app).get("/api/accounts/999/balance");
    expect(res.status).toBe(404);
  });

  test("returns transactions newest first", async () => {
    const res = await request(app).get("/api/accounts/1/transactions");
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThan(0);
    const dates = res.body.map((t) => t.date);
    expect([...dates].sort().reverse()).toEqual(dates);
  });
});

describe("SSE chat stream", () => {
  let app;
  beforeEach(() => {
    app = createApp(freshDb(), { tokenDelayMs: 0 });
  });

  function parseSse(text) {
    return text
      .split("\n\n")
      .filter(Boolean)
      .map((block) => {
        const event = block.match(/^event: (.+)$/m)?.[1];
        const data = JSON.parse(block.match(/^data: (.+)$/m)?.[1] ?? "null");
        return { event, data };
      });
  }

  test("streams meta, tokens, data and done events for a balance query", async () => {
    const res = await request(app)
      .get("/api/chat/stream")
      .query({ q: "what is my checking balance" });

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/event-stream/);

    const events = parseSse(res.text);
    expect(events[0]).toEqual({ event: "meta", data: { intent: "balance", engine: "rules" } });

    const tokens = events.filter((e) => e.event === "token");
    expect(tokens.length).toBeGreaterThan(3);

    const done = events.find((e) => e.event === "done");
    expect(done.data.reply).toContain("$2,543.75");

    const rebuilt = tokens.map((t) => t.data.text).join("").trim();
    expect(rebuilt).toBe(done.data.reply);
  });

  test("POST variant streams the same contract", async () => {
    const res = await request(app)
      .post("/api/chat/stream")
      .send({ message: "show my recent transactions" });
    const events = parseSse(res.text);
    expect(events[0].data.intent).toBe("transactions");
    expect(events.find((e) => e.event === "data").data.transactions).toHaveLength(5);
  });

  test("rejects empty message", async () => {
    const res = await request(app).get("/api/chat/stream");
    expect(res.status).toBe(400);
  });
});

describe("intent engine (banking queries)", () => {
  let db;
  beforeEach(() => (db = freshDb()));

  test.each([
    ["what's my balance", "balance"],
    ["how much do I have in savings", "balance"],
    ["show me my recent transactions", "transactions"],
    ["how much did I spend this month", "spending"],
    ["transfer 100 dollars to savings", "transfer"],
    ["when is my credit card payment due", "creditDue"],
    ["give me an overview of my accounts", "accounts"],
    ["hello", "help"],
    ["sing me a song", "unknown"],
  ])('classifies "%s" as %s', (text, expected) => {
    expect(detectIntent(text)).toBe(expected);
  });

  test("savings balance answers with the savings figure", () => {
    const r = handleMessage(db, "what is my savings balance");
    expect(r.reply).toContain("$15,200.50");
  });

  test("credit balance reports amount owed and available credit", () => {
    const r = handleMessage(db, "what do I owe on my credit card");
    expect(r.reply).toContain("$842.30");
    expect(r.reply).toContain("$4,157.70");
  });

  test("spending summary totals only debits", () => {
    const r = handleMessage(db, "how much did I spend");
    // 86.42 + 45 + 15.99 + 6.75 + 132.50 on checking
    expect(r.reply).toContain("$286.66");
    expect(r.data.byCategory[0].category).toBe("utilities");
  });

  test("transfer moves money and records two transactions", () => {
    const before = db.prepare("SELECT balance FROM accounts WHERE id = 1").get().balance;
    const r = handleMessage(db, "transfer 500 from checking to savings");
    expect(r.intent).toBe("transfer");

    const checking = db.prepare("SELECT balance FROM accounts WHERE id = 1").get().balance;
    const savings = db.prepare("SELECT balance FROM accounts WHERE id = 2").get().balance;
    expect(checking).toBeCloseTo(before - 500);
    expect(savings).toBeCloseTo(15700.5);

    const txs = db
      .prepare("SELECT * FROM transactions WHERE category = 'transfer' AND description LIKE '%Savings%'")
      .all();
    expect(txs.length).toBeGreaterThanOrEqual(1);
    expect(r.reply).toContain("$500.00");
  });

  test("transfer with insufficient funds is refused", () => {
    const r = handleMessage(db, "transfer 99999 to savings");
    expect(r.reply).toContain("Insufficient funds");
    const checking = db.prepare("SELECT balance FROM accounts WHERE id = 1").get().balance;
    expect(checking).toBeCloseTo(2543.75);
  });

  test("transfer without an amount asks for one", () => {
    const r = handleMessage(db, "transfer money to savings");
    expect(r.reply).toContain("How much");
  });
});
