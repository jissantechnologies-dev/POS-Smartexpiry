import type { ConsentChannel, ExpirySource, HouseholdRole, InventoryBucket, ItemEventKind, ItemStatus, StorageArea } from "@smartexpiry/shared";

/** Response shapes of the customer API (/api/v1/me/*). */

export interface Item {
  id: string; householdId: string; name: string; brand: string | null; gtin: string | null;
  qty: number; uom: string; storage: StorageArea; status: ItemStatus; statusAt: string | null;
  expiryDate: string | null; expirySource: ExpirySource | null; bucket: InventoryBucket; daysLeft: number | null;
  batchNo: string | null; purchasedAt: string | null; pricePaise: number | null; boughtAt: string | null; linked: boolean;
}

export interface ItemDetail extends Item {
  addedBy: string | null;
  events: { kind: ItemEventKind; qty: number | null; valuePaise: number | null; daysLeft: number | null; by: string | null; at: string }[];
  expiryChanges: { from: string | null; to: string | null; source: ExpirySource; reason: string | null; by: string | null; at: string }[];
  /** Your own upcoming reminders for this item. */
  myReminders?: { dueAt: string; kind: "SCHEDULED" | "CATCH_UP" | "SNOOZE" }[];
}

export interface ItemList { household: { id: string; name: string }; items: Item[] }

export interface Lookup {
  kind: "gtin" | "gs1" | "scale" | "text" | string;
  gtin: string | null;
  gs1: { expiry: string | null; bestBefore: string | null; mfgDate: string | null; batch: string | null } | null;
  product: { id: string; name: string; brand: string | null; netQuantity: string | null; category: string | null; uom: string; typicalShelfLifeDays: number | null } | null;
  previous: { name: string; brand: string | null; storage: StorageArea } | null;
  suggestedStorage: StorageArea;
}

export interface Member {
  customerId: string; name: string | null; role: HouseholdRole; joinedAt: string; isMe: boolean; mobile: string;
  remindDays?: number[]; notifyPush?: boolean; dailyDigest?: boolean;
}

export interface Household {
  id: string; name: string; isDefault: boolean; isOwner: boolean; activeItems: number;
  members: Member[];
  invites: { id: string; mobile: string; name: string | null; createdAt: string; expiresAt: string }[];
}

export interface MyInvite { id: string; householdName: string; inviterName: string | null; createdAt: string; expiresAt: string }

export interface Retailer {
  tenantId: string; name: string; city: string | null; visits: number; lastVisit: string | null;
  linked: boolean; channel: ConsentChannel | null; grantedAt: string | null; revokedAt: string | null;
}

export interface Purchase {
  saleId: string; tenantId: string; retailer: string; store: string; city: string | null; invoiceNo: string;
  billedAt: string; totalPaise: number; items: { name: string; qty: number; totalPaise: number }[];
}

export interface ConsentLogRow { action: string; retailer: string; channel: ConsentChannel | null; by: string; at: string }

export interface Summary {
  household: { id: string; name: string };
  month: string;
  consumed: { items: number; valuePaise: number };
  wasted: { items: number; valuePaise: number };
  savedNearExpiry: { items: number; valuePaise: number };
  usedPct: number | null;
  months: { month: string; consumedPaise: number; wastedPaise: number }[];
}

export interface Profile { id: string; mobile: string; name: string | null; locale: string; defaultHouseholdId: string | null; createdAt: string }

/* Phase 9: reminders and notifications. */
export interface Preferences {
  remindAt: string; quietStart: string | null; quietEnd: string | null;
  email: string | null; emailVerified: boolean; emailReminders: boolean; devices: number;
}
export interface InboxItem {
  id: string; groupId: string; kind: "REMINDER" | "DIGEST" | "EXPIRY_CORRECTED" | "INVITE" | "TEST";
  title: string; body: string; data: Record<string, string> | null; itemId: string | null; createdAt: string; readAt: string | null;
}
export interface Inbox { unread: number; items: InboxItem[] }
export interface Upcoming { id: string; itemId: string; name: string; expiryDate: string | null; dueAt: string; kind: "SCHEDULED" | "CATCH_UP" | "SNOOZE"; daysBefore: number | null }
