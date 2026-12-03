import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Navigate, RouterProvider } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Permission } from "@smartexpiry/shared";
import "./index.css";
import { AuthProvider, useAuth } from "./auth/AuthContext";
import type { Role } from "./mocks/data";
import { AppShell, ADMIN_NAV, RETAIL_NAV } from "./components/AppShell";
import { Logo } from "./components/ui";
import Login from "./pages/Login";
import Register from "./pages/Register";
import { ForgotPassword, TenantPending } from "./pages/Account";
import AdminDashboard from "./pages/AdminDashboard";
import Retailers from "./pages/admin/Retailers";
import MasterProducts from "./pages/admin/Products";
import AdminNotifications from "./pages/admin/Notifications";
import Templates from "./pages/admin/Templates";
import Usage from "./pages/admin/Usage";
import AuditLog from "./pages/AuditLog";
import Reports from "./pages/retail/Reports";
import Products from "./pages/retail/Products";
import Expiry from "./pages/retail/Expiry";
import Purchases from "./pages/retail/Purchases";
import Inventory from "./pages/retail/Inventory";
import Alerts from "./pages/retail/Alerts";
import RetailDashboard from "./pages/RetailDashboard";
import { SettingsPage, StoresAndStaff, SubscriptionPage } from "./pages/retail/Business";
import Pos from "./pages/Pos";
import Bill from "./pages/Bill";
import Sales, { Customers } from "./pages/retail/Sales";
import Integrations from "./pages/retail/Integrations";
import CustomerWireframes from "./pages/CustomerWireframes";
import ComingSoon from "./pages/ComingSoon";

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: (n, e) => n < 1 && !(e as { status?: number }).status } },
});

function Splash() {
  return <div className="grid min-h-screen place-items-center" aria-busy="true"><Logo className="animate-pulse" /></div>;
}

/**
 * Client-side routing guard. It only decides what to show: the API checks every
 * request again (roles, permissions, tenant status, row-level security).
 */
function RequireRole({ roles, permission, children }: { roles: Role[]; permission?: Permission; children: React.ReactNode }) {
  const { status, me, user, can } = useAuth();
  if (status === "loading") return <Splash />;
  if (!me || !user) return <Navigate to="/login" replace />;
  if (me.home === "/pending") return <Navigate to="/pending" replace />;
  if (!roles.includes(user.role) || (permission && !can(permission))) return <Navigate to={me.home} replace />;
  return <>{children}</>;
}

function Home() {
  const { status, me } = useAuth();
  if (status === "loading") return <Splash />;
  return <Navigate to={me ? me.home : "/login"} replace />;
}

function Pending() {
  const { status } = useAuth();
  return status === "loading" ? <Splash /> : <TenantPending />;
}

const RETAIL_ROLES: Role[] = ["RETAILER_ADMIN", "STORE_MANAGER", "INVENTORY_MANAGER", "CASHIER", "SUPPLIER"];

const router = createBrowserRouter([
  { path: "/", element: <Home /> },
  { path: "/login", element: <Login /> },
  { path: "/register", element: <Register /> },
  { path: "/forgot-password", element: <ForgotPassword /> },
  { path: "/pending", element: <Pending /> },
  {
    path: "/admin",
    element: <RequireRole roles={["SUPER_ADMIN"]}><AppShell nav={ADMIN_NAV} area="admin" /></RequireRole>,
    children: [
      { index: true, element: <AdminDashboard /> },
      { path: "retailers", element: <Retailers view="retailers" /> },
      { path: "subscriptions", element: <Retailers view="subscriptions" /> },
      { path: "products", element: <MasterProducts view="products" /> },
      { path: "tax-rates", element: <MasterProducts view="tax" /> },
      { path: "reminder-rules", element: <AdminNotifications view="rules" /> },
      { path: "notifications", element: <AdminNotifications view="log" /> },
      { path: "templates", element: <Templates /> },
      { path: "usage", element: <Usage /> },
      { path: "audit", element: <AuditLog platform /> },
      { path: "*", element: <ComingSoon /> },
    ],
  },
  {
    path: "/retail",
    element: <RequireRole roles={RETAIL_ROLES}><AppShell nav={RETAIL_NAV} area="retail" /></RequireRole>,
    children: [
      { index: true, element: <RetailDashboard /> },
      { path: "stores", element: <RequireRole roles={RETAIL_ROLES} permission="users.read"><StoresAndStaff /></RequireRole> },
      { path: "subscription", element: <RequireRole roles={RETAIL_ROLES} permission="subscription.read"><SubscriptionPage /></RequireRole> },
      { path: "settings", element: <RequireRole roles={RETAIL_ROLES} permission="tenant.settings.manage"><SettingsPage /></RequireRole> },
      { path: "products", element: <RequireRole roles={RETAIL_ROLES} permission="catalogue.read"><Products /></RequireRole> },
      { path: "expiry", element: <RequireRole roles={RETAIL_ROLES} permission="stock.read"><Expiry /></RequireRole> },
      { path: "inventory", element: <RequireRole roles={RETAIL_ROLES} permission="stock.adjust"><Inventory /></RequireRole> },
      { path: "purchases", element: <RequireRole roles={RETAIL_ROLES} permission="goods.receive"><Purchases /></RequireRole> },
      { path: "invoices", element: <RequireRole roles={RETAIL_ROLES} permission="sales.read"><Sales /></RequireRole> },
      { path: "customers", element: <RequireRole roles={RETAIL_ROLES} permission="sales.read"><Customers /></RequireRole> },
      { path: "alerts", element: <RequireRole roles={RETAIL_ROLES} permission="alerts.read"><Alerts /></RequireRole> },
      { path: "integrations", element: <RequireRole roles={RETAIL_ROLES} permission="integrations.manage"><Integrations /></RequireRole> },
      { path: "reports", element: <RequireRole roles={RETAIL_ROLES} permission="reports.read"><Reports /></RequireRole> },
      { path: "audit", element: <RequireRole roles={RETAIL_ROLES} permission="audit.read"><AuditLog platform={false} /></RequireRole> },
      { path: "*", element: <ComingSoon /> },
    ],
  },
  // The till guards itself: a paired till shows its PIN lock screen to signed-out users, and keeps billing offline.
  { path: "/pos", element: <Pos /> },
  { path: "/bill/:token", element: <Bill /> },
  { path: "/customer", element: <RequireRole roles={["CUSTOMER", "SUPER_ADMIN", "RETAILER_ADMIN"]}><CustomerWireframes /></RequireRole> },
  { path: "*", element: <Home /> },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>
  </StrictMode>,
);

// The service worker keeps the till's app shell available offline. Dev builds skip it so HMR isn't cached.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => { navigator.serviceWorker.register("/sw.js").catch(() => undefined); });
}
