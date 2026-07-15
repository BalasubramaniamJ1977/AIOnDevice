import { BankStore } from "./types";

export interface LlmMessage {
  role: "system" | "user";
  content: string;
}

/**
 * Grounding prompt for LLM engines — mirrors server/src/ollama.js
 * buildMessages so the on-device model and the Ollama server answer from
 * the same facts. Keep them in sync.
 */
export function buildLlmMessages(store: BankStore, userText: string): LlmMessage[] {
  const accounts = store.getAccounts();
  const transactions = accounts
    .flatMap((a) => store.getTransactions(a.id, 5))
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 15);

  return [
    {
      role: "system",
      content:
        "You are Voice Bank, a professional voice banking assistant. " +
        "Answer ONLY from the JSON account data below — never invent figures. " +
        "Amounts are USD; negative credit-card balances mean money owed. " +
        "Your reply is read aloud by text-to-speech: 1-3 short sentences of " +
        "plain spoken English. No markdown, no lists, no code.\n\n" +
        `ACCOUNT DATA:\n${JSON.stringify({ accounts, transactions })}`,
    },
    { role: "user", content: userText },
  ];
}
