import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { router } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { formatINR } from "@smartexpiry/shared";
import { get, patch } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { fmtMonth } from "@/lib/format";
import type { Profile, Summary } from "@/lib/types";
import { Button, C, Card, Chip, ErrorNote, Field, H1, H2, P, Row, Screen } from "@/components/ui";

const LANGUAGES = [["en-IN", "English"], ["hi-IN", "हिन्दी"], ["kn-IN", "ಕನ್ನಡ"], ["ta-IN", "தமிழ்"], ["ml-IN", "മലയാളം"], ["te-IN", "తెలుగు"]] as const;

/** FR-APP-01 profile and language; links to shops, purchases, the summary and your data. */
export default function Account() {
  const auth = useAuth();
  const qc = useQueryClient();
  const profile = useQuery({ queryKey: ["profile"], queryFn: () => get<Profile>("/me") });
  const summary = useQuery({ queryKey: ["summary", "current"], queryFn: () => get<Summary>("/me/summary") });
  const [name, setName] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => { if (profile.data) setName(profile.data.name ?? ""); }, [profile.data]);

  const save = async (body: { name?: string; locale?: string }) => {
    setError(null); setSaved(false);
    try { qc.setQueryData(["profile"], await patch<Profile>("/me", body)); setSaved(true); } catch (e) { setError(e); }
  };

  const s = summary.data;
  return (
    <Screen>
      <H1>Account</H1>
      {s ? (
        <Pressable accessibilityRole="button" onPress={() => router.push("/summary")}>
          <Card style={{ backgroundColor: C.brandSoft, borderColor: C.brandSoft }}>
            <P muted small>{fmtMonth(s.month)} so far</P>
            <H2>{s.usedPct == null ? "Nothing tracked yet" : `${s.usedPct}% of food used, not wasted`}</H2>
            <P small>Used {formatINR(s.consumed.valuePaise)} · Wasted {formatINR(s.wasted.valuePaise)} · Saved near expiry {formatINR(s.savedNearExpiry.valuePaise)}</P>
            <P small style={{ color: C.brandDark, fontWeight: "600" }}>See the monthly summary ›</P>
          </Card>
        </Pressable>
      ) : null}

      <Card>
        <H2>You</H2>
        <P muted small>{profile.data?.mobile ?? auth.me?.customer.mobile}</P>
        <Row style={{ alignItems: "flex-end" }}>
          <View style={{ flex: 1 }}><Field label="Name" value={name} onChangeText={setName} /></View>
          <Button small kind="secondary" title="Save" disabled={!name.trim() || name === profile.data?.name} onPress={() => save({ name: name.trim() })} />
        </Row>
        <P muted small>Language</P>
        <Row wrap>{LANGUAGES.map(([code, label]) => <Chip key={code} label={label} active={profile.data?.locale === code} onPress={() => save({ locale: code })} />)}</Row>
        <P muted small>Reminders and shop messages use this language. The app's own screens are in English for now.</P>
        {saved ? <P small style={{ color: C.brandDark }}>Saved.</P> : null}
        <ErrorNote error={error ?? profile.error} />
      </Card>

      <Card>
        <LinkRow title="Reminders" sub="Time, quiet hours, phone notifications and email" to="/reminders" />
        <LinkRow title="Messages" sub="Every reminder and message you've had" to="/inbox" />
        <LinkRow title="Linked shops" sub="Which shops may add your bills to your kitchen" to="/shops" />
        <LinkRow title="Purchase history" sub="Bills from linked shops" to="/purchases" />
        <LinkRow title="Your data" sub="Download it, consent history, delete your account" to="/privacy" />
        <P muted small>Which days before expiry you're reminded is set on the Family tab, for each household.</P>
      </Card>

      <Button kind="secondary" title="Sign out" onPress={() => void auth.signOut()} />
    </Screen>
  );
}

function LinkRow({ title, sub, to }: { title: string; sub: string; to: "/shops" | "/purchases" | "/privacy" | "/reminders" | "/inbox" }) {
  return (
    <Pressable accessibilityRole="link" onPress={() => router.push(to)} style={{ paddingVertical: 6 }}>
      <Row style={{ justifyContent: "space-between" }}>
        <View style={{ flex: 1 }}><P style={{ fontWeight: "600" }}>{title}</P><P muted small>{sub}</P></View>
        <P muted>›</P>
      </Row>
    </Pressable>
  );
}
