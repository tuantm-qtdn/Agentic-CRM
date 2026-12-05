-- M7 bước 1: lõi công việc. Loại việc cấu hình theo cửa hàng (nạp từ gói ngành), trạng thái Đang làm, kết quả khi xong,
-- gắn với lead, cơ hội, đơn, hội thoại; giao cho nhóm; danh sách kiểm; chống tạo trùng; việc lặp lại.

CREATE TABLE IF NOT EXISTS task_types (
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  code          text NOT NULL,
  name          text NOT NULL,
  color         text NOT NULL DEFAULT 'blue',
  -- Lịch hẹn với khách (bảng riêng ở bước 2) dùng chung danh mục loại
  is_appointment boolean NOT NULL DEFAULT false,
  default_minutes int,
  -- Danh sách kết quả khi xong (rỗng = không bắt chọn)
  outcomes      jsonb NOT NULL DEFAULT '[]',
  -- Mẫu bước cho danh sách kiểm
  checklist     jsonb NOT NULL DEFAULT '[]',
  -- Nhắc trước hạn (phút) và báo trưởng nhóm khi trễ quá (phút làm việc)
  remind_before jsonb NOT NULL DEFAULT '[]',
  escalate_after_minutes int,
  position      int NOT NULL DEFAULT 0,
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS task_types_code_uq ON task_types (tenant_id, code);

CREATE TABLE IF NOT EXISTS task_recurrences (
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  -- daily, weekly, monthly: theo lịch; after_done: N ngày sau khi xong lần trước
  rule          text NOT NULL CHECK (rule IN ('daily', 'weekly', 'monthly', 'after_done')),
  every_n       int NOT NULL DEFAULT 1 CHECK (every_n BETWEEN 1 AND 365),
  -- Mẫu để sinh việc kế tiếp (tiêu đề, loại, người làm, khách, đối tượng...)
  template      jsonb NOT NULL,
  ends_at       timestamptz,
  active        boolean NOT NULL DEFAULT true,
  occurrences   int NOT NULL DEFAULT 1,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS type_id uuid;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal';
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS team_id uuid;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS branch_id uuid;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'user';
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS dedup_key text;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS outcome text;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS outcome_note text;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS cancel_reason text;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS checklist jsonb NOT NULL DEFAULT '[]';
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS created_by uuid;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS started_at timestamptz;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS completed_at timestamptz;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS completed_by uuid;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS recurrence_id uuid;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS reminded_at timestamptz;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS escalated_at timestamptz;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$ BEGIN
  ALTER TABLE tasks ADD CONSTRAINT tasks_priority_check CHECK (priority IN ('low', 'normal', 'high', 'urgent'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE tasks ADD CONSTRAINT tasks_source_check CHECK (source IN ('user', 'workflow', 'agent', 'system'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_status_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_status_check CHECK (status IN ('open', 'in_progress', 'done', 'cancelled'));
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_ref_type_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_ref_type_check CHECK (ref_type IS NULL OR ref_type IN ('order', 'quote', 'lead', 'deal', 'unit_hold', 'conversation'));

-- Việc cũ: nguồn theo người tạo
UPDATE tasks SET source = CASE created_by_type WHEN 'agent' THEN 'agent' WHEN 'system' THEN 'system' WHEN 'workflow' THEN 'workflow' ELSE 'user' END
WHERE source = 'user' AND created_by_type <> 'user';

-- T05: một khóa chống trùng chỉ có một việc đang mở
CREATE UNIQUE INDEX IF NOT EXISTS tasks_dedup_open_uq ON tasks (tenant_id, dedup_key) WHERE dedup_key IS NOT NULL AND status IN ('open', 'in_progress');
CREATE INDEX IF NOT EXISTS tasks_assignee_open_idx ON tasks (tenant_id, assignee_id, due_at) WHERE status IN ('open', 'in_progress');
CREATE INDEX IF NOT EXISTS tasks_team_queue_idx ON tasks (tenant_id, team_id) WHERE assignee_id IS NULL AND status IN ('open', 'in_progress');
CREATE INDEX IF NOT EXISTS tasks_contact_idx ON tasks (tenant_id, contact_id);
CREATE INDEX IF NOT EXISTS tasks_due_open_idx ON tasks (due_at) WHERE status IN ('open', 'in_progress');

DO $$
DECLARE r text; t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['task_types', 'task_recurrences'] LOOP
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
