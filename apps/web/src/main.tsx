import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Navigate, RouterProvider } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "./index.css";
import { AuthProvider, homeFor, useAuth } from "./auth/AuthContext";
import type { Role } from "./mocks/data";
import { AppShell, ADMIN_NAV, RETAIL_NAV } from "./components/AppShell";
import Login from "./pages/Login";
import Register from "./pages/Register";
import AdminDashboard from "./pages/AdminDashboard";
import RetailDashboard from "./pages/RetailDashboard";
import Pos from "./pages/Pos";
import CustomerWireframes from "./pages/CustomerWireframes";
import ComingSoon from "./pages/ComingSoon";

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, refetchOnWindowFocus: false } } });

/** Client-side guard for the Phase 2 preview. Server-side RBAC arrives in Phase 3. */
function RequireRole({ roles, children }: { roles: Role[]; children: React.ReactNode }) {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  if (!roles.includes(user.role)) return <Navigate to={homeFor(user.role)} replace />;
  return <>{children}</>;
}

function Home() {
  const { user } = useAuth();
  return <Navigate to={user ? homeFor(user.role) : "/login"} replace />;
}

const RETAIL_ROLES: Role[] = ["RETAILER_ADMIN", "STORE_MANAGER", "INVENTORY_MANAGER", "CASHIER"];

const router = createBrowserRouter([
  { path: "/", element: <Home /> },
  { path: "/login", element: <Login /> },
  { path: "/register", element: <Register /> },
  {
    path: "/admin",
    element: <RequireRole roles={["SUPER_ADMIN"]}><AppShell nav={ADMIN_NAV} area="admin" /></RequireRole>,
    children: [{ index: true, element: <AdminDashboard /> }, { path: "*", element: <ComingSoon /> }],
  },
  {
    path: "/retail",
    element: <RequireRole roles={RETAIL_ROLES}><AppShell nav={RETAIL_NAV} area="retail" /></RequireRole>,
    children: [{ index: true, element: <RetailDashboard /> }, { path: "*", element: <ComingSoon /> }],
  },
  { path: "/pos", element: <RequireRole roles={["RETAILER_ADMIN", "STORE_MANAGER", "CASHIER"]}><Pos /></RequireRole> },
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
