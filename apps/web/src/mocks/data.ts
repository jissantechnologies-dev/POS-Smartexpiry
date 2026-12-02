/**
 * Sample data for the Phase 2 UI. Every record here is an example, shaped like the
 * Phase 1 schema. Phase 3 replaces this module with real API calls; components only
 * see it through the TanStack Query hooks in `lib/queries.ts`.
 *
 * GST rates are sample values for UI only. The real rate table comes from the
 * HSN master and must be validated by a chartered accountant before launch.
 */

/** Date `offset` days from today as YYYY-MM-DD (local). Keeps sample expiries relative to "now". */
export function day(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${dd}`;
}

export type Role =
  | "SUPER_ADMIN"
  | "RETAILER_ADMIN"
  | "STORE_MANAGER"
  | "CASHIER"
  | "INVENTORY_MANAGER"
  | "SUPPLIER"
  | "CUSTOMER";

export interface DemoUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  tenant?: string;
  store?: string;
}

export const DEMO_USERS: DemoUser[] = [
  { id: "u-sa", name: "Ananya Rao", email: "ananya@smartexpiry.in", role: "SUPER_ADMIN" },
  { id: "u-ra", name: "Vikram Shetty", email: "vikram@freshmartstores.in", role: "RETAILER_ADMIN", tenant: "FreshMart Stores Pvt Ltd" },
  { id: "u-sm", name: "Lakshmi Narayan", email: "lakshmi@freshmartstores.in", role: "STORE_MANAGER", tenant: "FreshMart Stores Pvt Ltd", store: "Koramangala" },
  { id: "u-ca", name: "Ravi Kumar", email: "ravi.k@freshmartstores.in", role: "CASHIER", tenant: "FreshMart Stores Pvt Ltd", store: "Koramangala" },
  { id: "u-im", name: "Farhan Ali", email: "farhan@freshmartstores.in", role: "INVENTORY_MANAGER", tenant: "FreshMart Stores Pvt Ltd", store: "Koramangala" },
  { id: "u-cu", name: "Priya Menon", email: "+91 98450 12345", role: "CUSTOMER" },
];

export const ROLE_LABEL: Record<Role, string> = {
  SUPER_ADMIN: "Super Admin",
  RETAILER_ADMIN: "Retailer Admin",
  STORE_MANAGER: "Store Manager",
  CASHIER: "Cashier",
  INVENTORY_MANAGER: "Inventory Manager",
  SUPPLIER: "Supplier",
  CUSTOMER: "Customer",
};

/* ------------------------------------------------------------------ products */

export interface Batch {
  id: string;
  batchNo: string;
  expiryDate: string | null;
  availableQty: number;
}

export interface Product {
  id: string;
  gtin: string;
  name: string;
  brand: string;
  category: string;
  uom: "PCS" | "KG";
  hsn: string;
  gstPct: number;
  /** MRP-inclusive selling price in paise. */
  price: number;
  batches: Batch[];
}

export const PRODUCTS: Product[] = [
  { id: "p1", gtin: "8901262150040", name: "Amul Taaza Toned Milk 500 ml", brand: "Amul", category: "Dairy", uom: "PCS", hsn: "0401", gstPct: 0, price: 2800,
    batches: [ { id: "b1a", batchNo: "TZ2611A", expiryDate: day(1), availableQty: 4 }, { id: "b1b", batchNo: "TZ2611B", expiryDate: day(3), availableQty: 36 } ] },
  { id: "p2", gtin: "8901063010147", name: "Britannia Good Day Cashew 200 g", brand: "Britannia", category: "Biscuits", uom: "PCS", hsn: "1905", gstPct: 5, price: 4000,
    batches: [ { id: "b2a", batchNo: "GD24K19", expiryDate: day(64), availableQty: 48 }, { id: "b2b", batchNo: "GD24L02", expiryDate: day(121), availableQty: 60 } ] },
  { id: "p3", gtin: "8901725181222", name: "Aashirvaad Shudh Chakki Atta 5 kg", brand: "Aashirvaad", category: "Staples", uom: "PCS", hsn: "1101", gstPct: 5, price: 28500,
    batches: [ { id: "b3a", batchNo: "AT0925", expiryDate: day(52), availableQty: 22 } ] },
  { id: "p4", gtin: "8904043901015", name: "Tata Salt Iodised 1 kg", brand: "Tata", category: "Staples", uom: "PCS", hsn: "2501", gstPct: 0, price: 2800,
    batches: [ { id: "b4a", batchNo: "TS2410", expiryDate: day(540), availableQty: 120 } ] },
  { id: "p5", gtin: "8901058000290", name: "Maggi 2-Minute Masala Noodles 280 g", brand: "Nestlé", category: "Instant food", uom: "PCS", hsn: "1902", gstPct: 5, price: 5600,
    batches: [ { id: "b5a", batchNo: "L4421", expiryDate: day(118), availableQty: 74 } ] },
  { id: "p6", gtin: "8901262010016", name: "Amul Butter Pasteurised 100 g", brand: "Amul", category: "Dairy", uom: "PCS", hsn: "0405", gstPct: 5, price: 6200,
    batches: [ { id: "b6a", batchNo: "AB2610", expiryDate: day(-1), availableQty: 3 }, { id: "b6b", batchNo: "AB2611", expiryDate: day(6), availableQty: 18 }, { id: "b6c", batchNo: "AB2612", expiryDate: day(40), availableQty: 30 } ] },
  { id: "p7", gtin: "8906002480128", name: "Mother Dairy Classic Dahi 400 g", brand: "Mother Dairy", category: "Dairy", uom: "PCS", hsn: "0403", gstPct: 5, price: 5000,
    batches: [ { id: "b7a", batchNo: "MD1129", expiryDate: day(0), availableQty: 6 }, { id: "b7b", batchNo: "MD1201", expiryDate: day(5), availableQty: 24 } ] },
  { id: "p8", gtin: "8906007280105", name: "Fortune Sunlite Sunflower Oil 1 L", brand: "Fortune", category: "Edible oil", uom: "PCS", hsn: "1512", gstPct: 5, price: 16500,
    batches: [ { id: "b8a", batchNo: "FS2408", expiryDate: day(210), availableQty: 40 } ] },
  { id: "p9", gtin: "8901719110016", name: "Parle-G Gold Biscuits 1 kg", brand: "Parle", category: "Biscuits", uom: "PCS", hsn: "1905", gstPct: 5, price: 15000,
    batches: [ { id: "b9a", batchNo: "PG2410", expiryDate: day(150), availableQty: 35 } ] },
  { id: "p10", gtin: "8904004400250", name: "Haldiram's Aloo Bhujia 400 g", brand: "Haldiram's", category: "Snacks", uom: "PCS", hsn: "2106", gstPct: 5, price: 11000,
    batches: [ { id: "b10a", batchNo: "HB0911", expiryDate: day(12), availableQty: 15 }, { id: "b10b", batchNo: "HB1014", expiryDate: day(98), availableQty: 40 } ] },
  { id: "p11", gtin: "8901764012273", name: "Coca-Cola 750 ml PET", brand: "Coca-Cola", category: "Beverages", uom: "PCS", hsn: "2202", gstPct: 40, price: 4000,
    batches: [ { id: "b11a", batchNo: "KO2410C", expiryDate: day(88), availableQty: 50 } ] },
  { id: "p12", gtin: "8901314010322", name: "Colgate Strong Teeth 200 g", brand: "Colgate", category: "Personal care", uom: "PCS", hsn: "3306", gstPct: 5, price: 12500,
    batches: [ { id: "b12a", batchNo: "CS4417", expiryDate: day(620), availableQty: 44 } ] },
  { id: "p13", gtin: "8901030789519", name: "Surf Excel Easy Wash 1 kg", brand: "Surf Excel", category: "Home care", uom: "PCS", hsn: "3402", gstPct: 18, price: 14000,
    batches: [ { id: "b13a", batchNo: "SE2409", expiryDate: day(700), availableQty: 25 } ] },
  { id: "p14", gtin: "8901063142145", name: "Britannia 100% Whole Wheat Bread 400 g", brand: "Britannia", category: "Bakery", uom: "PCS", hsn: "1905", gstPct: 0, price: 5500,
    batches: [ { id: "b14a", batchNo: "BR1130", expiryDate: day(2), availableQty: 12 }, { id: "b14b", batchNo: "BR1201", expiryDate: day(4), availableQty: 20 } ] },
  { id: "p15", gtin: "8901552000123", name: "Nandini Fresh Paneer 200 g", brand: "Nandini", category: "Dairy", uom: "PCS", hsn: "0406", gstPct: 0, price: 9500,
    batches: [ { id: "b15a", batchNo: "NP1128", expiryDate: day(2), availableQty: 9 } ] },
  { id: "p16", gtin: "2000000000176", name: "Tomato (loose)", brand: "Farm fresh", category: "Vegetables", uom: "KG", hsn: "0702", gstPct: 0, price: 4000,
    batches: [ { id: "b16a", batchNo: "VEG-1201", expiryDate: day(4), availableQty: 42.5 } ] },
  { id: "p17", gtin: "2000000000183", name: "Banana Robusta (loose)", brand: "Farm fresh", category: "Fruits", uom: "KG", hsn: "0803", gstPct: 0, price: 6000,
    batches: [ { id: "b17a", batchNo: "FRT-1130", expiryDate: day(3), availableQty: 28 } ] },
];

/* ------------------------------------------------------------- retailer view */

export interface StoreSummary {
  code: string;
  name: string;
  city: string;
  salesToday: number; // paise
  bills: number;
  nearExpiryValue: number; // paise
}

export const STORES: StoreSummary[] = [
  { code: "KRM", name: "Koramangala", city: "Bengaluru", salesToday: 18642000, bills: 612, nearExpiryValue: 3874000 },
  { code: "IND", name: "Indiranagar", city: "Bengaluru", salesToday: 15218000, bills: 488, nearExpiryValue: 2215000 },
  { code: "WFD", name: "Whitefield", city: "Bengaluru", salesToday: 12904000, bills: 431, nearExpiryValue: 4630000 },
  { code: "JPN", name: "JP Nagar", city: "Bengaluru", salesToday: 9876000, bills: 356, nearExpiryValue: 1342000 },
  { code: "HSR", name: "HSR Layout", city: "Bengaluru", salesToday: 8410000, bills: 301, nearExpiryValue: 980000 },
];

/** Last 14 days of tenant sales, paise. Index 13 = today. */
export const SALES_14D: { date: string; sales: number }[] = [
  612, 584, 590, 655, 702, 811, 798, 603, 577, 621, 648, 690, 842, 650.5,
].map((k, i) => ({ date: day(i - 13), sales: Math.round(k * 1000 * 100) }));

export interface ExpiringBatch {
  product: string;
  batchNo: string;
  store: string;
  expiryDate: string;
  qty: number;
  value: number; // paise at cost
  supplier: string;
}

export const EXPIRING_BATCHES: ExpiringBatch[] = [
  { product: "Amul Butter Pasteurised 100 g", batchNo: "AB2610", store: "Koramangala", expiryDate: day(-1), qty: 3, value: 16800, supplier: "Kaveri Dairy Distributors" },
  { product: "Mother Dairy Classic Dahi 400 g", batchNo: "MD1129", store: "Koramangala", expiryDate: day(0), qty: 6, value: 25200, supplier: "Kaveri Dairy Distributors" },
  { product: "Amul Taaza Toned Milk 500 ml", batchNo: "TZ2611A", store: "Koramangala", expiryDate: day(1), qty: 4, value: 10400, supplier: "Kaveri Dairy Distributors" },
  { product: "Nandini Fresh Paneer 200 g", batchNo: "NP1128", store: "Whitefield", expiryDate: day(2), qty: 9, value: 76500, supplier: "KMF Nandini" },
  { product: "Britannia Whole Wheat Bread 400 g", batchNo: "BR1130", store: "Indiranagar", expiryDate: day(2), qty: 12, value: 57600, supplier: "Sri Venkateshwara Agencies" },
  { product: "Banana Robusta (loose)", batchNo: "FRT-1130", store: "Whitefield", expiryDate: day(3), qty: 28, value: 117600, supplier: "Hosur Farm Collective" },
  { product: "Amul Butter Pasteurised 100 g", batchNo: "AB2611", store: "JP Nagar", expiryDate: day(6), qty: 18, value: 100800, supplier: "Kaveri Dairy Distributors" },
  { product: "Haldiram's Aloo Bhujia 400 g", batchNo: "HB0911", store: "HSR Layout", expiryDate: day(12), qty: 15, value: 132000, supplier: "Sri Venkateshwara Agencies" },
];

export const LOW_STOCK = [
  { product: "Aashirvaad Shudh Chakki Atta 5 kg", store: "Koramangala", qty: 22, reorder: 30 },
  { product: "Amul Taaza Toned Milk 500 ml", store: "HSR Layout", qty: 14, reorder: 40 },
  { product: "Fortune Sunlite Sunflower Oil 1 L", store: "JP Nagar", qty: 8, reorder: 20 },
];

export const RETAILER_KPIS = {
  salesToday: 65050000,
  salesYesterday: 84200000,
  billsToday: 2188,
  avgBill: 29730,
  nearExpiry7dValue: 13041000,
  nearExpiryBatches: 46,
  wastageMonth: 1846000,
  wastageLastMonth: 2732000,
  linkedCustomers: 4812,
  remindersSent7d: 9364,
};

/* ------------------------------------------------------------ platform view */

export interface TenantRow {
  id: string;
  name: string;
  city: string;
  offering: "Integration" | "Smart POS" | "Both";
  tier: "Pilot" | "Shared" | "Enterprise";
  plan: string;
  stores: number;
  status: "Active" | "Trial" | "Pending approval" | "Past due" | "Suspended";
  mrr: number; // paise
  joined: string;
}

export const TENANTS: TenantRow[] = [
  { id: "t1", name: "FreshMart Stores Pvt Ltd", city: "Bengaluru", offering: "Smart POS", tier: "Shared", plan: "Retail", stores: 5, status: "Active", mrr: 869500, joined: day(-210) },
  { id: "t2", name: "Annapoorna Supermarket", city: "Coimbatore", offering: "Integration", tier: "Shared", plan: "Connect", stores: 3, status: "Active", mrr: 299700, joined: day(-160) },
  { id: "t3", name: "Daily Needs Hypermart", city: "Pune", offering: "Both", tier: "Enterprise", plan: "Enterprise", stores: 28, status: "Active", mrr: 6200000, joined: day(-95) },
  { id: "t4", name: "Sri Lakshmi Provision Stores", city: "Mysuru", offering: "Smart POS", tier: "Pilot", plan: "Pilot", stores: 1, status: "Trial", mrr: 0, joined: day(-18) },
  { id: "t5", name: "Green Basket Organics", city: "Hyderabad", offering: "Integration", tier: "Shared", plan: "Connect", stores: 2, status: "Past due", mrr: 199800, joined: day(-130) },
  { id: "t6", name: "Kochi Fresh Mart", city: "Kochi", offering: "Smart POS", tier: "Pilot", plan: "Pilot", stores: 1, status: "Pending approval", mrr: 0, joined: day(-1) },
  { id: "t7", name: "Metro Value Bazaar", city: "Ahmedabad", offering: "Integration", tier: "Shared", plan: "Connect", stores: 6, status: "Active", mrr: 599400, joined: day(-70) },
];

export const PLATFORM_KPIS = {
  activeRetailers: 42,
  pending: 3,
  stores: 186,
  mrr: 31450000,
  mrrPrev: 28900000,
  customers: 58210,
  customersNew7d: 1904,
  reminders24h: 12877,
  deliveryRate: 0.982,
};

/** Monthly recurring revenue, last 12 months, paise. */
export const MRR_12M = [118, 131, 142, 158, 171, 186, 203, 221, 247, 266, 289, 314.5].map((k, i) => {
  const d = new Date();
  d.setMonth(d.getMonth() - (11 - i));
  return { month: d.toLocaleString("en-IN", { month: "short" }), mrr: Math.round(k * 1000 * 100) };
});

export interface IntegrationRow {
  id: string;
  tenant: string;
  connection: string;
  lastEventMins: number;
  successRate: number;
  backlog: number;
  state: "Healthy" | "Degraded" | "Down";
}

export const INTEGRATIONS: IntegrationRow[] = [
  { id: "i1", tenant: "Annapoorna Supermarket", connection: "Marg ERP · RS Puram", lastEventMins: 1, successRate: 0.998, backlog: 0, state: "Healthy" },
  { id: "i2", tenant: "Daily Needs Hypermart", connection: "Custom POS webhook", lastEventMins: 0, successRate: 0.991, backlog: 12, state: "Healthy" },
  { id: "i3", tenant: "Metro Value Bazaar", connection: "GoFrugal · Navrangpura", lastEventMins: 14, successRate: 0.942, backlog: 318, state: "Degraded" },
  { id: "i4", tenant: "Green Basket Organics", connection: "Tally export poller", lastEventMins: 236, successRate: 0.0, backlog: 1290, state: "Down" },
];

export const AUDIT_EVENTS = [
  { at: "10:42", actor: "Lakshmi Narayan", tenant: "FreshMart", action: "Corrected expiry of batch MD1201 from 07 Dec to 06 Dec", kind: "expiry" },
  { at: "10:18", actor: "System", tenant: "Metro Value Bazaar", action: "Webhook retries exhausted for 3 bills; moved to dead-letter queue", kind: "integration" },
  { at: "09:55", actor: "Ananya Rao", tenant: "Platform", action: "Approved retailer Sri Lakshmi Provision Stores", kind: "tenant" },
  { at: "09:31", actor: "Vikram Shetty", tenant: "FreshMart", action: "Changed GST rate override on Parle-G Gold 1 kg", kind: "price" },
  { at: "08:47", actor: "System", tenant: "Platform", action: "Reminder run completed: 4,120 sent, 37 cancelled (items consumed)", kind: "reminder" },
];

/* ------------------------------------------------------------ customer view */

export interface HouseholdItem {
  id: string;
  name: string;
  brand: string;
  purchasedAt: string;
  expiryDate: string | null;
  source: "Retailer batch" | "GS1 scan" | "OCR confirmed" | "Manual";
  store?: string;
  area: "Fridge" | "Pantry" | "Freezer";
  price?: number;
}

export const HOUSEHOLD_ITEMS: HouseholdItem[] = [
  { id: "h1", name: "Mother Dairy Classic Dahi 400 g", brand: "Mother Dairy", purchasedAt: day(-4), expiryDate: day(0), source: "Retailer batch", store: "FreshMart Koramangala", area: "Fridge", price: 5000 },
  { id: "h2", name: "Amul Taaza Toned Milk 500 ml", brand: "Amul", purchasedAt: day(-1), expiryDate: day(1), source: "Retailer batch", store: "FreshMart Koramangala", area: "Fridge", price: 2800 },
  { id: "h3", name: "Nandini Fresh Paneer 200 g", brand: "Nandini", purchasedAt: day(-3), expiryDate: day(2), source: "OCR confirmed", area: "Fridge", price: 9500 },
  { id: "h4", name: "Britannia Whole Wheat Bread", brand: "Britannia", purchasedAt: day(-1), expiryDate: day(3), source: "Retailer batch", store: "FreshMart Koramangala", area: "Pantry", price: 5500 },
  { id: "h5", name: "Amul Butter 100 g", brand: "Amul", purchasedAt: day(-12), expiryDate: day(6), source: "GS1 scan", area: "Fridge", price: 6200 },
  { id: "h6", name: "Haldiram's Aloo Bhujia 400 g", brand: "Haldiram's", purchasedAt: day(-20), expiryDate: day(12), source: "Retailer batch", store: "Annapoorna Supermarket", area: "Pantry", price: 11000 },
  { id: "h7", name: "Maggi Masala Noodles 280 g", brand: "Nestlé", purchasedAt: day(-6), expiryDate: day(118), source: "GS1 scan", area: "Pantry", price: 5600 },
  { id: "h8", name: "Frozen green peas 500 g", brand: "Safal", purchasedAt: day(-30), expiryDate: day(150), source: "Manual", area: "Freezer", price: 9000 },
  { id: "h9", name: "Kissan Mixed Fruit Jam 500 g", brand: "Kissan", purchasedAt: day(-2), expiryDate: null, source: "Manual", area: "Pantry" },
];

export const FAMILY = [
  { name: "Priya Menon", relation: "You · owner", mobile: "+91 98450 12345" },
  { name: "Arjun Menon", relation: "Spouse", mobile: "+91 98450 67890" },
  { name: "Lalitha Menon", relation: "Mother", mobile: "+91 94470 22110" },
];
