# Dùng Zalo App chung cho Agentic CRM

## Bật một lần theo môi trường

1. Dùng một Zalo App riêng cho môi trường thử. Trong Zalo Developers, xác thực tên miền API, khai báo callback HTTPS /api/v1/channels/oauth/zalo-oa-shared/callback và webhook HTTPS /webhooks/zalo-oa trên cùng tên miền API.
2. Bật nhóm quyền đọc thông tin OA, gửi tin tư vấn và nhận sự kiện tin nhắn. GET /webhooks/zalo-oa dùng để kiểm tra URL. POST của Zalo phải có chữ ký hợp lệ; CRM chỉ xử lý các sự kiện hội thoại đang hỗ trợ.
3. Đặt ZALO_PLATFORM_APP_ID, ZALO_PLATFORM_APP_SECRET, ZALO_PLATFORM_WEBHOOK_SECRET (OA Secret Key trong trang Webhook) cùng INTEGRATION_SECRET_KEY trên dịch vụ API, ingest và worker. Dùng bộ khóa ổn định theo môi trường. Khi đổi App ID, quản trị viên OA cần cấp quyền lại cho App mới.
4. Triển khai migration trước khi mở cho khách. Trong CRM, nút **Kết nối Zalo OA** sáng khi đủ cấu hình. Chỉ dùng OA hoặc nội dung thử trên bản demo công khai.

## Dùng kênh

Quản trị viên mở **Tích hợp → Kết nối Zalo OA**, chọn OA trong màn hình Zalo và cấp quyền. Kiểm thử bằng một tài khoản khác gửi tin văn bản vào OA, sau đó trả lời từ Hộp thư hợp nhất. Kênh dùng App VNPT mới tạo mặc định tắt AI tự trả lời. Nhật ký webhook hiển thị các sự kiện đã xử lý theo tenant.

## Dự phòng bằng App riêng

Trong trang Tích hợp, nhập App ID, App Secret và OA Secret Key của ứng dụng riêng ở mục **Zalo OA (App riêng)**. App riêng dùng callback /api/v1/channels/oauth/zalo-oa/callback và webhook /webhooks/messaging/zalo-oa/{tenantId}. Sau đó chọn **Kết nối Zalo bằng App riêng** và cấp quyền trên Zalo.

Khi cùng tenant cấp quyền lại cho cùng OA qua App khác, CRM cập nhật tài khoản kênh hiện có và giữ lịch sử. CRM giữ App đang hoạt động cho đến khi callback mới thành công. Ngắt kết nối giải phóng tuyến webhook dùng chung và xóa token đang lưu. Số lượng App được ủy quyền của OA vẫn theo gói Zalo. Quản trị viên OA có thể thu hồi quyền cũ trực tiếp trên OA Manager nếu cần giải phóng suất kết nối.

Xem [dạng sự kiện tin đến chính thức](https://stc-developers.zdn.vn/docs/v2/official-account/webhook/tin-nhan/su-kien-nguoi-dung-gui-tin-nhan) và [tài liệu ủy quyền](https://stc-developers.zdn.vn/docs/v2/official-account/bat-dau/xac-thuc-va-uy-quyen-cho-ung-dung-new).
