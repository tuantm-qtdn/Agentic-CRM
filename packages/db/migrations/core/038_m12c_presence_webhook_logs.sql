-- M12c: trạng thái trực của nhân viên (chia hội thoại chỉ cho người đang trực) và nhật ký webhook dùng chung.

-- Đang trực / Tạm vắng do nhân viên bật tắt; last_seen_at là tín hiệu web gửi mỗi phút (quá 10 phút coi là vắng)
ALTER TABLE users ADD COLUMN IF NOT EXISTS presence text NOT NULL DEFAULT 'on_duty';
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_presence_check;
ALTER TABLE users ADD CONSTRAINT users_presence_check CHECK (presence IN ('on_duty', 'away'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;

-- Nhật ký webhook: không lưu nội dung tin hay SĐT (M13), chỉ mã tham chiếu; giữ 30 ngày
CREATE TABLE IF NOT EXISTS webhook_logs (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  id uuid NOT NULL,
  kind text NOT NULL,
  adapter text NOT NULL,
  event text,
  result text NOT NULL CHECK (result IN ('processed', 'duplicate', 'bad_signature', 'error')),
  error text,
  ref text,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS webhook_logs_time_idx ON webhook_logs (tenant_id, received_at DESC);
CREATE INDEX IF NOT EXISTS webhook_logs_adapter_idx ON webhook_logs (tenant_id, kind, adapter, received_at DESC);

-- Lần kiểm tra kết nối gần nhất (nút "Kiểm tra" ở trang Tích hợp)
ALTER TABLE integration_configs ADD COLUMN IF NOT EXISTS last_check jsonb;

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['webhook_logs'] LOOP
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
    EXECUTE format('GRANT SELECT, INSERT, DELETE ON %I TO crm_app', t);
  END LOOP;
END $$;
