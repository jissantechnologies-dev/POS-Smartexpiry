import { useState } from "react";
import { Smartphone } from "lucide-react";
import { CONSENT_PURPOSE } from "@smartexpiry/shared";
import { confirmConsent, sendConsentCode } from "@/lib/pos";
import { ErrorNote } from "./forms";

/**
 * FR-POS-08 at the till: the shopper agrees to link this shop's bills to their SmartExpiry household
 * by reading out a code sent to their phone. Nobody is linked without it.
 */
export function TillConsent({ mobile, storeId, onLinked }: { mobile: string; storeId?: string; onLinked: (name: string | null) => void }) {
  const [step, setStep] = useState<"idle" | "sent">("idle");
  const [code, setCode] = useState("");
  const [devCode, setDevCode] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const send = async () => {
    setBusy(true); setError(null);
    try {
      const r = await sendConsentCode(mobile);
      setDevCode(r.devCode); setStep("sent");
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  const confirm = async () => {
    setBusy(true); setError(null);
    try {
      const r = await confirmConsent(mobile, code.trim(), storeId);
      onLinked(r.name);
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  if (step === "idle") {
    return (
      <div className="mt-1 text-xs">
        <p className="flex items-center gap-1"><Smartphone size={12} />Get expiry reminders for this bill on the SmartExpiry app?</p>
        <button type="button" className="mt-1.5 font-semibold text-brand-700 underline" disabled={busy} onClick={send}>Text them a code to link</button>
        <ErrorNote error={error} className="mt-2" />
      </div>
    );
  }
  return (
    <div className="mt-2 grid gap-2 text-xs">
      <p>Read this to the customer: <i>"{CONSENT_PURPOSE}"</i> If they agree, they read out the code we just texted.</p>
      <div className="flex gap-2">
        <input className="input h-9 font-mono tracking-widest" inputMode="numeric" maxLength={6} placeholder="6-digit code" aria-label="Code from the customer"
          value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
        <button type="button" className="btn-primary h-9 shrink-0" disabled={busy || code.length < 6} onClick={confirm}>Link</button>
      </div>
      {devCode && <p className="text-ink-500">Development: the code is <span className="font-mono font-semibold">{devCode}</span></p>}
      <ErrorNote error={error} />
    </div>
  );
}
