# Voice Bank mobile (plain React Native)

See ../README.md for the full picture. Quick start:

```bash
npm install
npm run fetch-models          # bundle GGUF models listed in models.json (once)
npx react-native run-android
npx react-native run-ios      # macOS: cd ios && pod install first, and add
                              # ios/VoiceBank/models to Copy Bundle Resources
npm test                      # 30 Jest tests (pure-TS core, no native deps)
npm run typecheck
```

Key facts:

- No Expo. Native modules: op-sqlite, llama.rn, react-native-tts,
  @react-native-voice/voice, react-native-blob-util, react-native-audio-record.
- `models.json` is the single source of truth for on-device GGUF models;
  `bundled: true` entries ship inside the binary via `npm run fetch-models`.
- MCP client lives in `src/lib/mcp.ts` (Streamable HTTP + SSE push);
  incoming data is rendered as a card and voiced out.
- Voice authentication: `src/lib/voiceprint.ts` (pure TS, tested) +
  `src/lib/voiceAuth.ts`; a non-enrolled voice is politely refused.
- Transfers always run through the deterministic engine, never the LLM.
