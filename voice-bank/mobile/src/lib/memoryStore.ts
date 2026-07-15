import { Account, BankStore, Transaction } from "./types";
import { ACCOUNTS, TRANSACTIONS } from "./seedData";

/** Plain-JS BankStore used by unit tests (and as a fallback if SQLite is
 *  unavailable). Behaviour must match sqliteStore. */
export function createMemoryStore(): BankStore {
  const accounts: Account[] = JSON.parse(JSON.stringify(ACCOUNTS));
  const transactions: Transaction[] = JSON.parse(JSON.stringify(TRANSACTIONS));
  let nextTxId = transactions.length + 1;

  return {
    getAccounts: () => accounts,
    getAccount: (id) => accounts.find((a) => a.id === id),
    getTransactions: (accountId, limit) =>
      transactions
        .filter((t) => t.accountId === accountId)
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, limit),
    getSpendingByCategory: (accountId) => {
      const sums = new Map<string, number>();
      for (const t of transactions) {
        if (t.accountId !== accountId || t.amount >= 0) continue;
        sums.set(t.category, (sums.get(t.category) ?? 0) + t.amount);
      }
      return [...sums.entries()]
        .map(([category, total]) => ({ category, total }))
        .sort((a, b) => a.total - b.total);
    },
    updateBalance: (accountId, delta) => {
      const acc = accounts.find((a) => a.id === accountId);
      if (acc) acc.balance = Math.round((acc.balance + delta) * 100) / 100;
    },
    insertTransaction: (t) => {
      transactions.push({ id: nextTxId++, ...t });
    },
    transaction: (fn) => fn(),
  };
}
