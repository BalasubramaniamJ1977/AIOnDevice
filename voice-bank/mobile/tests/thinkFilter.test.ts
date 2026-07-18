import { createThinkFilter, friendlyDate, stripThink } from "../src/lib/deviceLlm";

describe("friendlyDate", () => {
  test("month and day only — no clock time in spoken replies", () => {
    expect(friendlyDate(new Date(2026, 6, 18, 6, 43))).toBe("Jul 18");
    expect(friendlyDate(new Date(2026, 11, 3, 0, 5))).toBe("Dec 3");
  });
});

describe("qwen <think> handling", () => {
  test("stripThink removes reasoning blocks from a finished reply", () => {
    expect(stripThink("<think>sum the rows</think>You spent $286.66.")).toBe(
      "You spent $286.66."
    );
    expect(stripThink("plain answer")).toBe("plain answer");
  });

  test("createThinkFilter drops streamed tokens inside think blocks", () => {
    const out: string[] = [];
    const feed = createThinkFilter((t) => out.push(t));
    ["<think>", "internal ", "reasoning", "</think>", "Your ", "balance ", "is $5."].forEach(feed);
    expect(out.join("")).toBe("Your balance is $5.");
  });

  test("passes everything through for models without think blocks", () => {
    const out: string[] = [];
    const feed = createThinkFilter((t) => out.push(t));
    ["Your ", "balance ", "is ", "$2,543.75."].forEach(feed);
    expect(out.join("")).toBe("Your balance is $2,543.75.");
  });
});
