# Kết nối nhà cung cấp

Đặt `PUBLIC_BASE_URL`, `WEB_BASE_URL` và `INTEGRATION_SECRET_KEY` trên máy chủ. API lưu khóa theo tenant dưới dạng mã hóa. Vào **Tích hợp**, cấu hình và bật adapter của nhà cung cấp, sau đó kết nối tài khoản kênh hoặc shop nếu adapter dùng OAuth.

Ở production, các chức năng gửi tin, tạo thanh toán, gọi ra và phát hành hóa đơn yêu cầu kết nối thật. Dev và demo tự dùng giả lập nếu chưa có adapter phù hợp. Staging yêu cầu bật rõ adapter muốn thử. Nếu nhiều cổng thanh toán cùng bật, CRM ưu tiên Tingee → VietQR → VNPAY.

| Kết nối | Cấu hình và kiểm thử |
| --- | --- |
| Zalo OA, Facebook Messenger, Instagram | Cấu hình app, liên kết OA hoặc trang từ phần Tài khoản kênh. Dùng callback hiển thị khi kết nối. Gửi một tin từ tài khoản thử, kiểm tra nhận tại inbox và trả lời qua đúng OA/trang. |
| WhatsApp, Telegram | Nhập thông tin tài khoản doanh nghiệp Meta hoặc token bot Telegram, đăng ký webhook và thử hai chiều trên tài khoản thử. |
| Webchat | Tạo widget trong phần Tài khoản kênh, nhúng vào website cửa hàng và thử gửi, nhận. |
| Shopee, TikTok Shop | Dùng app đối tác và ủy quyền shop. Thử đồng bộ sản phẩm, tạo đơn sandbox và kiểm tra việc đổi trạng thái từ webhook. |
| VNPAY | Nhập URL thanh toán HTTPS, TmnCode, HashSecret và Return URL HTTPS cho trang khách quay lại. Đăng ký IPN `GET /webhooks/payment/vnpay/{tenantId}`. Thử thanh toán sandbox, số tiền sai và IPN gửi lại. CRM đối chiếu mã yêu cầu thanh toán, số tiền và mã giao dịch. Xem [tài liệu VNPAY](https://sandbox.vnpayment.vn/apis/docs/thanh-toan-pay/pay.html). |
| VietQR, Tingee | Chọn VietQR để sinh QR theo tài khoản nhận. Muốn tự đối soát, cấu hình nguồn webhook tương thích hoặc chọn Tingee UAT với VA đã được cấp. Kiểm tra giao dịch khớp và giao dịch cần xử lý tay. |
| VNPT Invoice | Nhập URL SOAP, tài khoản dịch vụ, mẫu và ký hiệu test. Thử phát hành trên môi trường kiểm thử và đối chiếu số hóa đơn trên hệ thống nhà cung cấp. |
| SMS Brandname | Adapter HTTP gửi JSON `{to,text,brandname,templateId,unicode}` với Bearer API key và nhận `messageId` hoặc `id`. Callback dùng `x-webhook-token`, cập nhật trạng thái theo mã tin. Nhà cung cấp có hợp đồng API khác cần adapter riêng hoặc gateway chuyển đổi. |
| Tổng đài | Adapter SIP/webhook gọi API HTTP click-to-call với `{extension,to}`, nhận `callId`. Callback dùng `x-webhook-token`, gửi sự kiện theo `VoiceEvent`. Tổng đài có hợp đồng API khác cần adapter riêng hoặc gateway chuyển đổi. |
| SMTP | Nhập máy chủ, cổng, địa chỉ gửi và thông tin xác thực. Nút **Kiểm tra** xác minh kết nối SMTP. Thử gửi đến hộp thư test để xác minh địa chỉ gửi và chuyển phát. Open/click/bounce từ dịch vụ gửi email cần adapter webhook của dịch vụ tương ứng. |

URL webhook POST theo mẫu `/webhooks/{kind}/{adapter}/{tenantId}`. Xem **Nhật ký webhook** trong trang Tích hợp để xác nhận kết quả. Adapter chưa có kiểm tra tự động sẽ ở trạng thái **Chờ xác nhận** cho đến khi có bằng chứng qua webhook.

Mỗi đối tác cần dùng thông tin sandbox hoặc UAT do họ cấp. Chỉ lưu thông tin truy cập qua cấu hình máy chủ hoặc trang Tích hợp.
