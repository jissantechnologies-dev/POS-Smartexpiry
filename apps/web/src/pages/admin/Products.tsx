import { useState, type FormEvent } from "react";
import { CheckCircle2, PackageSearch, Plus, Search } from "lucide-react";
import { Badge, PageHeader, Panel, Skeleton, fmtDate } from "@/components/ui";
import { Dialog, Empty, ErrorNote, Field, SelectField, fieldErr } from "@/components/forms";
import { ApiError } from "@/lib/api";
import { useAddTaxRate, useAdminProducts, useTaxRates, useUpdateMasterProduct, type AdminProduct } from "@/lib/catalogue";

/** Platform product master (FR-PRD-01, 03) and GST rate table. */
export default function MasterProducts({ view }: { view: "products" | "tax" }) {
  return view === "products" ? <ProductMaster /> : <TaxRates />;
}

function ProductMaster() {
  const [status, setStatus] = useState("unverified");
  const [q, setQ] = useState("");
  const list = useAdminProducts(status, q);
  const [edit, setEdit] = useState<AdminProduct | null>(null);
  return (
    <>
      <PageHeader eyebrow="Platform" title="Product master" />
      <Panel title={status === "unverified" ? "Waiting for review" : "All products"}
        action={
          <div className="flex gap-1" role="group" aria-label="Show">
            {[["unverified", "Needs review"], ["all", "All"]].map(([v, l]) => (
              <button key={v} className={`btn h-9 px-3 ${status === v ? "bg-brand-600 text-white" : "btn-outline"}`} aria-pressed={status === v} onClick={() => setStatus(v!)}>{l}</button>
            ))}
          </div>
        }>
        <div className="px-4 pb-3">
          <label className="relative block">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-400" aria-hidden="true" />
            <input className="input pl-9" placeholder="Name, brand or barcode" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search products" />
          </label>
        </div>
        <ErrorNote error={list.error} className="mx-4 mb-3" />
        {list.isLoading && <Skeleton className="mx-4 mb-4 h-48" />}
        {list.data?.length === 0 && <Empty icon={CheckCircle2} title={status === "unverified" ? "Nothing to review" : "No products match"} />}
        {!!list.data?.length && (
          <div className="overflow-x-auto border-t border-ink-200">
            <table className="w-full text-sm">
              <thead className="bg-ink-50 text-left text-xs text-ink-500">
                <tr><th className="px-4 py-2">Product</th><th className="px-3 py-2">Barcode</th><th className="px-3 py-2">HSN</th><th className="px-3 py-2">Shelf life</th><th className="px-3 py-2 text-right">Retailers</th><th className="px-3 py-2">Status</th><th /></tr>
              </thead>
              <tbody className="divide-y divide-ink-200">
                {list.data.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-2.5"><div className="font-semibold">{p.name}</div><div className="text-xs text-ink-500">{[p.brand, p.category].filter(Boolean).join(" · ")}</div></td>
                    <td className="px-3 py-2.5 font-mono text-xs">{p.gtin ?? "—"}</td>
                    <td className="px-3 py-2.5 font-mono text-xs">{p.hsnCode ?? <Badge tone="warn">Missing</Badge>}</td>
                    <td className="px-3 py-2.5 text-xs">{p.typicalShelfLifeDays ? `${p.typicalShelfLifeDays} days` : "—"}</td>
                    <td className="px-3 py-2.5 text-right tabular">{p.retailers}</td>
                    <td className="px-3 py-2.5">{p.isVerified ? <Badge tone="good">Verified</Badge> : <Badge tone="warn">Proposed{p.proposedBy ? ` by ${p.proposedBy}` : ""}</Badge>}</td>
                    <td className="px-3 py-2.5 text-right"><button className="btn-outline h-8" onClick={() => setEdit(p)}>{p.isVerified ? "Edit" : "Review"}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {edit && <EditProduct p={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

function EditProduct({ p, onClose }: { p: AdminProduct; onClose: () => void }) {
  const update = useUpdateMasterProduct();
  const [f, setF] = useState({
    gtin: p.gtin ?? "", name: p.name, brand: p.brand ?? "", category: p.category ?? "", hsnCode: p.hsnCode ?? "",
    netQuantity: p.netQuantity ?? "", uom: p.uom, shelf: p.typicalShelfLifeDays?.toString() ?? "",
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const save = (verify: boolean) => (e: FormEvent) => {
    e.preventDefault();
    update.mutate({
      id: p.id, gtin: f.gtin || undefined, name: f.name, brand: f.brand || undefined, category: f.category || undefined, hsnCode: f.hsnCode || undefined,
      netQuantity: f.netQuantity || undefined, uom: f.uom, typicalShelfLifeDays: f.shelf ? Number(f.shelf) : undefined, ...(verify ? { isVerified: true } : {}),
    }, { onSuccess: onClose });
  };
  const err = update.error;
  return (
    <Dialog open onClose={onClose} title={p.isVerified ? "Edit product" : "Review proposed product"} wide
      footer={<>
        <button className="btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn-outline" onClick={save(false)} disabled={update.isPending}>Save</button>
        {!p.isVerified && <button className="btn-primary" onClick={save(true)} disabled={update.isPending || !f.hsnCode}><CheckCircle2 size={16} /> Save and verify</button>}
      </>}>
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={save(false)}>
        {!p.isVerified && <p className="sm:col-span-2 text-sm text-ink-700">Proposed by {p.proposedBy ?? "a retailer"}. Check the name against the pack and set the HSN before verifying; verified products are visible to every retailer.</p>}
        <Field label="Barcode" value={f.gtin} onChange={set("gtin")} error={fieldErr(err, "gtin")} />
        <Field label="Name" value={f.name} onChange={set("name")} error={fieldErr(err, "name")} />
        <Field label="Brand" value={f.brand} onChange={set("brand")} />
        <Field label="Category" value={f.category} onChange={set("category")} />
        <Field label="HSN" value={f.hsnCode} onChange={set("hsnCode")} error={fieldErr(err, "hsnCode")} />
        <Field label="Pack size" value={f.netQuantity} onChange={set("netQuantity")} />
        <SelectField label="Sold by" value={f.uom} onChange={set("uom")}><option value="PCS">Piece</option><option value="KG">kg</option><option value="L">litre</option></SelectField>
        <Field label="Usual shelf life (days)" value={f.shelf} onChange={set("shelf")} error={fieldErr(err, "typicalShelfLifeDays")} />
        <ErrorNote error={err instanceof ApiError && err.errors.length ? null : err} className="sm:col-span-2" />
      </form>
    </Dialog>
  );
}

function TaxRates() {
  const rates = useTaxRates();
  const [add, setAdd] = useState(false);
  const [all, setAll] = useState(false);
  const rows = (rates.data ?? []).filter((r) => all || r.inForce || r.effectiveFrom > new Date().toISOString().slice(0, 10));
  return (
    <>
      <PageHeader eyebrow="Platform" title="GST rates">
        <button className="btn-primary" onClick={() => setAdd(true)}><Plus size={16} /> New rate</button>
      </PageHeader>
      <div role="note" className="mb-4 rounded-lg border border-soon/30 bg-soon-bg px-3 py-2.5 text-sm text-soon">
        Sample rates based on the September 2025 rationalisation. A chartered accountant must review this table before go-live.
      </div>
      <Panel title="Rates by HSN" action={<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show past rates</label>}>
        <ErrorNote error={rates.error} className="mx-4 mb-3" />
        {rates.isLoading && <Skeleton className="mx-4 mb-4 h-48" />}
        {rows.length === 0 && rates.data && <Empty icon={PackageSearch} title="No rates" />}
        {rows.length > 0 && (
          <div className="overflow-x-auto border-t border-ink-200">
            <table className="w-full text-sm">
              <thead className="bg-ink-50 text-left text-xs text-ink-500">
                <tr><th className="px-4 py-2">HSN</th><th className="px-3 py-2">Description</th><th className="px-3 py-2 text-right">GST</th><th className="px-3 py-2 text-right">Cess</th><th className="px-3 py-2">From</th><th className="px-3 py-2">Until</th><th className="px-3 py-2" /></tr>
              </thead>
              <tbody className="divide-y divide-ink-200">
                {rows.map((r) => (
                  <tr key={r.id} className={r.inForce ? "" : "text-ink-500"}>
                    <td className="px-4 py-2 font-mono">{r.hsnCode}</td>
                    <td className="px-3 py-2">{r.description}</td>
                    <td className="px-3 py-2 text-right tabular font-semibold">{r.ratePct}%</td>
                    <td className="px-3 py-2 text-right tabular">{r.cessPct ? `${r.cessPct}%` : "—"}</td>
                    <td className="px-3 py-2">{fmtDate(r.effectiveFrom)}</td>
                    <td className="px-3 py-2">{r.effectiveTo ? fmtDate(r.effectiveTo) : "—"}</td>
                    <td className="px-3 py-2">{r.inForce ? <Badge tone="good">In force</Badge> : r.effectiveTo ? <Badge>Ended</Badge> : <Badge tone="info">Scheduled</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="px-4 py-3 text-xs text-ink-500 border-t border-ink-200">The longest matching HSN prefix wins, so an 8-digit row (e.g. bread, 19059010) overrides its 4-digit heading.</p>
      </Panel>
      {add && <AddRate onClose={() => setAdd(false)} />}
    </>
  );
}

function AddRate({ onClose }: { onClose: () => void }) {
  const add = useAddTaxRate();
  const [f, setF] = useState({ hsnCode: "", description: "", ratePct: "", cessPct: "", effectiveFrom: "" });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    add.mutate({ hsnCode: f.hsnCode, description: f.description, ratePct: Number(f.ratePct), cessPct: f.cessPct ? Number(f.cessPct) : undefined, effectiveFrom: f.effectiveFrom }, { onSuccess: onClose });
  };
  const err = add.error;
  return (
    <Dialog open onClose={onClose} title="New GST rate"
      footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" form="rate" disabled={add.isPending}>Add rate</button></>}>
      <form id="rate" onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <Field label="HSN" required inputMode="numeric" value={f.hsnCode} onChange={set("hsnCode")} error={fieldErr(err, "hsnCode")} />
        <Field label="In force from" type="date" required value={f.effectiveFrom} onChange={set("effectiveFrom")} error={fieldErr(err, "effectiveFrom")} />
        <Field label="Description" required value={f.description} onChange={set("description")} className="sm:col-span-2" error={fieldErr(err, "description")} />
        <Field label="GST %" required inputMode="decimal" value={f.ratePct} onChange={set("ratePct")} error={fieldErr(err, "ratePct")} />
        <Field label="Cess %" inputMode="decimal" value={f.cessPct} onChange={set("cessPct")} error={fieldErr(err, "cessPct")} />
        <p className="sm:col-span-2 text-xs text-ink-500">The rate currently in force for this HSN will end the day before. Bills already issued keep the rate they were made with.</p>
        <ErrorNote error={err instanceof ApiError && err.errors.length ? null : err} className="sm:col-span-2" />
      </form>
    </Dialog>
  );
}
