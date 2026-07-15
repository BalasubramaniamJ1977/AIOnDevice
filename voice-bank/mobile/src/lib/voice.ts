import { useCallback, useRef, useState } from "react";
import * as Speech from "expo-speech";
import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
} from "expo-speech-recognition";

/**
 * On-device speech-to-text with live partial results, so the transcript
 * appears on screen while the user is still talking.
 * requiresOnDeviceRecognition / EXTRA_PREFER_OFFLINE keep it offline
 * (needs the offline language pack installed on the device — see README).
 */
export function useSpeechToText(onFinal: (transcript: string) => void) {
  const [listening, setListening] = useState(false);
  const [partial, setPartial] = useState("");
  const finalRef = useRef("");

  useSpeechRecognitionEvent("start", () => setListening(true));

  useSpeechRecognitionEvent("end", () => {
    setListening(false);
    const text = finalRef.current.trim();
    finalRef.current = "";
    setPartial("");
    if (text) onFinal(text);
  });

  useSpeechRecognitionEvent("result", (event) => {
    const transcript = event.results?.[0]?.transcript ?? "";
    setPartial(transcript);
    if (event.isFinal) finalRef.current = transcript;
  });

  useSpeechRecognitionEvent("error", (event) => {
    setListening(false);
    setPartial("");
    console.warn("STT error:", event.error, event.message);
  });

  const start = useCallback(async () => {
    const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!perm.granted) {
      console.warn("Microphone/speech permission denied");
      return;
    }
    ExpoSpeechRecognitionModule.start({
      lang: "en-US",
      interimResults: true,           // live on-screen transcription
      continuous: false,              // stop after a pause
      requiresOnDeviceRecognition: true, // iOS: force offline
      androidIntentOptions: {
        EXTRA_PREFER_OFFLINE: true,   // Android: force offline
      },
    });
  }, []);

  const stop = useCallback(() => ExpoSpeechRecognitionModule.stop(), []);

  return { listening, partial, start, stop };
}

/**
 * On-device text-to-speech. onProgress receives the char index currently
 * being spoken so the UI can highlight the words as they are read aloud
 * (the TTS-side "transcription on screen").
 */
export function useTextToSpeech() {
  const [speakingId, setSpeakingId] = useState<string | null>(null);

  const speak = useCallback(
    (id: string, text: string, onProgress: (charIndex: number) => void, onDone?: () => void) => {
      Speech.stop();
      setSpeakingId(id);
      Speech.speak(text, {
        language: "en-US",
        rate: 1.0,
        onBoundary: (ev: { charIndex?: number }) => {
          if (typeof ev.charIndex === "number") onProgress(ev.charIndex);
        },
        onDone: () => {
          setSpeakingId(null);
          onProgress(text.length);
          onDone?.();
        },
        onStopped: () => setSpeakingId(null),
        onError: () => setSpeakingId(null),
      });
    },
    []
  );

  const stop = useCallback(() => {
    Speech.stop();
    setSpeakingId(null);
  }, []);

  return { speakingId, speak, stop };
}
