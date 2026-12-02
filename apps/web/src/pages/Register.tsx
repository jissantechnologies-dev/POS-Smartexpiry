import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { ArrowLeft, ArrowRight, Check, CircleCheck, Layers, Plug, ShoppingCart } from "lucide-react";
import { GST_STATES, PLANS, formatINR, isValidGstin, normalizeIndianMobile, passwordProblem, planFor } from "@smartexpiry/shared";
import { AuthLayout } from "@/components/AuthLayout";
import { ErrorNote, Field, fieldErr } from "@/components/forms";
import { useAuth } from "@/auth/AuthContext";
import { ApiError, post } from "@/lib/api";

const STEPS = ["Business", "First store", "Plan & verify"] as const;
type Offering = "POS" | "INTEGRATION" | "BOTH";
type Tier = "PILOT" | "SHARED" | "ENTERPRISE";

/** Which step owns each server-side field, so errors send the user back to the right place. */
const FIELD_STEP: Record<string, number> = {
  legalName: 0, gstin: 0, contactName: 0, mobile: 0, email: 0, password: 0,
  "store.name": 1, "store.city": 1, "store.stateCode": 1, "store.pincode": 1, "store.address": 1,
};

export default function Register() {
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  const [done, setDone] = useState<{ plan: string } | null>(null);
  const [f, setF] = useState({
    legalName: "", gstin: "", contactName: "", mobile: "", email: "", password: "",
    storeName: "", address: "", city: "", state: "29", pincode: "",
    offering: "POS" as Offering, tier: "PILOT" as Tier, acceptTerms: false,
  });
  const [code, setCode] = useState("");
  const [otp, setOtp] = useState<{ sentTo: string; devCode?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  const gstin = f.gstin.trim().toUpperCase();
  const gstinOk = gstin === "" || isValidGstin(gstin);
  const mobile = normalizeIndianMobile(f.mobile);
  const pwProblem = f.password ? passwordProblem(f.password) : null;
  const stepValid = [
    f.legalName.trim().length > 2 && gstin !== "" && gstinOk && !!mobile && f.email.includes("@") && f.contactName.trim().length > 1 && f.password !== "" && !pwProblem,
    f.storeName.trim() !== "" && f.city.trim() !== "" && /^[1-9]\d{5}$/.test(f.pincode),
    f.acceptTerms && code.length === 6 && otp?.sentTo === mobile,
  ][step];
  const plan = planFor(f.offering, f.tier);

  const err = (field: string) => fieldErr(error, field);

  const sendCode = async () => {
    setBusy(true); setError(null);
    try {
      const r = await post<{ devCode?: string }>("/auth/otp", { mobile: f.mobile, purpose: "REGISTER" });
      setOtp({ sentTo: mobile!, devCode: r.devCode });
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const r = await post<{ plan: string }>("/registrations", {
        legalName: f.legalName, gstin, contactName: f.contactName, mobile: f.mobile, email: f.email, password: f.password,
        otpCode: code, offering: f.offering, hostingTier: f.tier, acceptTerms: f.acceptTerms,
        store: { name: f.storeName, address: f.address || undefined, city: f.city, stateCode: f.state, pincode: f.pincode },
      });
      setDone(r);
    } catch (e) {
      setError(e);
      const field = e instanceof ApiError ? e.errors[0]?.field : undefined;
      if (field && FIELD_STEP[field] !== undefined) setStep(FIELD_STEP[field]!);
      if (e instanceof ApiError && (e.code === "GSTIN_TAKEN" || e.code === "LOGIN_TAKEN")) setStep(0);
    } finally { setBusy(false); }
  };

  const next = (e: FormEvent) => {
    e.preventDefault();
    if (!stepValid) return;
    setError(null);
    if (step === 0 && GST_STATES.some(([c]) => c === gstin.slice(0, 2))) setF((x) => ({ ...x, state: gstin.slice(0, 2) }));
    if (step < 2) setStep(step + 1);
    else void submit();
  };

  if (done) {
    return (
      <AuthLayout aside={<Aside />}>
        <CircleCheck size={44} className="text-brand-600" />
        <h1 className="mt-4 text-3xl font-bold">Registration received</h1>
        <p className="mt-2 text-ink-500">
          Your mobile is verified. A SmartExpiry admin checks your GSTIN and approves the account, usually within one working day.
          You can sign in now to see its status.
        </p>
        <dl className="mt-6 card divide-y divide-ink-200 text-sm">
          <Row k="Business" v={f.legalName} />
          <Row k="GSTIN" v={gstin} />
          <Row k="First store" v={`${f.storeName}, ${f.city}`} />
          <Row k="Plan" v={PLANS[done.plan as keyof typeof PLANS]?.label ?? done.plan} />
        </dl>
        <button className="btn-primary mt-6 w-full" disabled={busy} onClick={async () => {
          setBusy(true);
          try { navigate((await signIn(f.email, f.password)).home); } catch (e) { setError(e); setBusy(false); }
        }}>Sign in <ArrowRight size={16} /></button>
        <ErrorNote error={error} className="mt-3" />
      </AuthLayout>
    );
  }

  return (
    <AuthLayout aside={<Aside />}>
      <h1 className="text-3xl font-bold">Register your business</h1>
      <ol className="mt-5 flex items-center gap-2 text-xs font-semibold" aria-label="Progress">
        {STEPS.map((s, i) => (
          <li key={s} className="flex items-center gap-2" aria-current={i === step ? "step" : undefined}>
            <span className={`grid h-6 w-6 place-items-center rounded-full ${i < step ? "bg-brand-600 text-white" : i === step ? "bg-brand-100 text-brand-800 ring-2 ring-brand-500" : "bg-ink-100 text-ink-500"}`}>
              {i < step ? <Check size={13} /> : i + 1}
            </span>
            <span className={i === step ? "text-ink-900" : "text-ink-500"}>{s}</span>
            {i < STEPS.length - 1 && <span className="w-6 h-px bg-ink-200" />}
          </li>
        ))}
      </ol>

      <form className="mt-7 grid gap-4" onSubmit={next} noValidate>
        {step === 0 && (
          <>
            <Field label="Legal business name" value={f.legalName} onChange={set("legalName")} placeholder="Sri Lakshmi Provision Stores" error={err("legalName")} />
            <Field label="GSTIN" className="[&_input]:uppercase [&_input]:font-mono" value={f.gstin} onChange={set("gstin")} maxLength={15} placeholder="29ABCDE1234F1Z5"
              error={!gstinOk ? "This GSTIN doesn't pass the checksum. Check for a mistyped character." : err("gstin")}
              hint="15 characters. The state code and checksum are verified; your PAN is read from it." />
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="Your name" value={f.contactName} onChange={set("contactName")} placeholder="Ramesh Gowda" error={err("contactName")} />
              <Field label="Mobile" value={f.mobile} onChange={set("mobile")} placeholder="98450 12345" inputMode="tel" error={err("mobile") ?? (f.mobile && !mobile ? "Enter a 10-digit Indian mobile." : undefined)} />
            </div>
            <Field label="Work email" type="email" value={f.email} onChange={set("email")} placeholder="owner@yourstore.in" error={err("email")} />
            <Field label="Password" type="password" value={f.password} onChange={set("password")} autoComplete="new-password"
              hint="At least 12 characters. You'll sign in with your email or mobile and this password." error={pwProblem ?? err("password")} />
            <button type="button" className="text-left text-xs text-brand-600 hover:underline"
              onClick={() => setF({ ...f, legalName: "Sri Lakshmi Provision Stores", gstin: "29AAPFU0939F1ZR", contactName: "Ramesh Gowda", mobile: "9845099001", email: "ramesh@srilakshmistores.in", password: "provision-store-2026" })}>
              Fill with sample details
            </button>
          </>
        )}
        {step === 1 && (
          <>
            <Field label="Store name" value={f.storeName} onChange={set("storeName")} placeholder="Sri Lakshmi – Saraswathipuram" error={err("store.name")} />
            <div>
              <label className="label" htmlFor="address">Address</label>
              <textarea id="address" className="input h-20 py-2" value={f.address} onChange={set("address")} placeholder="12, 4th Main Road, Saraswathipuram" />
            </div>
            <div className="grid sm:grid-cols-3 gap-4">
              <Field label="City" value={f.city} onChange={set("city")} placeholder="Mysuru" error={err("store.city")} />
              <div>
                <label className="label" htmlFor="state">State</label>
                <select id="state" className="input" value={f.state} onChange={set("state")} aria-invalid={!!err("store.stateCode")}>
                  {GST_STATES.map(([c, n]) => <option key={c} value={c}>{n} ({c})</option>)}
                </select>
              </div>
              <Field label="PIN code" value={f.pincode} onChange={set("pincode")} placeholder="570009" inputMode="numeric" maxLength={6} error={err("store.pincode")} />
            </div>
            <p className={`text-xs ${err("store.stateCode") ? "text-expired" : "text-ink-500"}`}>
              {err("store.stateCode") ?? "Your first store must be in your GSTIN's state; it decides CGST + SGST vs IGST. Add more stores after approval."}
            </p>
            {!f.pincode && <button type="button" className="text-left text-xs text-brand-600 hover:underline"
              onClick={() => setF({ ...f, storeName: "Sri Lakshmi – Saraswathipuram", address: "12, 4th Main Road, Saraswathipuram", city: "Mysuru", pincode: "570009" })}>Fill with sample store</button>}
          </>
        )}
        {step === 2 && (
          <>
            <fieldset className="grid gap-2.5" role="radiogroup">
              <legend className="label">What do you need?</legend>
              <Choice checked={f.offering === "POS"} onClick={() => setF({ ...f, offering: "POS" })} icon={ShoppingCart} title="Smart POS + SmartExpiry" body="New billing software with batch and expiry tracking built in." />
              <Choice checked={f.offering === "INTEGRATION"} onClick={() => setF({ ...f, offering: "INTEGRATION" })} icon={Plug} title="Integration module" body="Keep your current billing software; we connect to it." />
              <Choice checked={f.offering === "BOTH"} onClick={() => setF({ ...f, offering: "BOTH" })} icon={Layers} title="Both" body="Our POS in some stores, your existing software in others." />
            </fieldset>
            <div>
              <label className="label" htmlFor="tier">Hosting</label>
              <select id="tier" className="input" value={f.tier} onChange={set("tier")}>
                <option value="PILOT">Pilot · free for 90 days, 1 store, no uptime guarantee</option>
                <option value="SHARED">Shared hosting · from ₹999 per store per month</option>
                <option value="ENTERPRISE">Enterprise · dedicated, annual contract</option>
              </select>
              <p className="mt-1 text-xs text-ink-500">
                {plan.label} plan: up to {plan.storeLimit} store{plan.storeLimit === 1 ? "" : "s"} and {plan.userLimit} staff logins
                {plan.pricePaise ? `, ${formatINR(plan.pricePaise)} per store per month + GST` : plan.trialDays ? `, free for ${plan.trialDays} days` : ", priced by contract"}.
              </p>
            </div>
            <div className="rounded-xl border border-ink-200 p-4">
              <div className="label mb-2">Verify your mobile</div>
              {otp?.sentTo === mobile ? (
                <Field label={`Code sent to ${f.mobile}`} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code"
                  placeholder="6 digits" error={err("otpCode")}
                  hint={otp.devCode ? <>Development: your code is <b className="font-mono text-ink-900">{otp.devCode}</b></> : "Valid for 5 minutes."} />
              ) : (
                <p className="text-sm text-ink-500">We'll text a 6-digit code to {f.mobile}.</p>
              )}
              <button type="button" className="btn-outline mt-3 h-9" onClick={sendCode} disabled={busy}>{otp?.sentTo === mobile ? "Send a new code" : "Send code"}</button>
            </div>
            <label className="flex gap-2 text-sm text-ink-700">
              <input type="checkbox" checked={f.acceptTerms} onChange={(e) => setF({ ...f, acceptTerms: e.target.checked })} className="mt-1 accent-brand-600" />
              I agree to the Terms of Service and the Data Processing Addendum.
            </label>
          </>
        )}
        <ErrorNote error={error} />
        <div className="mt-2 flex gap-3">
          {step > 0 && <button type="button" className="btn-outline" onClick={() => { setStep(step - 1); setError(null); }}><ArrowLeft size={16} /> Back</button>}
          <button className="btn-primary flex-1 h-11" type="submit" disabled={!stepValid || busy}>
            {step < 2 ? "Continue" : busy ? "Submitting…" : "Submit for approval"} <ArrowRight size={16} />
          </button>
        </div>
      </form>
      <p className="mt-6 text-sm text-ink-500">Already registered? <Link to="/login" className="font-semibold text-brand-600 hover:underline">Sign in</Link></p>
    </AuthLayout>
  );
}

function Aside() {
  return (
    <>
      <h2 className="text-3xl font-bold leading-tight">Start with one store. Grow to a chain.</h2>
      <ul className="mt-4 grid gap-2 text-brand-100">
        <li>· Pilot is free for 90 days</li>
        <li>· Keep your billing software, or switch to ours</li>
        <li>· Your data moves with you when you change plans</li>
      </ul>
    </>
  );
}

function Choice({ checked, onClick, icon: Icon, title, body }: { checked: boolean; onClick: () => void; icon: typeof Plug; title: string; body: string }) {
  return (
    <button type="button" role="radio" aria-checked={checked} onClick={onClick}
      className={`flex gap-3 rounded-xl border p-3.5 text-left transition-colors ${checked ? "border-brand-500 bg-brand-50 ring-1 ring-brand-500" : "border-ink-200 bg-white hover:border-ink-300"}`}>
      <Icon size={20} className="text-brand-600 mt-0.5 shrink-0" />
      <span><span className="block font-semibold">{title}</span><span className="block text-sm text-ink-500">{body}</span></span>
    </button>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return <div className="flex justify-between gap-4 px-4 py-2.5"><dt className="text-ink-500">{k}</dt><dd className="font-medium text-right">{v}</dd></div>;
}
