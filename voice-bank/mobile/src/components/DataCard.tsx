import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { Account, Transaction } from "../lib/types";

/**
 * Card layout for structured information. Every structured payload the
 * assistant produces — bank engine `data` events (accounts, transactions,
 * spending, transfers) and data received over MCP — renders as a card
 * under the spoken reply, so figures are scannable, not just audible.
 */

const fmt = (n: number, currency = "USD") =>
  new Intl.NumberFormat("en-US", { style: "currency", currency }).format(n);

const mask = (number: string) => `•••• ${number.slice(-4)}`;

function Row({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, accent && styles.rowAccent]}>{value}</Text>
    </View>
  );
}

function Card({ title, badge, children }: { title: string; badge?: string; children: React.ReactNode }) {
  return (
    <View style={styles.card}>
      <View style={styles.cardHeader}>
        <Text style={styles.cardTitle}>{title}</Text>
        {badge ? <Text style={styles.badge}>{badge}</Text> : null}
      </View>
      {children}
    </View>
  );
}

function AccountCard({ account }: { account: Account }) {
  const isCredit = account.type === "credit";
  return (
    <Card title={account.name} badge={mask(account.number)}>
      <Row
        label={isCredit ? "Balance owed" : "Balance"}
        value={fmt(Math.abs(account.balance), account.currency)}
        accent
      />
      {isCredit && account.creditLimit != null && (
        <Row label="Available credit" value={fmt(account.creditLimit + account.balance, account.currency)} />
      )}
      {isCredit && account.paymentDueDate && (
        <Row label="Payment due" value={`${fmt(account.minimumDue ?? 0)} on ${account.paymentDueDate}`} />
      )}
    </Card>
  );
}

function TransactionsCard({ account, transactions }: { account?: Account; transactions: Transaction[] }) {
  return (
    <Card title={account ? `${account.name} — recent activity` : "Recent activity"}>
      {transactions.map((t) => (
        <View style={styles.row} key={t.id}>
          <View style={styles.txLeft}>
            <Text style={styles.rowValue}>{t.description}</Text>
            <Text style={styles.rowLabel}>
              {t.date} · {t.category} · {t.amount < 0 ? "debit" : "credit"}
            </Text>
          </View>
          <Text style={[styles.rowValue, t.amount > 0 ? styles.positive : undefined]}>
            {fmt(Math.abs(t.amount))}
          </Text>
        </View>
      ))}
    </Card>
  );
}

function SpendingCard({ account, byCategory }: { account?: Account; byCategory: { category: string; total: number }[] }) {
  const total = byCategory.reduce((s, r) => s + r.total, 0);
  return (
    <Card title={account ? `${account.name} — spending` : "Spending"} badge={fmt(Math.abs(total))}>
      {byCategory.map((r) => (
        <Row key={r.category} label={r.category} value={fmt(Math.abs(r.total))} />
      ))}
    </Card>
  );
}

function TransferCard({ from, to, amount }: { from: Account; to: Account; amount: number }) {
  return (
    <Card title="Transfer complete" badge={fmt(amount)}>
      <Row label={from.name} value={fmt(from.balance)} />
      <Row label={to.name} value={fmt(to.balance)} accent />
    </Card>
  );
}

function McpCard({ server, payload }: { server: string; payload: unknown }) {
  const entries =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? Object.entries(payload as Record<string, unknown>).filter(([, v]) => v != null)
      : null;
  return (
    <Card title={`From ${server}`} badge="MCP">
      {entries && entries.length > 0 ? (
        entries.slice(0, 8).map(([k, v]) => (
          <Row key={k} label={k} value={typeof v === "string" ? v : JSON.stringify(v)} />
        ))
      ) : (
        <Text style={styles.rowValue}>{typeof payload === "string" ? payload : JSON.stringify(payload)}</Text>
      )}
    </Card>
  );
}

/** Renders the right card for a structured payload; null when the shape is unknown. */
export default function DataCard({ payload }: { payload: unknown }) {
  if (!payload || typeof payload !== "object") return null;
  const d = payload as {
    account?: Account;
    accounts?: Account[];
    transactions?: Transaction[];
    byCategory?: { category: string; total: number }[];
    from?: Account;
    to?: Account;
    amount?: number;
    mcp?: { server: string; tool?: string; result?: unknown; payload?: unknown };
  };

  if (d.mcp) return <McpCard server={d.mcp.server} payload={d.mcp.payload ?? d.mcp.result} />;
  if (d.transactions && d.transactions.length) return <TransactionsCard account={d.account} transactions={d.transactions} />;
  if (d.byCategory && d.byCategory.length) return <SpendingCard account={d.account} byCategory={d.byCategory} />;
  if (d.from && d.to && typeof d.amount === "number") return <TransferCard from={d.from} to={d.to} amount={d.amount} />;
  if (d.accounts && d.accounts.length)
    return (
      <View>
        {d.accounts.map((a) => (
          <AccountCard key={a.id} account={a} />
        ))}
      </View>
    );
  if (d.account) return <AccountCard account={d.account} />;
  return null;
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: "#161d29",
    borderColor: "#273246",
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    marginTop: 8,
    minWidth: 230,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 6,
  },
  cardTitle: { color: "#e6e9ef", fontSize: 13.5, fontWeight: "700", flexShrink: 1 },
  badge: {
    color: "#7dd3fc",
    fontSize: 11,
    fontWeight: "700",
    backgroundColor: "#16324a",
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    overflow: "hidden",
    marginLeft: 8,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 3,
  },
  txLeft: { flexShrink: 1 },
  rowLabel: { color: "#8a92a0", fontSize: 12 },
  rowValue: { color: "#e6e9ef", fontSize: 13.5, fontWeight: "600" },
  rowAccent: { color: "#6ee7a0" },
  positive: { color: "#6ee7a0" },
});
