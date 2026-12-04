-- M2: Khách hàng 360. Thông tin khách mở rộng, công ty (B2B), gộp trùng có hoàn tác, phân khúc động.
-- Số đơn, tổng chi tiêu không lưu sẵn: luôn tính từ bảng orders (luật L13).

-- ===== Hồ sơ khách =====
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS address text;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS birthday date;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS gender text;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS merged_into uuid;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS anonymized_at timestamptz;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS last_interaction_at timestamptz;
ALTER TABLE contacts DROP CONSTRAINT IF EXISTS contacts_gender_check;
ALTER TABLE contacts ADD CONSTRAINT contacts_gender_check CHECK (gender IS NULL OR gender IN ('male', 'female', 'other'));
CREATE INDEX IF NOT EXISTS contacts_email_idx ON contacts (tenant_id, lower(email)) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS contacts_company_idx ON contacts (tenant_id, company_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS orders_contact_idx ON orders (tenant_id, contact_id, created_at DESC);

-- ===== Đơn hàng ghi chi nhánh bán (Q5: nhân viên chi nhánh khác thấy khách nếu khách có đơn ở chi nhánh mình) =====
ALTER TABLE orders ADD COLUMN IF NOT EXISTS branch_id uuid;
UPDATE orders o SET branch_id = c.branch_id FROM contacts c WHERE c.tenant_id = o.tenant_id AND c.id = o.contact_id AND o.branch_id IS NULL;
CREATE INDEX IF NOT EXISTS orders_branch_contact_idx ON orders (tenant_id, branch_id, contact_id);

-- ===== Cài đặt cửa hàng: tự gộp hồ sơ trùng chắc chắn (Q2: mặc định tắt, gộp qua người duyệt) =====
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS auto_merge_duplicates boolean NOT NULL DEFAULT false;
GRANT UPDATE (auto_merge_duplicates) ON tenants TO crm_app;

-- ===== Công ty =====
ALTER TABLE companies ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS address text;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS industry text;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS owner_id uuid;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS branch_id uuid;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE companies ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
-- Mã số thuế không trùng trong một cửa hàng (bỏ qua công ty đã xóa)
CREATE UNIQUE INDEX IF NOT EXISTS companies_tax_code_idx ON companies (tenant_id, tax_code) WHERE tax_code IS NOT NULL AND deleted_at IS NULL;

-- ===== Phân khúc động: bộ lọc lưu sẵn, số lượng tính khi mở =====
CREATE TABLE IF NOT EXISTS segments (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  filter      jsonb NOT NULL DEFAULT '{}',
  -- shared = cả cửa hàng thấy; không chia sẻ thì chỉ người tạo thấy
  shared      boolean NOT NULL DEFAULT false,
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

-- ===== Cặp nghi trùng (quét hằng đêm hoặc khi bấm quét) =====
CREATE TABLE IF NOT EXISTS duplicate_candidates (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  -- contact_a < contact_b để mỗi cặp chỉ có một dòng
  contact_a   uuid NOT NULL,
  contact_b   uuid NOT NULL,
  reason      text NOT NULL CHECK (reason IN ('phone', 'email', 'name')),
  score       numeric(4,3) NOT NULL DEFAULT 1,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'merged', 'dismissed')),
  resolved_by uuid,
  resolved_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (contact_a < contact_b)
);
CREATE UNIQUE INDEX IF NOT EXISTS duplicate_candidates_pair_idx ON duplicate_candidates (tenant_id, contact_a, contact_b);
CREATE INDEX IF NOT EXISTS duplicate_candidates_status_idx ON duplicate_candidates (tenant_id, status, created_at DESC);

-- ===== Lần gộp hồ sơ: ảnh chụp để hoàn tác trong 7 ngày =====
CREATE TABLE IF NOT EXISTS contact_merges (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  kept_id     uuid NOT NULL,
  merged_id   uuid NOT NULL,
  -- {kept: hồ sơ giữ lại trước gộp, merged: hồ sơ bị gộp, moved: {bảng: [id...]}, consents_added: [id...]}
  snapshot    jsonb NOT NULL,
  merged_by   uuid,
  merged_at   timestamptz NOT NULL DEFAULT now(),
  undo_until  timestamptz NOT NULL,
  undone_at   timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS contact_merges_kept_idx ON contact_merges (tenant_id, kept_id, merged_at DESC);

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['segments', 'duplicate_candidates', 'contact_merges'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I TO crm_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('DROP POLICY IF EXISTS system_access ON %I', t);
    EXECUTE format('CREATE POLICY system_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO crm_app', t);
    -- Supabase: bảng mới không mở cho PostgREST (xem 002).
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON %I FROM %I', t, r);
      END IF;
    END LOOP;
  END LOOP;
END $$;
