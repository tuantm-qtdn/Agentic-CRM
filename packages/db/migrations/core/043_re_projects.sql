-- BĐS 2 (phần B1 của đặc tả gói bất động sản): dự án, block/phân khu, tầng, trạng thái căn cấu hình được, phiên bản giá.
-- Căn, lô vẫn là sản phẩm (dùng lại giá, tồn 1, giữ chỗ, đơn); thêm cột dự án, block, tầng và trạng thái căn tay.

CREATE TABLE IF NOT EXISTS re_projects (
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  code            text NOT NULL,
  name            text NOT NULL,
  developer       text,
  location        text,
  property_type   text NOT NULL DEFAULT 'apartment' CHECK (property_type IN ('apartment', 'land', 'townhouse', 'shophouse', 'villa', 'mixed')),
  legal_status    text,
  progress        text,
  handover_date   date,
  broker_fee_pct  numeric(5,2) CHECK (broker_fee_pct IS NULL OR (broker_fee_pct >= 0 AND broker_fee_pct <= 100)),
  sales_policy    text,
  description     text,
  status          text NOT NULL DEFAULT 'selling' CHECK (status IN ('upcoming', 'selling', 'closed')),
  custom          jsonb NOT NULL DEFAULT '{}',
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS re_projects_code_uq ON re_projects (tenant_id, lower(code));
CREATE UNIQUE INDEX IF NOT EXISTS re_projects_name_uq ON re_projects (tenant_id, lower(name));

-- Block (căn hộ) hoặc phân khu (đất nền). Tầng: số tầng để vẽ lưới; phân khu đất nền thì hàng là dãy/lô (cột floor của căn).
CREATE TABLE IF NOT EXISTS re_blocks (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL,
  name        text NOT NULL,
  kind        text NOT NULL DEFAULT 'block' CHECK (kind IN ('block', 'zone')),
  floors      int CHECK (floors IS NULL OR floors BETWEEN 1 AND 200),
  position    int NOT NULL DEFAULT 0,
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS re_blocks_name_uq ON re_blocks (tenant_id, project_id, lower(name));

ALTER TABLE products ADD COLUMN IF NOT EXISTS project_id  uuid;
ALTER TABLE products ADD COLUMN IF NOT EXISTS block_id    uuid;
-- Tầng (căn hộ) hoặc dãy (đất nền): chữ để nhận "G", "12A", "PH"; sắp theo phần số
ALTER TABLE products ADD COLUMN IF NOT EXISTS floor       text CHECK (floor IS NULL OR length(floor) <= 10);
-- Trạng thái căn chủ sàn đặt tay (Chưa mở bán, Booking, Đã ký HĐMB, CĐT khoá...). Trống = trạng thái tự động theo tồn và giữ chỗ.
ALTER TABLE products ADD COLUMN IF NOT EXISTS unit_status text CHECK (unit_status IS NULL OR unit_status ~ '^[a-z][a-z0-9_]{0,29}$');
CREATE INDEX IF NOT EXISTS products_project_idx ON products (tenant_id, project_id, block_id) WHERE project_id IS NOT NULL;

-- Phiên bản giá theo đợt mở bán. Mỗi dòng: giá cũ, giá mới, hoặc lý do giữ giá (căn đã cọc giữ giá lúc cọc).
CREATE TABLE IF NOT EXISTS re_price_versions (
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL,
  name         text NOT NULL,
  note         text,
  changed      int NOT NULL DEFAULT 0,
  skipped      int NOT NULL DEFAULT 0,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS re_price_versions_project_idx ON re_price_versions (tenant_id, project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS re_price_items (
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  version_id     uuid NOT NULL,
  product_id     uuid NOT NULL,
  old_price_vnd  bigint,
  new_price_vnd  bigint NOT NULL,
  applied        boolean NOT NULL DEFAULT true,
  skip_reason    text,
  PRIMARY KEY (tenant_id, version_id, product_id)
);
CREATE INDEX IF NOT EXISTS re_price_items_product_idx ON re_price_items (tenant_id, product_id);

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['re_projects', 're_blocks', 're_price_versions', 're_price_items'] LOOP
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
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO crm_app', t);
  END LOOP;
END $$;

-- Dự án có trường tùy chỉnh và tệp đính kèm (brochure, mặt bằng, bảng giá); trường liên kết trỏ được tới dự án
ALTER TABLE custom_field_defs DROP CONSTRAINT IF EXISTS custom_field_defs_entity_check;
ALTER TABLE custom_field_defs ADD CONSTRAINT custom_field_defs_entity_check
  CHECK (entity IN ('contact', 'company', 'lead', 'deal', 'order', 'product', 'ticket', 'appointment', 'task', 'project'));
ALTER TABLE custom_field_defs DROP CONSTRAINT IF EXISTS custom_field_defs_ref_entity_check;
ALTER TABLE custom_field_defs ADD CONSTRAINT custom_field_defs_ref_entity_check
  CHECK (ref_entity IS NULL OR ref_entity IN ('contact', 'company', 'lead', 'deal', 'order', 'product', 'ticket', 'project'));
ALTER TABLE attachments DROP CONSTRAINT IF EXISTS attachments_entity_check;
ALTER TABLE attachments ADD CONSTRAINT attachments_entity_check
  CHECK (entity IN ('contact', 'company', 'lead', 'deal', 'order', 'task', 'conversation', 'product', 'ticket', 'appointment', 'project'));

-- K1 (sau thử BĐS 1): kế toán của sàn bất động sản cần xem giao dịch để điền trường được giao (số tiền cọc, ngân hàng...).
-- Vai trò kế toán đã có dòng riêng thì thêm quyền ở đây; chưa có thì được ghi khi áp gói (applyIndustryPack).
UPDATE roles SET permissions = array_append(permissions, 'deal:read'), updated_at = now()
WHERE key = 'accountant' AND NOT ('deal:read' = ANY (permissions))
  AND tenant_id IN (SELECT id FROM tenants WHERE industry = 'real_estate');
INSERT INTO roles (tenant_id, key, name, permissions, data_scope, is_system)
SELECT t.id, 'accountant', 'Kế toán',
  ARRAY['contact:read', 'order:read', 'payment:read', 'payment:record', 'payment:refund', 'invoice:view', 'invoice:issue', 'ticket:read', 'report:read', 'deal:read'],
  'all', true
FROM tenants t WHERE t.industry = 'real_estate'
ON CONFLICT (tenant_id, key) DO NOTHING;
