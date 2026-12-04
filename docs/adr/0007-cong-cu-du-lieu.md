# ADR 0007: Công cụ dữ liệu dùng chung (K3)

## Quyết định

### Nhật ký thao tác
- Mọi thay đổi quan trọng gọi `audit(tx, tenantId, actor, action, entity, entityId, before, after)` trong cùng transaction. Dùng `auditable(row)` để bỏ cột kỹ thuật.
- Hành động đặt tên `<đối tượng>.<động từ>` (ví dụ `contact.update`, `attachment.add`).
- Xem tại Quản trị › Nhật ký thao tác (quyền `audit:read`) và tab "Lịch sử thay đổi" trên hồ sơ. Nhật ký chỉ ghi thêm, không có API sửa/xóa.

### Trường tùy biến
- Định nghĩa ở `custom_field_defs` (khách, lead, cơ hội, đơn); giá trị nằm ở cột jsonb `custom` của bản ghi.
- Kiểu: chữ, số, ngày (lưu `yyyy-mm-dd`), chọn một, chọn nhiều, Có/Không. Không đổi kiểu sau khi tạo.
- Server luôn kiểm qua `resolveCustom`: khóa chưa khai báo bị từ chối, giá trị sai kiểu báo lỗi tiếng Việt. Trường bắt buộc chỉ chặn khi nhân viên tạo mới, không chặn hồ sơ do kênh tự tạo.
- Web: `useCustomFields`, `CustomFieldInputs`, `customColumns` (cột ẩn/hiện được trong bảng).

### Nhập/xuất Excel
- Xuất theo đúng bộ lọc đang xem, trong phạm vi dữ liệu của người xuất, tối đa 50.000 dòng (quyền `contact:export`).
- Nhập 2 bước: kiểm tra (`dryRun`, không ghi) rồi xác nhận ghi (quyền `contact:import`). Khách trùng SĐT (không có SĐT thì email) được cập nhật, không tạo trùng. Dòng lỗi bị bỏ qua và nêu lý do. Tối đa 5.000 dòng/lần.
- Tệp mẫu sinh theo trường tùy biến hiện có, có trang hướng dẫn; không có dòng ví dụ ở trang dữ liệu để tránh sửa nhầm khách thật.

### Tệp đính kèm
- Bảng `attachments` dùng chung cho khách, lead, cơ hội, đơn, công việc; quyền đọc/ghi theo quyền trên đối tượng cha và phạm vi dữ liệu.
- Chỉ nhận loại tệp văn phòng/ảnh/PDF/zip, tối đa `ATTACHMENT_MAX_MB` (mặc định 10 MB). Tải về luôn kèm `nosniff` và mặc định `attachment`.
- Kho tệp qua giao diện `FileStore`. Hiện dùng `dbFileStore` (lưu trong Postgres, hợp cho demo). Kho S3 (MinIO / Supabase Storage) làm ở K5 khi tách môi trường.
- Xóa là xóa mềm, có nhật ký.

## Quyền mới
`contact:import`, `audit:read`, `settings:manage`. Vai trò hệ thống Chủ cửa hàng và Quản lý có sẵn; vai trò tùy chỉnh cần bật trong Vai trò & quyền.
