# Hướng dẫn cho Claude/agent khi sửa repo này

- Ngôn ngữ giao tiếp, comment, thông điệp lỗi: tiếng Việt.
- Monorepo pnpm + Turborepo. Node 22, TypeScript 5.9 (ghim, không lên 7). `packages/*` là CommonJS; `apps/server`, `apps/worker`, `packages/nest-common` là ESM (NestJS 12 chỉ có ESM), import tương đối phải có đuôi `.js`.
- Mọi truy vấn nghiệp vụ chạy trong `withTenant(db, tenantId, fn)` (RLS + `SET LOCAL ROLE crm_app`). `withSystem` chỉ cho dịch vụ nội bộ.
- Ghi DB và phát sự kiện trong cùng transaction qua `enqueue` (outbox). Consumer dùng `processOnce` để idempotent.
- Cột jsonb: luôn dùng `json(v)` của `@crm/domain`.
- Giá, tồn kho, số tiền luôn lấy từ DB, không tin client hay LLM.
- Agent tool phải khai báo `risk` và `permission`; chính sách ở `@crm/agent-core` `decide()`.
- Không gọi LLM trực tiếp: đi qua `@crm/llm` (gateway).
- Migration: thêm file mới trong `packages/db/migrations/core`, không sửa file đã phát hành.
- Kiểm tra: `pnpm build && pnpm typecheck && pnpm test` (đặt `TEST_DATABASE_URL` để chạy test DB).
