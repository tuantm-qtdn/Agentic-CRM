-- M5/M6 AI (A3): việc nhắc do agent tạo gắn với đơn hoặc báo giá, để không tạo trùng khi quét lại.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS kind text;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS ref_type text CHECK (ref_type IS NULL OR ref_type IN ('order','quote','lead','deal'));
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS ref_id uuid;
-- Mỗi loại nhắc chỉ một việc cho một đơn/báo giá (NULL không tính trùng nên việc thường không bị ảnh hưởng)
CREATE UNIQUE INDEX IF NOT EXISTS tasks_kind_ref_uq ON tasks (tenant_id, kind, ref_id);
CREATE INDEX IF NOT EXISTS tasks_ref_idx ON tasks (tenant_id, ref_type, ref_id);
