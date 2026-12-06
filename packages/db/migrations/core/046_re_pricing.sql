-- BĐS 3 (phần B2 của đặc tả gói bất động sản): chính sách thanh toán theo dự án, chiết khấu có điều kiện, phiếu tính giá có duyệt.
-- Giá căn luôn lấy từ products.price_vnd (DB); phiếu lưu bản chụp kết quả tính để in, gửi khách và đối chiếu về sau.

-- Phương án thanh toán của dự án: chuẩn theo tiến độ, thanh toán nhanh, vay ngân hàng...
-- installments: [{ label, percent | amountVnd, due: { type: 'days', days } | { type: 'milestone', milestone } | { type: 'date', date } }]
-- loan: { maxPct, ratePct, months, bank, graceMonths } khi phương án có vay ngân hàng
CREATE TABLE IF NOT EXISTS re_payment_plans (
  tenant_id     uuid NOT NULL REFERENCES tenants(id),
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  project_id    uuid NOT NULL,
  name          text NOT NULL,
  kind          text NOT NULL DEFAULT 'standard' CHECK (kind IN ('standard', 'fast', 'loan', 'other')),
  installments  jsonb NOT NULL DEFAULT '[]',
  loan          jsonb,
  note          text,
  active        boolean NOT NULL DEFAULT true,
  position      int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS re_payment_plans_name_uq ON re_payment_plans (tenant_id, project_id, lower(name));

-- Chiết khấu: theo % hoặc số tiền, cộng dồn hay không, điều kiện (phương án, số căn, khách quen, thời gian, đợt mở bán).
-- needs_approval: chiết khấu cần quản lý xác nhận điều kiện (vd khách quen) dù tổng chiết khấu chưa vượt ngưỡng.
CREATE TABLE IF NOT EXISTS re_discounts (
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL,
  name            text NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('percent', 'amount')),
  value           numeric(16,2) NOT NULL CHECK (value > 0),
  stackable       boolean NOT NULL DEFAULT true,
  conditions      jsonb NOT NULL DEFAULT '{}',
  needs_approval  boolean NOT NULL DEFAULT false,
  active          boolean NOT NULL DEFAULT true,
  position        int NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS re_discounts_name_uq ON re_discounts (tenant_id, project_id, lower(name));

-- Phiếu tính giá: căn + phương án + chiết khấu (+ chiết khấu thêm của sale) → giá sau chiết khấu, lịch đợt, khoản vay ước tính.
-- Chiết khấu vượt ngưỡng: chờ duyệt hai cấp (quản lý tới ngưỡng 2, trên ngưỡng 2 chỉ chủ). Chưa duyệt thì không in, không gửi khách.
CREATE TABLE IF NOT EXISTS re_price_sheets (
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  id                  uuid NOT NULL DEFAULT gen_random_uuid(),
  code                text NOT NULL,
  project_id          uuid NOT NULL,
  product_id          uuid NOT NULL,
  contact_id          uuid,
  plan_id             uuid,
  discount_ids        uuid[] NOT NULL DEFAULT '{}',
  extra_discount_vnd  bigint NOT NULL DEFAULT 0 CHECK (extra_discount_vnd >= 0),
  extra_reason        text,
  units_count         int NOT NULL DEFAULT 1 CHECK (units_count BETWEEN 1 AND 100),
  returning_customer  boolean NOT NULL DEFAULT false,
  deposit_date        date NOT NULL,
  loan_pct            numeric(5,2),
  loan_rate_pct       numeric(5,2),
  loan_months         int,
  price_vnd           bigint NOT NULL,
  discount_vnd        bigint NOT NULL,
  net_vnd             bigint NOT NULL,
  discount_pct        numeric(6,3) NOT NULL,
  snapshot            jsonb NOT NULL,
  status              text NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'pending', 'approved', 'rejected', 'cancelled')),
  approval_level      text CHECK (approval_level IS NULL OR approval_level IN ('manager', 'owner')),
  approval_reason     text,
  decided_by          uuid,
  decided_at          timestamptz,
  decision_note       text,
  sent_at             timestamptz,
  valid_until         date,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS re_price_sheets_code_uq ON re_price_sheets (tenant_id, code);
CREATE INDEX IF NOT EXISTS re_price_sheets_status_idx ON re_price_sheets (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS re_price_sheets_contact_idx ON re_price_sheets (tenant_id, contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS re_price_sheets_product_idx ON re_price_sheets (tenant_id, product_id);

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['re_payment_plans', 're_discounts', 're_price_sheets'] LOOP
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
