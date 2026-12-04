-- M13: Tuân thủ dữ liệu cá nhân (Nghị định 356/2025). Đồng ý theo kênh, yêu cầu của chủ thể dữ liệu, nhật ký truy cập.

-- ===== Đồng ý: ai ghi nhận, kênh trong 5 giá trị =====
ALTER TABLE consents ADD COLUMN IF NOT EXISTS recorded_by uuid;
ALTER TABLE consents DROP CONSTRAINT IF EXISTS consents_channel_check;
-- NOT VALID: không chặn dữ liệu cũ, chỉ kiểm dòng mới
ALTER TABLE consents ADD CONSTRAINT consents_channel_check CHECK (channel IN ('sms', 'email', 'zalo', 'messenger', 'call')) NOT VALID;

-- ===== Yêu cầu của chủ thể dữ liệu (xem, sửa, xóa, rút đồng ý, hạn chế xử lý) =====
CREATE TABLE IF NOT EXISTS data_subject_requests (
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  code          text NOT NULL,
  contact_id    uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('access', 'rectify', 'erase', 'withdraw', 'restrict')),
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed', 'rejected')),
  -- Khách gửi qua đâu và đã xác minh danh tính thế nào (OTP, gặp trực tiếp, gọi lại SĐT trong hồ sơ...)
  received_via  text NOT NULL,
  verification  text NOT NULL,
  note          text,
  verified_at   timestamptz NOT NULL DEFAULT now(),
  -- Hạn xử lý tính từ lúc xác minh theo loại (luật L09)
  due_at        timestamptz NOT NULL,
  created_by    uuid,
  handled_by    uuid,
  completed_at  timestamptz,
  result        text,
  overdue_notified_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);
CREATE INDEX IF NOT EXISTS dsr_status_idx ON data_subject_requests (tenant_id, status, due_at);
CREATE INDEX IF NOT EXISTS dsr_contact_idx ON data_subject_requests (tenant_id, contact_id);

-- ===== Nhật ký truy cập dữ liệu cá nhân: xem hồ sơ, xuất, tải tệp (L11). Chỉ thêm, không sửa, không xóa =====
CREATE TABLE IF NOT EXISTS data_access_logs (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL,
  contact_id  uuid,
  action      text NOT NULL CHECK (action IN ('view', 'export', 'download')),
  detail      jsonb NOT NULL DEFAULT '{}',
  at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS data_access_logs_at_idx ON data_access_logs (tenant_id, at DESC);
CREATE INDEX IF NOT EXISTS data_access_logs_contact_idx ON data_access_logs (tenant_id, contact_id, at DESC);

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['data_subject_requests', 'data_access_logs'] LOOP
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
GRANT SELECT, INSERT, UPDATE ON data_subject_requests TO crm_app;
-- Nhật ký truy cập: ứng dụng chỉ được thêm và đọc
GRANT SELECT, INSERT ON data_access_logs TO crm_app;
