import { useCallback, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, useFocusEffect } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { BUCKET_LABEL, INVENTORY_BUCKETS, STORAGE_AREAS, STORAGE_LABEL, expiryPhrase, type InventoryBucket, type StorageArea } from "@smartexpiry/shared";
import { get } from "@/lib/api";
import { fmtQty, fmtWhen } from "@/lib/format";
import type { Inbox, Item, ItemList } from "@/lib/types";
import { Button, C, Card, Chip, ErrorNote, H1, Loading, P, Row } from "@/components/ui";

const TONE: Record<InventoryBucket, "red" | "amber" | "blue" | "green"> = { needs_date: "blue", expired: "red", today: "red", week: "amber", later: "green" };

/** FR-APP-04: the household's shelf, grouped by how soon things expire, filterable by where they're kept. */
export default function Kitchen() {
  const [view, setView] = useState<"ACTIVE" | "HISTORY">("ACTIVE");
  const [where, setWhere] = useState<StorageArea | "ALL">("ALL");
  const q = useQuery({ queryKey: ["items", view], queryFn: () => get<ItemList>(`/me/items?view=${view}`) });
  const inbox = useQuery({ queryKey: ["inbox"], queryFn: () => get<Inbox>("/me/notifications?limit=1"), refetchInterval: 60_000 });
  useFocusEffect(useCallback(() => { void q.refetch(); void inbox.refetch(); }, [q.refetch, inbox.refetch]));
  const unread = inbox.data?.unread ?? 0;

  const items = (q.data?.items ?? []).filter((i) => where === "ALL" || i.storage === where);
  const counts = STORAGE_AREAS.map((a) => [a, (q.data?.items ?? []).filter((i) => i.storage === a).length] as const);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: C.bg }} edges={["top"]}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }}
        refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} />}>
        <Row style={{ justifyContent: "space-between" }}>
          <View style={{ flex: 1 }}>
            <H1>{q.data?.household.name ?? "Your kitchen"}</H1>
            <P muted small>{view === "ACTIVE" ? `${q.data?.items.length ?? 0} items on the shelf` : "Used, thrown away or removed"}</P>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={unread ? `Messages, ${unread} unread` : "Messages"} onPress={() => router.push("/inbox")}
            style={{ paddingHorizontal: 10, paddingVertical: 6 }}>
            <Text style={{ fontSize: 22, color: C.ink }}>✉</Text>
            {unread ? (
              <View style={{ position: "absolute", top: 0, right: 2, minWidth: 18, height: 18, borderRadius: 9, backgroundColor: C.red, alignItems: "center", justifyContent: "center", paddingHorizontal: 4 }}>
                <Text style={{ color: "#fff", fontSize: 11, fontWeight: "700" }}>{unread > 99 ? "99+" : unread}</Text>
              </View>
            ) : null}
          </Pressable>
          <Button small title="+ Add" onPress={() => router.push("/add")} />
        </Row>
        <Row>
          <Chip label="On the shelf" active={view === "ACTIVE"} onPress={() => setView("ACTIVE")} />
          <Chip label="History" active={view === "HISTORY"} onPress={() => setView("HISTORY")} />
        </Row>
        <Row wrap>
          <Chip label="Everywhere" active={where === "ALL"} onPress={() => setWhere("ALL")} />
          {counts.map(([a, n]) => <Chip key={a} label={`${STORAGE_LABEL[a]} ${n}`} active={where === a} onPress={() => setWhere(a)} />)}
        </Row>
        <ErrorNote error={q.error} />
        {q.isPending ? <Loading /> : null}

        {view === "ACTIVE"
          ? INVENTORY_BUCKETS.map((b) => {
              const rows = items.filter((i) => i.bucket === b);
              if (!rows.length) return null;
              return (
                <View key={b} style={{ gap: 8 }}>
                  <Row><Chip label={`${BUCKET_LABEL[b]} · ${rows.length}`} tone={TONE[b]} /></Row>
                  {rows.map((i) => <ItemRow key={i.id} item={i} />)}
                </View>
              );
            })
          : items.map((i) => <ItemRow key={i.id} item={i} history />)}

        {q.data && !items.length ? (
          <Card>
            <P>{view === "ACTIVE" ? "Nothing here yet." : "No history yet."}</P>
            {view === "ACTIVE" ? <P muted small>Scan a pack to add it, or link the shops you buy from (Account → Linked shops) so your bills add items for you.</P> : null}
          </Card>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

function ItemRow({ item: i, history }: { item: Item; history?: boolean }) {
  const status = i.status === "CONSUMED" ? "Used" : i.status === "DISCARDED" ? "Thrown away" : i.status === "REMOVED" ? "Removed" : null;
  return (
    <Pressable accessibilityRole="button" onPress={() => router.push(`/item/${i.id}`)}>
      <Card style={{ gap: 4 }}>
        <Row style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
          <Text style={{ flex: 1, fontSize: 16, fontWeight: "600", color: C.ink }}>{i.name}</Text>
          <Text style={{ color: C.ink2 }}>{fmtQty(i.qty, i.uom)}</Text>
        </Row>
        <Row wrap>
          {history
            ? <P muted small>{status} · {fmtWhen(i.statusAt)}</P>
            : <P small style={{ color: i.bucket === "expired" || i.bucket === "today" ? C.red : i.bucket === "week" ? C.amber : i.bucket === "needs_date" ? C.blue : C.ink2 }}>
                {i.expiryDate ? expiryPhrase(i.expiryDate) : "Expiry needed: add the date"}
              </P>}
          <P muted small>· {STORAGE_LABEL[i.storage]}</P>
          {i.boughtAt ? <P muted small>· {i.boughtAt}</P> : null}
        </Row>
      </Card>
    </Pressable>
  );
}
