import { useState } from "react";
import { Download, Info } from "lucide-react";
import { Panel, Skeleton } from "./ui";
import { ErrorNote } from "./forms";
import { fmtCell, fmtKpi, type Kpi, type Report, type Section } from "@/lib/reports";

const NUMERIC = new Set(["money", "qty", "int", "pct"]);

/** India-time today as YYYY-MM-DD. */
export const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export interface Period { from: string; to: string }
const PRESETS: { id: string; label: string; make: () => Period }[] = [
  { id: "today", label: "Today", make: () => ({ from: todayIst(), to: todayIst() }) },
  { id: "7", label: "Last 7 days", make: () => ({ from: addDays(todayIst(), -6), to: todayIst() }) },
  { id: "30", label: "Last 30 days", make: () => ({ from: addDays(todayIst(), -29), to: todayIst() }) },
  { id: "month", label: "This month", make: () => ({ from: `${todayIst().slice(0, 7)}-01`, to: todayIst() }) },
  {
    id: "last-month", label: "Last month", make: () => {
      const end = addDays(`${todayIst().slice(0, 7)}-01`, -1);
      return { from: `${end.slice(0, 7)}-01`, to: end };
    },
  },
  { id: "90", label: "Last 90 days", make: () => ({ from: addDays(todayIst(), -89), to: todayIst() }) },
];
export const defaultPeriod = () => PRESETS[2]!.make();

/** A preset menu plus from/to dates. */
export function PeriodPicker({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  const preset = PRESETS.find((p) => { const m = p.make(); return m.from === value.from && m.to === value.to; })?.id ?? "custom";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select className="input h-9 w-auto" aria-label="Period" value={preset}
        onChange={(e) => { const p = PRESETS.find((x) => x.id === e.target.value); if (p) onChange(p.make()); }}>
        {PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        {preset === "custom" && <option value="custom">Custom dates</option>}
      </select>
      <input type="date" className="input h-9 w-auto" aria-label="From" value={value.from} max={value.to}
        onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })} />
      <span className="text-ink-500 text-sm">to</span>
      <input type="date" className="input h-9 w-auto" aria-label="To" value={value.to} min={value.from} max={todayIst()}
        onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })} />
    </div>
  );
}

function KpiTile({ k }: { k: Kpi }) {
  const change = k.prev !== undefined && k.prev !== null && k.prev !== 0 ? ((k.value - k.prev) / Math.abs(k.prev)) * 100 : null;
  return (
    <div className="card p-4 min-w-0" title={k.hint}>
      <div className="eyebrow">{k.label}</div>
      <div className="mt-1.5 font-display text-2xl font-semibold tabular text-ink-900">{fmtKpi(k.kind, k.value)}</div>
      {k.prev !== undefined && k.prev !== null && (
        <div className="mt-1 text-xs text-ink-500">
          {change === null ? "No earlier figure" : (
            <><span className="font-semibold text-ink-700">{change >= 0 ? "▲" : "▼"} {Math.abs(change).toFixed(1)}%</span> vs previous period ({fmtKpi(k.kind, k.prev)})</>
          )}
        </div>
      )}
    </div>
  );
}

export function KpiRow({ kpis }: { kpis: Kpi[] }) {
  return <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">{kpis.map((k) => <KpiTile key={k.label} k={k} />)}</div>;
}

const PAGE = 100;

export function SectionTable({ section, onDownload }: { section: Section; onDownload?: () => Promise<void> }) {
  const [shown, setShown] = useState(PAGE);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const rows = section.rows.slice(0, shown);
  return (
    <Panel
      title={section.title}
      action={onDownload && (
        <button className="btn-outline h-8 px-3 text-xs" disabled={busy || !section.rows.length}
          onClick={async () => { setBusy(true); setErr(null); try { await onDownload(); } catch (e) { setErr(e); } finally { setBusy(false); } }}>
          <Download size={14} /> {busy ? "Preparing…" : "CSV"}
        </button>
      )}
    >
      {section.note && <p className="px-4 -mt-1 pb-3 text-xs text-ink-500">{section.note}</p>}
      {!!err && <ErrorNote error={err} className="mx-4 mb-3" />}
      {section.rows.length === 0 ? (
        <p className="px-4 pb-5 text-sm text-ink-500">Nothing in this period.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-ink-50 text-left text-xs text-ink-500">
              <tr>{section.columns.map((c) => <th key={c.key} scope="col" className={`px-4 py-2 font-semibold whitespace-nowrap ${NUMERIC.has(c.kind) ? "text-right" : ""}`}>{c.label}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-ink-200">
              {rows.map((r, i) => (
                <tr key={i} className="hover:bg-ink-50">
                  {section.columns.map((c, j) => (
                    <td key={c.key} className={`px-4 py-2 ${NUMERIC.has(c.kind) ? "text-right tabular whitespace-nowrap" : j === 0 ? "font-medium" : ""} ${c.kind === "date" ? "whitespace-nowrap" : ""}`}>
                      {fmtCell(c.kind, r[c.key])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
            {section.totals && shown >= section.rows.length && (
              <tfoot className="border-t-2 border-ink-300 bg-ink-50 font-semibold">
                <tr>{section.columns.map((c) => <td key={c.key} className={`px-4 py-2 ${NUMERIC.has(c.kind) ? "text-right tabular whitespace-nowrap" : ""}`}>{fmtCell(c.kind, section.totals![c.key])}</td>)}</tr>
              </tfoot>
            )}
          </table>
          {section.rows.length > shown && (
            <div className="flex items-center justify-between gap-3 border-t border-ink-200 px-4 py-3 text-sm text-ink-500">
              <span>Showing {shown.toLocaleString("en-IN")} of {section.rows.length.toLocaleString("en-IN")} rows. The CSV has them all.</span>
              <button className="btn-outline h-8 px-3 text-xs" onClick={() => setShown(shown + PAGE * 4)}>Show more</button>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

/** KPIs, notes and every section of a report. */
export function ReportBody({ report, loading, error, onDownload }: {
  report: Report | undefined; loading: boolean; error: unknown; onDownload: (section: string) => Promise<void>;
}) {
  if (error) return <ErrorNote error={error} />;
  if (!report) return loading ? <div className="grid gap-4"><Skeleton className="h-28" /><Skeleton className="h-72" /></div> : null;
  return (
    <div className={`grid gap-5 transition-opacity ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
      {report.kpis && report.kpis.length > 0 && <KpiRow kpis={report.kpis} />}
      {report.notes && report.notes.length > 0 && (
        <ul className="grid gap-1 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          {report.notes.map((n) => <li key={n} className="flex gap-2"><Info size={15} className="mt-0.5 shrink-0" aria-hidden="true" />{n}</li>)}
        </ul>
      )}
      {report.sections.map((s) => <SectionTable key={s.key} section={s} onDownload={() => onDownload(s.key)} />)}
      <p className="text-xs text-ink-500">Prepared {new Date(report.generatedAt).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}. Money includes GST unless a column says taxable value.</p>
    </div>
  );
}
