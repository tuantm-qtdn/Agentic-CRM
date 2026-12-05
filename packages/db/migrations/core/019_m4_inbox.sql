-- M4 bước 2: làm việc nhóm trong hộp thư (giao người, chưa đọc, nhãn, trả lời mẫu, ghi chú nội bộ, SLA, đóng/mở lại).

-- ===== Hội thoại: chế độ xử lý, nhóm, SLA, đóng =====
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'ai';
DO $$ BEGIN
  ALTER TABLE conversations ADD CONSTRAINT conversations_mode_chk CHECK (mode IN ('ai', 'human'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS team_id uuid;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS assigned_at timestamptz;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS response_due_at timestamptz;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS first_response_at timestamptz;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS sla_reminded_at timestamptz;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS sla_escalated_at timestamptz;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS closed_at timestamptz;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS closed_by uuid;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS handoff_reason text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS summary text;
CREATE INDEX IF NOT EXISTS conversations_assignee_idx ON conversations (tenant_id, assignee_id, status, last_message_at DESC);
CREATE INDEX IF NOT EXISTS conversations_due_idx ON conversations (tenant_id, response_due_at) WHERE response_due_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS conversations_contact_idx ON conversations (tenant_id, contact_id, channel, closed_at DESC);

-- ===== Tin: người được nhắc trong ghi chú nội bộ =====
ALTER TABLE messages ADD COLUMN IF NOT EXISTS mentions uuid[] NOT NULL DEFAULT '{}';

-- ===== Mỗi nhân viên đã đọc tới đâu =====
CREATE TABLE IF NOT EXISTS conversation_reads (
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  conversation_id uuid NOT NULL,
  user_id         uuid NOT NULL,
  last_read_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, conversation_id, user_id)
);

-- ===== Nhãn hội thoại =====
CREATE TABLE IF NOT EXISTS inbox_labels (
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  color      text NOT NULL DEFAULT 'blue',
  position   int NOT NULL DEFAULT 0,
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS inbox_labels_name_uq ON inbox_labels (tenant_id, lower(name));
CREATE TABLE IF NOT EXISTS conversation_labels (
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  conversation_id uuid NOT NULL,
  label_id        uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, conversation_id, label_id)
);
CREATE INDEX IF NOT EXISTS conversation_labels_label_idx ON conversation_labels (tenant_id, label_id);

-- ===== Trả lời mẫu =====
CREATE TABLE IF NOT EXISTS canned_responses (
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  title      text NOT NULL,
  shortcut   text NOT NULL,
  body       text NOT NULL,
  scope      text NOT NULL DEFAULT 'shared' CHECK (scope IN ('shared', 'personal')),
  owner_id   uuid,
  branch_id  uuid,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS canned_responses_shortcut_idx ON canned_responses (tenant_id, shortcut);

-- ===== Cấu hình hộp thư theo chi nhánh (branch_id NULL = mặc định cả cửa hàng) =====
CREATE TABLE IF NOT EXISTS inbox_settings (
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  branch_id  uuid,
  settings   jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS inbox_settings_branch_uq ON inbox_settings (tenant_id, (coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid)));

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['conversation_reads', 'inbox_labels', 'conversation_labels', 'canned_responses', 'inbox_settings'] LOOP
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
GRANT SELECT, INSERT, UPDATE, DELETE ON conversation_reads, inbox_labels, conversation_labels, canned_responses, inbox_settings TO crm_app;

-- Quyền mới: điều phối hộp thư (giao cho người khác, nhãn, mẫu dùng chung, cấu hình SLA). Chủ, Quản lý có sẵn.
UPDATE roles SET permissions = array_append(permissions, 'conversation:manage'), updated_at = now()
WHERE key IN ('owner', 'manager') AND NOT ('conversation:manage' = ANY (permissions));
