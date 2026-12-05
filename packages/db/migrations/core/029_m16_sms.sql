-- M16 SMS: mẫu tin brandname, nhật ký tin gửi và trạng thái từ nhà mạng.
-- Nhà cung cấp SMS cắm qua adapter (sms/generic-http hoặc adapter riêng); chưa cấu hình thì dùng bản giả lập.

CREATE TABLE IF NOT EXISTS sms_templates (
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  code          text NOT NULL,
  name          text NOT NULL,
  body          text NOT NULL,
  purpose       text NOT NULL DEFAULT 'transactional' CHECK (purpose IN ('transactional', 'care', 'marketing')),
  -- Gửi có dấu (Unicode, 70 ký tự/tin) hay không dấu (160 ký tự/tin)
  unicode       boolean NOT NULL DEFAULT false,
  -- Mã mẫu đã đăng ký với nhà mạng (một số nhà cung cấp bắt buộc)
  provider_template_id text,
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS sms_templates_code_uq ON sms_templates (tenant_id, code);

CREATE TABLE IF NOT EXISTS sms_messages (
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  contact_id    uuid,
  to_phone      text NOT NULL,
  template_id   uuid,
  text          text NOT NULL,
  purpose       text NOT NULL CHECK (purpose IN ('transactional', 'care', 'marketing')),
  segments      integer NOT NULL DEFAULT 1,
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'delivered', 'failed', 'skipped')),
  provider      text,
  external_id   text,
  error         text,
  ref_type      text,
  ref_id        uuid,
  source        text NOT NULL DEFAULT 'user' CHECK (source IN ('user', 'agent', 'workflow', 'system')),
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz,
  delivered_at  timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS sms_messages_time_idx ON sms_messages (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sms_messages_contact_idx ON sms_messages (tenant_id, contact_id, created_at DESC);
CREATE INDEX IF NOT EXISTS sms_messages_external_idx ON sms_messages (tenant_id, provider, external_id) WHERE external_id IS NOT NULL;

DO $$
DECLARE r text; t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sms_templates', 'sms_messages'] LOOP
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
