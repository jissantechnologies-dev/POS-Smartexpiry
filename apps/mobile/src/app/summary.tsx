import { useState } from "react";
import { View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { formatINR } from "@smartexpiry/shared";
import { get } from "@/lib/api";
import { fmtMonth, todayIst } from "@/lib/format";
import type { Summary } from "@/lib/types";
import { Button, C, Card, ErrorNote, H1, H2, Loading, P, Row, Screen } from "@/components/ui";

const shift = (ym: string, by: number) => {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y!, m! - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};

/** FR-APP-08: what was used, what was thrown away, and what a reminder likely saved, month by month. */
export default function SummaryScreen() {
  const thisMonth = todayIst().slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const q = useQuery({ queryKey: ["summary", month], queryFn: () => get<Summary>(`/me/summary?month=${month}`) });
  const s = q.data;
  const max = Math.max(1, ...(s?.months ?? []).map((m) => m.consumedPaise + m.wastedPaise));

  return (
    <Screen edges={["bottom"]}>
      <Row style={{ justifyContent: "space-between" }}>
        <Button small kind="secondary" title="‹" onPress={() => setMonth(shift(month, -1))} />
        <H2>{fmtMonth(month)}</H2>
        <Button small kind="secondary" title="›" disabled={month >= thisMonth} onPress={() => setMonth(shift(month, 1))} />
      </Row>
      <ErrorNote error={q.error} />
      {q.isPending ? <Loading /> : null}
      {s ? (
        <>
          <Card style={{ backgroundColor: C.brandSoft, borderColor: C.brandSoft }}>
            <H1>{s.usedPct == null ? "—" : `${s.usedPct}%`}</H1>
            <P>{s.usedPct == null ? "Nothing used or thrown away this month yet." : "of the food you tracked was used rather than thrown away."}</P>
            <P muted small>{s.household.name}</P>
          </Card>
          <Row>
            <Stat label="Used" items={s.consumed.items} paise={s.consumed.valuePaise} />
            <Stat label="Thrown away" items={s.wasted.items} paise={s.wasted.valuePaise} tone={C.red} />
          </Row>
          <Card>
            <P style={{ fontWeight: "600" }}>Saved near expiry: {formatINR(s.savedNearExpiry.valuePaise)}</P>
            <P muted small>{s.savedNearExpiry.items} items used within 3 days of their date, when they were most at risk.</P>
          </Card>
          <Card>
            <H2>Last six months</H2>
            {s.months.map((m) => (
              <View key={m.month} style={{ gap: 2 }}>
                <Row style={{ justifyContent: "space-between" }}>
                  <P small>{fmtMonth(m.month)}</P>
                  <P muted small>{formatINR(m.consumedPaise)} used · {formatINR(m.wastedPaise)} wasted</P>
                </Row>
                <View style={{ flexDirection: "row", height: 8, borderRadius: 4, overflow: "hidden", backgroundColor: C.line }}>
                  <View style={{ width: `${(m.consumedPaise / max) * 100}%`, backgroundColor: C.brand }} />
                  <View style={{ width: `${(m.wastedPaise / max) * 100}%`, backgroundColor: C.red }} />
                </View>
              </View>
            ))}
            <P muted small>Values come from prices on linked bills and prices you entered. Items without a price count in the totals but not the rupees.</P>
          </Card>
        </>
      ) : null}
    </Screen>
  );
}

function Stat({ label, items, paise, tone }: { label: string; items: number; paise: number; tone?: string }) {
  return (
    <Card style={{ flex: 1 }}>
      <P muted small>{label}</P>
      <H2>{formatINR(paise)}</H2>
      <P small style={tone ? { color: tone } : undefined}>{items} {items === 1 ? "item" : "items"}</P>
    </Card>
  );
}
