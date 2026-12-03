import { useCallback } from "react";
import { Pressable, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { get, post } from "@/lib/api";
import { fmtWhen } from "@/lib/format";
import { clearBadge } from "@/lib/push";
import type { Inbox, InboxItem } from "@/lib/types";
import { Button, C, Card, Chip, ErrorNote, Loading, P, Row, Screen } from "@/components/ui";

const KIND: Record<InboxItem["kind"], [string, "red" | "amber" | "blue" | "green"]> = {
  REMINDER: ["Reminder", "amber"], DIGEST: ["Summary", "amber"], EXPIRY_CORRECTED: ["Shop correction", "red"], INVITE: ["Invite", "blue"], TEST: ["Test", "green"],
};

/** Every reminder and message, newest first: the in-app channel (FR-REM-06). */
export default function InboxScreen() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["inbox"], queryFn: () => get<Inbox>("/me/notifications?limit=60") });
  useFocusEffect(useCallback(() => { void q.refetch(); void clearBadge(); }, [q.refetch]));

  const open = async (n: InboxItem) => {
    if (!n.readAt) {
      await post(`/me/notifications/${n.id}/opened`).catch(() => undefined);
      void qc.invalidateQueries({ queryKey: ["inbox"] });
    }
    if (n.itemId) router.push(`/item/${n.itemId}`);
    else if (n.kind === "INVITE") router.push("/family");
  };
  const readAll = async () => { await post("/me/notifications/read-all"); await q.refetch(); };

  if (q.isPending) return <Loading />;
  return (
    <Screen edges={["bottom"]}>
      <ErrorNote error={q.error} />
      {q.data?.unread ? (
        <Row style={{ justifyContent: "space-between" }}>
          <P muted small>{q.data.unread} unread</P>
          <Button small kind="secondary" title="Mark all read" onPress={() => void readAll()} />
        </Row>
      ) : null}
      {q.data?.items.length === 0 ? (
        <Card>
          <P>No messages yet.</P>
          <P muted small>Expiry reminders show up here, and on your phone if notifications are on (Account → Reminders).</P>
        </Card>
      ) : null}
      {q.data?.items.map((n) => (
        <Pressable key={n.id} accessibilityRole="button" accessibilityLabel={`${n.readAt ? "" : "Unread. "}${n.title}`} onPress={() => void open(n)}>
          <Card style={{ gap: 4, borderLeftWidth: n.readAt ? 1 : 4, borderLeftColor: n.readAt ? C.line : C.brand }}>
            <Row style={{ justifyContent: "space-between" }}>
              <Chip label={KIND[n.kind]?.[0] ?? n.kind} tone={KIND[n.kind]?.[1] ?? "blue"} />
              <P muted small>{fmtWhen(n.createdAt)}</P>
            </Row>
            <P style={{ fontWeight: n.readAt ? "400" : "700" }}>{n.title}</P>
            <View><P muted small>{n.body}</P></View>
          </Card>
        </Pressable>
      ))}
    </Screen>
  );
}
