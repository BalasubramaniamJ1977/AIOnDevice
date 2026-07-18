import { open } from "@op-engineering/op-sqlite";
import { Account, BankStore, Transaction } from "./types";
import { ACCOUNTS, TRANSACTIONS } from "./seedData";

// On-device SQLite store (op-sqlite) — this is what makes banking queries
// work with no network at all. Schema matches server/src/seed.js.

type AccountRow = {
  id: number; number: string; type: string; name: string; balance: number;
  currency: string; credit_limit: number | null; payment_due_date: string | null;
  minimum_due: number | null;
};

const toAccount = (r: AccountRow): Account => ({
  id: r.id,
  number: r.number,
  type: r.type as Account["type"],
  name: r.name,
  balance: r.balance,
  currency: r.currency,
  creditLimit: r.credit_limit,
  paymentDueDate: r.payment_due_date,
  minimumDue: r.minimum_due,
});

type TxRow = {
  id: number; account_id: number; date: string; description: string;
  category: string; amount: number;
};

const toTx = (r: TxRow): Transaction => ({
  id: r.id,
  accountId: r.account_id,
  date: r.date,
  description: r.description,
  category: r.category,
  amount: r.amount,
});

export function createSqliteStore(dbName = "voicebank.db"): BankStore {
  const db = open({ name: dbName });

  const run = (sql: string, params: unknown[] = []) =>
    db.executeSync(sql, params as never[]);
  const all = <T>(sql: string, params: unknown[] = []): T[] =>
    run(sql, params).rows as unknown as T[];
  const first = <T>(sql: string, params: unknown[] = []): T | undefined =>
    all<T>(sql, params)[0];

  run(`CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY,
      number TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL,
      name TEXT NOT NULL,
      balance REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      credit_limit REAL,
      payment_due_date TEXT,
      minimum_due REAL
    )`);
  run(`CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      date TEXT NOT NULL,
      description TEXT NOT NULL,
      category TEXT NOT NULL,
      amount REAL NOT NULL
    )`);

  // executeSync cannot run inside db.transaction(), so transactions are
  // plain BEGIN/COMMIT/ROLLBACK statements around the synchronous work.
  const inTransaction = (fn: () => void) => {
    run("BEGIN");
    try {
      fn();
      run("COMMIT");
    } catch (e) {
      run("ROLLBACK");
      throw e;
    }
  };

  const count = first<{ n: number }>("SELECT COUNT(*) AS n FROM accounts");
  if (!count || count.n === 0) {
    inTransaction(() => {
      for (const a of ACCOUNTS) {
        run(
          `INSERT INTO accounts (id, number, type, name, balance, currency, credit_limit, payment_due_date, minimum_due)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [a.id, a.number, a.type, a.name, a.balance, a.currency,
           a.creditLimit ?? null, a.paymentDueDate ?? null, a.minimumDue ?? null]
        );
      }
      for (const t of TRANSACTIONS) {
        run(
          `INSERT INTO transactions (id, account_id, date, description, category, amount)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [t.id, t.accountId, t.date, t.description, t.category, t.amount]
        );
      }
    });
  }

  return {
    getAccounts: () => all<AccountRow>("SELECT * FROM accounts").map(toAccount),
    getAccount: (id) => {
      const r = first<AccountRow>("SELECT * FROM accounts WHERE id = ?", [id]);
      return r ? toAccount(r) : undefined;
    },
    getTransactions: (accountId, limit) =>
      all<TxRow>(
        "SELECT * FROM transactions WHERE account_id = ? ORDER BY date DESC LIMIT ?",
        [accountId, limit]
      ).map(toTx),
    getSpendingByCategory: (accountId) =>
      all<{ category: string; total: number }>(
        `SELECT category, SUM(amount) AS total FROM transactions
         WHERE account_id = ? AND amount < 0 GROUP BY category ORDER BY total ASC`,
        [accountId]
      ),
    updateBalance: (accountId, delta) => {
      run("UPDATE accounts SET balance = balance + ? WHERE id = ?", [delta, accountId]);
    },
    insertTransaction: (t) => {
      run(
        `INSERT INTO transactions (account_id, date, description, category, amount)
         VALUES (?, ?, ?, ?, ?)`,
        [t.accountId, t.date, t.description, t.category, t.amount]
      );
    },
    transaction: inTransaction,
  };
}
