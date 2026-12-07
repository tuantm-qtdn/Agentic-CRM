-- Shared Meta webhooks use one globally unique route per app, channel and account.
ALTER TABLE channel_accounts ADD COLUMN IF NOT EXISTS managed_app_id text;
CREATE TABLE meta_platform_routes (
  adapter text NOT NULL,
  external_id text NOT NULL,
  app_id text NOT NULL,
  owner_tenant_id uuid NOT NULL,
  PRIMARY KEY (adapter, external_id, app_id)
);
ALTER TABLE meta_platform_routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE meta_platform_routes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON meta_platform_routes TO crm_app
  USING (owner_tenant_id = current_tenant_id())
  WITH CHECK (owner_tenant_id = current_tenant_id());
REVOKE ALL ON meta_platform_routes FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON meta_platform_routes TO crm_app;
DO $$ BEGIN
  EXECUTE format('CREATE POLICY system_access ON meta_platform_routes TO %I USING (true) WITH CHECK (true)', current_user);
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON meta_platform_routes FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON meta_platform_routes FROM authenticated;
  END IF;
END $$;
