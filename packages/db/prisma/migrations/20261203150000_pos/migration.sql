-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'UPI', 'CARD');

-- CreateEnum
CREATE TYPE "ShiftStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateTable
CREATE TABLE "terminals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "code" VARCHAR(2) NOT NULL,
    "name" TEXT NOT NULL,
    "device_token_hash" TEXT,
    "paired_at" TIMESTAMP(3),
    "next_invoice_no" INTEGER NOT NULL DEFAULT 1,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "last_seen_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "terminals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_blocks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "terminal_id" UUID NOT NULL,
    "start_no" INTEGER NOT NULL,
    "end_no" INTEGER NOT NULL,
    "issued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "issued_by" UUID,

    CONSTRAINT "invoice_blocks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shifts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "terminal_id" UUID NOT NULL,
    "cashier_id" UUID NOT NULL,
    "status" "ShiftStatus" NOT NULL DEFAULT 'OPEN',
    "opening_float_paise" INTEGER NOT NULL,
    "opened_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMP(3),
    "closed_by" UUID,
    "counted_cash_paise" INTEGER,
    "expected_cash_paise" INTEGER,
    "variance_paise" INTEGER,
    "note" TEXT,

    CONSTRAINT "shifts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "terminal_id" UUID NOT NULL,
    "shift_id" UUID,
    "invoice_no" VARCHAR(16) NOT NULL,
    "cashier_id" UUID NOT NULL,
    "customer_mobile" VARCHAR(13),
    "customer_id" UUID,
    "buyer_gstin" VARCHAR(15),
    "buyer_name" TEXT,
    "supply_state" CHAR(2) NOT NULL,
    "gross_paise" INTEGER NOT NULL,
    "discount_paise" INTEGER NOT NULL DEFAULT 0,
    "taxable_paise" INTEGER NOT NULL,
    "cgst_paise" INTEGER NOT NULL,
    "sgst_paise" INTEGER NOT NULL,
    "igst_paise" INTEGER NOT NULL,
    "round_off_paise" INTEGER NOT NULL DEFAULT 0,
    "total_paise" INTEGER NOT NULL,
    "change_paise" INTEGER NOT NULL DEFAULT 0,
    "billed_at" TIMESTAMP(3) NOT NULL,
    "synced_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "offline" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT NOT NULL DEFAULT 'POS',

    CONSTRAINT "sales_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "sale_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "tenant_product_id" UUID NOT NULL,
    "qty" DECIMAL(12,3) NOT NULL,
    "mrp_paise" INTEGER,
    "unit_paise" INTEGER NOT NULL,
    "discount_paise" INTEGER NOT NULL DEFAULT 0,
    "gst_pct" DECIMAL(5,2) NOT NULL,
    "hsn_code" VARCHAR(8),
    "taxable_paise" INTEGER NOT NULL,
    "cgst_paise" INTEGER NOT NULL,
    "sgst_paise" INTEGER NOT NULL,
    "igst_paise" INTEGER NOT NULL,
    "total_paise" INTEGER NOT NULL,
    "returned_qty" DECIMAL(12,3) NOT NULL DEFAULT 0,

    CONSTRAINT "sale_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_allocations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "sale_line_id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "qty" DECIMAL(12,3) NOT NULL,

    CONSTRAINT "sale_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "sale_id" UUID,
    "return_id" UUID,
    "shift_id" UUID,
    "method" "PaymentMethod" NOT NULL,
    "amount_paise" INTEGER NOT NULL,
    "tendered_paise" INTEGER,
    "reference" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_returns" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "sale_id" UUID NOT NULL,
    "number" VARCHAR(16) NOT NULL,
    "shift_id" UUID,
    "reason" TEXT NOT NULL,
    "taxable_paise" INTEGER NOT NULL,
    "cgst_paise" INTEGER NOT NULL,
    "sgst_paise" INTEGER NOT NULL,
    "igst_paise" INTEGER NOT NULL,
    "round_off_paise" INTEGER NOT NULL DEFAULT 0,
    "total_paise" INTEGER NOT NULL,
    "created_by" UUID NOT NULL,
    "approved_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sale_returns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_return_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "return_id" UUID NOT NULL,
    "sale_line_id" UUID NOT NULL,
    "qty" DECIMAL(12,3) NOT NULL,
    "restock" BOOLEAN NOT NULL,
    "taxable_paise" INTEGER NOT NULL,
    "cgst_paise" INTEGER NOT NULL,
    "sgst_paise" INTEGER NOT NULL,
    "igst_paise" INTEGER NOT NULL,
    "total_paise" INTEGER NOT NULL,

    CONSTRAINT "sale_return_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sync_issues" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "sale_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMP(3),
    "resolved_by" UUID,
    "resolution" TEXT,

    CONSTRAINT "sync_issues_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "terminals_device_token_hash_key" ON "terminals"("device_token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "terminals_tenant_id_store_id_code_key" ON "terminals"("tenant_id", "store_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "terminals_tenant_id_id_key" ON "terminals"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "invoice_blocks_tenant_id_terminal_id_idx" ON "invoice_blocks"("tenant_id", "terminal_id");

-- CreateIndex
CREATE INDEX "shifts_tenant_id_store_id_opened_at_idx" ON "shifts"("tenant_id", "store_id", "opened_at");

-- CreateIndex
CREATE UNIQUE INDEX "shifts_tenant_id_id_key" ON "shifts"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "sales_tenant_id_billed_at_idx" ON "sales"("tenant_id", "billed_at");

-- CreateIndex
CREATE INDEX "sales_tenant_id_customer_mobile_idx" ON "sales"("tenant_id", "customer_mobile");

-- CreateIndex
CREATE UNIQUE INDEX "sales_tenant_id_store_id_invoice_no_key" ON "sales"("tenant_id", "store_id", "invoice_no");

-- CreateIndex
CREATE UNIQUE INDEX "sales_tenant_id_id_key" ON "sales"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_lines_sale_id_line_no_key" ON "sale_lines"("sale_id", "line_no");

-- CreateIndex
CREATE UNIQUE INDEX "sale_lines_tenant_id_id_key" ON "sale_lines"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "sale_allocations_tenant_id_sale_line_id_idx" ON "sale_allocations"("tenant_id", "sale_line_id");

-- CreateIndex
CREATE INDEX "payments_tenant_id_shift_id_idx" ON "payments"("tenant_id", "shift_id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_returns_tenant_id_number_key" ON "sale_returns"("tenant_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "sale_returns_tenant_id_id_key" ON "sale_returns"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "sync_issues_tenant_id_resolved_at_idx" ON "sync_issues"("tenant_id", "resolved_at");

-- AddForeignKey
ALTER TABLE "terminals" ADD CONSTRAINT "terminals_tenant_id_store_id_fkey" FOREIGN KEY ("tenant_id", "store_id") REFERENCES "stores"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_blocks" ADD CONSTRAINT "invoice_blocks_tenant_id_terminal_id_fkey" FOREIGN KEY ("tenant_id", "terminal_id") REFERENCES "terminals"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_tenant_id_store_id_fkey" FOREIGN KEY ("tenant_id", "store_id") REFERENCES "stores"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_tenant_id_terminal_id_fkey" FOREIGN KEY ("tenant_id", "terminal_id") REFERENCES "terminals"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales" ADD CONSTRAINT "sales_tenant_id_store_id_fkey" FOREIGN KEY ("tenant_id", "store_id") REFERENCES "stores"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales" ADD CONSTRAINT "sales_tenant_id_terminal_id_fkey" FOREIGN KEY ("tenant_id", "terminal_id") REFERENCES "terminals"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales" ADD CONSTRAINT "sales_tenant_id_shift_id_fkey" FOREIGN KEY ("tenant_id", "shift_id") REFERENCES "shifts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_tenant_id_sale_id_fkey" FOREIGN KEY ("tenant_id", "sale_id") REFERENCES "sales"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_tenant_id_tenant_product_id_fkey" FOREIGN KEY ("tenant_id", "tenant_product_id") REFERENCES "tenant_products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_allocations" ADD CONSTRAINT "sale_allocations_tenant_id_sale_line_id_fkey" FOREIGN KEY ("tenant_id", "sale_line_id") REFERENCES "sale_lines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_allocations" ADD CONSTRAINT "sale_allocations_tenant_id_batch_id_fkey" FOREIGN KEY ("tenant_id", "batch_id") REFERENCES "batches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_allocations" ADD CONSTRAINT "sale_allocations_tenant_id_location_id_fkey" FOREIGN KEY ("tenant_id", "location_id") REFERENCES "locations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_tenant_id_sale_id_fkey" FOREIGN KEY ("tenant_id", "sale_id") REFERENCES "sales"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_tenant_id_return_id_fkey" FOREIGN KEY ("tenant_id", "return_id") REFERENCES "sale_returns"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_tenant_id_shift_id_fkey" FOREIGN KEY ("tenant_id", "shift_id") REFERENCES "shifts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_tenant_id_store_id_fkey" FOREIGN KEY ("tenant_id", "store_id") REFERENCES "stores"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_tenant_id_sale_id_fkey" FOREIGN KEY ("tenant_id", "sale_id") REFERENCES "sales"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_return_lines" ADD CONSTRAINT "sale_return_lines_tenant_id_return_id_fkey" FOREIGN KEY ("tenant_id", "return_id") REFERENCES "sale_returns"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_return_lines" ADD CONSTRAINT "sale_return_lines_tenant_id_sale_line_id_fkey" FOREIGN KEY ("tenant_id", "sale_line_id") REFERENCES "sale_lines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sync_issues" ADD CONSTRAINT "sync_issues_tenant_id_sale_id_fkey" FOREIGN KEY ("tenant_id", "sale_id") REFERENCES "sales"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ======================================================================= hand-written
-- Integrity rules Prisma can't express.

ALTER TABLE terminals ADD CONSTRAINT terminals_code_chk CHECK (code ~ '^T[1-9A-Z]$' AND next_invoice_no >= 1);
ALTER TABLE invoice_blocks ADD CONSTRAINT invoice_blocks_range_chk CHECK (start_no >= 1 AND end_no >= start_no AND end_no <= 999999);
ALTER TABLE shifts ADD CONSTRAINT shifts_float_chk CHECK (opening_float_paise >= 0 AND (counted_cash_paise IS NULL OR counted_cash_paise >= 0));
ALTER TABLE shifts ADD CONSTRAINT shifts_closed_chk CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL));
ALTER TABLE sales ADD CONSTRAINT sales_amounts_chk CHECK (
  gross_paise >= 0 AND discount_paise >= 0 AND taxable_paise >= 0 AND cgst_paise >= 0 AND sgst_paise >= 0 AND igst_paise >= 0
  AND total_paise >= 0 AND change_paise >= 0 AND (buyer_gstin IS NULL OR buyer_gstin ~ '^[0-9]{2}[A-Z0-9]{13}$'));
ALTER TABLE sale_lines ADD CONSTRAINT sale_lines_qty_chk CHECK (
  qty > 0 AND returned_qty >= 0 AND returned_qty <= qty AND unit_paise >= 0 AND discount_paise >= 0 AND gst_pct BETWEEN 0 AND 100);
ALTER TABLE sale_allocations ADD CONSTRAINT sale_allocations_qty_chk CHECK (qty > 0);
ALTER TABLE payments ADD CONSTRAINT payments_target_chk CHECK ((sale_id IS NULL) <> (return_id IS NULL) AND amount_paise <> 0);
ALTER TABLE sale_return_lines ADD CONSTRAINT sale_return_lines_qty_chk CHECK (qty > 0);

-- One open shift per terminal.
CREATE UNIQUE INDEX shifts_one_open ON shifts (tenant_id, terminal_id) WHERE status = 'OPEN';

-- A shared till signs cashiers in with a PIN before anyone is signed in, so the terminal is
-- found by its device token here. Returns only what the PIN sign-in needs.
CREATE FUNCTION pos_terminal_by_token(p_hash text)
RETURNS TABLE (id uuid, tenant_id uuid, store_id uuid, is_active boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id, t.tenant_id, t.store_id, t.is_active FROM terminals t WHERE t.device_token_hash = p_hash LIMIT 1
$$;
REVOKE ALL ON FUNCTION pos_terminal_by_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pos_terminal_by_token(text) TO smartexpiry_app;

-- ======================================================================= row-level security
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'terminals', 'invoice_blocks', 'shifts', 'sales', 'sale_lines', 'sale_allocations', 'payments',
    'sale_returns', 'sale_return_lines', 'sync_issues'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL USING (app_is_platform() OR tenant_id = app_tenant_id()) WITH CHECK (app_is_platform() OR tenant_id = app_tenant_id())',
      t || '_tenant', t);
  END LOOP;
END $$;

-- ======================================================================= grants
-- Invoices, credit notes and payments are posted documents: insert-only for the API.
-- The only later changes are a line's returned quantity and resolving a sync issue.
GRANT SELECT, INSERT, UPDATE ON terminals, shifts TO smartexpiry_app;
GRANT SELECT, INSERT ON invoice_blocks, sales, sale_lines, sale_allocations, payments, sale_returns, sale_return_lines, sync_issues TO smartexpiry_app;
GRANT UPDATE (returned_qty) ON sale_lines TO smartexpiry_app;
GRANT UPDATE (resolved_at, resolved_by, resolution) ON sync_issues TO smartexpiry_app;
