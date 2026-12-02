import { useState, type FormEvent } from "react";
import { Plus, Trash2, UserPlus, Users } from "lucide-react";
import {
  GRANTABLE_ROLES, GST_STATES, PLANS, ROLE_LABELS, STORE_SCOPED_ROLES, TENANT_STATUS_LABEL, formatINR,
  type PlanCode, type StaffRole,
} from "@smartexpiry/shared";
import { Badge, PageHeader, Panel, Skeleton } from "@/components/ui";
import { Dialog, Empty, ErrorNote, Field, Meter, SelectField, fieldErr, fmtDateTime, fmtDay } from "@/components/forms";
import { useAuth } from "@/auth/AuthContext";
import {
  useCreateStaff, useCreateStore, useRevokeRole, useStaff, useStores, useTenantProfile, useUpdateSettings, useUpdateStore,
} from "@/lib/queries";
import type { StaffRow, StoreRow } from "@/lib/api";

const stateName = (c: string) => GST_STATES.find(([k]) => k === c)?.[1] ?? c;

/* ================================================================ Stores & staff */

export function StoresAndStaff() {
  const { can, me } = useAuth();
  const stores = useStores();
  const staff = useStaff();
  const profile = useTenantProfile();
  const [addStore, setAddStore] = useState(false);
  const [editStore, setEditStore] = useState<StoreRow | null>(null);
  const [addStaff, setAddStaff] = useState(false);
  const revoke = useRevokeRole();
  const sub = profile.data?.subscription;
  const myRoles = me?.kind === "staff" ? me.roles.map((r) => r.role) : [];
  const grantable = [...new Set(myRoles.flatMap((r) => GRANTABLE_ROLES[r] ?? []))];

  return (
    <>
      <PageHeader eyebrow={profile.data?.legalName} title={can("stores.manage") ? "Stores & staff" : "Your store's staff"}>
        {can("stores.manage") && <button className="btn-outline" onClick={() => setAddStore(true)}><Plus size={16} /> Add store</button>}
        {grantable.length > 0 && <button className="btn-primary" onClick={() => setAddStaff(true)}><UserPlus size={16} /> Add staff</button>}
      </PageHeader>

      {sub && profile.data && (
        <div className="card grid sm:grid-cols-2 gap-6 p-4 mb-6">
          <Meter label="Active stores" used={profile.data.usage.stores} limit={sub.storeLimit} />
          <Meter label="Staff logins" used={profile.data.usage.users} limit={sub.userLimit} />
        </div>
      )}

      <div className="grid xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] gap-6 items-start">
        <Panel title={`Stores${stores.data ? ` (${stores.data.length})` : ""}`}>
          <ErrorNote error={stores.error} className="mx-4 mb-3" />
          {stores.isLoading && <Skeleton className="mx-4 mb-4 h-40" />}
          <ul className="divide-y divide-ink-200 border-t border-ink-200">
            {stores.data?.map((s) => (
              <li key={s.id} className="flex items-start gap-3 px-4 py-3">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-brand-50 font-mono text-xs font-bold text-brand-800">{s.code}</span>
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">{s.name} {!s.isActive && <Badge>Closed</Badge>}</div>
                  <div className="text-xs text-ink-500 truncate">{[s.address, s.city, s.pincode].filter(Boolean).join(", ")} · {stateName(s.stateCode)} ({s.stateCode})</div>
                  <div className="text-xs text-ink-500">{s.staff} staff role{s.staff === 1 ? "" : "s"}{s.gstin ? ` · GSTIN ${s.gstin}` : ""}</div>
                </div>
                {can("stores.manage") && <button className="btn-ghost h-8 px-2 text-sm" onClick={() => setEditStore(s)}>Edit</button>}
              </li>
            ))}
          </ul>
        </Panel>

        <Panel title={`Staff${staff.data ? ` (${staff.data.length})` : ""}`}>
          <ErrorNote error={staff.error ?? revoke.error} className="mx-4 mb-3" />
          {staff.isLoading && <Skeleton className="mx-4 mb-4 h-40" />}
          {staff.data?.length === 0 && <Empty icon={Users} title="No staff yet" />}
          <ul className="divide-y divide-ink-200 border-t border-ink-200">
            {staff.data?.map((u) => <StaffItem key={u.id} u={u} onRevoke={(roleId) => revoke.mutate({ userId: u.id, roleId })} busy={revoke.isPending} />)}
          </ul>
        </Panel>
      </div>

      <StoreDialog open={addStore || !!editStore} store={editStore} onClose={() => { setAddStore(false); setEditStore(null); }} />
      <StaffDialog open={addStaff} onClose={() => setAddStaff(false)} grantable={grantable} stores={stores.data?.filter((s) => s.isActive) ?? []} />
    </>
  );
}

function StaffItem({ u, onRevoke, busy }: { u: StaffRow; onRevoke: (roleId: string) => void; busy: boolean }) {
  const [confirm, setConfirm] = useState<string | null>(null);
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <span className="font-semibold">{u.name}</span>{u.isYou && <span className="ml-2 text-xs text-ink-500">(you)</span>}
          <div className="text-xs text-ink-500">{[u.email, u.mobile].filter(Boolean).join(" · ")}</div>
        </div>
        <div className="text-xs text-ink-500">Last sign-in {u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : "never"}</div>
      </div>
      <ul className="mt-2 flex flex-wrap gap-1.5">
        {u.roles.map((r) => (
          <li key={r.id} className="inline-flex items-center gap-1 rounded-full border border-ink-200 bg-ink-50 pl-2.5 pr-1 py-0.5 text-xs">
            <span className="font-semibold">{ROLE_LABELS[r.role]}</span>
            <span className="text-ink-500">{r.store ? `· ${r.store.name}` : "· all stores"}</span>
            {r.canRemove && (confirm === r.id ? (
              <button className="ml-1 rounded-full bg-expired px-2 py-0.5 text-white" disabled={busy} onClick={() => { onRevoke(r.id); setConfirm(null); }}>Remove?</button>
            ) : (
              <button className="ml-0.5 rounded-full p-1 text-ink-400 hover:bg-ink-200 hover:text-expired" aria-label={`Remove ${ROLE_LABELS[r.role]} role from ${u.name}`} onClick={() => setConfirm(r.id)}>
                <Trash2 size={12} />
              </button>
            ))}
          </li>
        ))}
      </ul>
    </li>
  );
}

function StoreDialog({ open, store, onClose }: { open: boolean; store: StoreRow | null; onClose: () => void }) {
  const create = useCreateStore();
  const update = useUpdateStore();
  const m = store ? update : create;
  const [f, setF] = useState<Record<string, string>>({});
  const v = (k: keyof StoreRow) => f[k] ?? (store?.[k] as string | null | undefined) ?? "";
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const close = () => { setF({}); create.reset(); update.reset(); onClose(); };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const clean = Object.fromEntries(Object.entries(f).filter(([, x]) => x !== ""));
    if (store) update.mutate({ id: store.id, ...clean }, { onSuccess: close });
    else create.mutate({ stateCode: "29", ...clean, code: (f.code ?? "").toUpperCase() }, { onSuccess: close });
  };

  return (
    <Dialog open={open} onClose={close} title={store ? `Edit ${store.name}` : "Add a store"}
      footer={<>
        {store && <button type="button" className="btn-ghost mr-auto text-expired" disabled={m.isPending}
          onClick={() => update.mutate({ id: store.id, isActive: !store.isActive }, { onSuccess: close })}>{store.isActive ? "Close store" : "Reopen store"}</button>}
        <button type="button" className="btn-ghost" onClick={close}>Cancel</button>
        <button form="store-form" className="btn-primary" disabled={m.isPending}>{store ? "Save" : "Add store"}</button>
      </>}>
      <form id="store-form" className="grid gap-4" onSubmit={submit}>
        <div className="grid grid-cols-[8rem_1fr] gap-3">
          <Field label="Code" value={store ? store.code : f.code ?? ""} onChange={set("code")} disabled={!!store} maxLength={6} placeholder="BTM"
            className="[&_input]:uppercase [&_input]:font-mono" error={fieldErr(m.error, "code")} hint={store ? "Fixed: used in invoice numbers" : "2–6 letters"} />
          <Field label="Store name" value={v("name")} onChange={set("name")} placeholder="BTM Layout" required error={fieldErr(m.error, "name")} />
        </div>
        <Field label="Address" value={v("address")} onChange={set("address")} error={fieldErr(m.error, "address")} />
        <div className="grid sm:grid-cols-3 gap-3">
          <Field label="City" value={v("city")} onChange={set("city")} required error={fieldErr(m.error, "city")} />
          {store ? <Field label="State" value={stateName(store.stateCode)} disabled hint="Fixed: drives GST" /> : (
            <SelectField label="State" value={f.stateCode ?? "29"} onChange={set("stateCode")}>{GST_STATES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</SelectField>
          )}
          <Field label="PIN code" value={v("pincode")} onChange={set("pincode")} inputMode="numeric" maxLength={6} error={fieldErr(m.error, "pincode")} />
        </div>
        <Field label="Store GSTIN (optional)" value={v("gstin")} onChange={set("gstin")} maxLength={15} className="[&_input]:uppercase [&_input]:font-mono"
          hint="Only if this store is registered separately, e.g. in another state." error={fieldErr(m.error, "gstin")} />
        <ErrorNote error={(m.error as { errors?: unknown[] } | null)?.errors?.length ? null : m.error} />
      </form>
    </Dialog>
  );
}

function StaffDialog({ open, onClose, grantable, stores }: { open: boolean; onClose: () => void; grantable: StaffRole[]; stores: StoreRow[] }) {
  const create = useCreateStaff();
  const [f, setF] = useState({ name: "", mobile: "", email: "", password: "", role: "", storeId: "" });
  const role = (f.role || grantable[0]) as StaffRole | undefined;
  const needsStore = role ? STORE_SCOPED_ROLES.includes(role) : false;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const close = () => { setF({ name: "", mobile: "", email: "", password: "", role: "", storeId: "" }); create.reset(); onClose(); };
  const err = (k: string) => fieldErr(create.error, k);

  return (
    <Dialog open={open} onClose={close} title="Add staff"
      footer={create.isSuccess ? <button className="btn-primary" onClick={close}>Done</button> : <>
        <button type="button" className="btn-ghost" onClick={close}>Cancel</button>
        <button form="staff-form" className="btn-primary" disabled={create.isPending}>Add</button>
      </>}>
      {create.isSuccess ? (
        <div className="text-sm">
          <p className="font-semibold">{create.data.user.name} has been added.</p>
          <p className="mt-1 text-ink-500">{create.data.existingAccount
            ? "They already had a SmartExpiry login, so they sign in with their existing password and can switch to your business from their profile menu."
            : "Share the temporary password with them in person. They can change it any time with Forgot password."}</p>
        </div>
      ) : (
        <form id="staff-form" className="grid gap-4" onSubmit={(e) => {
          e.preventDefault();
          create.mutate({
            name: f.name, mobile: f.mobile, email: f.email || undefined, password: f.password || undefined,
            role, storeId: needsStore ? f.storeId || stores[0]?.id : undefined,
          });
        }}>
          <Field label="Full name" value={f.name} onChange={set("name")} required error={err("name")} />
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Mobile" value={f.mobile} onChange={set("mobile")} inputMode="tel" required error={err("mobile")} />
            <Field label="Email (optional)" type="email" value={f.email} onChange={set("email")} error={err("email")} />
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <SelectField label="Role" value={role} onChange={set("role")}>
              {grantable.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
            </SelectField>
            {needsStore && (
              <SelectField label="Store" value={f.storeId || stores[0]?.id} onChange={set("storeId")} error={err("storeId")}>
                {stores.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}
              </SelectField>
            )}
          </div>
          <Field label="Temporary password" type="password" autoComplete="new-password" value={f.password} onChange={set("password")} error={err("password")}
            hint="12+ characters. Not needed if this person already has a SmartExpiry login (we match by mobile or email)." />
          <ErrorNote error={create.error && !(create.error as { errors?: unknown[] }).errors?.length ? create.error : null} />
        </form>
      )}
    </Dialog>
  );
}

/* ================================================================ Subscription */

export function SubscriptionPage() {
  const profile = useTenantProfile();
  const p = profile.data;
  const s = p?.subscription;
  const spec = s ? PLANS[s.plan as PlanCode] : undefined;
  return (
    <>
      <PageHeader eyebrow={p?.legalName} title="Subscription" />
      <ErrorNote error={profile.error} />
      {profile.isLoading && <Skeleton className="h-64" />}
      {p && s && (
        <div className="grid lg:grid-cols-2 gap-6 items-start">
          <Panel title="Your plan">
            <div className="px-4 pb-4 grid gap-4 text-sm">
              <div className="flex flex-wrap items-baseline gap-3">
                <span className="font-display text-3xl font-bold">{spec?.label ?? s.plan}</span>
                <Badge tone={p.status === "ACTIVE" ? "good" : p.status === "TRIAL" ? "info" : "warn"}>{TENANT_STATUS_LABEL[p.status]}</Badge>
              </div>
              <dl className="grid gap-1.5">
                <Row k="Price" v={s.pricePaise ? `${formatINR(s.pricePaise)} per store per month + GST` : s.plan === "PILOT" ? "Free during the pilot" : "By contract"} />
                <Row k="Hosting" v={p.hostingTier === "PILOT" ? "Pilot (best effort)" : p.hostingTier === "SHARED" ? "Shared, 99.5% target" : "Dedicated, 99.9% SLA"} />
                {s.trialEndsAt && <Row k="Trial ends" v={fmtDay(s.trialEndsAt)} />}
                {s.currentPeriodEnd && <Row k="Renews" v={fmtDay(s.currentPeriodEnd)} />}
                <Row k="Terminals" v={`${s.terminalLimit} included`} />
              </dl>
              {p.status === "PAST_DUE" && <p className="rounded-lg bg-soon-bg p-3 text-soon">Your last invoice is unpaid. Billing keeps working, but please pay to avoid suspension.</p>}
              <p className="text-ink-500">To change plans or add stores beyond your limit, write to billing@smartexpiry.in. Online payment arrives in a later release.</p>
            </div>
          </Panel>
          <Panel title="Usage">
            <div className="px-4 pb-4 grid gap-5">
              <Meter label="Active stores" used={p.usage.stores} limit={s.storeLimit} />
              <Meter label="Staff logins" used={p.usage.users} limit={s.userLimit} />
            </div>
          </Panel>
        </div>
      )}
    </>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return <div className="flex justify-between gap-4 border-b border-ink-100 py-1.5"><dt className="text-ink-500">{k}</dt><dd className="font-medium text-right">{v}</dd></div>;
}

/* ================================================================ Settings */

export function SettingsPage() {
  const profile = useTenantProfile();
  const save = useUpdateSettings();
  const [f, setF] = useState<Record<string, string>>({});
  const s = profile.data?.settings ?? {};
  const v = (k: keyof typeof s) => f[k] ?? String(s[k] ?? "");
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => { setF({ ...f, [k]: e.target.value }); save.reset(); };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, string | number> = {};
    for (const [k, x] of Object.entries(f)) body[k] = k === "offlineHours" || k === "reminderLeadDays" ? Number(x) : x;
    save.mutate(body, { onSuccess: () => setF({}) });
  };
  const err = (k: string) => fieldErr(save.error, k);

  return (
    <>
      <PageHeader eyebrow={profile.data?.legalName} title="Settings" />
      {profile.isLoading ? <Skeleton className="h-80" /> : (
        <form className="card max-w-2xl p-5 grid gap-5" onSubmit={submit}>
          <Field label="Invoice number format" value={v("invoiceFormat")} onChange={set("invoiceFormat")} className="[&_input]:font-mono" error={err("invoiceFormat")}
            hint={<>Placeholders: <code>{"{STORE}"}</code> store code, <code>{"{FY}"}</code> financial year, <code>{"{SEQ:6}"}</code> 6-digit running number. Example: KRM/25-26/000482.</>} />
          <div className="grid sm:grid-cols-2 gap-4">
            <SelectField label="Bill rounding" value={v("rounding")} onChange={set("rounding")}>
              <option value="NEAREST_RUPEE">Nearest rupee</option>
              <option value="NEAREST_50_PAISE">Nearest 50 paise</option>
              <option value="NONE">No rounding</option>
            </SelectField>
            <SelectField label="When a cashier picks a later batch (FEFO)" value={v("fefo")} onChange={set("fefo")}>
              <option value="OFF">Allow silently</option>
              <option value="WARN">Warn and log it</option>
              <option value="STRICT">Block; manager must approve</option>
            </SelectField>
            <Field label="Offline billing window (hours)" type="number" min={1} max={72} value={v("offlineHours")} onChange={set("offlineHours")} error={err("offlineHours")}
              hint="How long a POS terminal may bill without reaching the server." />
            <Field label="Customer reminder lead time (days)" type="number" min={0} max={14} value={v("reminderLeadDays") || "2"} onChange={set("reminderLeadDays")} error={err("reminderLeadDays")}
              hint="Default for customers who haven't chosen their own." />
          </div>
          <ErrorNote error={save.error && !(save.error as { errors?: unknown[] }).errors?.length ? save.error : null} />
          <div className="flex items-center gap-3">
            <button className="btn-primary" disabled={save.isPending || Object.keys(f).length === 0}>Save settings</button>
            {save.isSuccess && <span className="text-sm text-brand-700">Saved. The change is recorded in your audit log.</span>}
          </div>
        </form>
      )}
    </>
  );
}

