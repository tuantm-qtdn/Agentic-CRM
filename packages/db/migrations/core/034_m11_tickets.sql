-- M11 Ticket CSKH: khiếu nại, đổi trả, hoàn tiền, bảo hành; SLA phản hồi đầu và xử lý xong theo giờ làm việc;
-- phân loại tự động (luật từ khóa, AI gợi ý thêm qua agent CSKH A6).

CREATE TABLE IF NOT EXISTS tickets (
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  id                  uuid NOT NULL DEFAULT gen_random_uuid(),
  code                text NOT NULL,
  subject             text NOT NULL,
  description         text,
  kind                text NOT NULL DEFAULT 'question' CHECK (kind IN ('complaint', 'return', 'exchange', 'refund', 'warranty', 'question', 'other')),
  category            text,
  priority            text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status              text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'open', 'pending', 'resolved', 'closed')),
  channel             text NOT NULL DEFAULT 'manual',
  contact_id          uuid NOT NULL,
  order_id            uuid,
  conversation_id     uuid,
  assignee_id         uuid,
  team_id             uuid,
  -- SLA tính theo giờ làm việc của cửa hàng lúc tạo (đổi ưu tiên thì tính lại)
  first_response_due  timestamptz,
  resolve_due         timestamptz,
  first_responded_at  timestamptz,
  resolved_at         timestamptz,
  closed_at           timestamptz,
  -- Đã báo trễ hạn (tránh báo lặp): 'first_response' | 'resolve'
  sla_breached        text[] NOT NULL DEFAULT '{}',
  resolution          text,
  resolution_kind     text CHECK (resolution_kind IS NULL OR resolution_kind IN ('refund', 'exchange', 'return', 'repair', 'explain', 'compensate', 'other')),
  refund_vnd          bigint,
  -- Kết quả phân loại tự động: { by: 'rules'|'ai', kind, priority, category, reasons[] }
  triage              jsonb,
  tags                text[] NOT NULL DEFAULT '{}',
  created_by_type     text NOT NULL DEFAULT 'user',
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS tickets_code_uq ON tickets (tenant_id, code);
CREATE INDEX IF NOT EXISTS tickets_status_idx ON tickets (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS tickets_contact_idx ON tickets (tenant_id, contact_id);
CREATE INDEX IF NOT EXISTS tickets_order_idx ON tickets (tenant_id, order_id) WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tickets_assignee_idx ON tickets (tenant_id, assignee_id) WHERE status IN ('new', 'open', 'pending');
-- Bộ quét SLA chỉ nhìn ticket đang mở
CREATE INDEX IF NOT EXISTS tickets_sla_idx ON tickets (tenant_id, resolve_due) WHERE status IN ('new', 'open', 'pending');

-- Diễn biến ticket: bình luận nội bộ, trả lời khách, đổi trạng thái, giao người, SLA
CREATE TABLE IF NOT EXISTS ticket_events (
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  ticket_id     uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('note', 'reply', 'status', 'assign', 'update', 'sla')),
  body          text,
  data          jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_type    text NOT NULL,
  actor_id      text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS ticket_events_ticket_idx ON ticket_events (tenant_id, ticket_id, created_at);

-- Cài đặt SLA theo mức ưu tiên (phút làm việc); null = mặc định trong @crm/domain
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS ticket_settings jsonb;
GRANT UPDATE (ticket_settings) ON tenants TO crm_app;

-- Agent CSKH (A6) cho các cửa hàng đã có: tắt sẵn
INSERT INTO agent_configs (tenant_id, id, agent_key, autonomy)
SELECT t.id, gen_random_uuid(), 'support', 'off' FROM tenants t
WHERE NOT EXISTS (SELECT 1 FROM agent_configs a WHERE a.tenant_id = t.id AND a.agent_key = 'support');

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tickets', 'ticket_events'] LOOP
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
