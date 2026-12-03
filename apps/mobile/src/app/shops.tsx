import { useState } from "react";
import { View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CONSENT_CHANNEL_LABEL } from "@smartexpiry/shared";
import { del, get, post } from "@/lib/api";
import { confirmAction } from "@/lib/confirm";
import { fmtDate } from "@/lib/format";
import type { Retailer } from "@/lib/types";
import { Button, Card, Chip, ErrorNote, Loading, Notice, P, Row, Screen, Toggle } from "@/components/ui";

/**
 * FR-APP-07, UC-11, DPDP: one purpose, asked shop by shop, and withdrawn as easily as given.
 * Only shops that have billed this number are listed; a shop can't see you unless you link it.
 */
export default function Shops() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["retailers"], queryFn: () => get<{ purpose: string; retailers: Retailer[] }>("/me/retailers") });
  const [recent, setRecent] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<string | null>(null);

  const run = async (tenantId: string, fn: () => Promise<string>) => {
    setBusy(tenantId); setError(null); setDone(null);
    try {
      setDone(await fn());
      await Promise.all([q.refetch(), qc.invalidateQueries({ queryKey: ["items"] }), qc.invalidateQueries({ queryKey: ["purchases"] })]);
    } catch (e) { setError(e); } finally { setBusy(null); }
  };
  const link = (r: Retailer) => run(r.tenantId, async () => {
    const out = await post<{ itemsAdded: number }>(`/me/retailers/${r.tenantId}/consent`, { linkRecentDays: recent ? 30 : 0 });
    return `${r.name} is linked.${out.itemsAdded ? ` ${out.itemsAdded} items from recent bills were added to your kitchen.` : ""}`;
  });
  const unlink = (r: Retailer) => confirmAction(
    `Stop linking ${r.name}?`,
    "Their future bills won't be added, and past bills are unlinked from you. Items already in your kitchen stay.",
    "Stop linking",
    () => void run(r.tenantId, async () => {
      const out = await del<{ billsUnlinked: number }>(`/me/retailers/${r.tenantId}/consent`);
      return `${r.name} is no longer linked. ${out.billsUnlinked} bills unlinked.`;
    }),
  );

  if (q.isPending) return <Loading />;
  return (
    <Screen edges={["bottom"]}>
      <Notice>{q.data?.purpose}</Notice>
      <ErrorNote error={error ?? q.error} />
      {done ? <Notice tone="green">{done}</Notice> : null}
      {q.data?.retailers.length ? (
        <Toggle label="When I link a shop, add my bills from the last 30 days" value={recent} onChange={setRecent} />
      ) : (
        <Card>
          <P>No shops have billed your number yet.</P>
          <P muted small>At a SmartExpiry shop, give your mobile number at the till and say yes when the cashier asks; you'll read back a code we text you.</P>
        </Card>
      )}
      {q.data?.retailers.map((r) => (
        <Card key={r.tenantId}>
          <Row style={{ justifyContent: "space-between" }}>
            <View style={{ flex: 1 }}>
              <P style={{ fontWeight: "600" }}>{r.name}</P>
              <P muted small>{[r.city, `${r.visits} ${r.visits === 1 ? "visit" : "visits"}`, r.lastVisit ? `last ${fmtDate(r.lastVisit)}` : null].filter(Boolean).join(" · ")}</P>
            </View>
            <Chip label={r.linked ? "Linked" : "Not linked"} tone={r.linked ? "green" : undefined} />
          </Row>
          {r.linked
            ? <P muted small>Since {fmtDate(r.grantedAt)} · {r.channel ? CONSENT_CHANNEL_LABEL[r.channel] : ""}</P>
            : r.revokedAt ? <P muted small>You stopped linking on {fmtDate(r.revokedAt)}.</P> : null}
          {r.linked
            ? <Button small kind="secondary" title="Stop linking" busy={busy === r.tenantId} onPress={() => unlink(r)} />
            : <Button small title="Link my bills" busy={busy === r.tenantId} onPress={() => void link(r)} />}
        </Card>
      ))}
    </Screen>
  );
}
