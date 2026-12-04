# ADR-0002: LLM Gateway không phụ thuộc nhà cung cấp

- Trạng thái: Đã chấp nhận (04/12/2026)
- Quyết định: mọi lời gọi LLM đi qua `@crm/llm` (LlmGateway): che PII → định tuyến 3 cấp (hệ thống/gói/tenant) → chuỗi dự phòng + circuit breaker → đếm token.
- Provider: `openai-compatible` (phủ vLLM, Ollama, nhà cung cấp thương mại và BYO LLM của khách), `vnpt` (khung chờ API chính thức), `mock` (test, demo).
- Hệ quả: agent không biết đang chạy trên LLM nào; thêm nhà cung cấp mới chỉ cần một adapter.
