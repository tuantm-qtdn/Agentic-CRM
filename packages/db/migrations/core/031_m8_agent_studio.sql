-- M8 Agent Studio: mục tiêu, quy tắc duyệt theo công cụ, hạn mức token cho từng agent;
-- kho kiến thức có loại, bật/tắt, tệp nguồn; hàng chờ duyệt có mô tả dễ đọc và cho sửa tham số trước khi duyệt;
-- đơn giá token và hạn mức chung của cửa hàng để ước tính chi phí AI.

ALTER TABLE agent_configs ADD COLUMN IF NOT EXISTS goal text NOT NULL DEFAULT '';
-- {"<tool>": "approve" | "block"}: không có khóa = theo mức tự chủ
ALTER TABLE agent_configs ADD COLUMN IF NOT EXISTS tool_rules jsonb NOT NULL DEFAULT '{}';
-- Hạn mức token (vào + ra) mỗi tháng của agent; để trống = không giới hạn
ALTER TABLE agent_configs ADD COLUMN IF NOT EXISTS monthly_token_limit bigint CHECK (monthly_token_limit IS NULL OR monthly_token_limit > 0);
ALTER TABLE agent_configs ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE knowledge_docs ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'other' CHECK (kind IN ('faq', 'policy', 'price', 'product', 'other'));
ALTER TABLE knowledge_docs ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true;
ALTER TABLE knowledge_docs ADD COLUMN IF NOT EXISTS file_name text;
ALTER TABLE knowledge_docs ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE knowledge_docs ADD COLUMN IF NOT EXISTS updated_by uuid;

ALTER TABLE approval_requests ADD COLUMN IF NOT EXISTS agent_key text;
ALTER TABLE approval_requests ADD COLUMN IF NOT EXISTS summary text;
-- Tham số người duyệt đã sửa (US16); args giữ nguyên bản agent đề xuất
ALTER TABLE approval_requests ADD COLUMN IF NOT EXISTS edited_args jsonb;
ALTER TABLE approval_requests ADD COLUMN IF NOT EXISTS result jsonb;

-- {"priceInPer1M": <đồng>, "priceOutPer1M": <đồng>, "monthlyTokenLimit": <số>, "approvalHours": <số giờ>}
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS ai_settings jsonb NOT NULL DEFAULT '{}';
GRANT UPDATE (ai_settings) ON tenants TO crm_app;

CREATE INDEX IF NOT EXISTS agent_runs_started_idx ON agent_runs (tenant_id, started_at DESC);
CREATE INDEX IF NOT EXISTS agent_runs_key_idx ON agent_runs (tenant_id, agent_key, started_at DESC);
CREATE INDEX IF NOT EXISTS agent_steps_run_idx ON agent_steps (tenant_id, run_id, seq);
CREATE INDEX IF NOT EXISTS approval_requests_status_idx ON approval_requests (tenant_id, status, created_at DESC);
