const express = require("express");
const cors = require("cors");
const { handleMessage } = require("./intents");
const defaultOllama = require("./ollama");

// Streams the reply over SSE so the client renders it incrementally.
// Two engines share one event contract:
//   event: meta   -> { intent, engine, model? }
//   event: token  -> { text }        (repeated)
//   event: data   -> { ...payload }  (structured result, optional)
//   event: done   -> { reply }       (full text, terminal)
//
// engine "rules" answers deterministically from SQLite; any other value
// is an Ollama model name (e.g. gemma3:latest) that verbalizes over a
// data snapshot. Transfers ALWAYS run through the rules engine — money
// movement must never depend on LLM output.
function createApp(db, { tokenDelayMs = 30, ollama = defaultOllama } = {}) {
  const app = express();
  app.use(cors());
  app.use(express.json());

  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));

  app.get("/api/models", async (_req, res) => {
    res.json({ engines: ["rules", ...(await ollama.listModels())] });
  });

  app.get("/api/accounts", (_req, res) => {
    res.json(db.prepare("SELECT * FROM accounts").all());
  });

  app.get("/api/accounts/:id/balance", (req, res) => {
    const acc = db.prepare("SELECT * FROM accounts WHERE id = ?").get(req.params.id);
    if (!acc) return res.status(404).json({ error: "account not found" });
    res.json({ id: acc.id, name: acc.name, balance: acc.balance, currency: acc.currency });
  });

  app.get("/api/accounts/:id/transactions", (req, res) => {
    const acc = db.prepare("SELECT * FROM accounts WHERE id = ?").get(req.params.id);
    if (!acc) return res.status(404).json({ error: "account not found" });
    const limit = Math.min(parseInt(req.query.limit || "10", 10), 50);
    const txs = db
      .prepare("SELECT * FROM transactions WHERE account_id = ? ORDER BY date DESC LIMIT ?")
      .all(acc.id, limit);
    res.json(txs);
  });

  // SSE chat endpoint. GET with ?q=&model= so RN EventSource clients work;
  // POST {message, model} is accepted too.
  const streamHandler = async (req, res) => {
    const message = (req.method === "GET" ? req.query.q : req.body?.message) || "";
    const model = (req.method === "GET" ? req.query.model : req.body?.model) || "rules";
    if (!message.trim()) {
      return res.status(400).json({ error: "empty message" });
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });

    const send = (event, payload) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    let aborted = false;
    req.on("close", () => (aborted = true));

    const rules = handleMessage(db, message);
    const useLlm = model !== "rules" && rules.intent !== "transfer";

    const streamRulesReply = async () => {
      for (const word of rules.reply.split(" ")) {
        if (aborted) return false;
        send("token", { text: word + " " });
        if (tokenDelayMs > 0) await new Promise((r) => setTimeout(r, tokenDelayMs));
      }
      return true;
    };

    if (useLlm) {
      send("meta", { intent: rules.intent, engine: "llm", model });
      let reply = "";
      try {
        for await (const chunk of ollama.chatStream(db, model, message)) {
          if (aborted) return;
          reply += chunk;
          send("token", { text: chunk });
        }
        if (rules.data) send("data", rules.data);
        send("done", { reply: reply.trim() });
      } catch (err) {
        // Ollama unavailable — degrade gracefully to the deterministic answer.
        if (aborted) return;
        send("token", { text: "(offline assistant) " });
        if (!(await streamRulesReply())) return;
        if (rules.data) send("data", rules.data);
        send("done", { reply: `(offline assistant) ${rules.reply}`, fallback: String(err.message) });
      }
      return res.end();
    }

    send("meta", { intent: rules.intent, engine: "rules" });
    if (!(await streamRulesReply())) return;
    if (rules.data) send("data", rules.data);
    send("done", { reply: rules.reply });
    res.end();
  };

  app.get("/api/chat/stream", streamHandler);
  app.post("/api/chat/stream", streamHandler);

  // Non-streaming variant for simple clients and tests.
  app.post("/api/chat", (req, res) => {
    const message = req.body?.message || "";
    if (!message.trim()) return res.status(400).json({ error: "empty message" });
    res.json(handleMessage(db, message));
  });

  return app;
}

module.exports = { createApp };
