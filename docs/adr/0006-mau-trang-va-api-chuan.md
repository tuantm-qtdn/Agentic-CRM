# ADR 0006: Mẫu trang và API chuẩn (K2)

## Bối cảnh
Mỗi module (M1–M17) sẽ có nhiều màn danh sách, form và trang chi tiết. Nếu mỗi màn tự làm phân trang, báo lỗi, tài liệu API theo cách riêng thì khó bảo trì và khó cho đối tác tích hợp.

## Quyết định

### API danh sách
- Tham số chuẩn: `?page=1&pageSize=50&sort=cot:asc|desc&q=...` cộng bộ lọc riêng (ví dụ `tag`, `status`). `pageSize` tối đa 200.
- Phản hồi: `{ items, total, page, pageSize }`.
- Domain dùng `ListQuery` + `paginate(qb, query, sortable, { defaultSort, tiebreak })` trong `@crm/domain`. Chỉ sắp xếp theo cột nằm trong `sortable`; luôn có `tiebreak` (id) để thứ tự ổn định.
- Ô chọn (picker) không tải cả danh sách: dùng endpoint tìm nhanh như `GET /contacts/lookup?q=` (tối đa 20).

### Lỗi thống nhất
Mọi lỗi trả về `{ error, code, issues? }`:
- `error`: câu tiếng Việt hiển thị được.
- `code`: `invalid | unauthorized | forbidden | not_found | conflict | rate_limited | internal`.
- `issues`: lỗi từng trường `{ path, message }` (từ zod, thông điệp tiếng Việt qua `z.config(z.locales.vi())`).
Trùng khóa Postgres (23505) thành `409 conflict`.

### OpenAPI và client có kiểu
- Gắn `@ApiDoc({ summary, query, body, response })` lên endpoint; schema zod trong `@ApiDoc` chính là schema dùng để parse, nên tài liệu không lệch code.
- `GET /api/v1/openapi.json` và trang xem `GET /api/v1/docs`.
- `pnpm build && pnpm gen:api` ghi `docs/api/openapi.json` và `apps/web/src/api-schema.d.ts`. CI báo lỗi nếu hai file này cũ hơn code.
- Web dùng `ApiData<'/api/v1/contacts', 'get'>` (file `src/api-types.ts`) thay cho `any`.

### Mẫu trang web (`apps/web/src/templates`)
- `useServerList(url, { filters })` + `ListPage`: bảng GridTable, phân trang/sắp xếp/tìm/bộ lọc phía server, trạng thái nằm trên URL (F5, quay lại, gửi link giữ nguyên).
- `FormDrawer`: form tạo/sửa trong Drawer, tự gắn `issues` từ server vào ô nhập tương ứng.
- `DetailPage`: tiêu đề + thao tác + tab (tab trên URL `?tab=`).
- `ContactSelect`: chọn khách tìm trên server.
Trang Khách hàng, Lead, Đơn hàng và hồ sơ khách đã chuyển sang mẫu này; module mới làm theo.

### Hiệu năng tìm kiếm
Migration 005 thêm cột sinh `contacts.name_plain` (tên không dấu) với chỉ mục trigram, chỉ mục trigram cho email, chỉ mục `(tenant_id, created_at desc, id desc)`. Với 10.000 khách: danh sách ~7 ms, tìm "nguyen van an" ~12 ms (trước đó ~170 ms).

## Hệ quả
- Đổi API phải chạy lại `pnpm gen:api`; CI nhắc nếu quên.
- `GET /contacts`, `/leads`, `/orders` đổi từ mảng sang trang `{ items, total, ... }`. Agent tool vẫn dùng `searchContacts` nên không ảnh hưởng.
