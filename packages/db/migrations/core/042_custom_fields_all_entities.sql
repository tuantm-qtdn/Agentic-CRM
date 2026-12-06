-- BĐS 1 (phần A của đặc tả trường tùy chỉnh đa ngành): trường tùy chỉnh cho mọi đối tượng, mọi ngành.
-- 1) Lead, cơ hội, đơn, sản phẩm, ticket, lịch hẹn, công việc có cột custom (trước đây chỉ khách và công ty có).
-- 2) Thêm đối tượng: product, ticket, appointment, task. Thêm kiểu: đoạn văn, số tiền, phần trăm, SĐT, email, link,
--    người dùng, tệp, liên kết bản ghi, công thức.
-- 3) Thuộc tính trường: nhóm, gợi ý, mặc định, nhỏ nhất/lớn nhất/độ dài, bắt buộc theo giai đoạn, vai trò xem/sửa,
--    ẩn (giữ dữ liệu), đối tượng liên kết, công thức, nguồn (gói ngành hay cửa hàng tự thêm).

ALTER TABLE leads        ADD COLUMN IF NOT EXISTS custom jsonb NOT NULL DEFAULT '{}';
ALTER TABLE deals        ADD COLUMN IF NOT EXISTS custom jsonb NOT NULL DEFAULT '{}';
ALTER TABLE orders       ADD COLUMN IF NOT EXISTS custom jsonb NOT NULL DEFAULT '{}';
ALTER TABLE products     ADD COLUMN IF NOT EXISTS custom jsonb NOT NULL DEFAULT '{}';
ALTER TABLE tickets      ADD COLUMN IF NOT EXISTS custom jsonb NOT NULL DEFAULT '{}';
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS custom jsonb NOT NULL DEFAULT '{}';
ALTER TABLE tasks        ADD COLUMN IF NOT EXISTS custom jsonb NOT NULL DEFAULT '{}';

-- Lọc theo trường tùy chỉnh (custom @> / ? / ?|): chỉ mục GIN trên các bảng hay lọc
CREATE INDEX IF NOT EXISTS contacts_custom_gin ON contacts USING gin (custom jsonb_path_ops);
CREATE INDEX IF NOT EXISTS leads_custom_gin    ON leads    USING gin (custom jsonb_path_ops);
CREATE INDEX IF NOT EXISTS deals_custom_gin    ON deals    USING gin (custom jsonb_path_ops);
CREATE INDEX IF NOT EXISTS products_custom_gin ON products USING gin (custom jsonb_path_ops);

ALTER TABLE custom_field_defs DROP CONSTRAINT IF EXISTS custom_field_defs_entity_check;
ALTER TABLE custom_field_defs ADD CONSTRAINT custom_field_defs_entity_check
  CHECK (entity IN ('contact', 'company', 'lead', 'deal', 'order', 'product', 'ticket', 'appointment', 'task'));

ALTER TABLE custom_field_defs DROP CONSTRAINT IF EXISTS custom_field_defs_type_check;
ALTER TABLE custom_field_defs ADD CONSTRAINT custom_field_defs_type_check
  CHECK (type IN ('text', 'textarea', 'number', 'money', 'percent', 'date', 'select', 'multiselect', 'boolean',
                  'phone', 'email', 'url', 'user', 'file', 'ref', 'formula'));

ALTER TABLE custom_field_defs ADD COLUMN IF NOT EXISTS group_name    text;
ALTER TABLE custom_field_defs ADD COLUMN IF NOT EXISTS help_text     text;
ALTER TABLE custom_field_defs ADD COLUMN IF NOT EXISTS default_value jsonb;
ALTER TABLE custom_field_defs ADD COLUMN IF NOT EXISTS min_value     numeric;
ALTER TABLE custom_field_defs ADD COLUMN IF NOT EXISTS max_value     numeric;
ALTER TABLE custom_field_defs ADD COLUMN IF NOT EXISTS max_length    int CHECK (max_length IS NULL OR max_length BETWEEN 1 AND 10000);
-- Bắt buộc từ giai đoạn: mã trạng thái (lead, đơn, ticket, công việc, lịch hẹn) hoặc id giai đoạn pipeline (cơ hội)
ALTER TABLE custom_field_defs ADD COLUMN IF NOT EXISTS required_at   jsonb NOT NULL DEFAULT '[]';
-- Rỗng = mọi vai trò có quyền trên bản ghi
ALTER TABLE custom_field_defs ADD COLUMN IF NOT EXISTS view_roles    text[] NOT NULL DEFAULT '{}';
ALTER TABLE custom_field_defs ADD COLUMN IF NOT EXISTS edit_roles    text[] NOT NULL DEFAULT '{}';
ALTER TABLE custom_field_defs ADD COLUMN IF NOT EXISTS hidden        boolean NOT NULL DEFAULT false;
ALTER TABLE custom_field_defs ADD COLUMN IF NOT EXISTS ref_entity    text CHECK (ref_entity IS NULL OR ref_entity IN ('contact', 'company', 'lead', 'deal', 'order', 'product', 'ticket'));
ALTER TABLE custom_field_defs ADD COLUMN IF NOT EXISTS formula       text;
ALTER TABLE custom_field_defs ADD COLUMN IF NOT EXISTS source        text NOT NULL DEFAULT 'tenant' CHECK (source IN ('tenant', 'pack'));

-- Tệp đính kèm cho đối tượng mới có trường kiểu tệp
ALTER TABLE attachments DROP CONSTRAINT IF EXISTS attachments_entity_check;
ALTER TABLE attachments ADD CONSTRAINT attachments_entity_check
  CHECK (entity IN ('contact', 'company', 'lead', 'deal', 'order', 'task', 'conversation', 'product', 'ticket', 'appointment'));

-- A6: dữ liệu mẫu bất động sản trước đây ghi nhu cầu vào ô chữ của lead ("Ngân sách (tỷ đồng): 4; Khu vực quan tâm: ...").
-- Chỉ chuyển lead MẪU (sample_records) sang đúng trường; lead thật do người gõ thì giữ nguyên.
DO $$
DECLARE r record; part text; lbl text; val text; f record; out jsonb; rest text[]; arr jsonb;
BEGIN
  FOR r IN
    SELECT l.tenant_id, l.id, l.need FROM leads l
    JOIN sample_records s ON s.tenant_id = l.tenant_id AND s.table_name = 'leads' AND s.record_id = l.id
    WHERE l.need IS NOT NULL AND l.need LIKE '%: %'
  LOOP
    out := '{}'::jsonb; rest := ARRAY[]::text[];
    FOREACH part IN ARRAY regexp_split_to_array(r.need, '(\. |; )') LOOP
      lbl := btrim(split_part(part, ': ', 1)); val := btrim(substr(part, length(split_part(part, ': ', 1)) + 3));
      SELECT d.key, d.type, d.options INTO f FROM custom_field_defs d WHERE d.tenant_id = r.tenant_id AND d.entity = 'lead' AND d.label = lbl;
      IF f.key IS NULL OR position(': ' in part) = 0 THEN rest := rest || part; CONTINUE; END IF;
      IF f.type = 'number' AND val ~ '^-?\d+([.,]\d+)?$' THEN out := out || jsonb_build_object(f.key, replace(val, ',', '.')::numeric);
      ELSIF f.type = 'boolean' THEN out := out || jsonb_build_object(f.key, val IN ('có', 'true'));
      ELSIF f.type = 'multiselect' THEN
        SELECT coalesce(jsonb_agg(btrim(x)), '[]'::jsonb) INTO arr FROM unnest(string_to_array(val, ',')) x WHERE f.options ? btrim(x);
        out := out || jsonb_build_object(f.key, arr);
      ELSIF f.type = 'select' AND f.options ? val THEN out := out || jsonb_build_object(f.key, val);
      ELSIF f.type = 'text' THEN out := out || jsonb_build_object(f.key, val);
      ELSE rest := rest || part;
      END IF;
    END LOOP;
    IF out <> '{}'::jsonb THEN
      UPDATE leads SET custom = custom || out, need = nullif(array_to_string(rest, '. '), '') WHERE tenant_id = r.tenant_id AND id = r.id;
    END IF;
  END LOOP;
END $$;
