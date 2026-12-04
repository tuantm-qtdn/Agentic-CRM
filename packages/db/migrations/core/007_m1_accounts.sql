-- M1: tài khoản dùng chung nhiều cửa hàng, nhóm, nghỉ việc và bàn giao, cài đặt cửa hàng, khóa dịch vụ.

-- ===== Cửa hàng (tenant) =====
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS external_ref text;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS industry text;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS address text;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh';
-- Giờ làm việc theo thứ trong tuần: {"mon": ["08:00", "17:30"], ...}; thiếu một thứ = ngày nghỉ.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS business_hours jsonb NOT NULL DEFAULT '{}';
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
-- Mã tham chiếu của hệ thống bên ngoài gọi API đăng ký: gọi lại cùng mã thì trả về cửa hàng đã tạo.
CREATE UNIQUE INDEX IF NOT EXISTS tenants_external_ref_idx ON tenants (external_ref) WHERE external_ref IS NOT NULL;
ALTER TABLE tenants DROP CONSTRAINT IF EXISTS tenants_status_check;
ALTER TABLE tenants ADD CONSTRAINT tenants_status_check CHECK (status IN ('active', 'suspended', 'cancelled'));

-- crm_app chỉ sửa được thông tin hiển thị của cửa hàng mình, không sửa gói, trạng thái, slug.
DROP POLICY IF EXISTS tenant_self ON tenants;
CREATE POLICY tenant_self ON tenants TO crm_app USING (id = current_tenant_id()) WITH CHECK (id = current_tenant_id());
GRANT UPDATE (name, industry, phone, address, timezone, business_hours, updated_at) ON tenants TO crm_app;

-- ===== Tài khoản: một người (email) có thể là thành viên của nhiều cửa hàng =====
-- Bảng toàn cục, không theo tenant: crm_app không đọc trực tiếp, chỉ qua hàm crm_ensure_account.
CREATE TABLE IF NOT EXISTS accounts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL CHECK (email = lower(email)),
  full_name     text NOT NULL,
  -- Danh tính ở nhà cung cấp đăng nhập (OIDC: "<issuer>|<sub>"), liên kết ở lần đăng nhập đầu.
  oidc_subject  text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS accounts_email_idx ON accounts (email);
CREATE UNIQUE INDEX IF NOT EXISTS accounts_oidc_idx ON accounts (oidc_subject) WHERE oidc_subject IS NOT NULL;
ALTER TABLE accounts ENABLE ROW LEVEL SECURITY;

-- Tìm hoặc tạo tài khoản theo email. SECURITY DEFINER để gọi được từ giao dịch crm_app (mời nhân viên).
CREATE OR REPLACE FUNCTION crm_ensure_account(p_email text, p_name text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  INSERT INTO accounts (email, full_name) VALUES (lower(trim(p_email)), coalesce(nullif(trim(p_name), ''), lower(trim(p_email))))
  ON CONFLICT (email) DO NOTHING;
  SELECT id INTO v_id FROM accounts WHERE email = lower(trim(p_email));
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION crm_ensure_account(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_ensure_account(text, text) TO crm_app;

-- ===== Người dùng (thành viên của một cửa hàng) =====
ALTER TABLE users ADD COLUMN IF NOT EXISTS account_id uuid;
ALTER TABLE users ADD COLUMN IF NOT EXISTS team_id uuid;
ALTER TABLE users ADD COLUMN IF NOT EXISTS invited_by uuid;
ALTER TABLE users ADD COLUMN IF NOT EXISTS invite_expires_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS left_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS handover_to uuid;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_status_check;
ALTER TABLE users ADD CONSTRAINT users_status_check CHECK (status IN ('invited', 'active', 'locked', 'left'));
CREATE INDEX IF NOT EXISTS users_account_idx ON users (account_id) WHERE account_id IS NOT NULL;
-- Một tài khoản chỉ là một thành viên trong mỗi cửa hàng.
CREATE UNIQUE INDEX IF NOT EXISTS users_tenant_account_idx ON users (tenant_id, account_id) WHERE account_id IS NOT NULL;

-- Gắn tài khoản cho người dùng đã có (trừ AI Agent).
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tenant_id, id, email, full_name FROM users WHERE account_id IS NULL AND role <> 'agent' LOOP
    UPDATE users SET account_id = crm_ensure_account(r.email, r.full_name) WHERE tenant_id = r.tenant_id AND id = r.id;
  END LOOP;
END $$;

-- ===== Nhóm trong chi nhánh =====
CREATE TABLE IF NOT EXISTS teams (
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  branch_id  uuid NOT NULL,
  name       text NOT NULL,
  leader_id  uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS teams_name_idx ON teams (tenant_id, branch_id, lower(name));

-- Phạm vi dữ liệu thêm "team": bản ghi do người cùng nhóm phụ trách.
ALTER TABLE roles DROP CONSTRAINT IF EXISTS roles_data_scope_check;
ALTER TABLE roles ADD CONSTRAINT roles_data_scope_check CHECK (data_scope IN ('all', 'branch', 'team', 'own'));

-- ===== Bàn giao khi nhân viên nghỉ việc =====
CREATE TABLE IF NOT EXISTS handovers (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  from_user   uuid NOT NULL,
  to_user     uuid NOT NULL,
  -- Số bản ghi đã chuyển theo loại: {"contacts": 12, "leads": 3, ...}
  counts      jsonb NOT NULL DEFAULT '{}',
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['teams', 'handovers'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I TO crm_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('DROP POLICY IF EXISTS system_access ON %I', t);
    EXECUTE format('CREATE POLICY system_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO crm_app', t);
  END LOOP;
  -- Supabase: bảng mới không mở cho PostgREST (xem 002).
  FOREACH t IN ARRAY ARRAY['teams', 'handovers', 'accounts'] LOOP
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON %I FROM %I', t, r);
      END IF;
    END LOOP;
  END LOOP;
END $$;

-- ===== Khóa dịch vụ cho hệ thống bên ngoài (API đăng ký cửa hàng) =====
-- Chỉ lưu SHA-256 của khóa; khóa gốc in ra một lần khi tạo (cli service-key).
CREATE TABLE IF NOT EXISTS service_keys (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL,
  key_hash     text NOT NULL UNIQUE,
  scopes       text[] NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);
ALTER TABLE service_keys ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON service_keys FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION crm_ensure_account(text, text) FROM %I', r);
    END IF;
  END LOOP;
END $$;
