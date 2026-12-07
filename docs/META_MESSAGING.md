# Kết nối kênh Meta với Agentic CRM

CRM dùng Meta App do cửa hàng quản lý. Cùng một cửa hàng có thể dùng một App cho cả ba kênh. Callback chứa mã cửa hàng, vì vậy mỗi App triển khai theo một cửa hàng khi dùng chung các đối tượng webhook.

## Chuẩn bị

- Backend và giao diện phải có URL HTTPS công khai. Đặt `PUBLIC_BASE_URL` và `WEB_BASE_URL` trên backend. Render cung cấp URL backend qua `RENDER_EXTERNAL_URL` khi `PUBLIC_BASE_URL` chưa được đặt. Dùng `INTEGRATION_SECRET_KEY` hiện có để giữ khả năng giải mã token đã lưu. Môi trường mới cần khóa ổn định gồm 32 byte mã hóa base64.
- Trong **Tích hợp**, mở **Cấu hình** của từng kênh để lưu thông tin Meta App. Tự tạo Webhook Verify Token và nhập cùng giá trị trong CRM và Meta App Dashboard. Với các kênh dùng chung App, dùng cùng App Secret, Verify Token và phiên bản Graph API.
- Sao chép **Địa chỉ webhook** từ CRM. Đăng ký callback cho các đối tượng dưới đây rồi bật trường tương ứng. Với Messenger và Instagram, thêm đúng Redirect URI mà CRM hiển thị vào **Valid OAuth Redirect URIs** của Facebook Login.
- Để kiểm thử app ở chế độ development, dùng tài khoản có role trên app và tài sản được cấp quyền. Để dùng với người ngoài nhóm thử nghiệm, hoàn tất các yêu cầu về Live, quyền truy cập và App Review mà Meta hiển thị cho từng sản phẩm.

| Kênh | Đối tượng và trường webhook | Kết nối trong CRM |
| --- | --- | --- |
| Messenger | Page, `messages`, `message_reads` | Bấm **Kết nối Fanpage Facebook** rồi cấp quyền Page qua Facebook Login. Quyền gồm `pages_show_list`, `pages_messaging`, `pages_manage_metadata`, `pages_read_engagement`. |
| Instagram Direct | Instagram, `messages`, `messaging_seen` | Liên kết tài khoản Instagram chuyên nghiệp với Page, bật quyền truy cập tin nhắn trong Instagram, rồi bấm **Kết nối Instagram**. Luồng dùng Facebook Login với `instagram_basic`, `instagram_manage_messages` và các quyền của Page. |
| WhatsApp Business | WhatsApp Business Account, `messages` | Nhập WABA ID, Phone number ID và System User access token từ cùng Meta App. Token cần `whatsapp_business_management`, `whatsapp_business_messaging` và quyền trên WABA. Bấm **Kết nối WhatsApp** để xác minh số và cài callback riêng của WABA về URL CRM. |

## Kiểm thử trên tài khoản thật

1. Nhắn từ tài khoản thử nghiệm vào Page, Instagram Direct và số WhatsApp Business đã kết nối.
2. Kiểm tra hội thoại trong Hộp thư và kiểm tra webhook trong **Tích hợp → Nhật ký webhook**. Gửi lại cùng webhook thì CRM bỏ qua tin đã ghi.
3. Trả lời trong Hộp thư, kiểm tra tin đến thiết bị của khách và mở tin để kiểm tra trạng thái đã xem.
4. Kiểm tra ngắt kết nối trên tài khoản thử nghiệm. CRM dừng nhận và gửi qua tài khoản đó, đồng thời giữ lịch sử.
5. WhatsApp trả lời tự do trong 24 giờ từ tin cuối của khách. Gửi mẫu đã duyệt ngoài cửa sổ là một luồng riêng. Messenger và Instagram có cửa sổ chuẩn 24 giờ. Để nhân viên hỗ trợ tối đa 7 ngày, Meta App cần quyền HUMAN_AGENT.

- [Meta Webhooks](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/)
- [Messenger Platform](https://developers.facebook.com/docs/messenger-platform/send-messages/)
- [Instagram Webhooks với Facebook Login](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/webhooks-for-instagram/)
- [WhatsApp Business Platform](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview)
- [WhatsApp WABA callback override](https://www.postman.com/meta/whatsapp-business-platform/request/l6a09ow/override-callback-url)
