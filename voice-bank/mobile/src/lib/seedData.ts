import { Account, Transaction } from "./types";

// Mirror of server/src/seed.js — keep both in sync so the embedded
// offline engine and the mock SSE server answer identically.

export const ACCOUNTS: Account[] = [
  { id: 1, number: "CHK-1001", type: "checking", name: "Everyday Checking", balance: 2543.75, currency: "USD" },
  { id: 2, number: "SAV-2001", type: "savings", name: "Rainy Day Savings", balance: 15200.5, currency: "USD" },
  { id: 3, number: "CRD-3001", type: "credit", name: "Platinum Credit Card", balance: -842.3, currency: "USD", creditLimit: 5000, paymentDueDate: "2026-07-28", minimumDue: 35.0 },
];

export const TRANSACTIONS: Transaction[] = [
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
