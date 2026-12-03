import { useState } from "react";
import { PageHeader } from "@/components/ui";
import { PeriodPicker, ReportBody, defaultPeriod, type Period } from "@/components/ReportView";
import { downloadReport, useReport } from "@/lib/reports";

const PATH = "/admin/reports/usage";

/** Super Admin: what each retailer used in a period (bills, imports, app linking, MRR). */
export default function Usage() {
  const [period, setPeriod] = useState<Period>(defaultPeriod);
  const report = useReport(PATH, { ...period });
  return (
    <>
      <PageHeader eyebrow="Platform reports" title="Retailer usage">
        <PeriodPicker value={period} onChange={setPeriod} />
      </PageHeader>
      <p className="mb-5 max-w-3xl text-sm text-ink-500">
        Every retailer for the period: stores, tills and staff, bills made in SmartExpiry or imported from another POS, how many were linked
        to a shopper's app, and what they pay. Use it to spot retailers who signed up but aren't billing.
      </p>
      <ReportBody report={report.data} loading={report.isFetching} error={report.error} onDownload={(section) => downloadReport(PATH, { ...period }, section)} />
    </>
  );
}
