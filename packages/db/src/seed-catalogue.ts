/**
 * Phase 4 seed: GST rate table, product master and two tenants' catalogues with batches
 * and stock. Expiry dates are relative to today so the expiry screens always have work.
 *
 * GST RATES ARE SAMPLE DATA based on the September 2025 rationalisation. A chartered
 * accountant must review the table before any commercial use.
 */
import { productMatchKey } from "@smartexpiry/shared";
import type { Tx } from "./index.js";
import type { UnitOfMeasure } from "./generated/client.js";

const DAY = 86_400_000;
/** Today + n days as a UTC date (Postgres DATE has no time zone). */
function day(n: number): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + n));
}
const date = (s: string) => new Date(`${s}T00:00:00Z`);

const RATE_REFORM = "2025-09-22";
const TAX_RATES: { hsn: string; desc: string; rate: number; cess?: number; from?: string; to?: string }[] = [
  { hsn: "0401", desc: "Milk and cream, not concentrated", rate: 0 },
  { hsn: "0403", desc: "Curd, yoghurt, buttermilk (pre-packaged)", rate: 5 },
  { hsn: "0405", desc: "Butter and other milk fats", rate: 12, from: "2017-07-01", to: "2025-09-21" },
  { hsn: "0405", desc: "Butter and other milk fats", rate: 5 },
  { hsn: "0406", desc: "Cheese", rate: 5 },
  { hsn: "04061000", desc: "Fresh cheese including paneer", rate: 0 },
  { hsn: "0702", desc: "Tomatoes, fresh", rate: 0 },
  { hsn: "0803", desc: "Bananas, fresh", rate: 0 },
  { hsn: "1101", desc: "Wheat flour (pre-packaged, labelled)", rate: 5 },
  { hsn: "1512", desc: "Sunflower and safflower oil", rate: 5 },
  { hsn: "1902", desc: "Pasta and noodles", rate: 12, from: "2017-07-01", to: "2025-09-21" },
  { hsn: "1902", desc: "Pasta and noodles", rate: 5 },
  { hsn: "1905", desc: "Biscuits, cakes and other bakers' wares", rate: 18, from: "2017-07-01", to: "2025-09-21" },
  { hsn: "1905", desc: "Biscuits, cakes and other bakers' wares", rate: 5 },
  { hsn: "19059010", desc: "Bread", rate: 0 },
  { hsn: "2106", desc: "Namkeen, bhujia and food preparations n.e.s.", rate: 5 },
  { hsn: "2202", desc: "Aerated waters with added sugar", rate: 28, cess: 12, from: "2017-07-01", to: "2025-09-21" },
  { hsn: "2202", desc: "Aerated waters with added sugar", rate: 40 },
  { hsn: "2501", desc: "Salt", rate: 0 },
  { hsn: "3306", desc: "Preparations for oral hygiene (toothpaste)", rate: 18, from: "2017-07-01", to: "2025-09-21" },
  { hsn: "3306", desc: "Preparations for oral hygiene (toothpaste)", rate: 5 },
  { hsn: "3402", desc: "Washing and cleaning preparations", rate: 18 },
];

interface SeedProduct {
  key: string; gtin: string | null; name: string; brand: string; category: string; hsn: string;
  uom?: UnitOfMeasure; net: string | null; shelf: number;
}

const PRODUCTS: SeedProduct[] = [
  { key: "milk", gtin: "8901262150040", name: "Amul Taaza Toned Milk", brand: "Amul", category: "Dairy", hsn: "0401", net: "500 ml", shelf: 3 },
  { key: "goodday", gtin: "8901063010147", name: "Britannia Good Day Cashew", brand: "Britannia", category: "Biscuits", hsn: "19053100", net: "200 g", shelf: 180 },
  { key: "atta", gtin: "8901725181222", name: "Aashirvaad Shudh Chakki Atta", brand: "Aashirvaad", category: "Staples", hsn: "1101", net: "5 kg", shelf: 90 },
  { key: "salt", gtin: "8904043901015", name: "Tata Salt Iodised", brand: "Tata", category: "Staples", hsn: "2501", net: "1 kg", shelf: 730 },
  { key: "maggi", gtin: "8901058000290", name: "Maggi 2-Minute Masala Noodles", brand: "Nestlé", category: "Instant food", hsn: "1902", net: "280 g", shelf: 270 },
  { key: "butter", gtin: "8901262010016", name: "Amul Butter Pasteurised", brand: "Amul", category: "Dairy", hsn: "0405", net: "100 g", shelf: 180 },
  { key: "dahi", gtin: "8906002480128", name: "Mother Dairy Classic Dahi", brand: "Mother Dairy", category: "Dairy", hsn: "0403", net: "400 g", shelf: 7 },
  { key: "oil", gtin: "8906007280105", name: "Fortune Sunlite Sunflower Oil", brand: "Fortune", category: "Edible oil", hsn: "1512", net: "1 L", shelf: 270 },
  { key: "parle", gtin: "8901719110016", name: "Parle-G Gold Biscuits", brand: "Parle", category: "Biscuits", hsn: "19053100", net: "1 kg", shelf: 180 },
  { key: "bhujia", gtin: "8904004400250", name: "Haldiram's Aloo Bhujia", brand: "Haldiram's", category: "Snacks", hsn: "2106", net: "400 g", shelf: 120 },
  { key: "coke", gtin: "8901764012273", name: "Coca-Cola PET", brand: "Coca-Cola", category: "Beverages", hsn: "2202", net: "750 ml", shelf: 180 },
  { key: "colgate", gtin: "8901314010322", name: "Colgate Strong Teeth", brand: "Colgate", category: "Personal care", hsn: "3306", net: "200 g", shelf: 730 },
  { key: "surf", gtin: "8901030789519", name: "Surf Excel Easy Wash", brand: "Surf Excel", category: "Home care", hsn: "3402", net: "1 kg", shelf: 1095 },
  { key: "bread", gtin: "8901063142145", name: "Britannia 100% Whole Wheat Bread", brand: "Britannia", category: "Bakery", hsn: "19059010", net: "400 g", shelf: 5 },
  { key: "paneer", gtin: "8901552000123", name: "Nandini Fresh Paneer", brand: "Nandini", category: "Dairy", hsn: "04061000", net: "200 g", shelf: 7 },
  // Loose produce: no global barcode, sold by weight with a store PLU.
  { key: "tomato", gtin: null, name: "Tomato", brand: "Farm fresh", category: "Vegetables", hsn: "0702", uom: "KG", net: null, shelf: 7 },
  { key: "banana", gtin: null, name: "Banana Robusta", brand: "Farm fresh", category: "Fruits", hsn: "0803", uom: "KG", net: null, shelf: 5 },
];

/** Price in rupees; batches as [batchNo, expiry offset in days, {storeCode: qty}]. */
type SeedListing = { price: number; mrp?: number; cost?: number; plu?: string; reorder?: number; batches: [string, number | null, Record<string, number>][] };

const FRESHMART: Record<string, SeedListing> = {
  milk: { price: 28, mrp: 28, cost: 25, reorder: 40, batches: [["TZ2611A", 1, { KRM: 4, IND: 6 }], ["TZ2611B", 3, { KRM: 36, IND: 24 }]] },
  goodday: { price: 40, mrp: 40, cost: 33, reorder: 24, batches: [["GD24K19", 64, { KRM: 48 }], ["GD24L02", 121, { KRM: 60, IND: 40 }]] },
  atta: { price: 285, mrp: 299, cost: 252, reorder: 10, batches: [["AT0925", 52, { KRM: 22, IND: 15 }]] },
  salt: { price: 28, mrp: 28, cost: 23, batches: [["TS2509", 610, { KRM: 80, IND: 60 }]] },
  maggi: { price: 56, mrp: 56, cost: 47, reorder: 30, batches: [["MG25H11", 12, { KRM: 18 }], ["MG25K02", 190, { KRM: 72, IND: 50 }]] },
  butter: { price: 62, mrp: 62, cost: 55, batches: [["AB2510", 9, { KRM: 14 }], ["AB2511", 41, { KRM: 30, IND: 20 }]] },
  dahi: { price: 50, mrp: 50, cost: 42, reorder: 20, batches: [["MD1129", -1, { KRM: 3 }], ["MD1201", 4, { KRM: 18, IND: 12 }]] },
  oil: { price: 165, mrp: 180, cost: 148, batches: [["FS2508", 150, { KRM: 25, IND: 18 }]] },
  parle: { price: 150, mrp: 150, cost: 128, batches: [["PG25J07", 95, { KRM: 20 }]] },
  bhujia: { price: 110, mrp: 115, cost: 92, batches: [["HB2510", 28, { KRM: 16, IND: 10 }]] },
  coke: { price: 40, mrp: 40, cost: 32, batches: [["CC25K14", 120, { KRM: 48, IND: 36 }]] },
  colgate: { price: 125, mrp: 132, cost: 104, batches: [["CS2507", 540, { KRM: 30 }]] },
  surf: { price: 140, mrp: 145, cost: 118, batches: [["SE2506", 900, { KRM: 24, IND: 20 }]] },
  bread: { price: 55, mrp: 55, cost: 46, reorder: 15, batches: [["BB1201", 2, { KRM: 12, IND: 10 }]] },
  paneer: { price: 95, mrp: 95, cost: 82, batches: [["NP1130", 5, { KRM: 10 }]] },
  tomato: { price: 40, cost: 28, plu: "00176", batches: [["LOT-1201", 6, { KRM: 42.5, IND: 30 }]] },
  banana: { price: 60, cost: 41, plu: "00183", batches: [["LOT-1130", 3, { KRM: 25.75 }]] },
};

const ANNAPOORNA: Record<string, SeedListing> = {
  milk: { price: 28, mrp: 28, cost: 25, batches: [["TZ2611C", 2, { RSP: 30 }]] },
  maggi: { price: 56, mrp: 56, cost: 46, batches: [["MG25K05", 200, { RSP: 40, GDP: 25 }]] },
  salt: { price: 27, mrp: 28, cost: 22, batches: [["TS2510", 640, { RSP: 50 }]] },
  oil: { price: 165, mrp: 180, cost: 147, batches: [["FS2509", 160, { RSP: 20, GDP: 15 }]] },
  tomato: { price: 40, cost: 27, batches: [["LOT-1202", 5, { RSP: 35 }]] },
};

async function seedListings(tx: Tx, tenantId: string, listings: Record<string, SeedListing>, products: Map<string, { id: string; shelf: number }>, actorId: string) {
  const stores = await tx.store.findMany({ where: { tenantId }, include: { locations: true } });
  const shopFloor = new Map(stores.map((s) => [s.code, s.locations.find((l) => l.kind === "SHOP_FLOOR")!.id]));
  for (const [key, l] of Object.entries(listings)) {
    const product = products.get(key)!;
    const tp = await tx.tenantProduct.create({
      data: {
        tenantId, productId: product.id, sku: key.toUpperCase(), plu: l.plu ?? null, sellPaise: l.price * 100,
        mrpPaise: l.mrp ? l.mrp * 100 : null, costPaise: l.cost ? l.cost * 100 : null, reorderLevel: l.reorder ?? null,
      },
    });
    for (const [batchNo, offset, perStore] of l.batches) {
      const total = Object.values(perStore).reduce((a, b) => a + b, 0);
      const expiry = offset === null ? null : day(offset);
      const batch = await tx.batch.create({
        data: {
          tenantId, tenantProductId: tp.id, batchNo, expiryDate: expiry,
          mfgDate: expiry ? new Date(expiry.getTime() - product.shelf * DAY) : null,
          receivedQty: total, costPaise: l.cost ? l.cost * 100 : null, createdBy: actorId,
          createdAt: new Date(Date.now() - 3 * DAY),
        },
      });
      for (const [store, qty] of Object.entries(perStore)) {
        const locationId = shopFloor.get(store)!;
        await tx.stockLevel.create({ data: { tenantId, batchId: batch.id, locationId, qty } });
        await tx.stockMovement.create({
          data: { tenantId, batchId: batch.id, locationId, type: "RECEIPT", qty, refType: "OPENING", refId: batch.id, actorId, at: new Date(Date.now() - 3 * DAY) },
        });
      }
    }
  }
}

/** The GST rate table (sample data: a chartered accountant must review it). Also loaded by the production bootstrap. */
export async function seedTaxRates(tx: Tx): Promise<number> {
  for (const r of TAX_RATES) {
    await tx.taxRate.create({
      data: {
        hsnCode: r.hsn, description: r.desc, ratePct: r.rate, cessPct: r.cess ?? 0,
        effectiveFrom: date(r.from ?? RATE_REFORM), effectiveTo: r.to ? date(r.to) : null,
      },
    });
  }
  return TAX_RATES.length;
}

export async function seedCatalogue(tx: Tx, superAdminId: string) {
  await seedTaxRates(tx);
  const products = new Map<string, { id: string; shelf: number }>();
  for (const p of PRODUCTS) {
    const row = await tx.product.create({
      data: {
        gtin: p.gtin ? p.gtin.padStart(14, "0") : null, name: `${p.name}${p.net ? ` ${p.net}` : ""}`, brand: p.brand, category: p.category,
        hsnCode: p.hsn, uom: p.uom ?? "PCS", netQuantity: p.net, typicalShelfLifeDays: p.shelf, isVerified: true,
        matchKey: productMatchKey({ brand: p.brand, name: p.name, netQuantity: p.net }),
      },
    });
    products.set(p.key, { id: row.id, shelf: p.shelf });
  }
  const tenants = await tx.tenant.findMany({ include: { roles: { where: { role: "RETAILER_ADMIN" } } } });
  const fresh = tenants.find((t) => t.legalName.startsWith("FreshMart"))!;
  const anna = tenants.find((t) => t.legalName.startsWith("Annapoorna"))!;
  await seedListings(tx, fresh.id, FRESHMART, products, fresh.roles[0]?.userId ?? superAdminId);
  await seedListings(tx, anna.id, ANNAPOORNA, products, anna.roles[0]?.userId ?? superAdminId);
}
