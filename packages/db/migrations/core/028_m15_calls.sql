-- M15 Tổng đài: lịch sử cuộc gọi (CDR), máy nhánh của nhân viên, cuộc gọi nhỡ tạo việc gọi lại.
-- Nhà cung cấp tổng đài cắm qua adapter (voice/generic-sip-webhook hoặc adapter riêng); chưa cấu hình thì dùng bản giả lập.

CREATE TABLE IF NOT EXISTS calls (
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  direction      text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  status         text NOT NULL DEFAULT 'ringing' CHECK (status IN ('dialing', 'ringing', 'answered', 'ended', 'missed', 'failed')),
  adapter        text NOT NULL,
  -- Mã cuộc gọi bên tổng đài (khóa ghép các sự kiện của cùng một cuộc)
  external_id    text,
  customer_phone text NOT NULL,
  extension      text,
  user_id        uuid,
  contact_id     uuid,
  started_at     timestamptz NOT NULL DEFAULT now(),
  answered_at    timestamptz,
  ended_at       timestamptz,
  duration_sec   integer,
  recording_url  text,
  outcome        text,
  note           text,
  error          text,
  callback_task_id uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS calls_external_uq ON calls (tenant_id, adapter, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS calls_time_idx ON calls (tenant_id, started_at DESC);
CREATE INDEX IF NOT EXISTS calls_contact_idx ON calls (tenant_id, contact_id, started_at DESC);
CREATE INDEX IF NOT EXISTS calls_phone_idx ON calls (tenant_id, customer_phone, started_at DESC);
CREATE INDEX IF NOT EXISTS calls_user_idx ON calls (tenant_id, user_id, started_at DESC);

-- Máy nhánh tổng đài của nhân viên: sự kiện cuộc gọi ghép đúng người, click-to-call gọi từ máy này
ALTER TABLE users ADD COLUMN IF NOT EXISTS extension text;
CREATE UNIQUE INDEX IF NOT EXISTS users_extension_uq ON users (tenant_id, extension) WHERE extension IS NOT NULL;

DO $$
DECLARE r text; t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['calls'] LOOP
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
