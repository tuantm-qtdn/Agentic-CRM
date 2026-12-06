-- Định tuyến webhook Zalo App dùng chung. Mỗi OA có tối đa một tenant đang nhận tin.
-- Không đặt tên tenant_id vì Citus phân tán tự động các bảng có cột đó.
CREATE TABLE zalo_platform_routes (
  oa_id text PRIMARY KEY,
  app_id text NOT NULL,
  owner_tenant_id uuid NOT NULL
);
ALTER TABLE zalo_platform_routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE zalo_platform_routes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON zalo_platform_routes TO crm_app
  USING (owner_tenant_id = current_tenant_id())
  WITH CHECK (owner_tenant_id = current_tenant_id());
REVOKE ALL ON zalo_platform_routes FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON zalo_platform_routes TO crm_app;

DO $$ BEGIN
  EXECUTE format('CREATE POLICY system_access ON zalo_platform_routes TO %I USING (true) WITH CHECK (true)', current_user);
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON zalo_platform_routes FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON zalo_platform_routes FROM authenticated;
  END IF;
END $$;
