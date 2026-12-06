-- Sửa sau dùng thử MVP: đơn sàn không cập nhật được trạng thái (thiếu hàng, ...) phải hiện ra để xử lý.
-- sync_error: lý do lần cập nhật gần nhất thất bại; NULL khi đã đồng bộ được.
ALTER TABLE marketplace_orders ADD COLUMN IF NOT EXISTS sync_error text;
ALTER TABLE marketplace_orders ADD COLUMN IF NOT EXISTS sync_failed_at timestamptz;
CREATE INDEX IF NOT EXISTS marketplace_orders_sync_error_idx ON marketplace_orders (tenant_id, shop_id) WHERE sync_error IS NOT NULL;
