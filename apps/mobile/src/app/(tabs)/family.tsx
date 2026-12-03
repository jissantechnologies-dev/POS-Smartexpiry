import { useCallback, useState } from "react";
import { View } from "react-native";
import { useFocusEffect } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { INVITE_TTL_DAYS, MAX_HOUSEHOLD_MEMBERS } from "@smartexpiry/shared";
import { del, get, patch, post } from "@/lib/api";
import { confirmAction } from "@/lib/confirm";
import { fmtDate } from "@/lib/format";
import type { Household, Member, MyInvite } from "@/lib/types";
import { Button, Card, Chip, Divider, ErrorNote, Field, H1, H2, Loading, Notice, P, Row, Screen, Toggle } from "@/components/ui";

/** FR-APP-06, UC-10: share a household with family, invite by mobile; each member sets their own reminders. */
export default function Family() {
  const qc = useQueryClient();
  const hs = useQuery({ queryKey: ["households"], queryFn: () => get<Household[]>("/me/households") });
  const invites = useQuery({ queryKey: ["my-invites"], queryFn: () => get<MyInvite[]>("/me/invites") });
  useFocusEffect(useCallback(() => { void hs.refetch(); void invites.refetch(); }, [hs.refetch, invites.refetch]));
  const [error, setError] = useState<unknown>(null);
  const [newName, setNewName] = useState("");

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await Promise.all([hs.refetch(), invites.refetch(), qc.invalidateQueries({ queryKey: ["items"] })]);
    } catch (e) { setError(e); }
  };

  if (hs.isPending) return <Loading />;
  const list = hs.data ?? [];
  const open = list.find((h) => h.isDefault) ?? list[0];

  return (
    <Screen>
      <H1>Family</H1>
      <ErrorNote error={error ?? hs.error} />

      {invites.data?.map((inv) => (
        <Card key={inv.id}>
          <P>{inv.inviterName ?? "Someone"} invited you to <P style={{ fontWeight: "700" }}>{inv.householdName}</P>.</P>
          <P muted small>You'll see and update the same kitchen. Expires {fmtDate(inv.expiresAt)}.</P>
          <Row>
            <View style={{ flex: 1 }}><Button title="Join" onPress={() => run(() => post(`/me/invites/${inv.id}/accept`))} /></View>
            <View style={{ flex: 1 }}><Button kind="secondary" title="Decline" onPress={() => run(() => post(`/me/invites/${inv.id}/decline`))} /></View>
          </Row>
        </Card>
      ))}

      {list.length > 1 ? (
        <Card>
          <P muted small>The app shows one household at a time, and bills from linked shops go to it.</P>
          <Row wrap>{list.map((h) => <Chip key={h.id} label={h.name} active={h.id === open?.id} onPress={() => !h.isDefault && run(() => post(`/me/households/${h.id}/default`))} />)}</Row>
        </Card>
      ) : null}

      {open ? <HouseholdCard h={open} run={run} /> : null}

      <Card>
        <H2>Another household</H2>
        <P muted small>For example your parents' home. It opens in the app straight away.</P>
        <Field label="Name" placeholder="Amma's house" value={newName} onChangeText={setNewName} />
        <Button kind="secondary" title="Start it" disabled={!newName.trim()} onPress={() => run(async () => { await post("/me/households", { name: newName.trim() }); setNewName(""); })} />
      </Card>
    </Screen>
  );
}

function HouseholdCard({ h, run }: { h: Household; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const me = h.members.find((m) => m.isMe);
  const [mobile, setMobile] = useState("");
  const [name, setName] = useState("");
  const [rename, setRename] = useState(h.name);
  const slots = MAX_HOUSEHOLD_MEMBERS - h.members.length - h.invites.length;

  return (
    <>
      <Card>
        <H2>{h.name}</H2>
        <P muted small>{h.activeItems} items on the shelf · {h.members.length} {h.members.length === 1 ? "member" : "members"}</P>
        {h.members.map((m) => (
          <Row key={m.customerId} style={{ justifyContent: "space-between" }}>
            <View style={{ flex: 1 }}>
              <P>{m.name ?? "No name yet"}{m.isMe ? " (you)" : ""}</P>
              <P muted small>{m.mobile}{m.role === "OWNER" ? " · Owner" : ""}</P>
            </View>
            {h.isOwner && !m.isMe ? (
              <Button small kind="ghost" title="Remove" onPress={() => confirmAction("Remove member", `${m.name ?? m.mobile} will no longer see ${h.name}.`, "Remove", () => void run(() => del(`/me/households/${h.id}/members/${m.customerId}`)))} />
            ) : null}
          </Row>
        ))}
        {h.invites.map((i) => (
          <Row key={i.id} style={{ justifyContent: "space-between" }}>
            <View style={{ flex: 1 }}>
              <P>{i.name ?? i.mobile} <P muted small>· invited</P></P>
              <P muted small>{i.mobile} · until {fmtDate(i.expiresAt)}</P>
            </View>
            <Button small kind="ghost" title="Cancel" onPress={() => run(() => del(`/me/households/${h.id}/invites/${i.id}`))} />
          </Row>
        ))}
        <Divider />
        {slots > 0 ? (
          <>
            <P muted small>Invite family by mobile number. They get a text and join from the app (invites last {INVITE_TTL_DAYS} days).</P>
            <Field label="Mobile number" placeholder="98450 12346" keyboardType="phone-pad" value={mobile} onChangeText={setMobile} />
            <Field label="Name (optional)" placeholder="Arjun" value={name} onChangeText={setName} />
            <Button kind="secondary" title="Send invite" disabled={mobile.replace(/\D/g, "").length < 10}
              onPress={() => run(async () => { await post(`/me/households/${h.id}/invites`, { mobile, ...(name.trim() ? { name: name.trim() } : {}) }); setMobile(""); setName(""); })} />
          </>
        ) : <Notice>A household can have {MAX_HOUSEHOLD_MEMBERS} members, counting invites.</Notice>}
        {h.isOwner ? (
          <Row style={{ alignItems: "flex-end" }}>
            <View style={{ flex: 1 }}><Field label="Household name" value={rename} onChangeText={setRename} /></View>
            <Button small kind="secondary" title="Rename" disabled={!rename.trim() || rename === h.name} onPress={() => run(() => patch(`/me/households/${h.id}`, { name: rename.trim() }))} />
          </Row>
        ) : null}
      </Card>

      {me ? <MySettings h={h} me={me} run={run} /> : null}

      <Button kind="ghost" title={`Leave ${h.name}`} onPress={() => confirmAction(
        `Leave ${h.name}?`,
        h.isOwner ? "The longest-standing member becomes the owner. Items stay with the household." : "You'll stop seeing this household's items.",
        "Leave", () => void run(() => post(`/me/households/${h.id}/leave`)),
      )} />
    </>
  );
}

const DAY_OPTIONS = [0, 1, 2, 3, 5, 7];

/** Per-member reminder settings (FR-APP-01/06, FR-REM-01). No days chosen means the suggested schedule. */
function MySettings({ h, me, run }: { h: Household; me: Member; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const days = me.remindDays ?? [];
  const toggleDay = (d: number) => {
    const next = days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort((a, b) => b - a);
    if (next.length > 4) return;
    void run(() => patch(`/me/households/${h.id}/me`, { remindDays: next }));
  };
  return (
    <Card>
      <H2>Your reminders for {h.name}</H2>
      <P muted small>When to remind you before something expires. "Suggested" fits the item: milk the day before, rice a week or two ahead. Or pick up to four days yourself. Others in the household choose their own.</P>
      <Row wrap>
        <Chip label="Suggested" active={!days.length} onPress={() => { if (days.length) void run(() => patch(`/me/households/${h.id}/me`, { remindDays: [] })); }} />
        {DAY_OPTIONS.map((d) => <Chip key={d} label={d === 0 ? "On the day" : d === 1 ? "1 day" : `${d} days`} active={days.includes(d)} onPress={() => toggleDay(d)} />)}
      </Row>
      <Toggle label="Phone notifications" value={me.notifyPush ?? true} onChange={(v) => void run(() => patch(`/me/households/${h.id}/me`, { notifyPush: v }))} />
      <Toggle label="One morning summary" hint="Instead of a message per item" value={me.dailyDigest ?? false} onChange={(v) => void run(() => patch(`/me/households/${h.id}/me`, { dailyDigest: v }))} />
    </Card>
  );
}
