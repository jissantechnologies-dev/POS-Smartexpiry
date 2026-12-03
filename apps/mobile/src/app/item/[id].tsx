import { useState } from "react";
import { View } from "react-native";
import { Stack, useLocalSearchParams } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { EXPIRY_SOURCE_LABEL, SNOOZE_OPTIONS, STORAGE_AREAS, STORAGE_LABEL, expiryPhrase, formatINR, type ItemEventKind, type StorageArea } from "@smartexpiry/shared";
import { get, patch, post, put } from "@/lib/api";
import { fmtDate, fmtQty, fmtWhen } from "@/lib/format";
import type { ItemDetail } from "@/lib/types";
import { DateReader } from "@/components/DateReader";
import { Button, C, Card, Chip, Divider, ErrorNote, Field, H1, H2, Loading, P, Row, Screen } from "@/components/ui";

const EVENT: Record<ItemEventKind, string> = {
  ADDED: "Added", CONSUMED: "Used", DISCARDED: "Thrown away", REMOVED: "Removed", EXPIRY_CHANGED: "Expiry changed", MOVED: "Moved", RESTORED: "Put back",
};

/** FR-APP-05: use it (all or some), throw it away, remove it, fix the date, move it. */
export default function ItemScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["item", id], queryFn: () => get<ItemDetail>(`/me/items/${id}`) });
  const [part, setPart] = useState<null | "CONSUMED" | "DISCARDED">(null);
  const [partQty, setPartQty] = useState("");
  const [editDate, setEditDate] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key); setError(null);
    try {
      await fn();
      setPart(null); setPartQty(""); setEditDate(false);
      await Promise.all([q.refetch(), qc.invalidateQueries({ queryKey: ["items"] }), qc.invalidateQueries({ queryKey: ["summary"] })]);
    } catch (e) { setError(e); } finally { setBusy(null); }
  };

  if (q.isPending) return <Loading />;
  if (!q.data) return <Screen edges={["bottom"]}><ErrorNote error={q.error} /></Screen>;
  const i = q.data;
  const active = i.status === "ACTIVE";
  const step = i.uom === "PCS" ? "1" : "0.25";

  return (
    <Screen edges={["bottom"]}>
      <Stack.Screen options={{ title: i.name }} />
      <H1>{i.name}</H1>
      <P muted>{[i.brand, fmtQty(i.qty, i.uom), STORAGE_LABEL[i.storage], i.boughtAt].filter(Boolean).join(" · ")}</P>

      <Card>
        <Row style={{ justifyContent: "space-between" }}>
          <H2>{i.expiryDate ? fmtDate(i.expiryDate) : "Expiry needed"}</H2>
          {i.expiryDate ? <Chip label={expiryPhrase(i.expiryDate)} tone={i.bucket === "expired" || i.bucket === "today" ? "red" : i.bucket === "week" ? "amber" : "green"} /> : <Chip label="No date" tone="blue" />}
        </Row>
        {i.expirySource ? <P muted small>From: {EXPIRY_SOURCE_LABEL[i.expirySource]}{i.batchNo ? ` · Batch ${i.batchNo}` : ""}</P> : <P muted small>Add the date from the pack so we can remind you.</P>}
        {active && !editDate ? <Button small kind="secondary" title={i.expiryDate ? "Correct the date" : "Add the date"} onPress={() => setEditDate(true)} /> : null}
        {editDate ? (
          <DateReader onCancel={() => setEditDate(false)}
            onConfirm={(date, source, reason) => run("date", () => put(`/me/items/${i.id}/expiry`, { date, source, reason }))} />
        ) : null}
      </Card>

      {active && i.expiryDate ? (
        <Card>
          <H2>Your reminders</H2>
          {i.myReminders?.length
            ? i.myReminders.map((r, n) => <P key={n} small>{r.kind === "SNOOZE" ? "Snoozed until " : ""}{fmtWhen(r.dueAt)}</P>)
            : <P muted small>No more reminders planned for you. Change when you're reminded on the Family tab.</P>}
          <P muted small>Remind me later:</P>
          <Row wrap>
            {SNOOZE_OPTIONS.map(([key, label]) => (
              <Chip key={key} label={busy === key ? "…" : label} onPress={() => void run(key, () => post(`/me/items/${i.id}/snooze`, { option: key }))} />
            ))}
          </Row>
        </Card>
      ) : null}

      <ErrorNote error={error} />
      {active ? (
        <Card>
          <H2>What happened to it?</H2>
          <Row>
            <View style={{ flex: 1 }}><Button title="Used it all" busy={busy === "use"} onPress={() => run("use", () => post(`/me/items/${i.id}/use`))} /></View>
            <View style={{ flex: 1 }}><Button kind="danger" title="Threw it away" busy={busy === "discard"} onPress={() => run("discard", () => post(`/me/items/${i.id}/discard`))} /></View>
          </Row>
          <Row>
            <View style={{ flex: 1 }}><Button small kind="secondary" title="Used some" onPress={() => { setPart("CONSUMED"); setPartQty(step); }} /></View>
            <View style={{ flex: 1 }}><Button small kind="secondary" title="Threw some away" onPress={() => { setPart("DISCARDED"); setPartQty(step); }} /></View>
          </Row>
          {part ? (
            <Row style={{ alignItems: "flex-end" }}>
              <View style={{ flex: 1 }}>
                <Field label={`How much ${part === "CONSUMED" ? "did you use" : "went in the bin"}? (of ${fmtQty(i.qty, i.uom)})`} keyboardType="decimal-pad" value={partQty} onChangeText={setPartQty} />
              </View>
              <Button small title="Save" busy={busy === "part"}
                onPress={() => run("part", () => post(`/me/items/${i.id}/${part === "CONSUMED" ? "use" : "discard"}`, { qty: Number(partQty.replace(",", ".")) }))} />
            </Row>
          ) : null}
          <Divider />
          <P muted small>Moved it?</P>
          <Row wrap>
            {STORAGE_AREAS.map((a: StorageArea) => (
              <Chip key={a} label={STORAGE_LABEL[a]} active={i.storage === a} onPress={() => i.storage !== a && run("move", () => patch(`/me/items/${i.id}`, { storage: a }))} />
            ))}
          </Row>
          <Divider />
          <Button small kind="ghost" title="Remove (given away, added by mistake)" busy={busy === "remove"} onPress={() => run("remove", () => post(`/me/items/${i.id}/remove`))} />
          <P muted small>Removed items don't count as used or wasted in your summary.</P>
        </Card>
      ) : (
        <Card>
          <P>{i.status === "CONSUMED" ? "Used" : i.status === "DISCARDED" ? "Thrown away" : "Removed"} on {fmtWhen(i.statusAt)}.</P>
          <Button kind="secondary" title="Undo: put it back on the shelf" busy={busy === "restore"} onPress={() => run("restore", () => post(`/me/items/${i.id}/restore`))} />
        </Card>
      )}

      <Card>
        <H2>History</H2>
        {i.addedBy ? <P muted small>Added by {i.addedBy}{i.linked ? " from a linked bill" : ""}.</P> : i.linked ? <P muted small>Added from a linked bill.</P> : null}
        {i.events.map((e, n) => (
          <Row key={n} style={{ justifyContent: "space-between" }}>
            <P small>{EVENT[e.kind]}{e.qty != null && e.kind !== "MOVED" && e.kind !== "EXPIRY_CHANGED" ? ` · ${fmtQty(e.qty, i.uom)}` : ""}{e.valuePaise ? ` · ${formatINR(e.valuePaise)}` : ""}{e.by ? ` · ${e.by}` : ""}</P>
            <P muted small>{fmtWhen(e.at)}</P>
          </Row>
        ))}
        {i.expiryChanges.length ? <Divider /> : null}
        {i.expiryChanges.map((c, n) => (
          <P key={n} small style={{ color: C.ink2 }}>Date {fmtDate(c.from)} → {fmtDate(c.to)} ({EXPIRY_SOURCE_LABEL[c.source]}{c.by ? `, ${c.by}` : ""}){c.reason ? `: ${c.reason}` : ""}</P>
        ))}
      </Card>
    </Screen>
  );
}
