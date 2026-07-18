import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { LOCAL_TOKEN_DELAY_MS } from "../config";
import { streamLocal, streamRemote, CancelFn } from "../lib/chatClient";
import { useSpeechToText, useTextToSpeech } from "../lib/voice";
import { BankStore, ChatMessage, StreamEvent } from "../lib/types";
import SettingsModal from "../components/SettingsModal";
import DataCard from "../components/DataCard";
import { streamDevice, streamMcpSummary } from "../lib/deviceLlm";
import { MODELS, modelForEngine } from "../lib/models";
import { McpManager } from "../lib/mcp";
import { detectIntent } from "../lib/bankEngine";
import {
  isEnrolled,
  POLITE_REFUSAL,
  recordSample,
  TYPED_REFUSAL,
  verifySample,
} from "../lib/voiceAuth";
import {
  activeApiServer,
  DEFAULT_SETTINGS,
  engineLabel,
  loadSettings,
  saveSettings,
  Settings,
} from "../lib/settings";

// SQLite on device; in-memory fallback where native SQLite is unavailable
// (e.g. running under Jest).
function makeStore(): BankStore {
  try {
    return require("../lib/sqliteStore").createSqliteStore();
  } catch {
    return require("../lib/memoryStore").createMemoryStore();
  }
}

const WELCOME: ChatMessage = {
  id: "welcome",
  role: "assistant",
  text: "Hi! I'm your offline banking assistant. Tap the mic and ask about balances, transactions, spending, or transfers.",
  status: "done",
};

/** Intents that reveal account information — gated by voice authentication. */
const SENSITIVE_INTENTS = new Set([
  "balance",
  "accounts",
  "transactions",
  "spending",
  "transfer",
  "creditDue",
]);

/** After a successful voice verification, the speaker stays trusted this long. */
const VERIFY_WINDOW_MS = 5 * 60 * 1000;

export default function ChatScreen() {
  const store = useMemo(() => makeStore(), []);
  const [messages, setMessages] = useState<ChatMessage[]>([WELCOME]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [showSettings, setShowSettings] = useState(false);
  const [mcpStatus, setMcpStatus] = useState<{ connected: number; tools: number }>({
    connected: 0,
    tools: 0,
  });

  useEffect(() => {
    loadSettings().then(setSettings);
  }, []);
  const cancelRef = useRef<CancelFn | null>(null);
  const listRef = useRef<FlatList>(null);
  const idRef = useRef(0);
  const mcpRef = useRef<McpManager | null>(null);
  const lastVerifiedRef = useRef(0);
  const nextId = () => `m${++idRef.current}`;

  const { speakingId, speak, stop: stopSpeaking } = useTextToSpeech();

  const updateMessage = useCallback((id: string, patch: Partial<ChatMessage>) => {
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  }, []);

  const appendToMessage = useCallback((id: string, chunk: string) => {
    setMessages((prev) =>
      prev.map((m) => (m.id === id ? { ...m, text: m.text + chunk } : m))
    );
  }, []);

  const lastHighlightRef = useRef(0);
  const speakMessage = useCallback(
    (id: string, text: string) => {
      speak(id, text, (charIndex) => {
        // Throttle the word highlight — re-rendering on every TTS word
        // boundary starves the audio pipeline and makes speech crackle.
        const now = Date.now();
        if (charIndex < text.length && now - lastHighlightRef.current < 200) return;
        lastHighlightRef.current = now;
        updateMessage(id, { spokenUpTo: charIndex });
      });
    },
    [speak, updateMessage]
  );

  const addAssistantMessage = useCallback(
    (text: string, data?: unknown, voiced = true) => {
      const id = nextId();
      setMessages((prev) => [
        ...prev,
        { id, role: "assistant", text, data, status: "done", spokenUpTo: 0 },
      ]);
      if (voiced) speakMessage(id, text);
      listRef.current?.scrollToEnd({ animated: true });
    },
    [speakMessage]
  );

  // Data another application pushes through a connected MCP server arrives
  // here. The card with the raw payload shows immediately; the on-device
  // LLM then reasons over the data and the spoken summary streams in and is
  // read aloud (verbatim voice-out when no model can run).
  const handleIncoming = useCallback(
    (cfg: (typeof settings.mcpServers)[number], msg: { server: string; text: string; payload: unknown }) => {
      const model = modelForEngine(settings.engine) ?? MODELS.find((m) => m.bundled) ?? MODELS[0];
      const raw = msg.text || `${cfg.name} sent an update.`;
      if (!model) {
        addAssistantMessage(raw, { mcp: { server: msg.server, payload: msg.payload } }, cfg.speakIncoming);
        return;
      }
      const botId = nextId();
      setMessages((prev) => [
        ...prev,
        {
          id: botId,
          role: "assistant",
          text: "",
          data: { mcp: { server: msg.server, payload: msg.payload } },
          status: "streaming",
        },
      ]);
      streamMcpSummary(msg.server, raw, (ev) => {
        if (ev.event === "token") appendToMessage(botId, ev.data.text);
        if (ev.event === "done") {
          updateMessage(botId, { text: ev.data.reply, status: "done", spokenUpTo: 0 });
          if (cfg.speakIncoming) speakMessage(botId, ev.data.reply);
        }
        listRef.current?.scrollToEnd({ animated: true });
      }, model);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings.engine, addAssistantMessage, appendToMessage, updateMessage, speakMessage]
  );
  const handleIncomingRef = useRef(handleIncoming);
  handleIncomingRef.current = handleIncoming;

  useEffect(() => {
    let disposed = false;
    mcpRef.current?.closeAll();
    mcpRef.current = null;
    setMcpStatus({ connected: 0, tools: 0 });
    if (!settings.mcpServers.some((s) => s.enabled)) return;

    McpManager.connect(settings.mcpServers, (cfg, msg) => {
      handleIncomingRef.current(cfg, msg);
    }).then((manager) => {
      if (disposed) {
        manager.closeAll();
        return;
      }
      mcpRef.current = manager;
      setMcpStatus({ connected: manager.connectedCount, tools: manager.getTools().length });
    });
    return () => {
      disposed = true;
      mcpRef.current?.closeAll();
      mcpRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(settings.mcpServers)]);

  const voiceAuthActive = useCallback(async () => {
    return settings.voiceAuth.enabled && (await isEnrolled());
  }, [settings.voiceAuth.enabled]);

  const sendMessage = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || busy) return;

      // Voice authentication gate: with an enrolled print and auth enabled,
      // account details are only shared right after the owner's voice was
      // verified (mic flow verifies; typing alone does not).
      const verifiedRecently = Date.now() - lastVerifiedRef.current < VERIFY_WINDOW_MS;
      if (
        SENSITIVE_INTENTS.has(detectIntent(trimmed)) &&
        !verifiedRecently &&
        (await voiceAuthActive())
      ) {
        stopSpeaking();
        setInput("");
        setMessages((prev) => [
          ...prev,
          { id: nextId(), role: "user", text: trimmed, status: "done" },
        ]);
        addAssistantMessage(TYPED_REFUSAL);
        return;
      }

      stopSpeaking();
      setBusy(true);
      setInput("");

      const userMsg: ChatMessage = { id: nextId(), role: "user", text: trimmed, status: "done" };
      const botId = nextId();
      const botMsg: ChatMessage = { id: botId, role: "assistant", text: "", status: "streaming" };
      setMessages((prev) => [...prev, userMsg, botMsg]);

      // speakOnly (from meta): narration goes to the speaker, the card
      // carries the information on screen — the words are never displayed.
      let speakOnly = false;
      const onEvent = (ev: StreamEvent) => {
        switch (ev.event) {
          case "meta":
            speakOnly = ev.data.speakOnly === true;
            break;
          case "token":
            if (!speakOnly) appendToMessage(botId, ev.data.text);
            break;
          case "data":
            updateMessage(botId, { data: ev.data });
            break;
          case "done": {
            const reply = ev.data.reply;
            updateMessage(botId, {
              text: speakOnly ? "" : reply,
              status: "done",
              spokenUpTo: 0,
            });
            setBusy(false);
            // Speak the reply; highlight follows the spoken word.
            speakMessage(botId, reply);
            break;
          }
          case "error":
            updateMessage(botId, {
              text: `Something went wrong: ${ev.data.message}`,
              status: "done",
            });
            setBusy(false);
            break;
        }
        listRef.current?.scrollToEnd({ animated: true });
      };

      const deviceModel = modelForEngine(settings.engine);
      cancelRef.current =
        settings.engine === "rules"
          ? streamLocal(store, trimmed, onEvent, LOCAL_TOKEN_DELAY_MS)
          : deviceModel
            ? streamDevice(store, trimmed, onEvent, deviceModel, mcpRef.current ?? undefined)
            : streamRemote(activeApiServer(settings).url, trimmed, onEvent, settings.engine);
    },
    [busy, store, settings, stopSpeaking, appendToMessage, updateMessage, speakMessage, addAssistantMessage, voiceAuthActive]
  );

  const { listening, partial, error: sttError, start: startListening, stop: stopListening } =
    useSpeechToText(sendMessage, { preferOffline: settings.preferOfflineStt });

  const onMicPress = useCallback(async () => {
    if (listening) {
      stopListening();
      return;
    }
    stopSpeaking();

    if (await voiceAuthActive()) {
      const verifiedRecently = Date.now() - lastVerifiedRef.current < VERIFY_WINDOW_MS;
      if (!verifiedRecently) {
        setVerifying(true);
        try {
          const sample = await recordSample(1.8);
          const result = await verifySample(sample, settings.voiceAuth.threshold);
          if (!result.ok) {
            addAssistantMessage(POLITE_REFUSAL);
            return;
          }
          lastVerifiedRef.current = Date.now();
        } catch (e) {
          console.warn("Voice verification failed:", e);
          addAssistantMessage(POLITE_REFUSAL);
          return;
        } finally {
          setVerifying(false);
        }
      }
    }
    startListening();
  }, [listening, startListening, stopListening, stopSpeaking, voiceAuthActive, settings.voiceAuth.threshold, addAssistantMessage]);

  const renderMessage = ({ item }: { item: ChatMessage }) => {
    const isUser = item.role === "user";
    const isSpeaking = speakingId === item.id && (item.spokenUpTo ?? 0) < item.text.length;
    // Card-only replies (speak-only narration) render without a text block.
    const showText = item.text.length > 0 || !item.data;
    return (
      <View style={[styles.bubble, isUser ? styles.userBubble : styles.botBubble]}>
        {showText &&
          (isSpeaking && item.spokenUpTo !== undefined ? (
            <Text style={styles.botText}>
              <Text style={styles.spokenText}>{item.text.slice(0, item.spokenUpTo)}</Text>
              <Text>{item.text.slice(item.spokenUpTo)}</Text>
            </Text>
          ) : (
            <Text style={isUser ? styles.userText : styles.botText}>
              {item.text || "…"}
            </Text>
          ))}
        {!isUser && <DataCard payload={item.data} />}
        {!isUser && !item.text && item.data != null && speakingId === item.id && (
          <Text style={styles.speakingHint}>🔊 speaking…</Text>
        )}
        {item.status === "streaming" && <Text style={styles.streamingDot}>▌</Text>}
      </View>
    );
  };

  const headerSub = [
    settings.engine === "rules"
      ? "offline • on-device"
      : modelForEngine(settings.engine)
        ? `offline • ${engineLabel(settings.engine)}`
        : `LLM • ${engineLabel(settings.engine)}`,
    mcpStatus.connected > 0 ? `MCP ×${mcpStatus.connected} (${mcpStatus.tools} tools)` : null,
    settings.voiceAuth.enabled ? "🔒 voice auth" : null,
  ]
    .filter(Boolean)
    .join(" • ");

  return (
    <SafeAreaView style={styles.container} edges={["top", "bottom"]}>
      <KeyboardAvoidingView
        style={styles.container}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text style={styles.headerTitle}>Voice Bank</Text>
            <Text style={styles.headerSub}>{headerSub}</Text>
          </View>
          <Pressable
            testID="settings-button"
            onPress={() => setShowSettings(true)}
            style={styles.gearButton}
            accessibilityLabel="Settings"
          >
            <Text style={styles.gearIcon}>⚙️</Text>
          </Pressable>
        </View>

        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={(m) => m.id}
          renderItem={renderMessage}
          contentContainerStyle={styles.list}
          onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: true })}
          testID="chat-list"
        />

        {verifying && (
          <View style={[styles.liveBar, styles.verifyBar]} testID="verify-banner">
            <Text style={styles.liveLabel}>Voice check…</Text>
            <Text style={styles.liveText}>speak naturally for a moment</Text>
          </View>
        )}

        {listening && (
          <View style={styles.liveBar} testID="live-transcript">
            <Text style={styles.liveLabel}>Listening…</Text>
            <Text style={styles.liveText}>{partial || "say something"}</Text>
          </View>
        )}

        {!listening && sttError && (
          <View style={[styles.liveBar, styles.errorBar]} testID="stt-error">
            <Text style={styles.liveLabel}>Speech recognition</Text>
            <Text style={styles.liveText}>{sttError} — you can still type.</Text>
          </View>
        )}

        <View style={styles.inputRow}>
          <Pressable
            testID="mic-button"
            onPress={onMicPress}
            style={[styles.micButton, (listening || verifying) && styles.micActive]}
          >
            <Text style={styles.micIcon}>{listening ? "◼" : "🎤"}</Text>
          </Pressable>
          <TextInput
            testID="chat-input"
            style={styles.input}
            value={input}
            onChangeText={setInput}
            placeholder="Type or tap the mic…"
            placeholderTextColor="#8a8f98"
            onSubmitEditing={() => sendMessage(input)}
            returnKeyType="send"
            editable={!busy}
          />
          <Pressable
            testID="send-button"
            onPress={() => sendMessage(input)}
            style={styles.sendButton}
            disabled={busy}
          >
            <Text style={styles.sendIcon}>➤</Text>
          </Pressable>
        </View>

        <SettingsModal
          visible={showSettings}
          settings={settings}
          onClose={() => setShowSettings(false)}
          onSave={(next) => {
            setSettings(next);
            saveSettings(next);
            setShowSettings(false);
          }}
        />
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#0f1115" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingTop: 10,
    paddingBottom: 12,
    paddingHorizontal: 20,
    borderBottomWidth: 1,
    borderBottomColor: "#1e2230",
  },
  headerTitle: { color: "#f5f7fa", fontSize: 22, fontWeight: "700" },
  headerSub: { color: "#6ee7a0", fontSize: 12, marginTop: 2 },
  gearButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#1e2230",
    alignItems: "center",
    justifyContent: "center",
  },
  gearIcon: { fontSize: 18 },
  list: { padding: 16, gap: 10 },
  bubble: {
    maxWidth: "85%",
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginVertical: 4,
  },
  userBubble: { alignSelf: "flex-end", backgroundColor: "#2563eb" },
  botBubble: { alignSelf: "flex-start", backgroundColor: "#1e2230" },
  userText: { color: "#ffffff", fontSize: 16, lineHeight: 22 },
  botText: { color: "#e6e9ef", fontSize: 16, lineHeight: 22 },
  spokenText: { color: "#6ee7a0", fontWeight: "600" },
  streamingDot: { color: "#6ee7a0", fontSize: 14 },
  speakingHint: { color: "#6ee7a0", fontSize: 12, marginTop: 6, fontStyle: "italic" },
  liveBar: {
    marginHorizontal: 16,
    marginBottom: 8,
    padding: 12,
    borderRadius: 12,
    backgroundColor: "#16324a",
    borderWidth: 1,
    borderColor: "#2b6cb0",
  },
  verifyBar: { backgroundColor: "#3a2a10", borderColor: "#b08a2b" },
  errorBar: { backgroundColor: "#3a1515", borderColor: "#b02b2b" },
  liveLabel: { color: "#7dd3fc", fontSize: 11, fontWeight: "700", marginBottom: 2 },
  liveText: { color: "#e0f2fe", fontSize: 15, fontStyle: "italic" },
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    padding: 12,
    gap: 8,
    borderTopWidth: 1,
    borderTopColor: "#1e2230",
  },
  micButton: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: "#1e2230",
    alignItems: "center",
    justifyContent: "center",
  },
  micActive: { backgroundColor: "#dc2626" },
  micIcon: { fontSize: 20, color: "#f5f7fa" },
  input: {
    flex: 1,
    height: 46,
    borderRadius: 23,
    backgroundColor: "#1e2230",
    color: "#f5f7fa",
    paddingHorizontal: 16,
    fontSize: 16,
  },
  sendButton: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: "#2563eb",
    alignItems: "center",
    justifyContent: "center",
  },
  sendIcon: { color: "#fff", fontSize: 18 },
});
