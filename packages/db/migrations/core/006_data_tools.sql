-- K3: công cụ dữ liệu dùng chung: nhật ký thao tác, trường tùy biến, đính kèm.

-- Nhật ký thao tác: tra theo thời gian, theo bản ghi, theo người làm.
CREATE INDEX IF NOT EXISTS audit_logs_at_idx ON audit_logs (tenant_id, at DESC, id DESC);
CREATE INDEX IF NOT EXISTS audit_logs_entity_idx ON audit_logs (tenant_id, entity, entity_id, at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_actor_idx ON audit_logs (tenant_id, actor_id, at DESC);

-- Trường tùy biến: thêm bắt buộc, thứ tự hiển thị, nhiều lựa chọn, thời điểm cập nhật.
ALTER TABLE custom_field_defs ADD COLUMN IF NOT EXISTS required boolean NOT NULL DEFAULT false;
ALTER TABLE custom_field_defs ADD COLUMN IF NOT EXISTS position int NOT NULL DEFAULT 0;
ALTER TABLE custom_field_defs ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE custom_field_defs DROP CONSTRAINT IF EXISTS custom_field_defs_type_check;
ALTER TABLE custom_field_defs ADD CONSTRAINT custom_field_defs_type_check CHECK (type IN ('text', 'number', 'date', 'select', 'multiselect', 'boolean'));
ALTER TABLE custom_field_defs DROP CONSTRAINT IF EXISTS custom_field_defs_key_check;
ALTER TABLE custom_field_defs ADD CONSTRAINT custom_field_defs_key_check CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$');

-- Đính kèm: siêu dữ liệu chung cho mọi đối tượng; nội dung nằm ở kho tệp (storage_key).
-- Kho 'db' (demo, tệp nhỏ) lưu nội dung ở attachment_blobs; kho 's3' lưu ở S3/MinIO/Supabase Storage.
CREATE TABLE IF NOT EXISTS attachments (
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  entity       text NOT NULL CHECK (entity IN ('contact', 'company', 'lead', 'deal', 'order', 'task')),
  entity_id    uuid NOT NULL,
  file_name    text NOT NULL,
  content_type text NOT NULL,
  size_bytes   bigint NOT NULL CHECK (size_bytes >= 0),
  sha256       text NOT NULL,
  storage      text NOT NULL CHECK (storage IN ('db', 's3')),
  storage_key  text NOT NULL,
  uploaded_by  text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS attachments_entity_idx ON attachments (tenant_id, entity, entity_id, created_at DESC) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS attachment_blobs (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  key       text NOT NULL,
  data      bytea NOT NULL,
  PRIMARY KEY (tenant_id, key)
);

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['attachments', 'attachment_blobs'] LOOP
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
