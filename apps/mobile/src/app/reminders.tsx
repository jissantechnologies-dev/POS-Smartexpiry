import { useEffect, useState } from "react";
import { View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { get, patch, post } from "@/lib/api";
import { enablePush, type PushState } from "@/lib/push";
import { fmtWhen } from "@/lib/format";
import type { Preferences, Upcoming } from "@/lib/types";
import { Button, C, Card, Chip, Divider, ErrorNote, Field, H2, Notice, P, Row, Screen, Toggle } from "@/components/ui";

const TIMES = ["07:00", "08:00", "09:00", "12:00", "18:00", "20:00"];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** FR-REM-01 for the customer: when reminders come, quiet hours, channels; plus what's coming up. */
export default function RemindersScreen() {
  const qc = useQueryClient();
  const prefs = useQuery({ queryKey: ["preferences"], queryFn: () => get<Preferences>("/me/preferences") });
  const upcoming = useQuery({ queryKey: ["reminders"], queryFn: () => get<Upcoming[]>("/me/reminders") });
  const [error, setError] = useState<unknown>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [time, setTime] = useState("");
  const [quiet, setQuiet] = useState({ start: "22:00", end: "07:00" });
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState<string | null>(null);
  const [push, setPush] = useState<PushState | null>(null);

  const p = prefs.data;
  useEffect(() => {
    if (!p) return;
    setTime(p.remindAt);
    if (p.quietStart && p.quietEnd) setQuiet({ start: p.quietStart, end: p.quietEnd });
  }, [p?.remindAt, p?.quietStart, p?.quietEnd]);

  const run = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key); setError(null); setNote(null);
    try {
      const r = await fn();
      if (r && typeof r === "object" && "remindAt" in r) qc.setQueryData(["preferences"], r);
      void qc.invalidateQueries({ queryKey: ["reminders"] });
      if (ok) setNote(ok);
    } catch (e) { setError(e); } finally { setBusy(null); }
  };
  const save = (body: Partial<Preferences>, ok = "Saved. Upcoming reminders have moved.") => run("prefs", () => patch<Preferences>("/me/preferences", body), ok);

  return (
    <Screen edges={["bottom"]}>
      <ErrorNote error={error ?? prefs.error} />
      {note ? <Notice tone="green">{note}</Notice> : null}

      <Card>
        <H2>When</H2>
        <P muted small>Reminders arrive at this time (India time) on the days you chose for each household on the Family tab.</P>
        <Row wrap>{TIMES.map((t) => <Chip key={t} label={t} active={p?.remindAt === t} onPress={() => void save({ remindAt: t })} />)}</Row>
        <Row style={{ alignItems: "flex-end" }}>
          <View style={{ flex: 1 }}><Field label="Or another time (HH:MM)" value={time} onChangeText={setTime} maxLength={5} autoCapitalize="none" /></View>
          <Button small kind="secondary" title="Set" disabled={!HHMM.test(time) || time === p?.remindAt} onPress={() => void save({ remindAt: time })} />
        </Row>
        <Divider />
        <Toggle label="Quiet hours" hint={p?.quietStart ? `Nothing between ${p.quietStart} and ${p.quietEnd}; anything due then waits until ${p.quietEnd}.` : "Hold notifications overnight"}
          value={!!p?.quietStart}
          onChange={(v) => void save(v ? { quietStart: quiet.start, quietEnd: quiet.end } : { quietStart: null, quietEnd: null })} />
        {p?.quietStart ? (
          <Row style={{ alignItems: "flex-end" }}>
            <View style={{ flex: 1 }}><Field label="From" value={quiet.start} onChangeText={(v) => setQuiet({ ...quiet, start: v })} maxLength={5} /></View>
            <View style={{ flex: 1 }}><Field label="Until" value={quiet.end} onChangeText={(v) => setQuiet({ ...quiet, end: v })} maxLength={5} /></View>
            <Button small kind="secondary" title="Set" disabled={!HHMM.test(quiet.start) || !HHMM.test(quiet.end) || (quiet.start === p.quietStart && quiet.end === p.quietEnd)}
              onPress={() => void save({ quietStart: quiet.start, quietEnd: quiet.end })} />
          </Row>
        ) : null}
      </Card>

      <Card>
        <H2>This phone</H2>
        <P muted small>{p ? (p.devices ? `Notifications go to ${p.devices === 1 ? "1 phone" : `${p.devices} phones`} signed in to your account.` : "No phone gets notifications yet.") : " "}</P>
        {push && push.kind !== "on" ? <Notice tone="amber">{push.kind === "denied" ? "Notifications are off for SmartExpiry in your phone's settings. Turn them on there, then try again." : push.reason}</Notice> : null}
        <Row>
          <View style={{ flex: 1 }}>
            <Button small kind="secondary" title="Turn on for this phone" busy={busy === "push"}
              onPress={() => void run("push", async () => { const s = await enablePush(true); setPush(s); await prefs.refetch(); }, undefined)} />
          </View>
          <View style={{ flex: 1 }}>
            <Button small kind="secondary" title="Send a test" busy={busy === "test"}
              onPress={() => void run("test", () => post("/me/notifications/test"), "Sent. It's in your inbox, and on your phone if notifications are on.")} />
          </View>
        </Row>
      </Card>

      <Card>
        <H2>Email</H2>
        {p?.email && p.emailVerified ? (
          <>
            <P small>{p.email} <P muted small>· confirmed</P></P>
            <Toggle label="Email me reminders too" value={p.emailReminders} onChange={(v) => void save({ emailReminders: v }, v ? "Reminders will also come by email." : "Email reminders are off.")} />
            <Button small kind="secondary" title="Remove this email" onPress={() => void run("email", () => post<Preferences>("/me/email/remove"), "Email removed.")} />
          </>
        ) : (
          <>
            <P muted small>Add an email address to get reminders there as well. We'll send a code to confirm it.</P>
            <Row style={{ alignItems: "flex-end" }}>
              <View style={{ flex: 1 }}><Field label="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoComplete="email" /></View>
              <Button small kind="secondary" title="Send code" busy={busy === "email"} disabled={!/^\S+@\S+\.\S+$/.test(email.trim())}
                onPress={() => void run("email", async () => {
                  const r = await post<{ sent: boolean; devCode?: string }>("/me/email", { email: email.trim() });
                  setCodeSent(email.trim());
                  if (r.devCode) setCode(r.devCode);
                })} />
            </Row>
            {codeSent ? (
              <Row style={{ alignItems: "flex-end" }}>
                <View style={{ flex: 1 }}><Field label={`Code sent to ${codeSent}`} value={code} onChangeText={setCode} keyboardType="number-pad" maxLength={6} /></View>
                <Button small title="Confirm" busy={busy === "verify"} disabled={code.length !== 6}
                  onPress={() => void run("verify", async () => { const r = await post<Preferences>("/me/email/verify", { code }); setCodeSent(null); setCode(""); return r; }, "Email confirmed.")} />
              </Row>
            ) : null}
          </>
        )}
      </Card>

      <Card>
        <H2>Coming up</H2>
        {upcoming.data?.length === 0 ? <P muted small>No reminders planned. Items with an expiry date get them automatically.</P> : null}
        {upcoming.data?.slice(0, 15).map((r) => (
          <Row key={r.id} style={{ justifyContent: "space-between" }}>
            <View style={{ flex: 1 }}><P small style={{ fontWeight: "600" }}>{r.name}</P></View>
            <P muted small>{r.kind === "SNOOZE" ? "Snoozed · " : ""}{fmtWhen(r.dueAt)}</P>
          </Row>
        ))}
        {upcoming.data && upcoming.data.length > 15 ? <P muted small style={{ color: C.ink2 }}>and {upcoming.data.length - 15} more</P> : null}
      </Card>
    </Screen>
  );
}
