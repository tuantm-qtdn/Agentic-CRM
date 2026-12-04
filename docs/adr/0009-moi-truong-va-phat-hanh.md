# ADR 0009: Môi trường dev/staging/production và quy trình phát hành (K5)

## Quyết định
- Bốn môi trường `dev`, `demo`, `staging`, `production`; server tự kiểm cấu hình theo môi trường khi khởi động và dừng nếu sai (không âm thầm chạy với đăng nhập dev ở production).
- Phát hành theo tag SemVer `vX.Y.Z` trên `main`; image dựng một lần, dùng cho cả staging và production (khác tag/cấu hình). Web cấu hình lúc chạy (`/runtime-config.js`), không build lại theo môi trường.
- Production cần người duyệt trong GitHub Environment; triển khai bằng nhánh `production` (Render) hoặc Helm với tag image.
- Tệp đính kèm production ở S3 (`FILE_STORE=s3`); đọc tệp cũ theo kho đã ghi nên đổi kho không mất tệp.
- Migration: chỉ thêm, mở rộng rồi thu gọn; CI chặn sửa/xóa file migration.

## Chưa làm (cần quyết định/chi phí)
- Tạo dịch vụ staging/production thật trên Render hay K8s: đang dùng bản demo trên Render làm staging.
- Prometheus/Grafana và cảnh báo (đề xuất ở ADR 0008).
- Kho S3 chưa chạy thử với MinIO/Supabase Storage thật (môi trường này không tải được MinIO).

Chi tiết thao tác: `docs/RELEASE.md`.
