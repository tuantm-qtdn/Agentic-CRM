-- Số lượng số lẻ (anh Tuấn chốt 05/12): đơn, báo giá, cơ hội nhận số lẻ tới 3 chữ số thập phân (vd 3,2 mét dài tủ bếp).
-- Số chữ số cho từng đơn vị tính là cấu hình của cửa hàng (commerce_settings.quantityDecimals, mặc định 0); code kiểm theo cấu hình.
-- Dùng double precision để driver trả về số (không phải chuỗi); ràng buộc giữ tối đa 3 chữ số thập phân.
ALTER TABLE order_items ALTER COLUMN quantity TYPE double precision;
ALTER TABLE quote_items ALTER COLUMN quantity TYPE double precision;
ALTER TABLE deal_items ALTER COLUMN quantity TYPE double precision;
ALTER TABLE order_items DROP CONSTRAINT IF EXISTS order_items_quantity_scale_check;
ALTER TABLE order_items ADD CONSTRAINT order_items_quantity_scale_check CHECK (quantity = round(quantity::numeric, 3)::double precision);
ALTER TABLE quote_items DROP CONSTRAINT IF EXISTS quote_items_quantity_scale_check;
ALTER TABLE quote_items ADD CONSTRAINT quote_items_quantity_scale_check CHECK (quantity = round(quantity::numeric, 3)::double precision);
ALTER TABLE deal_items DROP CONSTRAINT IF EXISTS deal_items_quantity_scale_check;
ALTER TABLE deal_items ADD CONSTRAINT deal_items_quantity_scale_check CHECK (quantity = round(quantity::numeric, 3)::double precision);
