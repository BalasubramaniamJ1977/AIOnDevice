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
import { LOCAL_TOKEN_DELAY_MS } from "../config";
import { streamLocal, streamRemote, CancelFn } from "../lib/chatClient";
import { useSpeechToText, useTextToSpeech } from "../lib/voice";
import { BankStore, ChatMessage, StreamEvent } from "../lib/types";
import SettingsModal from "../components/SettingsModal";
import { DEVICE_ENGINE, streamDevice } from "../lib/deviceLlm";
import {
  DEFAULT_SETTINGS,
  engineLabel,
  loadSettings,
  saveSettings,
  Settings,
} from "../lib/settings";

// SQLite on device; in-memory fallback where native SQLite is
// unavailable (e.g. running in a web browser during development).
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

export default function ChatScreen() {
  const store = useMemo(() => makeStore(), []);
  const [messages, setMessages] = useState<ChatMessage[]>([WELCOME]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [showSettings, setShowSettings] = useState(false);

  useEffect(() => {
    loadSettings().then(setSettings);
  }, []);
  const cancelRef = useRef<CancelFn | null>(null);
  const listRef = useRef<FlatList>(null);
  const idRef = useRef(0);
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

  const sendMessage = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || busy) return;
      stopSpeaking();
      setBusy(true);
      setInput("");

      const userMsg: ChatMessage = { id: nextId(), role: "user", text: trimmed, status: "done" };
      const botId = nextId();
      const botMsg: ChatMessage = { id: botId, role: "assistant", text: "", status: "streaming" };
      setMessages((prev) => [...prev, userMsg, botMsg]);

      const onEvent = (ev: StreamEvent) => {
        switch (ev.event) {
          case "token":
            appendToMessage(botId, ev.data.text);
            break;
          case "done": {
            const reply = ev.data.reply;
            updateMessage(botId, { text: reply, status: "done", spokenUpTo: 0 });
            setBusy(false);
            // Speak the reply; highlight follows the spoken word.
            speak(botId, reply, (charIndex) => updateMessage(botId, { spokenUpTo: charIndex }));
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

      cancelRef.current =
        settings.engine === "rules"
          ? streamLocal(store, trimmed, onEvent, LOCAL_TOKEN_DELAY_MS)
          : settings.engine === DEVICE_ENGINE
            ? streamDevice(store, trimmed, onEvent)
            : streamRemote(settings.serverUrl, trimmed, onEvent, settings.engine);
    },
    [busy, store, settings, speak, stopSpeaking, appendToMessage, updateMessage]
  );

  const { listening, partial, start: startListening, stop: stopListening } =
    useSpeechToText(sendMessage);

  const onMicPress = useCallback(() => {
    if (listening) stopListening();
    else {
      stopSpeaking();
      startListening();
    }
  }, [listening, startListening, stopListening, stopSpeaking]);

  const renderMessage = ({ item }: { item: ChatMessage }) => {
    const isUser = item.role === "user";
    const isSpeaking = speakingId === item.id && (item.spokenUpTo ?? 0) < item.text.length;
    return (
      <View style={[styles.bubble, isUser ? styles.userBubble : styles.botBubble]}>
        {isSpeaking && item.spokenUpTo !== undefined ? (
          <Text style={styles.botText}>
            <Text style={styles.spokenText}>{item.text.slice(0, item.spokenUpTo)}</Text>
            <Text>{item.text.slice(item.spokenUpTo)}</Text>
          </Text>
        ) : (
          <Text style={isUser ? styles.userText : styles.botText}>
            {item.text || "…"}
          </Text>
        )}
        {item.status === "streaming" && <Text style={styles.streamingDot}>▌</Text>}
      </View>
    );
  };

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.headerTitle}>Voice Bank</Text>
          <Text style={styles.headerSub}>
            {settings.engine === "rules"
              ? "offline • on-device"
              : settings.engine === DEVICE_ENGINE
                ? "offline • Gemma 3n on-device"
                : `offline LLM • ${engineLabel(settings.engine)}`}
          </Text>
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

      {listening && (
        <View style={styles.liveBar} testID="live-transcript">
          <Text style={styles.liveLabel}>Listening…</Text>
          <Text style={styles.liveText}>{partial || "say something"}</Text>
        </View>
      )}

      <View style={styles.inputRow}>
        <Pressable
          testID="mic-button"
          onPress={onMicPress}
          style={[styles.micButton, listening && styles.micActive]}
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
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#0f1115" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingTop: Platform.OS === "ios" ? 60 : 40,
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
  liveBar: {
    marginHorizontal: 16,
    marginBottom: 8,
    padding: 12,
    borderRadius: 12,
    backgroundColor: "#16324a",
    borderWidth: 1,
    borderColor: "#2b6cb0",
  },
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
