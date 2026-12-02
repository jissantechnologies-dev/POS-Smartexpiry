import { useState } from "react";
import { Building2, CheckCircle2, CircleSlash, Clock, PauseCircle, PlayCircle, Search, XCircle } from "lucide-react";
import { PLANS, ROLE_LABELS, TENANT_STATUS_LABEL, formatINR, type PlanCode, type StaffRole } from "@smartexpiry/shared";
import { Badge, Kpi, PageHeader, Panel, Skeleton } from "@/components/ui";
import { Dialog, Empty, ErrorNote, Field, SelectField, fieldErr, fmtDateTime, fmtDay } from "@/components/forms";
import { usePlatformOverview, useSubscriptionUpdate, useTenantDetail, useTenantList, useTenantStatus } from "@/lib/queries";
import type { TenantRow } from "@/lib/api";

const TABS = ["", "PENDING", "TRIAL", "ACTIVE", "PAST_DUE", "SUSPENDED", "REJECTED"] as const;
const OFFERING: Record<string, string> = { POS: "Smart POS", INTEGRATION: "Integration", BOTH: "Both" };
const TIER: Record<string, string> = { PILOT: "Pilot", SHARED: "Shared", ENTERPRISE: "Enterprise" };

export function StatusBadge({ status }: { status: string }) {
  const tone = status === "ACTIVE" ? "good" : status === "TRIAL" ? "info" : status === "PENDING" || status === "PAST_DUE" ? "warn" : "bad";
  return <Badge tone={tone}>{TENANT_STATUS_LABEL[status] ?? status}</Badge>;
}

/** Super Admin: retailer approval and lifecycle (FR-TEN-01, FR-TEN-03, UC-01). */
export default function Retailers({ view = "retailers" }: { view?: "retailers" | "subscriptions" }) {
  const [tab, setTab] = useState<string>(view === "retailers" ? "PENDING" : "");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const overview = usePlatformOverview();
  const list = useTenantList(tab, q.trim());
  const counts = overview.data?.tenantsByStatus ?? {};
  const total = Object.values(counts).reduce((a, b) => a + b, 0);

  return (
    <>
      <PageHeader eyebrow="Platform" title={view === "retailers" ? "Retailers" : "Subscriptions"} />
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 mb-6">
        {overview.isLoading ? Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-24" />) : overview.data && (
          <>
            <Kpi label="Awaiting approval" value={String(counts.PENDING ?? 0)} tone={(counts.PENDING ?? 0) > 0 ? "warn" : undefined} />
            <Kpi label="Live retailers" value={String((counts.ACTIVE ?? 0) + (counts.TRIAL ?? 0) + (counts.PAST_DUE ?? 0))} sub={`${counts.TRIAL ?? 0} on trial`} />
            <Kpi label="Active stores" value={String(overview.data.stores)} />
            <Kpi label="Staff logins" value={String(overview.data.staffUsers)} />
            <Kpi label="Contracted MRR" value={formatINR(overview.data.mrrPaise)} sub="excl. GST · active + past due" />
          </>
        )}
      </div>

      <Panel title={view === "retailers" ? "All retailers" : "Plans and limits"} action={
        <label className="relative">
          <Search size={15} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-400" aria-hidden="true" />
          <input className="input h-9 w-56 pl-8" placeholder="Name, GSTIN or city" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search retailers" />
        </label>
      }>
        <div className="flex gap-1 overflow-x-auto no-scrollbar px-4 pb-3" role="tablist" aria-label="Filter by status">
          {TABS.map((s) => (
            <button key={s || "all"} role="tab" aria-selected={tab === s} onClick={() => setTab(s)}
              className={`whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium ${tab === s ? "bg-brand-600 text-white" : "bg-ink-100 text-ink-700 hover:bg-ink-200"}`}>
              {s ? TENANT_STATUS_LABEL[s] : "All"} <span className="tabular opacity-75">{s ? counts[s] ?? 0 : total}</span>
            </button>
          ))}
        </div>
        <ErrorNote error={list.error} className="mx-4 mb-3" />
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-y border-ink-200 bg-ink-50 text-left text-xs text-ink-500">
              {view === "retailers" ? (
                <tr><th className="px-4 py-2 font-semibold">Business</th><th className="px-3 py-2 font-semibold">City</th><th className="px-3 py-2 font-semibold">Offering</th><th className="px-3 py-2 font-semibold text-right">Stores</th><th className="px-3 py-2 font-semibold">Status</th><th className="px-3 py-2 font-semibold">Registered</th><th className="px-4 py-2" /></tr>
              ) : (
                <tr><th className="px-4 py-2 font-semibold">Business</th><th className="px-3 py-2 font-semibold">Plan</th><th className="px-3 py-2 font-semibold">Hosting</th><th className="px-3 py-2 font-semibold text-right">Stores</th><th className="px-3 py-2 font-semibold text-right">Price / store</th><th className="px-3 py-2 font-semibold">Renews / trial ends</th><th className="px-4 py-2" /></tr>
              )}
            </thead>
            <tbody className="divide-y divide-ink-200">
              {list.isLoading && <tr><td colSpan={7} className="p-4"><Skeleton className="h-24" /></td></tr>}
              {list.data?.items.map((t) => view === "retailers" ? <RetailerRow key={t.id} t={t} onOpen={setOpen} /> : <SubscriptionRow key={t.id} t={t} onOpen={setOpen} />)}
            </tbody>
          </table>
          {list.data && list.data.items.length === 0 && <Empty icon={Building2} title="No retailers here">{tab === "PENDING" ? "Nothing waiting for approval." : "Try another filter or search."}</Empty>}
        </div>
      </Panel>
      <TenantDialog id={open} onClose={() => setOpen(null)} />
    </>
  );
}

function RetailerRow({ t, onOpen }: { t: TenantRow; onOpen: (id: string) => void }) {
  return (
    <tr className="hover:bg-ink-50">
      <td className="px-4 py-2.5"><div className="font-semibold">{t.legalName}</div><div className="font-mono text-xs text-ink-500">{t.gstin}</div></td>
      <td className="px-3 py-2.5">{t.city}</td>
      <td className="px-3 py-2.5">{OFFERING[t.offering]} · {TIER[t.hostingTier]}</td>
      <td className="px-3 py-2.5 text-right tabular">{t.stores}</td>
      <td className="px-3 py-2.5"><StatusBadge status={t.status} /></td>
      <td className="px-3 py-2.5 text-ink-500">{fmtDay(t.createdAt)}</td>
      <td className="px-4 py-2.5 text-right"><button className={t.status === "PENDING" ? "btn-primary h-8" : "btn-outline h-8"} onClick={() => onOpen(t.id)}>{t.status === "PENDING" ? "Review" : "Open"}</button></td>
    </tr>
  );
}

function SubscriptionRow({ t, onOpen }: { t: TenantRow; onOpen: (id: string) => void }) {
  const s = t.subscription;
  const date = s?.trialEndsAt ?? s?.currentPeriodEnd;
  return (
    <tr className="hover:bg-ink-50">
      <td className="px-4 py-2.5"><div className="font-semibold">{t.legalName}</div><StatusBadge status={t.status} /></td>
      <td className="px-3 py-2.5">{PLANS[s?.plan as PlanCode]?.label ?? s?.plan}<div className="text-xs text-ink-500">{s?.storeLimit} stores · {s?.userLimit} logins</div></td>
      <td className="px-3 py-2.5">{TIER[t.hostingTier]}</td>
      <td className="px-3 py-2.5 text-right tabular">{t.stores}</td>
      <td className="px-3 py-2.5 text-right tabular">{s?.pricePaise ? formatINR(s.pricePaise) : "—"}</td>
      <td className="px-3 py-2.5">{fmtDay(date)}{s?.trialEndsAt && <span className="text-xs text-ink-500"> · trial</span>}</td>
      <td className="px-4 py-2.5 text-right"><button className="btn-outline h-8" onClick={() => onOpen(t.id)}>Edit</button></td>
    </tr>
  );
}

const ACTIONS: Record<string, { action: string; label: string; icon: typeof CheckCircle2; reason?: boolean; danger?: boolean }[]> = {
  PENDING: [{ action: "approve", label: "Approve", icon: CheckCircle2 }, { action: "reject", label: "Reject", icon: XCircle, reason: true, danger: true }],
  TRIAL: [{ action: "suspend", label: "Suspend", icon: PauseCircle, reason: true, danger: true }],
  ACTIVE: [{ action: "mark_past_due", label: "Mark past due", icon: Clock }, { action: "suspend", label: "Suspend", icon: PauseCircle, reason: true, danger: true }],
  PAST_DUE: [{ action: "reactivate", label: "Payment received", icon: PlayCircle }, { action: "suspend", label: "Suspend", icon: PauseCircle, reason: true, danger: true }],
  SUSPENDED: [{ action: "reactivate", label: "Reactivate", icon: PlayCircle }],
  REJECTED: [{ action: "reactivate", label: "Reopen and activate", icon: PlayCircle }],
};

function TenantDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const detail = useTenantDetail(id);
  const status = useTenantStatus();
  const sub = useSubscriptionUpdate();
  const [reasonFor, setReasonFor] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [plan, setPlan] = useState<{ plan?: string; storeLimit?: string; userLimit?: string; price?: string; hostingTier?: string }>({});
  const t = detail.data;

  const close = () => { setReasonFor(null); setReason(""); setPlan({}); status.reset(); sub.reset(); onClose(); };
  const act = (action: string, withReason?: string) =>
    status.mutate({ id: id!, action, reason: withReason }, { onSuccess: () => { setReasonFor(null); setReason(""); } });

  const savePlan = () => {
    const body: Parameters<typeof sub.mutate>[0] = { id: id! };
    if (plan.plan) body.plan = plan.plan;
    if (plan.storeLimit) body.storeLimit = Number(plan.storeLimit);
    if (plan.userLimit) body.userLimit = Number(plan.userLimit);
    if (plan.price) body.pricePaise = Math.round(Number(plan.price) * 100);
    if (plan.hostingTier) body.hostingTier = plan.hostingTier;
    sub.mutate(body, { onSuccess: () => setPlan({}) });
  };

  return (
    <Dialog open={!!id} onClose={close} wide title={t?.legalName ?? "Retailer"}>
      {!t ? <Skeleton className="h-64" /> : (
        <div className="grid gap-5 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={t.status} />
            <span className="text-ink-500">{OFFERING[t.offering]} · {TIER[t.hostingTier]} hosting · registered {fmtDay(t.createdAt)}</span>
          </div>
          {t.statusReason && <p className="rounded-lg bg-ink-50 p-3"><span className="eyebrow block mb-1">Reason on record</span>{t.statusReason}</p>}

          <dl className="grid sm:grid-cols-2 gap-x-6 gap-y-2">
            <Item k="GSTIN" v={<span className="font-mono">{t.gstin}</span>} />
            <Item k="PAN" v={<span className="font-mono">{t.pan}</span>} />
            <Item k="Contact" v={t.contactName} />
            <Item k="Mobile" v={t.contactPhone} />
            <Item k="Email" v={t.contactEmail} />
            <Item k="Approved" v={fmtDay(t.approvedAt)} />
          </dl>

          {(ACTIONS[t.status] ?? []).length > 0 && (
            <section className="rounded-xl border border-ink-200 p-4">
              <h3 className="font-semibold mb-3">Account status</h3>
              {reasonFor ? (
                <div className="grid gap-3">
                  <Field label="Reason (the retailer will see this)" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus error={fieldErr(status.error, "reason")} />
                  <div className="flex gap-2">
                    <button className="btn bg-expired text-white hover:bg-expired/90" disabled={reason.trim().length < 3 || status.isPending} onClick={() => act(reasonFor, reason)}>
                      Confirm {reasonFor === "reject" ? "rejection" : "suspension"}
                    </button>
                    <button className="btn-ghost" onClick={() => setReasonFor(null)}>Cancel</button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {ACTIONS[t.status]!.map((a) => (
                    <button key={a.action} disabled={status.isPending} onClick={() => a.reason ? setReasonFor(a.action) : act(a.action)}
                      className={a.danger ? "btn-outline text-expired" : "btn-primary"}>
                      <a.icon size={16} /> {a.label}
                    </button>
                  ))}
                </div>
              )}
              {t.status === "PENDING" && !reasonFor && <p className="mt-2 text-xs text-ink-500">Approving a pilot starts a 90-day trial. Check the GSTIN on the GST portal first.</p>}
              <ErrorNote error={status.error && !fieldErr(status.error, "reason") ? status.error : null} className="mt-3" />
            </section>
          )}

          <section className="rounded-xl border border-ink-200 p-4">
            <h3 className="font-semibold mb-3">Subscription</h3>
            <div className="grid sm:grid-cols-3 gap-3">
              <SelectField label="Plan" value={plan.plan ?? t.subscription?.plan ?? ""} onChange={(e) => setPlan({ ...plan, plan: e.target.value })}>
                {Object.values(PLANS).map((p) => <option key={p.code} value={p.code}>{p.label}</option>)}
              </SelectField>
              <SelectField label="Hosting" value={plan.hostingTier ?? t.hostingTier} onChange={(e) => setPlan({ ...plan, hostingTier: e.target.value })}>
                {Object.entries(TIER).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </SelectField>
              <Field label="Price / store / month (₹)" inputMode="decimal" placeholder={String((t.subscription?.pricePaise ?? 0) / 100)} value={plan.price ?? ""} onChange={(e) => setPlan({ ...plan, price: e.target.value })} />
              <Field label="Store limit" inputMode="numeric" placeholder={String(t.subscription?.storeLimit)} value={plan.storeLimit ?? ""} onChange={(e) => setPlan({ ...plan, storeLimit: e.target.value })} error={fieldErr(sub.error, "storeLimit")} />
              <Field label="Staff login limit" inputMode="numeric" placeholder={String(t.subscription?.userLimit)} value={plan.userLimit ?? ""} onChange={(e) => setPlan({ ...plan, userLimit: e.target.value })} error={fieldErr(sub.error, "userLimit")} />
              <div className="text-xs text-ink-500 self-end pb-2">
                {t.subscription?.trialEndsAt ? <>Trial ends {fmtDay(t.subscription.trialEndsAt)}</> : t.subscription?.currentPeriodEnd ? <>Renews {fmtDay(t.subscription.currentPeriodEnd)}</> : null}
              </div>
            </div>
            <p className="mt-2 text-xs text-ink-500">Choosing a plan applies its standard limits and price; fields you fill in override them.</p>
            <ErrorNote error={sub.error} className="mt-3" />
            <div className="mt-3 flex items-center gap-3">
              <button className="btn-primary h-9" disabled={sub.isPending || Object.values(plan).every((v) => !v)} onClick={savePlan}>Save subscription</button>
              {sub.isSuccess && <span className="text-brand-700 text-sm">Saved</span>}
            </div>
          </section>

          <section>
            <h3 className="font-semibold mb-2">Stores ({t.stores.length})</h3>
            <ul className="divide-y divide-ink-200 rounded-xl border border-ink-200">
              {t.stores.map((s) => (
                <li key={s.id} className="flex justify-between gap-3 px-3 py-2">
                  <span><b className="font-mono text-xs mr-2">{s.code}</b>{s.name}, {s.city}</span>
                  {!s.isActive && <Badge>Closed</Badge>}
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h3 className="font-semibold mb-2">Staff ({new Set(t.roles.map((r) => r.user.id)).size})</h3>
            <ul className="divide-y divide-ink-200 rounded-xl border border-ink-200">
              {t.roles.map((r) => (
                <li key={r.id} className="flex flex-wrap justify-between gap-3 px-3 py-2">
                  <span>{r.user.name} <span className="text-ink-500">· {r.user.email ?? r.user.mobile}</span></span>
                  <span className="text-ink-500">{ROLE_LABELS[r.role as StaffRole]}{r.storeId ? ` · ${t.stores.find((s) => s.id === r.storeId)?.code ?? ""}` : ""} · last sign-in {r.user.lastLoginAt ? fmtDateTime(r.user.lastLoginAt) : "never"}</span>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h3 className="font-semibold mb-2">Recent activity</h3>
            {t.audit.length === 0 ? <p className="text-ink-500 flex items-center gap-2"><CircleSlash size={14} /> Nothing yet.</p> : (
              <ul className="grid gap-1.5 text-ink-700">
                {t.audit.map((a) => <li key={a.id}><span className="text-ink-500 tabular mr-2">{fmtDateTime(a.at)}</span><code className="text-xs">{a.action}</code></li>)}
              </ul>
            )}
          </section>
        </div>
      )}
    </Dialog>
  );
}

function Item({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="flex justify-between gap-3 border-b border-ink-100 py-1"><dt className="text-ink-500">{k}</dt><dd className="font-medium text-right">{v}</dd></div>;
}
