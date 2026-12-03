import { useState } from "react";
import { useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Printer } from "lucide-react";
import { Logo } from "@/components/ui";
import { ErrorNote } from "@/components/forms";
import { InvoicePaper, PrintLayer, printDocument, type PaperSize } from "@/components/Invoice";
import { fetchPublicBill } from "@/lib/pos";

/** The e-bill a customer opens from the SMS link (FR-POS-04). No sign-in: the signed link is the key. */
export default function Bill() {
  const { token = "" } = useParams();
  const bill = useQuery({ queryKey: ["public-bill", token], queryFn: () => fetchPublicBill(token), retry: false });
  const [size, setSize] = useState<PaperSize>("A4");
  const print = (s: PaperSize) => { setSize(s); setTimeout(() => printDocument(s), 50); };
  return (
    <div className="min-h-screen bg-ink-100 px-4 py-6">
      <div className="mx-auto max-w-[210mm]">
        <div className="mb-4 flex items-center justify-between">
          <Logo />
          {bill.data && (
            <div className="flex gap-2">
              <button className="btn-outline h-9" onClick={() => print("A4")}><Printer size={16} /> Print / PDF</button>
            </div>
          )}
        </div>
        {bill.isLoading && <p className="text-ink-500">Loading your bill…</p>}
        {bill.error && <ErrorNote error={bill.error} />}
        {bill.data && (
          <div className="overflow-x-auto rounded-xl bg-white p-4 shadow sm:p-8">
            <div className="hidden sm:block"><InvoicePaper doc={bill.data} size="A4" /></div>
            <div className="mx-auto w-fit sm:hidden"><InvoicePaper doc={bill.data} size="80mm" /></div>
          </div>
        )}
        <p className="mt-4 text-center text-xs text-ink-500">Sent by the store through SmartExpiry. Keep this link private: anyone with it can see this bill.</p>
      </div>
      <PrintLayer doc={bill.data ?? null} size={size} />
    </div>
  );
}
