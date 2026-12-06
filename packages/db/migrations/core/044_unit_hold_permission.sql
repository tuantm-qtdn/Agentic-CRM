-- L7 (sau thử BĐS 2): quyền riêng cho giữ chỗ căn, để cộng tác viên giữ chỗ được mà không cần quyền tạo đơn.
-- Vai trò đang có quyền tạo, sửa đơn thì giữ nguyên khả năng giữ chỗ như trước.
UPDATE roles SET permissions = array_append(permissions, 'unit:hold'), updated_at = now()
WHERE 'order:write' = ANY (permissions) AND NOT ('unit:hold' = ANY (permissions));
