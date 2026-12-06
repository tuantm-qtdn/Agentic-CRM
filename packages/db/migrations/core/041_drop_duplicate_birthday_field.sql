-- Dùng thử vòng 1 (P1): gói ngành bán lẻ, spa từng tạo trường tùy chỉnh "Ngày sinh" (ngay_sinh)
-- trùng với trường có sẵn contacts.birthday, nên form thêm khách có hai ô ngày sinh.
-- Chuyển giá trị sang birthday (nếu birthday còn trống), bỏ khóa khỏi custom, xóa định nghĩa trường trùng.
-- Phòng khám giữ nguyên: trường này bắt buộc nhập, trường có sẵn chưa đặt bắt buộc được.
UPDATE contacts c
SET birthday = (c.custom->>'ngay_sinh')::date
FROM tenants t
WHERE t.id = c.tenant_id AND t.industry IS DISTINCT FROM 'clinic'
  AND c.custom ? 'ngay_sinh' AND c.birthday IS NULL AND c.custom->>'ngay_sinh' ~ '^\d{4}-\d{2}-\d{2}$';

UPDATE contacts c SET custom = c.custom - 'ngay_sinh'
FROM tenants t
WHERE t.id = c.tenant_id AND t.industry IS DISTINCT FROM 'clinic' AND c.custom ? 'ngay_sinh';

DELETE FROM custom_field_defs d
USING tenants t
WHERE t.id = d.tenant_id AND t.industry IS DISTINCT FROM 'clinic' AND d.entity = 'contact' AND d.key = 'ngay_sinh' AND d.type = 'date';
