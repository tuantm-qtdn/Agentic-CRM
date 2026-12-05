-- M4 bước 1: tài khoản kênh gắn chi nhánh, token mã hóa, loại tin, trạng thái gửi, chống trùng tin đến.

-- Kênh chat mở rộng (Instagram, WhatsApp, Telegram làm ở bước sau nhưng mở sẵn ràng buộc)
ALTER TABLE channel_accounts DROP CONSTRAINT IF EXISTS channel_accounts_channel_check;
DO $$ BEGIN
  ALTER TABLE channel_accounts ADD CONSTRAINT channel_accounts_channel_chk
    CHECK (channel IN ('zalo','messenger','webchat','instagram','whatsapp','telegram','sms','email','voice'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE channel_accounts ADD COLUMN IF NOT EXISTS branch_id uuid;
ALTER TABLE channel_accounts ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'connected';
DO $$ BEGIN
  ALTER TABLE channel_accounts ADD CONSTRAINT channel_accounts_status_chk CHECK (status IN ('connected','error','disconnected'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- Cấu hình theo kênh: cửa sổ gửi, câu chào, bật AI, giao diện webchat...
ALTER TABLE channel_accounts ADD COLUMN IF NOT EXISTS settings jsonb NOT NULL DEFAULT '{}'::jsonb;
-- Token truy cập của OA/Fanpage: mã hóa AES-GCM như secret tích hợp, không trả qua API
ALTER TABLE channel_accounts ADD COLUMN IF NOT EXISTS secret_enc text;
ALTER TABLE channel_accounts ADD COLUMN IF NOT EXISTS token_expires_at timestamptz;
ALTER TABLE channel_accounts ADD COLUMN IF NOT EXISTS last_error text;
ALTER TABLE channel_accounts ADD COLUMN IF NOT EXISTS avatar_url text;
ALTER TABLE channel_accounts ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE channel_accounts ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE conversations ADD COLUMN IF NOT EXISTS branch_id uuid;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS last_inbound_at timestamptz;
CREATE INDEX IF NOT EXISTS conversations_account_idx ON conversations (tenant_id, channel_account_id, contact_id) WHERE status <> 'closed';

-- Loại tin, tệp đính kèm, lỗi gửi, đã gửi/đã xem
ALTER TABLE messages ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'text';
DO $$ BEGIN
  ALTER TABLE messages ADD CONSTRAINT messages_kind_chk CHECK (kind IN ('text','image','file','sticker','location','video','audio','note','system'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachments jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS error text;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS sent_at timestamptz;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS seen_at timestamptz;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to_id uuid;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS attempts int NOT NULL DEFAULT 0;
-- Dữ liệu cũ có thể đã ghi trùng tin đến: giữ bản đầu, bản sau bỏ mã tin của kênh (không xóa tin)
UPDATE messages m SET external_id = NULL
FROM (
  SELECT tenant_id, id, row_number() OVER (PARTITION BY tenant_id, external_id ORDER BY created_at, id) AS rn
  FROM messages WHERE direction = 'in' AND external_id IS NOT NULL
) d
WHERE m.tenant_id = d.tenant_id AND m.id = d.id AND d.rn > 1;
-- I06: tin đến trùng (kênh gửi lại webhook) bị bỏ qua theo mã tin của kênh
CREATE UNIQUE INDEX IF NOT EXISTS messages_inbound_external_uq ON messages (tenant_id, external_id) WHERE direction = 'in' AND external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS messages_external_idx ON messages (tenant_id, external_id) WHERE external_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON channel_accounts TO crm_app;

-- Tệp nhân viên gửi cho khách trong hội thoại (ảnh, báo giá PDF)
ALTER TABLE attachments DROP CONSTRAINT IF EXISTS attachments_entity_check;
ALTER TABLE attachments ADD CONSTRAINT attachments_entity_check
  CHECK (entity IN ('contact', 'company', 'lead', 'deal', 'order', 'task', 'conversation'));
