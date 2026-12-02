import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { ArrowRight, CircleCheck, Clock, LogOut, ShieldAlert } from "lucide-react";
import { TENANT_STATUS_LABEL } from "@smartexpiry/shared";
import { AuthLayout } from "@/components/AuthLayout";
import { ErrorNote, Field, fieldErr, fmtDay } from "@/components/forms";
import { useAuth } from "@/auth/AuthContext";
import { useTenantProfile } from "@/lib/queries";
import { post } from "@/lib/api";

/** Password reset by SMS code. Ends every other session for the account. */
export function ForgotPassword() {
  const [mobile, setMobile] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [step, setStep] = useState<"mobile" | "code" | "done">("mobile");
  const [devCode, setDevCode] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const run = (fn: () => Promise<void>) => async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try { await fn(); } catch (err) { setError(err); } finally { setBusy(false); }
  };

  return (
    <AuthLayout aside={<h2 className="text-3xl font-bold leading-tight">Locked out? A code to your registered mobile gets you back in.</h2>}>
      {step === "done" ? (
        <>
          <CircleCheck size={44} className="text-brand-600" />
          <h1 className="mt-4 text-3xl font-bold">Password changed</h1>
          <p className="mt-2 text-ink-500">You've been signed out everywhere else. Sign in with your new password.</p>
          <Link to="/login" className="btn-primary mt-6 w-full">Sign in</Link>
        </>
      ) : (
        <>
          <h1 className="text-3xl font-bold">Reset your password</h1>
          <p className="mt-1.5 text-ink-500">For retail staff and admins. Shoppers sign in with a code and don't need a password.</p>
          {step === "mobile" ? (
            <form className="mt-7 grid gap-4" onSubmit={run(async () => {
              const r = await post<{ devCode?: string }>("/auth/otp", { mobile, purpose: "PASSWORD_RESET" });
              setDevCode(r.devCode);
              setStep("code");
            })}>
              <Field label="Mobile on your account" value={mobile} onChange={(e) => setMobile(e.target.value)} inputMode="tel" required error={fieldErr(error, "mobile")} />
              <ErrorNote error={fieldErr(error, "mobile") ? null : error} />
              <button className="btn-primary h-11" disabled={busy}>Send code <ArrowRight size={16} /></button>
            </form>
          ) : (
            <form className="mt-7 grid gap-4" onSubmit={run(async () => {
              await post("/auth/password/reset", { mobile, code, newPassword: password });
              setStep("done");
            })}>
              <Field label="6-digit code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" required
                hint={devCode ? <>Development: your code is <b className="font-mono text-ink-900">{devCode}</b></> : "If this mobile has a SmartExpiry login, a code is on its way."} />
              <Field label="New password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required minLength={12}
                hint="At least 12 characters. A short phrase is easier to remember." error={fieldErr(error, "newPassword")} />
              <ErrorNote error={fieldErr(error, "newPassword") ? null : error} />
              <button className="btn-primary h-11" disabled={busy || code.length !== 6}>Change password</button>
            </form>
          )}
          <p className="mt-6 text-sm text-ink-500"><Link to="/login" className="font-semibold text-brand-600 hover:underline">Back to sign in</Link></p>
        </>
      )}
    </AuthLayout>
  );
}

/** Shown while a business awaits approval, or after it is suspended or rejected. */
export function TenantPending() {
  const { me, signOut, switchTenant } = useAuth();
  const navigate = useNavigate();
  const profile = useTenantProfile(me?.kind === "staff" && !!me.activeTenant);
  if (!me || me.kind !== "staff" || !me.activeTenant) return <Navigate to="/" replace />;
  const t = me.activeTenant;
  if (!["PENDING", "SUSPENDED", "REJECTED"].includes(t.status)) return <Navigate to={me.home} replace />;
  const pending = t.status === "PENDING";
  const others = me.memberships.filter((m) => m.tenantId !== t.id);

  return (
    <AuthLayout aside={<h2 className="text-3xl font-bold leading-tight">We check every business before it goes live, so customers can trust the expiry dates they see.</h2>}>
      {pending ? <Clock size={44} className="text-soon" /> : <ShieldAlert size={44} className="text-expired" />}
      <h1 className="mt-4 text-3xl font-bold">{pending ? "Awaiting approval" : `Account ${TENANT_STATUS_LABEL[t.status]?.toLowerCase()}`}</h1>
      <p className="mt-2 text-ink-500">
        {pending
          ? <>Thanks for registering <b className="text-ink-900">{t.legalName}</b>. A SmartExpiry admin verifies your GSTIN and approves the account, usually within one working day.</>
          : <>{t.legalName} can't use SmartExpiry right now. Contact support@smartexpiry.in to sort it out.</>}
      </p>
      {profile.data?.statusReason && (
        <div className="mt-4 rounded-lg border border-ink-200 bg-ink-50 p-3 text-sm"><span className="eyebrow block mb-1">Reason given</span>{profile.data.statusReason}</div>
      )}
      {profile.data && (
        <dl className="mt-6 card divide-y divide-ink-200 text-sm">
          <Row k="GSTIN" v={profile.data.gstin ?? "—"} />
          <Row k="Plan" v={profile.data.subscription?.plan ?? "—"} />
          <Row k="Registered" v={fmtDay(profile.data.createdAt)} />
        </dl>
      )}
      <div className="mt-6 grid gap-2">
        {others.map((m) => (
          <button key={m.tenantId} className="btn-outline" onClick={async () => navigate((await switchTenant(m.tenantId)).home)}>
            Switch to {m.legalName}
          </button>
        ))}
        <button className="btn-ghost" onClick={async () => { await signOut(); navigate("/login"); }}><LogOut size={16} /> Sign out</button>
      </div>
    </AuthLayout>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return <div className="flex justify-between gap-4 px-4 py-2.5"><dt className="text-ink-500">{k}</dt><dd className="font-medium text-right">{v}</dd></div>;
}
