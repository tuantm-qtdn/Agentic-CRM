-- Gói ngành (khung): mã ngành cố định cho cửa hàng, lịch sử áp gói, cờ "nhạy cảm" cho trường tùy chỉnh.

-- ===== Mã ngành: chuyển chữ tự do sang danh mục; giá trị cũ không khớp thì về bán lẻ =====
UPDATE tenants SET industry = CASE
  WHEN industry IN ('spa', 'real_estate', 'retail', 'furniture', 'clinic') THEN industry
  WHEN industry ILIKE '%spa%' OR industry ILIKE '%làm đẹp%' OR industry ILIKE '%mỹ phẩm, làm đẹp%' THEN 'spa'
  WHEN industry ILIKE '%bất động sản%' OR industry ILIKE '%bds%' THEN 'real_estate'
  WHEN industry ILIKE '%nội thất%' THEN 'furniture'
  WHEN industry ILIKE '%phòng khám%' OR industry ILIKE '%nha khoa%' THEN 'clinic'
  ELSE 'retail' END;
ALTER TABLE tenants ALTER COLUMN industry SET DEFAULT 'retail';
ALTER TABLE tenants ALTER COLUMN industry SET NOT NULL;
ALTER TABLE tenants DROP CONSTRAINT IF EXISTS tenants_industry_check;
ALTER TABLE tenants ADD CONSTRAINT tenants_industry_check CHECK (industry IN ('spa', 'real_estate', 'retail', 'furniture', 'clinic'));

-- ===== Cửa hàng đã áp gói nào, phiên bản nào (để áp bổ sung khi gói có bản mới) =====
CREATE TABLE IF NOT EXISTS industry_pack_applications (
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  industry   text NOT NULL,
  version    int NOT NULL,
  added      jsonb NOT NULL DEFAULT '{}',
  applied_by text,
  applied_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS industry_pack_applications_idx ON industry_pack_applications (tenant_id, applied_at DESC);

-- ===== Trường tùy chỉnh nhạy cảm (Q4): chỉ vai trò có quyền mới xem, không đưa vào LLM =====
ALTER TABLE custom_field_defs ADD COLUMN IF NOT EXISTS sensitive boolean NOT NULL DEFAULT false;

-- Kiến thức AI đến từ gói ngành là mẫu chính sách, chủ cửa hàng cần sửa
ALTER TABLE knowledge_docs ADD COLUMN IF NOT EXISTS is_template boolean NOT NULL DEFAULT false;

DO $$
DECLARE r text;
BEGIN
  ALTER TABLE industry_pack_applications ENABLE ROW LEVEL SECURITY;
  ALTER TABLE industry_pack_applications FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS tenant_isolation ON industry_pack_applications;
  CREATE POLICY tenant_isolation ON industry_pack_applications TO crm_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id());
  DROP POLICY IF EXISTS system_access ON industry_pack_applications;
  EXECUTE format('CREATE POLICY system_access ON industry_pack_applications TO %I USING (true) WITH CHECK (true)', current_user);
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON industry_pack_applications FROM %I', r);
    END IF;
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON industry_pack_applications TO crm_app;

-- Quyền mới: xem trường nhạy cảm. Chủ, Quản lý có sẵn.
UPDATE roles SET permissions = array_append(permissions, 'contact:sensitive'), updated_at = now()
WHERE key IN ('owner', 'manager') AND NOT ('contact:sensitive' = ANY (permissions));
