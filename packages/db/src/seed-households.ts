/**
 * Phase 8 demo data: the Menon household (Priya and Arjun, Meera invited), linked to FreshMart
 * in the app and to Annapoorna at the till, with linked bills, items added by hand, and two
 * months of use and waste for the summary. Rahul is a second shopper with nothing shared.
 */
import { createHash, randomUUID } from "node:crypto";
import type { Tx } from "./index.js";
import type { ExpirySource, StorageArea, UnitOfMeasure } from "./generated/client.js";

const DAY = 86_400_000;
/** Today in India, as YYYY-MM-DD, plus n days. */
const day = (n: number) => new Date(Date.now() + 330 * 60_000 + n * DAY).toISOString().slice(0, 10);
const date = (n: number) => new Date(`${day(n)}T00:00:00Z`);
const at = (daysAgo: number, hh = 19) => new Date(new Date(`${day(-daysAgo)}T${String(hh).padStart(2, "0")}:15:00+05:30`).getTime());
const hashMobile = (m: string) => createHash("sha256").update(m, "utf8").digest("hex");

export const DEMO_SHOPPERS = { priya: "+919845012345", arjun: "+919845012346", meera: "+919845012347", rahul: "+919845098765" };

async function upsert(tx: Tx, mobile: string, name: string): Promise<string> {
  const [r] = await tx.$queryRaw<{ id: string }[]>`SELECT customer_upsert(${mobile}, ${name}::text) AS id`;
  return r!.id;
}

interface ManualItem {
  name: string; brand?: string; gtin?: string; qty?: number; uom?: UnitOfMeasure; storage: StorageArea;
  expiry: number | null; source?: ExpirySource; price?: number; addedDaysAgo: number; by: "priya" | "arjun"; batch?: string;
}

export async function seedHouseholds(tx: Tx) {
  const priya = await upsert(tx, DEMO_SHOPPERS.priya, "Priya Menon");
  const arjun = await upsert(tx, DEMO_SHOPPERS.arjun, "Arjun Menon");
  const rahul = await upsert(tx, DEMO_SHOPPERS.rahul, "Rahul Iyer");
  const who = { priya, arjun };

  // Priya's first household was created on sign-up; name it and bring Arjun in.
  const home = (await tx.customer.findUniqueOrThrow({ where: { id: priya } })).defaultHouseholdId!;
  await tx.household.update({ where: { id: home }, data: { name: "Menon home", createdAt: at(60) } });
  const arjunOwn = (await tx.customer.findUniqueOrThrow({ where: { id: arjun } })).defaultHouseholdId!;
  await tx.household.delete({ where: { id: arjunOwn } }); // he joined Priya's instead of keeping his own
  await tx.householdMember.create({ data: { householdId: home, customerId: arjun, role: "MEMBER", joinedAt: at(45), remindDays: [1], dailyDigest: true } });
  await tx.customer.update({ where: { id: arjun }, data: { defaultHouseholdId: home } });
  await tx.householdMember.update({ where: { householdId_customerId: { householdId: home, customerId: priya } }, data: { joinedAt: at(60) } });
  await tx.householdInvite.create({
    data: { householdId: home, mobile: DEMO_SHOPPERS.meera, name: "Amma", householdName: "Menon home", inviterName: "Priya Menon", invitedBy: priya, createdAt: at(1), expiresAt: date(6) },
  });

  // Consent: FreshMart in the app 20 days ago; Annapoorna at the RS Puram till 12 days ago.
  const fresh = await tx.tenant.findFirstOrThrow({ where: { legalName: { startsWith: "FreshMart" } }, include: { stores: true } });
  const anna = await tx.tenant.findFirstOrThrow({ where: { legalName: { startsWith: "Annapoorna" } }, include: { stores: true } });
  const karthik = await tx.user.findFirstOrThrow({ where: { email: "karthik@annapoorna.in" } });
  await tx.retailerConsent.create({ data: { customerId: priya, tenantId: fresh.id, channel: "APP", grantedAt: at(20) } });
  await tx.retailerConsent.create({
    data: { customerId: priya, tenantId: anna.id, channel: "POS_OTP", grantedBy: karthik.id, storeId: anna.stores.find((s) => s.code === "RSP")!.id, grantedAt: at(12) },
  });
  await tx.consentEvent.createMany({
    data: [
      { customerId: priya, mobileHash: hashMobile(DEMO_SHOPPERS.priya), tenantId: fresh.id, action: "GRANTED", channel: "APP", actorType: "CUSTOMER", actorId: priya, at: at(20) },
      { customerId: priya, mobileHash: hashMobile(DEMO_SHOPPERS.priya), tenantId: anna.id, action: "GRANTED", channel: "POS_OTP", actorType: "STAFF", actorId: karthik.id, at: at(12) },
    ],
  });

  // FreshMart bills with her number join the household with the batch expiry. (Annapoorna's
  // imported bills are linked when the integration worker processes them.)
  const bills = await tx.sale.findMany({ where: { tenantId: fresh.id, customerMobile: DEMO_SHOPPERS.priya }, select: { id: true } });
  for (const b of bills) await tx.$queryRaw`SELECT app_link_sale(${b.id}::uuid, ${priya}::uuid, false)`;
  await tx.householdItem.updateMany({ where: { householdId: home, saleId: { not: null } }, data: { addedBy: null } });

  const maggi = await tx.product.findUnique({ where: { gtin: "08901058000290" } });
  const dahi = await tx.product.findUnique({ where: { gtin: "08906002480128" } });
  const manual: ManualItem[] = [
    { name: "Maggi 2-Minute Masala Noodles 280 g", brand: "Nestlé", gtin: maggi?.gtin ?? undefined, storage: "PANTRY", expiry: 118, source: "GS1", batch: "MG25K05", price: 5600, addedDaysAgo: 9, by: "priya" },
    { name: "Mother Dairy Classic Dahi 400 g", brand: "Mother Dairy", gtin: dahi?.gtin ?? undefined, storage: "FRIDGE", expiry: 2, source: "OCR_CONFIRMED", price: 5000, addedDaysAgo: 3, by: "arjun" },
    { name: "Aashirvaad Atta 5 kg", brand: "Aashirvaad", storage: "PANTRY", expiry: 64, source: "MANUAL", price: 27500, addedDaysAgo: 16, by: "priya" },
    { name: "Whole wheat bread", brand: "Modern", storage: "PANTRY", expiry: -1, source: "OCR_CONFIRMED", price: 5500, addedDaysAgo: 5, by: "arjun" },
    { name: "Homemade ghee (from Amma)", storage: "PANTRY", expiry: null, addedDaysAgo: 2, by: "priya" },
    { name: "Frozen green peas 500 g", brand: "Safal", storage: "FREEZER", expiry: 150, source: "MANUAL", price: 9000, addedDaysAgo: 20, by: "arjun" },
    { name: "Spinach (palak)", qty: 0.25, uom: "KG", storage: "FRIDGE", expiry: 0, source: "MANUAL", price: 1500, addedDaysAgo: 1, by: "priya" },
  ];
  for (const m of manual) {
    const item = await tx.householdItem.create({
      data: {
        id: randomUUID(), householdId: home, productId: m.gtin === maggi?.gtin ? maggi?.id : m.gtin === dahi?.gtin ? dahi?.id : null, gtin: m.gtin ?? null,
        name: m.name, brand: m.brand ?? null, batchNo: m.batch ?? null, purchasedAt: at(m.addedDaysAgo, 18),
        expiryDate: m.expiry == null ? null : date(m.expiry), expirySource: m.expiry == null ? null : m.source!,
        qty: m.qty ?? 1, uom: m.uom ?? "PCS", storage: m.storage, pricePaise: m.price ?? null, addedBy: who[m.by], createdAt: at(m.addedDaysAgo, 18),
      },
    });
    await tx.itemEvent.create({ data: { itemId: item.id, householdId: home, kind: "ADDED", qty: m.qty ?? 1, valuePaise: m.price ?? null, actorId: who[m.by], at: at(m.addedDaysAgo, 18) } });
  }

  // Two months of history for the summary: [name, price, days ago used, days left when used, used or thrown away, by]
  const history: [string, number, number, number, "CONSUMED" | "DISCARDED", "priya" | "arjun"][] = [
    ["Amul Taaza Toned Milk 500 ml", 2800, 2, 0, "CONSUMED", "arjun"],
    ["Nandini Fresh Paneer 200 g", 9000, 4, 1, "CONSUMED", "priya"],
    ["Britannia Whole Wheat Bread 400 g", 5000, 6, -2, "DISCARDED", "priya"],
    ["Amul Butter 100 g", 5600, 9, 40, "CONSUMED", "arjun"],
    ["Banana Robusta 1 kg", 6000, 12, 2, "CONSUMED", "priya"],
    ["Coriander bunch", 2000, 14, -3, "DISCARDED", "arjun"],
    ["Mother Dairy Dahi 400 g", 5000, 33, 1, "CONSUMED", "priya"],
    ["Amul Taaza Toned Milk 500 ml", 2800, 36, -1, "DISCARDED", "arjun"],
    ["Haldiram's Aloo Bhujia 400 g", 11000, 40, 60, "CONSUMED", "arjun"],
    ["Tomato 1 kg", 4000, 44, 0, "CONSUMED", "priya"],
  ];
  for (const [name, price, ago, left, kind, by] of history) {
    const item = await tx.householdItem.create({
      data: {
        id: randomUUID(), householdId: home, name, purchasedAt: at(ago + 4, 18), expiryDate: date(-ago + left), expirySource: "MANUAL",
        qty: 1, storage: "FRIDGE", status: kind, statusAt: at(ago), pricePaise: price, addedBy: who[by], createdAt: at(ago + 4, 18),
      },
    });
    await tx.itemEvent.createMany({
      data: [
        { itemId: item.id, householdId: home, kind: "ADDED", qty: 1, valuePaise: price, actorId: who[by], at: at(ago + 4, 18) },
        { itemId: item.id, householdId: home, kind, qty: 1, valuePaise: price, daysLeft: left, actorId: who[by], at: at(ago) },
      ],
    });
  }

  // Rahul keeps a separate household with one item and no shops linked.
  const rahulHome = (await tx.customer.findUniqueOrThrow({ where: { id: rahul } })).defaultHouseholdId!;
  const r = await tx.householdItem.create({
    data: { id: randomUUID(), householdId: rahulHome, name: "Amul Gold Milk 1 L", storage: "FRIDGE", expiryDate: date(1), expirySource: "MANUAL", qty: 1, purchasedAt: at(1), addedBy: rahul },
  });
  await tx.itemEvent.create({ data: { itemId: r.id, householdId: rahulHome, kind: "ADDED", qty: 1, actorId: rahul, at: at(1) } });

  // Phase 9: Priya's reminder settings and a few days of notifications in her inbox. Reminders for
  // everything on the shelf are planned by the API's worker when it starts (items are created "dirty").
  await tx.customer.update({ where: { id: priya }, data: { remindAt: "08:30", quietStart: "22:00", quietEnd: "07:00" } });
  await tx.householdMember.update({ where: { householdId_customerId: { householdId: home, customerId: arjun } }, data: { dailyDigest: true } });
  const inbox: { kind: "REMINDER" | "DIGEST" | "EXPIRY_CORRECTED"; title: string; body: string; daysAgo: number; opened: boolean; item?: string }[] = [
    { kind: "REMINDER", title: "Whole wheat bread expires tomorrow", body: "Use it soon, or tap to mark it used.", daysAgo: 2, opened: false },
    { kind: "DIGEST", title: "3 items to use soon", body: "Nandini Fresh Paneer 200 g (today), Banana Robusta 1 kg (tomorrow), Mother Dairy Dahi 400 g (in 2 days)", daysAgo: 4, opened: true },
    { kind: "REMINDER", title: "Britannia Whole Wheat Bread 400 g expires today", body: "Use it soon, or tap to mark it used.", daysAgo: 8, opened: false },
  ];
  for (const n of inbox) {
    const groupId = randomUUID();
    const sent = at(n.daysAgo, 8);
    const common = { groupId, customerId: priya, householdId: home, kind: n.kind, title: n.title, body: n.body, data: { seeded: true }, createdAt: sent, sentAt: sent };
    await tx.notification.create({ data: { ...common, id: randomUUID(), channel: "IN_APP", provider: "inbox", status: n.opened ? "OPENED" : "SENT", readAt: n.opened ? at(n.daysAgo, 9) : (n.daysAgo > 3 ? at(n.daysAgo, 20) : null), openedAt: n.opened ? at(n.daysAgo, 9) : null } });
    await tx.notification.create({ data: { ...common, id: randomUUID(), channel: "PUSH", provider: "console", providerMsgId: `console-${groupId.slice(0, 8)}`, status: n.opened ? "OPENED" : "DELIVERED", deliveredAt: sent, openedAt: n.opened ? at(n.daysAgo, 9) : null } });
  }

  return { linkedBills: bills.length };
}
