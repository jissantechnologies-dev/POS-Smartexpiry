import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { formatINR } from "@smartexpiry/shared";
import { get } from "@/lib/api";
import { fmtWhen } from "@/lib/format";
import type { Purchase } from "@/lib/types";
import { Button, Card, ErrorNote, H2, Loading, P, Row, Screen } from "@/components/ui";

/** FR-APP-07: bills from shops you've linked. Revoking a shop removes its bills from here. */
export default function Purchases() {
  const q = useQuery({ queryKey: ["purchases"], queryFn: () => get<Purchase[]>("/me/purchases") });
  if (q.isPending) return <Loading />;
  return (
    <Screen edges={["bottom"]}>
      <ErrorNote error={q.error} />
      {q.data && !q.data.length ? (
        <Card>
          <P>No linked bills yet.</P>
          <Button small kind="secondary" title="Link a shop" onPress={() => router.replace("/shops")} />
        </Card>
      ) : null}
      {q.data?.map((b) => (
        <Card key={b.saleId}>
          <Row style={{ justifyContent: "space-between" }}>
            <H2>{b.retailer}</H2>
            <P style={{ fontWeight: "700" }}>{formatINR(b.totalPaise)}</P>
          </Row>
          <P muted small>{b.store}{b.city ? `, ${b.city}` : ""} · {b.invoiceNo} · {fmtWhen(b.billedAt)}</P>
          {b.items.map((i, n) => (
            <Row key={n} style={{ justifyContent: "space-between" }}>
              <P small style={{ flex: 1 }}>{i.name} × {i.qty}</P>
              <P small>{formatINR(i.totalPaise)}</P>
            </Row>
          ))}
        </Card>
      ))}
    </Screen>
  );
}
