-- M7 bước 2: lịch hẹn với khách (lịch theo nhân viên, đặt nhanh, khách đến), nhắc việc, báo trễ, tóm tắt buổi sáng,
-- tin nhắc khách qua ZNS hoặc SMS (bảng chờ gửi; kênh thật nối ở M16, trước đó dùng bản giả lập).

CREATE TABLE IF NOT EXISTS appointments (
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  type_id       uuid,
  contact_id    uuid NOT NULL,
  staff_id      uuid,
  branch_id     uuid,
  title         text NOT NULL,
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  status        text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'confirmed', 'checked_in', 'done', 'no_show', 'cancelled')),
  note          text,
  source        text NOT NULL DEFAULT 'user' CHECK (source IN ('user', 'agent', 'web', 'workflow', 'system')),
  ref_type      text CHECK (ref_type IS NULL OR ref_type IN ('lead', 'deal', 'order', 'conversation')),
  ref_id        uuid,
  outcome       text,
  cancel_reason text,
  checked_in_at timestamptz,
  completed_at  timestamptz,
  staff_reminded_at timestamptz,
  -- Các mốc nhắc khách đã gửi (số phút trước giờ hẹn)
  customer_reminders jsonb NOT NULL DEFAULT '[]',
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS appointments_time_idx ON appointments (tenant_id, starts_at);
CREATE INDEX IF NOT EXISTS appointments_staff_idx ON appointments (tenant_id, staff_id, starts_at) WHERE status <> 'cancelled';
CREATE INDEX IF NOT EXISTS appointments_contact_idx ON appointments (tenant_id, contact_id);
CREATE INDEX IF NOT EXISTS appointments_upcoming_idx ON appointments (starts_at) WHERE status IN ('booked', 'confirmed');

-- Tin gửi khách ngoài hội thoại (nhắc lịch, xác nhận...). Worker gửi qua adapter ZNS/SMS; chưa cấu hình thì giả lập.
CREATE TABLE IF NOT EXISTS customer_notifications (
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  contact_id    uuid NOT NULL,
  channel       text NOT NULL CHECK (channel IN ('zns', 'sms')),
  template      text NOT NULL,
  params        jsonb NOT NULL DEFAULT '{}',
  to_phone      text,
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'skipped')),
  provider      text,
  external_id   text,
  error         text,
  ref_type      text,
  ref_id        uuid,
  dedup_key     text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS customer_notifications_dedup_uq ON customer_notifications (tenant_id, dedup_key) WHERE dedup_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS customer_notifications_contact_idx ON customer_notifications (tenant_id, contact_id, created_at);

-- Cài đặt nhắc của nhân viên (tóm tắt buổi sáng, nhắc trước hạn) và mã lịch iCal riêng từng người
ALTER TABLE users ADD COLUMN IF NOT EXISTS notification_prefs jsonb NOT NULL DEFAULT '{}';
ALTER TABLE users ADD COLUMN IF NOT EXISTS ical_token text;
CREATE UNIQUE INDEX IF NOT EXISTS users_ical_token_uq ON users (tenant_id, ical_token) WHERE ical_token IS NOT NULL;
-- Cài đặt lịch hẹn, nhắc khách của cửa hàng
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS work_settings jsonb NOT NULL DEFAULT '{}';
GRANT UPDATE (work_settings) ON tenants TO crm_app;
-- Tóm tắt buổi sáng đã gửi ngày nào (theo giờ Việt Nam)
ALTER TABLE users ADD COLUMN IF NOT EXISTS morning_digest_on date;

DO $$
DECLARE r text; t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['appointments', 'customer_notifications'] LOOP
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
