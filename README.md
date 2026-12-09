# Agentic CRM

CRM có AI agent cho doanh nghiệp Việt Nam: hộp thư hợp nhất (Zalo OA, Messenger, webchat), agent tư vấn bán hàng tự trả lời/tạo đơn/gửi link thanh toán, pipeline, đơn hàng, tổng đài, SMS, email marketing, VietQR/VNPay.

- Yêu cầu: [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md)
- Kiến trúc: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) và [docs/adr](docs/adr)

## Trạng thái: Chặng 0 (khung chức năng)

| Phần | Có gì |
|---|---|
| Dữ liệu | Postgres đa tenant (`tenant_id` + RLS bắt buộc), sẵn phân tán Citus |
| Sự kiện | Transactional outbox → Kafka (idempotent, retry, DLQ); in-memory khi demo |
| Agent | Runtime có tool registry, 4 mức tự chủ (tắt / nháp / tự động có duyệt / tự động), nhật ký từng bước, hàng đợi duyệt |
| LLM | Gateway che PII, định tuyến VNPT → BYO LLM (chuẩn OpenAI) → dự phòng, circuit breaker |
| Tích hợp | Zalo OA, Messenger, tổng đài (SIP/webhook), SMS HTTP, SMTP email, VietQR, VNPay, cùng adapter giả lập cho từng loại |
| Server | NestJS: `api`, `ingest` (webhook), `realtime` (socket.io), `llm-gateway` |
| Worker | `relay`, `sender` (kiểm tra đồng ý + cửa sổ 7 ngày của Zalo), `agent`, `scheduler` |
| Web | Vite + React + antd (giao diện thống nhất với tool QTDN: theme VNPT, menu, GridTable): tổng quan, hộp thư, khách hàng 360°, cơ hội, đơn hàng, công việc, AI Agent, tích hợp |
| Triển khai | Docker, docker-compose (Citus, Kafka KRaft, Valkey, OpenSearch, Keycloak, MinIO, Mailpit), Helm (HPA, KEDA theo lag Kafka, PDB, rải zone), Render (demo) |

## Cấu trúc

```
apps/
  server/   NestJS: api | ingest | realtime | llm-gateway (chọn bằng SERVICES)
  worker/   tiến trình nền (chọn bằng WORKER_ROLES)
  web/      Vite + React + antd
packages/
  contracts/      topic Kafka, envelope sự kiện, schema
  db/             Kysely, migration SQL, RLS, seed demo
  kafka/          EventBus (Kafka / in-memory), outbox
  domain/         nghiệp vụ: khách, lead, cơ hội, đơn, thanh toán, hội thoại, đồng ý, agent
  llm/            LLM Gateway + provider
  agent-core/     runtime agent, chính sách tự chủ/rủi ro
  integrations/   adapter kênh, tổng đài, SMS, email, thanh toán
  auth/           JWT (Keycloak OIDC / dev), RBAC
  workers/        relay, sender, agent bán hàng, scheduler
  nest-common/    module lõi NestJS, guard, health
deploy/  docker, compose, helm
```

## Chạy nhanh trên máy (không cần Docker)

Cần Node 22, pnpm 10 và một Postgres bất kỳ (local hoặc Supabase).

```bash
pnpm install
pnpm build
cp .env.example .env          # sửa DATABASE_URL
set -a; . ./.env; set +a
node apps/server/dist/main.js # migrate + seed + chạy kèm worker (EMBED_WORKERS=true)
pnpm --filter @crm/web dev    # http://localhost:3001, đăng nhập: shop-demo / chu@shop-demo.vn
```

Thử agent: vào **Hộp thư hợp nhất**, bấm "Gửi thử" (giả lập khách nhắn Zalo hỏi giá). Ở **AI Agent** đổi mức tự chủ của "Tư vấn bán hàng" sang "Tự động" để agent tự trả lời; để "Soạn nháp" thì nhân viên duyệt rồi gửi. Không có khóa LLM thì agent chạy kịch bản giả lập; đặt `LLM_OPENAI_BASE_URL`/`LLM_OPENAI_API_KEY` để dùng LLM thật.

## Chạy đầy đủ hạ tầng (Docker)

```bash
pnpm compose:up    # web :3001, api :4000, ingest :4001, realtime :4002, Keycloak :8080, Mailpit :8025
```

## Môi trường

| Môi trường | DB | Bus | Chạy ở |
|---|---|---|---|
| Dev | Postgres local / compose Citus | in-memory / Kafka | máy dev |
| Demo | Supabase | in-memory (một tiến trình) | Render (`render.yaml`) |
| Production | Citus (HA, Patroni) | Kafka (Strimzi, 3 broker) | Kubernetes (`deploy/helm`) |

## Kích hoạt kết nối do CRM vận hành

Khai báo thông tin ứng dụng đã được duyệt trong secret của môi trường triển khai. Dùng cùng bộ giá trị trên API, ingest và worker. Các cửa hàng thao tác trong CRM bằng nút **Kết nối** và xác nhận quyền trên nền tảng.

| Nền tảng | Khai báo một lần |
| --- | --- |
| Zalo OA | Dùng ứng dụng VNPT theo [hướng dẫn Zalo OA](docs/ZALO_OA_APP_VNPT.md). |
| Messenger và Instagram | Đặt `META_PLATFORM_APP_ID`, `META_PLATFORM_APP_SECRET` và `META_PLATFORM_WEBHOOK_VERIFY_TOKEN`. Đăng ký hai Redirect URI `/api/v1/channels/oauth/facebook/callback` và `/api/v1/channels/oauth/instagram/callback` trên API công khai. Đăng ký webhook `/webhooks/meta` cho Page và Instagram với quyền nhắn tin tương ứng. |
| WhatsApp Business | Dùng cùng ứng dụng Meta. Khai báo `META_PLATFORM_WHATSAPP_CONFIG_ID` của Embedded Signup v4, bật Facebook Login for Business và cho phép domain web CRM. Đăng ký trường `messages` của WhatsApp Business Account tại webhook chung. |
| Shopee | Đặt `SHOPEE_PLATFORM_PARTNER_ID` và `SHOPEE_PLATFORM_PARTNER_KEY`. Đăng ký Redirect URI `/api/v1/marketplaces/oauth/shopee/callback`. |
| TikTok Shop | Đặt `TIKTOK_SHOP_PLATFORM_APP_KEY`, `TIKTOK_SHOP_PLATFORM_APP_SECRET` và `TIKTOK_SHOP_PLATFORM_SERVICE_ID`. Đăng ký Redirect URI `/api/v1/marketplaces/oauth/tiktok-shop/callback`. |

Đặt `PUBLIC_BASE_URL` là origin của API công khai và `WEB_BASE_URL` là origin của web CRM. Bật lưu token bằng `INTEGRATION_SECRET_KEY`. Hai sàn dùng tác vụ kéo đơn định kỳ hiện có. Sau khi cấp quyền, có thể bấm **Đồng bộ** để tải ngay đơn gần đây và sản phẩm.

## Test

```bash
pnpm test                                             # unit
TEST_DATABASE_URL=postgresql://... pnpm test          # thêm test RLS, nghiệp vụ và luồng agent trên Postgres thật
```

Nên dùng user DB **không phải superuser** (giống Supabase) để RLS được kiểm thật.
