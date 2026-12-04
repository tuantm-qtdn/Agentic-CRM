-- K1: Tài khoản và phân quyền.
-- Vai trò cấu hình được theo tenant (bảng roles); vai trò hệ thống chỉ lưu khi tenant sửa quyền mặc định.

-- users.role không còn giới hạn ở danh sách cố định (vai trò tùy chỉnh do tenant tạo).
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active';
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_status_check;
ALTER TABLE users ADD CONSTRAINT users_status_check CHECK (status IN ('invited', 'active', 'locked'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS invited_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at timestamptz;
UPDATE users SET status = 'locked' WHERE active = false AND status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS users_external_idx ON users (tenant_id, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS roles (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  key         text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  name        text NOT NULL,
  description text,
  permissions text[] NOT NULL DEFAULT '{}',
  -- Phạm vi dữ liệu: all = toàn tenant, branch = chi nhánh của mình, own = bản ghi mình phụ trách.
  data_scope  text NOT NULL DEFAULT 'all' CHECK (data_scope IN ('all', 'branch', 'own')),
  is_system   boolean NOT NULL DEFAULT false,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key)
);

ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON roles;
CREATE POLICY tenant_isolation ON roles TO crm_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
DO $$ BEGIN
  EXECUTE format('DROP POLICY IF EXISTS system_access ON roles');
  EXECUTE format('CREATE POLICY system_access ON roles TO %I USING (true) WITH CHECK (true)', current_user);
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON roles TO crm_app;

-- Supabase: bảng mới không mở cho PostgREST (xem 002).
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON roles FROM %I', r);
    END IF;
  END LOOP;
END $$;
