import { useCallback, useEffect, useRef, useState } from "react";
import { PermissionsAndroid, Platform } from "react-native";
import Tts from "react-native-tts";
import Voice, {
  SpeechErrorEvent,
  SpeechResultsEvent,
} from "@react-native-voice/voice";

/**
 * On-device speech-to-text (@react-native-voice/voice) with live partial
 * results, so the transcript appears on screen while the user is still
 * talking. EXTRA_PREFER_OFFLINE keeps Android offline when the offline
 * language pack is installed; iOS uses the system recognizer, which is
 * on-device on modern iPhones.
 */
export function useSpeechToText(
  onFinal: (transcript: string) => void,
  opts: { preferOffline?: boolean } = {}
) {
  const [listening, setListening] = useState(false);
  const [partial, setPartial] = useState("");
  const [error, setError] = useState<string | null>(null);
  const finalRef = useRef("");
  // Keep the latest callback/options without re-registering native listeners.
  const onFinalRef = useRef(onFinal);
  onFinalRef.current = onFinal;
  const preferOfflineRef = useRef(opts.preferOffline ?? true);
  preferOfflineRef.current = opts.preferOffline ?? true;

  const endedRef = useRef(false);
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFinalAtRef = useRef(0);
  const errorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const clearFlush = () => {
      if (flushTimer.current) {
        clearTimeout(flushTimer.current);
        flushTimer.current = null;
      }
    };
    const flushFinal = () => {
      const text = finalRef.current.trim();
      finalRef.current = "";
      setPartial("");
      if (text) {
        lastFinalAtRef.current = Date.now();
        onFinalRef.current(text);
      }
    };
    const showError = (message: string) => {
      setError(message);
      // Auto-dismiss so the banner never lingers over the conversation.
      if (errorTimer.current) clearTimeout(errorTimer.current);
      errorTimer.current = setTimeout(() => {
        errorTimer.current = null;
        setError(null);
      }, 6000);
    };

    Voice.onSpeechStart = () => {
      endedRef.current = false;
      clearFlush();
      setListening(true);
    };

    Voice.onSpeechEnd = () => {
      setListening(false);
      endedRef.current = true;
      // Android delivers the definitive onSpeechResults AFTER end — wait
      // briefly so the final words are not cut off the transcript.
      clearFlush();
      flushTimer.current = setTimeout(() => {
        flushTimer.current = null;
        flushFinal();
      }, 700);
    };

    Voice.onSpeechPartialResults = (e: SpeechResultsEvent) => {
      const transcript = e.value?.[0] ?? "";
      setPartial(transcript);
      finalRef.current = transcript;
    };

    Voice.onSpeechResults = (e: SpeechResultsEvent) => {
      const transcript = e.value?.[0] ?? "";
      if (transcript) {
        setPartial(transcript);
        finalRef.current = transcript;
      }
      // The complete transcript arrived after end — send it right away.
      if (endedRef.current) {
        clearFlush();
        flushFinal();
      }
    };

    Voice.onSpeechError = (e: SpeechErrorEvent) => {
      setListening(false);
      clearFlush();
      // If we already heard something, use it rather than dropping the
      // utterance (recognizers often error after a perfectly good partial).
      const heard = finalRef.current.trim();
      finalRef.current = "";
      setPartial("");
      if (heard) {
        lastFinalAtRef.current = Date.now();
        onFinalRef.current(heard);
        return;
      }
      // The recognizer often reports a late "no match" AFTER the transcript
      // was already delivered and the assistant is replying — that utterance
      // succeeded, so stay quiet.
      if (Date.now() - lastFinalAtRef.current < 4000) return;
      // Surface in the UI, not via console.warn — warnings pop the RN
      // debug overlay (LogBox) on every utterance in dev builds.
      const code = String(e.error?.code ?? "");
      const friendly =
        code === "7" || /no match|didn't understand/i.test(e.error?.message ?? "")
          ? "I didn't catch that — try speaking a little longer"
          : e.error?.message ?? code ?? "speech recognition failed";
      showError(friendly);
    };

    return () => {
      clearFlush();
      if (errorTimer.current) clearTimeout(errorTimer.current);
      Voice.destroy().then(() => Voice.removeAllListeners()).catch(() => {});
    };
  }, []);

  const start = useCallback(async () => {
    if (Platform.OS === "android") {
      const granted = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.RECORD_AUDIO
      );
      if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
        setError("Microphone permission denied");
        return;
      }
    }
    finalRef.current = "";
    setError(null);
    try {
      await Voice.start("en-US", {
        EXTRA_PARTIAL_RESULTS: true,     // live on-screen transcription
        // Android: force the offline recognizer (needs the offline language
        // pack). Toggleable in settings — emulators and devices without the
        // pack transcribe far better with the online recognizer.
        EXTRA_PREFER_OFFLINE: preferOfflineRef.current,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const stop = useCallback(() => {
    Voice.stop().catch(() => {});
  }, []);

  return { listening, partial, error, start, stop };
}

/**
 * On-device text-to-speech (react-native-tts, the OS voice engine — no
 * network). onProgress receives the char index currently being spoken so
 * the UI can highlight words as they are read aloud. `tts-progress`
 * reports the utterance-relative location on both platforms (iOS
 * willSpeakRangeOfSpeechString, Android onRangeStart).
 */
interface Utterance {
  id: string;
  text: string;
  onProgress: (charIndex: number) => void;
  onDone?: () => void;
}

export function useTextToSpeech() {
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const current = useRef<Utterance | null>(null);

  useEffect(() => {
    Tts.getInitStatus().catch(() => {});
    const onProgressEvent = (ev: { location?: number }) => {
      const u = current.current;
      if (u && typeof ev.location === "number") u.onProgress(ev.location);
    };
    const onFinish = () => {
      const u = current.current;
      current.current = null;
      setSpeakingId(null);
      if (u) {
        u.onProgress(u.text.length);
        u.onDone?.();
      }
    };
    const onCancel = () => {
      current.current = null;
      setSpeakingId(null);
    };
    Tts.addEventListener("tts-progress", onProgressEvent);
    Tts.addEventListener("tts-finish", onFinish);
    Tts.addEventListener("tts-cancel", onCancel);
    return () => {
      // removeEventListener exists at runtime even where typings lag.
      const tts = Tts as unknown as {
        removeEventListener?: (type: string, handler: unknown) => void;
      };
      tts.removeEventListener?.("tts-progress", onProgressEvent);
      tts.removeEventListener?.("tts-finish", onFinish);
      tts.removeEventListener?.("tts-cancel", onCancel);
    };
  }, []);

  const speak = useCallback(
    (id: string, text: string, onProgress: (charIndex: number) => void, onDone?: () => void) => {
      Tts.stop();
      current.current = { id, text, onProgress, onDone };
      setSpeakingId(id);
      Tts.getInitStatus()
        .then(() =>
          Tts.speak(text, {
            // Full utterance volume on the media stream; device volume
            // buttons still apply on top of this.
            androidParams: {
              KEY_PARAM_VOLUME: 1.0,
              KEY_PARAM_STREAM: "STREAM_MUSIC",
              KEY_PARAM_PAN: 0,
            },
            iosVoiceId: "",
            rate: 0.5,
          } as never)
        )
        .catch(() => {
          // No TTS engine available — silently degrade; text is on screen.
          current.current = null;
          setSpeakingId(null);
        });
    },
    []
  );

  const stop = useCallback(() => {
    Tts.stop();
    current.current = null;
    setSpeakingId(null);
  }, []);

  return { speakingId, speak, stop };
}
