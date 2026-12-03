-- Phase 10: reports and admin. Message templates editable by Super Admin, and indexes for reports
-- and audit search.

CREATE TABLE "message_templates" (
    "key" VARCHAR(40) NOT NULL,
    "locale" VARCHAR(8) NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "updated_by" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_templates_pkey" PRIMARY KEY ("key","locale")
);
ALTER TABLE message_templates ADD CONSTRAINT message_templates_key_chk
  CHECK (key IN ('reminder.upcoming', 'reminder.expired', 'reminder.digest', 'expiry.corrected', 'household.invite', 'test'));
ALTER TABLE message_templates ADD CONSTRAINT message_templates_locale_chk CHECK (locale IN ('en-IN', 'hi-IN'));
ALTER TABLE message_templates ADD CONSTRAINT message_templates_text_chk
  CHECK (length(btrim(title)) BETWEEN 1 AND 200 AND length(btrim(body)) BETWEEN 1 AND 600);

-- Super Admin writes; the worker (and Super Admin) read. Nobody else needs them.
ALTER TABLE message_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE message_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY message_templates_select ON message_templates FOR SELECT USING (app_is_platform() OR app_is_worker());
CREATE POLICY message_templates_insert ON message_templates FOR INSERT WITH CHECK (app_is_platform());
CREATE POLICY message_templates_update ON message_templates FOR UPDATE USING (app_is_platform()) WITH CHECK (app_is_platform());
CREATE POLICY message_templates_delete ON message_templates FOR DELETE USING (app_is_platform());
GRANT SELECT, INSERT, UPDATE, DELETE ON message_templates TO smartexpiry_app;

CREATE INDEX "audit_logs_at_idx" ON "audit_logs"("at");
CREATE INDEX "audit_logs_tenant_id_action_idx" ON "audit_logs"("tenant_id", "action");
CREATE INDEX "payments_tenant_id_sale_id_idx" ON "payments"("tenant_id", "sale_id");
CREATE INDEX "sale_returns_tenant_id_created_at_idx" ON "sale_returns"("tenant_id", "created_at");
