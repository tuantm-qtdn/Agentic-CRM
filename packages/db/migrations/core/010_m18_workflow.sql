-- M18: Workflow động do cửa hàng tự dựng (trigger → điều kiện → hành động, chờ, duyệt nhiều cấp).
-- Bộ chạy tự xây trên Postgres (Q2): bảng workflow_timers là hàng đợi các bước tới hạn, worker lấy bằng SKIP LOCKED.

CREATE TABLE IF NOT EXISTS workflows (
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  name           text NOT NULL,
  description    text,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'archived')),
  trigger_kind   text NOT NULL,
  -- Bản nháp đang sửa; chỉ phiên bản đã bật mới chạy (L11)
  draft          jsonb NOT NULL,
  active_version int,
  template_key   text,
  -- Workflow hệ thống (L12): không xóa được bước bắt buộc
  is_system      boolean NOT NULL DEFAULT false,
  owner_id       uuid,
  created_by     uuid,
  -- Lịch chạy: khung giờ đã chạy gần nhất (không chạy lặp trong cùng khung)
  schedule_slot  text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS workflows_trigger_idx ON workflows (tenant_id, trigger_kind) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS workflow_versions (
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  workflow_id  uuid NOT NULL,
  version      int NOT NULL,
  definition   jsonb NOT NULL,
  published_by uuid,
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, workflow_id, version)
);

CREATE TABLE IF NOT EXISTS workflow_runs (
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  workflow_id   uuid NOT NULL,
  version       int NOT NULL,
  subject_type  text NOT NULL CHECK (subject_type IN ('contact', 'lead', 'deal', 'order', 'conversation', 'none')),
  subject_id    uuid,
  contact_id    uuid,
  status        text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'waiting', 'waiting_approval', 'failed', 'completed', 'cancelled')),
  -- Chuỗi workflow gọi nhau (L07)
  depth         int NOT NULL DEFAULT 0,
  trigger_event_id uuid,
  context       jsonb NOT NULL DEFAULT '{}',
  error         text,
  started_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS workflow_runs_wf_idx ON workflow_runs (tenant_id, workflow_id, started_at DESC);
CREATE INDEX IF NOT EXISTS workflow_runs_subject_idx ON workflow_runs (tenant_id, workflow_id, subject_id, started_at DESC);
CREATE INDEX IF NOT EXISTS workflow_runs_contact_idx ON workflow_runs (tenant_id, contact_id, started_at DESC);
CREATE INDEX IF NOT EXISTS workflow_runs_status_idx ON workflow_runs (tenant_id, status, started_at DESC);
-- Một sự kiện chỉ tạo một lần chạy cho mỗi workflow (consumer nhận lại sự kiện không tạo trùng)
CREATE UNIQUE INDEX IF NOT EXISTS workflow_runs_event_uq ON workflow_runs (tenant_id, workflow_id, trigger_event_id) WHERE trigger_event_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS workflow_step_runs (
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  run_id       uuid NOT NULL,
  node_id      text NOT NULL,
  node_type    text NOT NULL,
  status       text NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'skipped', 'waiting')),
  attempt      int NOT NULL DEFAULT 1,
  output       jsonb,
  error        text,
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS workflow_step_runs_run_idx ON workflow_step_runs (tenant_id, run_id, started_at);
-- Khóa chống lặp (L05): mỗi bước của một lần chạy chỉ hoàn tất một lần
CREATE UNIQUE INDEX IF NOT EXISTS workflow_step_runs_done_uq ON workflow_step_runs (tenant_id, run_id, node_id) WHERE status = 'completed';

-- Hàng đợi bước tới hạn: bước kế tiếp (due ngay), bước chờ, hạn duyệt, thử lại sau lỗi
CREATE TABLE IF NOT EXISTS workflow_timers (
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  run_id       uuid NOT NULL,
  node_id      text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('step', 'wait', 'approval_timeout', 'retry')),
  attempt      int NOT NULL DEFAULT 1,
  due_at       timestamptz NOT NULL DEFAULT now(),
  -- Worker đang giữ tới lúc này; quá hạn (worker chết) thì worker khác lấy lại
  locked_until timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS workflow_timers_due_idx ON workflow_timers (due_at);
CREATE INDEX IF NOT EXISTS workflow_timers_run_idx ON workflow_timers (tenant_id, run_id);

-- Thông báo nội bộ (hành động "Gửi thông báo nội bộ", báo lỗi workflow)
CREATE TABLE IF NOT EXISTS notifications (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL,
  title       text NOT NULL,
  body        text,
  link        text,
  read_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (tenant_id, user_id, created_at DESC);

-- Bước duyệt dùng chung hàng chờ duyệt với agent (M8)
ALTER TABLE approval_requests ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'agent';
ALTER TABLE approval_requests ADD COLUMN IF NOT EXISTS title text;
ALTER TABLE approval_requests ADD COLUMN IF NOT EXISTS assignee_user_id uuid;
ALTER TABLE approval_requests ADD COLUMN IF NOT EXISTS assignee_role text;
ALTER TABLE approval_requests ADD COLUMN IF NOT EXISTS due_at timestamptz;
ALTER TABLE approval_requests ADD COLUMN IF NOT EXISTS node_id text;
ALTER TABLE approval_requests ADD COLUMN IF NOT EXISTS note text;

-- Giới hạn theo gói (Q5): để trống = không giới hạn. Chỉ quản trị nền tảng đặt, cửa hàng không tự sửa.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS workflow_max_active int;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS workflow_max_runs_month int;

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['workflows', 'workflow_versions', 'workflow_runs', 'workflow_step_runs', 'workflow_timers', 'notifications'] LOOP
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
GRANT SELECT, INSERT, UPDATE, DELETE ON workflows, workflow_timers, notifications TO crm_app;
-- Phiên bản không sửa sau khi bật (L11); lịch sử chạy không xóa
GRANT SELECT, INSERT ON workflow_versions TO crm_app;
GRANT SELECT, INSERT, UPDATE ON workflow_runs, workflow_step_runs TO crm_app;
