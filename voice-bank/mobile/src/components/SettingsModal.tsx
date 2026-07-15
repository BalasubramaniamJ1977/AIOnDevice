import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { engineLabel, fetchEngines, Settings } from "../lib/settings";
import {
  DEVICE_ENGINE,
  deleteModel,
  downloadModel,
  getModelStatus,
  ModelStatus,
  MODEL_SIZE_LABEL,
} from "../lib/deviceLlm";

interface Props {
  visible: boolean;
  settings: Settings;
  onSave: (settings: Settings) => void;
  onClose: () => void;
}

export default function SettingsModal({ visible, settings, onSave, onClose }: Props) {
  const [engine, setEngine] = useState(settings.engine);
  const [serverUrl, setServerUrl] = useState(settings.serverUrl);
  const [engines, setEngines] = useState<string[]>(["rules"]);
  const [loading, setLoading] = useState(false);
  const [modelStatus, setModelStatus] = useState<ModelStatus>("unsupported");
  const [downloadPct, setDownloadPct] = useState<number | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    setEngine(settings.engine);
    setServerUrl(settings.serverUrl);
    setDownloadError(null);
    setLoading(true);
    getModelStatus().then(setModelStatus);
    fetchEngines(settings.serverUrl)
      .then((remote) => {
        const list = ["rules", DEVICE_ENGINE, ...remote.filter((id) => id !== "rules")];
        // keep the saved engine selectable even if the server is down
        if (!list.includes(settings.engine)) list.push(settings.engine);
        setEngines(list);
      })
      .finally(() => setLoading(false));
  }, [visible, settings]);

  const startDownload = async () => {
    setDownloadError(null);
    setDownloadPct(0);
    try {
      await downloadModel((fraction) => setDownloadPct(fraction));
      setModelStatus("ready");
    } catch (e) {
      setDownloadError(String(e instanceof Error ? e.message : e));
    } finally {
      setDownloadPct(null);
    }
  };

  const removeModel = async () => {
    await deleteModel();
    setModelStatus("absent");
    if (engine === DEVICE_ENGINE) setEngine("rules");
  };

  const describe = (id: string) => {
    if (id === "rules") return "Deterministic banking engine. Fully on-device, instant, exact.";
    if (id === DEVICE_ENGINE) {
      if (modelStatus === "unsupported")
        return "Runs Gemma 3n inside the app — available in the phone build, not in this web preview.";
      if (modelStatus === "absent")
        return `Runs Gemma 3n inside the app. One-time ${MODEL_SIZE_LABEL} download, then works with no server and no network at all.`;
      return "Gemma 3n running inside the app. No server, no network — everything stays on this phone.";
    }
    return "Local LLM via your Ollama server. Conversational answers, needs the server reachable.";
  };

  const deviceSelectable = modelStatus === "ready";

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

          <Text style={styles.sectionLabel}>Assistant engine</Text>
          {loading && <ActivityIndicator color="#6ee7a0" style={{ marginVertical: 8 }} />}
          {!loading && (
            <ScrollView style={styles.engineList} testID="engine-list">
              {engines.map((id) => {
                const selected = id === engine;
                const isDevice = id === DEVICE_ENGINE;
                const disabled = isDevice && !deviceSelectable;
                return (
                  <Pressable
                    key={id}
                    testID={`engine-${id}`}
                    onPress={() => !disabled && setEngine(id)}
                    style={[
                      styles.option,
                      selected && styles.optionSelected,
                      disabled && styles.optionDisabled,
                    ]}
                  >
                    <View style={[styles.radio, selected && styles.radioSelected]} />
                    <View style={styles.optionBody}>
                      <Text style={styles.optionTitle}>{engineLabel(id)}</Text>
                      <Text style={styles.optionDesc}>{describe(id)}</Text>

                      {isDevice && modelStatus === "absent" && downloadPct === null && (
                        <Pressable
                          testID="download-model"
                          style={styles.downloadBtn}
                          onPress={startDownload}
                        >
                          <Text style={styles.downloadText}>
                            Download model ({MODEL_SIZE_LABEL})
                          </Text>
                        </Pressable>
                      )}
                      {isDevice && downloadPct !== null && (
                        <View style={styles.progressWrap}>
                          <View style={[styles.progressBar, { width: `${Math.round(downloadPct * 100)}%` }]} />
                          <Text style={styles.progressText}>
                            {Math.round(downloadPct * 100)}% — keep the app open
                          </Text>
                        </View>
                      )}
                      {isDevice && downloadError && (
                        <Text style={styles.errorText}>{downloadError}</Text>
                      )}
                      {isDevice && modelStatus === "ready" && (
                        <Pressable testID="delete-model" onPress={removeModel}>
                          <Text style={styles.deleteText}>Delete model to free storage</Text>
                        </Pressable>
                      )}
                    </View>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}

          <Text style={styles.sectionLabel}>Ollama / API server</Text>
          <TextInput
            testID="server-url-input"
            style={styles.urlInput}
            value={serverUrl}
            onChangeText={setServerUrl}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="http://10.0.2.2:4000"
            placeholderTextColor="#5c6570"
          />
          <Text style={styles.hint}>
            Voice stays on-device in every mode. Gemma 3n (on-device) needs nothing else;
            other LLM engines reach Ollama through this server on your local network —
            no internet is used.
          </Text>

          <Pressable
            testID="settings-save"
            style={styles.saveBtn}
            onPress={() => onSave({ engine, serverUrl: serverUrl.trim().replace(/\/+$/, "") })}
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
  sectionLabel: {
    color: "#8a92a0",
    fontSize: 11.5,
    fontWeight: "700",
    letterSpacing: 1,
    textTransform: "uppercase",
    marginTop: 14,
    marginBottom: 8,
  },
  engineList: { maxHeight: 320 },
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
  optionTitle: { color: "#f5f7fa", fontSize: 15.5, fontWeight: "650" as never },
  optionDesc: { color: "#8a92a0", fontSize: 12.5, marginTop: 2, lineHeight: 17 },
  downloadBtn: {
    alignSelf: "flex-start",
    backgroundColor: "#2563eb",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
    marginTop: 8,
  },
  downloadText: { color: "#fff", fontSize: 12.5, fontWeight: "700" },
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
  urlInput: {
    backgroundColor: "#1e242e",
    borderRadius: 10,
    color: "#f5f7fa",
    fontSize: 14.5,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  hint: { color: "#5c6570", fontSize: 12, lineHeight: 17, marginTop: 8 },
  saveBtn: {
    backgroundColor: "#6ee7a0",
    borderRadius: 12,
    alignItems: "center",
    paddingVertical: 13,
    marginTop: 18,
  },
  saveText: { color: "#0f1115", fontSize: 16, fontWeight: "800" },
});
