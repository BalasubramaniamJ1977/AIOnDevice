import { detectIntent, handleMessage } from "../src/lib/bankEngine";
import { createMemoryStore } from "../src/lib/memoryStore";
import { streamLocal } from "../src/lib/chatClient";
import { StreamEvent } from "../src/lib/types";

describe("intent detection (mirrors server)", () => {
  test.each([
    ["what's my balance", "balance"],
    ["how much do I have in savings", "balance"],
    ["what do I owe on my credit card", "balance"],
    ["show me my recent transactions", "transactions"],
    ["display last five", "transactions"],
    ["display my last 5 transactions", "transactions"],
    ["how much did I spend this month", "spending"],
    ["transfer 100 dollars to savings", "transfer"],
    ["when is my credit card payment due", "creditDue"],
    ["give me an overview of my accounts", "accounts"],
    ["hello", "help"],
    ["thank you", "help"],
    ["thanks", "help"],
    ["goodbye", "help"],
    ["sing me a song", "unknown"],
  ])('classifies "%s" as %s', (text, expected) => {
    expect(detectIntent(text)).toBe(expected);
  });
});

describe("banking queries against the store", () => {
  test("checking balance", () => {
    const r = handleMessage(createMemoryStore(), "what is my checking balance");
    expect(r.reply).toContain("$2,543.75");
  });

  test("savings balance", () => {
    const r = handleMessage(createMemoryStore(), "what is my savings balance");
    expect(r.reply).toContain("$15,200.50");
  });

  test("credit card reports owed and available credit", () => {
    const r = handleMessage(createMemoryStore(), "what do I owe on my credit card");
    expect(r.reply).toContain("$842.30");
    expect(r.reply).toContain("$4,157.70");
  });

  test("transactions lists five, newest first", () => {
    const r = handleMessage(createMemoryStore(), "show my recent transactions");
    const data = r.data as { transactions: { date: string }[] };
    expect(data.transactions).toHaveLength(5);
    const dates = data.transactions.map((t) => t.date);
    expect([...dates].sort().reverse()).toEqual(dates);
  });

  test("spending summary totals only debits", () => {
    const r = handleMessage(createMemoryStore(), "how much did I spend");
    expect(r.reply).toContain("$286.66");
  });

  test("transfer moves the money", () => {
    const store = createMemoryStore();
    const r = handleMessage(store, "transfer 500 to savings");
    expect(r.reply).toContain("$500.00");
    expect(store.getAccount(1)!.balance).toBeCloseTo(2043.75);
    expect(store.getAccount(2)!.balance).toBeCloseTo(15700.5);
  });

  test("transfer refused on insufficient funds", () => {
    const store = createMemoryStore();
    const r = handleMessage(store, "transfer 99999 to savings");
    expect(r.reply).toContain("Insufficient funds");
    expect(store.getAccount(1)!.balance).toBeCloseTo(2543.75);
  });

  test("credit due date", () => {
    const r = handleMessage(createMemoryStore(), "when is my payment due");
    expect(r.reply).toContain("2026-07-28");
    expect(r.reply).toContain("$35.00");
  });
});

describe("local stream (SSE-shaped event contract)", () => {
  function collect(message: string): Promise<StreamEvent[]> {
    return new Promise((resolve) => {
      const events: StreamEvent[] = [];
      streamLocal(createMemoryStore(), message, (ev) => {
        events.push(ev);
        if (ev.event === "done" || ev.event === "error") resolve(events);
      }, 0);
    });
  }

  test("emits meta, tokens, data, done — and tokens rebuild the reply", async () => {
    const events = await collect("what is my balance");
    expect(events[0]).toEqual({ event: "meta", data: { intent: "balance" } });

    const tokens = events.filter((e) => e.event === "token");
    expect(tokens.length).toBeGreaterThan(3);

    const done = events.find((e) => e.event === "done") as Extract<StreamEvent, { event: "done" }>;
    const rebuilt = tokens.map((t) => (t.data as { text: string }).text).join("").trim();
    expect(rebuilt).toBe(done.data.reply);
  });

  test("cancel stops the stream before done", async () => {
    const events: StreamEvent[] = [];
    const cancel = streamLocal(createMemoryStore(), "what is my balance", (ev) => {
      events.push(ev);
      if (events.length === 2) cancel();
    }, 5);
    await new Promise<void>((r) => setTimeout(r, 200));
    expect(events.find((e) => e.event === "done")).toBeUndefined();
  });
});
