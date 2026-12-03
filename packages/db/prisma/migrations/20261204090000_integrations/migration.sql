
-- CreateEnum
CREATE TYPE "ImportStatus" AS ENUM ('RECEIVED', 'PROCESSING', 'NEEDS_MAPPING', 'RETRYING', 'COMPLETED', 'DEAD');

-- CreateEnum
CREATE TYPE "MappingStatus" AS ENUM ('PENDING', 'MAPPED', 'IGNORED');

-- CreateEnum
CREATE TYPE "DeliveryStatus" AS ENUM ('PENDING', 'RETRYING', 'DELIVERED', 'DEAD');

-- AlterTable
ALTER TABLE "sales" ADD COLUMN     "connection_id" UUID,
ADD COLUMN     "external_txn_id" VARCHAR(64),
ALTER COLUMN "terminal_id" DROP NOT NULL,
ALTER COLUMN "invoice_no" SET DATA TYPE VARCHAR(40),
ALTER COLUMN "cashier_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "sale_lines" ADD COLUMN     "reported_batch_no" VARCHAR(40),
ADD COLUMN     "reported_expiry" DATE;

-- CreateTable
CREATE TABLE "integration_connections" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "key_prefix" VARCHAR(16) NOT NULL,
    "api_key_hash" CHAR(64) NOT NULL,
    "secret_enc" TEXT NOT NULL,
    "webhook_url" TEXT,
    "ip_allowlist" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "field_mapping" JSONB NOT NULL DEFAULT '{}',
    "default_store_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "rotated_at" TIMESTAMP(3),
    "last_used_at" TIMESTAMP(3),

    CONSTRAINT "integration_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "imported_transactions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "connection_id" UUID NOT NULL,
    "external_txn_id" VARCHAR(64) NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "payload_hash" CHAR(64) NOT NULL,
    "payload" JSONB NOT NULL,
    "store_id" UUID,
    "status" "ImportStatus" NOT NULL DEFAULT 'RECEIVED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3),
    "last_error" TEXT,
    "sale_id" UUID,
    "result" JSONB,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMP(3),

    CONSTRAINT "imported_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "item_mappings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "connection_id" UUID NOT NULL,
    "external_key" VARCHAR(140) NOT NULL,
    "sample_name" TEXT,
    "sample_line" JSONB NOT NULL DEFAULT '{}',
    "status" "MappingStatus" NOT NULL DEFAULT 'PENDING',
    "tenant_product_id" UUID,
    "seen_count" INTEGER NOT NULL DEFAULT 1,
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "mapped_by" UUID,
    "mapped_at" TIMESTAMP(3),

    CONSTRAINT "item_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_deliveries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "connection_id" UUID NOT NULL,
    "event" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "DeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3),
    "last_status_code" INTEGER,
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "delivered_at" TIMESTAMP(3),

    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "integration_connections_api_key_hash_key" ON "integration_connections"("api_key_hash");

-- CreateIndex
CREATE UNIQUE INDEX "integration_connections_tenant_id_id_key" ON "integration_connections"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "imported_transactions_tenant_id_status_idx" ON "imported_transactions"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "imported_transactions_tenant_id_received_at_idx" ON "imported_transactions"("tenant_id", "received_at");

-- CreateIndex
CREATE INDEX "imported_transactions_status_next_attempt_at_idx" ON "imported_transactions"("status", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "imported_transactions_connection_id_external_txn_id_key" ON "imported_transactions"("connection_id", "external_txn_id");

-- CreateIndex
CREATE UNIQUE INDEX "imported_transactions_connection_id_idempotency_key_key" ON "imported_transactions"("connection_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "item_mappings_tenant_id_status_idx" ON "item_mappings"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "item_mappings_connection_id_external_key_key" ON "item_mappings"("connection_id", "external_key");

-- CreateIndex
CREATE INDEX "webhook_deliveries_tenant_id_created_at_idx" ON "webhook_deliveries"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "webhook_deliveries_status_next_attempt_at_idx" ON "webhook_deliveries"("status", "next_attempt_at");

-- AddForeignKey
ALTER TABLE "integration_connections" ADD CONSTRAINT "integration_connections_tenant_id_default_store_id_fkey" FOREIGN KEY ("tenant_id", "default_store_id") REFERENCES "stores"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imported_transactions" ADD CONSTRAINT "imported_transactions_tenant_id_connection_id_fkey" FOREIGN KEY ("tenant_id", "connection_id") REFERENCES "integration_connections"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "item_mappings" ADD CONSTRAINT "item_mappings_tenant_id_connection_id_fkey" FOREIGN KEY ("tenant_id", "connection_id") REFERENCES "integration_connections"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "item_mappings" ADD CONSTRAINT "item_mappings_tenant_id_tenant_product_id_fkey" FOREIGN KEY ("tenant_id", "tenant_product_id") REFERENCES "tenant_products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_tenant_id_connection_id_fkey" FOREIGN KEY ("tenant_id", "connection_id") REFERENCES "integration_connections"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ======================================================================= hand-written: integrity
-- Till bills always have a till and a cashier; imported bills always come from a connection.
ALTER TABLE "sales" ADD CONSTRAINT "sales_source_check" CHECK (
  (source = 'POS' AND terminal_id IS NOT NULL AND cashier_id IS NOT NULL)
  OR (source = 'IMPORT' AND connection_id IS NOT NULL AND external_txn_id IS NOT NULL)
);
CREATE UNIQUE INDEX "sales_import_once" ON "sales"("connection_id", "external_txn_id") WHERE connection_id IS NOT NULL;
ALTER TABLE "imported_transactions" ADD CONSTRAINT "imported_transactions_attempts_check" CHECK (attempts >= 0);
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_attempts_check" CHECK (attempts >= 0);
ALTER TABLE "item_mappings" ADD CONSTRAINT "item_mappings_mapped_check" CHECK (status <> 'MAPPED' OR tenant_product_id IS NOT NULL);

-- ======================================================================= pre-auth lookups
-- An integration request carries only its API key. This finds the connection (and the
-- tenant's state) by the key's hash, before any tenant context exists. Nothing else is exposed.
CREATE FUNCTION integration_connection_by_key(p_hash text)
RETURNS TABLE (id uuid, tenant_id uuid, secret_enc text, ip_allowlist text[], field_mapping jsonb, default_store_id uuid, is_active boolean, tenant_status text, offering text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id, c.tenant_id, c.secret_enc, c.ip_allowlist, c.field_mapping, c.default_store_id, c.is_active, t.status::text, t.offering::text
  FROM integration_connections c JOIN tenants t ON t.id = c.tenant_id
  WHERE c.api_key_hash = p_hash LIMIT 1
$$;
REVOKE ALL ON FUNCTION integration_connection_by_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION integration_connection_by_key(text) TO smartexpiry_app;

-- Work the queue lost (Redis flushed, process killed mid-job): imports and webhook deliveries
-- that are due and haven't been touched for p_stale_sec seconds. Returns ids and tenants only;
-- the worker then reads each row under that tenant's RLS context.
CREATE FUNCTION integration_due_work(p_stale_sec int, p_limit int)
RETURNS TABLE (kind text, id uuid, tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  (SELECT 'import', i.id, i.tenant_id FROM imported_transactions i
    WHERE i.status IN ('RECEIVED', 'RETRYING', 'PROCESSING')
      AND COALESCE(i.next_attempt_at, i.received_at) < (now() AT TIME ZONE 'utc') - make_interval(secs => p_stale_sec)
    ORDER BY COALESCE(i.next_attempt_at, i.received_at) LIMIT p_limit)
  UNION ALL
  (SELECT 'delivery', d.id, d.tenant_id FROM webhook_deliveries d
    WHERE d.status IN ('PENDING', 'RETRYING')
      AND COALESCE(d.next_attempt_at, d.created_at) < (now() AT TIME ZONE 'utc') - make_interval(secs => p_stale_sec)
    ORDER BY COALESCE(d.next_attempt_at, d.created_at) LIMIT p_limit)
$$;
REVOKE ALL ON FUNCTION integration_due_work(int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION integration_due_work(int, int) TO smartexpiry_app;

-- ======================================================================= row-level security
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['integration_connections', 'imported_transactions', 'item_mappings', 'webhook_deliveries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL USING (app_is_platform() OR tenant_id = app_tenant_id()) WITH CHECK (app_is_platform() OR tenant_id = app_tenant_id())',
      t || '_tenant', t);
  END LOOP;
END $$;

-- ======================================================================= grants
-- A received bill's payload, keys and hash never change; only its progress does.
GRANT SELECT, INSERT, UPDATE ON integration_connections, item_mappings, webhook_deliveries TO smartexpiry_app;
GRANT SELECT, INSERT ON imported_transactions TO smartexpiry_app;
GRANT UPDATE (status, attempts, next_attempt_at, last_error, sale_id, result, processed_at, store_id) ON imported_transactions TO smartexpiry_app;
