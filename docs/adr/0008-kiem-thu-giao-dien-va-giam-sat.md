# ADR 0008: Test giao diện tự động và giám sát (K4)

## Test giao diện (Playwright)
- Gói `apps/e2e`. Playwright tự bật server API (bản build) và web (Vite) trên cổng 4100/4101, migrate + seed dữ liệu demo vào DB test.
- Chạy local: `pnpm build && TEST_DATABASE_URL=postgresql://... pnpm e2e`. Xem báo cáo: `pnpm --filter @crm/e2e e2e:report`.
- CI: job `e2e` riêng (Postgres 17, Chromium). Lỗi thì tải `playwright-report` trong mục Artifacts của lần chạy (có ảnh chụp và trace).
- Mỗi test tự kiểm không có lỗi JavaScript/cảnh báo React trên trang (fixture `consoleErrors`).
- Kịch bản hiện có (10): đăng nhập; thêm/tìm/sửa khách và lịch sử; phân trang/sắp xếp trên URL; phạm vi dữ liệu "khách mình phụ trách"; trường tùy biến; nhập Excel 2 bước; xuất Excel; tệp đính kèm; nhật ký thao tác.
- Quy ước cho module mới: mỗi luồng chính của module có ít nhất một kịch bản e2e; chuẩn bị dữ liệu bằng API (`apiAs`), chỉ đi qua giao diện ở phần đang kiểm; tên dữ liệu có hậu tố `uniq()` để chạy lại không đụng nhau.

## Giám sát
- **Mã request:** mọi phản hồi có `X-Request-Id` (nhận từ proxy nếu có). Lỗi 500 trả mã này cho người dùng ("Lỗi hệ thống (mã ab12cd34)") để tra log.
- **Log truy cập:** một dòng JSON mỗi request: route mẫu, mã trạng thái, thời gian, tenant, người dùng; không có PII (logger đã ẩn phone/email/token). Request chậm hơn `SLOW_REQUEST_MS` (mặc định 1000) ghi mức warn.
- **Chỉ số Prometheus** tại `/metrics` (cần `Authorization: Bearer $METRICS_TOKEN` nếu đặt):
  - `crm_http_request_duration_seconds{method,route,status}`; `crm_http_errors_total`.
  - `crm_outbox_pending`, `crm_outbox_oldest_pending_seconds` (sự kiện chưa phát: cảnh báo khi worker kẹt).
  - `crm_client_errors_total`; chỉ số Node mặc định (CPU, bộ nhớ, event loop).
- **Lỗi giao diện:** web bắt lỗi JS, promise bị bỏ rơi và lỗi khi vẽ (ErrorBoundary hiện trang thân thiện), gửi về `POST /api/v1/client-errors` kèm phiên bản (`VITE_RELEASE` = mã commit). Server ghi log `web-client` và đếm chỉ số; giới hạn 30 lỗi/phút.
- **Lỗi Postgres do dữ liệu đầu vào** (id sai định dạng, tham chiếu không tồn tại) trả 400 thay vì 500.

## Cảnh báo đề xuất (khi có Prometheus/Grafana ở K5)
- Tỉ lệ 5xx > 1% trong 5 phút.
- p95 `crm_http_request_duration_seconds` > 1 s trong 10 phút.
- `crm_outbox_oldest_pending_seconds` > 300.
- `crm_client_errors_total` tăng > 20 trong 10 phút sau một lần phát hành.
