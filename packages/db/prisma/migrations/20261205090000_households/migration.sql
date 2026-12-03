-- CreateEnum
CREATE TYPE "ExpirySource" AS ENUM ('RETAILER_BATCH', 'POS_IMPORT', 'GS1', 'OCR_CONFIRMED', 'MANUAL');

-- CreateEnum
CREATE TYPE "ItemStatus" AS ENUM ('ACTIVE', 'CONSUMED', 'DISCARDED', 'REMOVED');

-- CreateEnum
CREATE TYPE "StorageArea" AS ENUM ('FRIDGE', 'FREEZER', 'PANTRY', 'OTHER');

-- CreateEnum
CREATE TYPE "ConsentChannel" AS ENUM ('APP', 'POS_OTP', 'QR');

-- CreateEnum
CREATE TYPE "InviteStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED');

-- AlterTable
ALTER TABLE "customers" ADD COLUMN     "default_household_id" UUID;

-- CreateTable
CREATE TABLE "households" (
    "id" UUID NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "owner_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "households_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "household_members" (
    "household_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "role" VARCHAR(10) NOT NULL DEFAULT 'MEMBER',
    "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "remind_days" INTEGER[] DEFAULT ARRAY[3, 1]::INTEGER[],
    "notify_push" BOOLEAN NOT NULL DEFAULT true,
    "daily_digest" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "household_members_pkey" PRIMARY KEY ("household_id","customer_id")
);

-- CreateTable
CREATE TABLE "household_invites" (
    "id" UUID NOT NULL,
    "household_id" UUID NOT NULL,
    "mobile" VARCHAR(13) NOT NULL,
    "name" VARCHAR(80),
    "household_name" VARCHAR(60) NOT NULL,
    "inviter_name" VARCHAR(80),
    "invited_by" UUID,
    "status" "InviteStatus" NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "responded_at" TIMESTAMP(3),

    CONSTRAINT "household_invites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "retailer_consents" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "purpose" VARCHAR(40) NOT NULL DEFAULT 'PURCHASE_LINKING',
    "channel" "ConsentChannel" NOT NULL,
    "granted_by" UUID,
    "store_id" UUID,
    "granted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "retailer_consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent_events" (
    "id" UUID NOT NULL,
    "customer_id" UUID,
    "mobile_hash" CHAR(64) NOT NULL,
    "tenant_id" UUID NOT NULL,
    "action" VARCHAR(10) NOT NULL,
    "channel" "ConsentChannel",
    "actor_type" VARCHAR(10) NOT NULL,
    "actor_id" UUID,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "household_items" (
    "id" UUID NOT NULL,
    "household_id" UUID NOT NULL,
    "product_id" UUID,
    "gtin" CHAR(14),
    "name" VARCHAR(200) NOT NULL,
    "brand" VARCHAR(80),
    "tenant_id" UUID,
    "sale_id" UUID,
    "sale_line_id" UUID,
    "batch_id" UUID,
    "batch_no" VARCHAR(40),
    "purchased_at" TIMESTAMP(3) NOT NULL,
    "expiry_date" DATE,
    "expiry_source" "ExpirySource",
    "qty" DECIMAL(12,3) NOT NULL,
    "uom" "UnitOfMeasure" NOT NULL DEFAULT 'PCS',
    "storage" "StorageArea" NOT NULL DEFAULT 'PANTRY',
    "status" "ItemStatus" NOT NULL DEFAULT 'ACTIVE',
    "status_at" TIMESTAMP(3),
    "price_paise" INTEGER,
    "added_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "household_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "item_events" (
    "id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "household_id" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "qty" DECIMAL(12,3),
    "value_paise" INTEGER,
    "days_left" INTEGER,
    "actor_id" UUID,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "item_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expiry_changes" (
    "id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "household_id" UUID NOT NULL,
    "old_date" DATE,
    "new_date" DATE NOT NULL,
    "source" "ExpirySource" NOT NULL,
    "reason" VARCHAR(200),
    "actor_id" UUID,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expiry_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "household_members_customer_id_idx" ON "household_members"("customer_id");

-- CreateIndex
CREATE INDEX "household_invites_mobile_status_idx" ON "household_invites"("mobile", "status");

-- CreateIndex
CREATE INDEX "retailer_consents_tenant_id_revoked_at_idx" ON "retailer_consents"("tenant_id", "revoked_at");

-- CreateIndex
CREATE UNIQUE INDEX "retailer_consents_customer_id_tenant_id_key" ON "retailer_consents"("customer_id", "tenant_id");

-- CreateIndex
CREATE INDEX "consent_events_tenant_id_at_idx" ON "consent_events"("tenant_id", "at");

-- CreateIndex
CREATE INDEX "consent_events_customer_id_at_idx" ON "consent_events"("customer_id", "at");

-- CreateIndex
CREATE INDEX "household_items_household_id_status_expiry_date_idx" ON "household_items"("household_id", "status", "expiry_date");

-- CreateIndex
CREATE INDEX "household_items_batch_id_idx" ON "household_items"("batch_id");

-- CreateIndex
CREATE INDEX "item_events_household_id_at_idx" ON "item_events"("household_id", "at");

-- CreateIndex
CREATE INDEX "item_events_item_id_at_idx" ON "item_events"("item_id", "at");

-- CreateIndex
CREATE INDEX "expiry_changes_item_id_at_idx" ON "expiry_changes"("item_id", "at");

-- AddForeignKey
ALTER TABLE "household_members" ADD CONSTRAINT "household_members_household_id_fkey" FOREIGN KEY ("household_id") REFERENCES "households"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "household_members" ADD CONSTRAINT "household_members_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "household_invites" ADD CONSTRAINT "household_invites_household_id_fkey" FOREIGN KEY ("household_id") REFERENCES "households"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retailer_consents" ADD CONSTRAINT "retailer_consents_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "household_items" ADD CONSTRAINT "household_items_household_id_fkey" FOREIGN KEY ("household_id") REFERENCES "households"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "item_events" ADD CONSTRAINT "item_events_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "household_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expiry_changes" ADD CONSTRAINT "expiry_changes_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "household_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ================================================================ Phase 8 hand-written part
-- Customer-side data belongs to a household, not a tenant. Every API request made by a
-- customer sets app.customer_id; the policies below show a household's rows to its members
-- only. Retailer data crosses into a household only through the SECURITY DEFINER functions
-- at the end, which check consent inside the database.

-- ------------------------------------------------------------ integrity
ALTER TABLE "household_members" ADD CONSTRAINT "household_members_role_chk" CHECK (role IN ('OWNER', 'MEMBER'));
ALTER TABLE "household_members" ADD CONSTRAINT "household_members_remind_chk"
  CHECK (cardinality(remind_days) <= 4 AND 0 <= ALL (remind_days) AND 30 >= ALL (remind_days));
ALTER TABLE "household_items" ADD CONSTRAINT "household_items_qty_chk" CHECK (qty >= 0);
ALTER TABLE "household_items" ADD CONSTRAINT "household_items_expiry_chk" CHECK ((expiry_date IS NULL) = (expiry_source IS NULL));
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_action_chk" CHECK (action IN ('GRANTED', 'REVOKED', 'ERASED'));
ALTER TABLE "consent_events" ADD CONSTRAINT "consent_events_actor_chk" CHECK (actor_type IN ('CUSTOMER', 'STAFF', 'SYSTEM'));
ALTER TABLE "item_events" ADD CONSTRAINT "item_events_kind_chk"
  CHECK (kind IN ('ADDED', 'CONSUMED', 'DISCARDED', 'REMOVED', 'EXPIRY_CHANGED', 'MOVED', 'RESTORED'));
ALTER TABLE "customers" ADD CONSTRAINT "customers_default_household_fkey"
  FOREIGN KEY ("default_household_id") REFERENCES "households"("id") ON DELETE SET NULL;
ALTER TABLE "retailer_consents" ADD CONSTRAINT "retailer_consents_tenant_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;

-- One pending invite per household and number.
CREATE UNIQUE INDEX "household_invites_pending_key" ON "household_invites" (household_id, mobile) WHERE status = 'PENDING';
-- Linking the same sale twice adds nothing (manual items have no sale line, so they're exempt).
CREATE UNIQUE INDEX "household_items_sale_part_key" ON "household_items" (household_id, sale_line_id, batch_id)
  NULLS NOT DISTINCT WHERE sale_line_id IS NOT NULL;
-- A shopper's bills across retailers (consent screen, history backfill) and their linked bills.
CREATE INDEX "sales_customer_mobile_idx" ON "sales" (customer_mobile) WHERE customer_mobile IS NOT NULL;
CREATE INDEX "sales_customer_id_idx" ON "sales" (customer_id, billed_at) WHERE customer_id IS NOT NULL;

-- ------------------------------------------------------------ context helpers
CREATE FUNCTION app_customer_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.customer_id', true), '')::uuid $$;

-- Households the signed-in customer belongs to. SECURITY DEFINER so policies can use it
-- without recursing into household_members' own policy.
CREATE FUNCTION app_customer_households() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT household_id FROM household_members WHERE customer_id = app_customer_id() $$;

CREATE FUNCTION app_customer_mobile() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT mobile FROM customers WHERE id = app_customer_id() $$;

-- ------------------------------------------------------------ row-level security
-- customers had none before Phase 8 (Phase 3 noted this). Now: yourself, your household,
-- the platform, and retailers you've consented to, and nobody else.
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers FORCE ROW LEVEL SECURITY;
CREATE POLICY customers_select ON customers FOR SELECT USING (
  id = app_customer_id()
  OR app_is_platform()
  OR id IN (SELECT m.customer_id FROM household_members m WHERE m.household_id IN (SELECT app_customer_households()))
  OR (app_tenant_id() IS NOT NULL AND EXISTS (
    SELECT 1 FROM retailer_consents rc WHERE rc.customer_id = customers.id AND rc.tenant_id = app_tenant_id() AND rc.revoked_at IS NULL))
);
CREATE POLICY customers_update ON customers FOR UPDATE
  USING (id = app_customer_id())
  WITH CHECK (id = app_customer_id() AND (default_household_id IS NULL OR default_household_id IN (SELECT app_customer_households())));
-- No INSERT or DELETE policy: customers are created by customer_upsert() and erased by erase_me().
REVOKE INSERT, UPDATE, DELETE ON customers FROM smartexpiry_app;
GRANT UPDATE (name, locale, default_household_id) ON customers TO smartexpiry_app;

ALTER TABLE households ENABLE ROW LEVEL SECURITY;
ALTER TABLE households FORCE ROW LEVEL SECURITY;
CREATE POLICY households_select ON households FOR SELECT
  USING (id IN (SELECT app_customer_households()) OR owner_id = app_customer_id() OR app_is_platform());
CREATE POLICY households_insert ON households FOR INSERT WITH CHECK (owner_id = app_customer_id());
CREATE POLICY households_update ON households FOR UPDATE USING (owner_id = app_customer_id()) WITH CHECK (owner_id = app_customer_id());

ALTER TABLE household_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE household_members FORCE ROW LEVEL SECURITY;
CREATE POLICY household_members_select ON household_members FOR SELECT
  USING (household_id IN (SELECT app_customer_households()) OR app_is_platform());
-- The owner's own row when creating a household; everyone else joins through household_accept_invite().
CREATE POLICY household_members_insert ON household_members FOR INSERT WITH CHECK (
  customer_id = app_customer_id() AND role = 'OWNER'
  AND EXISTS (SELECT 1 FROM households h WHERE h.id = household_id AND h.owner_id = app_customer_id())
);
CREATE POLICY household_members_update ON household_members FOR UPDATE
  USING (customer_id = app_customer_id()) WITH CHECK (customer_id = app_customer_id());
-- The owner removes others; members leave through household_leave() (it hands over ownership).
CREATE POLICY household_members_delete ON household_members FOR DELETE USING (
  customer_id <> app_customer_id()
  AND EXISTS (SELECT 1 FROM households h WHERE h.id = household_id AND h.owner_id = app_customer_id())
);

ALTER TABLE household_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE household_invites FORCE ROW LEVEL SECURITY;
CREATE POLICY household_invites_select ON household_invites FOR SELECT
  USING (household_id IN (SELECT app_customer_households()) OR mobile = app_customer_mobile() OR app_is_platform());
CREATE POLICY household_invites_insert ON household_invites FOR INSERT
  WITH CHECK (household_id IN (SELECT app_customer_households()) AND invited_by = app_customer_id());
CREATE POLICY household_invites_update ON household_invites FOR UPDATE
  USING (household_id IN (SELECT app_customer_households()) OR mobile = app_customer_mobile())
  WITH CHECK (household_id IN (SELECT app_customer_households()) OR mobile = app_customer_mobile());

ALTER TABLE household_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE household_items FORCE ROW LEVEL SECURITY;
CREATE POLICY household_items_member ON household_items FOR ALL
  USING (household_id IN (SELECT app_customer_households()))
  WITH CHECK (household_id IN (SELECT app_customer_households()));
CREATE POLICY household_items_platform ON household_items FOR SELECT USING (app_is_platform());

ALTER TABLE item_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE item_events FORCE ROW LEVEL SECURITY;
CREATE POLICY item_events_select ON item_events FOR SELECT USING (household_id IN (SELECT app_customer_households()));
CREATE POLICY item_events_insert ON item_events FOR INSERT WITH CHECK (
  household_id IN (SELECT app_customer_households())
  AND EXISTS (SELECT 1 FROM household_items i WHERE i.id = item_id AND i.household_id = item_events.household_id)
);

ALTER TABLE expiry_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE expiry_changes FORCE ROW LEVEL SECURITY;
CREATE POLICY expiry_changes_select ON expiry_changes FOR SELECT USING (household_id IN (SELECT app_customer_households()));
CREATE POLICY expiry_changes_insert ON expiry_changes FOR INSERT WITH CHECK (
  household_id IN (SELECT app_customer_households())
  AND EXISTS (SELECT 1 FROM household_items i WHERE i.id = item_id AND i.household_id = expiry_changes.household_id)
);

-- Consent: the customer and the retailer it names can both see it. The customer grants in
-- the app; a till can only record a consent the customer proved with an SMS code (POS_OTP).
ALTER TABLE retailer_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE retailer_consents FORCE ROW LEVEL SECURITY;
CREATE POLICY retailer_consents_select ON retailer_consents FOR SELECT
  USING (customer_id = app_customer_id() OR tenant_id = app_tenant_id() OR app_is_platform());
CREATE POLICY retailer_consents_insert ON retailer_consents FOR INSERT WITH CHECK (
  (customer_id = app_customer_id() AND channel IN ('APP', 'QR'))
  OR (tenant_id = app_tenant_id() AND channel = 'POS_OTP')
);
CREATE POLICY retailer_consents_update ON retailer_consents FOR UPDATE
  USING (customer_id = app_customer_id() OR tenant_id = app_tenant_id())
  WITH CHECK (customer_id = app_customer_id() OR (tenant_id = app_tenant_id() AND channel = 'POS_OTP' AND revoked_at IS NULL));

ALTER TABLE consent_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE consent_events FORCE ROW LEVEL SECURITY;
CREATE POLICY consent_events_select ON consent_events FOR SELECT
  USING (customer_id = app_customer_id() OR tenant_id = app_tenant_id() OR app_is_platform());
CREATE POLICY consent_events_insert ON consent_events FOR INSERT
  WITH CHECK (customer_id = app_customer_id() OR tenant_id = app_tenant_id());

-- ------------------------------------------------------------ grants
GRANT SELECT, INSERT ON households, household_members, household_invites, household_items, retailer_consents TO smartexpiry_app;
GRANT UPDATE (name) ON households TO smartexpiry_app;
GRANT UPDATE (remind_days, notify_push, daily_digest) ON household_members TO smartexpiry_app;
GRANT DELETE ON household_members TO smartexpiry_app;
GRANT UPDATE (status, responded_at) ON household_invites TO smartexpiry_app;
GRANT UPDATE (name, brand, qty, storage, status, status_at, expiry_date, expiry_source, updated_at) ON household_items TO smartexpiry_app;
GRANT UPDATE (channel, granted_by, store_id, granted_at, revoked_at) ON retailer_consents TO smartexpiry_app;
-- Logs are append-only.
GRANT SELECT, INSERT ON item_events, expiry_changes, consent_events TO smartexpiry_app;

-- ------------------------------------------------------------ cross-side functions
-- Internal helpers take a customer id, so the runtime role may not call them directly.

CREATE FUNCTION app_ensure_household(p_customer uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v uuid; v_name text;
BEGIN
  SELECT c.default_household_id, c.name INTO v, v_name FROM customers c WHERE c.id = p_customer;
  IF v IS NOT NULL AND EXISTS (SELECT 1 FROM household_members WHERE household_id = v AND customer_id = p_customer) THEN
    RETURN v;
  END IF;
  SELECT household_id INTO v FROM household_members WHERE customer_id = p_customer ORDER BY joined_at LIMIT 1;
  IF v IS NULL THEN
    INSERT INTO households (id, name, owner_id)
      VALUES (gen_random_uuid(), coalesce(nullif(split_part(trim(v_name), ' ', 1), '') || '''s home', 'Home'), p_customer)
      RETURNING id INTO v;
    INSERT INTO household_members (household_id, customer_id, role) VALUES (v, p_customer, 'OWNER');
  END IF;
  UPDATE customers SET default_household_id = v WHERE id = p_customer;
  RETURN v;
END $$;

-- Adds a sale's lines to the customer's household: one item per batch taken (FEFO), with the
-- batch's expiry; an imported bill's reported expiry wins over our batch. Lines fully returned
-- are skipped. With p_backfill, only items that haven't expired yet are added.
CREATE FUNCTION app_link_sale(p_sale uuid, p_customer uuid, p_backfill boolean) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s record; v_household uuid; n integer;
BEGIN
  SELECT id, tenant_id, billed_at INTO s FROM sales WHERE id = p_sale;
  IF NOT FOUND THEN RETURN 0; END IF;
  v_household := app_ensure_household(p_customer);
  UPDATE sales SET customer_id = p_customer WHERE id = p_sale AND customer_id IS DISTINCT FROM p_customer;

  WITH lines AS (
    SELECT l.id AS line_id, l.qty AS line_qty, l.returned_qty, l.total_paise, l.reported_batch_no, l.reported_expiry,
           p.id AS product_id, p.gtin, p.name, p.brand, p.uom, p.category, p.net_quantity
    FROM sale_lines l
    JOIN tenant_products tp ON tp.tenant_id = l.tenant_id AND tp.id = l.tenant_product_id
    JOIN products p ON p.id = tp.product_id
    WHERE l.tenant_id = s.tenant_id AND l.sale_id = p_sale AND l.returned_qty < l.qty
  ), parts AS (
    SELECT ln.*, a.batch_id, b.batch_no, coalesce(b.expiry_date, b.best_before_date) AS batch_expiry, a.qty AS part_qty
    FROM lines ln
    JOIN sale_allocations a ON a.tenant_id = s.tenant_id AND a.sale_line_id = ln.line_id
    JOIN batches b ON b.tenant_id = s.tenant_id AND b.id = a.batch_id
    UNION ALL
    SELECT ln.*, NULL::uuid, NULL::text, NULL::date, ln.line_qty FROM lines ln
    WHERE NOT EXISTS (SELECT 1 FROM sale_allocations a WHERE a.tenant_id = s.tenant_id AND a.sale_line_id = ln.line_id)
  ), dated AS (
    SELECT parts.*, coalesce(reported_expiry, batch_expiry) AS expiry,
      CASE WHEN reported_expiry IS NOT NULL THEN 'POS_IMPORT' WHEN batch_expiry IS NOT NULL THEN 'RETAILER_BATCH' END AS source
    FROM parts
  ), ins AS (
    INSERT INTO household_items (id, household_id, product_id, gtin, name, brand, tenant_id, sale_id, sale_line_id, batch_id, batch_no,
                                 purchased_at, expiry_date, expiry_source, qty, uom, storage, price_paise, updated_at)
    SELECT gen_random_uuid(), v_household, product_id, gtin, left(name || coalesce(' ' || net_quantity, ''), 200), left(brand, 80),
           s.tenant_id, p_sale, line_id, batch_id, coalesce(batch_no, reported_batch_no), s.billed_at,
           expiry, source::"ExpirySource", part_qty, uom,
           (CASE WHEN category ILIKE ANY (ARRAY['%frozen%', '%ice cream%']) THEN 'FREEZER'
                 WHEN category ILIKE ANY (ARRAY['%dairy%', '%milk%', '%vegetable%', '%fruit%', '%meat%', '%fish%', '%egg%']) THEN 'FRIDGE'
                 ELSE 'PANTRY' END)::"StorageArea",
           round(total_paise * part_qty / nullif(line_qty, 0))::int, now()
    FROM dated
    WHERE NOT p_backfill OR expiry >= current_date
    ON CONFLICT (household_id, sale_line_id, batch_id) WHERE sale_line_id IS NOT NULL DO NOTHING
    RETURNING id, household_id, qty, price_paise
  )
  INSERT INTO item_events (id, item_id, household_id, kind, qty, value_paise, at)
  SELECT gen_random_uuid(), id, household_id, 'ADDED', qty, price_paise, now() FROM ins;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

REVOKE EXECUTE ON FUNCTION app_ensure_household(uuid), app_link_sale(uuid, uuid, boolean) FROM PUBLIC;

-- Retailer side, in the same transaction as the sale (till, offline sync, import): links the
-- bill if its mobile belongs to a customer who has consented to this retailer.
CREATE FUNCTION link_sale_to_household(p_sale uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s record; v_customer uuid;
BEGIN
  SELECT tenant_id, customer_mobile INTO s FROM sales WHERE id = p_sale;
  IF NOT FOUND OR s.tenant_id IS DISTINCT FROM app_tenant_id() OR s.customer_mobile IS NULL THEN RETURN 0; END IF;
  SELECT c.id INTO v_customer FROM customers c
    JOIN retailer_consents rc ON rc.customer_id = c.id AND rc.tenant_id = s.tenant_id AND rc.revoked_at IS NULL
    WHERE c.mobile = s.customer_mobile;
  IF v_customer IS NULL THEN RETURN 0; END IF;
  RETURN app_link_sale(p_sale, v_customer, false);
END $$;

-- Customer side, right after granting consent: links that retailer's bills from the last
-- p_days days to purchase history, and adds what hasn't expired yet.
CREATE FUNCTION link_my_purchases(p_tenant uuid, p_days integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_customer uuid := app_customer_id(); v_mobile text; r record; n integer := 0;
BEGIN
  IF v_customer IS NULL OR NOT EXISTS (
    SELECT 1 FROM retailer_consents WHERE customer_id = v_customer AND tenant_id = p_tenant AND revoked_at IS NULL) THEN
    RETURN 0;
  END IF;
  SELECT mobile INTO v_mobile FROM customers WHERE id = v_customer;
  FOR r IN SELECT id FROM sales WHERE tenant_id = p_tenant AND customer_mobile = v_mobile
             AND billed_at >= now() - make_interval(days => least(greatest(p_days, 0), 90)) ORDER BY billed_at LOOP
    n := n + app_link_sale(r.id, v_customer, true);
  END LOOP;
  RETURN n;
END $$;

-- UC-11: after revoking, the retailer's bills are no longer linked to the customer. Items
-- already on the shelf stay: they are the household's.
CREATE FUNCTION unlink_my_purchases(p_tenant uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer;
BEGIN
  IF app_customer_id() IS NULL THEN RETURN 0; END IF;
  UPDATE sales SET customer_id = NULL WHERE tenant_id = p_tenant AND customer_id = app_customer_id();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- A retailer corrected a batch's expiry: households holding that batch get the new date,
-- with the reason in their history. Items whose date the customer set themselves are left alone.
CREATE FUNCTION household_batch_expiry_corrected(p_batch uuid, p_new date, p_reason text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_tenant uuid := app_tenant_id(); n integer;
BEGIN
  IF v_tenant IS NULL THEN RETURN 0; END IF;
  WITH old AS (
    SELECT id, expiry_date FROM household_items
    WHERE batch_id = p_batch AND tenant_id = v_tenant AND expiry_source = 'RETAILER_BATCH' AND status = 'ACTIVE'
      AND expiry_date IS DISTINCT FROM p_new
    FOR UPDATE
  ), upd AS (
    UPDATE household_items h SET expiry_date = p_new, updated_at = now() FROM old WHERE h.id = old.id
    RETURNING h.id, h.household_id, old.expiry_date AS old_date
  )
  INSERT INTO expiry_changes (id, item_id, household_id, old_date, new_date, source, reason, at)
  SELECT gen_random_uuid(), id, household_id, old_date, p_new, 'RETAILER_BATCH', left('The shop corrected this batch: ' || p_reason, 200), now() FROM upd;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Sign-in with a verified mobile (app) or a till consent proved with an SMS code.
CREATE FUNCTION customer_upsert(p_mobile text, p_name text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v uuid;
BEGIN
  INSERT INTO customers (id, mobile, name, mobile_verified_at)
    VALUES (gen_random_uuid(), p_mobile, nullif(trim(p_name), ''), now())
  ON CONFLICT (mobile) DO UPDATE SET mobile_verified_at = now(), name = coalesce(customers.name, EXCLUDED.name)
  RETURNING id INTO v;
  PERFORM app_ensure_household(v);
  RETURN v;
END $$;

CREATE FUNCTION household_accept_invite(p_invite uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_me uuid := app_customer_id(); inv record;
BEGIN
  SELECT * INTO inv FROM household_invites WHERE id = p_invite FOR UPDATE;
  IF v_me IS NULL OR NOT FOUND OR inv.mobile IS DISTINCT FROM (SELECT mobile FROM customers WHERE id = v_me) THEN
    RAISE EXCEPTION 'INVITE_NOT_FOUND';
  END IF;
  IF inv.status <> 'PENDING' OR inv.expires_at < now() THEN RAISE EXCEPTION 'INVITE_NOT_VALID'; END IF;
  IF NOT EXISTS (SELECT 1 FROM household_members WHERE household_id = inv.household_id AND customer_id = v_me) THEN
    IF (SELECT count(*) FROM household_members WHERE household_id = inv.household_id) >= 6 THEN RAISE EXCEPTION 'HOUSEHOLD_FULL'; END IF;
    INSERT INTO household_members (household_id, customer_id, role) VALUES (inv.household_id, v_me, 'MEMBER');
  END IF;
  UPDATE household_invites SET status = 'ACCEPTED', responded_at = now() WHERE id = p_invite;
  UPDATE customers SET default_household_id = inv.household_id WHERE id = v_me;
  RETURN inv.household_id;
END $$;

-- Leave a household. An owner hands it to the longest-standing member; the last member can't
-- leave (there would be nothing to leave). Returns the household the app should open next.
CREATE FUNCTION household_leave(p_household uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_me uuid := app_customer_id(); v_role text; v_next uuid;
BEGIN
  SELECT role INTO v_role FROM household_members WHERE household_id = p_household AND customer_id = v_me;
  IF v_role IS NULL THEN RAISE EXCEPTION 'NOT_A_MEMBER'; END IF;
  IF (SELECT count(*) FROM household_members WHERE household_id = p_household) = 1 THEN RAISE EXCEPTION 'LAST_MEMBER'; END IF;
  DELETE FROM household_members WHERE household_id = p_household AND customer_id = v_me;
  IF v_role = 'OWNER' THEN
    SELECT customer_id INTO v_next FROM household_members WHERE household_id = p_household ORDER BY joined_at LIMIT 1;
    UPDATE household_members SET role = 'OWNER' WHERE household_id = p_household AND customer_id = v_next;
    UPDATE households SET owner_id = v_next WHERE id = p_household;
  END IF;
  UPDATE customers SET default_household_id = NULL WHERE id = v_me AND default_household_id = p_household;
  RETURN app_ensure_household(v_me);
END $$;

-- FR-APP-07: the customer's linked bills across retailers.
CREATE FUNCTION my_purchases(p_limit integer)
RETURNS TABLE (sale_id uuid, tenant_id uuid, retailer text, store text, city text, invoice_no text, billed_at timestamp(3), total_paise integer, items jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.id, s.tenant_id, t.legal_name, st.name, st.city, s.invoice_no::text, s.billed_at, s.total_paise,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('name', p.name, 'qty', l.qty, 'totalPaise', l.total_paise) ORDER BY l.line_no), '[]'::jsonb)
       FROM sale_lines l
       JOIN tenant_products tp ON tp.tenant_id = l.tenant_id AND tp.id = l.tenant_product_id
       JOIN products p ON p.id = tp.product_id
      WHERE l.tenant_id = s.tenant_id AND l.sale_id = s.id)
  FROM sales s
  JOIN tenants t ON t.id = s.tenant_id
  JOIN stores st ON st.tenant_id = s.tenant_id AND st.id = s.store_id
  WHERE app_customer_id() IS NOT NULL AND s.customer_id = app_customer_id()
  ORDER BY s.billed_at DESC
  LIMIT least(greatest(p_limit, 1), 200)
$$;

-- Retailers where the customer's number is on a bill, or who hold a consent: the consent screen.
CREATE FUNCTION my_retailers()
RETURNS TABLE (tenant_id uuid, name text, city text, visits bigint, last_visit timestamp(3), channel text, granted_at timestamp(3), revoked_at timestamp(3))
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH me AS (SELECT id, mobile FROM customers WHERE id = app_customer_id()),
  v AS (SELECT s.tenant_id, count(*) AS visits, max(s.billed_at) AS last FROM sales s, me WHERE s.customer_mobile = me.mobile GROUP BY s.tenant_id)
  SELECT t.id, t.legal_name, t.city, coalesce(v.visits, 0), v.last, rc.channel::text, rc.granted_at, rc.revoked_at
  FROM tenants t
  LEFT JOIN v ON v.tenant_id = t.id
  LEFT JOIN retailer_consents rc ON rc.tenant_id = t.id AND rc.customer_id = (SELECT id FROM me)
  WHERE (SELECT id FROM me) IS NOT NULL AND (v.tenant_id IS NOT NULL OR rc.id IS NOT NULL)
  ORDER BY v.last DESC NULLS LAST, t.legal_name
$$;

-- DPDP erasure. Shared households keep their items (they belong to the household); a household
-- only this customer was in is deleted with its items. The consent log keeps a hash of the mobile.
CREATE FUNCTION erase_me() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_me uuid := app_customer_id(); v_mobile text; h record; v_next uuid;
BEGIN
  SELECT mobile INTO v_mobile FROM customers WHERE id = v_me;
  IF v_mobile IS NULL THEN RAISE EXCEPTION 'NOT_SIGNED_IN'; END IF;
  INSERT INTO consent_events (id, customer_id, mobile_hash, tenant_id, action, actor_type, at)
    SELECT gen_random_uuid(), NULL, encode(sha256(convert_to(v_mobile, 'UTF8')), 'hex'), tenant_id, 'ERASED', 'SYSTEM', now()
    FROM retailer_consents WHERE customer_id = v_me;
  UPDATE consent_events SET customer_id = NULL WHERE customer_id = v_me;
  UPDATE sales SET customer_id = NULL WHERE customer_id = v_me;
  UPDATE customers SET default_household_id = NULL WHERE id = v_me;
  FOR h IN SELECT household_id, role FROM household_members WHERE customer_id = v_me LOOP
    IF (SELECT count(*) FROM household_members WHERE household_id = h.household_id) = 1 THEN
      DELETE FROM households WHERE id = h.household_id;
    ELSE
      DELETE FROM household_members WHERE household_id = h.household_id AND customer_id = v_me;
      IF h.role = 'OWNER' THEN
        SELECT customer_id INTO v_next FROM household_members WHERE household_id = h.household_id ORDER BY joined_at LIMIT 1;
        UPDATE household_members SET role = 'OWNER' WHERE household_id = h.household_id AND customer_id = v_next;
        UPDATE households SET owner_id = v_next WHERE id = h.household_id;
      END IF;
    END IF;
  END LOOP;
  UPDATE household_items SET added_by = NULL WHERE added_by = v_me;
  UPDATE item_events SET actor_id = NULL WHERE actor_id = v_me;
  UPDATE expiry_changes SET actor_id = NULL WHERE actor_id = v_me;
  UPDATE household_invites SET invited_by = NULL WHERE invited_by = v_me;
  UPDATE household_invites SET status = 'CANCELLED', responded_at = now() WHERE mobile = v_mobile AND status = 'PENDING';
  DELETE FROM refresh_tokens WHERE subject_type = 'CUSTOMER' AND subject_id = v_me;
  DELETE FROM customers WHERE id = v_me;
END $$;

GRANT EXECUTE ON FUNCTION app_customer_id(), app_customer_households(), app_customer_mobile(),
  link_sale_to_household(uuid), link_my_purchases(uuid, integer), unlink_my_purchases(uuid),
  household_batch_expiry_corrected(uuid, date, text), customer_upsert(text, text), household_accept_invite(uuid),
  household_leave(uuid), my_purchases(integer), my_retailers(), erase_me() TO smartexpiry_app;

-- The household the app should open: the default if still a member, else another, else a new one.
CREATE FUNCTION ensure_my_household() RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF app_customer_id() IS NULL THEN RAISE EXCEPTION 'NOT_SIGNED_IN'; END IF;
  RETURN app_ensure_household(app_customer_id());
END $$;
GRANT EXECUTE ON FUNCTION ensure_my_household() TO smartexpiry_app;
