# ADR-0001: Tự build lõi nghiệp vụ trên hạ tầng mã nguồn mở

- Trạng thái: Đã chấp nhận (04/12/2026)
- Bối cảnh: Cần CRM đa tenant, HA, scale hàng chục nghìn khách/tenant, agent AI là công dân hạng nhất, đặc thù Việt Nam (Zalo, VietQR, hóa đơn điện tử, Luật BVDLCN).
- Phương án đã xét: fork Twenty CRM; dựng trên Odoo/SuiteCRM; tự build lõi trên hạ tầng OSS.
- Quyết định: tự build lõi (TypeScript, NestJS, React; web xem ADR-0004) trên hạ tầng OSS: PostgreSQL/Citus, Kafka, Valkey, OpenSearch, Keycloak, MinIO, Kubernetes.
- Hệ quả: chủ động mô hình dữ liệu đa tenant (tenant_id + RLS), outbox/Kafka từ đầu, agent runtime và LLM Gateway không phụ thuộc nhà cung cấp; đổi lại tốn công xây các màn hình CRM cơ bản.
