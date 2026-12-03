import { useState } from "react";
import { MessageSquareText, Smartphone } from "lucide-react";
import {
  TEMPLATE_LIMITS, TEMPLATE_LOCALE_LABEL, renderTemplate, templateProblems,
  type TemplateLocale, type TemplateText,
} from "@smartexpiry/shared";
import { Badge, PageHeader, Panel, Skeleton } from "@/components/ui";
import { Dialog, Empty, ErrorNote, fmtDateTime } from "@/components/forms";
import { useResetTemplate, useSaveTemplate, useTemplates, type TemplateRow } from "@/lib/reports";

type Editing = { row: TemplateRow; locale: TemplateLocale };

/** Super Admin: the wording of every customer message, per language (Phase 10). */
export default function Templates() {
  const q = useTemplates();
  const [editing, setEditing] = useState<Editing | null>(null);
  return (
    <>
      <PageHeader eyebrow="Operations" title="Message templates" />
      <p className="mb-5 max-w-3xl text-sm text-ink-600">
        The title and message of every reminder and notification shoppers get, in each language. Words in <code className="rounded bg-ink-100 px-1">{"{{braces}}"}</code> are
        filled in when it's sent. A change applies to the next message sent; every change is in the audit log.
      </p>
      {q.error ? <ErrorNote error={q.error} /> : !q.data ? <Skeleton className="h-96" /> : q.data.templates.length === 0 ? (
        <Empty icon={MessageSquareText} title="No templates" />
      ) : (
        <div className="grid gap-5">
          {q.data.templates.map((t) => (
            <Panel key={t.key} title={t.label} action={<span className="font-mono text-xs text-ink-500">{t.key}</span>}>
              <p className="px-4 -mt-1 pb-3 text-sm text-ink-500">{t.when}</p>
              <div className="grid gap-px bg-ink-200 border-t border-ink-200 md:grid-cols-2">
                {t.locales.map((l) => {
                  const text = l.override ?? l.builtIn;
                  const sample = renderTemplate(text, Object.fromEntries(t.vars.map((v) => [v.name, v.example[l.locale]])));
                  return (
                    <div key={l.locale} className="bg-white p-4">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold">{TEMPLATE_LOCALE_LABEL[l.locale]}</span>
                        <span className="flex items-center gap-2">
                          {l.override ? <Badge tone="info">Edited {fmtDateTime(l.override.updatedAt)}</Badge> : <Badge tone="neutral">Built-in</Badge>}
                          <button className="btn-outline h-8 px-3 text-xs" onClick={() => setEditing({ row: t, locale: l.locale })}>Edit</button>
                        </span>
                      </div>
                      <PushPreview text={sample} />
                    </div>
                  );
                })}
              </div>
            </Panel>
          ))}
        </div>
      )}
      {editing && <EditTemplate key={`${editing.row.key}/${editing.locale}`} {...editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function PushPreview({ text }: { text: TemplateText }) {
  return (
    <div className="flex gap-3 rounded-xl border border-ink-200 bg-ink-50 p-3">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-brand-600 text-white"><Smartphone size={16} aria-hidden="true" /></span>
      <span className="min-w-0 text-sm">
        <span className="block font-semibold text-ink-900">{text.title || <i className="text-ink-400">No title</i>}</span>
        <span className="block text-ink-600">{text.body || <i className="text-ink-400">No message</i>}</span>
      </span>
    </div>
  );
}

function EditTemplate({ row, locale, onClose }: Editing & { onClose: () => void }) {
  const l = row.locales.find((x) => x.locale === locale)!;
  const [draft, setDraft] = useState<TemplateText>({ title: (l.override ?? l.builtIn).title, body: (l.override ?? l.builtIn).body });
  const save = useSaveTemplate();
  const reset = useResetTemplate();
  const problems = templateProblems(row.key, draft);
  const sample = renderTemplate(draft, Object.fromEntries(row.vars.map((v) => [v.name, v.example[locale]])));
  const unchanged = draft.title === (l.override ?? l.builtIn).title && draft.body === (l.override ?? l.builtIn).body;
  const insert = (name: string) => setDraft((d) => ({ ...d, body: `${d.body}{{${name}}}` }));

  return (
    <Dialog open onClose={onClose} wide title={`${row.label} · ${TEMPLATE_LOCALE_LABEL[locale]}`}
      footer={
        <>
          {l.override && (
            <button className="btn-ghost mr-auto" disabled={reset.isPending}
              onClick={() => reset.mutate({ key: row.key, locale }, { onSuccess: onClose })}>
              {reset.isPending ? "Resetting…" : "Use built-in wording"}
            </button>
          )}
          <button className="btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={problems.length > 0 || unchanged || save.isPending}
            onClick={() => save.mutate({ key: row.key, locale, ...draft }, { onSuccess: onClose })}>
            {save.isPending ? "Saving…" : "Save"}
          </button>
        </>
      }>
      <div className="grid gap-4">
        <p className="text-sm text-ink-500">{row.when}</p>
        <div>
          <label className="label" htmlFor="tpl-title">Title</label>
          <input id="tpl-title" className="input" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="tpl-body">Message</label>
          <textarea id="tpl-body" className="input min-h-24 py-2" value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
          <p className="mt-1 text-xs text-ink-500">
            With example values: title {sample.title.length}/{TEMPLATE_LIMITS.title}, message {sample.body.length}/{TEMPLATE_LIMITS.body} characters.
          </p>
        </div>
        {row.vars.length > 0 && (
          <div>
            <div className="label">Variables</div>
            <ul className="grid gap-1.5 text-sm">
              {row.vars.map((v) => (
                <li key={v.name} className="flex flex-wrap items-baseline gap-2">
                  <button type="button" className="rounded bg-ink-100 px-1.5 font-mono text-xs hover:bg-brand-50" title="Add to the message" onClick={() => insert(v.name)}>{`{{${v.name}}}`}</button>
                  <span className="text-ink-600">{v.meaning}{v.required && <b className="text-ink-800"> · required</b>}</span>
                  <span className="text-xs text-ink-400">e.g. {v.example[locale] || "(empty)"}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div>
          <div className="label">Preview</div>
          <PushPreview text={sample} />
        </div>
        {problems.length > 0 && (
          <ul className="grid gap-1 rounded-lg border border-soon/30 bg-soon-bg px-3 py-2 text-sm text-soon">
            {problems.map((p) => <li key={p}>{p}</li>)}
          </ul>
        )}
        <ErrorNote error={save.error ?? reset.error} />
      </div>
    </Dialog>
  );
}
