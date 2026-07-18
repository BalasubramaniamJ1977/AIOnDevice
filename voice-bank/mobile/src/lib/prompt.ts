import { BankStore } from "./types";

export interface LlmMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface PromptTool {
  server: string;
  name: string;
  description?: string;
}

/**
 * Grounding prompt for LLM engines — mirrors server/src/ollama.js
 * buildMessages so the on-device model and the Ollama server answer from
 * the same facts. Keep them in sync.
 *
 * When MCP tools are connected they are advertised to the model, which may
 * answer with a single TOOL_CALL line instead of prose (see deviceLlm.ts).
 */
/**
 * Small talk / greetings: no account data goes to the model at all, so it
 * cannot volunteer or invent figures. One warm sentence, then an invitation
 * to ask about the accounts.
 */
export function buildSmallTalkMessages(userText: string): LlmMessage[] {
  return [
    {
      role: "system",
      content:
        "You are Voice Bank, a friendly offline banking assistant. The user " +
        "is greeting you or making small talk. Reply warmly in ONE short " +
        "spoken sentence, then invite them to ask about their balances, " +
        "transactions, spending or transfers. You have no account data in " +
        "front of you — never state or invent any figures. No markdown.",
    },
    { role: "user", content: userText },
  ];
}

/**
 * Prompt for reasoning over data another application pushed through an MCP
 * server: the on-device model turns the raw payload into 1-2 spoken
 * sentences before it is voiced out.
 */
export function buildMcpSummaryMessages(server: string, payloadText: string): LlmMessage[] {
  return [
    {
      role: "system",
      content:
        "You are Voice Bank, a professional voice banking assistant. " +
        `The external system "${server}" just pushed the data below to the user. ` +
        "Explain what it means in 1-2 short sentences of plain spoken English — " +
        "your reply is read aloud by text-to-speech. Mention the important " +
        "figures exactly as given; never invent any. No markdown, no lists.\n\n" +
        `PUSHED DATA:\n${payloadText}`,
    },
    { role: "user", content: "What does this mean?" },
  ];
}

export function buildLlmMessages(
  store: BankStore,
  userText: string,
  tools: PromptTool[] = [],
  opts: { narrateOnly?: boolean; offTopicGuard?: boolean } = {}
): LlmMessage[] {
  const accounts = store.getAccounts();
  const transactions = accounts
    .flatMap((a) => store.getTransactions(a.id, 5))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 15);

  const toolSection = tools.length
    ? "\n\nEXTERNAL TOOLS (MCP): you may fetch live external data with these tools:\n" +
      tools
        .map((t) => `- server "${t.server}", tool "${t.name}"${t.description ? `: ${t.description}` : ""}`)
        .join("\n") +
      '\nTo use one, reply with ONLY a single line, nothing else:\n' +
      'TOOL_CALL {"server":"<server>","tool":"<tool>","arguments":{}}\n' +
      "For questions the account data already answers, reply directly instead."
    : "";

  const offTopicNote = opts.offTopicGuard
    ? "\n\nIf the request is NOT clearly about the user's accounts or money, " +
      "do not use the account data at all — reply with one friendly sentence " +
      "and invite them to ask about their account details. Never volunteer " +
      "balances or figures that were not asked for."
    : "";

  const narrationNote = opts.narrateOnly
    ? "\n\nIMPORTANT: the app is ALREADY showing the user an exact table for " +
      "this request. Do NOT list, enumerate or read out the rows or repeat " +
      "every figure. Give a warm, human 1-2 sentence summary of the overall " +
      "picture — patterns, notable items, what stands out."
    : "";

  return [
    {
      role: "system",
      content:
        "You are Voice Bank, a professional voice banking assistant. " +
        "Answer ONLY from the JSON account data below — never invent figures. " +
        "Amounts are USD; negative credit-card balances mean money owed. " +
        "In transactions, a negative amount is a debit (money out) and a " +
        "positive amount is a credit (money in). Use banking language: never " +
        "say 'minus' or read a negative sign — say the amount followed by " +
        "'debit' or 'credit' (for example: $86.42 debit). " +
        "Your reply is read aloud by text-to-speech: 1-3 short sentences of " +
        "plain spoken English. No markdown, no lists, no code.\n\n" +
        `ACCOUNT DATA:\n${JSON.stringify({ accounts, transactions })}` +
        toolSection +
        offTopicNote +
        narrationNote,
    },
    { role: "user", content: userText },
  ];
}
