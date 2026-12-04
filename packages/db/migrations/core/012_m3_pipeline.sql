-- M3 bước 2: nhiều pipeline, xác suất giai đoạn, sản phẩm trong cơ hội, lịch sử giai đoạn, thắng/thua/mở lại (LP-07 đến LP-09)

-- Giới hạn số pipeline theo gói (Q5); NULL = không giới hạn. Chỉ quản trị hệ thống sửa.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS pipeline_max int;

ALTER TABLE pipelines ADD COLUMN IF NOT EXISTS position int NOT NULL DEFAULT 0;
ALTER TABLE pipelines ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;
ALTER TABLE pipelines ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

-- Xác suất thắng mặc định (%) và số ngày nằm yên tối đa trước khi cảnh báo
ALTER TABLE pipeline_stages ADD COLUMN IF NOT EXISTS probability int NOT NULL DEFAULT 0 CHECK (probability BETWEEN 0 AND 100);
ALTER TABLE pipeline_stages ADD COLUMN IF NOT EXISTS rot_days int CHECK (rot_days IS NULL OR rot_days > 0);
UPDATE pipeline_stages SET probability = CASE WHEN is_won THEN 100 WHEN is_lost THEN 0 ELSE LEAST(10 + position * 20, 90) END WHERE probability = 0;

ALTER TABLE deals ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'won', 'lost'));
ALTER TABLE deals ADD COLUMN IF NOT EXISTS expected_close_date date;
-- Xác suất riêng của cơ hội; NULL = theo giai đoạn
ALTER TABLE deals ADD COLUMN IF NOT EXISTS probability int CHECK (probability IS NULL OR probability BETWEEN 0 AND 100);
ALTER TABLE deals ADD COLUMN IF NOT EXISTS lost_reason_id uuid;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS lost_note text;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS note text;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS lead_id uuid;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS branch_id uuid;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS order_id uuid;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS closed_at timestamptz;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS stage_changed_at timestamptz NOT NULL DEFAULT now();
UPDATE deals d SET status = CASE WHEN s.is_won THEN 'won' ELSE 'lost' END, closed_at = COALESCE(d.closed_at, d.updated_at)
  FROM pipeline_stages s WHERE s.tenant_id = d.tenant_id AND s.id = d.stage_id AND (s.is_won OR s.is_lost) AND d.status = 'open';
UPDATE deals SET stage_changed_at = updated_at;
CREATE INDEX IF NOT EXISTS deals_board_idx ON deals (tenant_id, pipeline_id, stage_id);
CREATE INDEX IF NOT EXISTS deals_owner_idx ON deals (tenant_id, owner_id) WHERE status = 'open';

-- Sản phẩm trong cơ hội: đơn giá lấy từ danh mục lúc thêm (L01), chiết khấu trong giới hạn
CREATE TABLE IF NOT EXISTS deal_items (
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  deal_id        uuid NOT NULL,
  product_id     uuid NOT NULL,
  quantity       int NOT NULL CHECK (quantity > 0),
  unit_price_vnd bigint NOT NULL CHECK (unit_price_vnd >= 0),
  discount_pct   numeric(5, 2) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS deal_items_deal_idx ON deal_items (tenant_id, deal_id);

-- Lịch sử giai đoạn (L06): tính thời gian ở từng giai đoạn và vẽ phễu
CREATE TABLE IF NOT EXISTS deal_stage_history (
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  deal_id          uuid NOT NULL,
  pipeline_id      uuid NOT NULL,
  from_stage_id    uuid,
  to_stage_id      uuid NOT NULL,
  -- Số giây đã nằm ở giai đoạn cũ
  seconds_in_from  bigint,
  actor_type       text NOT NULL,
  actor_id         text,
  changed_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS deal_stage_history_deal_idx ON deal_stage_history (tenant_id, deal_id, changed_at);
CREATE INDEX IF NOT EXISTS deal_stage_history_time_idx ON deal_stage_history (tenant_id, changed_at);
-- Cơ hội có sẵn: ghi một dòng vào giai đoạn hiện tại
INSERT INTO deal_stage_history (tenant_id, deal_id, pipeline_id, from_stage_id, to_stage_id, actor_type, changed_at)
SELECT d.tenant_id, d.id, d.pipeline_id, NULL, d.stage_id, 'system', d.created_at FROM deals d
WHERE NOT EXISTS (SELECT 1 FROM deal_stage_history h WHERE h.tenant_id = d.tenant_id AND h.deal_id = d.id);

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['deal_items', 'deal_stage_history'] LOOP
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
GRANT SELECT, INSERT, UPDATE, DELETE ON deal_items TO crm_app;
GRANT SELECT, INSERT ON deal_stage_history TO crm_app;
