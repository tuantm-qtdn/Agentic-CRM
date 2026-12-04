# ADR-0003: Một image server, nhiều dịch vụ chọn bằng biến môi trường

- Trạng thái: Đã chấp nhận (04/12/2026)
- Bối cảnh: Kiến trúc có các dịch vụ api, ingest, realtime, llm-gateway và các worker (relay, sender, agent, scheduler). Viết mỗi dịch vụ thành một app riêng làm trùng lặp cấu hình, xác thực, kết nối DB/Kafka.
- Quyết định: `apps/server` (NestJS) chứa các module api, ingest, realtime, llm-gateway; biến `SERVICES` chọn module nạp. `apps/worker` chạy các vai trò nền theo `WORKER_ROLES`. Trên K8s mỗi thành phần vẫn là một Deployment riêng (Helm `components`), scale độc lập bằng HPA/KEDA.
- Chế độ demo: `SERVICES=all` + `EMBED_WORKERS=true` chạy toàn bộ trong một tiến trình với bus in-memory (Render + Supabase). Không dùng cho production.
