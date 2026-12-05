-- M6: thanh toán nhiều lần, hoàn tiền, yêu cầu thanh toán (QR động), giao dịch ngân hàng và đối soát,
-- secret tích hợp do chủ cửa hàng nhập (mã hóa ở tầng ứng dụng, DB chỉ giữ bản mã).

-- ===== Secret tích hợp =====
ALTER TABLE integration_configs ADD COLUMN IF NOT EXISTS secret_enc text;
ALTER TABLE integration_configs ADD COLUMN IF NOT EXISTS secret_hint text;
ALTER TABLE integration_configs ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- ===== Khoản thu / hoàn =====
ALTER TABLE payments ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'payment';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS method text NOT NULL DEFAULT 'transfer';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS note text;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS recorded_by uuid;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS paid_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE payments ADD COLUMN IF NOT EXISTS bank_txn_id uuid;
UPDATE payments SET paid_at = created_at WHERE paid_at <> created_at;
UPDATE payments SET method = CASE provider WHEN 'vnpay' THEN 'vnpay' WHEN 'vietqr' THEN 'transfer' WHEN 'manual' THEN 'cash' ELSE 'transfer' END;
DO $$ BEGIN
  ALTER TABLE payments ADD CONSTRAINT payments_kind_chk CHECK (kind IN ('payment', 'refund'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE payments ADD CONSTRAINT payments_method_chk CHECK (method IN ('cash', 'transfer', 'cod', 'card', 'vnpay', 'other'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS payments_order_idx ON payments (tenant_id, order_id, paid_at DESC);
CREATE INDEX IF NOT EXISTS payments_paid_at_idx ON payments (tenant_id, paid_at DESC);

-- ===== Yêu cầu thanh toán (QR động có billId, hoặc QR tĩnh có mã đơn) =====
CREATE TABLE IF NOT EXISTS payment_requests (
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id     uuid NOT NULL,
  provider     text NOT NULL,
  bill_id      text,
  amount_vnd   bigint NOT NULL CHECK (amount_vnd > 0),
  qr_payload   text,
  pay_url      text,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'expired', 'cancelled')),
  expires_at   timestamptz,
  created_by_type text NOT NULL DEFAULT 'user',
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS payment_requests_bill_uq ON payment_requests (tenant_id, provider, bill_id) WHERE bill_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS payment_requests_order_idx ON payment_requests (tenant_id, order_id, created_at DESC);

-- ===== Giao dịch ngân hàng nhận qua webhook (Tingee, dịch vụ đối soát) =====
CREATE TABLE IF NOT EXISTS bank_transactions (
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  provider       text NOT NULL,
  txn_code       text NOT NULL,
  amount_vnd     bigint NOT NULL,
  content        text,
  account_number text,
  bank           text,
  bill_id        text,
  received_at    timestamptz NOT NULL DEFAULT now(),
  status         text NOT NULL DEFAULT 'unmatched' CHECK (status IN ('matched', 'unmatched', 'ignored')),
  order_id       uuid,
  payment_id     uuid,
  note           text,
  resolved_by    uuid,
  resolved_at    timestamptz,
  raw            jsonb NOT NULL DEFAULT '{}',
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS bank_transactions_code_uq ON bank_transactions (tenant_id, provider, txn_code);
CREATE INDEX IF NOT EXISTS bank_transactions_status_idx ON bank_transactions (tenant_id, status, received_at DESC);

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['payment_requests', 'bank_transactions'] LOOP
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
GRANT SELECT, INSERT, UPDATE ON payment_requests TO crm_app;
GRANT SELECT, INSERT, UPDATE ON bank_transactions TO crm_app;
GRANT SELECT, INSERT, UPDATE ON payments TO crm_app;

-- Quyền mới: ghi nhận thu tiền, khớp giao dịch. Vai trò Chủ, Quản lý, Kế toán, Bán hàng đã tùy chỉnh được thêm để không mất chức năng.
UPDATE roles SET permissions = array_append(permissions, 'payment:record'), updated_at = now()
WHERE key IN ('owner', 'manager', 'accountant', 'sales') AND NOT ('payment:record' = ANY (permissions));
