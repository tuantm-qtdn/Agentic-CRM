-- M10 Khảo sát NPS: gửi link khảo sát qua SMS/email (tay, theo chiến dịch hoặc bước trong hành trình workflow),
-- khách chấm 0–10 và góp ý trên trang công khai; khách không hài lòng (0–6) có thể tự tạo việc gọi lại.

CREATE TABLE IF NOT EXISTS surveys (
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  question        text NOT NULL,
  follow_up       text NOT NULL DEFAULT '',
  thank_you       text NOT NULL DEFAULT '',
  -- Lời mời gửi kèm link; {link} bắt buộc, {shop}, {name} tự điền
  invite_text     text NOT NULL,
  -- Điểm 0–6 thì tạo việc gọi lại cho người phụ trách khách
  detractor_task  boolean NOT NULL DEFAULT true,
  active          boolean NOT NULL DEFAULT true,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS survey_responses (
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  survey_id       uuid NOT NULL,
  contact_id      uuid NOT NULL,
  -- Mã trong link công khai (ngẫu nhiên, không đoán được)
  token           text NOT NULL,
  channel         text NOT NULL CHECK (channel IN ('sms', 'email')),
  message_id      uuid,
  ref_type        text,
  ref_id          uuid,
  score           int CHECK (score IS NULL OR score BETWEEN 0 AND 10),
  comment         text,
  sent_at         timestamptz NOT NULL DEFAULT now(),
  answered_at     timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS survey_responses_token_uq ON survey_responses (tenant_id, token);
CREATE INDEX IF NOT EXISTS survey_responses_survey_idx ON survey_responses (tenant_id, survey_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS survey_responses_contact_idx ON survey_responses (tenant_id, contact_id);

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['surveys', 'survey_responses'] LOOP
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
