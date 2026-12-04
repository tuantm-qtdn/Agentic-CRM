-- Lõi dữ liệu Agentic CRM (Chặng 0).
-- Quy ước: mọi bảng nghiệp vụ có tenant_id, khóa chính (tenant_id, id) để Citus co-locate theo tenant.
-- Chạy được trên PostgreSQL thường (Supabase, local) và trên Citus (xem migrations/citus).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Vai trò ứng dụng: không phải superuser, không sở hữu bảng => RLS luôn áp dụng.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_app') THEN
    CREATE ROLE crm_app NOLOGIN;
  END IF;
END $$;
GRANT crm_app TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO crm_app;

CREATE OR REPLACE FUNCTION current_tenant_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

-- ===== M1: Tenant, người dùng =====
CREATE TABLE tenants (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text NOT NULL UNIQUE,
  name        text NOT NULL,
  plan        text NOT NULL DEFAULT 'trial',
  cell        text NOT NULL DEFAULT 'cell-1',
  status      text NOT NULL DEFAULT 'active',
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE branches (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE users (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  email       text NOT NULL,
  full_name   text NOT NULL,
  role        text NOT NULL CHECK (role IN ('owner','manager','sales','support','accountant','agent')),
  branch_id   uuid,
  external_id text,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, email)
);

-- ===== M2: Khách hàng 360 =====
CREATE TABLE companies (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  tax_code    text,
  custom      jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE contacts (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  full_name   text NOT NULL,
  phone       text,
  email       text,
  company_id  uuid,
  owner_id    uuid,
  branch_id   uuid,
  tags        text[] NOT NULL DEFAULT '{}',
  custom      jsonb NOT NULL DEFAULT '{}',
  summary     text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX contacts_phone_idx ON contacts (tenant_id, phone);
CREATE INDEX contacts_custom_idx ON contacts USING gin (custom);

-- Định danh đa kênh: SĐT, Zalo user id, Facebook PSID, email
CREATE TABLE contact_identities (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  contact_id  uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('phone','email','zalo','messenger','webchat')),
  value       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, kind, value)
);

CREATE TABLE custom_field_defs (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  entity      text NOT NULL CHECK (entity IN ('contact','company','lead','deal','order')),
  key         text NOT NULL,
  label       text NOT NULL,
  type        text NOT NULL CHECK (type IN ('text','number','date','select','boolean')),
  options     jsonb NOT NULL DEFAULT '[]',
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, entity, key)
);

CREATE TABLE timeline_events (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  contact_id  uuid NOT NULL,
  kind        text NOT NULL,
  ref_id      uuid,
  summary     text NOT NULL,
  actor_type  text NOT NULL DEFAULT 'system',
  actor_id    text,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX timeline_contact_idx ON timeline_events (tenant_id, contact_id, occurred_at DESC);

-- ===== M3: Lead, pipeline =====
CREATE TABLE leads (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  contact_id  uuid NOT NULL,
  source      text NOT NULL,
  status      text NOT NULL DEFAULT 'new' CHECK (status IN ('new','working','qualified','disqualified','converted')),
  score       int,
  score_reason text,
  owner_id    uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE pipelines (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE pipeline_stages (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  pipeline_id uuid NOT NULL,
  name        text NOT NULL,
  position    int NOT NULL,
  is_won      boolean NOT NULL DEFAULT false,
  is_lost     boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE deals (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  title       text NOT NULL,
  contact_id  uuid NOT NULL,
  pipeline_id uuid NOT NULL,
  stage_id    uuid NOT NULL,
  amount_vnd  bigint NOT NULL DEFAULT 0,
  owner_id    uuid,
  lost_reason text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

-- ===== M5: Sản phẩm, đơn hàng =====
CREATE TABLE products (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  sku         text NOT NULL,
  name        text NOT NULL,
  price_vnd   bigint NOT NULL CHECK (price_vnd >= 0),
  stock       int NOT NULL DEFAULT 0,
  active      boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, sku)
);

CREATE TABLE orders (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  code        text NOT NULL,
  contact_id  uuid NOT NULL,
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','confirmed','paid','shipping','completed','cancelled')),
  total_vnd   bigint NOT NULL DEFAULT 0,
  created_by_type text NOT NULL DEFAULT 'user',
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE order_items (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id    uuid NOT NULL,
  product_id  uuid NOT NULL,
  quantity    int NOT NULL CHECK (quantity > 0),
  unit_price_vnd bigint NOT NULL,
  PRIMARY KEY (tenant_id, id)
);

-- ===== M6: Thanh toán =====
CREATE TABLE payments (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id    uuid NOT NULL,
  provider    text NOT NULL,
  provider_txn_id text,
  amount_vnd  bigint NOT NULL,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','succeeded','failed','refunded')),
  pay_url     text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, provider, provider_txn_id)
);

-- ===== M7: Công việc =====
CREATE TABLE tasks (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  title       text NOT NULL,
  contact_id  uuid,
  assignee_id uuid,
  due_at      timestamptz,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','cancelled')),
  created_by_type text NOT NULL DEFAULT 'user',
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

-- ===== M4: Kênh, hội thoại =====
CREATE TABLE channel_accounts (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  channel     text NOT NULL CHECK (channel IN ('zalo','messenger','webchat','sms','email','voice')),
  adapter     text NOT NULL,
  external_id text NOT NULL,
  name        text NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, channel, external_id)
);

CREATE TABLE conversations (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  contact_id  uuid NOT NULL,
  channel     text NOT NULL,
  channel_account_id uuid,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open','pending','closed')),
  assignee_id uuid,
  last_human_reply_at timestamptz,
  last_message_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE messages (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL,
  direction   text NOT NULL CHECK (direction IN ('in','out')),
  sender_type text NOT NULL CHECK (sender_type IN ('contact','user','agent','system')),
  sender_id   text,
  text        text NOT NULL,
  external_id text,
  status      text NOT NULL DEFAULT 'received',
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX messages_conv_idx ON messages (tenant_id, conversation_id, created_at);

-- ===== M13: Đồng ý, audit =====
CREATE TABLE consents (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  contact_id  uuid NOT NULL,
  channel     text NOT NULL,
  purpose     text NOT NULL CHECK (purpose IN ('transactional','care','marketing')),
  granted     boolean NOT NULL,
  source      text NOT NULL,
  evidence    jsonb NOT NULL DEFAULT '{}',
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX consents_lookup_idx ON consents (tenant_id, contact_id, channel, purpose, recorded_at DESC);

CREATE TABLE audit_logs (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  actor_type  text NOT NULL,
  actor_id    text NOT NULL,
  action      text NOT NULL,
  entity      text NOT NULL,
  entity_id   text,
  before      jsonb,
  after       jsonb,
  at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

-- ===== M8: Agent =====
CREATE TABLE agent_configs (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  agent_key   text NOT NULL,
  autonomy    text NOT NULL DEFAULT 'draft' CHECK (autonomy IN ('off','draft','auto_with_approval','auto')),
  persona     text NOT NULL DEFAULT '',
  settings    jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, agent_key)
);

CREATE TABLE knowledge_docs (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  title       text NOT NULL,
  content     text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE agent_runs (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  agent_key   text NOT NULL,
  trigger     text NOT NULL,
  status      text NOT NULL DEFAULT 'running' CHECK (status IN ('running','waiting_approval','completed','failed','handed_off')),
  input       jsonb NOT NULL DEFAULT '{}',
  output      jsonb,
  tokens_in   int NOT NULL DEFAULT 0,
  tokens_out  int NOT NULL DEFAULT 0,
  provider    text,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE agent_steps (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  run_id      uuid NOT NULL,
  seq         int NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('llm','tool','approval','final')),
  name        text,
  input       jsonb,
  output      jsonb,
  at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE approval_requests (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  run_id      uuid NOT NULL,
  tool        text NOT NULL,
  args        jsonb NOT NULL,
  risk        text NOT NULL,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','expired')),
  decided_by  uuid,
  decided_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

-- ===== M14: Integration Hub, LLM =====
CREATE TABLE integration_configs (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  kind        text NOT NULL CHECK (kind IN ('messaging','voice','sms','email','payment','invoice','commerce','llm')),
  adapter     text NOT NULL,
  enabled     boolean NOT NULL DEFAULT true,
  settings    jsonb NOT NULL DEFAULT '{}',
  secret_ref  text,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, kind, adapter)
);

-- ===== Hạ tầng sự kiện =====
CREATE TABLE outbox (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  topic       text NOT NULL,
  key         text NOT NULL,
  payload     jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX outbox_unpublished_idx ON outbox (created_at) WHERE published_at IS NULL;

CREATE TABLE processed_events (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  consumer    text NOT NULL,
  event_id    uuid NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, consumer, event_id)
);

-- ===== RLS cho mọi bảng có tenant_id =====
DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables tb ON tb.table_name = c.table_name AND tb.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND tb.table_type = 'BASE TABLE'
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    -- crm_app (mọi request nghiệp vụ) chỉ thấy tenant hiện tại.
    EXECUTE format('CREATE POLICY tenant_isolation ON %I TO crm_app USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    -- Vai trò chủ sở hữu (dịch vụ nội bộ: outbox relay, scheduler, migration) đọc được mọi tenant.
    -- Cần vì FORCE RLS áp cả lên owner, và trên Supabase/managed Postgres owner không phải superuser.
    EXECUTE format('CREATE POLICY system_access ON %I TO %I USING (true) WITH CHECK (true)', t, current_user);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO crm_app', t);
  END LOOP;
END $$;

-- Bảng tenants: crm_app chỉ đọc tenant của mình.
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON tenants USING (id = current_tenant_id());
GRANT SELECT ON tenants TO crm_app;
