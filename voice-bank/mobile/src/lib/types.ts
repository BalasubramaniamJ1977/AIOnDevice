export interface Account {
  id: number;
  number: string;
  type: "checking" | "savings" | "credit";
  name: string;
  balance: number;
  currency: string;
  creditLimit?: number | null;
  paymentDueDate?: string | null;
  minimumDue?: number | null;
}

export interface Transaction {
  id: number;
  accountId: number;
  date: string;
  description: string;
  category: string;
  amount: number;
}

export type Intent =
  | "balance"
  | "accounts"
  | "transactions"
  | "spending"
  | "transfer"
  | "creditDue"
  | "help"
  | "unknown";

export interface EngineResult {
  intent: Intent;
  reply: string;
  data: unknown;
}

/** One SSE-shaped event. Identical whether it came from the embedded
 *  offline engine or the remote mock server. */
export type StreamEvent =
  | {
      event: "meta";
      /** speakOnly: the reply is narration for the ears only — the UI shows
       *  the structured card and the words are spoken, never displayed. */
      data: { intent: Intent; speakOnly?: boolean };
    }
  | { event: "token"; data: { text: string } }
  | { event: "data"; data: unknown }
  | { event: "done"; data: { reply: string } }
  | { event: "error"; data: { message: string } };

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  /** char index the TTS engine is currently speaking, for highlight */
  spokenUpTo?: number;
  status?: "streaming" | "done";
  /** structured payload (from `data` stream events or MCP pushes),
   *  rendered as a card under the bubble text */
  data?: unknown;
}

/** Storage abstraction so the engine runs on op-sqlite on device and
 *  on a plain in-memory store in Jest. */
export interface BankStore {
  getAccounts(): Account[];
  getAccount(id: number): Account | undefined;
  getTransactions(accountId: number, limit: number): Transaction[];
  getSpendingByCategory(accountId: number): { category: string; total: number }[];
  updateBalance(accountId: number, delta: number): void;
  insertTransaction(t: Omit<Transaction, "id">): void;
  transaction(fn: () => void): void;
}
