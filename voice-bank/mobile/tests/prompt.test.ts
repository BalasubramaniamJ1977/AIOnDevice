import {
  buildLlmMessages,
  buildMcpSummaryMessages,
  buildSmallTalkMessages,
} from "../src/lib/prompt";
import { createMemoryStore } from "../src/lib/memoryStore";

describe("LLM grounding prompt (shared by on-device Gemma 3n and Ollama)", () => {
  test("system prompt embeds the real account snapshot", () => {
    const messages = buildLlmMessages(createMemoryStore(), "what is my balance?");
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe("system");
    expect(messages[0].content).toContain("2543.75");
    expect(messages[0].content).toContain("Rainy Day Savings");
    expect(messages[0].content).toContain("Platinum Credit Card");
    expect(messages[1]).toEqual({ role: "user", content: "what is my balance?" });
  });

  test("includes recent transactions, newest first, capped at 15", () => {
    const messages = buildLlmMessages(createMemoryStore(), "hi");
    const data = JSON.parse(messages[0].content.split("ACCOUNT DATA:\n")[1]);
    expect(data.transactions.length).toBeLessThanOrEqual(15);
    const dates = data.transactions.map((t: { date: string }) => t.date);
    expect([...dates].sort().reverse()).toEqual(dates);
    expect(data.transactions[0].description).toBe("Whole Foods Market");
  });

  test("instructs the model to speak plainly and not invent figures", () => {
    const [system] = buildLlmMessages(createMemoryStore(), "hi");
    expect(system.content).toMatch(/never invent figures/i);
    expect(system.content).toMatch(/no markdown/i);
  });
});

describe("narrate-only mode (table shown by the app, LLM summarizes)", () => {
  test("instructs the model not to read the table aloud", () => {
    const [system] = buildLlmMessages(createMemoryStore(), "show my transactions", [], {
      narrateOnly: true,
    });
    expect(system.content).toMatch(/ALREADY showing/i);
    expect(system.content).toMatch(/do not list/i);
  });

  test("absent by default so normal answers are unaffected", () => {
    const [system] = buildLlmMessages(createMemoryStore(), "hi");
    expect(system.content).not.toMatch(/ALREADY showing/i);
  });
});

describe("small talk and off-topic guarding", () => {
  test("greetings get a prompt with no account data at all", () => {
    const [system] = buildSmallTalkMessages("hey how are you");
    expect(system.content).not.toContain("ACCOUNT DATA");
    expect(system.content).not.toContain("2543.75");
    expect(system.content).toMatch(/never state or invent any figures/i);
  });

  test("unknown-intent prompt carries the off-topic guard", () => {
    const [system] = buildLlmMessages(createMemoryStore(), "what's the weather", [], {
      offTopicGuard: true,
    });
    expect(system.content).toMatch(/never volunteer/i);
    expect(system.content).toMatch(/invite them to ask/i);
  });
});

describe("MCP push reasoning prompt", () => {
  test("embeds the server name and pushed payload for spoken summarization", () => {
    const messages = buildMcpSummaryMessages("alerts-hub", '{"card":"fraud hold","amount":120}');
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe("system");
    expect(messages[0].content).toContain('"alerts-hub"');
    expect(messages[0].content).toContain("fraud hold");
    expect(messages[0].content).toMatch(/read aloud/i);
    expect(messages[0].content).toMatch(/never invent/i);
  });
});
