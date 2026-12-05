-- Dữ liệu mẫu theo ngành (S01–S06): mỗi lần nạp là một bộ; từng bản ghi gốc của bộ được ghi lại để đánh dấu "Mẫu" và xóa sạch.

CREATE TABLE IF NOT EXISTS sample_batches (
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  industry   text NOT NULL,
  counts     jsonb NOT NULL DEFAULT '{}',
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  cleared_by text,
  cleared_at timestamptz,
  PRIMARY KEY (tenant_id, id)
);
-- Mỗi cửa hàng chỉ có tối đa một bộ mẫu chưa xóa (S04)
CREATE UNIQUE INDEX IF NOT EXISTS sample_batches_active_uq ON sample_batches (tenant_id) WHERE cleared_at IS NULL;

CREATE TABLE IF NOT EXISTS sample_records (
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  batch_id   uuid NOT NULL,
  table_name text NOT NULL,
  record_id  uuid NOT NULL,
  PRIMARY KEY (tenant_id, table_name, record_id)
);
CREATE INDEX IF NOT EXISTS sample_records_batch_idx ON sample_records (tenant_id, batch_id);

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sample_batches', 'sample_records'] LOOP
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
GRANT SELECT, INSERT, UPDATE, DELETE ON sample_batches, sample_records TO crm_app;

-- Xóa sạch dữ liệu mẫu (S03) cần xóa cả lịch sử, tồn kho, báo giá, yêu cầu thanh toán của bản ghi mẫu.
-- Các bảng này vẫn chỉ ghi thêm trong nghiệp vụ thường (code không xóa); RLS vẫn giới hạn theo cửa hàng.
-- Nhật ký truy cập dữ liệu, yêu cầu về dữ liệu cá nhân, giao dịch ngân hàng giữ nguyên quyền cũ.
GRANT DELETE ON deal_stage_history, order_status_history, payment_requests, quotes, stock_levels, stock_movements, workflow_runs TO crm_app;
