-- Vai Nhân viên bán hàng mặc định chỉ thấy khách mình phụ trách (chốt sau dùng thử MVP).
-- Vai sale chưa sửa thì đổi theo mặc định mới (mã nguồn). Dòng vai sale do gói ngành tự ghi (phòng khám: thêm quyền
-- xem trường nhạy cảm) cũng đổi; cửa hàng đã tự sửa vai sale (có nhật ký role.create/role.update) thì giữ nguyên.
UPDATE roles r SET data_scope = 'own', updated_at = now()
WHERE r.key = 'sales' AND r.data_scope = 'all'
  AND NOT EXISTS (
    SELECT 1 FROM audit_logs a
    WHERE a.tenant_id = r.tenant_id AND a.entity = 'roles' AND a.action IN ('role.create', 'role.update') AND a.after->>'key' = 'sales'
  );
