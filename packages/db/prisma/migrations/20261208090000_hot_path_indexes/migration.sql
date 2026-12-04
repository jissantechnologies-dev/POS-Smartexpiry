-- Phase 11 load test: lookups by foreign key that were scanning whole tables.
-- Expand-only: safe for the previous release.

-- The till's recent bills and the shift summary (sales by shift, newest first).
CREATE INDEX "sales_shift_id_billed_at_idx" ON "sales"("shift_id", "billed_at");

-- Returns against a bill, and the shift summary's refunds.
CREATE INDEX "sale_returns_sale_id_idx" ON "sale_returns"("sale_id");
CREATE INDEX "sale_returns_shift_id_idx" ON "sale_returns"("shift_id");

-- The product master's "retailers listing this product".
CREATE INDEX "tenant_products_product_id_idx" ON "tenant_products"("product_id");
