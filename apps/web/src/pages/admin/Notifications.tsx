import { useMemo, useState } from "react";
import { BellRing, History, Plus, Trash2 } from "lucide-react";
import { ruleSetProblems } from "@smartexpiry/shared";
import { Badge, Kpi, PageHeader, Panel, Skeleton } from "@/components/ui";
import { Dialog, Empty, ErrorNote, fmtDateTime } from "@/components/forms";
import {
  bandLabel, hoursLabel, useNotificationLog, usePublishRules, useReminderRules,
  type Channel, type NotifyStatus, type ReminderRuleRow, type Tally,
} from "@/lib/notify";

/** Super Admin: reminder rules (FR-REM-01) and the notification log (FR-REM-06). */
export default function Notifications({ view }: { view: "rules" | "log" }) {
  return view === "rules" ? <Rules /> : <Log />;
}

/* ------------------------------------------------------------------ rules */

/** "3d", "12h", "72" (hours) → hours. */
function parseHours(s: string): number | null {
  const m = s.trim().toLowerCase().match(/^(\d+)\s*(d|h)?$/);
  if (!m) return null;
  return Number(m[1]) * (m[2] === "d" ? 24 : 1);
}
const fmtHours = (h: number) => (h > 0 && h % 24 === 0 ? `${h / 24}d` : `${h}h`);

interface Draft { label: string; min: string; max: string; offsets: string }
const toDraft = (r: ReminderRuleRow): Draft => ({
  label: r.label, min: fmtHours(r.minShelfHrs), max: r.maxShelfHrs === null ? "" : fmtHours(r.maxShelfHrs), offsets: r.offsetsHrs.map(fmtHours).join(", "),
});

function Rules() {
  const q = useReminderRules();
  const [editing, setEditing] = useState(false);
  const current = q.data?.versions[0];
  return (
    <>
      <PageHeader eyebrow="Operations" title="Reminder rules">
        {current && <button className="btn-primary" onClick={() => setEditing(true)}>Edit and publish v{q.data!.current + 1}</button>}
      </PageHeader>
      <p className="mb-5 max-w-3xl text-sm text-ink-600">
        How long before expiry customers are reminded, by how long the item lasts from purchase. Customers can choose their own days per
        household, a reminder time and quiet hours; these rules are the suggested schedule. Publishing a version re-plans every dated item on a shelf.
      </p>
      <ErrorNote error={q.error} className="mb-4" />
      {q.isLoading && <Skeleton className="h-64" />}
      {q.data?.versions.map((v, i) => (
        <Panel key={v.version} className="mb-5" title={`Version ${v.version}${i === 0 ? " · in force" : ""}`}
          action={<span className="text-xs text-ink-500">{fmtDateTime(v.publishedAt)}{v.publishedBy ? ` · ${v.publishedBy}` : " · built in"}</span>}>
          <div className="overflow-x-auto border-t border-ink-200">
            <table className="w-full text-sm">
              <thead className="bg-ink-50 text-left text-xs text-ink-500">
                <tr><th className="px-4 py-2">Shelf life</th><th className="px-3 py-2">Range</th><th className="px-3 py-2">Reminders</th></tr>
              </thead>
              <tbody className="divide-y divide-ink-200">
                {v.rules.map((r) => (
                  <tr key={r.minShelfHrs}>
                    <td className="px-4 py-2.5 font-semibold">{r.label}</td>
                    <td className="px-3 py-2.5 text-ink-600">{bandLabel(r.minShelfHrs, r.maxShelfHrs)}</td>
                    <td className="px-3 py-2.5">{r.offsetsHrs.map((h) => <span key={h} className="mr-1.5"><Badge tone={i === 0 ? "good" : "neutral"}>{hoursLabel(h)}{h ? " before" : ""}</Badge></span>)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      ))}
      {editing && current && <EditRules rules={current.rules} next={q.data!.current + 1} onClose={() => setEditing(false)} />}
    </>
  );
}

function EditRules({ rules, next, onClose }: { rules: ReminderRuleRow[]; next: number; onClose: () => void }) {
  const publish = usePublishRules();
  const [rows, setRows] = useState<Draft[]>(rules.map(toDraft));
  const set = (i: number, k: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement>) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: e.target.value } : r)));

  const parsed = useMemo(() => {
    const bad: string[] = [];
    const out: ReminderRuleRow[] = rows.map((r, i) => {
      const min = parseHours(r.min), max = r.max.trim() ? parseHours(r.max) : null;
      const offsets = r.offsets.split(",").map((s) => s.trim()).filter(Boolean).map(parseHours);
      if (min === null) bad.push(`Row ${i + 1}: "from" should look like 8d or 12h.`);
      if (r.max.trim() && max === null) bad.push(`Row ${i + 1}: "to" should look like 31d, or be empty for the last row.`);
      if (offsets.some((o) => o === null)) bad.push(`Row ${i + 1}: reminders should look like 3d, 1d or 6h.`);
      return { label: r.label.trim(), minShelfHrs: min ?? 0, maxShelfHrs: max, offsetsHrs: offsets.filter((o): o is number => o !== null) };
    });
    return { rules: out, problems: bad.length ? bad : ruleSetProblems(out) };
  }, [rows]);

  return (
    <Dialog open onClose={onClose} title={`Publish reminder rules v${next}`} wide
      footer={
        <>
          <button className="btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={!!parsed.problems.length || publish.isPending}
            onClick={() => publish.mutate([...parsed.rules].sort((a, b) => a.minShelfHrs - b.minShelfHrs), { onSuccess: onClose })}>
            {publish.isPending ? "Publishing…" : `Publish v${next}`}
          </button>
        </>
      }>
      <p className="mb-3 text-sm text-ink-600">
        Write times as days (<code>3d</code>) or hours (<code>12h</code>). Ranges must follow on from each other with no gaps, starting at 0;
        leave the last row's "to" empty. Each rule has one to four reminders; <code>0</code> means the morning of the expiry day.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-ink-500">
            <tr><th className="py-1 pr-2">Label</th><th className="px-2 py-1">From</th><th className="px-2 py-1">To</th><th className="px-2 py-1">Remind before expiry</th><th /></tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td className="py-1 pr-2"><input className="input h-9" value={r.label} onChange={set(i, "label")} aria-label={`Row ${i + 1} label`} /></td>
                <td className="px-2 py-1"><input className="input h-9 w-20 font-mono" value={r.min} onChange={set(i, "min")} aria-label={`Row ${i + 1} from`} /></td>
                <td className="px-2 py-1"><input className="input h-9 w-20 font-mono" value={r.max} placeholder="—" onChange={set(i, "max")} aria-label={`Row ${i + 1} to`} /></td>
                <td className="px-2 py-1"><input className="input h-9 font-mono" value={r.offsets} onChange={set(i, "offsets")} aria-label={`Row ${i + 1} reminders`} /></td>
                <td className="py-1 pl-1">
                  <button className="btn-outline h-9 px-2" aria-label={`Remove row ${i + 1}`} disabled={rows.length === 1} onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 size={15} /></button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button className="btn-outline mt-2 h-9" onClick={() => setRows([...rows, { label: "", min: rows.at(-1)?.max || "", max: "", offsets: "1d" }])}><Plus size={15} /> Add a row</button>
      {parsed.problems.length > 0 && (
        <ul className="mt-3 list-disc space-y-0.5 pl-5 text-xs text-expired" aria-live="polite">{parsed.problems.slice(0, 5).map((p) => <li key={p}>{p}</li>)}</ul>
      )}
      <ErrorNote error={publish.error} className="mt-3" />
    </Dialog>
  );
}

/* ------------------------------------------------------------------ log */

const CHANNEL_LABEL: Record<Channel, string> = { IN_APP: "In-app", PUSH: "Push", EMAIL: "Email" };
const STATUS_TONE: Record<NotifyStatus, "neutral" | "good" | "warn" | "bad" | "info"> = {
  QUEUED: "info", SENT: "neutral", DELIVERED: "good", OPENED: "good", FAILED: "bad", SUPPRESSED: "warn",
};
const KIND_LABEL: Record<string, string> = { REMINDER: "Reminder", DIGEST: "Digest", EXPIRY_CORRECTED: "Shop correction", INVITE: "Invite", TEST: "Test" };

const sum = (t: Tally[], f: (x: Tally) => boolean) => t.filter(f).reduce((a, x) => a + x.count, 0);

function Log() {
  const [channel, setChannel] = useState<Channel | "">("");
  const [status, setStatus] = useState<NotifyStatus | "">("");
  const q = useNotificationLog(channel, status);
  const d = q.data;
  const push24 = d ? sum(d.last24h, (t) => t.channel === "PUSH" && t.status !== "SUPPRESSED") : 0;
  const pushOk24 = d ? sum(d.last24h, (t) => t.channel === "PUSH" && ["SENT", "DELIVERED", "OPENED"].includes(t.status)) : 0;
  const failed24 = d ? sum(d.last24h, (t) => t.status === "FAILED") : 0;
  return (
    <>
      <PageHeader eyebrow="Operations" title="Notifications" />
      <ErrorNote error={q.error} className="mb-4" />
      {q.isLoading && <Skeleton className="h-28 mb-5" />}
      {d && (
        <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Kpi label="Reminders waiting" value={d.reminders.pending.toLocaleString("en-IN")} sub={`${d.reminders.dueIn24h.toLocaleString("en-IN")} due in the next 24 h`} />
          <Kpi label="Overdue" value={String(d.reminders.overdue)} tone={d.reminders.overdue ? "bad" : undefined}
            sub={d.reminders.overdue ? "Due over 10 min ago and not sent: is the worker running?" : "The worker is keeping up"} />
          <Kpi label="Push reached a phone, 24 h" value={push24 ? `${Math.round((pushOk24 / push24) * 100)}%` : "—"} sub={`${pushOk24} of ${push24} sent`} />
          <Kpi label="Failed, 24 h" value={String(failed24)} tone={failed24 ? "warn" : undefined}
            sub={<>Push: {d.providers.push} · Email: {d.providers.mail} · SMS: {d.providers.sms}{d.providers.workers ? "" : " · workers off here"}</>} />
        </div>
      )}
      <Panel title="Message log"
        action={
          <div className="flex gap-2">
            <select className="input h-9 w-auto" value={channel} onChange={(e) => setChannel(e.target.value as Channel | "")} aria-label="Channel">
              <option value="">All channels</option>
              {(Object.keys(CHANNEL_LABEL) as Channel[]).map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}
            </select>
            <select className="input h-9 w-auto" value={status} onChange={(e) => setStatus(e.target.value as NotifyStatus | "")} aria-label="Status">
              <option value="">Any status</option>
              {(Object.keys(STATUS_TONE) as NotifyStatus[]).map((s) => <option key={s} value={s}>{s.charAt(0) + s.slice(1).toLowerCase()}</option>)}
            </select>
          </div>
        }>
        {d?.items.length === 0 && <Empty icon={channel || status ? History : BellRing} title="No messages yet">Reminders appear here as they go out.</Empty>}
        {!!d?.items.length && (
          <div className="overflow-x-auto border-t border-ink-200">
            <table className="w-full text-sm">
              <thead className="bg-ink-50 text-left text-xs text-ink-500">
                <tr><th className="px-4 py-2">When</th><th className="px-3 py-2">Customer</th><th className="px-3 py-2">Message</th><th className="px-3 py-2">Channel</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Provider id</th></tr>
              </thead>
              <tbody className="divide-y divide-ink-200">
                {d.items.map((n) => (
                  <tr key={n.id}>
                    <td className="px-4 py-2.5 whitespace-nowrap text-xs text-ink-600">{fmtDateTime(n.createdAt)}</td>
                    <td className="px-3 py-2.5 font-mono text-xs">{n.customer}</td>
                    <td className="px-3 py-2.5"><div className="font-semibold">{n.title}</div><div className="text-xs text-ink-500">{KIND_LABEL[n.kind] ?? n.kind}</div></td>
                    <td className="px-3 py-2.5">{CHANNEL_LABEL[n.channel]}<div className="text-xs text-ink-500">{n.provider}</div></td>
                    <td className="px-3 py-2.5">
                      <Badge tone={STATUS_TONE[n.status]}>{n.status.charAt(0) + n.status.slice(1).toLowerCase()}</Badge>
                      {n.attempts > 1 && <div className="text-xs text-ink-500">{n.attempts} tries</div>}
                      {n.error && <div className="max-w-56 text-xs text-ink-500">{n.error}</div>}
                    </td>
                    <td className="px-3 py-2.5 max-w-40 truncate font-mono text-xs text-ink-500" title={n.providerMsgId ?? undefined}>{n.providerMsgId ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}
