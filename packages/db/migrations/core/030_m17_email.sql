-- M17 Email: mẫu email, nhật ký email gửi khách, theo dõi mở/click/bounce.
-- Gửi qua adapter email (email/smtp hoặc dịch vụ gửi email); chưa cấu hình thì dùng bản giả lập.

CREATE TABLE IF NOT EXISTS email_templates (
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  code          text NOT NULL,
  name          text NOT NULL,
  subject       text NOT NULL,
  body          text NOT NULL,
  purpose       text NOT NULL DEFAULT 'transactional' CHECK (purpose IN ('transactional', 'care', 'marketing')),
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS email_templates_code_uq ON email_templates (tenant_id, code);

CREATE TABLE IF NOT EXISTS email_messages (
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  contact_id    uuid,
  to_email      text NOT NULL,
  template_id   uuid,
  subject       text NOT NULL,
  html          text NOT NULL,
  text          text,
  purpose       text NOT NULL CHECK (purpose IN ('transactional', 'care', 'marketing')),
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'delivered', 'bounced', 'failed', 'skipped')),
  provider      text,
  external_id   text,
  error         text,
  -- Mã theo dõi mở/click (không đoán được); links: các link gốc trong email, link theo dõi trỏ theo thứ tự
  track_token   text NOT NULL,
  links         jsonb NOT NULL DEFAULT '[]',
  open_count    integer NOT NULL DEFAULT 0,
  click_count   integer NOT NULL DEFAULT 0,
  opened_at     timestamptz,
  clicked_at    timestamptz,
  ref_type      text,
  ref_id        uuid,
  source        text NOT NULL DEFAULT 'user' CHECK (source IN ('user', 'agent', 'workflow', 'system')),
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz,
  delivered_at  timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS email_messages_track_uq ON email_messages (tenant_id, track_token);
CREATE INDEX IF NOT EXISTS email_messages_time_idx ON email_messages (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS email_messages_contact_idx ON email_messages (tenant_id, contact_id, created_at DESC);
CREATE INDEX IF NOT EXISTS email_messages_external_idx ON email_messages (tenant_id, provider, external_id) WHERE external_id IS NOT NULL;

DO $$
DECLARE r text; t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['email_templates', 'email_messages'] LOOP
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
