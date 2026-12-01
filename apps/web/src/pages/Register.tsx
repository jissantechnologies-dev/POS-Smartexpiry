import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { ArrowLeft, ArrowRight, Check, CircleCheck, Plug, ShoppingCart } from "lucide-react";
import { isValidGstin } from "@smartexpiry/shared";
import { AuthLayout } from "./Login";

const STATES: [string, string][] = [
  ["29", "Karnataka"], ["33", "Tamil Nadu"], ["32", "Kerala"], ["36", "Telangana"], ["37", "Andhra Pradesh"],
  ["27", "Maharashtra"], ["24", "Gujarat"], ["07", "Delhi"], ["09", "Uttar Pradesh"], ["19", "West Bengal"],
];

const STEPS = ["Business", "First store", "Plan"] as const;

export default function Register() {
  const [step, setStep] = useState(0);
  const [done, setDone] = useState(false);
  const [f, setF] = useState({
    legalName: "", gstin: "", contact: "", mobile: "", email: "",
    storeName: "", address: "", city: "", state: "29", pincode: "",
    offering: "POS" as "POS" | "INTEGRATION", tier: "PILOT",
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  const gstinOk = f.gstin === "" || isValidGstin(f.gstin);
  const gstinState = f.gstin.length >= 2 ? f.gstin.slice(0, 2) : null;
  const stepValid = [
    f.legalName.trim().length > 2 && f.gstin !== "" && gstinOk && /^[6-9]\d{9}$/.test(f.mobile.replace(/\D/g, "").slice(-10)) && f.email.includes("@"),
    f.storeName.trim() !== "" && f.city.trim() !== "" && /^\d{6}$/.test(f.pincode),
    true,
  ][step];

  const next = (e: FormEvent) => {
    e.preventDefault();
    if (!stepValid) return;
    if (step < 2) {
      if (step === 0 && gstinState && STATES.some(([c]) => c === gstinState)) setF((x) => ({ ...x, state: gstinState }));
      setStep(step + 1);
    } else setDone(true);
  };

  if (done) {
    return (
      <AuthLayout aside={<Aside />}>
        <CircleCheck size={44} className="text-brand-600" />
        <h1 className="mt-4 text-3xl font-bold">Registration received</h1>
        <p className="mt-2 text-ink-500">
          We've sent a verification link to <b className="text-ink-900">{f.email}</b>. Once your GSTIN is verified, a SmartExpiry admin approves the account,
          usually within one working day.
        </p>
        <dl className="mt-6 card divide-y divide-ink-200 text-sm">
          <Row k="Business" v={f.legalName} />
          <Row k="GSTIN" v={f.gstin.toUpperCase()} />
          <Row k="First store" v={`${f.storeName}, ${f.city}`} />
          <Row k="Offering" v={f.offering === "POS" ? "Smart POS + SmartExpiry" : "Integration module"} />
          <Row k="Hosting" v={f.tier === "PILOT" ? "Pilot (free, 90 days)" : "Shared hosting"} />
        </dl>
        <Link to="/login" className="btn-primary mt-6 w-full">Back to sign in</Link>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout aside={<Aside />}>
      <h1 className="text-3xl font-bold">Register your business</h1>
      <ol className="mt-5 flex items-center gap-2 text-xs font-semibold" aria-label="Progress">
        {STEPS.map((s, i) => (
          <li key={s} className="flex items-center gap-2">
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
            <Field id="legalName" label="Legal business name" value={f.legalName} onChange={set("legalName")} placeholder="Sri Lakshmi Provision Stores" />
            <div>
              <label className="label" htmlFor="gstin">GSTIN</label>
              <input id="gstin" className={`input uppercase font-mono ${!gstinOk ? "border-expired focus:ring-expired-bg" : ""}`} value={f.gstin} onChange={set("gstin")} maxLength={15} placeholder="29ABCDE1234F1Z5" aria-describedby="gstin-help" />
              <p id="gstin-help" className={`mt-1 text-xs ${gstinOk ? "text-ink-500" : "text-expired"}`}>
                {gstinOk ? "15 characters. The state code and checksum are verified." : "This GSTIN doesn't pass the checksum. Check for a mistyped character."}
              </p>
            </div>
            <div className="grid sm:grid-cols-2 gap-4">
              <Field id="contact" label="Your name" value={f.contact} onChange={set("contact")} placeholder="Ramesh Gowda" />
              <Field id="mobile" label="Mobile" value={f.mobile} onChange={set("mobile")} placeholder="98450 12345" inputMode="tel" />
            </div>
            <Field id="email" label="Work email" type="email" value={f.email} onChange={set("email")} placeholder="owner@yourstore.in" />
            <button type="button" className="text-left text-xs text-brand-600 hover:underline" onClick={() => setF({ ...f, legalName: "Sri Lakshmi Provision Stores", gstin: "29AAPFU0939F1ZR", contact: "Ramesh Gowda", mobile: "9845012345", email: "ramesh@srilakshmistores.in" })}>
              Fill with sample details
            </button>
          </>
        )}
        {step === 1 && (
          <>
            <Field id="storeName" label="Store name" value={f.storeName} onChange={set("storeName")} placeholder="Sri Lakshmi – Saraswathipuram" />
            <div>
              <label className="label" htmlFor="address">Address</label>
              <textarea id="address" className="input h-20 py-2" value={f.address} onChange={set("address")} placeholder="12, 4th Main Road, Saraswathipuram" />
            </div>
            <div className="grid sm:grid-cols-3 gap-4">
              <Field id="city" label="City" value={f.city} onChange={set("city")} placeholder="Mysuru" />
              <div>
                <label className="label" htmlFor="state">State</label>
                <select id="state" className="input" value={f.state} onChange={set("state")}>
                  {STATES.map(([c, n]) => <option key={c} value={c}>{n} ({c})</option>)}
                </select>
              </div>
              <Field id="pincode" label="PIN code" value={f.pincode} onChange={set("pincode")} placeholder="570009" inputMode="numeric" maxLength={6} />
            </div>
            <p className="text-xs text-ink-500">The state decides whether bills charge CGST + SGST or IGST. You can add more stores after approval.</p>
          </>
        )}
        {step === 2 && (
          <>
            <fieldset className="grid gap-3">
              <legend className="label">What do you need?</legend>
              <Choice checked={f.offering === "POS"} onClick={() => setF({ ...f, offering: "POS" })} icon={ShoppingCart} title="Smart POS + SmartExpiry" body="New billing software with batch and expiry tracking built in." />
              <Choice checked={f.offering === "INTEGRATION"} onClick={() => setF({ ...f, offering: "INTEGRATION" })} icon={Plug} title="Integration module" body="Keep your current billing software; we connect to it." />
            </fieldset>
            <div>
              <label className="label" htmlFor="tier">Hosting</label>
              <select id="tier" className="input" value={f.tier} onChange={set("tier")}>
                <option value="PILOT">Pilot · free for 90 days, no uptime guarantee</option>
                <option value="SHARED">Shared hosting · from ₹999 per store per month</option>
                <option value="ENTERPRISE">Enterprise · dedicated, contact sales</option>
              </select>
            </div>
            <label className="flex gap-2 text-sm text-ink-700">
              <input type="checkbox" defaultChecked className="mt-1 accent-brand-600" />
              I agree to the Terms of Service and the Data Processing Addendum.
            </label>
          </>
        )}
        <div className="mt-2 flex gap-3">
          {step > 0 && <button type="button" className="btn-outline" onClick={() => setStep(step - 1)}><ArrowLeft size={16} /> Back</button>}
          <button className="btn-primary flex-1 h-11" type="submit" disabled={!stepValid}>
            {step < 2 ? "Continue" : "Submit for approval"} <ArrowRight size={16} />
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

function Field({ id, label, ...rest }: { id: string; label: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div>
      <label className="label" htmlFor={id}>{label}</label>
      <input id={id} className="input" {...rest} />
    </div>
  );
}

function Choice({ checked, onClick, icon: Icon, title, body }: { checked: boolean; onClick: () => void; icon: typeof Plug; title: string; body: string }) {
  return (
    <button type="button" role="radio" aria-checked={checked} onClick={onClick}
      className={`flex gap-3 rounded-xl border p-4 text-left transition-colors ${checked ? "border-brand-500 bg-brand-50 ring-1 ring-brand-500" : "border-ink-200 bg-white hover:border-ink-300"}`}>
      <Icon size={20} className="text-brand-600 mt-0.5 shrink-0" />
      <span><span className="block font-semibold">{title}</span><span className="block text-sm text-ink-500">{body}</span></span>
    </button>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return <div className="flex justify-between gap-4 px-4 py-2.5"><dt className="text-ink-500">{k}</dt><dd className="font-medium text-right">{v}</dd></div>;
}
