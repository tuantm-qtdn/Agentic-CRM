# ADR-0005: Đăng nhập Keycloak, vai trò cấu hình theo tenant, phạm vi dữ liệu

- Trạng thái: Đã chấp nhận (04/12/2026), PR K1
- Bối cảnh: Bản đầu chỉ có đăng nhập demo và 6 vai trò cố định trong code. Kế hoạch triển khai (bước 1, K1) cần đăng nhập thật, chủ cửa hàng tự mời nhân viên, chỉnh quyền và giới hạn nhân viên chỉ thấy khách của chi nhánh/của mình.
- Quyết định:
  - **Danh tính** do token chứng minh (Keycloak OIDC ở môi trường thật, token dev HS256 ở demo). **Quyền** luôn nạp từ DB mỗi request (cache 30 giây/instance): token không mang quyền, nên khóa tài khoản hay đổi vai trò có hiệu lực trong ≤ 30 giây mà không cần thu hồi token.
  - Người dùng Keycloak được liên kết với `users` qua `external_id` (= `sub`). Lần đăng nhập đầu khớp theo email **đã xác minh** với tài khoản chủ cửa hàng đã mời; không có lời mời thì bị từ chối. Tài khoản "đã mời" tự kích hoạt ở lần đăng nhập đầu.
  - `tenant_id` lấy từ claim của token. Realm dev (`deploy/compose/keycloak/crm-realm.json`) gán cứng tenant demo; production dùng thuộc tính người dùng hoặc Keycloak Organizations để mỗi người dùng mang tenant của mình (chốt ở tài liệu M1).
  - **Vai trò**: 6 vai trò hệ thống có quyền mặc định trong `@crm/auth`; tenant sửa được quyền của chúng hoặc tạo vai trò mới (bảng `roles`, chỉ lưu khi khác mặc định). Vai trò Chủ cửa hàng luôn giữ `user:manage`; luôn còn ít nhất một chủ cửa hàng đang hoạt động; không ai tự khóa hay tự đổi vai trò của mình.
  - **Phạm vi dữ liệu** gắn với vai trò: `all` (toàn cửa hàng), `branch` (khách thuộc chi nhánh của mình), `own` (khách mình phụ trách). Áp ở tầng truy vấn cho khách hàng và mọi thứ gắn với khách (lead, cơ hội, đơn, hội thoại); công việc theo người được giao. RLS vẫn chặn theo tenant ở tầng DB.
  - Agent AI và dịch vụ nội bộ dùng quyền mặc định của vai trò `agent`, không bị giới hạn phạm vi.
- Hệ quả:
  - Mỗi request của người dùng thêm 1 truy vấn nhỏ khi cache hết hạn.
  - Phạm vi chưa áp ở RLS mà ở truy vấn: API mới phải dùng `contactScope`/`inScopedContacts`/`taskScope` (quy ước trong K2).
  - Email mời: phát sự kiện `iam.user.invited.v1`; gửi email thật làm ở M17 (đã có cổng email).
