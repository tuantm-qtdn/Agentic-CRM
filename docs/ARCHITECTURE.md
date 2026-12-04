# Tài liệu kiến trúc – Hệ thống Agentic CRM

Cập nhật: 04/12/2026 · Người yêu cầu: Tuấn · Trạng thái: bản nháp chờ duyệt · Đi kèm: `docs/REQUIREMENTS.md`

Tài liệu này mô tả cách xây hệ thống trong `REQUIREMENTS.md`: các dịch vụ, dữ liệu, luồng sự kiện, agent, LLM Gateway, Integration Hub, triển khai HA và cách scale. Mọi quyết định lớn được ghi ở mục 20 (ADR) để sau này biết vì sao chọn như vậy.

---

## 1. Mục tiêu và ràng buộc

| # | Ràng buộc | Nguồn | Hệ quả kiến trúc |
| --- | --- | --- | --- |
| R1 | Hàng chục nghìn doanh nghiệp (thiết kế cho 50.000 tenant, ~300 triệu hồ sơ khách cuối) | Tuấn, 04/12 | Shard theo `tenant_id` (Citus), chia cell, mọi truy vấn có `tenant_id` |
| R2 | HA: 99,95%/tháng, RPO ≤ 1 phút, RTO ≤ 15 phút | Tuấn, 04/12 | 3 zone, mọi thành phần ≥ 2–3 bản sao, không điểm lỗi đơn |
| R3 | Scale out và scale up | Tuấn, 04/12 | Dịch vụ không trạng thái, HPA/KEDA; DB/Kafka/cache thêm node hoặc nâng node lăn bánh |
| R4 | Không phụ thuộc một LLM; VNPT hoặc LLM khách tự cắm | Tuấn, 04/12 | LLM Gateway + adapter; agent trung lập model |
| R5 | Bắt buộc Kafka, Docker, Kubernetes | Tuấn, 04/12 | Kafka là xương sống sự kiện; mọi thứ là container trên K8s |
| R6 | Tổng đài, SMS, email marketing phải có cổng tích hợp sẵn | Tuấn, 04/12 | Integration Hub với interface chuẩn theo loại kênh |
| R7 | Tự build lõi, dùng hạ tầng mã nguồn mở, không fork CRM OSS | Tuấn, 04/12 | Codebase riêng, chọn thành phần OSS giấy phép phù hợp |
| R8 | Luật BVDLCN + NĐ 356/2025 | Pháp lý | Đồng ý theo kênh, che PII trước LLM, audit, dữ liệu ở Việt Nam |
| R9 | Triển khai được SaaS và on-premise | Đề xuất | Cùng một bộ Helm chart, không gắn cloud |

---

## 2. Bức tranh tổng thể

```mermaid
flowchart LR
  subgraph Ext["Bên ngoài"]
    U["Nhân viên doanh nghiệp<br/>(trình duyệt, PWA)"]
    K["Khách hàng cuối"]
    CHN["Zalo OA/ZNS · Messenger · Webchat"]
    VOICE["Tổng đài / SIP"]
    SMS["SMS brandname"]
    MAIL["Email (SMTP/API)"]
    PAY["VNPay · MoMo · VietQR"]
    LLMs["LLM: VNPT · OpenAI-compatible · LLM khách"]
  end

  subgraph Edge["Biên"]
    CDN["CDN (web tĩnh)"]
    LB["Ingress / Load balancer"]
    CP["Control plane<br/>tenant → cell"]
  end

  subgraph Cell["Cell (×N)"]
    API["api"]
    RT["realtime"]
    ING["ingest"]
    WRK["worker"]
    AGT["agent"]
    GW["llm-gateway"]
    HUB["integration adapters"]
    KAF[("Kafka")]
    PG[("PostgreSQL + Citus")]
    RED[("Valkey/Redis Cluster")]
    OS[("OpenSearch")]
    S3[("Object storage")]
  end

  U --> CDN --> LB
  K --> CHN
  CHN --> LB
  VOICE --> LB
  PAY --> LB
  LB --> CP
  CP --> API & RT & ING
  ING --> KAF
  API --> PG & RED & OS & S3
  API --> KAF
  KAF --> WRK & AGT
  WRK --> PG & OS
  AGT --> GW --> LLMs
  AGT --> API
  WRK --> HUB --> CHN & VOICE & SMS & MAIL & PAY
  RT --> RED
```

Ý chính: request đồng bộ (giao diện) đi vào `api`; mọi thứ từ bên ngoài (webhook) đi vào `ingest` rồi vào Kafka ngay; xử lý nặng và agent chạy bất đồng bộ từ Kafka; agent chỉ gọi LLM qua `llm-gateway` và chỉ thay đổi dữ liệu qua các tool có kiểm quyền.

---

## 3. Dịch vụ (deployable)

Một monorepo, nhiều Docker image. Mỗi dịch vụ không giữ trạng thái trong bộ nhớ nên thêm bản sao là scale out.

| Dịch vụ | Trách nhiệm | Giao tiếp | Tự giãn theo | Bản sao tối thiểu |
| --- | --- | --- | --- | --- |
| `web` | Giao diện Vite + React + antd (SPA tĩnh qua CDN, xem ADR-0004) | HTTPS → `api` | CPU, RPS | 3 |
| `api` | REST/OpenAPI cho UI và đối tác; xác thực, RBAC; ghi DB; phát sự kiện qua outbox | HTTP, PG, Redis, Kafka | CPU, RPS, p95 | 3 |
| `realtime` | WebSocket (Socket.IO, chỉ transport websocket) cho inbox, thông báo | Redis pub/sub, Kafka | Số kết nối | 3 |
| `ingest` | Nhận webhook (Zalo, Facebook, tổng đài, SMS DLR, email events, thanh toán); xác minh chữ ký; ghi Kafka rồi trả 200 | HTTP → Kafka | RPS | 3 |
| `worker` | Consumer Kafka: chuẩn hóa tin nhắn, cập nhật timeline, đồng bộ OpenSearch, nhắc việc, gửi tin qua adapter, chiến dịch | Kafka, PG, adapter | Độ trễ Kafka (KEDA) | 3 |
| `agent` | Chạy agent A1–A7: vòng lặp tool-use, guardrail, hàng đợi duyệt | Kafka, `llm-gateway`, `api` nội bộ | Độ trễ Kafka (KEDA) | 3 |
| `llm-gateway` | Interface LLM chung, adapter, định tuyến, che PII, dự phòng, đếm token | HTTP nội bộ (gRPC tùy chọn) | RPS, độ trễ | 3 |
| `scheduler` | Job hẹn giờ (nhắc thanh toán, SLA, chiến dịch) đẩy vào Kafka; leader election | Kafka, PG | Không (active/standby) | 2 |
| `control-plane` | Danh bạ tenant → cell, đăng ký tenant, gói dịch vụ, chuyển tenant giữa cell | PG riêng, HTTP | RPS | 3 |

Adapter tích hợp (Zalo, SMS, email, tổng đài, thanh toán) là thư viện trong `packages/integrations`, được `worker` và `ingest` nạp, không phải dịch vụ riêng. Khi một adapter cần tài nguyên riêng (ví dụ kết nối SIP lâu dài) thì tách thành dịch vụ `connector-<tên>`.

---

## 4. Cấu trúc repo

```
Agentic-CRM/
├─ apps/
│  ├─ web/              # Vite + React + antd
│  ├─ api/              # NestJS HTTP
│  ├─ realtime/         # NestJS WebSocket
│  ├─ ingest/           # NestJS webhook receiver
│  ├─ worker/           # NestJS Kafka consumers
│  ├─ agent/            # Agent runtime
│  ├─ llm-gateway/      # LLM Gateway
│  ├─ scheduler/
│  └─ control-plane/
├─ packages/
│  ├─ domain/           # Thực thể, value object, quy tắc nghiệp vụ (không phụ thuộc framework)
│  ├─ contracts/        # Schema sự kiện Kafka, DTO, OpenAPI, kiểu dùng chung FE/BE
│  ├─ db/               # Prisma schema, migration, tenant context, RLS helper
│  ├─ kafka/            # Producer/consumer, outbox relay, idempotency, DLQ
│  ├─ integrations/     # Interface + adapter: messaging, voice, sms, email, payment, invoice, commerce
│  ├─ llm/              # Client của llm-gateway, kiểu tool schema
│  ├─ agent-tools/      # Tool registry cho agent
│  ├─ auth/             # OIDC (Keycloak), RBAC/ABAC
│  ├─ observability/    # OpenTelemetry, logger
│  └─ ui/               # Component dùng chung (shadcn/ui)
├─ deploy/
│  ├─ docker/           # Dockerfile đa tầng cho từng app
│  ├─ compose/          # docker-compose cho dev
│  ├─ helm/agentic-crm/ # Umbrella chart + chart con
│  └─ terraform/        # Hạ tầng cloud (tùy chọn)
├─ evals/               # Bộ câu hỏi tiếng Việt + kỳ vọng cho agent
├─ loadtest/            # k6 scripts
└─ docs/                # REQUIREMENTS.md, ARCHITECTURE.md, adr/
```

Công cụ: pnpm workspaces + Turborepo, TypeScript strict, ESLint, Vitest/Jest, Playwright (E2E), k6 (load test).

---

## 5. Kiến trúc bên trong backend

Mỗi bounded context là một NestJS module với 3 lớp: `domain` (quy tắc thuần), `application` (use case, phát sự kiện), `infrastructure` (Prisma, Kafka, adapter). Các context chỉ gọi nhau qua interface ứng dụng hoặc qua sự kiện, không đọc bảng của nhau.

| Context | Module | Sở hữu dữ liệu |
| --- | --- | --- |
| Identity & Tenant | M1 | tenant, user, role, team, branch |
| Customer | M2 | contact, company, tag, segment, custom_field_def, timeline_event |
| Sales | M3 | lead, deal, pipeline, stage |
| Conversation | M4 | channel_account, conversation, message |
| Commerce | M5 | product, price, order, order_item, quote |
| Payment | M6 | payment_intent, payment_txn, receivable |
| Work | M7 | task, appointment, sla_policy |
| Agent | M8 | agent_config, knowledge_doc, agent_run, agent_step, approval_request |
| Integration | M14–M17 | integration_config, voice_call, sms_message, email_message, webhook_inbox |
| Compliance | M13 | consent, dsr_request, audit_log, retention_policy |

Tenant context: middleware lấy `tenant_id` từ token, đặt vào `AsyncLocalStorage`; lớp DB tự thêm `tenant_id` vào mọi truy vấn và `SET LOCAL app.tenant_id` để RLS chặn lần cuối. Consumer Kafka lấy `tenant_id` từ header sự kiện.

---

## 6. Dữ liệu

### 6.1 PostgreSQL + Citus

- **Bảng phân tán theo `tenant_id`**: tất cả bảng nghiệp vụ. Khóa chính dạng `(tenant_id, id)`, `id` là UUIDv7 (sắp theo thời gian, tốt cho index). Các bảng của cùng tenant nằm cùng shard (co-location) nên join trong một tenant không đi qua mạng.
- **Bảng tham chiếu (reference)**: danh mục dùng chung, nhỏ (đơn vị hành chính, ngân hàng, mã lỗi).
- **Tenant lớn**: dùng `isolate_tenant_to_new_shard` của Citus để tách riêng; tenant rất lớn chuyển sang cell riêng.
- **RLS**: bật trên mọi bảng phân tán với chính sách `tenant_id = current_setting('app.tenant_id')`.
- **Trường tùy chỉnh**: định nghĩa trong `custom_field_def`, giá trị trong cột `custom JSONB` + GIN index; trường được lọc nhiều thì sinh cột ảo + index.
- **Timeline**: `timeline_event` (append-only, partition theo tháng) là nguồn cho dòng thời gian khách; dữ liệu cũ hơn 24 tháng chuyển sang lưu trữ rẻ hơn.
- **Migration**: theo kiểu expand/contract để triển khai không downtime; migration chạy bằng Job Helm trước khi rollout.
- **Kết nối**: PgBouncer (transaction pooling) trước coordinator.
- **Giấy phép**: Citus là AGPL-3.0; dùng nguyên bản như một máy chủ DB, không sửa mã Citus, nên không ảnh hưởng mã của hệ thống (cần pháp chế xác nhận).

```mermaid
erDiagram
  TENANT ||--o{ CONTACT : has
  TENANT ||--o{ USER : has
  CONTACT ||--o{ CONTACT_IDENTITY : "SĐT, Zalo ID, PSID, email"
  CONTACT ||--o{ CONVERSATION : has
  CONVERSATION ||--o{ MESSAGE : has
  CONTACT ||--o{ LEAD : becomes
  LEAD ||--o| DEAL : converts
  CONTACT ||--o{ ORDER : places
  ORDER ||--o{ ORDER_ITEM : contains
  ORDER ||--o{ PAYMENT_TXN : paid_by
  CONTACT ||--o{ TIMELINE_EVENT : logs
  CONTACT ||--o{ CONSENT : grants
  AGENT_RUN ||--o{ AGENT_STEP : has
  AGENT_STEP ||--o| APPROVAL_REQUEST : may_need
```

### 6.2 Các kho khác

| Kho | Dùng cho | Đồng bộ | HA |
| --- | --- | --- | --- |
| OpenSearch | Tìm khách, hội thoại, sản phẩm; analyzer tiếng Việt + bỏ dấu (ICU folding) | Debezium CDC → Kafka → `worker` ghi index | 3 node, 1 replica |
| Valkey/Redis Cluster | Cache, rate limit, phiên, pub/sub realtime, khóa phân tán | — | 3 master + 3 replica |
| Object storage (S3) | File kiến thức, báo giá PDF, ghi âm cuộc gọi, đính kèm | — | Đa zone, sao chép sang vùng 2 |
| pgvector (trên Citus) | Embedding kho kiến thức (RAG) | `worker` tính embedding qua `llm-gateway` | Theo PG |
| ClickHouse (GĐ2) | Báo cáo, phân tích | Kafka engine | 2 replica |

Valkey (giấy phép BSD, tương thích Redis) được ưu tiên để tránh thay đổi giấy phép của Redis; mã ứng dụng dùng client chuẩn nên đổi qua lại được.

---

## 7. Kafka và sự kiện

### 7.1 Nguyên tắc

- **Transactional outbox**: `api`/`worker` ghi thay đổi và bản ghi `outbox` trong cùng một transaction; Debezium (hoặc outbox relay) đẩy sang Kafka. Không bao giờ "ghi DB rồi gửi Kafka" rời rạc.
- **Khóa partition**: `tenant_id` cho sự kiện nghiệp vụ; `tenant_id:conversation_id` cho tin nhắn để giữ thứ tự trong hội thoại.
- **Idempotent consumer**: mỗi sự kiện có `event_id`; consumer ghi `processed_event(consumer, event_id)` cùng transaction xử lý.
- **Thử lại và DLQ**: lỗi tạm thời thử lại theo backoff qua topic `*.retry.<n>`; quá số lần thì vào `*.dlq`, có màn hình xem và phát lại.
- **Schema**: JSON Schema trong `packages/contracts`, đăng ký ở schema registry (Apicurio, Apache-2.0); thay đổi chỉ theo hướng tương thích ngược, đổi lớn thì tăng `.v2`.
- **Envelope**: `{event_id, type, version, tenant_id, occurred_at, trace_id, actor, data}`.

### 7.2 Topic chính

| Topic | Nhà sản xuất | Tiêu thụ | Partition key |
| --- | --- | --- | --- |
| `ingest.webhook.raw.v1` | ingest | worker (chuẩn hóa theo nhà cung cấp) | tenant_id |
| `conversation.message.received.v1` | worker | agent, realtime, worker (timeline, search) | tenant:conversation |
| `conversation.message.send.requested.v1` | api, agent | worker (gửi qua adapter) | tenant:conversation |
| `conversation.message.sent.v1` / `.failed.v1` | worker | realtime, agent | tenant:conversation |
| `crm.contact.changed.v1` | outbox | worker (search, segment) | tenant_id |
| `sales.lead.created.v1`, `sales.deal.stage_changed.v1` | outbox | agent (A2), worker | tenant_id |
| `commerce.order.created.v1` | outbox | agent (A3), worker | tenant_id |
| `payment.txn.succeeded.v1` / `.failed.v1` | worker (từ webhook) | api (cập nhật đơn), agent (A3) | tenant_id |
| `voice.call.started.v1` / `.ended.v1` / `.missed.v1` | worker (từ tổng đài) | realtime (popup), worker (CDR, task gọi lại) | tenant_id |
| `sms.message.status.v1`, `email.message.event.v1` | worker | worker (chiến dịch), timeline | tenant_id |
| `agent.run.requested.v1` / `.step.completed.v1` / `.approval.requested.v1` | agent, scheduler | agent, realtime | tenant:run |
| `scheduler.tick.v1` | scheduler | worker | tenant_id |
| `audit.event.v1` | mọi dịch vụ | worker (ghi audit_log, ClickHouse) | tenant_id |

Cấu hình cụm: KRaft (không ZooKeeper), 3 broker trên 3 zone, `replication.factor=3`, `min.insync.replicas=2`, producer `acks=all` + idempotence. Vận hành bằng Strimzi operator (Apache-2.0) trên K8s.

---

## 8. Luồng chính

### 8.1 Khách nhắn Zalo, agent trả lời

```mermaid
sequenceDiagram
  participant Z as Zalo OA
  participant I as ingest
  participant K as Kafka
  participant W as worker
  participant A as agent
  participant G as llm-gateway
  participant P as api (tools)
  participant R as realtime
  Z->>I: webhook (tin nhắn)
  I->>I: xác minh chữ ký
  I->>K: ingest.webhook.raw
  I-->>Z: 200 OK
  K->>W: raw
  W->>W: chuẩn hóa, tìm/ghép contact, lưu message
  W->>K: conversation.message.received
  K->>R: đẩy lên inbox nhân viên
  K->>A: message.received
  A->>A: kiểm tra agent bật, mức tự chủ, nhân viên có đang chen ngang?
  A->>G: chat(ngữ cảnh đã che PII, tools)
  G-->>A: gọi tool search_products
  A->>P: search_products (quyền của agent)
  P-->>A: kết quả từ DB
  A->>G: chat(kết quả tool)
  G-->>A: câu trả lời
  A->>K: message.send.requested (hoặc approval.requested nếu rủi ro)
  K->>W: gửi qua adapter Zalo (kiểm tra cửa sổ 48h/7 ngày, đồng ý)
  W->>K: message.sent
```

### 8.2 Thanh toán thành công

`ingest` nhận webhook VNPay/MoMo/ngân hàng → xác minh chữ ký và số tiền → `payment.txn.succeeded` → `api` cập nhật đơn sang "đã thanh toán" (idempotent theo mã giao dịch) → `agent` A3 gửi tin xác nhận cho khách → timeline và báo cáo cập nhật.

### 8.3 Cuộc gọi đến

Tổng đài gửi sự kiện cuộc gọi → `ingest` → `voice.call.started` → `realtime` bật popup hồ sơ khách theo SĐT cho máy nhánh tương ứng → kết thúc cuộc gọi: lưu CDR, link ghi âm vào S3, ghi timeline; cuộc gọi nhỡ tạo task gọi lại; GĐ2: agent tóm tắt nội dung từ bản ghi âm (speech-to-text qua Gateway).

---

## 9. Agent Runtime

```mermaid
flowchart TB
  E["Sự kiện kích hoạt<br/>(tin nhắn, lead mới, đơn chưa trả, lệnh Copilot, lịch)"] --> C["Nạp cấu hình agent + mức tự chủ"]
  C --> X["Dựng ngữ cảnh: hồ sơ khách, lịch sử, RAG kho kiến thức"]
  X --> L["Gọi LLM qua Gateway"]
  L --> D{"LLM muốn gọi tool?"}
  D -- "có" --> P{"Tool rủi ro hoặc vượt quyền?"}
  P -- "không" --> T["Thực thi tool qua api nội bộ"] --> L
  P -- "có" --> Q["Tạo approval_request,<br/>dừng chờ người duyệt"]
  D -- "không" --> O["Kết quả cuối: trả lời / cập nhật"]
  O --> LOG["Ghi agent_run, agent_step, token, chi phí"]
  T --> LOG
  Q --> LOG
```

- **Tool registry**: mỗi tool khai báo `name`, `description`, `input_schema` (JSON Schema), `risk_level` (`read`, `write`, `send`, `money`, `destructive`), quyền yêu cầu. Agent gọi tool bằng token dịch vụ mang danh tính "agent X thay mặt tenant Y", quyền không vượt vai trò được gán.
- **Mức tự chủ**: `off` → `draft` → `auto_with_approval` → `auto`; quy tắc duyệt theo `risk_level` và ngưỡng (ví dụ giảm giá > 5%).
- **Chen ngang**: nếu nhân viên gửi tin trong hội thoại trong N phút gần nhất thì agent không trả lời hội thoại đó.
- **Giới hạn**: số bước tối đa mỗi lần chạy (mặc định 8), ngân sách token theo tenant/tháng, giờ gửi tin 8h–21h.
- **Bộ nhớ**: ngắn hạn = lịch sử hội thoại (cắt theo cửa sổ); dài hạn = ghi chú tóm tắt trên hồ sơ khách do agent cập nhật, người sửa được.
- **Eval**: `evals/` chứa hội thoại tiếng Việt thực tế (có dấu, không dấu, teencode) + kỳ vọng (tool đúng, giá đúng, không bịa). Chạy trong CI với mỗi LLM được hỗ trợ; điểm dưới ngưỡng thì chặn merge.

---

## 10. LLM Gateway

### 10.1 Interface

```ts
interface LlmProvider {
  id: string;                              // "vnpt", "openai-compatible", "anthropic", "byo:<tenant>"
  capabilities(model: string): ModelCapabilities;
  chat(req: ChatRequest): Promise<ChatResponse>;
  stream(req: ChatRequest): AsyncIterable<ChatChunk>;
  embed(req: EmbedRequest): Promise<EmbedResponse>;
}

interface ModelCapabilities {
  nativeToolCalling: boolean;
  jsonMode: boolean;
  contextWindow: number;
  embeddings: boolean;
  region: "VN" | "foreign" | "on-prem";
  pricePer1MTokens?: { input: number; output: number; currency: "VND" | "USD" };
}

interface ChatRequest {
  tenantId: string;
  task: "agent_chat" | "classify" | "summarize" | "extract" | "copilot";
  messages: Message[];
  tools?: ToolSpec[];                      // JSON Schema nội bộ, Gateway tự chuyển định dạng
  responseSchema?: JSONSchema;             // dùng khi model không có tool calling gốc
  maxTokens?: number;
  timeoutMs?: number;
}
```

### 10.2 Adapter

| Adapter | Trạng thái MVP | Ghi chú |
| --- | --- | --- |
| `openai-compatible` | Chạy thật | Phủ vLLM, Ollama, nhiều nhà cung cấp; là đường chạy thật trong MVP |
| `vnpt` | Khung: đăng ký, cấu hình, test giả lập | LLM VNPT chưa có; hoàn thiện khi có API, không phải sửa agent |
| `anthropic`, `gemini`, `azure-openai` | Chạy thật (tùy bật) | Cho khách chọn |
| `http-custom` | Chạy thật | Khai báo mapping request/response bằng template cho API không chuẩn |
| `mock` | Chạy thật | Dùng cho test và eval cố định |

### 10.3 Định tuyến và an toàn

1. **Che PII**: thay SĐT, email, số tài khoản, CCCD bằng token (`<PHONE_1>`), giữ bảng ánh xạ trong bộ nhớ của request; khôi phục khi trả về tool/khách. Model ở cùng mạng on-prem có thể tắt che theo cấu hình tenant.
2. **Định tuyến 3 cấp**: `system default` → `plan` → `tenant`; trong mỗi cấp chọn model theo `task`. Cấu hình lưu trong DB, secret (API key khách) trong Vault.
3. **Dự phòng**: chuỗi provider theo thứ tự; circuit breaker theo provider; quá thời gian thì chuyển provider kế tiếp; hết chuỗi thì báo agent để chuyển hội thoại cho người.
4. **Tool calling chuẩn hóa**: Gateway đổi `ToolSpec` sang định dạng từng provider; model không có tool calling gốc thì dùng chế độ trả JSON theo `responseSchema`, kiểm tra schema, thử lại tối đa 2 lần.
5. **Đo đếm**: token vào/ra, độ trễ, chi phí theo `tenant × agent × provider × model`, đẩy `audit.event` và metric Prometheus.
6. **BYO LLM**: tenant nhập endpoint + model + key → Gateway chạy kiểm tra kết nối + bộ eval rút gọn → hiển thị điểm → admin tenant bật. Endpoint ngoài Việt Nam hiện cảnh báo về chuyển dữ liệu xuyên biên giới.
7. **Embedding**: mỗi vector lưu `embedding_model`; đổi model thì `worker` index lại nền, truy vấn dùng index cũ cho tới khi xong.

---

## 11. Integration Hub (M14–M17)

```ts
interface VoiceProvider {
  clickToCall(p: { tenantId: string; agentExt: string; to: string }): Promise<{ callId: string }>;
  transfer(callId: string, toExt: string): Promise<void>;
  getRecordingUrl(callId: string): Promise<string>;
  parseWebhook(req: RawWebhook): VoiceEvent[];          // started | answered | ended | missed
}

interface SmsProvider {
  send(p: { tenantId: string; to: string; brandname: string; templateId?: string; text: string }): Promise<{ messageId: string }>;
  balance(tenantId: string): Promise<number>;
  parseWebhook(req: RawWebhook): SmsStatusEvent[];
}

interface EmailProvider {
  send(p: EmailMessage | EmailBatch): Promise<{ messageIds: string[] }>;
  parseWebhook(req: RawWebhook): EmailEvent[];           // delivered | opened | clicked | bounced | unsubscribed
}

interface MessagingProvider { /* Zalo OA/ZNS, Messenger, webchat */ }
interface PaymentProvider   { /* tạo thanh toán, xác minh webhook, hoàn tiền */ }
interface InvoiceProvider   { /* GĐ3: phát hành hóa đơn điện tử */ }
interface CommerceProvider  { /* GĐ3: Shopee, TikTok Shop */ }
```

- **Registry**: adapter đăng ký bằng `@IntegrationAdapter({ kind: "sms", id: "generic-http" })`; tenant chọn adapter và nhập cấu hình trong màn hình Tích hợp; secret lưu Vault.
- **MVP**: `voice/generic-sip-webhook`, `sms/generic-http`, `email/smtp`, `messaging/zalo-oa`, `messaging/facebook`, `messaging/webchat`, `payment/vnpay`, `payment/momo`, `payment/vietqr`, cộng `mock` cho từng loại. GĐ2: adapter riêng cho nhà cung cấp tổng đài, SMS brandname, dịch vụ email mà Tuấn chọn.
- **Đi ra**: mọi lệnh gửi qua topic `*.send.requested` → `worker` kiểm tra đồng ý theo kênh (M13), rate limit theo tenant/nhà cung cấp, rồi gọi adapter. Nhờ vậy gửi hàng loạt (chiến dịch email/SMS) không làm nghẽn API.
- **Đi vào**: webhook vào `ingest` theo đường dẫn `/hooks/{kind}/{adapter}/{tenantKey}`, xác minh chữ ký theo adapter, đẩy Kafka.
- **Đối tác tự viết adapter**: bộ interface + webhook công khai có tài liệu OpenAPI; adapter bên thứ ba đóng gói như package npm theo SDK.

---

## 12. Bảo mật

- **Xác thực**: Keycloak (Apache-2.0, OIDC), mỗi tenant là một organization; SSO doanh nghiệp (SAML/OIDC) ở GĐ2; MFA cho quản trị.
- **Phân quyền**: RBAC theo vai trò + ABAC theo chi nhánh/nhóm/chủ sở hữu bản ghi; kiểm tra ở lớp application và RLS ở DB.
- **Secret**: HashiCorp Vault hoặc OpenBao (MPL) qua External Secrets Operator; không để secret trong env file của image.
- **Mã hóa**: TLS mọi kết nối (kể cả nội bộ, mTLS qua service mesh tùy chọn); at-rest ở đĩa; mã hóa cấp trường cho dữ liệu nhạy cảm (số tài khoản, CCCD).
- **Webhook**: xác minh chữ ký từng nhà cung cấp, chống phát lại (timestamp + nonce).
- **Chuỗi cung ứng**: image tối giản (distroless), quét Trivy, SBOM, ký image (cosign), Renovate cập nhật dependency.
- **Audit**: mọi hành động của người và agent ghi `audit.event` (ai, khi nào, tenant, đối tượng, trước/sau); giữ tối thiểu 5 năm cho sự cố dữ liệu.
- **PDPL**: đồng ý theo kênh trước khi gửi; DSR (xem/sửa/xóa/rút đồng ý) chạy như workflow có hạn; xóa dữ liệu lan sang OpenSearch, S3, ClickHouse qua sự kiện `compliance.erasure.requested`.

---

## 13. Triển khai trên Kubernetes

```mermaid
flowchart TB
  subgraph K8s["Cụm Kubernetes · 3 zone"]
    subgraph nsApp["namespace: crm-app"]
      web; api; realtime; ingest; worker; agent; llmgw["llm-gateway"]; scheduler
    end
    subgraph nsData["namespace: crm-data (operator)"]
      pg["Citus (StackGres/Patroni hoặc DB managed)"]; kafka["Kafka (Strimzi)"]; valkey["Valkey Cluster"]; os["OpenSearch (operator)"]
    end
    subgraph nsPlat["namespace: platform"]
      ingress["Ingress NGINX / Gateway API"]; kc["Keycloak"]; vault["Vault / OpenBao"]; obs["Prometheus, Grafana, Loki, Tempo"]; keda["KEDA"]; argocd["Argo CD"]
    end
  end
  ingress --> web & api & realtime & ingest
```

- **Docker**: mỗi app một Dockerfile đa tầng (build bằng pnpm/Turborepo prune, chạy trên distroless Node LTS), image gắn tag theo commit SHA.
- **Helm**: umbrella chart `agentic-crm` + chart con cho từng app; `values-saas.yaml`, `values-onprem.yaml`, `values-dev.yaml`. Dữ liệu (PG, Kafka, Valkey, OpenSearch) cài bằng operator hoặc trỏ tới dịch vụ managed qua values.
- **Phân bố**: `topologySpreadConstraints` theo zone, `PodDisruptionBudget` (minAvailable 2), `podAntiAffinity` cho các bản sao DB/broker.
- **Tự giãn**: HPA (CPU, RPS qua Prometheus adapter) cho `api`, `web`, `realtime`, `ingest`, `llm-gateway`; KEDA theo consumer lag Kafka cho `worker`, `agent`; Cluster Autoscaler thêm node.
- **Sức khỏe**: readiness kiểm tra DB/Kafka; liveness đơn giản; graceful shutdown (drain consumer, đóng WebSocket có thông báo).
- **GitOps**: Argo CD đồng bộ Helm release từ repo cấu hình; rollout canary bằng Argo Rollouts cho `api` và `agent`.
- **On-premise**: cùng chart, thay object storage bằng Ceph RGW hoặc MinIO, LLM trỏ vào endpoint nội bộ của khách.

### 13.1 Môi trường dev

`docker compose up` chạy: PostgreSQL + Citus (1 coordinator, 2 worker), Kafka (KRaft, 1 broker), Valkey, OpenSearch, Keycloak, MinIO, Mailpit (bắt email), mock server cho Zalo/Facebook/thanh toán/SMS/tổng đài, và các app ở chế độ watch.

---

## 14. HA và phục hồi

| Sự cố | Hệ thống phản ứng | Ảnh hưởng người dùng |
| --- | --- | --- |
| Mất 1 pod ứng dụng | K8s khởi động lại, LB bỏ pod lỗi | Không |
| Mất 1 node | Pod chuyển sang node khác, bản sao ở zone khác vẫn phục vụ | Không |
| Mất 1 zone | Mỗi dịch vụ còn ≥ 2 bản sao; PG standby lên primary (< 30 giây); Kafka còn 2/3 broker (đủ min.insync); Valkey replica lên master | Vài giây lỗi tạm, client tự thử lại |
| PG primary hỏng | Patroni/operator failover sang standby đồng bộ, không mất giao dịch đã commit | < 30 giây ghi bị chặn |
| Kafka broker hỏng | Leader partition chuyển broker khác | Không |
| Nhà cung cấp LLM sập | Circuit breaker, chuyển provider dự phòng; hết dự phòng thì chuyển hội thoại cho người | Agent chậm hoặc chuyển người |
| Zalo/Facebook/thanh toán gửi webhook trùng hoặc trễ | Idempotency theo mã sự kiện của nhà cung cấp | Không |
| Mất cả vùng (DR) | Khôi phục ở vùng 2 từ WAL + base backup (pgBackRest/WAL-G), Kafka MirrorMaker 2, S3 replication | RTO ≤ 4 giờ, RPO ≤ 1 phút |

Diễn tập: mỗi quý tắt 1 zone trên môi trường staging (chaos test) và khôi phục DR từ backup.

---

## 15. Scale out và scale up

### 15.1 Cell

- Một cell phục vụ khoảng 10.000 tenant (con số sẽ hiệu chỉnh sau load test). 50.000 tenant ≈ 5–6 cell.
- `control-plane` giữ bảng `tenant → cell`; DNS/ingress định tuyến theo subdomain `{tenant}.crm…` hoặc header sau đăng nhập.
- Chuyển tenant giữa cell: chụp dữ liệu tenant (logical replication theo `tenant_id`), đồng bộ tăng dần, khóa ghi vài giây, đổi định tuyến.

### 15.2 Trong một cell

| Tầng | Scale out | Scale up |
| --- | --- | --- |
| Dịch vụ ứng dụng | Thêm pod (HPA/KEDA), thêm node (autoscaler) | Tăng request/limit CPU-RAM |
| PostgreSQL + Citus | Thêm worker node, `citus_rebalance_start()` trực tuyến; read replica cho báo cáo | Nâng node lăn bánh: nâng standby → failover → nâng node cũ |
| Kafka | Thêm broker, tăng partition, chạy reassign | Nâng broker lần lượt |
| Valkey | Thêm shard, resharding trực tuyến | Nâng node lần lượt |
| OpenSearch | Thêm data node, index theo thời gian/tenant lớn | Nâng node lần lượt |

### 15.3 Chống "hàng xóm ồn ào"

Rate limit theo tenant ở API và ở từng loại job; ngân sách token LLM theo tenant; topic chiến dịch tách riêng để gửi hàng loạt không chiếm chỗ tin nhắn hội thoại; tenant lớn tách shard hoặc cell.

### 15.4 Ước lượng ban đầu (cần load test xác nhận)

| Chỉ số | Mỗi cell | 5 cell |
| --- | --- | --- |
| Tenant | 10.000 | 50.000 |
| Request API đỉnh | 1.000/s | 5.000/s |
| Tin nhắn/ngày | 4 triệu | 20 triệu |
| WebSocket đồng thời | 20.000 | 100.000 |
| Dung lượng PG (2 năm) | ~2–3 TB | ~10–15 TB |

---

## 16. Quan sát và vận hành

- **OpenTelemetry** cho trace xuyên `ingest → Kafka → worker → agent → llm-gateway`; `trace_id` nằm trong envelope sự kiện.
- **Metric**: Prometheus + Grafana; dashboard theo SLO (khả dụng, p95 API, độ trễ agent, consumer lag, lỗi adapter, chi phí LLM).
- **Log**: JSON có `tenant_id`, `trace_id`; Loki; PII không vào log.
- **Lỗi**: Sentry (self-host được).
- **Cảnh báo**: theo burn rate của SLO, không theo từng ngưỡng rời rạc.
- **Runbook**: failover DB, thêm broker, thêm cell, chuyển tenant, xoay vòng secret, khôi phục DR.

---

## 17. CI/CD

1. PR: lint, typecheck, unit test, integration test (Testcontainers: PG/Citus, Kafka, Valkey), build image, quét Trivy, eval agent (với `mock` + `openai-compatible`).
2. Merge `main`: build + đẩy image, cập nhật values ở repo GitOps cho staging, chạy E2E (Playwright) trên staging.
3. Hằng tuần: load test k6 trên staging, báo cáo xu hướng.
4. Production: Argo Rollouts canary 10% → 50% → 100% theo SLO; migration DB chạy trước theo expand/contract.

---

## 18. Giấy phép thành phần mã nguồn mở

| Thành phần | Giấy phép | Ghi chú |
| --- | --- | --- |
| NestJS, Vite, React, Ant Design, Prisma, Socket.IO | MIT | |
| PostgreSQL | PostgreSQL License | |
| Citus | AGPL-3.0 | Dùng nguyên bản như máy chủ DB, không sửa |
| Apache Kafka, Strimzi, Apicurio, Debezium | Apache-2.0 | |
| Valkey | BSD-3-Clause | Thay Redis |
| OpenSearch | Apache-2.0 | |
| Keycloak | Apache-2.0 | |
| OpenBao / Vault | MPL-2.0 / BUSL | Ưu tiên OpenBao nếu cần giấy phép mở |
| Prometheus, Grafana, Loki, Tempo | Apache-2.0 / AGPL-3.0 (Grafana, Loki, Tempo) | Dùng nguyên bản |
| MinIO | AGPL-3.0 | Chỉ dùng cho on-prem/dev; có thể thay bằng Ceph RGW |

Cần pháp chế xác nhận trước khi bán SaaS; các thành phần AGPL đều dùng như dịch vụ riêng, không sửa mã.

---

## 19. Ánh xạ tới lộ trình MVP

| Chặng | Phần kiến trúc được dựng |
| --- | --- |
| 0 (tuần 1–3) | Monorepo, Dockerfile, docker-compose, Helm chart, cụm K8s 3 zone, Citus + Kafka + Valkey + OpenSearch + Keycloak, tenant context + RLS, outbox, CI |
| 1 (tuần 4–7) | Context Customer, Sales, Commerce, Work; CDC → OpenSearch; timeline |
| 2 (tuần 8–11) | `ingest`, Integration Hub + adapter MVP, `realtime`, Payment |
| 3 (tuần 12–15) | `llm-gateway` (openai-compatible, khung vnpt, BYO), `agent` + tool registry + duyệt, eval, load test, chaos test |

---

## 20. Quyết định kiến trúc (ADR)

| # | Quyết định | Lý do | Trạng thái |
| --- | --- | --- | --- |
| ADR-001 | Tự build lõi CRM, không fork Twenty/Odoo | Kiến trúc Kafka + shard + cell khác xa các CRM OSS; tránh AGPL lên mã sản phẩm | Đã chốt 04/12 |
| ADR-002 | TypeScript toàn bộ (NestJS + Next.js), monorepo | Chia sẻ kiểu FE/BE, một ngôn ngữ cho đội | Đề xuất |
| ADR-003 | Kafka là xương sống sự kiện, outbox + idempotent consumer | Yêu cầu bắt buộc; không mất webhook; scale theo partition | Đã chốt 04/12 |
| ADR-004 | Docker + Kubernetes + Helm cho mọi môi trường | Yêu cầu bắt buộc; một bộ cài cho SaaS và on-prem | Đã chốt 04/12 |
| ADR-005 | PostgreSQL + Citus, phân tán theo `tenant_id`, RLS | Scale out dữ liệu mà vẫn SQL/transaction | Đề xuất |
| ADR-006 | Cell-based: N cell + control plane | Giới hạn phạm vi sự cố, scale tới 50.000 tenant | Đề xuất |
| ADR-007 | LLM Gateway + adapter; agent trung lập model; khung adapter VNPT | Không phụ thuộc một LLM; VNPT chưa có API | Đã chốt 04/12 |
| ADR-008 | Integration Hub với interface chuẩn theo loại kênh | Tổng đài/SMS/email "chìa sẵn", nhà cung cấp là adapter | Đã chốt 04/12 |
| ADR-009 | Valkey thay Redis | Giấy phép mở, tương thích Redis | Đề xuất |
| ADR-010 | Keycloak cho xác thực | Không tự viết auth; SSO, MFA sẵn | Đề xuất |

Chi tiết từng ADR sẽ tách thành file `docs/adr/NNN-*.md` khi tạo repo.

---

## 21. Câu hỏi mở

1. Hạ tầng SaaS: VNPT Cloud hay cloud khác tại Việt Nam? Có dịch vụ PostgreSQL/Kafka managed không, hay tự vận hành bằng operator?
2. Nhà cung cấp tổng đài, SMS brandname, email mà Tuấn muốn ưu tiên cho GĐ2.
3. Có khách on-premise ngay từ đầu không (ảnh hưởng thứ tự làm Helm values on-prem)?
4. Ngưỡng 10.000 tenant/cell sẽ hiệu chỉnh sau load test ở chặng 3.
