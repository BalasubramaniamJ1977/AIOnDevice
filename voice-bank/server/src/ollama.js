// Bridge to a local Ollama instance (gemma3/qwen3) for LLM-generated
// replies. The LLM only verbalizes — every fact comes from the SQLite
// snapshot we inject, and transfers never go through the LLM at all.

const OLLAMA_URL = process.env.OLLAMA_URL || "http://localhost:11434";

/** Chat-capable local models, newest-style first. Embedding models are
 *  filtered out; returns [] when Ollama isn't running. */
async function listModels() {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return [];
    const json = await res.json();
    return json.models
      .map((m) => m.name)
      .filter((n) => !/embed/i.test(n));
  } catch {
    return [];
  }
}

/**
 * Removes <think>…</think> blocks from a token stream (qwen3 emits its
 * reasoning inside them). Handles tags split across chunk boundaries by
 * holding back text that could be the start of a tag.
 */
function createThinkFilter() {
  let buffer = "";
  let inThink = false;

  function filter(chunk) {
    buffer += chunk;
    let out = "";

    while (buffer.length > 0) {
      if (inThink) {
        const end = buffer.indexOf("</think>");
        if (end === -1) {
          // keep a tail that might hold a partial closing tag
          buffer = buffer.slice(-8);
          return out;
        }
        buffer = buffer.slice(end + "</think>".length);
        inThink = false;
      } else {
        const start = buffer.indexOf("<think>");
        if (start === -1) {
          // emit everything except a tail that might be a partial "<think>"
          const safe = buffer.length - 7;
          const idx = buffer.lastIndexOf("<");
          const keepFrom = idx > safe && idx !== -1 ? idx : buffer.length;
          out += buffer.slice(0, keepFrom);
          buffer = buffer.slice(keepFrom);
          return out;
        }
        out += buffer.slice(0, start);
        buffer = buffer.slice(start + "<think>".length);
        inThink = true;
      }
    }
    return out;
  }

  // Emits whatever the tag-lookahead was holding back once the stream ends.
  filter.flush = function flush() {
    const tail = inThink ? "" : buffer;
    buffer = "";
    return tail;
  };

  return filter;
}

/** Everything the LLM is allowed to know: a compact snapshot of the DB. */
function snapshot(db) {
  const accounts = db.prepare("SELECT * FROM accounts").all();
  const transactions = db
    .prepare("SELECT account_id, date, description, category, amount FROM transactions ORDER BY date DESC LIMIT 15")
    .all();
  return { accounts, transactions };
}

function buildMessages(db, userText) {
  return [
    {
      role: "system",
      content:
        "You are Voice Bank, a professional voice banking assistant. " +
        "Answer ONLY from the JSON account data below — never invent figures. " +
        "Amounts are USD; negative credit-card balances mean money owed. " +
        "Your reply is read aloud by text-to-speech: 1-3 short sentences of " +
        "plain spoken English. No markdown, no lists, no code.\n\n" +
        `ACCOUNT DATA:\n${JSON.stringify(snapshot(db))}`,
    },
    { role: "user", content: userText },
  ];
}

/**
 * Streams reply text chunks from Ollama. Retries once on CPU
 * (num_gpu: 0) — some machines crash CUDA inference.
 */
async function* chatStream(db, model, userText) {
  const attempt = (extraOptions) =>
    fetch(`${OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: buildMessages(db, userText),
        stream: true,
        think: false,
        options: { temperature: 0.3, num_predict: 150, ...extraOptions },
      }),
    });

  let res = await attempt({});
  if (!res.ok) res = await attempt({ num_gpu: 0 });
  if (!res.ok) throw new Error(`Ollama responded ${res.status}: ${await res.text()}`);

  const filter = createThinkFilter();
  const decoder = new TextDecoder();
  let pending = "";

  for await (const raw of res.body) {
    pending += decoder.decode(raw, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.error) throw new Error(`Ollama stream error: ${msg.error}`);
      const text = filter(msg.message?.content ?? "");
      if (text) yield text;
      if (msg.done) {
        const tail = filter.flush();
        if (tail) yield tail;
        return;
      }
    }
  }
  const tail = filter.flush();
  if (tail) yield tail;
}

module.exports = { listModels, chatStream, createThinkFilter, buildMessages, OLLAMA_URL };
