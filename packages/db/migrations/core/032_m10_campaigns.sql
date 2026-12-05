-- M10 Marketing: chiến dịch SMS/email gửi theo phân khúc khách, chia A/B hai mẫu, lên lịch gửi.
-- Danh sách người nhận chốt lúc bấm gửi/lên lịch (chỉ khách có SĐT/email và đang đồng ý nhận tin theo mục đích của mẫu).
-- Worker gửi dần theo lô qua cổng SMS/email (M16, M17); tin chăm sóc, quảng cáo chỉ gửi 8h–21h.

CREATE TABLE IF NOT EXISTS campaigns (
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  channel         text NOT NULL CHECK (channel IN ('sms', 'email')),
  segment_id      uuid,
  -- Bộ lọc phân khúc (SegmentFilter) chốt tại lúc tạo/sửa
  filter          jsonb NOT NULL DEFAULT '{}',
  template_id     uuid NOT NULL,
  -- A/B: mẫu B và tỷ lệ % người nhận nhận mẫu B (0 = không chia)
  template_b_id   uuid,
  split_b         int NOT NULL DEFAULT 0 CHECK (split_b BETWEEN 0 AND 90),
  params          jsonb NOT NULL DEFAULT '{}',
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'sending', 'done', 'cancelled')),
  send_at         timestamptz,
  -- Gốc link theo dõi email (chốt lúc gửi)
  track_base      text,
  total           int NOT NULL DEFAULT 0,
  excluded        jsonb NOT NULL DEFAULT '{}',
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  started_at      timestamptz,
  finished_at     timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS campaigns_status_idx ON campaigns (tenant_id, status, send_at);

CREATE TABLE IF NOT EXISTS campaign_recipients (
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  campaign_id     uuid NOT NULL,
  contact_id      uuid NOT NULL,
  variant         text NOT NULL DEFAULT 'A' CHECK (variant IN ('A', 'B')),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'queued', 'skipped', 'failed')),
  message_id      uuid,
  unsubscribe_url text,
  error           text,
  processed_at    timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS campaign_recipients_uq ON campaign_recipients (tenant_id, campaign_id, contact_id);
CREATE INDEX IF NOT EXISTS campaign_recipients_pending_idx ON campaign_recipients (tenant_id, campaign_id, status);

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['campaigns', 'campaign_recipients'] LOOP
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
