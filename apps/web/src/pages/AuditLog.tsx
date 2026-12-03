import { Fragment, useState } from "react";
import { ChevronDown, ChevronRight, Download, ScrollText, Search } from "lucide-react";
import { Badge, PageHeader, Panel, Skeleton } from "@/components/ui";
import { Empty, ErrorNote, fmtDateTime } from "@/components/forms";
import { todayIst } from "@/components/ReportView";
import { useTenantList } from "@/lib/queries";
import { downloadAudit, useAudit, type AuditFilters, type AuditRow } from "@/lib/reports";

/**
 * Audit log viewer (Phase 10). `platform` is the Super Admin view across every business; otherwise
 * the API limits rows to the signed-in business (row-level security).
 */
export default function AuditLog({ platform }: { platform: boolean }) {
  const [text, setText] = useState("");
  const [f, setF] = useState<AuditFilters>({});
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [dlErr, setDlErr] = useState<unknown>(null);
  const tenants = useTenantList("", "", platform);
  const q = useAudit(platform, f);
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  const actions = q.data?.pages[0]?.actions ?? [];
  const set = (patch: Partial<AuditFilters>) => { setOpen(null); setF((o) => ({ ...o, ...patch })); };
  // Prefix groups (batch., sale., tenant.) from the actions seen, for a shorter menu.
  const groups = [...new Set(actions.map((a) => a.action.split(".")[0]!))];

  return (
    <>
      <PageHeader eyebrow={platform ? "Platform" : "Business"} title="Audit log">
        <button className="btn-outline" disabled={busy || rows.length === 0}
          onClick={async () => { setBusy(true); setDlErr(null); try { await downloadAudit(platform, f); } catch (e) { setDlErr(e); } finally { setBusy(false); } }}>
          <Download size={15} /> {busy ? "Preparing…" : "CSV"}
        </button>
      </PageHeader>
      <p className="mb-5 max-w-3xl text-sm text-ink-500">
        {platform
          ? "Every change recorded across the platform: who did it, when, and what it looked like before and after. Rows can't be edited or deleted."
          : "Every change recorded for your business: who did it, when, and what it looked like before and after. Rows can't be edited or deleted."}
      </p>

      <form className="mb-4 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); set({ q: text.trim() || undefined }); }}>
        <label className="relative">
          <Search size={15} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-400" />
          <input className="input h-9 pl-8 w-56" placeholder="Action, entity or id" aria-label="Search" value={text} onChange={(e) => setText(e.target.value)}
            onBlur={() => (text.trim() || undefined) !== f.q && set({ q: text.trim() || undefined })} />
        </label>
        <select className="input h-9 w-auto" aria-label="Action" value={f.action ?? ""} onChange={(e) => set({ action: e.target.value || undefined })}>
          <option value="">All actions</option>
          {groups.map((g) => (
            <optgroup key={g} label={g}>
              <option value={`${g}.`}>All {g} actions</option>
              {actions.filter((a) => a.action.startsWith(`${g}.`) || a.action === g).map((a) => <option key={a.action} value={a.action}>{a.action} ({a.count.toLocaleString("en-IN")})</option>)}
            </optgroup>
          ))}
        </select>
        {platform && (
          <select className="input h-9 w-auto max-w-64" aria-label="Business" value={f.scope ?? f.tenantId ?? ""}
            onChange={(e) => set(e.target.value === "platform" ? { scope: "platform", tenantId: undefined } : { scope: undefined, tenantId: e.target.value || undefined })}>
            <option value="">All businesses</option>
            <option value="platform">Platform only (no business)</option>
            {tenants.data?.items.map((t) => <option key={t.id} value={t.id}>{t.legalName}</option>)}
          </select>
        )}
        <input type="date" className="input h-9 w-auto" aria-label="From" value={f.from ?? ""} max={f.to ?? todayIst()} onChange={(e) => set({ from: e.target.value || undefined })} />
        <span className="text-ink-500 text-sm">to</span>
        <input type="date" className="input h-9 w-auto" aria-label="To" value={f.to ?? ""} min={f.from} max={todayIst()} onChange={(e) => set({ to: e.target.value || undefined })} />
        {Object.values(f).some(Boolean) && <button type="button" className="text-sm font-semibold text-brand-700 hover:underline" onClick={() => { setText(""); setF({}); }}>Clear</button>}
      </form>
      {!!dlErr && <ErrorNote error={dlErr} className="mb-4" />}

      {q.error ? <ErrorNote error={q.error} /> : q.isLoading ? <Skeleton className="h-96" /> : rows.length === 0 ? (
        <Empty icon={ScrollText} title="Nothing matches">Try a wider date range or fewer filters.</Empty>
      ) : (
        <Panel title={`${rows.length.toLocaleString("en-IN")}${q.hasNextPage ? "+" : ""} events`}>
          <div className={`overflow-x-auto transition-opacity ${q.isFetching && !q.isFetchingNextPage ? "opacity-60" : ""}`}>
            <table className="w-full text-sm">
              <thead className="bg-ink-50 text-left text-xs text-ink-500">
                <tr>
                  <th scope="col" className="w-8" />
                  {["When", ...(platform ? ["Business"] : []), "Who", "Action", "Entity"].map((h) => <th key={h} scope="col" className="px-3 py-2 font-semibold whitespace-nowrap">{h}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-200">
                {rows.map((r) => (
                  <Fragment key={r.id}>
                    <tr className="cursor-pointer hover:bg-ink-50" onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id}>
                      <td className="pl-3 text-ink-400">{open === r.id ? <ChevronDown size={15} /> : <ChevronRight size={15} />}</td>
                      <td className="px-3 py-2 whitespace-nowrap tabular text-ink-600">{fmtDateTime(r.at)}</td>
                      {platform && <td className="px-3 py-2 max-w-48 truncate">{r.tenant ?? <span className="text-ink-500">Platform</span>}</td>}
                      <td className="px-3 py-2"><Actor row={r} /></td>
                      <td className="px-3 py-2 font-mono text-xs whitespace-nowrap">{r.action}</td>
                      <td className="px-3 py-2 text-xs text-ink-600 whitespace-nowrap">{r.entity}{r.entityId && <span className="text-ink-400"> · {r.entityId.length > 13 ? `${r.entityId.slice(0, 8)}…` : r.entityId}</span>}</td>
                    </tr>
                    {open === r.id && (
                      <tr className="bg-ink-50">
                        <td />
                        <td colSpan={platform ? 5 : 4} className="px-3 pb-4 pt-1"><Detail row={r} /></td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          {q.hasNextPage && (
            <div className="border-t border-ink-200 px-4 py-3">
              <button className="btn-outline h-8 px-3 text-xs" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
                {q.isFetchingNextPage ? "Loading…" : "Load older events"}
              </button>
            </div>
          )}
        </Panel>
      )}
    </>
  );
}

function Actor({ row }: { row: AuditRow }) {
  if (!row.actor) return <Badge tone="neutral">System</Badge>;
  return (
    <span className="block min-w-0">
      <span className="block truncate">{row.actor.name}</span>
      {row.actor.kind === "customer" && <span className="text-xs text-ink-500">App customer</span>}
      {row.actor.email && <span className="block truncate text-xs text-ink-500">{row.actor.email}</span>}
    </span>
  );
}

/** Before/after as a field list: changed fields first and marked. */
function Detail({ row }: { row: AuditRow }) {
  const before = asObject(row.before);
  const after = asObject(row.after);
  const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])];
  const changed = (k: string) => JSON.stringify(before?.[k]) !== JSON.stringify(after?.[k]);
  keys.sort((a, b) => Number(changed(b)) - Number(changed(a)));
  return (
    <div className="grid gap-2 text-xs">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-ink-500">
        <span>Event #{row.id}</span>
        <span>{new Date(row.at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "medium" })}</span>
        {row.entityId && <span className="font-mono">{row.entity} {row.entityId}</span>}
        {row.ip && <span>IP {row.ip}</span>}
      </div>
      {keys.length === 0 ? <p className="text-ink-500">No details were recorded for this event.</p> : before === null || after === null ? (
        <dl className="grid grid-cols-[minmax(8rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-lg border border-ink-200 bg-white p-3">
          <dt className="col-span-2 mb-1 font-semibold text-ink-700">{after ? "Recorded" : "Before"}</dt>
          {keys.map((k) => <Fragment key={k}><dt className="text-ink-500">{k}</dt><dd className="font-mono break-all">{show((after ?? before)![k])}</dd></Fragment>)}
        </dl>
      ) : (
        <table className="rounded-lg border border-ink-200 bg-white">
          <thead className="text-left text-ink-500"><tr><th className="px-3 py-1.5 font-semibold">Field</th><th className="px-3 py-1.5 font-semibold">Before</th><th className="px-3 py-1.5 font-semibold">After</th></tr></thead>
          <tbody className="divide-y divide-ink-100">
            {keys.map((k) => (
              <tr key={k} className={changed(k) ? "bg-soon-bg/40" : ""}>
                <td className="px-3 py-1.5 text-ink-600 whitespace-nowrap">{k}{changed(k) && <span className="ml-1 text-soon" title="Changed">●</span>}</td>
                <td className="px-3 py-1.5 font-mono break-all">{show(before?.[k])}</td>
                <td className="px-3 py-1.5 font-mono break-all">{show(after?.[k])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

const asObject = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : v === null || v === undefined ? null : { value: v };
const show = (v: unknown) => (v === undefined ? "–" : v === null ? "null" : typeof v === "string" ? v : JSON.stringify(v));
