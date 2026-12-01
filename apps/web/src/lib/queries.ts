import { useQuery } from "@tanstack/react-query";
import * as mock from "@/mocks/data";

/**
 * Phase 2 data layer. Each hook resolves sample data after a short delay so loading
 * states are real. Phase 3 swaps `fromMock` for `fetch('/api/v1/...')` without
 * changing any component.
 */
function fromMock<T>(data: T, ms = 250): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(structuredClone(data)), ms));
}

export const useProducts = () => useQuery({ queryKey: ["products"], queryFn: () => fromMock(mock.PRODUCTS, 150) });

export const useRetailerDashboard = () =>
  useQuery({
    queryKey: ["retailer", "dashboard"],
    queryFn: () =>
      fromMock({
        kpis: mock.RETAILER_KPIS,
        sales: mock.SALES_14D,
        stores: mock.STORES,
        expiring: mock.EXPIRING_BATCHES,
        lowStock: mock.LOW_STOCK,
      }),
  });

export const usePlatformDashboard = () =>
  useQuery({
    queryKey: ["platform", "dashboard"],
    queryFn: () =>
      fromMock({
        kpis: mock.PLATFORM_KPIS,
        mrr: mock.MRR_12M,
        tenants: mock.TENANTS,
        integrations: mock.INTEGRATIONS,
        audit: mock.AUDIT_EVENTS,
      }),
  });

export const useHousehold = () =>
  useQuery({ queryKey: ["me", "household"], queryFn: () => fromMock({ items: mock.HOUSEHOLD_ITEMS, family: mock.FAMILY }) });
