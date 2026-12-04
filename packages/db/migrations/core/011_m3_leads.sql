-- M3 (bước 1): lead đầy đủ vòng đời: chống trùng, chấm điểm, giao tự động, hạn liên hệ đầu, chuyển cơ hội hoặc tạo đơn ngay.
-- Cấu hình bán hàng theo cửa hàng (Q1, Q4): bật tắt tính năng, luồng giao lead linh hoạt; sau này gắn bộ mặc định theo ngành nghề.

ALTER TABLE tenants ADD COLUMN IF NOT EXISTS sales_settings jsonb NOT NULL DEFAULT '{}';
GRANT UPDATE (sales_settings) ON tenants TO crm_app;

ALTER TABLE leads ADD COLUMN IF NOT EXISTS need text;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS estimated_value_vnd numeric(18,0);
ALTER TABLE leads ADD COLUMN IF NOT EXISTS branch_id uuid;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS score_breakdown jsonb NOT NULL DEFAULT '[]';
-- Điểm cộng/trừ của agent A2 (tối đa ±20, Q3), tách riêng để điểm quy tắc luôn tính lại được
ALTER TABLE leads ADD COLUMN IF NOT EXISTS ai_score_delta int NOT NULL DEFAULT 0;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS inquiry_count int NOT NULL DEFAULT 1;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS last_inquiry_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE leads ADD COLUMN IF NOT EXISTS assigned_at timestamptz;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS assignment_rule_id uuid;
-- Hạn liên hệ đầu (Q4) và các mốc nhắc, giao lại
ALTER TABLE leads ADD COLUMN IF NOT EXISTS first_contact_due_at timestamptz;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS first_contacted_at timestamptz;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS sla_reminded_at timestamptz;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS sla_reassigned_at timestamptz;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS disqualify_reason_id uuid;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS disqualify_note text;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS converted_deal_id uuid;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS converted_order_id uuid;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS closed_at timestamptz;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS leads_contact_idx ON leads (tenant_id, contact_id, created_at DESC);
CREATE INDEX IF NOT EXISTS leads_open_owner_idx ON leads (tenant_id, owner_id) WHERE status IN ('new', 'working', 'qualified');
CREATE INDEX IF NOT EXISTS leads_sla_idx ON leads (tenant_id, first_contact_due_at) WHERE status = 'new' AND first_contacted_at IS NULL;

-- Danh mục lý do (Q6): lead không phù hợp và cơ hội thua; cửa hàng thêm hoặc ẩn
CREATE TABLE IF NOT EXISTS sales_reasons (
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  kind       text NOT NULL CHECK (kind IN ('lead_disqualified', 'deal_lost')),
  label      text NOT NULL,
  -- "Khác": bắt ghi chú
  needs_note boolean NOT NULL DEFAULT false,
  position   int NOT NULL DEFAULT 0,
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

-- Quy tắc giao lead (LP-05): xét theo thứ tự, quy tắc đầu tiên khớp được dùng
CREATE TABLE IF NOT EXISTS lead_assignment_rules (
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  position      int NOT NULL DEFAULT 0,
  active        boolean NOT NULL DEFAULT true,
  -- Điều kiện: để trống = mọi nguồn, mọi chi nhánh
  sources       text[] NOT NULL DEFAULT '{}',
  branch_id     uuid,
  min_score     int,
  mode          text NOT NULL CHECK (mode IN ('round_robin', 'least_loaded', 'user')),
  team_id       uuid,
  user_id       uuid,
  -- Người nhận gần nhất (xoay vòng)
  last_user_id  uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sales_reasons', 'lead_assignment_rules'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I TO crm_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    EXECUTE format('DROP POLICY IF EXISTS system_access ON %I', t);
    EXECUTE format('CREATE POLICY system_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON %I FROM %I', t, r);
      END IF;
    END LOOP;
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON sales_reasons, lead_assignment_rules TO crm_app;

-- Lý do mặc định cho cửa hàng đã có (cửa hàng mới được tạo trong code)
INSERT INTO sales_reasons (tenant_id, kind, label, needs_note, position)
SELECT t.id, v.kind, v.label, v.needs_note, v.position FROM tenants t
CROSS JOIN (VALUES
  ('deal_lost', 'Giá cao', false, 0), ('deal_lost', 'Hết hàng hoặc không có mẫu', false, 1), ('deal_lost', 'Chọn đối thủ', false, 2),
  ('deal_lost', 'Không liên lạc được', false, 3), ('deal_lost', 'Chưa có nhu cầu', false, 4), ('deal_lost', 'Khác', true, 5),
  ('lead_disqualified', 'Không liên lạc được', false, 0), ('lead_disqualified', 'Chưa có nhu cầu', false, 1), ('lead_disqualified', 'Sai thông tin hoặc spam', false, 2),
  ('lead_disqualified', 'Ngoài khu vực phục vụ', false, 3), ('lead_disqualified', 'Khác', true, 4)
) AS v(kind, label, needs_note, position)
WHERE NOT EXISTS (SELECT 1 FROM sales_reasons s WHERE s.tenant_id = t.id);
