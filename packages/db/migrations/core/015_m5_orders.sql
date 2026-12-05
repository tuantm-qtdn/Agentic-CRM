-- M5 (bước 2): đơn hàng đầy đủ (chiết khấu, ship, VAT, giao hàng, giữ và trừ tồn) và báo giá B2B.
-- Trạng thái thanh toán tách khỏi trạng thái đơn (L07): đơn "paid" cũ thành "confirmed" + payment_status "paid".

ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'unpaid';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS paid_vnd bigint NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_vnd bigint NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_vnd bigint NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_fee_vnd bigint NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS vat_vnd bigint NOT NULL DEFAULT 0;
-- Giá đã gồm VAT lúc lên đơn (Q2): chụp lại để đơn cũ không đổi khi cửa hàng đổi cấu hình
ALTER TABLE orders ADD COLUMN IF NOT EXISTS prices_include_vat boolean NOT NULL DEFAULT true;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS recipient_name text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS recipient_phone text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS ship_address text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS note text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cod boolean NOT NULL DEFAULT false;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS owner_id uuid;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'manual';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS deal_id uuid;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS lead_id uuid;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS quote_id uuid;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_reason_id uuid;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_note text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS confirmed_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipped_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS completed_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- Đơn cũ: số tiền đã thu lấy từ giao dịch thành công, tạm tính = tổng cũ
UPDATE orders o SET paid_vnd = s.paid
FROM (SELECT tenant_id, order_id, sum(amount_vnd) AS paid FROM payments WHERE status = 'succeeded' GROUP BY tenant_id, order_id) s
WHERE s.tenant_id = o.tenant_id AND s.order_id = o.id AND o.paid_vnd = 0;
UPDATE orders SET subtotal_vnd = total_vnd WHERE subtotal_vnd = 0 AND total_vnd > 0;
UPDATE orders SET payment_status = CASE
  WHEN paid_vnd <= 0 THEN 'unpaid' WHEN paid_vnd < total_vnd THEN 'partial' WHEN paid_vnd = total_vnd THEN 'paid' ELSE 'overpaid' END
WHERE payment_status = 'unpaid' AND (paid_vnd > 0 OR status = 'paid');
UPDATE orders SET payment_status = 'paid', paid_vnd = total_vnd WHERE status = 'paid' AND paid_vnd = 0;
UPDATE orders SET status = 'confirmed', confirmed_at = coalesce(confirmed_at, created_at) WHERE status = 'paid';
UPDATE orders SET confirmed_at = created_at WHERE status IN ('confirmed', 'shipping', 'completed') AND confirmed_at IS NULL;

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN ('draft', 'confirmed', 'shipping', 'completed', 'cancelled'));
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_payment_status_check') THEN
    ALTER TABLE orders ADD CONSTRAINT orders_payment_status_check CHECK (payment_status IN ('unpaid', 'partial', 'paid', 'overpaid'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS orders_status_idx ON orders (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_unpaid_idx ON orders (tenant_id, payment_status) WHERE status <> 'cancelled' AND payment_status IN ('unpaid', 'partial');

-- Dòng đơn chụp lại tên, mã, đơn vị, thuế và chiết khấu lúc bán (L03)
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS product_name text;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS sku text;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS unit text;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS discount_pct numeric(5,2) NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS discount_vnd bigint NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS vat_rate int NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS vat_vnd bigint NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS line_total_vnd bigint NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS track_stock boolean NOT NULL DEFAULT true;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS position int NOT NULL DEFAULT 0;
UPDATE order_items i SET product_name = p.name, sku = p.sku, unit = p.unit, line_total_vnd = i.quantity * i.unit_price_vnd, track_stock = p.track_stock
FROM products p WHERE p.tenant_id = i.tenant_id AND p.id = i.product_id AND i.product_name IS NULL;
CREATE INDEX IF NOT EXISTS order_items_order_idx ON order_items (tenant_id, order_id);

CREATE TABLE IF NOT EXISTS order_status_history (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id    uuid NOT NULL,
  from_status text,
  to_status   text NOT NULL,
  note        text,
  actor_type  text NOT NULL DEFAULT 'user',
  actor_id    text,
  changed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS order_status_history_order_idx ON order_status_history (tenant_id, order_id, changed_at);
INSERT INTO order_status_history (tenant_id, order_id, from_status, to_status, actor_type, changed_at)
SELECT o.tenant_id, o.id, NULL, o.status, 'system', o.created_at FROM orders o
WHERE NOT EXISTS (SELECT 1 FROM order_status_history h WHERE h.tenant_id = o.tenant_id AND h.order_id = o.id);

-- Lý do hủy đơn (Q7) dùng chung danh mục lý do của M3
ALTER TABLE sales_reasons DROP CONSTRAINT IF EXISTS sales_reasons_kind_check;
ALTER TABLE sales_reasons ADD CONSTRAINT sales_reasons_kind_check CHECK (kind IN ('lead_disqualified', 'deal_lost', 'order_cancelled'));
INSERT INTO sales_reasons (tenant_id, kind, label, needs_note, position)
SELECT t.id, 'order_cancelled', r.label, r.needs_note, r.pos
FROM tenants t
CROSS JOIN (VALUES ('Khách đổi ý', false, 0), ('Hết hàng', false, 1), ('Không liên lạc được', false, 2), ('Sai đơn', false, 3), ('Khách không nhận hàng', false, 4), ('Khác', true, 5)) AS r(label, needs_note, pos)
WHERE NOT EXISTS (SELECT 1 FROM sales_reasons s WHERE s.tenant_id = t.id AND s.kind = 'order_cancelled');

-- Báo giá B2B (L14): sửa báo giá đã gửi thì tạo phiên bản mới cùng mã, bản cũ thành "đã thay thế"
CREATE TABLE IF NOT EXISTS quotes (
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  code             text NOT NULL,
  version          int NOT NULL DEFAULT 1,
  contact_id       uuid NOT NULL,
  company_id       uuid,
  deal_id          uuid,
  owner_id         uuid,
  branch_id        uuid,
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'accepted', 'rejected', 'superseded')),
  valid_until      date NOT NULL,
  subtotal_vnd     bigint NOT NULL DEFAULT 0,
  discount_vnd     bigint NOT NULL DEFAULT 0,
  shipping_fee_vnd bigint NOT NULL DEFAULT 0,
  vat_vnd          bigint NOT NULL DEFAULT 0,
  total_vnd        bigint NOT NULL DEFAULT 0,
  prices_include_vat boolean NOT NULL DEFAULT true,
  terms            text,
  note             text,
  sent_at          timestamptz,
  accepted_at      timestamptz,
  rejected_at      timestamptz,
  reject_note      text,
  order_id         uuid,
  created_by_type  text NOT NULL DEFAULT 'user',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS quotes_code_version_uq ON quotes (tenant_id, code, version);
CREATE INDEX IF NOT EXISTS quotes_contact_idx ON quotes (tenant_id, contact_id, created_at DESC);
CREATE INDEX IF NOT EXISTS quotes_list_idx ON quotes (tenant_id, created_at DESC) WHERE status <> 'superseded';

CREATE TABLE IF NOT EXISTS quote_items (
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  quote_id       uuid NOT NULL,
  product_id     uuid NOT NULL,
  product_name   text NOT NULL,
  sku            text NOT NULL,
  unit           text NOT NULL,
  quantity       int NOT NULL CHECK (quantity > 0),
  unit_price_vnd bigint NOT NULL,
  discount_pct   numeric(5,2) NOT NULL DEFAULT 0,
  discount_vnd   bigint NOT NULL DEFAULT 0,
  vat_rate       int NOT NULL DEFAULT 0,
  vat_vnd        bigint NOT NULL DEFAULT 0,
  line_total_vnd bigint NOT NULL DEFAULT 0,
  track_stock    boolean NOT NULL DEFAULT true,
  position       int NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS quote_items_quote_idx ON quote_items (tenant_id, quote_id);

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['order_status_history', 'quotes', 'quote_items'] LOOP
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
GRANT SELECT, INSERT ON order_status_history TO crm_app;
GRANT SELECT, INSERT, UPDATE ON quotes TO crm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON quote_items TO crm_app;
