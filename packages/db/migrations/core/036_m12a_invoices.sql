-- M12a Hoá đơn điện tử: CRM gửi dữ liệu đơn sang nhà cung cấp hoá đơn (VNPT Invoice, sau là MISA, Viettel)
-- và lưu kết quả. Ký số, cấp mã, gửi cơ quan thuế là việc của nhà cung cấp.

-- Cài đặt hoá đơn của cửa hàng: { enabled, mode: 'draft'|'auto', templateCode, series, sellerTaxCode, sellerName,
-- sellerAddress, branchSeries: { <branchId>: series } }. null = chưa bật.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS invoice_settings jsonb;
GRANT UPDATE (invoice_settings) ON tenants TO crm_app;

CREATE TABLE IF NOT EXISTS invoices (
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  id                  uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id            uuid NOT NULL,
  contact_id          uuid NOT NULL,
  branch_id           uuid,
  -- original: hoá đơn gốc của đơn; adjustment: điều chỉnh giảm; replacement: thay thế (đề nghị khi hoàn hết hoặc huỷ đơn)
  kind                text NOT NULL DEFAULT 'original' CHECK (kind IN ('original', 'adjustment', 'replacement')),
  original_id         uuid,
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issuing', 'issued', 'failed', 'cancelled', 'adjusted', 'replaced')),
  -- Người mua chụp lúc tạo nháp: { type: 'company'|'person', name, companyName, taxCode, address, email, idNumber }
  buyer               jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Dòng hàng chụp từ đơn trong DB: [{ name, sku, unit, quantity, unitPriceVnd, discountVnd, vatRate, vatVnd, amountVnd }]
  lines               jsonb NOT NULL DEFAULT '[]'::jsonb,
  subtotal_vnd        bigint NOT NULL DEFAULT 0,
  discount_vnd        bigint NOT NULL DEFAULT 0,
  vat_vnd             bigint NOT NULL DEFAULT 0,
  total_vnd           bigint NOT NULL DEFAULT 0,
  -- Lý do (điều chỉnh, thay thế, huỷ)
  reason              text,
  provider            text,
  template_code       text,
  series              text,
  invoice_no          text,
  lookup_code         text,
  tax_authority_code  text,
  pdf_url             text,
  error               text,
  attempts            int NOT NULL DEFAULT 0,
  issued_at           timestamptz,
  issued_by           uuid,
  created_by_type     text NOT NULL DEFAULT 'system',
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
-- Mỗi đơn chỉ một hoá đơn gốc còn hiệu lực (chống phát hành trùng)
CREATE UNIQUE INDEX IF NOT EXISTS invoices_order_original_uq ON invoices (tenant_id, order_id) WHERE kind = 'original' AND status <> 'cancelled';
-- Mỗi hoá đơn gốc chỉ một nháp điều chỉnh/thay thế đang chờ
CREATE UNIQUE INDEX IF NOT EXISTS invoices_pending_adjust_uq ON invoices (tenant_id, original_id) WHERE kind <> 'original' AND status IN ('draft', 'issuing', 'failed');
CREATE INDEX IF NOT EXISTS invoices_status_idx ON invoices (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS invoices_order_idx ON invoices (tenant_id, order_id);

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['invoices'] LOOP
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
    -- Hoá đơn không xoá: chỉ đổi trạng thái
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO crm_app', t);
  END LOOP;
END $$;
