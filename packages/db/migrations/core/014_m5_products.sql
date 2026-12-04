-- M5 (bước 1): sản phẩm đầy đủ, danh mục, tồn kho theo chi nhánh (Q1: mỗi chi nhánh một kho), lịch sử nhập xuất.
-- products.stock giữ lại làm số tổng tồn thực (cộng mọi kho) để màn cũ, agent và báo cáo đọc nhanh; domain cập nhật cùng transaction.

ALTER TABLE tenants ADD COLUMN IF NOT EXISTS commerce_settings jsonb NOT NULL DEFAULT '{}';
GRANT UPDATE (commerce_settings) ON tenants TO crm_app;

CREATE TABLE IF NOT EXISTS product_categories (
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  position   int NOT NULL DEFAULT 0,
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS product_categories_name_uq ON product_categories (tenant_id, lower(name));

ALTER TABLE products ADD COLUMN IF NOT EXISTS category_id uuid;
ALTER TABLE products ADD COLUMN IF NOT EXISTS unit text NOT NULL DEFAULT 'cái';
-- Giá vốn: chỉ người quản lý sản phẩm thấy
ALTER TABLE products ADD COLUMN IF NOT EXISTS cost_vnd bigint CHECK (cost_vnd IS NULL OR cost_vnd >= 0);
ALTER TABLE products ADD COLUMN IF NOT EXISTS vat_rate int NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS image_url text;
ALTER TABLE products ADD COLUMN IF NOT EXISTS description text;
-- Sản phẩm dịch vụ không quản tồn (L04)
ALTER TABLE products ADD COLUMN IF NOT EXISTS track_stock boolean NOT NULL DEFAULT true;
ALTER TABLE products ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE products ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_vat_rate_check') THEN
    ALTER TABLE products ADD CONSTRAINT products_vat_rate_check CHECK (vat_rate IN (0, 5, 8, 10));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS products_category_idx ON products (tenant_id, category_id);
-- Tìm sản phẩm không dấu ("kem chong nang" khớp "Kem chống nắng") bằng chỉ mục trigram, như tên khách (005)
ALTER TABLE products ADD COLUMN IF NOT EXISTS name_plain text
  GENERATED ALWAYS AS (lower(translate(name, 'àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđÀÁẢÃẠĂẰẮẲẴẶÂẦẤẨẪẬÈÉẺẼẸÊỀẾỂỄỆÌÍỈĨỊÒÓỎÕỌÔỒỐỔỖỘƠỜỚỞỠỢÙÚỦŨỤƯỪỨỬỮỰỲÝỶỸỴĐ', 'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyydAAAAAAAAAAAAAAAAAEEEEEEEEEEEIIIIIOOOOOOOOOOOOOOOOOUUUUUUUUUUUYYYYYD'))) STORED;
CREATE INDEX IF NOT EXISTS products_name_plain_trgm ON products USING gin (name_plain gin_trgm_ops);
CREATE INDEX IF NOT EXISTS products_sku_trgm ON products USING gin (lower(sku) gin_trgm_ops);

-- Tồn theo sản phẩm và kho (kho = chi nhánh). Có thể bán = on_hand - reserved.
CREATE TABLE IF NOT EXISTS stock_levels (
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  product_id uuid NOT NULL,
  branch_id  uuid NOT NULL,
  on_hand    int NOT NULL DEFAULT 0,
  reserved   int NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, product_id, branch_id)
);
CREATE INDEX IF NOT EXISTS stock_levels_branch_idx ON stock_levels (tenant_id, branch_id);

-- Mọi thay đổi tồn (L16). on_hand_delta, reserved_delta có dấu; on_hand_after để đọc lịch sử không cần cộng dồn.
CREATE TABLE IF NOT EXISTS stock_movements (
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  product_id     uuid NOT NULL,
  branch_id      uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('opening', 'receive', 'adjust', 'reserve', 'release', 'ship', 'return')),
  on_hand_delta  int NOT NULL DEFAULT 0,
  reserved_delta int NOT NULL DEFAULT 0,
  on_hand_after  int NOT NULL,
  unit_cost_vnd  bigint,
  reason         text,
  order_id       uuid,
  actor_type     text NOT NULL DEFAULT 'user',
  actor_id       text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS stock_movements_product_idx ON stock_movements (tenant_id, product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS stock_movements_order_idx ON stock_movements (tenant_id, order_id) WHERE order_id IS NOT NULL;

-- Kho = chi nhánh: cửa hàng chưa có chi nhánh nào (ví dụ dữ liệu mẫu) được tạo "Cửa hàng chính"
INSERT INTO branches (tenant_id, name)
SELECT t.id, 'Cửa hàng chính' FROM tenants t WHERE NOT EXISTS (SELECT 1 FROM branches b WHERE b.tenant_id = t.id);

-- Tồn cũ (một con số) chuyển vào chi nhánh đầu tiên của cửa hàng làm số dư đầu kỳ
INSERT INTO stock_levels (tenant_id, product_id, branch_id, on_hand)
SELECT p.tenant_id, p.id, b.id, p.stock
FROM products p
JOIN LATERAL (SELECT id FROM branches WHERE tenant_id = p.tenant_id ORDER BY created_at, id LIMIT 1) b ON true
WHERE p.stock <> 0
  AND NOT EXISTS (SELECT 1 FROM stock_levels s WHERE s.tenant_id = p.tenant_id AND s.product_id = p.id);
INSERT INTO stock_movements (tenant_id, product_id, branch_id, kind, on_hand_delta, on_hand_after, reason, actor_type)
SELECT s.tenant_id, s.product_id, s.branch_id, 'opening', s.on_hand, s.on_hand, 'Số dư đầu kỳ khi chuyển sang tồn theo chi nhánh', 'system'
FROM stock_levels s
WHERE NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.tenant_id = s.tenant_id AND m.product_id = s.product_id);

-- Quyền mới: quản lý sản phẩm và kho. Vai trò Chủ, Quản lý đã tùy chỉnh được thêm quyền này để không mất chức năng.
UPDATE roles SET permissions = array_append(permissions, 'product:manage'), updated_at = now()
WHERE key IN ('owner', 'manager') AND NOT ('product:manage' = ANY (permissions));

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['product_categories', 'stock_levels', 'stock_movements'] LOOP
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
GRANT SELECT, INSERT, UPDATE, DELETE ON product_categories TO crm_app;
GRANT SELECT, INSERT, UPDATE ON stock_levels TO crm_app;
-- Lịch sử nhập xuất chỉ thêm, không sửa xóa
GRANT SELECT, INSERT ON stock_movements TO crm_app;
