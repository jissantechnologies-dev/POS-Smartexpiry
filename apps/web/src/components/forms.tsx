import { useEffect, useId, useRef, type ReactNode } from "react";
import { AlertCircle, X } from "lucide-react";
import { ApiError } from "@/lib/api";

/** Text input with label, hint and an error from the API's field errors. */
export function Field({
  label, hint, error, className = "", ...rest
}: { label: string; hint?: ReactNode; error?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className={className}>
      <label className="label" htmlFor={id}>{label}</label>
      <input id={id} className={`input ${error ? "border-expired focus:ring-expired-bg" : ""}`} aria-invalid={!!error}
        aria-describedby={hint || error ? `${id}-d` : undefined} {...rest} />
      {(error || hint) && <p id={`${id}-d`} className={`mt-1 text-xs ${error ? "text-expired" : "text-ink-500"}`}>{error ?? hint}</p>}
    </div>
  );
}

export function SelectField({
  label, error, children, className = "", ...rest
}: { label: string; error?: string; children: ReactNode } & React.SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  return (
    <div className={className}>
      <label className="label" htmlFor={id}>{label}</label>
      <select id={id} className={`input ${error ? "border-expired" : ""}`} aria-invalid={!!error} {...rest}>{children}</select>
      {error && <p className="mt-1 text-xs text-expired">{error}</p>}
    </div>
  );
}

/** Error banner for whatever an API call threw. Field errors are shown at their fields instead. */
export function ErrorNote({ error, className = "" }: { error: unknown; className?: string }) {
  if (!error) return null;
  const msg = error instanceof ApiError ? error.message : "Couldn't reach SmartExpiry. Check your connection and try again.";
  return (
    <div role="alert" className={`flex gap-2 rounded-lg border border-expired/30 bg-expired-bg px-3 py-2.5 text-sm text-expired ${className}`}>
      <AlertCircle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
      <span>{msg}</span>
    </div>
  );
}

export function fieldErr(error: unknown, field: string): string | undefined {
  return error instanceof ApiError ? error.fieldError(field) : undefined;
}

/** Accessible modal dialog built on <dialog>. */
export function Dialog({ open, onClose, title, children, footer, wide = false }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} onClose={onClose} onCancel={onClose}
      className={`m-auto w-[calc(100%-2rem)] ${wide ? "max-w-2xl" : "max-w-lg"} rounded-2xl border border-ink-200 bg-white p-0 shadow-2xl backdrop:bg-ink-900/40`}>
      {open && (
        <div className="flex max-h-[85vh] flex-col">
          <header className="flex items-center justify-between gap-4 border-b border-ink-200 px-5 py-4">
            <h2 className="text-lg font-semibold">{title}</h2>
            <button type="button" className="btn-ghost px-2 h-8" onClick={onClose} aria-label="Close"><X size={18} /></button>
          </header>
          <div className="overflow-y-auto px-5 py-4">{children}</div>
          {footer && <footer className="flex justify-end gap-2 border-t border-ink-200 px-5 py-3">{footer}</footer>}
        </div>
      )}
    </dialog>
  );
}

export function Empty({ icon: Icon, title, children }: { icon: typeof AlertCircle; title: string; children?: ReactNode }) {
  return (
    <div className="px-6 py-12 text-center">
      <Icon className="mx-auto text-ink-400" size={28} aria-hidden="true" />
      <p className="mt-3 font-semibold">{title}</p>
      {children && <div className="mt-1 text-sm text-ink-500">{children}</div>}
    </div>
  );
}

/** Usage bar for plan limits. */
export function Meter({ label, used, limit }: { label: string; used: number; limit: number }) {
  const pct = Math.min(100, Math.round((used / Math.max(limit, 1)) * 100));
  const tone = pct >= 100 ? "bg-expired" : pct >= 80 ? "bg-soon" : "bg-brand-500";
  return (
    <div>
      <div className="flex justify-between text-sm"><span className="text-ink-700">{label}</span><span className="tabular font-semibold">{used} of {limit}</span></div>
      <div className="mt-1.5 h-2 rounded-full bg-ink-100" role="meter" aria-valuenow={used} aria-valuemin={0} aria-valuemax={limit} aria-label={label}>
        <div className={`h-2 rounded-full ${tone}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export const fmtDateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
export const fmtDay = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";
