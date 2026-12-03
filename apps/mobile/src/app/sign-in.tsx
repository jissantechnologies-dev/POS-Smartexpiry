import { useState } from "react";
import { Redirect } from "expo-router";
import { sendCode, verifyCode } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { Button, ErrorNote, Field, H1, Notice, P, Screen } from "@/components/ui";

/** FR-APP-01: sign in (or sign up) with a code sent to your mobile. No passwords. */
export default function SignIn() {
  const auth = useAuth();
  const [mobile, setMobile] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"mobile" | "code">("mobile");
  const [devCode, setDevCode] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  if (auth.status === "signedIn") return <Redirect href="/" />;

  const send = async () => {
    setBusy(true); setError(null);
    try {
      const r = await sendCode(mobile);
      setDevCode(r.devCode); setStep("code");
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  const verify = async () => {
    setBusy(true); setError(null);
    try { auth.signedIn(await verifyCode(mobile, code.trim(), name.trim() || undefined)); }
    catch (e) { setError(e); } finally { setBusy(false); }
  };

  return (
    <Screen>
      <H1>SmartExpiry</H1>
      <P muted>Know what's in your kitchen and use it before it expires.</P>
      {step === "mobile" ? (
        <>
          <Field label="Mobile number" placeholder="98450 12345" keyboardType="phone-pad" autoComplete="tel" value={mobile} onChangeText={setMobile} onSubmitEditing={send} />
          <Button title="Send code" onPress={send} busy={busy} disabled={mobile.replace(/\D/g, "").length < 10} />
        </>
      ) : (
        <>
          <P>We sent a 6-digit code to {mobile}.</P>
          <Field label="Code" placeholder="123456" keyboardType="number-pad" autoComplete="sms-otp" maxLength={6} value={code} onChangeText={(t) => setCode(t.replace(/\D/g, ""))} onSubmitEditing={verify} />
          <Field label="Your name (new accounts)" placeholder="Optional" value={name} onChangeText={setName} autoComplete="name" />
          {devCode ? <Notice tone="amber">Development: the code is {devCode}</Notice> : null}
          <Button title="Sign in" onPress={verify} busy={busy} disabled={code.length < 6} />
          <Button kind="ghost" title="Use a different number" onPress={() => { setStep("mobile"); setCode(""); }} />
        </>
      )}
      <ErrorNote error={error} />
      <P muted small>By signing in you agree that SmartExpiry stores your number and the items you add. Shops can only link your bills if you say yes, shop by shop.</P>
    </Screen>
  );
}
