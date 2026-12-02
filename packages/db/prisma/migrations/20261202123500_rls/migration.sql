-- Row-level security for tenant isolation (Phase 1, NFR "Tenant isolation").
--
-- Every API request runs inside a transaction that first calls
--   set_config('app.tenant_id', <uuid> or '', true)  -- active tenant
--   set_config('app.user_id',   <uuid> or '', true)  -- signed-in staff user
--   set_config('app.platform',  'on' or 'off', true) -- Super Admin requests only
-- The API connects as smartexpiry_app, which is not a superuser and has no BYPASSRLS,
-- so these policies hold even if application code forgets a tenant filter.

-- Runtime role. Docker init creates it with a password; managed databases may not.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'smartexpiry_app') THEN
    CREATE ROLE smartexpiry_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;

-- ------------------------------------------------------------ context helpers
CREATE FUNCTION app_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE FUNCTION app_is_platform() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT coalesce(current_setting('app.platform', true), '') = 'on' $$;

-- ------------------------------------------------------------ role integrity
-- SUPER_ADMIN is the only platform-scoped role; every other role needs a tenant.
ALTER TABLE user_roles ADD CONSTRAINT user_roles_scope_chk
  CHECK ((role = 'SUPER_ADMIN') = (tenant_id IS NULL));
-- A store-scoped role must name its tenant, so the composite FK pins the store to it.
ALTER TABLE user_roles ADD CONSTRAINT user_roles_store_tenant_chk
  CHECK (store_id IS NULL OR tenant_id IS NOT NULL);
CREATE UNIQUE INDEX user_roles_assignment_key
  ON user_roles (user_id, tenant_id, store_id, role) NULLS NOT DISTINCT;

-- Users who hold a role in a tenant. SECURITY DEFINER so policies on other tables can
-- consult role assignments without recursing into the user_roles policies.
CREATE FUNCTION app_user_in_tenant(p_user uuid, p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id = p_user AND tenant_id = p_tenant) $$;

-- ------------------------------------------------------------ tenants
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenants_select ON tenants FOR SELECT USING (
  app_is_platform()
  OR id = app_tenant_id()
  OR app_user_in_tenant(app_user_id(), id)
);
CREATE POLICY tenants_insert ON tenants FOR INSERT WITH CHECK (app_is_platform() OR id = app_tenant_id());
CREATE POLICY tenants_update ON tenants FOR UPDATE
  USING (app_is_platform() OR id = app_tenant_id())
  WITH CHECK (app_is_platform() OR id = app_tenant_id());
CREATE POLICY tenants_delete ON tenants FOR DELETE USING (app_is_platform());

-- ------------------------------------------------------------ subscriptions
-- Tenants read their plan; only the platform changes it after registration.
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;
CREATE POLICY subscriptions_select ON subscriptions FOR SELECT USING (app_is_platform() OR tenant_id = app_tenant_id());
CREATE POLICY subscriptions_insert ON subscriptions FOR INSERT WITH CHECK (app_is_platform() OR tenant_id = app_tenant_id());
CREATE POLICY subscriptions_update ON subscriptions FOR UPDATE USING (app_is_platform()) WITH CHECK (app_is_platform());
CREATE POLICY subscriptions_delete ON subscriptions FOR DELETE USING (app_is_platform());

-- ------------------------------------------------------------ plain tenant tables
ALTER TABLE stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE stores FORCE ROW LEVEL SECURITY;
CREATE POLICY stores_tenant ON stores FOR ALL
  USING (app_is_platform() OR tenant_id = app_tenant_id())
  WITH CHECK (app_is_platform() OR tenant_id = app_tenant_id());

ALTER TABLE locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE locations FORCE ROW LEVEL SECURITY;
CREATE POLICY locations_tenant ON locations FOR ALL
  USING (app_is_platform() OR tenant_id = app_tenant_id())
  WITH CHECK (app_is_platform() OR tenant_id = app_tenant_id());

-- ------------------------------------------------------------ user roles
-- A user always sees their own assignments (to list the tenants they can switch to).
-- Writes need the tenant context and can never create a platform (tenant-less) role.
ALTER TABLE user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_roles FORCE ROW LEVEL SECURITY;
CREATE POLICY user_roles_select ON user_roles FOR SELECT USING (
  app_is_platform() OR tenant_id = app_tenant_id() OR user_id = app_user_id()
);
CREATE POLICY user_roles_insert ON user_roles FOR INSERT WITH CHECK (
  app_is_platform() OR (tenant_id IS NOT NULL AND tenant_id = app_tenant_id())
);
CREATE POLICY user_roles_update ON user_roles FOR UPDATE
  USING (app_is_platform() OR (tenant_id IS NOT NULL AND tenant_id = app_tenant_id()))
  WITH CHECK (app_is_platform() OR (tenant_id IS NOT NULL AND tenant_id = app_tenant_id()));
CREATE POLICY user_roles_delete ON user_roles FOR DELETE USING (
  app_is_platform() OR (tenant_id IS NOT NULL AND tenant_id = app_tenant_id())
);

-- ------------------------------------------------------------ users
-- Users are global identities. A tenant sees only people who hold a role in it.
-- New users are inserted without RETURNING (Prisma createMany), given a role, then read.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY users_select ON users FOR SELECT USING (
  app_is_platform() OR id = app_user_id() OR app_user_in_tenant(id, app_tenant_id())
);
CREATE POLICY users_insert ON users FOR INSERT WITH CHECK (app_is_platform() OR app_tenant_id() IS NOT NULL);
CREATE POLICY users_update ON users FOR UPDATE USING (
  app_is_platform() OR id = app_user_id() OR app_user_in_tenant(id, app_tenant_id())
);
CREATE POLICY users_delete ON users FOR DELETE USING (app_is_platform());

-- Sign-in happens before any context exists, so credential lookup goes through this
-- function, which returns only what the password check needs.
CREATE FUNCTION auth_lookup_user(p_login text)
RETURNS TABLE (id uuid, password_hash text, is_active boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT u.id, u.password_hash, u.is_active FROM users u
  WHERE (position('@' in p_login) > 0 AND u.email = lower(p_login))
     OR (position('@' in p_login) = 0 AND u.mobile = p_login)
  LIMIT 1
$$;

-- ------------------------------------------------------------ audit log
-- Append-only: the runtime role gets SELECT and INSERT, never UPDATE or DELETE.
-- Rows with tenant_id NULL are platform events (sign-ins, customer actions).
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_select ON audit_logs FOR SELECT USING (app_is_platform() OR tenant_id = app_tenant_id());
CREATE POLICY audit_insert ON audit_logs FOR INSERT WITH CHECK (
  app_is_platform() OR tenant_id IS NULL OR tenant_id = app_tenant_id()
);

-- ------------------------------------------------------------ grants
REVOKE ALL ON FUNCTION auth_lookup_user(text), app_user_in_tenant(uuid, uuid) FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO smartexpiry_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON tenants, subscriptions, stores, locations, users, user_roles, refresh_tokens, customers TO smartexpiry_app;
GRANT SELECT, INSERT ON audit_logs TO smartexpiry_app;
GRANT USAGE ON SEQUENCE audit_logs_id_seq TO smartexpiry_app;
GRANT EXECUTE ON FUNCTION app_tenant_id(), app_user_id(), app_is_platform(),
  app_user_in_tenant(uuid, uuid), auth_lookup_user(text) TO smartexpiry_app;
