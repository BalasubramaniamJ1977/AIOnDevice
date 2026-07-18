// Keyword-based intent engine for banking queries. Deliberately rule-based
// (no LLM) so it runs anywhere, instantly, fully offline. The mobile app
// mirrors this logic in mobile/src/lib/bankEngine.ts — keep them in sync.

const fmt = (n, currency = "USD") =>
  new Intl.NumberFormat("en-US", { style: "currency", currency }).format(n);

function detectAccount(text) {
  if (/\b(saving|savings)\b/i.test(text)) return "savings";
  if (/\b(credit|card)\b/i.test(text)) return "credit";
  if (/\bchecking\b/i.test(text)) return "checking";
  return null;
}

function detectIntent(text) {
  const t = text.toLowerCase();
  if (/\b(balance|owe|how much (money|do i have)|funds)\b/.test(t)) return "balance";
  if (/\b(transactions?|recent (activity|purchases)|statement|history|last (five|ten|\d+))\b/.test(t)) return "transactions";
  if (/\b(spend|spent|spending)\b/.test(t)) return "spending";
  if (/\btransfer|move (money|funds)|send\b/.test(t)) return "transfer";
  if (/\b(due|payment due|minimum|bill)\b/.test(t)) return "creditDue";
  if (/\b(accounts?|portfolio|overview|summary)\b/.test(t)) return "accounts";
  if (/\b(hi|hello|hey|help|what can you do|thanks?|thank you|bye|goodbye|good (morning|afternoon|evening|night)|how are you)\b/.test(t)) return "help";
  return "unknown";
}

function handleMessage(db, text) {
  const intent = detectIntent(text);
  const accountType = detectAccount(text);
  const accounts = db.prepare("SELECT * FROM accounts").all();
  const byType = (type) => accounts.find((a) => a.type === type);

  switch (intent) {
    case "balance": {
      const acc = accountType ? byType(accountType) : byType("checking");
      if (!acc) return { intent, reply: "I couldn't find that account.", data: null };
      const reply =
        acc.type === "credit"
          ? `Your ${acc.name} has a balance of ${fmt(Math.abs(acc.balance))} owed, with ${fmt(acc.credit_limit + acc.balance)} of credit available.`
          : `Your ${acc.name} balance is ${fmt(acc.balance)}.`;
      return { intent, reply, data: { account: acc } };
    }

    case "accounts": {
      const lines = accounts.map((a) => `${a.name}: ${fmt(a.balance)}`);
      return {
        intent,
        reply: `You have ${accounts.length} accounts. ${lines.join(". ")}.`,
        data: { accounts },
      };
    }

    case "transactions": {
      const acc = accountType ? byType(accountType) : byType("checking");
      const txs = db
        .prepare("SELECT * FROM transactions WHERE account_id = ? ORDER BY date DESC LIMIT 5")
        .all(acc.id);
      // Banking language: "$86.42 debit", never a spoken minus sign.
      const lines = txs.map(
        (t) =>
          `${t.date}: ${t.description}, ${fmt(Math.abs(t.amount))} ${t.amount < 0 ? "debit" : "credit"}`
      );
      return {
        intent,
        reply: `Here are the last ${txs.length} transactions on your ${acc.name}. ${lines.join(". ")}.`,
        data: { account: acc, transactions: txs },
      };
    }

    case "spending": {
      const acc = accountType ? byType(accountType) : byType("checking");
      const rows = db
        .prepare(
          `SELECT category, SUM(amount) AS total FROM transactions
           WHERE account_id = ? AND amount < 0 GROUP BY category ORDER BY total ASC`
        )
        .all(acc.id);
      const total = rows.reduce((s, r) => s + r.total, 0);
      const top = rows[0];
      return {
        intent,
        reply: `You've spent ${fmt(Math.abs(total))} on your ${acc.name} this month. Your biggest category is ${top.category} at ${fmt(Math.abs(top.total))}.`,
        data: { account: acc, byCategory: rows },
      };
    }

    case "transfer": {
      const m = text.match(/(\d+(?:\.\d{1,2})?)/);
      const amount = m ? parseFloat(m[1]) : null;
      if (!amount) {
        return { intent, reply: "How much would you like to transfer? For example, say: transfer 100 dollars from checking to savings.", data: null };
      }
      const from = byType("checking");
      const to = byType("savings");
      if (from.balance < amount) {
        return { intent, reply: `Insufficient funds. Your ${from.name} only has ${fmt(from.balance)}.`, data: null };
      }
      const doTransfer = db.transaction(() => {
        db.prepare("UPDATE accounts SET balance = balance - ? WHERE id = ?").run(amount, from.id);
        db.prepare("UPDATE accounts SET balance = balance + ? WHERE id = ?").run(amount, to.id);
        const today = new Date().toISOString().slice(0, 10);
        db.prepare(
          "INSERT INTO transactions (account_id, date, description, category, amount) VALUES (?, ?, ?, ?, ?)"
        ).run(from.id, today, "Transfer to Savings", "transfer", -amount);
        db.prepare(
          "INSERT INTO transactions (account_id, date, description, category, amount) VALUES (?, ?, ?, ?, ?)"
        ).run(to.id, today, "Transfer from Checking", "transfer", amount);
      });
      doTransfer();
      const newFrom = db.prepare("SELECT * FROM accounts WHERE id = ?").get(from.id);
      const newTo = db.prepare("SELECT * FROM accounts WHERE id = ?").get(to.id);
      return {
        intent,
        reply: `Done. I transferred ${fmt(amount)} from checking to savings. Checking is now ${fmt(newFrom.balance)} and savings is ${fmt(newTo.balance)}.`,
        data: { from: newFrom, to: newTo, amount },
      };
    }

    case "creditDue": {
      const acc = byType("credit");
      return {
        intent,
        reply: `Your ${acc.name} payment of at least ${fmt(acc.minimum_due)} is due on ${acc.payment_due_date}. The full balance is ${fmt(Math.abs(acc.balance))}.`,
        data: { account: acc },
      };
    }

    case "help": {
      const lower = text.toLowerCase();
      if (/\b(thanks?|thank you)\b/.test(lower)) {
        return {
          intent,
          reply: "You're welcome! Is there anything else you'd like to know about your accounts?",
          data: null,
        };
      }
      if (/\b(bye|goodbye|good night)\b/.test(lower)) {
        return {
          intent,
          reply: "Goodbye! I'm here whenever you need your banking.",
          data: null,
        };
      }
      return {
        intent,
        reply: "Hi! I can check balances, list recent transactions, summarize spending, transfer between accounts, and tell you when your credit card payment is due. Try asking: what's my savings balance?",
        data: null,
      };
    }

    default:
      return {
        intent: "unknown",
        reply: "Sorry, I didn't understand that. Try asking about your balance, recent transactions, spending, or transfers.",
        data: null,
      };
  }
}

module.exports = { handleMessage, detectIntent, detectAccount };
