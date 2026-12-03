import { useState } from "react";
import { NavLink, Outlet, useNavigate, Link } from "react-router";
import {
  Bell, BarChart3, Boxes, Building2, CalendarClock, ChevronDown, ClipboardList, CreditCard, FileText,
  LayoutDashboard, LogOut, Menu, PackageSearch, Plug, Receipt, ScrollText, Settings, ShoppingCart,
  Percent, Repeat, Store, Truck, Users, X, type LucideIcon,
} from "lucide-react";
import { Logo } from "./ui";
import { useAuth } from "@/auth/AuthContext";
import type { Role } from "@/mocks/data";
import { useStores } from "@/lib/queries";
import { useAlerts } from "@/lib/inventory";

export interface NavItem { to: string; label: string; icon: LucideIcon; end?: boolean; roles?: Role[] }
export interface NavGroup { title?: string; items: NavItem[] }

export const ADMIN_NAV: NavGroup[] = [
  { items: [{ to: "/admin", label: "Overview", icon: LayoutDashboard, end: true }] },
  { title: "Platform", items: [
    { to: "/admin/retailers", label: "Retailers", icon: Building2 },
    { to: "/admin/subscriptions", label: "Subscriptions", icon: CreditCard },
    { to: "/admin/products", label: "Product master", icon: PackageSearch },
    { to: "/admin/tax-rates", label: "GST rates", icon: Percent },
    { to: "/admin/integrations", label: "Integrations", icon: Plug },
    { to: "/admin/usage", label: "Usage report", icon: BarChart3 },
  ] },
  { title: "Operations", items: [
    { to: "/admin/reminder-rules", label: "Reminder rules", icon: CalendarClock },
    { to: "/admin/notifications", label: "Notifications", icon: Bell },
    { to: "/admin/templates", label: "Message templates", icon: FileText },
    { to: "/admin/audit", label: "Audit log", icon: ScrollText },
    { to: "/admin/settings", label: "Settings", icon: Settings },
  ] },
];

const MANAGERS: Role[] = ["RETAILER_ADMIN", "STORE_MANAGER"];
const STOCK_ROLES: Role[] = ["RETAILER_ADMIN", "STORE_MANAGER", "INVENTORY_MANAGER"];
export const RETAIL_NAV: NavGroup[] = [
  { items: [
    { to: "/retail", label: "Dashboard", icon: LayoutDashboard, end: true },
    { to: "/pos", label: "Open POS", icon: ShoppingCart, roles: ["RETAILER_ADMIN", "STORE_MANAGER", "CASHIER"] },
  ] },
  { title: "Stock", items: [
    { to: "/retail/expiry", label: "Expiry watch", icon: CalendarClock, roles: ["RETAILER_ADMIN", "STORE_MANAGER", "INVENTORY_MANAGER", "CASHIER"] },
    { to: "/retail/products", label: "Products", icon: PackageSearch, roles: ["RETAILER_ADMIN", "STORE_MANAGER", "INVENTORY_MANAGER", "CASHIER"] },
    { to: "/retail/inventory", label: "Inventory", icon: Boxes, roles: STOCK_ROLES },
    { to: "/retail/purchases", label: "Purchases", icon: Truck, roles: STOCK_ROLES },
    { to: "/retail/alerts", label: "Alerts", icon: Bell, roles: STOCK_ROLES },
  ] },
  { title: "Sales", items: [
    { to: "/retail/invoices", label: "Invoices", icon: Receipt, roles: MANAGERS },
    { to: "/retail/customers", label: "Customers", icon: Users, roles: MANAGERS },
    { to: "/retail/reports", label: "Reports", icon: BarChart3, roles: ["RETAILER_ADMIN", "STORE_MANAGER", "INVENTORY_MANAGER"] },
  ] },
  { title: "Business", items: [
    { to: "/retail/stores", label: "Stores & staff", icon: Store, roles: MANAGERS },
    { to: "/retail/integrations", label: "POS integration", icon: Plug, roles: ["RETAILER_ADMIN"] },
    { to: "/retail/subscription", label: "Subscription", icon: FileText, roles: ["RETAILER_ADMIN"] },
    { to: "/retail/audit", label: "Audit log", icon: ScrollText, roles: ["RETAILER_ADMIN"] },
    { to: "/retail/settings", label: "Settings", icon: ClipboardList, roles: ["RETAILER_ADMIN"] },
  ] },
];

export function AppShell({ nav, area }: { nav: NavGroup[]; area: "admin" | "retail" }) {
  const { user, me, signOut, switchTenant, can } = useAuth();
  const alerts = useAlerts("open", area === "retail" && can("alerts.read"));
  const unread = alerts.data?.counts.open ?? 0;
  const stores = useStores(area === "retail");
  const otherTenants = me?.kind === "staff" ? me.memberships.filter((m) => m.tenantId !== me.activeTenant?.id) : [];
  const leave = async () => { await signOut(); navigate("/login"); };
  const switchTo = async (id: string | null) => { setMenu(false); navigate((await switchTenant(id)).home); };
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const role = user?.role;

  const groups = nav
    .map((g) => ({ ...g, items: g.items.filter((i) => !i.roles || (role && i.roles.includes(role))) }))
    .filter((g) => g.items.length);

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex h-16 items-center justify-between px-5">
        <Link to={area === "admin" ? "/admin" : "/retail"} onClick={() => setOpen(false)}><Logo light /></Link>
        <button className="lg:hidden text-brand-100 p-1" onClick={() => setOpen(false)} aria-label="Close menu"><X size={20} /></button>
      </div>
      <div className="mx-4 mb-4 rounded-lg bg-brand-800/60 px-3 py-2.5 text-xs text-brand-100">
        <div className="text-[10px] uppercase tracking-widest text-brand-300">{area === "admin" ? "Platform" : "Tenant"}</div>
        <div className="font-semibold text-white truncate">{area === "admin" ? "SmartExpiry Cloud · Pilot" : user?.tenant}</div>
      </div>
      <nav className="flex-1 overflow-y-auto px-3 pb-4" aria-label="Main">
        {groups.map((g, gi) => (
          <div key={gi} className="mb-4">
            {g.title && <div className="px-3 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.1em] text-brand-300">{g.title}</div>}
            <ul className="grid gap-0.5">
              {g.items.map((it) => (
                <li key={it.to}>
                  <NavLink
                    to={it.to}
                    end={it.end}
                    onClick={() => setOpen(false)}
                    className={({ isActive }) =>
                      `flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors ${isActive ? "bg-white text-brand-800 font-semibold" : "text-brand-50 hover:bg-brand-800"}`
                    }
                  >
                    <it.icon size={17} aria-hidden="true" />
                    {it.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="border-t border-brand-800 px-5 py-3 text-[11px] text-brand-300">v0.9 · Phase 9 · dashboards show sample data</div>
    </div>
  );

  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[256px_minmax(0,1fr)]">
      <aside className="hidden lg:block sticky top-0 h-screen bg-brand-900">{sidebar}</aside>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-ink-900/50" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 bg-brand-900 shadow-xl">{sidebar}</aside>
        </div>
      )}
      <div className="min-w-0">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-ink-200 bg-white/90 backdrop-blur px-4 sm:px-6">
          <button className="lg:hidden btn-ghost px-2" onClick={() => setOpen(true)} aria-label="Open menu"><Menu size={20} /></button>
          {area === "retail" && (
            <label className="hidden sm:flex items-center gap-2 text-sm">
              <Store size={16} className="text-ink-500" aria-hidden="true" />
              <select className="input h-9 w-auto pr-8" aria-label="Store">
                {stores.data && stores.data.length > 1 && <option value="all">All stores ({stores.data.length})</option>}
                {stores.data?.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.code}</option>)}
              </select>
            </label>
          )}
          <div className="flex-1" />
          {area === "retail" && can("alerts.read") && (
            <Link to="/retail/alerts" className="relative btn-ghost px-2" aria-label={unread ? `Alerts, ${unread} new` : "Alerts"}>
              <Bell size={19} />
              {unread > 0 && <span className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-soon px-1 text-center text-[10px] font-bold leading-4 text-white">{unread > 99 ? "99+" : unread}</span>}
            </Link>
          )}
          <div className="relative">
            <button className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-ink-100" onClick={() => setMenu((m) => !m)} aria-expanded={menu}>
              <span className="grid h-8 w-8 place-items-center rounded-full bg-brand-100 text-brand-800 text-sm font-bold">
                {user?.name.split(" ").map((p) => p[0]).join("").slice(0, 2)}
              </span>
              <span className="hidden sm:block text-left leading-tight">
                <span className="block text-sm font-semibold">{user?.name}</span>
                <span className="block text-xs text-ink-500">{user?.roleLabel}{user?.store ? ` · ${user.store}` : ""}</span>
              </span>
              <ChevronDown size={16} className="text-ink-500" />
            </button>
            {menu && (
              <div className="absolute right-0 mt-2 w-56 card p-1.5 shadow-lg" onMouseLeave={() => setMenu(false)}>
                {otherTenants.map((m) => (
                  <button key={m.tenantId} className="w-full flex items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-ink-100" onClick={() => switchTo(m.tenantId)}>
                    <Repeat size={16} className="shrink-0" /> Switch to {m.legalName}
                  </button>
                ))}
                {me?.kind === "staff" && me.isSuperAdmin && !me.platform && (
                  <button className="w-full flex items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-ink-100" onClick={() => switchTo(null)}><Repeat size={16} /> Platform admin</button>
                )}
                <button className="w-full flex items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-ink-100" onClick={leave}>
                  <LogOut size={16} /> Sign out
                </button>
              </div>
            )}
          </div>
        </header>
        <main className="px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-[1400px]">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
