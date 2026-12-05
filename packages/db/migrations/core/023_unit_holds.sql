-- Gói bất động sản (Q2): căn, lô là sản phẩm tồn 1 được giữ chỗ có hạn cho một khách.
-- Hết hạn thì tự trả (bộ quét của worker); khách cọc (xác nhận đơn) thì giữ chỗ chuyển thành "đã cọc".

CREATE TABLE IF NOT EXISTS unit_holds (
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  product_id   uuid NOT NULL,
  contact_id   uuid NOT NULL,
  deal_id      uuid,
  held_by      uuid,
  expires_at   timestamptz NOT NULL,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released', 'expired', 'converted')),
  note         text,
  extended     int NOT NULL DEFAULT 0,
  order_id     uuid,
  ended_at     timestamptz,
  ended_by     uuid,
  end_reason   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
-- Một căn chỉ có một giữ chỗ đang hiệu lực
CREATE UNIQUE INDEX IF NOT EXISTS unit_holds_active_uq ON unit_holds (tenant_id, product_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS unit_holds_expiry_idx ON unit_holds (expires_at) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS unit_holds_contact_idx ON unit_holds (tenant_id, contact_id);
CREATE INDEX IF NOT EXISTS unit_holds_holder_idx ON unit_holds (tenant_id, held_by) WHERE status = 'active';

DO $$
DECLARE r text;
BEGIN
  ALTER TABLE unit_holds ENABLE ROW LEVEL SECURITY;
  ALTER TABLE unit_holds FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS tenant_isolation ON unit_holds;
  CREATE POLICY tenant_isolation ON unit_holds TO crm_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
  DROP POLICY IF EXISTS system_access ON unit_holds;
  EXECUTE format('CREATE POLICY system_access ON unit_holds TO %I USING (true) WITH CHECK (true)', current_user);
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON unit_holds FROM %I', r);
    END IF;
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON unit_holds TO crm_app;

-- Việc nhắc hạn giữ chỗ gắn với giữ chỗ
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_ref_type_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_ref_type_check CHECK (ref_type IS NULL OR ref_type IN ('order', 'quote', 'lead', 'deal', 'unit_hold'));

-- Phòng khám: bác sĩ (vai trò sales) được xem trường sức khỏe nhạy cảm, lễ tân (support) thì không (Q4).
-- Vai trò đã tùy chỉnh thì thêm quyền ở đây; vai trò mặc định được ghi khi áp gói (applyIndustryPack).
UPDATE roles SET permissions = array_append(permissions, 'contact:sensitive'), updated_at = now()
WHERE key = 'sales' AND NOT ('contact:sensitive' = ANY (permissions))
  AND tenant_id IN (SELECT id FROM tenants WHERE industry = 'clinic');
