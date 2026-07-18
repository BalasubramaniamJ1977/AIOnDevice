import React from "react";
import { LogBox, StatusBar } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import ChatScreen from "./src/screens/ChatScreen";

// Known-noise warnings from pre-new-arch libraries (react-native-tts,
// @react-native-voice/voice, react-native-audio-record). Functionality is
// unaffected; keep the dev overlay quiet during voice interactions.
LogBox.ignoreLogs([
  /new NativeEventEmitter\(\)/,
  /Module \w+ requires main queue setup/,
]);

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar barStyle="light-content" backgroundColor="#0f1115" />
      <ChatScreen />
    </SafeAreaProvider>
  );
}
