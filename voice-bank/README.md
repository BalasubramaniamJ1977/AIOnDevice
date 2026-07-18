# Voice Bank — offline voice banking assistant

A **plain React Native** (no Expo) voice assistant with a chat interface. You
talk to it, your words appear on screen live while you speak (STT), it answers
banking questions from an on-device SQLite database, and reads the answer
aloud while highlighting each word as it is spoken (TTS). Works **completely
offline** — and when a network is available it can connect to **MCP servers**
to exchange data with other applications: data pushed to the app is shown as
a card and **voiced out**.

Structured answers (balances, transactions, spending, transfers, MCP data)
always render as **cards** under the spoken reply.

## Architecture (per requirements.txt)

```
Microphone → Voice auth (on-device voiceprint) → STT (on-device)
    → Engine (rules | on-device GGUF LLM via llama.cpp | Ollama over SSE)
        → MCP tool calling (when servers are configured)
    → TTS (on-device) → Speaker            + card UI for structured data
```

| requirements.txt component | Implementation today | Upgrade path |
|---|---|---|
| ASR | OS speech recognizer, offline mode (`@react-native-voice/voice`) | whisper.cpp via `whisper.rn` behind the same `useSpeechToText` hook |
| VAD / Wake word | recognizer built-in end-pointing | Silero VAD before ASR |
| Local LLM | **Gemma 3 1B GGUF bundled in the binary**, llama.cpp via `llama.rn`; Gemma 3n E2B optional download | swap GGUFs in `mobile/models.json` |
| TTS | OS voice engine (`react-native-tts`) | Piper behind the same `useTextToSpeech` hook |
| Tool calling / MCP | built-in MCP client (Streamable HTTP + SSE push) | — |
| Memory | on-device SQLite (`@op-engineering/op-sqlite`) | add vector store |
| Transport | SSE streaming, identical events local & remote | WebSocket |

## Assistant engines (⚙️ settings in the app)

| Engine | What it is | Trade-off |
|---|---|---|
| **Instant** (default) | Deterministic rules engine, on-device | Exact figures, instant, limited phrasing |
| **Gemma 3 1B (on-device)** | GGUF **bundled inside the app binary** via `llama.rn` | Conversational with zero network/setup, ~1 GB app size |
| **Gemma 3n E2B (on-device)** | Larger GGUF, one-time 3 GB in-app download | Better answers; needs ~6 GB+ RAM phone |
| **gemma3 / qwen3 / …** | Local LLM via Ollama, streamed over SSE from an API server | Free-form questions; needs a server on your LAN |

LLM replies are grounded in a SQLite snapshot injected into the prompt — the
model verbalizes real data, it never invents accounts. **Transfers always run
through the deterministic engine**, even in LLM mode: money movement must
never depend on LLM output. STT and TTS stay on-device in every mode.

## Voice authentication 🔒

Settings → Voice authentication → **Enroll** (three 2-second samples), then
enable *Require my voice for account info*. A compact spectral voiceprint is
computed **on the device** (nothing leaves the phone). Afterwards:

- Tapping the mic first runs a short voice check; the enrolled speaker
  continues seamlessly and stays trusted for 5 minutes.
- A different voice is refused **politely** — the assistant says it can't
  share account information and suggests Settings, and no data is shown.
- Typed questions about accounts are also gated while voice auth is on.

This is a lightweight convenience check, not banking-grade biometrics — for
production, swap `extractVoiceprint()` (`src/lib/voiceprint.ts`) for a real
speaker-embedding model (e.g. sherpa-onnx ECAPA-TDNN); the enroll/verify
interface stays the same.

## MCP — exchange data with other applications

Settings → MCP servers → add name + Streamable HTTP URL (+ optional bearer
token). Per server you can toggle **Enabled** and **Voice incoming data**.

- **Receive & voice out** (primary): the app holds the server's SSE stream
  open; any JSON-RPC notification another application pushes through the
  server appears in the chat as a card and is read aloud.
- **Tool calling**: tools from `tools/list` are advertised to on-device LLM
  engines; the model can emit a single-line `TOOL_CALL {...}`, the app runs
  `tools/call`, and the result comes back as a spoken answer plus a card.

The client (`src/lib/mcp.ts`) is pure TypeScript (JSON-RPC 2.0 over fetch +
SSE), protocol version 2025-06-18, multiple servers at once.

## Models are bundled — lift and shift

```bash
cd mobile
npm run fetch-models     # downloads models.json entries marked bundled:true
```

This drops the GGUF into `android/app/src/main/assets/models/` (packed into
the APK, stored uncompressed) and `ios/VoiceBank/models/` (add that folder to
Xcode's *Copy Bundle Resources* once). First launch copies it to app storage
and everything runs with **zero downloads on the device**. Swap or add models
by editing `mobile/models.json` — one file drives the script, settings UI and
engine list.

> Store note: a ~1 GB APK sideloads fine (MDM/enterprise = true lift & shift).
> For Google Play use Play Asset Delivery / keep only smaller models bundled;
> non-bundled models remain available as in-app downloads.

```
voice-bank/
├── mobile/     Plain React Native app (Android + iOS)
│   ├── src/lib/bankEngine.ts    intent engine (balance, transactions, spending, transfer, credit due)
│   ├── src/lib/sqliteStore.ts   on-device SQLite (op-sqlite) — the offline data source
│   ├── src/lib/chatClient.ts    streaming client: embedded engine OR remote SSE, same events
│   ├── src/lib/voice.ts         STT (@react-native-voice/voice) + TTS (react-native-tts) hooks
│   ├── src/lib/voiceprint.ts    on-device speaker voiceprint (pure TS, unit-tested)
│   ├── src/lib/voiceAuth.ts     enroll / verify / polite refusals
│   ├── src/lib/mcp.ts           MCP client: Streamable HTTP + SSE push, multi-server
│   ├── src/lib/deviceLlm.ts     llama.rn engine, bundled-model resolution, MCP tool loop
│   ├── src/lib/models.ts        model catalog (reads models.json)
│   ├── src/components/DataCard.tsx      card layout for structured data
│   ├── src/components/SettingsModal.tsx engines, API servers, MCP servers, voice auth
│   ├── scripts/fetch-models.mjs bundle models into android/ios binaries
│   └── tests/                   Jest suite (30 tests)
└── server/     Mock banking API — Node/Express + better-sqlite3 + SSE
```

## Run the mobile app

```bash
cd mobile
npm install
npm run fetch-models        # bundle the on-device model (once)
npx react-native run-android   # Android: device or emulator
npx react-native run-ios       # iOS: requires a Mac with Xcode (pod install first)
```

iOS one-time setup: `cd ios && pod install`, then in Xcode add the
`ios/VoiceBank/models` folder (folder reference) to Copy Bundle Resources.

Offline STT needs the offline speech pack:
Android: Settings → Google → Voice → Offline speech recognition → English.
iOS: on-device dictation is built in (iPhone Xs or newer).

## Settings (⚙️)

- **Assistant engine** — rules / bundled on-device LLM / downloadable LLM /
  any model the active API server's Ollama offers.
- **API servers** — configure **multiple** backends (name + URL), pick the
  active one; it serves remote engines and the model list.
- **MCP servers** — configure **multiple** MCP endpoints with per-server
  enable and voice-out toggles and optional bearer token.
- **Voice authentication** — enroll / re-enroll / delete voiceprint, require
  the owner's voice for account information.

## Run the mock SSE server (optional)

```bash
cd server && npm install && npm start    # http://localhost:4000
```

Add it under Settings → API servers (Android emulator reaches your machine as
`http://10.0.2.2:4000`). SSE contract (identical in local mode):

```
event: meta    data: {"intent":"balance"}
event: token   data: {"text":"Your "}        (repeated per word)
event: data    data: {...structured result → rendered as a card}
event: done    data: {"reply":"full text"}
```

## Things to ask

- "What's my checking balance?" / "How much do I have in savings?"
- "Show me my recent transactions" / "How much did I spend this month?"
- "Transfer 100 dollars to savings" (actually updates SQLite)
- "When is my credit card payment due?"

## Tests

```bash
cd server && npm test       # REST, SSE contract, intents, transfers
cd mobile && npm test       # 30 tests: engine, stores, stream contract, voiceprint
cd mobile && npm run typecheck
```

UI E2E (device with the app installed): `maestro test mobile/maestro/chat-flow.yaml`

## Lift and shift to production

1. **Real backend**: implement the four SSE events on your banking API and add
   it under Settings → API servers. Nothing else in the app changes.
2. **Enterprise data**: point Settings → MCP servers at your MCP gateways
   (GitHub, Jira, ServiceNow, internal event buses). Pushed events are voiced
   out; tools become callable by the on-device LLM.
3. **Store deployment**: standard React Native release builds
   (`gradlew assembleRelease` / Xcode archive). Bundle IDs are
   `com.voicebank.app`; permissions are already declared.
4. **Keep offline mode**: the bundled model and rules engine keep working with
   zero connectivity — the UI cannot tell the difference.
