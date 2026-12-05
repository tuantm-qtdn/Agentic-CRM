-- M12b Sàn TMĐT (Shopee, TikTok Shop): kéo đơn sàn về M5 để chung khách, chung kho, chung báo cáo.
-- Không thay phần mềm quản lý sàn: không đăng sản phẩm, không nhắn tin sàn, không đối soát tiền sàn (làm sau).

-- Shop sàn đã kết nối. Kho sàn là một chi nhánh (mỗi chi nhánh một kho). Token sàn lưu mã hoá (secret_enc).
CREATE TABLE IF NOT EXISTS marketplace_shops (
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  platform          text NOT NULL CHECK (platform IN ('shopee', 'tiktok_shop')),
  adapter           text NOT NULL,
  external_shop_id  text NOT NULL,
  name              text NOT NULL,
  branch_id         uuid,
  owner_id          uuid,
  push_stock        boolean NOT NULL DEFAULT false,
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'error', 'disconnected')),
  last_synced_at    timestamptz,
  last_error        text,
  error_count       int NOT NULL DEFAULT 0,
  secret_enc        text,
  token_expires_at  timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_shops_ext_uq ON marketplace_shops (tenant_id, platform, external_shop_id);

-- Khớp sản phẩm sàn với sản phẩm CRM: tự khớp theo SKU người bán đặt trên sàn, còn lại chọn tay
CREATE TABLE IF NOT EXISTS marketplace_products (
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  shop_id           uuid NOT NULL,
  external_item_id  text NOT NULL,
  external_sku      text,
  name              text NOT NULL,
  product_id        uuid,
  matched_by        text CHECK (matched_by IS NULL OR matched_by IN ('sku', 'manual')),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_products_item_uq ON marketplace_products (tenant_id, shop_id, external_item_id);

-- Đơn sàn nhận về (webhook hoặc kéo bù). Khoá duy nhất theo shop + mã đơn sàn chống trùng.
-- Đủ sản phẩm đã khớp thì tạo đơn M5 (order_id); còn sản phẩm chưa khớp thì chờ (needs_matching), chưa trừ kho.
CREATE TABLE IF NOT EXISTS marketplace_orders (
  tenant_id          uuid NOT NULL REFERENCES tenants(id),
  id                 uuid NOT NULL DEFAULT gen_random_uuid(),
  shop_id            uuid NOT NULL,
  external_order_id  text NOT NULL,
  status             text NOT NULL CHECK (status IN ('pending', 'confirmed', 'shipping', 'completed', 'cancelled', 'returned')),
  buyer              jsonb NOT NULL DEFAULT '{}'::jsonb,
  lines              jsonb NOT NULL DEFAULT '[]'::jsonb,
  total_vnd          bigint NOT NULL DEFAULT 0,
  shipping_fee_vnd   bigint NOT NULL DEFAULT 0,
  platform_fee_vnd   bigint,
  subsidy_vnd        bigint,
  ship_address       text,
  order_id           uuid,
  contact_id         uuid,
  needs_matching     boolean NOT NULL DEFAULT false,
  note               text,
  returned_at        timestamptz,
  placed_at          timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_orders_ext_uq ON marketplace_orders (tenant_id, shop_id, external_order_id);
CREATE INDEX IF NOT EXISTS marketplace_orders_matching_idx ON marketplace_orders (tenant_id, shop_id) WHERE needs_matching;
CREATE INDEX IF NOT EXISTS marketplace_orders_order_idx ON marketplace_orders (tenant_id, order_id) WHERE order_id IS NOT NULL;

-- Khách sàn nhận diện theo mã người mua của sàn (sàn thường che SĐT)
ALTER TABLE contact_identities DROP CONSTRAINT IF EXISTS contact_identities_kind_check;
DO $$ BEGIN
  ALTER TABLE contact_identities ADD CONSTRAINT contact_identities_kind_check
    CHECK (kind IN ('phone','email','zalo','messenger','webchat','instagram','whatsapp','telegram','shopee','tiktok_shop')) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['marketplace_shops', 'marketplace_products', 'marketplace_orders'] LOOP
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
