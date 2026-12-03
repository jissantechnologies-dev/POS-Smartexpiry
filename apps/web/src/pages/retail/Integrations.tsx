import { useState } from "react";
import { Link } from "react-router";
import {
  AlertTriangle, CheckCircle2, CircleSlash, Copy, KeyRound, Link2, PackageSearch, Pencil, Plug, Plus, RefreshCw, Send, ShieldCheck, Webhook,
} from "lucide-react";
import { IMPORT_STATUSES, IMPORT_STATUS_LABEL, fieldMappingProblem, formatINR, allowlistEntryProblem, type ImportStatus } from "@smartexpiry/shared";
import { Badge, PageHeader, Panel, Skeleton } from "@/components/ui";
import { Dialog, Empty, ErrorNote, Field, SelectField, fieldErr, fmtDateTime } from "@/components/forms";
import { useStores } from "@/lib/queries";
import { useCatalogue } from "@/lib/catalogue";
import {
  useConnections, useCreateConnection, useDeliveries, useImport, useImports, useMappings, usePing, useReplay, useReplayDelivery, useResolveMapping,
  useRotateKey, useUpdateConnection, type ConnectionRow, type Credentials, type MappingRow,
} from "@/lib/integrations";

type Tab = "connections" | "imports" | "mapping" | "webhooks";
const STATUS_TONE: Record<ImportStatus, "neutral" | "good" | "warn" | "bad" | "info"> = {
  RECEIVED: "info", PROCESSING: "info", NEEDS_MAPPING: "warn", RETRYING: "warn", COMPLETED: "good", DEAD: "bad",
};
const HEALTH: Record<ConnectionRow["health"], { tone: "good" | "warn" | "bad" | "neutral"; label: string }> = {
  ok: { tone: "good", label: "Healthy" }, attention: { tone: "warn", label: "Needs attention" }, failing: { tone: "bad", label: "Bills failing" }, off: { tone: "neutral", label: "Switched off" },
};
const apiBase = () => `${window.location.origin}/api/v1/integrations`;

/** The integration engine's monitor (FR-INT-01..06): connections, bills received, item mapping, webhooks. */
export default function Integrations() {
  const [tab, setTab] = useState<Tab>("connections");
  const conns = useConnections();
  const pending = conns.data?.reduce((a, c) => a + c.pendingMappings, 0) ?? 0;
  const dead = conns.data?.reduce((a, c) => a + c.backlog.dead, 0) ?? 0;
  const failingHooks = conns.data?.reduce((a, c) => a + c.failingWebhooks, 0) ?? 0;
  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: "connections", label: "Connections" }, { id: "imports", label: "Bills received", count: dead },
    { id: "mapping", label: "Item mapping", count: pending }, { id: "webhooks", label: "Webhooks", count: failingHooks },
  ];
  return (
    <>
      <PageHeader eyebrow="Business" title="POS integration" />
      <p className="-mt-4 mb-5 max-w-3xl text-sm text-ink-500">
        Your existing billing software sends each completed bill here. We match the items to your catalogue, take the stock and keep the batch
        and expiry, so expiry alerts and customer reminders work without changing tills.
      </p>
      <div className="mb-4 flex gap-1 overflow-x-auto border-b border-ink-200" role="tablist">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
            className={`-mb-px whitespace-nowrap border-b-2 px-4 py-2 text-sm font-semibold ${tab === t.id ? "border-brand-600 text-brand-800" : "border-transparent text-ink-500 hover:text-ink-900"}`}>
            {t.label}{!!t.count && <span className="ml-1.5 rounded-full bg-soon-bg px-1.5 text-xs text-soon">{t.count}</span>}
          </button>
        ))}
      </div>
      {tab === "connections" && <Connections onShow={setTab} />}
      {tab === "imports" && <Imports />}
      {tab === "mapping" && <Mapping />}
      {tab === "webhooks" && <Webhooks />}
    </>
  );
}

/* ================================================================ connections */

function Connections({ onShow }: { onShow: (t: Tab) => void }) {
  const conns = useConnections();
  const ping = usePing();
  const rotate = useRotateKey();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ConnectionRow | null>(null);
  const [confirmRotate, setConfirmRotate] = useState<ConnectionRow | null>(null);
  const [creds, setCreds] = useState<(Credentials & { name: string }) | null>(null);

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="grid h-fit gap-4">
        <div className="flex justify-end"><button className="btn-primary" onClick={() => setCreating(true)}><Plus size={16} /> Connect a POS</button></div>
        <ErrorNote error={conns.error ?? ping.error} />
        {conns.isLoading && <Skeleton className="h-40" />}
        {conns.data?.length === 0 && <div className="card"><Empty icon={Plug} title="No POS connected yet">Connect your billing software to start sending bills. You'll get an API key and a signing secret for your POS vendor.</Empty></div>}
        {conns.data?.map((c) => {
          const h = HEALTH[c.health];
          return (
            <div key={c.id} className={`card p-5 ${c.isActive ? "" : "opacity-70"}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-lg font-bold"><Plug size={18} className="text-brand-600" /> {c.name}</h2>
                  <p className="mt-0.5 text-xs text-ink-500">
                    Key <span className="font-mono">{c.keyPrefix}…</span>{c.rotatedAt ? `, issued ${fmtDateTime(c.rotatedAt)}` : ""}
                    {c.defaultStore ? ` · default store ${c.defaultStore.code}` : ""}
                    {c.lastReceivedAt ? ` · last bill ${fmtDateTime(c.lastReceivedAt)}` : " · no bills yet"}
                  </p>
                </div>
                <Badge tone={h.tone}>{h.label}</Badge>
              </div>
              {c.needsKey && (
                <p className="mt-3 flex items-center gap-2 rounded-lg bg-soon-bg px-3 py-2 text-sm text-soon">
                  <KeyRound size={15} /> This connection has no key yet. Issue one to start sending bills.
                  <button className="ml-auto font-semibold underline" onClick={() => setConfirmRotate(c)}>Issue key</button>
                </p>
              )}
              <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                <Stat label="Bills, last 24 h" value={String(c.last24h.received)} sub={`${c.last24h.completed} imported`} />
                <Stat label="Avg. processing" value={c.avgLatencyMs == null ? "—" : c.avgLatencyMs < 1000 ? `${Math.round(c.avgLatencyMs)} ms` : `${(c.avgLatencyMs / 1000).toFixed(1)} s`} />
                <Stat label="Waiting on mapping" value={String(c.backlog.needsMapping)} sub={c.pendingMappings ? `${c.pendingMappings} unknown items` : undefined} tone={c.backlog.needsMapping ? "warn" : undefined} onClick={c.backlog.needsMapping ? () => onShow("mapping") : undefined} />
                <Stat label="Failed / retrying" value={`${c.backlog.dead} / ${c.backlog.retrying}`} tone={c.backlog.dead ? "bad" : undefined} onClick={c.backlog.dead || c.backlog.retrying ? () => onShow("imports") : undefined} />
              </dl>
              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-ink-200 pt-3 text-sm">
                <span className="mr-auto flex items-center gap-1.5 text-ink-500"><Webhook size={15} />{c.webhookUrl ? <span className="max-w-[18rem] truncate font-mono text-xs">{c.webhookUrl}</span> : "No webhook"}{c.failingWebhooks > 0 && <Badge tone="bad">{c.failingWebhooks} failing</Badge>}</span>
                <button className="btn-ghost h-9" onClick={() => setEditing(c)}><Pencil size={15} /> Settings</button>
                <button className="btn-ghost h-9" disabled={!c.webhookUrl || c.needsKey || ping.isPending} onClick={() => ping.mutate(c.id, { onSuccess: () => onShow("webhooks") })}><Send size={15} /> Test webhook</button>
                {!c.needsKey && <button className="btn-ghost h-9" onClick={() => setConfirmRotate(c)}><RefreshCw size={15} /> Rotate key</button>}
              </div>
            </div>
          );
        })}
      </div>
      <HowToConnect />

      {creating && <ConnectionDialog onClose={() => setCreating(false)} onCreated={(c) => { setCreating(false); setCreds(c); }} />}
      {editing && <ConnectionDialog connection={editing} onClose={() => setEditing(null)} />}
      {confirmRotate && (
        <Dialog open onClose={() => setConfirmRotate(null)} title={confirmRotate.needsKey ? "Issue an API key" : "Rotate the API key?"} footer={<>
          <button className="btn-ghost" onClick={() => setConfirmRotate(null)}>Cancel</button>
          <button className="btn-primary" disabled={rotate.isPending} onClick={() => rotate.mutate(confirmRotate.id, { onSuccess: (r) => { setCreds({ ...r, name: confirmRotate.name }); setConfirmRotate(null); } })}>
            {confirmRotate.needsKey ? "Issue key" : "Rotate now"}
          </button>
        </>}>
          <p className="text-sm">{confirmRotate.needsKey
            ? "You'll see a new API key and signing secret once. Give them to your POS vendor."
            : "The current key and secret stop working immediately. Bills your POS sends with them will be refused until it has the new ones."}</p>
          <ErrorNote error={rotate.error} className="mt-3" />
        </Dialog>
      )}
      {creds && <CredentialsDialog creds={creds} onClose={() => setCreds(null)} />}
    </div>
  );
}

function Stat({ label, value, sub, tone, onClick }: { label: string; value: string; sub?: string; tone?: "warn" | "bad"; onClick?: () => void }) {
  const body = (
    <>
      <dt className="text-xs text-ink-500">{label}</dt>
      <dd className={`text-xl font-bold tabular ${tone === "bad" ? "text-expired" : tone === "warn" ? "text-soon" : ""}`}>{value}</dd>
      {sub && <dd className="text-xs text-ink-500">{sub}</dd>}
    </>
  );
  return onClick ? <button className="rounded-lg text-left hover:bg-ink-50" onClick={onClick}>{body}</button> : <div>{body}</div>;
}

function Copyable({ label, value, secret }: { label: string; value: string; secret?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <div className="label">{label}</div>
      <div className="flex items-center gap-2">
        <code className={`min-w-0 flex-1 break-all rounded-lg border border-ink-200 bg-ink-50 px-3 py-2 font-mono text-xs ${secret ? "text-expired" : ""}`}>{value}</code>
        <button className="btn-outline h-9 shrink-0" onClick={() => { void navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
          {copied ? <CheckCircle2 size={15} /> : <Copy size={15} />} {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

function CredentialsDialog({ creds, onClose }: { creds: Credentials & { name: string }; onClose: () => void }) {
  const [saved, setSaved] = useState(false);
  return (
    <Dialog open onClose={() => saved && onClose()} wide title={`Credentials for ${creds.name}`} footer={
      <button className="btn-primary" disabled={!saved} onClick={onClose}>Done</button>
    }>
      <p className="mb-4 flex items-start gap-2 rounded-lg bg-soon-bg px-3 py-2 text-sm text-soon">
        <AlertTriangle size={16} className="mt-0.5 shrink-0" /> This is the only time the key and secret are shown. Store them in your POS vendor's
        configuration or a password manager. If they're lost, rotate the key.
      </p>
      <div className="grid gap-3">
        <Copyable label="Endpoint" value={`${apiBase()}/transactions`} />
        <Copyable label="API key (X-SE-Key)" value={creds.apiKey} secret />
        <Copyable label="Signing secret" value={creds.secret} secret />
      </div>
      <label className="mt-4 flex items-center gap-2 text-sm"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I've stored the key and secret safely</label>
    </Dialog>
  );
}

function ConnectionDialog({ connection, onClose, onCreated }: { connection?: ConnectionRow; onClose: () => void; onCreated?: (c: Credentials & { name: string }) => void }) {
  const stores = useStores();
  const create = useCreateConnection();
  const update = useUpdateConnection();
  const m = connection ? update : create;
  const [name, setName] = useState(connection?.name ?? "");
  const [storeId, setStoreId] = useState(connection?.defaultStore?.id ?? "");
  const [webhookUrl, setWebhookUrl] = useState(connection?.webhookUrl ?? "");
  const [allow, setAllow] = useState((connection?.ipAllowlist ?? []).join("\n"));
  const [mapping, setMapping] = useState(connection && Object.keys(connection.fieldMapping).length ? JSON.stringify(connection.fieldMapping, null, 2) : "");
  const [active, setActive] = useState(connection?.isActive ?? true);

  const allowList = allow.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  const allowProblem = allowList.map(allowlistEntryProblem).find(Boolean) ?? null;
  let mapObj: Record<string, string> = {};
  let mapProblem: string | null = null;
  if (mapping.trim()) {
    try { mapObj = JSON.parse(mapping); mapProblem = fieldMappingProblem(mapObj); } catch { mapProblem = "That isn't valid JSON."; }
  }
  const ok = name.trim().length >= 2 && !allowProblem && !mapProblem;
  const save = () => {
    const body = { name: name.trim(), defaultStoreId: storeId || (connection ? null : undefined), webhookUrl: webhookUrl.trim() || (connection ? null : undefined), ipAllowlist: allowList, fieldMapping: mapObj };
    if (connection) update.mutate({ id: connection.id, ...body, isActive: active }, { onSuccess: onClose });
    else create.mutate(body, { onSuccess: (r) => onCreated?.({ apiKey: r.apiKey, secret: r.secret, name: r.connection.name }) });
  };

  return (
    <Dialog open onClose={onClose} wide title={connection ? `Settings · ${connection.name}` : "Connect a POS"} footer={<>
      <button className="btn-ghost" onClick={onClose}>Cancel</button>
      <button className="btn-primary" disabled={!ok || m.isPending} onClick={save}>{connection ? "Save" : "Create and show key"}</button>
    </>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" autoFocus placeholder="GoFrugal – RS Puram" value={name} onChange={(e) => setName(e.target.value)} error={fieldErr(m.error, "name")} />
        <SelectField label="Store for bills without a store code" value={storeId} onChange={(e) => setStoreId(e.target.value)} error={fieldErr(m.error, "defaultStoreId")}>
          <option value="">None: every bill sends storeCode</option>
          {stores.data?.filter((s) => s.isActive).map((s) => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
        </SelectField>
        <Field label="Webhook URL (optional)" className="sm:col-span-2" placeholder="https://your-pos.example.in/smartexpiry" value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)}
          error={fieldErr(m.error, "webhookUrl")} hint="We POST import.completed, import.failed and batch.expiry_corrected here, signed with the same secret." />
        <div>
          <label className="label" htmlFor="allow">IP allowlist (optional)</label>
          <textarea id="allow" rows={4} className={`input font-mono text-xs ${allowProblem ? "border-expired" : ""}`} placeholder={"203.0.113.10\n198.51.100.0/24"} value={allow} onChange={(e) => setAllow(e.target.value)} />
          <p className={`mt-1 text-xs ${allowProblem ? "text-expired" : "text-ink-500"}`}>{allowProblem ?? "One address or CIDR block per line. Empty allows any address (the signature is still required)."}</p>
        </div>
        <div>
          <label className="label" htmlFor="map">Field mapping (optional)</label>
          <textarea id="map" rows={4} className={`input font-mono text-xs ${mapProblem ? "border-expired" : ""}`} placeholder={'{ "externalTxnId": "billNo",\n  "lines": "items" }'} value={mapping} onChange={(e) => setMapping(e.target.value)} />
          <p className={`mt-1 text-xs ${mapProblem ? "text-expired" : "text-ink-500"}`}>{mapProblem ?? "Our field name → yours, so the POS can send its own names. Line fields: \"lines.qty\"."}</p>
        </div>
        {connection && <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Accept bills from this connection</label>}
      </div>
      <ErrorNote error={m.error} className="mt-3" />
    </Dialog>
  );
}

function HowToConnect() {
  return (
    <Panel title="How your POS connects" className="h-fit">
      <div className="grid gap-3 px-4 pb-4 text-sm text-ink-700">
        <p className="flex gap-2"><ShieldCheck size={16} className="mt-0.5 shrink-0 text-brand-600" /> Every request is signed: <span>HMAC-SHA256 of <code className="font-mono text-xs">timestamp.body</code> with the secret, sent with the key and the time.</span></p>
        <pre className="overflow-x-auto rounded-lg bg-ink-900 p-3 font-mono text-[11px] leading-relaxed text-ink-100">{`POST ${apiBase()}/transactions
X-SE-Key: sk_live_…
X-SE-Timestamp: 1796112000
X-SE-Signature: sha256=<hex>
Idempotency-Key: <your bill id>

{ "externalTxnId": "RSP/26-27/000482",
  "storeCode": "RSP",
  "billedAt": "2026-12-01T18:42:10+05:30",
  "lines": [{ "gtin": "8901262150040",
    "qty": 2, "unitPrice": 28,
    "batch": "TZ2611B",
    "expiry": "2026-12-04" }],
  "totals": { "gross": 56 } }`}</pre>
        <ul className="list-disc space-y-1 pl-5 text-xs text-ink-500">
          <li><b>202</b>: received; processed in a few seconds. <b>200</b>: a repeat; you get the first result back.</li>
          <li>Send the same Idempotency-Key when you retry. Bills are never imported twice.</li>
          <li>Unknown items wait in Item mapping; map them once and every later bill goes through.</li>
          <li>The full guide, a sample connector and a webhook receiver are in the integration kit (<span className="font-mono">docs/integration-guide.md</span>). API reference: <a className="text-brand-700 underline" href="/docs" target="_blank" rel="noreferrer">/docs</a>.</li>
        </ul>
      </div>
    </Panel>
  );
}

/* ================================================================ bills received */

function Imports() {
  const conns = useConnections();
  const [connectionId, setConnectionId] = useState("");
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const imports = useImports({ connectionId: connectionId || undefined, status: status || undefined, q: q.trim() || undefined });
  const replay = useReplay();
  const deadCount = imports.data?.filter((r) => r.status === "DEAD").length ?? 0;
  return (
    <Panel title="Bills received" action={
      <div className="flex flex-wrap gap-2">
        <input className="input h-9 w-44" placeholder="Bill id" aria-label="Search by bill id" value={q} onChange={(e) => setQ(e.target.value)} />
        {(conns.data?.length ?? 0) > 1 && (
          <select className="input h-9 w-auto" aria-label="Connection" value={connectionId} onChange={(e) => setConnectionId(e.target.value)}>
            <option value="">All connections</option>
            {conns.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
        <select className="input h-9 w-auto" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Any status</option>
          {IMPORT_STATUSES.filter((s) => s !== "PROCESSING").map((s) => <option key={s} value={s}>{IMPORT_STATUS_LABEL[s]}</option>)}
        </select>
        <button className="btn-outline h-9" disabled={!deadCount || replay.isPending} onClick={() => replay.mutate({ connectionId: connectionId || undefined })}><RefreshCw size={15} /> Retry failed</button>
      </div>
    }>
      {replay.data && <p className="mx-4 mb-3 text-sm text-brand-700" role="status">{replay.data.queued} bill{replay.data.queued === 1 ? "" : "s"} queued again.</p>}
      <ErrorNote error={imports.error ?? replay.error} className="mx-4 mb-3" />
      {imports.isLoading && <Skeleton className="mx-4 mb-4 h-48" />}
      {imports.data?.length === 0 && <Empty icon={Link2} title="No bills match">Bills appear here the moment your POS sends them.</Empty>}
      {!!imports.data?.length && (
        <div className="overflow-x-auto border-t border-ink-200">
          <table className="w-full text-sm">
            <thead className="bg-ink-50 text-left text-xs text-ink-500"><tr><th className="px-4 py-2">Bill</th><th className="px-4 py-2">Received</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">Detail</th><th className="px-4 py-2 text-right">Total</th></tr></thead>
            <tbody className="divide-y divide-ink-200">
              {imports.data.map((r) => (
                <tr key={r.id} className="cursor-pointer align-top hover:bg-ink-50" onClick={() => setOpen(r.id)}>
                  <td className="px-4 py-2.5"><span className="font-mono font-semibold">{r.externalTxnId}</span><span className="block text-xs text-ink-500">{r.connection.name} · {r.lines} item{r.lines === 1 ? "" : "s"}</span></td>
                  <td className="whitespace-nowrap px-4 py-2.5">{fmtDateTime(r.receivedAt)}</td>
                  <td className="px-4 py-2.5"><Badge tone={STATUS_TONE[r.status]}>{IMPORT_STATUS_LABEL[r.status]}</Badge>{r.attempts > 1 && <span className="ml-1 text-xs text-ink-500">×{r.attempts}</span>}</td>
                  <td className="max-w-md px-4 py-2.5 text-xs text-ink-700">{r.error ?? (r.processedAt ? `Imported in ${Math.max(0, (new Date(r.processedAt).getTime() - new Date(r.receivedAt).getTime()) / 1000).toFixed(1)} s` : r.nextAttemptAt ? `Next try ${fmtDateTime(r.nextAttemptAt)}` : "")}</td>
                  <td className="px-4 py-2.5 text-right font-semibold tabular">{r.totalPaise != null ? formatINR(r.totalPaise) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <ImportDetailDialog id={open} onClose={() => setOpen(null)} />}
    </Panel>
  );
}

function ImportDetailDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const d = useImport(id);
  const replay = useReplay();
  const r = d.data;
  return (
    <Dialog open onClose={onClose} wide title={r ? `Bill ${r.externalTxnId}` : "Bill"} footer={<>
      {r && ["DEAD", "RETRYING", "NEEDS_MAPPING"].includes(r.status) && <button className="btn-outline mr-auto" disabled={replay.isPending} onClick={() => replay.mutate({ ids: [r.id] })}><RefreshCw size={15} /> Try again now</button>}
      <button className="btn-primary" onClick={onClose}>Close</button>
    </>}>
      <ErrorNote error={d.error ?? replay.error} />
      {r && (
        <div className="grid gap-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={STATUS_TONE[r.status]}>{IMPORT_STATUS_LABEL[r.status]}</Badge>
            <span className="text-ink-500">{r.connection.name} · received {fmtDateTime(r.receivedAt)} · {r.attempts} attempt{r.attempts === 1 ? "" : "s"} · key <span className="font-mono">{r.idempotencyKey}</span></span>
          </div>
          {r.error && <p className="rounded-lg bg-expired-bg px-3 py-2 text-expired">{r.error}</p>}
          {r.status === "NEEDS_MAPPING" && <p className="text-ink-700">Map the unknown items in <b>Item mapping</b>; this bill is retried automatically.</p>}
          {r.result && (
            <div className="rounded-lg border border-ink-200 p-3">
              <div className="flex justify-between"><span>Invoice <b className="font-mono">{r.result.invoiceNo}</b></span><b className="tabular">{formatINR(r.result.totalPaise)}</b></div>
              {r.result.issues.map((i) => <p key={i.code} className="mt-1 text-soon">{i.message}</p>)}
              {r.result.warnings.map((w) => <p key={w} className="mt-1 text-ink-500">{w}</p>)}
              <Link to="/retail/invoices" className="mt-2 inline-block text-brand-700 underline">Find it in Invoices</Link>
            </div>
          )}
          {r.deliveries.length > 0 && (
            <div>
              <h3 className="font-semibold">Webhooks sent</h3>
              <ul className="mt-1 text-xs">{r.deliveries.map((x) => <li key={x.id}>{x.event} · {x.status.toLowerCase()} · {x.attempts} attempt{x.attempts === 1 ? "" : "s"}{x.error ? ` · ${x.error}` : ""}</li>)}</ul>
            </div>
          )}
          <details>
            <summary className="cursor-pointer font-semibold">Bill as received</summary>
            <pre className="mt-2 max-h-72 overflow-auto rounded-lg bg-ink-50 p-3 font-mono text-[11px]">{JSON.stringify(r.payload, null, 2)}</pre>
          </details>
        </div>
      )}
    </Dialog>
  );
}

/* ================================================================ item mapping */

function Mapping() {
  const [status, setStatus] = useState("PENDING");
  const maps = useMappings(status || undefined);
  const [picking, setPicking] = useState<MappingRow | null>(null);
  const resolve = useResolveMapping();
  return (
    <Panel title="Items your POS sent that we couldn't match" action={
      <select className="input h-9 w-auto" aria-label="Show" value={status} onChange={(e) => setStatus(e.target.value)}>
        <option value="PENDING">To map</option><option value="MAPPED">Mapped</option><option value="IGNORED">Ignored</option><option value="">All</option>
      </select>
    }>
      <p className="mx-4 mb-3 text-sm text-ink-500">We match by barcode first, then by SKU, PLU or the item codes saved on a product. Anything else waits here. Map it once and every bill with that item goes through, including the ones waiting now.</p>
      {resolve.data && <p className="mx-4 mb-3 text-sm text-brand-700" role="status">Saved. {resolve.data.retried} waiting bill{resolve.data.retried === 1 ? "" : "s"} sent through again.</p>}
      <ErrorNote error={maps.error ?? resolve.error} className="mx-4 mb-3" />
      {maps.data?.length === 0 && <Empty icon={CheckCircle2} title={status === "PENDING" ? "Every item is matched" : "Nothing here"}>{status === "PENDING" ? "New unknown items appear here as bills arrive." : ""}</Empty>}
      {!!maps.data?.length && (
        <ul className="divide-y divide-ink-200 border-t border-ink-200">
          {maps.data.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <PackageSearch size={18} className="shrink-0 text-ink-400" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="font-medium">{m.sampleName ?? m.externalKey}</div>
                <div className="text-xs text-ink-500"><span className="font-mono">{m.externalKey}</span> · {m.connection.name} · seen {m.seenCount}× · last {fmtDateTime(m.lastSeenAt)}{m.status === "PENDING" && m.billsWaiting ? ` · ${m.billsWaiting} bill${m.billsWaiting === 1 ? "" : "s"} waiting` : ""}</div>
                {m.status === "MAPPED" && <div className="text-xs text-brand-700">→ {m.product?.name}</div>}
                {m.status === "IGNORED" && <div className="text-xs text-ink-500">Ignored: left out of stock and tax totals</div>}
              </div>
              <button className="btn-outline h-9" onClick={() => setPicking(m)}>{m.status === "PENDING" ? "Map to product" : "Change"}</button>
              {m.status !== "IGNORED" && <button className="btn-ghost h-9" disabled={resolve.isPending} onClick={() => resolve.mutate({ id: m.id, ignore: true })}><CircleSlash size={15} /> Ignore</button>}
            </li>
          ))}
        </ul>
      )}
      {picking && <PickProduct mapping={picking} onClose={() => setPicking(null)} onPick={(tenantProductId) => resolve.mutate({ id: picking.id, tenantProductId }, { onSuccess: () => setPicking(null) })} />}
    </Panel>
  );
}

function PickProduct({ mapping, onClose, onPick }: { mapping: MappingRow; onClose: () => void; onPick: (id: string) => void }) {
  const [q, setQ] = useState((mapping.sampleName ?? "").split(" ").slice(0, 2).join(" "));
  const list = useCatalogue(q.trim());
  return (
    <Dialog open onClose={onClose} title={`Which product is "${mapping.sampleName ?? mapping.externalKey}"?`}>
      <Field label="Search your catalogue" autoFocus value={q} onChange={(e) => setQ(e.target.value)} />
      <p className="mt-2 text-xs text-ink-500">Not in your catalogue yet? Add it in <Link to="/retail/products" className="text-brand-700 underline">Products</Link>, then come back.</p>
      <ul className="mt-3 max-h-80 divide-y divide-ink-200 overflow-auto rounded-lg border border-ink-200">
        {list.data?.slice(0, 30).map((c) => (
          <li key={c.id}>
            <button className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-brand-50" onClick={() => onPick(c.id)}>
              <span>{c.product.name}<span className="block font-mono text-xs text-ink-500">{c.product.gtin ?? c.sku}</span></span>
              <span className="tabular">{formatINR(c.sellPaise)}</span>
            </button>
          </li>
        ))}
        {list.data?.length === 0 && <li className="px-3 py-2 text-sm text-ink-500">No products match.</li>}
      </ul>
    </Dialog>
  );
}

/* ================================================================ webhooks */

function Webhooks() {
  const [status, setStatus] = useState("");
  const rows = useDeliveries({ status: status || undefined });
  const replay = useReplayDelivery();
  return (
    <Panel title="Webhooks sent to your POS" action={
      <select className="input h-9 w-auto" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
        <option value="">Any status</option><option value="DELIVERED">Delivered</option><option value="RETRYING">Retrying</option><option value="DEAD">Failed</option><option value="PENDING">Waiting</option>
      </select>
    }>
      <p className="mx-4 mb-3 text-sm text-ink-500">Each one is signed like your POS's requests. If your server doesn't answer with a 2xx, we retry 8 times over about a day.</p>
      <ErrorNote error={rows.error ?? replay.error} className="mx-4 mb-3" />
      {rows.data?.length === 0 && <Empty icon={Webhook} title="No webhooks yet">Add a webhook URL to a connection to hear when bills are imported or fail.</Empty>}
      {!!rows.data?.length && (
        <div className="overflow-x-auto border-t border-ink-200">
          <table className="w-full text-sm">
            <thead className="bg-ink-50 text-left text-xs text-ink-500"><tr><th className="px-4 py-2">Event</th><th className="px-4 py-2">Created</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">Last response</th><th /></tr></thead>
            <tbody className="divide-y divide-ink-200">
              {rows.data.map((d) => (
                <tr key={d.id} className="align-top">
                  <td className="px-4 py-2.5"><span className="font-mono">{d.event}</span><span className="block text-xs text-ink-500">{d.connection?.name}</span></td>
                  <td className="whitespace-nowrap px-4 py-2.5">{fmtDateTime(d.createdAt)}</td>
                  <td className="px-4 py-2.5"><Badge tone={d.status === "DELIVERED" ? "good" : d.status === "DEAD" ? "bad" : d.status === "RETRYING" ? "warn" : "info"}>{d.status.toLowerCase()}</Badge><span className="ml-1 text-xs text-ink-500">{d.attempts} attempt{d.attempts === 1 ? "" : "s"}</span></td>
                  <td className="max-w-sm px-4 py-2.5 text-xs">{d.lastStatusCode ? `HTTP ${d.lastStatusCode}` : ""}{d.error ? ` ${d.error}` : ""}{d.status === "RETRYING" && d.nextAttemptAt ? ` · next ${fmtDateTime(d.nextAttemptAt)}` : ""}</td>
                  <td className="px-4 py-2.5 text-right"><button className="btn-ghost h-8" disabled={replay.isPending} onClick={() => replay.mutate(d.id)}><RefreshCw size={14} /> Send again</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
