import { useEffect, useRef } from "react";
import { router } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { post } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { enablePush, onNotificationTap, type TapData } from "@/lib/push";

/**
 * Once signed in, registers this phone for push, and turns a tapped notification into "opened"
 * (FR-REM-06) and the item's screen (UC-07), where it can be marked used or snoozed.
 * A tap that launched the app waits until the session is restored.
 */
export function PushBridge() {
  const { status } = useAuth();
  const qc = useQueryClient();
  const pending = useRef<TapData | null>(null);
  const seen = useRef(new Set<string>());

  const handle = (d: TapData) => {
    if (d.notificationId) {
      if (seen.current.has(d.notificationId)) return;
      seen.current.add(d.notificationId);
      void post(`/me/notifications/${d.notificationId}/opened`).catch(() => undefined).then(() => qc.invalidateQueries({ queryKey: ["inbox"] }));
    }
    if (d.itemId) router.push(`/item/${d.itemId}`);
    else if (d.type === "invite") router.push("/family");
    else router.push("/inbox");
  };

  useEffect(() => onNotificationTap((d) => {
    if (status === "signedIn") handle(d);
    else pending.current = d;
  }), [status]);

  useEffect(() => {
    if (status !== "signedIn") return;
    void enablePush(true);
    if (pending.current) { handle(pending.current); pending.current = null; }
  }, [status]);

  return null;
}
