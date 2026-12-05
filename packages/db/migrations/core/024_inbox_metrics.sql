-- Hộp thư M4 bước 3: số liệu phản hồi cho báo cáo (thời gian phản hồi, quá hạn, chuyển người).
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS waiting_since timestamptz;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS first_response_seconds int;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS response_count int NOT NULL DEFAULT 0;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS response_seconds_total bigint NOT NULL DEFAULT 0;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS sla_breaches int NOT NULL DEFAULT 0;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS handed_off_at timestamptz;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS summary_at timestamptz;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS out_of_hours_sent_at timestamptz;
CREATE INDEX IF NOT EXISTS conversations_created_idx ON conversations (tenant_id, created_at);
