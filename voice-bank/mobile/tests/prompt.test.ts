import { buildLlmMessages } from "../src/lib/prompt";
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
