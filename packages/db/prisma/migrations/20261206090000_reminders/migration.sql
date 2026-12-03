-- Phase 9: reminder engine and notifications (FR-REM-01..06, UC-07, UC-08).

-- CreateEnum
CREATE TYPE "ReminderStatus" AS ENUM ('PENDING', 'SENT', 'CANCELLED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "NotificationChannel" AS ENUM ('IN_APP', 'PUSH', 'EMAIL');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('QUEUED', 'SENT', 'DELIVERED', 'FAILED', 'OPENED', 'SUPPRESSED');

-- AlterTable
ALTER TABLE "customers" ADD COLUMN     "email" VARCHAR(160),
ADD COLUMN     "email_reminders" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "email_verified_at" TIMESTAMP(3),
ADD COLUMN     "quiet_end" CHAR(5),
ADD COLUMN     "quiet_start" CHAR(5),
ADD COLUMN     "remind_at" CHAR(5) NOT NULL DEFAULT '09:00';

-- AlterTable
ALTER TABLE "household_items" ADD COLUMN     "reminders_dirty" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "household_members" ALTER COLUMN "remind_days" SET DEFAULT ARRAY[]::INTEGER[];

-- CreateTable
CREATE TABLE "reminder_rules" (
    "id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "label" VARCHAR(60) NOT NULL,
    "min_shelf_hrs" INTEGER NOT NULL,
    "max_shelf_hrs" INTEGER,
    "offsets_hrs" INTEGER[],
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reminder_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reminders" (
    "id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "household_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "dedupe_key" VARCHAR(160) NOT NULL,
    "rule_version" INTEGER,
    "days_before" INTEGER,
    "expiry_date" DATE NOT NULL,
    "due_at" TIMESTAMP(3) NOT NULL,
    "status" "ReminderStatus" NOT NULL DEFAULT 'PENDING',
    "status_reason" VARCHAR(60),
    "sent_at" TIMESTAMP(3),
    "notification_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reminders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "household_id" UUID,
    "item_id" UUID,
    "kind" VARCHAR(20) NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "body" VARCHAR(1000) NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "provider" VARCHAR(20),
    "provider_msg_id" VARCHAR(200),
    "status" "NotificationStatus" NOT NULL DEFAULT 'QUEUED',
    "error" VARCHAR(300),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMP(3),
    "delivered_at" TIMESTAMP(3),
    "opened_at" TIMESTAMP(3),
    "read_at" TIMESTAMP(3),

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_tokens" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "token" VARCHAR(300) NOT NULL,
    "provider" VARCHAR(10) NOT NULL,
    "platform" VARCHAR(10) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disabled_at" TIMESTAMP(3),

    CONSTRAINT "device_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_digests" (
    "user_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "alerts" INTEGER NOT NULL,

    CONSTRAINT "staff_digests_pkey" PRIMARY KEY ("user_id","day")
);

-- CreateIndex
CREATE UNIQUE INDEX "reminder_rules_version_min_shelf_hrs_key" ON "reminder_rules"("version", "min_shelf_hrs");

-- CreateIndex
CREATE UNIQUE INDEX "reminders_dedupe_key_key" ON "reminders"("dedupe_key");

-- CreateIndex
CREATE INDEX "reminders_status_due_at_idx" ON "reminders"("status", "due_at");

-- CreateIndex
CREATE INDEX "reminders_item_id_status_idx" ON "reminders"("item_id", "status");

-- CreateIndex
CREATE INDEX "reminders_customer_id_status_due_at_idx" ON "reminders"("customer_id", "status", "due_at");

-- CreateIndex
CREATE INDEX "notifications_customer_id_channel_created_at_idx" ON "notifications"("customer_id", "channel", "created_at");

-- CreateIndex
CREATE INDEX "notifications_group_id_idx" ON "notifications"("group_id");

-- CreateIndex
CREATE INDEX "notifications_status_channel_idx" ON "notifications"("status", "channel");

-- CreateIndex
CREATE INDEX "notifications_created_at_idx" ON "notifications"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "device_tokens_token_key" ON "device_tokens"("token");

-- CreateIndex
CREATE INDEX "device_tokens_customer_id_idx" ON "device_tokens"("customer_id");

-- AddForeignKey
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "household_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_tokens" ADD CONSTRAINT "device_tokens_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ======================================================================= hand-written

-- Phase 8 stored [3,1] as every member's default; from now on an empty list means "the suggested schedule".
UPDATE household_members SET remind_days = '{}' WHERE remind_days = '{3,1}';
-- Only items on the shelf with a date need reminders.
UPDATE household_items SET reminders_dirty = (status = 'ACTIVE' AND expiry_date IS NOT NULL);
CREATE INDEX "household_items_reminders_dirty_idx" ON "household_items" (id) WHERE reminders_dirty;

ALTER TABLE "customers" ADD CONSTRAINT "customers_remind_at_chk" CHECK (remind_at ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
ALTER TABLE "customers" ADD CONSTRAINT "customers_quiet_hours_chk" CHECK (
  (quiet_start IS NULL AND quiet_end IS NULL)
  OR (quiet_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND quiet_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND quiet_start <> quiet_end));
ALTER TABLE "customers" ADD CONSTRAINT "customers_email_chk" CHECK (email IS NULL OR email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$');
ALTER TABLE "customers" ADD CONSTRAINT "customers_email_reminders_chk" CHECK (NOT email_reminders OR email_verified_at IS NOT NULL);
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_kind_chk" CHECK (kind IN ('SCHEDULED', 'CATCH_UP', 'SNOOZE'));
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_chk" CHECK (kind IN ('REMINDER', 'DIGEST', 'EXPIRY_CORRECTED', 'INVITE', 'TEST'));
ALTER TABLE "device_tokens" ADD CONSTRAINT "device_tokens_provider_chk" CHECK (provider IN ('EXPO', 'FCM'));
ALTER TABLE "device_tokens" ADD CONSTRAINT "device_tokens_platform_chk" CHECK (platform IN ('ios', 'android', 'web'));
ALTER TABLE "reminder_rules" ADD CONSTRAINT "reminder_rules_chk" CHECK (
  version > 0 AND min_shelf_hrs >= 0 AND (max_shelf_hrs IS NULL OR max_shelf_hrs > min_shelf_hrs)
  AND cardinality(offsets_hrs) BETWEEN 1 AND 4 AND 0 <= ALL (offsets_hrs));
ALTER TABLE "staff_digests" ADD CONSTRAINT "staff_digests_user_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

-- Version 1: the table in SRS M8. "0" is the morning of the expiry day.
INSERT INTO reminder_rules (id, version, label, min_shelf_hrs, max_shelf_hrs, offsets_hrs) VALUES
  (gen_random_uuid(), 1, 'Under 1 day', 0, 24, '{6,0}'),
  (gen_random_uuid(), 1, '1–2 days', 24, 72, '{12,0}'),
  (gen_random_uuid(), 1, '3–7 days', 72, 192, '{24,0}'),
  (gen_random_uuid(), 1, '8–30 days', 192, 744, '{72,24}'),
  (gen_random_uuid(), 1, '1–6 months', 744, 4392, '{168,48}'),
  (gen_random_uuid(), 1, '6–12 months', 4392, 8784, '{336,72}'),
  (gen_random_uuid(), 1, 'Above 12 months', 8784, NULL, '{720,168}');

-- ------------------------------------------------------------ the reminder worker's context
-- The planner and sender read across households (which members to remind, in what language) and
-- write reminders and notifications. They set app.worker; requests never do.
CREATE FUNCTION app_is_worker() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT coalesce(current_setting('app.worker', true), '') = 'on' $$;
GRANT EXECUTE ON FUNCTION app_is_worker() TO smartexpiry_app;

CREATE POLICY customers_worker ON customers FOR SELECT USING (app_is_worker());
CREATE POLICY households_worker ON households FOR SELECT USING (app_is_worker());
CREATE POLICY household_members_worker ON household_members FOR SELECT USING (app_is_worker());
CREATE POLICY household_items_worker_select ON household_items FOR SELECT USING (app_is_worker());
CREATE POLICY household_items_worker_update ON household_items FOR UPDATE USING (app_is_worker()) WITH CHECK (app_is_worker());
CREATE POLICY expiry_changes_worker ON expiry_changes FOR SELECT USING (app_is_worker());
GRANT UPDATE (reminders_dirty) ON household_items TO smartexpiry_app;
GRANT UPDATE (email, email_verified_at, remind_at, quiet_start, quiet_end, email_reminders) ON customers TO smartexpiry_app;

ALTER TABLE reminder_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE reminder_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY reminder_rules_select ON reminder_rules FOR SELECT USING (true);
-- Published through reminder_rules_publish(), which checks the platform context.
GRANT SELECT ON reminder_rules TO smartexpiry_app;

ALTER TABLE reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE reminders FORCE ROW LEVEL SECURITY;
CREATE POLICY reminders_own ON reminders FOR SELECT USING (customer_id = app_customer_id() OR app_is_platform());
CREATE POLICY reminders_worker ON reminders FOR ALL USING (app_is_worker()) WITH CHECK (app_is_worker());
GRANT SELECT, INSERT, UPDATE ON reminders TO smartexpiry_app;

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY notifications_own_select ON notifications FOR SELECT USING (customer_id = app_customer_id() OR app_is_platform());
-- Customers only mark their own as read or opened (column grants below).
CREATE POLICY notifications_own_update ON notifications FOR UPDATE
  USING (customer_id = app_customer_id()) WITH CHECK (customer_id = app_customer_id());
CREATE POLICY notifications_worker ON notifications FOR ALL USING (app_is_worker()) WITH CHECK (app_is_worker());
GRANT SELECT, INSERT ON notifications TO smartexpiry_app;
GRANT UPDATE (status, provider, provider_msg_id, error, attempts, sent_at, delivered_at, opened_at, read_at) ON notifications TO smartexpiry_app;

ALTER TABLE device_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE device_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY device_tokens_own ON device_tokens FOR ALL
  USING (customer_id = app_customer_id()) WITH CHECK (customer_id = app_customer_id());
CREATE POLICY device_tokens_worker ON device_tokens FOR ALL USING (app_is_worker()) WITH CHECK (app_is_worker());
GRANT SELECT, INSERT, UPDATE, DELETE ON device_tokens TO smartexpiry_app;

ALTER TABLE staff_digests ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_digests FORCE ROW LEVEL SECURITY;
CREATE POLICY staff_digests_worker ON staff_digests FOR ALL USING (app_is_worker()) WITH CHECK (app_is_worker());
GRANT SELECT, INSERT ON staff_digests TO smartexpiry_app;

-- ------------------------------------------------------------ keeping reminders right (FR-REM-03, FR-REM-04)
-- Whatever path changes an item (the app, a till link, an import, a retailer's batch correction),
-- its pending reminders are cancelled in the same transaction and the item is marked for planning.
-- The API plans what its own transaction marked before committing; the worker sweeps the rest.
CREATE FUNCTION household_items_reminders_trg() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.reminders_dirty := (NEW.status = 'ACTIVE' AND NEW.expiry_date IS NOT NULL);
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status OR NEW.expiry_date IS DISTINCT FROM OLD.expiry_date
     OR NEW.purchased_at IS DISTINCT FROM OLD.purchased_at OR NEW.household_id IS DISTINCT FROM OLD.household_id THEN
    UPDATE reminders SET status = 'CANCELLED',
      status_reason = CASE WHEN NEW.status <> 'ACTIVE' THEN 'item_' || lower(NEW.status::text)
                           WHEN NEW.expiry_date IS DISTINCT FROM OLD.expiry_date THEN 'expiry_changed' ELSE 'replanned' END
    WHERE item_id = NEW.id AND status = 'PENDING';
    NEW.reminders_dirty := (NEW.status = 'ACTIVE' AND NEW.expiry_date IS NOT NULL);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER household_items_reminders BEFORE INSERT OR UPDATE ON household_items
  FOR EACH ROW EXECUTE FUNCTION household_items_reminders_trg();

-- Someone joined, left or changed their days: that household's items are re-planned. The planner
-- cancels whatever no longer fits (including reminders of a member who left).
CREATE FUNCTION household_members_reminders_trg() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_household uuid := coalesce(NEW.household_id, OLD.household_id); v_customer uuid := coalesce(NEW.customer_id, OLD.customer_id);
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.remind_days IS NOT DISTINCT FROM OLD.remind_days THEN RETURN NEW; END IF;
  IF TG_OP = 'DELETE' THEN
    UPDATE reminders SET status = 'CANCELLED', status_reason = 'left_household'
    WHERE household_id = v_household AND customer_id = v_customer AND status = 'PENDING';
  ELSE
    UPDATE household_items SET reminders_dirty = true
    WHERE household_id = v_household AND status = 'ACTIVE' AND expiry_date IS NOT NULL AND NOT reminders_dirty;
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER household_members_reminders AFTER INSERT OR UPDATE OR DELETE ON household_members
  FOR EACH ROW EXECUTE FUNCTION household_members_reminders_trg();

-- A new reminder time or quiet hours move every pending reminder of that customer.
CREATE FUNCTION customers_reminders_trg() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.remind_at IS DISTINCT FROM OLD.remind_at OR NEW.quiet_start IS DISTINCT FROM OLD.quiet_start OR NEW.quiet_end IS DISTINCT FROM OLD.quiet_end THEN
    UPDATE household_items SET reminders_dirty = true
    WHERE household_id IN (SELECT household_id FROM household_members WHERE customer_id = NEW.id)
      AND status = 'ACTIVE' AND expiry_date IS NOT NULL AND NOT reminders_dirty;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customers_reminders AFTER UPDATE ON customers
  FOR EACH ROW EXECUTE FUNCTION customers_reminders_trg();

-- FR-REM-01: the Super Admin publishes a new version of the rules; every dated item on a shelf is re-planned.
CREATE FUNCTION reminder_rules_publish(p_rules jsonb, p_actor uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_version integer;
BEGIN
  IF NOT app_is_platform() THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  SELECT coalesce(max(version), 0) + 1 INTO v_version FROM reminder_rules;
  INSERT INTO reminder_rules (id, version, label, min_shelf_hrs, max_shelf_hrs, offsets_hrs, created_by, created_at)
  SELECT gen_random_uuid(), v_version, r->>'label', (r->>'minShelfHrs')::int, nullif(r->>'maxShelfHrs', '')::int,
         ARRAY(SELECT jsonb_array_elements_text(r->'offsetsHrs')::int), p_actor, now()
  FROM jsonb_array_elements(p_rules) r;
  UPDATE household_items SET reminders_dirty = true WHERE status = 'ACTIVE' AND expiry_date IS NOT NULL AND NOT reminders_dirty;
  RETURN v_version;
END $$;
GRANT EXECUTE ON FUNCTION reminder_rules_publish(jsonb, uuid) TO smartexpiry_app;
