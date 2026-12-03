import { Platform } from "react-native";
import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { post } from "./api";

/**
 * Push notifications (FR-REM, UC-07). With an EAS project id the app registers an Expo push token
 * (works on iOS and Android through Expo's service); without one, an Android build registers its
 * native FCM token, which the API sends to directly when PUSH_PROVIDER=fcm. The web preview and
 * simulators have no push: the inbox still shows everything.
 */

export type PushState =
  | { kind: "on"; provider: "EXPO" | "FCM" }
  | { kind: "denied" }
  | { kind: "unsupported"; reason: string }
  | { kind: "error"; reason: string };

let registered: string | null = null;

if (Platform.OS !== "web") {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: true }),
  });
}

function projectId(): string | undefined {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
  return extra?.eas?.projectId ?? Constants.easConfig?.projectId ?? undefined;
}

/** Asks for permission (once; the OS remembers) and registers this phone with the API. */
export async function enablePush(ask = true): Promise<PushState> {
  if (Platform.OS === "web") return { kind: "unsupported", reason: "Phone notifications work in the Android and iPhone apps. Messages still show in your inbox here." };
  if (!Device.isDevice) return { kind: "unsupported", reason: "Phone notifications need a real phone, not a simulator." };
  try {
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("reminders", {
        name: "Expiry reminders", importance: Notifications.AndroidImportance.HIGH, vibrationPattern: [0, 200, 100, 200],
      });
    }
    let perm = await Notifications.getPermissionsAsync();
    if (!perm.granted && perm.canAskAgain && ask) perm = await Notifications.requestPermissionsAsync();
    if (!perm.granted) return { kind: "denied" };

    const pid = projectId();
    let token: string, provider: "EXPO" | "FCM";
    if (pid) {
      token = (await Notifications.getExpoPushTokenAsync({ projectId: pid })).data;
      provider = "EXPO";
    } else if (Platform.OS === "android") {
      token = (await Notifications.getDevicePushTokenAsync()).data as string;
      provider = "FCM";
    } else {
      return { kind: "unsupported", reason: "This build isn't set up for push yet (no EAS project id)." };
    }
    await post("/me/devices", { token, provider, platform: Platform.OS === "ios" ? "ios" : "android" });
    registered = token;
    return { kind: "on", provider };
  } catch (e) {
    return { kind: "error", reason: e instanceof Error ? e.message : "Couldn't turn on notifications." };
  }
}

/** On sign-out: this phone stops getting the account's notifications. */
export async function disablePush(): Promise<void> {
  if (!registered) return;
  const token = registered;
  registered = null;
  await post("/me/devices/remove", { token }).catch(() => undefined);
}

export interface TapData { notificationId?: string; itemId?: string; type?: string }

/** Calls `onTap` for a tapped notification, including the one that opened the app. Returns an unsubscribe. */
export function onNotificationTap(onTap: (d: TapData) => void): () => void {
  if (Platform.OS === "web") return () => {};
  const handle = (r: Notifications.NotificationResponse | null) => {
    if (r) onTap((r.notification.request.content.data ?? {}) as TapData);
  };
  void Notifications.getLastNotificationResponseAsync().then(handle).catch(() => undefined);
  const sub = Notifications.addNotificationResponseReceivedListener(handle);
  return () => sub.remove();
}

export async function clearBadge() {
  if (Platform.OS !== "web") await Notifications.setBadgeCountAsync(0).catch(() => undefined);
}
