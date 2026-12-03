/**
 * Roles, permissions and scopes (Phase 1, section 3 "User roles and permissions").
 * The API enforces these; the web app uses the same table to decide what to show.
 */

export const STAFF_ROLES = [
  "SUPER_ADMIN",
  "RETAILER_ADMIN",
  "STORE_MANAGER",
  "CASHIER",
  "INVENTORY_MANAGER",
  "SUPPLIER",
] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const ROLE_LABELS: Record<StaffRole, string> = {
  SUPER_ADMIN: "Super Admin",
  RETAILER_ADMIN: "Retailer Admin",
  STORE_MANAGER: "Store Manager",
  CASHIER: "Cashier",
  INVENTORY_MANAGER: "Inventory Manager",
  SUPPLIER: "Supplier",
};

export type Permission =
  // platform (Super Admin)
  | "platform.tenants.read"
  | "platform.tenants.manage"
  | "platform.subscriptions.manage"
  | "platform.audit.read"
  | "platform.products.manage"
  | "platform.tax.manage"
  // Phase 9: reminder rules and the notification log
  | "platform.notifications.manage"
  // Phase 10: reports (sales parts also need sales.read; store managers see their stores)
  | "reports.read"
  // tenant
  | "tenant.read"
  | "tenant.settings.manage"
  | "subscription.read"
  | "stores.read"
  | "stores.manage"
  | "users.read"
  | "users.manage"
  | "audit.read"
  | "pos.bill"
  // catalogue and stock (Phase 4)
  | "catalogue.read"
  | "catalogue.manage"
  | "products.propose"
  | "batches.manage"
  | "stock.read"
  // inventory and purchasing (Phase 5)
  | "suppliers.read"
  | "suppliers.manage"
  | "purchases.create"
  | "purchases.approve"
  | "goods.receive"
  | "stock.adjust"
  | "transfers.manage"
  | "counts.manage"
  | "alerts.read"
  // retail POS (Phase 6): pos.bill covers billing and own shift; these are for managers
  | "sales.read"
  | "sales.refund"
  | "terminals.manage"
  // integration engine (Phase 7): connections, keys, imports, item mapping, webhooks
  | "integrations.manage";

export const ROLE_PERMISSIONS: Record<StaffRole, readonly Permission[]> = {
  SUPER_ADMIN: [
    "platform.tenants.read", "platform.tenants.manage", "platform.subscriptions.manage", "platform.audit.read",
    "platform.products.manage", "platform.tax.manage", "platform.notifications.manage",
  ],
  RETAILER_ADMIN: [
    "tenant.read", "tenant.settings.manage", "subscription.read", "stores.read", "stores.manage",
    "users.read", "users.manage", "audit.read", "pos.bill",
    "catalogue.read", "catalogue.manage", "products.propose", "batches.manage", "stock.read",
    "suppliers.read", "suppliers.manage", "purchases.create", "purchases.approve", "goods.receive",
    "stock.adjust", "transfers.manage", "counts.manage", "alerts.read",
    "sales.read", "sales.refund", "terminals.manage", "integrations.manage", "reports.read",
  ],
  // Store-scoped: what they can see and manage is limited to their assigned store(s).
  STORE_MANAGER: [
    "tenant.read", "stores.read", "users.read", "users.manage", "pos.bill", "catalogue.read", "batches.manage", "stock.read",
    "suppliers.read", "purchases.create", "purchases.approve", "goods.receive", "stock.adjust", "transfers.manage", "counts.manage", "alerts.read",
    "sales.read", "sales.refund", "terminals.manage", "reports.read",
  ],
  CASHIER: ["tenant.read", "stores.read", "pos.bill", "catalogue.read", "stock.read"],
  // Raises orders and moves stock, but can't approve purchase orders (segregation of duties).
  INVENTORY_MANAGER: [
    "tenant.read", "stores.read", "catalogue.read", "catalogue.manage", "products.propose", "batches.manage", "stock.read",
    "suppliers.read", "suppliers.manage", "purchases.create", "goods.receive", "stock.adjust", "transfers.manage", "counts.manage", "alerts.read", "reports.read",
  ],
  SUPPLIER: ["tenant.read"],
};

/** Which roles each role may grant. Store managers only add counter and stock staff, at their own store. */
export const GRANTABLE_ROLES: Record<StaffRole, readonly StaffRole[]> = {
  SUPER_ADMIN: ["RETAILER_ADMIN"],
  RETAILER_ADMIN: ["RETAILER_ADMIN", "STORE_MANAGER", "CASHIER", "INVENTORY_MANAGER", "SUPPLIER"],
  STORE_MANAGER: ["CASHIER", "INVENTORY_MANAGER"],
  CASHIER: [],
  INVENTORY_MANAGER: [],
  SUPPLIER: [],
};

/** Roles that must be tied to one store; the others apply to the whole tenant. */
export const STORE_SCOPED_ROLES: readonly StaffRole[] = ["STORE_MANAGER", "CASHIER", "INVENTORY_MANAGER"];

export interface RoleAssignment {
  role: StaffRole;
  tenantId: string | null;
  /** null = whole tenant (or platform, for SUPER_ADMIN). */
  storeId: string | null;
}

/** Permissions a user holds in one tenant (or on the platform when tenantId is null). */
export function permissionsFor(assignments: readonly RoleAssignment[], tenantId: string | null): Set<Permission> {
  const out = new Set<Permission>();
  for (const a of assignments) {
    if (a.tenantId !== tenantId) continue;
    for (const p of ROLE_PERMISSIONS[a.role]) out.add(p);
  }
  return out;
}

/**
 * Stores a user may act on in a tenant, for a given permission.
 * Returns "ALL" when any tenant-wide assignment grants it.
 */
export function storeScope(assignments: readonly RoleAssignment[], tenantId: string, permission: Permission): "ALL" | string[] {
  const stores: string[] = [];
  for (const a of assignments) {
    if (a.tenantId !== tenantId || !ROLE_PERMISSIONS[a.role].includes(permission)) continue;
    if (a.storeId === null) return "ALL";
    stores.push(a.storeId);
  }
  return stores;
}

/** Can `granter` (with these assignments) give `role` at `storeId` in `tenantId`? */
export function canGrant(
  assignments: readonly RoleAssignment[],
  tenantId: string,
  role: StaffRole,
  storeId: string | null,
): boolean {
  if (role === "SUPER_ADMIN") return false;
  if (STORE_SCOPED_ROLES.includes(role) !== (storeId !== null)) return false;
  return assignments.some((a) => {
    if (a.tenantId !== tenantId || !GRANTABLE_ROLES[a.role].includes(role)) return false;
    return a.storeId === null || a.storeId === storeId;
  });
}

/** Where each role lands after sign-in. Highest role wins. */
export function homePathFor(roles: readonly StaffRole[]): string {
  if (roles.includes("SUPER_ADMIN")) return "/admin";
  if (roles.some((r) => r === "RETAILER_ADMIN" || r === "STORE_MANAGER" || r === "INVENTORY_MANAGER")) return "/retail";
  if (roles.includes("CASHIER")) return "/pos";
  return "/retail";
}

/* ------------------------------------------------------------ identity formats */

/** Normalises an Indian mobile to +91XXXXXXXXXX, or null if it isn't one. */
export function normalizeIndianMobile(input: string): string | null {
  const digits = input.replace(/\D/g, "");
  const local = digits.length === 12 && digits.startsWith("91") ? digits.slice(2)
    : digits.length === 11 && digits.startsWith("0") ? digits.slice(1)
    : digits;
  return /^[6-9]\d{9}$/.test(local) ? `+91${local}` : null;
}

/** PAN: 5 letters, 4 digits, 1 letter. The 4th letter is the holder type (C company, P person, F firm...). */
export function isValidPan(pan: string): boolean {
  return /^[A-Z]{3}[ABCFGHJLPT][A-Z]\d{4}[A-Z]$/.test(pan.trim().toUpperCase());
}

/** OWASP ASVS L2: at least 12 characters; no composition rules, but reject the obvious. */
export function passwordProblem(password: string): string | null {
  if (password.length < 12) return "Use at least 12 characters.";
  if (password.length > 128) return "Use at most 128 characters.";
  if (/^(.)\1+$/.test(password)) return "Don't repeat a single character.";
  return null;
}
