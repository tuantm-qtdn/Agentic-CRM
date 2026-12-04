-- M3 bước 3: nhận xét của agent A2 trên lead (Q3, L07) và chỉ mục cho báo cáo bán hàng (LP-10)
ALTER TABLE leads ADD COLUMN IF NOT EXISTS ai_score_reason text;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS ai_scored_at timestamptz;
CREATE INDEX IF NOT EXISTS leads_created_idx ON leads (tenant_id, created_at);
CREATE INDEX IF NOT EXISTS deals_closed_idx ON deals (tenant_id, closed_at) WHERE status <> 'open';
CREATE INDEX IF NOT EXISTS deals_expected_close_idx ON deals (tenant_id, expected_close_date) WHERE status = 'open';
