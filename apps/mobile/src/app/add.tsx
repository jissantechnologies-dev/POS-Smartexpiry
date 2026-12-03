import { useEffect, useState } from "react";
import { View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { STORAGE_AREAS, STORAGE_LABEL, rupeesToPaise, type StorageArea } from "@smartexpiry/shared";
import { get, post } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import type { Item, Lookup } from "@/lib/types";
import { DateReader, type DateSource } from "@/components/DateReader";
import { Button, C, Card, Chip, ErrorNote, Field, H2, Loading, Notice, P, Row, Screen } from "@/components/ui";

const UOMS = [["PCS", "Pieces"], ["KG", "kg"], ["L", "Litres"]] as const;

/**
 * UC-06: add an item. The expiry comes from, in order: the GS1 code, a date read from the pack and
 * confirmed, or one typed in. With none, it's saved as "expiry needed": we never make one up.
 */
export default function Add() {
  const { code } = useLocalSearchParams<{ code?: string }>();
  const qc = useQueryClient();
  const lookup = useQuery({ queryKey: ["lookup", code], queryFn: () => get<Lookup>(`/me/lookup?code=${encodeURIComponent(code!)}`), enabled: !!code });

  const [name, setName] = useState("");
  const [brand, setBrand] = useState("");
  const [qty, setQty] = useState("1");
  const [uom, setUom] = useState<string>("PCS");
  const [storage, setStorage] = useState<StorageArea>("PANTRY");
  const [price, setPrice] = useState("");
  const [date, setDate] = useState<{ date: string; source: DateSource | "GS1"; reason: string } | null>(null);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const l = lookup.data;
    if (!l) return;
    setName(l.previous?.name ?? l.product?.name ?? "");
    setBrand(l.previous?.brand ?? l.product?.brand ?? "");
    if (l.product?.uom) setUom(l.product.uom);
    setStorage(l.suggestedStorage);
    const gs1Date = l.gs1?.expiry ?? l.gs1?.bestBefore;
    if (gs1Date) setDate({ date: gs1Date, source: "GS1", reason: l.gs1?.expiry ? "Expiry in the GS1 code" : "Best before in the GS1 code" });
  }, [lookup.data]);

  const save = async () => {
    setBusy(true); setError(null);
    try {
      const n = Number(qty.replace(",", "."));
      const item = await post<Item>("/me/items", {
        ...(code ? { code } : {}),
        name: name.trim(), ...(brand.trim() ? { brand: brand.trim() } : {}),
        qty: Number.isFinite(n) && n > 0 ? n : 1, uom, storage,
        ...(date ? { expiryDate: date.date, expirySource: date.source } : {}),
        ...(price.trim() && Number(price) > 0 ? { pricePaise: rupeesToPaise(Number(price)) } : {}),
      });
      await qc.invalidateQueries({ queryKey: ["items"] });
      router.dismiss();
      router.push(`/item/${item.id}`);
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  if (code && lookup.isPending) return <Loading />;
  const l = lookup.data;

  return (
    <Screen edges={["bottom"]}>
      {l ? (
        <Notice tone={l.product || l.previous ? "green" : "blue"}>
          {l.previous ? "You've had this before; we've filled in what you called it." : l.product ? `Found: ${l.product.name}${l.product.netQuantity ? ` (${l.product.netQuantity})` : ""}` : l.gtin ? "We don't know this barcode yet. Give it a name; next time it'll be filled in." : "That isn't a product barcode. You can still add the item by hand."}
        </Notice>
      ) : null}
      <ErrorNote error={lookup.error} />

      <Field label="What is it?" placeholder="Amul Taaza milk 500 ml" value={name} onChangeText={setName} />
      <Field label="Brand (optional)" value={brand} onChangeText={setBrand} />
      <Row>
        <View style={{ width: 110 }}><Field label="How much" keyboardType="decimal-pad" value={qty} onChangeText={setQty} /></View>
        <Row wrap style={{ flex: 1, paddingTop: 18 }}>
          {UOMS.map(([u, label]) => <Chip key={u} label={label} active={uom === u} onPress={() => setUom(u)} />)}
        </Row>
      </Row>
      <P muted small>Where is it kept?</P>
      <Row wrap>{STORAGE_AREAS.map((a) => <Chip key={a} label={STORAGE_LABEL[a]} active={storage === a} onPress={() => setStorage(a)} />)}</Row>

      <Card>
        <H2>Expiry date</H2>
        {date ? (
          <>
            <P><P style={{ fontWeight: "700" }}>{fmtDate(date.date)}</P> · {date.reason}</P>
            {l?.gs1?.batch ? <P muted small>Batch {l.gs1.batch}</P> : null}
            {!reading ? <Button small kind="secondary" title="Change the date" onPress={() => setReading(true)} /> : null}
          </>
        ) : (
          <P muted>No date yet. Add it now, or save and add it later. It will show as “Expiry needed”.</P>
        )}
        {!date || reading ? (
          <DateReader onConfirm={(d, source, reason) => { setDate({ date: d, source, reason }); setReading(false); }} onCancel={date ? () => setReading(false) : undefined} />
        ) : null}
      </Card>

      <Field label="Price paid, ₹ (optional)" hint="Used for your monthly savings summary" keyboardType="decimal-pad" value={price} onChangeText={setPrice} />
      <ErrorNote error={error} />
      <Button title={date ? "Save" : "Save without a date"} onPress={save} busy={busy} disabled={!name.trim()} />
      <P muted small style={{ color: C.ink3 }}>{code ? `Code ${code.replace(/\x1d/g, "·")}` : "Added by hand"}</P>
    </Screen>
  );
}
