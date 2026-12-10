-- BĐS 4 (phần B3 của đặc tả gói bất động sản): giao dịch căn thay cho đơn hàng.
-- Một giao dịch gắn một căn, một khách (và người đồng sở hữu), đi qua các mốc cấu hình được theo dự án:
-- Giữ chỗ → Booking → Đặt cọc → Ký HĐMB → Thanh toán theo đợt → Bàn giao → Ra sổ.
-- Tồn căn vẫn dùng stock_levels: vào pha "đã cọc" thì giữ tồn, vào pha "đã bán" (bàn giao) thì xuất kho.

-- Cấu hình giao dịch riêng của dự án (null = dùng mặc định của cửa hàng):
-- { milestones: [{ key, label, phase, unitStatus, docs: [{ key, label, required }] }], bookingVnd, depositVnd, depositPct, bookingRefundDays }
ALTER TABLE re_projects ADD COLUMN IF NOT EXISTS txn_config jsonb;

CREATE TABLE IF NOT EXISTS re_transactions (
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  code             text NOT NULL,
  project_id       uuid NOT NULL,
  product_id       uuid NOT NULL,
  contact_id       uuid NOT NULL,
  deal_id          uuid,
  owner_id         uuid,
  price_sheet_id   uuid,
  hold_id          uuid,
  -- Người đồng sở hữu: [{ name, phone, idNumber, relation, contactId }]
  co_owners        jsonb NOT NULL DEFAULT '[]',
  price_vnd        bigint NOT NULL DEFAULT 0,
  discount_vnd     bigint NOT NULL DEFAULT 0,
  total_vnd        bigint NOT NULL DEFAULT 0,
  booking_vnd      bigint NOT NULL DEFAULT 0,
  deposit_vnd      bigint NOT NULL DEFAULT 0,
  paid_vnd         bigint NOT NULL DEFAULT 0,
  -- Bản chụp danh sách mốc lúc tạo (đổi cấu hình dự án về sau không làm lệch giao dịch đang chạy)
  milestones       jsonb NOT NULL,
  milestone        text NOT NULL,
  milestone_at     timestamptz NOT NULL DEFAULT now(),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled')),
  -- Tồn của căn: none (chưa đụng tồn), reserved (đã giữ tồn khi cọc), shipped (đã xuất khi bàn giao)
  stock_state      text NOT NULL DEFAULT 'none' CHECK (stock_state IN ('none', 'reserved', 'shipped')),
  stock_branch_id  uuid,
  booking_until    date,
  -- Đề nghị huỷ đang chờ quản lý duyệt: { outcome, refundVnd, reason, requestedBy, requestedAt }
  cancel_request   jsonb,
  cancel_outcome   text CHECK (cancel_outcome IS NULL OR cancel_outcome IN ('forfeit', 'refund', 'release')),
  cancel_reason    text,
  cancelled_at     timestamptz,
  completed_at     timestamptz,
  custom           jsonb NOT NULL DEFAULT '{}',
  note             text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS re_transactions_code_uq ON re_transactions (tenant_id, code);
-- Một căn chỉ có một giao dịch đang chạy
CREATE UNIQUE INDEX IF NOT EXISTS re_transactions_unit_active_uq ON re_transactions (tenant_id, product_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS re_transactions_contact_idx ON re_transactions (tenant_id, contact_id);
CREATE INDEX IF NOT EXISTS re_transactions_project_idx ON re_transactions (tenant_id, project_id, status);
CREATE INDEX IF NOT EXISTS re_transactions_owner_idx ON re_transactions (tenant_id, owner_id);

-- Lịch sử giao dịch: chuyển mốc, cho qua giấy tờ, thu, hoàn, đổi căn, chuyển nhượng, đề nghị huỷ, huỷ
CREATE TABLE IF NOT EXISTS re_txn_events (
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  txn_id      uuid NOT NULL,
  kind        text NOT NULL,
  from_value  text,
  to_value    text,
  note        text,
  data        jsonb NOT NULL DEFAULT '{}',
  actor_type  text NOT NULL DEFAULT 'user',
  actor_id    text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS re_txn_events_txn_idx ON re_txn_events (tenant_id, txn_id, created_at);

-- Giấy tờ theo mốc: mỗi dòng là một tệp (attachments) nộp cho một mục giấy tờ của một mốc
CREATE TABLE IF NOT EXISTS re_txn_documents (
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  txn_id         uuid NOT NULL,
  milestone      text NOT NULL,
  doc_key        text NOT NULL,
  attachment_id  uuid NOT NULL,
  note           text,
  uploaded_by    uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS re_txn_documents_txn_idx ON re_txn_documents (tenant_id, txn_id);

-- Tiền của giao dịch: thu (booking, cọc, đợt), hoàn, giữ lại khi mất cọc. BĐS 5 gắn thêm đợt thanh toán.
CREATE TABLE IF NOT EXISTS re_txn_payments (
  tenant_id    uuid NOT NULL REFERENCES tenants(id),
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  txn_id       uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('payment', 'refund', 'forfeit')),
  purpose      text NOT NULL DEFAULT 'other' CHECK (purpose IN ('booking', 'deposit', 'installment', 'transfer_fee', 'other')),
  amount_vnd   bigint NOT NULL CHECK (amount_vnd > 0),
  method       text NOT NULL DEFAULT 'transfer',
  paid_at      date NOT NULL,
  reference    text,
  note         text,
  recorded_by  uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS re_txn_payments_txn_idx ON re_txn_payments (tenant_id, txn_id);

-- Ráp căn: hàng chờ khi nhiều sale cùng muốn một căn. Căn được trả thì người đầu hàng có X giờ để xác nhận.
CREATE TABLE IF NOT EXISTS re_unit_queue (
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  product_id        uuid NOT NULL,
  contact_id        uuid NOT NULL,
  requested_by      uuid,
  position          int NOT NULL DEFAULT 0,
  status            text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'offered', 'claimed', 'cancelled', 'expired')),
  offered_at        timestamptz,
  offer_expires_at  timestamptz,
  note              text,
  end_reason        text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  ended_at          timestamptz,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS re_unit_queue_product_idx ON re_unit_queue (tenant_id, product_id, status, position);
CREATE INDEX IF NOT EXISTS re_unit_queue_offer_idx ON re_unit_queue (offer_expires_at) WHERE status = 'offered';
-- Một khách chỉ xếp hàng một lần cho một căn
CREATE UNIQUE INDEX IF NOT EXISTS re_unit_queue_contact_uq ON re_unit_queue (tenant_id, product_id, contact_id) WHERE status IN ('waiting', 'offered');

-- Hợp đồng mẫu: chủ sàn tải mẫu Word (.docx) có biến {{...}}; hệ thống điền dữ liệu giao dịch
CREATE TABLE IF NOT EXISTS re_contract_templates (
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  name           text NOT NULL,
  project_id     uuid,
  milestone      text,
  attachment_id  uuid NOT NULL,
  variables      jsonb NOT NULL DEFAULT '[]',
  active         boolean NOT NULL DEFAULT true,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

-- Giữ chỗ chuyển thành giao dịch
ALTER TABLE unit_holds ADD COLUMN IF NOT EXISTS txn_id uuid;

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['re_transactions', 're_txn_events', 're_txn_documents', 're_txn_payments', 're_unit_queue', 're_contract_templates'] LOOP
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

-- Giao dịch căn có trường tùy chỉnh và tệp đính kèm (giấy tờ theo mốc, hợp đồng mẫu)
ALTER TABLE custom_field_defs DROP CONSTRAINT IF EXISTS custom_field_defs_entity_check;
ALTER TABLE custom_field_defs ADD CONSTRAINT custom_field_defs_entity_check
  CHECK (entity IN ('contact', 'company', 'lead', 'deal', 'order', 'product', 'ticket', 'appointment', 'task', 'project', 'transaction'));
ALTER TABLE attachments DROP CONSTRAINT IF EXISTS attachments_entity_check;
ALTER TABLE attachments ADD CONSTRAINT attachments_entity_check
  CHECK (entity IN ('contact', 'company', 'lead', 'deal', 'order', 'task', 'conversation', 'product', 'ticket', 'appointment', 'project', 'transaction', 'contract_template'));

-- Quyền mới "unit:approve" (duyệt giao dịch căn: huỷ cọc, cho qua giấy tờ thiếu, chuyển nhượng, sắp hàng chờ ráp căn).
-- Vai trò tùy chỉnh đang quản lý dự án (product:manage) thì được cấp sẵn; Chủ và Quản lý có theo vai trò hệ thống.
UPDATE roles SET permissions = array_append(permissions, 'unit:approve'), updated_at = now()
WHERE 'product:manage' = ANY (permissions) AND NOT ('unit:approve' = ANY (permissions));

-- Việc nhắc gắn giao dịch căn (hoàn booking quá hạn, duyệt huỷ cọc)
ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_ref_type_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_ref_type_check CHECK (ref_type IS NULL OR ref_type IN ('order', 'quote', 'lead', 'deal', 'unit_hold', 'conversation', 're_transaction'));
