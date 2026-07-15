// Seed data for the mock bank. The mobile app embeds the same dataset
// (mobile/src/lib/seedData.ts) so offline and server modes return
// identical answers.

const ACCOUNTS = [
  { id: 1, number: "CHK-1001", type: "checking", name: "Everyday Checking", balance: 2543.75, currency: "USD" },
  { id: 2, number: "SAV-2001", type: "savings", name: "Rainy Day Savings", balance: 15200.5, currency: "USD" },
  { id: 3, number: "CRD-3001", type: "credit", name: "Platinum Credit Card", balance: -842.3, currency: "USD", creditLimit: 5000, paymentDueDate: "2026-07-28", minimumDue: 35.0 },
];

const TRANSACTIONS = [
  { id: 1, accountId: 1, date: "2026-07-14", description: "Whole Foods Market", category: "groceries", amount: -86.42 },
  { id: 2, accountId: 1, date: "2026-07-13", description: "Shell Gas Station", category: "fuel", amount: -45.0 },
  { id: 3, accountId: 1, date: "2026-07-12", description: "Payroll Deposit - Acme Corp", category: "income", amount: 3200.0 },
  { id: 4, accountId: 1, date: "2026-07-11", description: "Netflix Subscription", category: "entertainment", amount: -15.99 },
  { id: 5, accountId: 1, date: "2026-07-10", description: "Starbucks Coffee", category: "dining", amount: -6.75 },
  { id: 6, accountId: 1, date: "2026-07-08", description: "Electric Bill - City Power", category: "utilities", amount: -132.5 },
  { id: 7, accountId: 2, date: "2026-07-09", description: "Transfer from Checking", category: "transfer", amount: 500.0 },
  { id: 8, accountId: 2, date: "2026-07-01", description: "Interest Payment", category: "interest", amount: 12.85 },
  { id: 9, accountId: 3, date: "2026-07-13", description: "Amazon.com Purchase", category: "shopping", amount: -129.99 },
  { id: 10, accountId: 3, date: "2026-07-11", description: "Uber Ride", category: "transport", amount: -24.5 },
  { id: 11, accountId: 3, date: "2026-07-07", description: "Olive Garden Dinner", category: "dining", amount: -68.4 },
];

function seed(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY,
      number TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL,
      name TEXT NOT NULL,
      balance REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      credit_limit REAL,
      payment_due_date TEXT,
      minimum_due REAL
    );
    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY,
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      date TEXT NOT NULL,
      description TEXT NOT NULL,
      category TEXT NOT NULL,
      amount REAL NOT NULL
    );
  `);

  const hasData = db.prepare("SELECT COUNT(*) AS n FROM accounts").get().n > 0;
  if (hasData) return;

  const insAcc = db.prepare(
    `INSERT INTO accounts (id, number, type, name, balance, currency, credit_limit, payment_due_date, minimum_due)
     VALUES (@id, @number, @type, @name, @balance, @currency, @creditLimit, @paymentDueDate, @minimumDue)`
  );
  const insTx = db.prepare(
    `INSERT INTO transactions (id, account_id, date, description, category, amount)
     VALUES (@id, @accountId, @date, @description, @category, @amount)`
  );

  const run = db.transaction(() => {
    for (const a of ACCOUNTS) {
      insAcc.run({ creditLimit: null, paymentDueDate: null, minimumDue: null, ...a });
    }
    for (const t of TRANSACTIONS) insTx.run(t);
  });
  run();
}

module.exports = { seed, ACCOUNTS, TRANSACTIONS };
