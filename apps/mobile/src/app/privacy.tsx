import { useState } from "react";
import { Platform, Share } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { CONSENT_CHANNEL_LABEL } from "@smartexpiry/shared";
import { get, post } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { confirmAction } from "@/lib/confirm";
import { fmtWhen, todayIst } from "@/lib/format";
import type { ConsentLogRow } from "@/lib/types";
import { Button, Card, ErrorNote, Field, H2, Notice, P, Row, Screen } from "@/components/ui";

const ACTION: Record<string, string> = { GRANTED: "You allowed", REVOKED: "You stopped" };

/** DPDP Act: see your consent history, take a copy of your data, and erase your account. */
export default function Privacy() {
  const auth = useAuth();
  const log = useQuery({ queryKey: ["consent-log"], queryFn: () => get<ConsentLogRow[]>("/me/consents/log") });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [eraseStep, setEraseStep] = useState<"idle" | "sent">("idle");
  const [code, setCode] = useState("");
  const [devCode, setDevCode] = useState<string | undefined>();

  const exportData = async () => {
    setBusy("export"); setError(null);
    try {
      const data = await get<unknown>("/me/export");
      const json = JSON.stringify(data, null, 2);
      if (Platform.OS === "web") {
        const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
        const a = document.createElement("a");
        a.href = url; a.download = `smartexpiry-my-data-${todayIst()}.json`; a.click();
        URL.revokeObjectURL(url);
      } else {
        await Share.share({ title: "My SmartExpiry data", message: json });
      }
    } catch (e) { setError(e); } finally { setBusy(null); }
  };

  const sendCode = async () => {
    setBusy("code"); setError(null);
    try { const r = await post<{ devCode?: string }>("/me/erase/code"); setDevCode(r.devCode); setEraseStep("sent"); }
    catch (e) { setError(e); } finally { setBusy(null); }
  };
  const erase = () => confirmAction(
    "Delete your account?",
    "Your profile, consents and the households only you are in are deleted. Shared households keep their items for the others. This can't be undone.",
    "Delete",
    () => void (async () => {
      setBusy("erase"); setError(null);
      try { await post("/me/erase", { code: code.trim() }); await auth.erased(); }
      catch (e) { setError(e); setBusy(null); }
    })(),
  );

  return (
    <Screen edges={["bottom"]}>
      <ErrorNote error={error} />
      <Card>
        <H2>Download your data</H2>
        <P muted small>Everything SmartExpiry holds about you: profile, households, items and their history, linked shops and bills, and every consent.</P>
        <Button kind="secondary" title={Platform.OS === "web" ? "Download (JSON)" : "Export and share (JSON)"} busy={busy === "export"} onPress={exportData} />
      </Card>

      <Card>
        <H2>Consent history</H2>
        {log.data && !log.data.length ? <P muted small>You haven't linked any shops.</P> : null}
        {log.data?.map((e, n) => (
          <Row key={n} style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
            <P small style={{ flex: 1 }}>{ACTION[e.action] ?? e.action} {e.retailer} to link your bills{e.channel ? ` (${CONSENT_CHANNEL_LABEL[e.channel]})` : ""}</P>
            <P muted small>{fmtWhen(e.at)}</P>
          </Row>
        ))}
        <ErrorNote error={log.error} />
      </Card>

      <Card>
        <H2>Delete your account</H2>
        <P muted small>We text a code to your number to make sure it's you.</P>
        {eraseStep === "idle" ? (
          <Button kind="secondary" title="Text me a code" busy={busy === "code"} onPress={sendCode} />
        ) : (
          <>
            <Field label="Code" keyboardType="number-pad" maxLength={6} value={code} onChangeText={(t) => setCode(t.replace(/\D/g, ""))} />
            {devCode ? <Notice tone="amber">Development: the code is {devCode}</Notice> : null}
            <Button kind="danger" title="Delete my account" busy={busy === "erase"} disabled={code.length < 6} onPress={erase} />
          </>
        )}
      </Card>
    </Screen>
  );
}
