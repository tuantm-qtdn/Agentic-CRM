# ADR-0004: Giao diện web dùng chung nền tảng với tool quản trị Line QTDN

- Trạng thái: Đã chấp nhận (04/12/2026)
- Bối cảnh: Anh Tuấn yêu cầu CRM dùng lại nguyên giao diện của tool quản trị Line QTDN (grid, theme, menu...). QTDN chạy Vite + React 19 + Ant Design 6; bản web CRM ban đầu là Next.js với CSS tự viết. CRM là công cụ nội bộ có đăng nhập, không cần SEO hay render phía server.
- Quyết định: `apps/web` chuyển sang Vite + React 19 + antd 6, chép các phần dùng chung từ QTDN:
  - `theme.ts`, `appearance.tsx`, `appearanceModal.tsx`: theme VNPT (#0755B7, Be Vietnam Pro), sáng/tối/theo hệ thống/tùy chỉnh, lưu theo người dùng qua `PUT /auth/me/ui-prefs`.
  - `components/GridTable.tsx`, `gridPrefs.ts`: bảng có nút "Cột" để ẩn/kéo thả cột, lưu theo người dùng qua `PUT|DELETE /auth/me/grid-prefs/:key`.
  - Khung `App.tsx`: topbar (Ctrl+K tìm chức năng, đổi theme, chuông, hồ sơ), sidebar 248px với panel nhóm, breadcrumb.
  - `styles.css`, `format.tsx`, `components/common.tsx` (PageTitle, Kpi).
  Menu lọc theo mã quyền của `@crm/auth` trả về từ `GET /auth/me`. Bản build là SPA tĩnh (`dist/`), phục vụ bằng `serve.mjs` (Render) hoặc CDN/Nginx (K8s).
- Hệ quả:
  - Tốt: giao diện đồng nhất giữa các tool của Line, sửa design system một chỗ; build nhanh, web không cần server Node chạy liên tục, scale bằng CDN.
  - Chưa tốt: chưa tách design system thành package dùng chung, hiện còn là bản chép; khi QTDN đổi cần đồng bộ thủ công. Nên tách thành `@line/ui` khi ổn định.
  - Trang công khai cần SEO (landing, form đăng ký) nếu có sẽ làm app riêng.
