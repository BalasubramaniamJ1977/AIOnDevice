import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  ApiServer,
  engineLabel,
  fetchEngines,
  McpServerConfig,
  newId,
  Settings,
} from "../lib/settings";
import { MODELS, deviceEngineId, ModelSpec } from "../lib/models";
import {
  deleteModel,
  downloadModel,
  getModelStatus,
  ModelStatus,
} from "../lib/deviceLlm";
import {
  clearEnrollment,
  enrollFromSamples,
  isEnrolled,
  recordSample,
} from "../lib/voiceAuth";

interface Props {
  visible: boolean;
  settings: Settings;
  onSave: (settings: Settings) => void;
  onClose: () => void;
}

export default function SettingsModal({ visible, settings, onSave, onClose }: Props) {
  const [engine, setEngine] = useState(settings.engine);
  const [apiServers, setApiServers] = useState<ApiServer[]>(settings.apiServers);
  const [activeApiServerId, setActiveApiServerId] = useState(settings.activeApiServerId);
  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>(settings.mcpServers);

  const [remoteEngines, setRemoteEngines] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [deviceStatus, setDeviceStatus] = useState<Record<string, ModelStatus>>({});
  const [downloadPct, setDownloadPct] = useState<Record<string, number>>({});
  const [downloadError, setDownloadError] = useState<Record<string, string>>({});

  const [preferOfflineStt, setPreferOfflineStt] = useState(settings.preferOfflineStt);
  const [vaEnabled, setVaEnabled] = useState(settings.voiceAuth.enabled);
  const [vaEnrolled, setVaEnrolled] = useState(false);
  const [vaStatus, setVaStatus] = useState<string | null>(null);
  const [vaBusy, setVaBusy] = useState(false);

  const [newApiName, setNewApiName] = useState("");
  const [newApiUrl, setNewApiUrl] = useState("");
  const [newMcpName, setNewMcpName] = useState("");
  const [newMcpUrl, setNewMcpUrl] = useState("");
  const [newMcpToken, setNewMcpToken] = useState("");

  const activeUrl =
    apiServers.find((s) => s.id === activeApiServerId)?.url ?? apiServers[0]?.url ?? "";

  useEffect(() => {
    if (!visible) return;
    setEngine(settings.engine);
    setApiServers(settings.apiServers);
    setActiveApiServerId(settings.activeApiServerId);
    setMcpServers(settings.mcpServers);
    setPreferOfflineStt(settings.preferOfflineStt);
    setVaEnabled(settings.voiceAuth.enabled);
    setVaStatus(null);
    isEnrolled().then(setVaEnrolled);
    setDownloadError({});
    for (const model of MODELS) {
      getModelStatus(model).then((status) =>
        setDeviceStatus((prev) => ({ ...prev, [model.id]: status }))
      );
    }
  }, [visible, settings]);

  useEffect(() => {
    if (!visible || !activeUrl) return;
    setLoading(true);
    fetchEngines(activeUrl)
      .then((list) => setRemoteEngines(list.filter((id) => id !== "rules")))
      .finally(() => setLoading(false));
  }, [visible, activeUrl]);

  const startDownload = async (model: ModelSpec) => {
    setDownloadError((prev) => ({ ...prev, [model.id]: "" }));
    setDownloadPct((prev) => ({ ...prev, [model.id]: 0 }));
    try {
      await downloadModel(model, (fraction) =>
        setDownloadPct((prev) => ({ ...prev, [model.id]: fraction }))
      );
      setDeviceStatus((prev) => ({ ...prev, [model.id]: "ready" }));
    } catch (e) {
      setDownloadError((prev) => ({
        ...prev,
        [model.id]: String(e instanceof Error ? e.message : e),
      }));
    } finally {
      setDownloadPct((prev) => {
        const next = { ...prev };
        delete next[model.id];
        return next;
      });
    }
  };

  const removeModel = async (model: ModelSpec) => {
    await deleteModel(model);
    setDeviceStatus((prev) => ({ ...prev, [model.id]: "absent" }));
    if (engine === deviceEngineId(model)) setEngine("rules");
  };

  const addApiServer = () => {
    if (!newApiUrl.trim()) return;
    const server: ApiServer = {
      id: newId(),
      name: newApiName.trim() || newApiUrl.trim(),
      url: newApiUrl.trim().replace(/\/+$/, ""),
    };
    setApiServers((prev) => [...prev, server]);
    setNewApiName("");
    setNewApiUrl("");
  };

  const removeApiServer = (id: string) => {
    setApiServers((prev) => prev.filter((s) => s.id !== id));
    if (activeApiServerId === id) {
      const remaining = apiServers.filter((s) => s.id !== id);
      setActiveApiServerId(remaining[0]?.id ?? "");
    }
  };

  const addMcpServer = () => {
    if (!newMcpUrl.trim()) return;
    const server: McpServerConfig = {
      id: newId(),
      name: newMcpName.trim() || newMcpUrl.trim(),
      url: newMcpUrl.trim(),
      authToken: newMcpToken.trim() || undefined,
      enabled: true,
      speakIncoming: true,
    };
    setMcpServers((prev) => [...prev, server]);
    setNewMcpName("");
    setNewMcpUrl("");
    setNewMcpToken("");
  };

  const patchMcp = (id: string, patch: Partial<McpServerConfig>) =>
    setMcpServers((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));

  const enrollVoice = async () => {
    setVaBusy(true);
    try {
      const samples: Float32Array[] = [];
      for (let i = 1; i <= 3; i++) {
        setVaStatus(`Sample ${i} of 3 — speak naturally for 2 seconds…`);
        samples.push(await recordSample(2));
        await new Promise<void>((r) => setTimeout(r, 400));
      }
      setVaStatus("Building your voiceprint…");
      await enrollFromSamples(samples);
      setVaEnrolled(true);
      setVaStatus("Done — your voice is enrolled. Everything stays on this phone.");
    } catch (e) {
      setVaStatus(String(e instanceof Error ? e.message : e));
    } finally {
      setVaBusy(false);
    }
  };

  const removeEnrollment = async () => {
    await clearEnrollment();
    setVaEnrolled(false);
    setVaEnabled(false);
    setVaStatus("Voiceprint deleted.");
  };

  const renderEngineOption = (
    id: string,
    title: string,
    description: string,
    extra?: React.ReactNode,
    disabled = false
  ) => {
    const selected = id === engine;
    return (
      <Pressable
        key={id}
        testID={`engine-${id}`}
        onPress={() => !disabled && setEngine(id)}
        style={[styles.option, selected && styles.optionSelected, disabled && styles.optionDisabled]}
      >
        <View style={[styles.radio, selected && styles.radioSelected]} />
        <View style={styles.optionBody}>
          <Text style={styles.optionTitle}>{title}</Text>
          <Text style={styles.optionDesc}>{description}</Text>
          {extra}
        </View>
      </Pressable>
    );
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet} testID="settings-sheet">
          <View style={styles.sheetHeader}>
            <Text style={styles.title}>Settings</Text>
            <Pressable onPress={onClose} testID="settings-close" style={styles.closeBtn}>
              <Text style={styles.closeIcon}>✕</Text>
            </Pressable>
          </View>

          <ScrollView style={styles.scroll} testID="engine-list">
            <Text style={styles.sectionLabel}>Assistant engine</Text>
            {renderEngineOption(
              "rules",
              "Instant",
              "Deterministic banking engine. Fully on-device, instant, exact."
            )}
            {MODELS.map((model) => {
              const status = deviceStatus[model.id] ?? "absent";
              const pct = downloadPct[model.id];
              const err = downloadError[model.id];
              const ready = status === "ready";
              return renderEngineOption(
                deviceEngineId(model),
                engineLabel(deviceEngineId(model)),
                model.bundled
                  ? "Ships inside the app — works with no server and no network at all."
                  : `Runs inside the app. One-time ${model.sizeLabel} download, then fully offline.`,
                <>
                  {!ready && pct === undefined && (
                    <Pressable
                      testID={`download-model-${model.id}`}
                      style={styles.smallBtn}
                      onPress={() => startDownload(model)}
                    >
                      <Text style={styles.smallBtnText}>Download model ({model.sizeLabel})</Text>
                    </Pressable>
                  )}
                  {pct !== undefined && (
                    <View style={styles.progressWrap}>
                      <View style={[styles.progressBar, { width: `${Math.round(pct * 100)}%` }]} />
                      <Text style={styles.progressText}>
                        {Math.round(pct * 100)}% — keep the app open
                      </Text>
                    </View>
                  )}
                  {!!err && <Text style={styles.errorText}>{err}</Text>}
                  {ready && !model.bundled && (
                    <Pressable testID={`delete-model-${model.id}`} onPress={() => removeModel(model)}>
                      <Text style={styles.deleteText}>Delete model to free storage</Text>
                    </Pressable>
                  )}
                </>,
                !ready && pct === undefined && !model.bundled
              );
            })}
            {loading && <ActivityIndicator color="#6ee7a0" style={{ marginVertical: 8 }} />}
            {remoteEngines.map((id) =>
              renderEngineOption(
                id,
                engineLabel(id),
                "LLM via the active API server (Ollama). Conversational, needs the server reachable."
              )
            )}

            <Text style={styles.sectionLabel}>API servers</Text>
            <Text style={styles.hint}>
              Backends offering the Voice Bank SSE contract (and Ollama models). The selected
              server answers when a remote engine is chosen.
            </Text>
            {apiServers.map((server) => (
              <View key={server.id} style={styles.serverRow}>
                <Pressable
                  style={styles.serverMain}
                  testID={`api-server-${server.id}`}
                  onPress={() => setActiveApiServerId(server.id)}
                >
                  <View
                    style={[styles.radio, activeApiServerId === server.id && styles.radioSelected]}
                  />
                  <View style={styles.optionBody}>
                    <Text style={styles.optionTitle}>{server.name}</Text>
                    <Text style={styles.optionDesc}>{server.url}</Text>
                  </View>
                </Pressable>
                <Pressable onPress={() => removeApiServer(server.id)} style={styles.removeBtn}>
                  <Text style={styles.removeIcon}>🗑</Text>
                </Pressable>
              </View>
            ))}
            <View style={styles.addRow}>
              <TextInput
                style={[styles.input, styles.inputSmall]}
                value={newApiName}
                onChangeText={setNewApiName}
                placeholder="Name"
                placeholderTextColor="#5c6570"
              />
              <TextInput
                testID="api-url-input"
                style={[styles.input, styles.inputGrow]}
                value={newApiUrl}
                onChangeText={setNewApiUrl}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="http://10.0.2.2:4000"
                placeholderTextColor="#5c6570"
              />
              <Pressable style={styles.smallBtn} onPress={addApiServer} testID="add-api-server">
                <Text style={styles.smallBtnText}>Add</Text>
              </Pressable>
            </View>

            <Text style={styles.sectionLabel}>MCP servers</Text>
            <Text style={styles.hint}>
              Model Context Protocol endpoints. Their tools become available to on-device LLM
              engines, and data other applications push here is shown as a card and read aloud.
            </Text>
            {mcpServers.map((server) => (
              <View key={server.id} style={styles.mcpBlock}>
                <View style={styles.serverRow}>
                  <View style={styles.optionBody}>
                    <Text style={styles.optionTitle}>{server.name}</Text>
                    <Text style={styles.optionDesc}>{server.url}</Text>
                  </View>
                  <Pressable onPress={() => setMcpServers((p) => p.filter((s) => s.id !== server.id))} style={styles.removeBtn}>
                    <Text style={styles.removeIcon}>🗑</Text>
                  </Pressable>
                </View>
                <View style={styles.toggleRow}>
                  <Text style={styles.toggleLabel}>Enabled</Text>
                  <Switch
                    value={server.enabled}
                    onValueChange={(v) => patchMcp(server.id, { enabled: v })}
                    trackColor={{ true: "#1e8a55", false: "#3a4150" }}
                  />
                  <Text style={styles.toggleLabel}>Voice incoming data</Text>
                  <Switch
                    value={server.speakIncoming}
                    onValueChange={(v) => patchMcp(server.id, { speakIncoming: v })}
                    trackColor={{ true: "#1e8a55", false: "#3a4150" }}
                  />
                </View>
              </View>
            ))}
            <View style={styles.addRow}>
              <TextInput
                style={[styles.input, styles.inputSmall]}
                value={newMcpName}
                onChangeText={setNewMcpName}
                placeholder="Name"
                placeholderTextColor="#5c6570"
              />
              <TextInput
                testID="mcp-url-input"
                style={[styles.input, styles.inputGrow]}
                value={newMcpUrl}
                onChangeText={setNewMcpUrl}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="https://host/mcp"
                placeholderTextColor="#5c6570"
              />
            </View>
            <View style={styles.addRow}>
              <TextInput
                style={[styles.input, styles.inputGrow]}
                value={newMcpToken}
                onChangeText={setNewMcpToken}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                placeholder="Bearer token (optional)"
                placeholderTextColor="#5c6570"
              />
              <Pressable style={styles.smallBtn} onPress={addMcpServer} testID="add-mcp-server">
                <Text style={styles.smallBtnText}>Add</Text>
              </Pressable>
            </View>

            <Text style={styles.sectionLabel}>Speech recognition</Text>
            <View style={styles.mcpBlock}>
              <View style={styles.toggleRow}>
                <View style={styles.optionBody}>
                  <Text style={styles.optionTitle}>Prefer offline recognizer</Text>
                  <Text style={styles.optionDesc}>
                    Keeps speech fully on-device (needs the offline language pack). Turn off
                    for better accuracy on emulators or phones without the pack.
                  </Text>
                </View>
                <Switch
                  testID="prefer-offline-stt"
                  value={preferOfflineStt}
                  onValueChange={setPreferOfflineStt}
                  trackColor={{ true: "#1e8a55", false: "#3a4150" }}
                />
              </View>
            </View>

            <Text style={styles.sectionLabel}>Voice authentication</Text>
            <Text style={styles.hint}>
              Enroll your voice, then only you can ask for account information — anyone else is
              politely refused. The voiceprint is computed and stored on this device only.
            </Text>
            <View style={styles.mcpBlock}>
              <View style={styles.serverRow}>
                <View style={styles.optionBody}>
                  <Text style={styles.optionTitle}>
                    {vaEnrolled ? "Voice enrolled" : "No voice enrolled"}
                  </Text>
                  {vaStatus ? <Text style={styles.optionDesc}>{vaStatus}</Text> : null}
                </View>
                {!vaBusy && (
                  <Pressable style={styles.smallBtn} onPress={enrollVoice} testID="enroll-voice">
                    <Text style={styles.smallBtnText}>{vaEnrolled ? "Re-enroll" : "Enroll"}</Text>
                  </Pressable>
                )}
                {vaBusy && <ActivityIndicator color="#6ee7a0" />}
              </View>
              <View style={styles.toggleRow}>
                <Text style={styles.toggleLabel}>Require my voice for account info</Text>
                <Switch
                  testID="voice-auth-toggle"
                  value={vaEnabled && vaEnrolled}
                  disabled={!vaEnrolled}
                  onValueChange={setVaEnabled}
                  trackColor={{ true: "#1e8a55", false: "#3a4150" }}
                />
              </View>
              {vaEnrolled && (
                <Pressable onPress={removeEnrollment} testID="delete-voiceprint">
                  <Text style={[styles.deleteText, styles.deletePad]}>Delete voiceprint</Text>
                </Pressable>
              )}
            </View>

            <Text style={styles.hint}>
              Voice stays on-device in every mode. On-device engines need nothing else; remote
              engines reach Ollama through the active API server; MCP servers are contacted only
              when configured here.
            </Text>
          </ScrollView>

          <Pressable
            testID="settings-save"
            style={styles.saveBtn}
            onPress={() =>
              onSave({
                engine,
                apiServers,
                activeApiServerId: activeApiServerId || (apiServers[0]?.id ?? ""),
                mcpServers,
                voiceAuth: {
                  ...settings.voiceAuth,
                  enabled: vaEnabled && vaEnrolled,
                },
                preferOfflineStt,
              })
            }
          >
            <Text style={styles.saveText}>Save</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.6)",
    justifyContent: "flex-end",
  },
  sheet: {
    backgroundColor: "#161b22",
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 20,
    paddingBottom: 34,
    maxHeight: "88%",
  },
  sheetHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 12,
  },
  title: { color: "#f5f7fa", fontSize: 19, fontWeight: "700" },
  closeBtn: { padding: 6 },
  closeIcon: { color: "#8a92a0", fontSize: 18 },
  scroll: { flexGrow: 0 },
  sectionLabel: {
    color: "#8a92a0",
    fontSize: 11.5,
    fontWeight: "700",
    letterSpacing: 1,
    textTransform: "uppercase",
    marginTop: 14,
    marginBottom: 8,
  },
  option: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    backgroundColor: "#1e242e",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#1e242e",
    padding: 12,
    marginBottom: 8,
  },
  optionSelected: { borderColor: "#6ee7a0" },
  optionDisabled: { opacity: 0.75 },
  radio: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: "#5c6570",
    marginTop: 2,
  },
  radioSelected: { borderColor: "#6ee7a0", backgroundColor: "#6ee7a0" },
  optionBody: { flex: 1 },
  optionTitle: { color: "#f5f7fa", fontSize: 15.5, fontWeight: "600" },
  optionDesc: { color: "#8a92a0", fontSize: 12.5, marginTop: 2, lineHeight: 17 },
  smallBtn: {
    alignSelf: "flex-start",
    backgroundColor: "#2563eb",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginTop: 2,
  },
  smallBtnText: { color: "#fff", fontSize: 12.5, fontWeight: "700" },
  progressWrap: {
    backgroundColor: "#10151a",
    borderRadius: 8,
    marginTop: 8,
    overflow: "hidden",
    paddingVertical: 4,
  },
  progressBar: {
    backgroundColor: "#1e8a55",
    borderRadius: 8,
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
  },
  progressText: { color: "#d7e2dc", fontSize: 11.5, textAlign: "center" },
  errorText: { color: "#f87171", fontSize: 12, marginTop: 6 },
  deleteText: { color: "#f87171", fontSize: 12, marginTop: 8 },
  deletePad: { paddingHorizontal: 12, paddingBottom: 8, marginTop: 0 },
  serverRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#1e242e",
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
    gap: 10,
  },
  serverMain: { flex: 1, flexDirection: "row", alignItems: "flex-start", gap: 12 },
  removeBtn: { padding: 4 },
  removeIcon: { fontSize: 15 },
  mcpBlock: {
    backgroundColor: "#1a212b",
    borderRadius: 12,
    marginBottom: 8,
    paddingBottom: 6,
  },
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingBottom: 6,
  },
  toggleLabel: { color: "#8a92a0", fontSize: 12 },
  addRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 8,
  },
  input: {
    backgroundColor: "#1e242e",
    borderRadius: 10,
    color: "#f5f7fa",
    fontSize: 13.5,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  inputSmall: { width: 90 },
  inputGrow: { flex: 1 },
  hint: { color: "#5c6570", fontSize: 12, lineHeight: 17, marginBottom: 8 },
  saveBtn: {
    backgroundColor: "#6ee7a0",
    borderRadius: 12,
    alignItems: "center",
    paddingVertical: 13,
    marginTop: 12,
  },
  saveText: { color: "#0f1115", fontSize: 16, fontWeight: "800" },
});
