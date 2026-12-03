import { Alert, Platform } from "react-native";

/** Ask before something hard to undo. Alert has no buttons on the web, so use confirm() there. */
export function confirmAction(title: string, message: string, ok: string, run: () => void) {
  if (Platform.OS === "web") { if (globalThis.confirm?.(`${title}\n\n${message}`)) run(); return; }
  Alert.alert(title, message, [{ text: "Cancel", style: "cancel" }, { text: ok, style: "destructive", onPress: run }]);
}
