# Voice Bank — offline voice banking assistant

A React Native (Expo) voice assistant with a chat interface. You talk to it,
your words appear on screen live while you speak (STT), it answers banking
questions from an on-device SQLite database, and reads the answer aloud while
highlighting each word as it is spoken (TTS). Works **completely offline**.

## Assistant engines (⚙️ settings in the app)

The gear icon in the header opens Settings, where you choose who answers:

| Engine | What it is | Trade-off |
|---|---|---|
| **Instant** (default) | Deterministic rules engine, on-device | Exact figures, instant, limited phrasing |
| **Gemma 3n (on-device)** | Gemma 3n running inside the app via `llama.rn` (llama.cpp) | Conversational with zero network/PC after a one-time 3 GB model download in settings; needs a ~6 GB+ RAM phone; not available in the web preview |
| **gemma3 / gemma3n / qwen3 / …** | Local LLM via Ollama, streamed over SSE | Conversational, understands free-form questions; needs the API server + Ollama on your LAN; slower |

The model list is fetched live from `GET /api/models` (server proxies
`ollama list`), so any model you `ollama pull` appears automatically.
LLM replies are grounded in a SQLite snapshot injected into the prompt —
the model verbalizes real data, it never invents accounts. **Transfers always
run through the deterministic engine**, even in LLM mode: money movement
must never depend on LLM output. STT and TTS stay on-device in every mode —
text LLMs cannot hear or speak; they do the reasoning in the middle.
Note: small local models can make arithmetic mistakes when computing
derived sums; figures they quote directly from the data are reliable.

```
voice-bank/
├── mobile/     Expo app (Android + iOS)
│   ├── src/lib/bankEngine.ts    intent engine (balance, transactions, spending, transfer, credit due)
│   ├── src/lib/sqliteStore.ts   on-device SQLite (expo-sqlite) — the offline data source
│   ├── src/lib/memoryStore.ts   in-memory store used by unit tests
│   ├── src/lib/chatClient.ts    streaming client: embedded engine OR remote SSE, same events
│   ├── src/lib/voice.ts         STT (expo-speech-recognition) + TTS (expo-speech) hooks
│   ├── src/screens/ChatScreen.tsx
│   ├── tests/                   Jest suite (20 tests)
│   └── maestro/chat-flow.yaml   UI E2E flow (Maestro)
└── server/     Mock banking API — Node/Express + better-sqlite3 + SSE
    ├── src/app.js               REST + SSE endpoints
    ├── src/intents.js           same intent engine (JS mirror)
    ├── src/seed.js              seed accounts + transactions
    └── tests/api.test.js        Jest + supertest E2E suite (23 tests)
```

## How "offline" works

- **STT** — `expo-speech-recognition` with `requiresOnDeviceRecognition` (iOS)
  and `EXTRA_PREFER_OFFLINE` (Android). Live partial results render in the
  "Listening…" bar while you talk. Requires the offline speech pack:
  Android: Settings → Google → Voice → Offline speech recognition → English.
  iOS: on-device dictation is built in (iPhone Xs or newer).
- **TTS** — `expo-speech` uses the OS voice engine, no network. As it speaks,
  `onBoundary` events drive the green word-by-word highlight in the bubble.
- **Data** — accounts and transactions live in on-device SQLite
  (`expo-sqlite`), seeded on first launch.
- **Chat streaming** — in `local` mode the embedded engine emits the same
  `meta → token* → data → done` events the SSE server sends, so the UI
  streams identically with zero network.

## Run the mobile app

Native modules (speech recognition, SQLite) need a development build — not
Expo Go:

```bash
cd mobile
npm install
npx expo run:android        # Android: emulator or USB device
npx expo run:ios            # iOS: requires a Mac with Xcode
```

No Mac? Build iOS in the cloud: `npx eas build -p ios --profile development`.

## Run the mock SSE server (optional)

The app is fully offline by default. To exercise the client-server path:

```bash
cd server
npm install
npm start                   # http://localhost:4000
```

Then in `mobile/src/config.ts` set `API_MODE = "remote"`. The Android
emulator reaches your machine as `10.0.2.2` (already configured).

Endpoints:

| Endpoint | Description |
|---|---|
| `GET /api/health` | health check |
| `GET /api/accounts` | all accounts |
| `GET /api/accounts/:id/balance` | one balance |
| `GET /api/accounts/:id/transactions?limit=10` | transactions |
| `GET /api/chat/stream?q=...` / `POST` | **SSE** chat stream |
| `POST /api/chat` | non-streaming chat |

SSE contract (identical in local mode):

```
event: meta    data: {"intent":"balance"}
event: token   data: {"text":"Your "}        (repeated per word)
event: data    data: {...structured result}
event: done    data: {"reply":"full text"}
```

## Things to ask

- "What's my checking balance?" / "How much do I have in savings?"
- "What do I owe on my credit card?"
- "Show me my recent transactions"
- "How much did I spend this month?"
- "Transfer 100 dollars to savings" (actually updates SQLite)
- "When is my credit card payment due?"

## Tests

```bash
cd server && npm test       # 23 tests: REST, SSE contract, intents, transfers
cd mobile && npm test       # 20 tests: engine, stores, stream contract
cd mobile && npm run typecheck
```

UI E2E (on an emulator/device with the app installed):

```bash
maestro test mobile/maestro/chat-flow.yaml
```

## Lift and shift to production

1. **Real backend**: implement the four SSE events on your banking API, then
   set `API_MODE = "remote"` and `SERVER_URL` in `mobile/src/config.ts`.
   Nothing else in the app changes.
2. **Store deployment**: `npx eas build -p android` / `-p ios` produce store
   binaries; `app.json` already has bundle IDs (`com.voicebank.app`) and the
   microphone/speech permission strings.
3. **Keep both engines**: ship offline mode as a fallback when the device has
   no connectivity — the UI cannot tell the difference.
