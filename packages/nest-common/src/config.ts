import { z } from 'zod';

/**
 * Môi trường:
 *  - dev: máy lập trình viên / CI. Có đăng nhập dev, seed dữ liệu demo.
 *  - demo: bản trình diễn công khai (Render + Supabase). Như staging nhưng cho đăng nhập demo.
 *  - staging: kiểm thử trước khi phát hành, cấu hình giống production, dữ liệu giả.
 *  - production: thật. Bắt buộc OIDC, không đăng nhập dev, không seed, CORS liệt kê rõ, metrics có khóa.
 */
export const AppEnvs = ['dev', 'demo', 'staging', 'production'] as const;
export type AppEnv = (typeof AppEnvs)[number];

/** Cấu hình chung cho mọi dịch vụ, đọc từ biến môi trường (12-factor). */
const Schema = z.object({
  APP_ENV: z.enum(AppEnvs).default('dev'),
  PORT: z.coerce.number().int().default(3000),
  DATABASE_URL: z.string().min(1, 'Thiếu DATABASE_URL'),
  CORS_ORIGINS: z.string().default('*'),
  AUTH_DEV_SECRET: z.string().optional(),
  OIDC_ISSUER: z.string().optional(),
  OIDC_JWKS_URL: z.string().optional(),
  OIDC_AUDIENCE: z.string().optional(),
  /** Chạy kèm worker + agent + outbox relay trong cùng tiến trình (Render/Supabase demo, không Kafka). */
  EMBED_WORKERS: z.enum(['true', 'false']).default('false'),
  PUBLIC_BASE_URL: z.string().default('http://localhost:3000'),
  SEED_DEMO: z.enum(['true', 'false']).default('false'),
  METRICS_TOKEN: z.string().optional(),
  /** Kho tệp đính kèm: db (Postgres, demo) hoặc s3 (S3/MinIO/Supabase Storage). */
  FILE_STORE: z.enum(['db', 's3']).default('db'),
  /** Cho người dùng tự đăng ký cửa hàng trên giao diện (M1 Q1: ẩn sau cờ). API cho hệ thống ngoài luôn bật, dùng khóa dịch vụ. */
  SELF_SIGNUP: z.enum(['true', 'false']).default('false'),
  /** Khóa ký link hủy nhận tin trong email/SMS (M13). Không đặt thì dùng AUTH_DEV_SECRET (chỉ dev/demo). */
  UNSUBSCRIBE_SECRET: z.string().min(16).optional(),
  /** Địa chỉ giao diện web (để tạo link hủy nhận tin). */
  WEB_BASE_URL: z.string().default('http://localhost:5173'),
  /** Phiên bản và mã commit đang chạy (CI/Render điền). */
  APP_VERSION: z.string().default('0.0.0-dev'),
  GIT_COMMIT: z.string().optional(),
  /** Dịch vụ chạy trong tiến trình (api, ingest, realtime, llm-gateway | all). */
  SERVICES: z.string().default('all'),
  /** Khóa gọi LLM Gateway (/v1/chat): bắt buộc ngoài dev khi chạy dịch vụ llm-gateway. */
  LLM_GATEWAY_TOKEN: z.string().optional(),
});
export type AppConfig = z.infer<typeof Schema>;

/** Kiểm cấu hình theo môi trường; trả danh sách lỗi (rỗng là hợp lệ). Tách riêng để test. */
export function environmentProblems(cfg: AppConfig): string[] {
  const p: string[] = [];
  const strict = cfg.APP_ENV === 'staging' || cfg.APP_ENV === 'production';
  if (!cfg.OIDC_JWKS_URL && !cfg.AUTH_DEV_SECRET) p.push('Cần AUTH_DEV_SECRET (dev/demo) hoặc OIDC_JWKS_URL');
  if (strict && !cfg.OIDC_JWKS_URL) p.push(`${cfg.APP_ENV} bắt buộc đăng nhập OIDC (Keycloak): đặt OIDC_JWKS_URL, OIDC_ISSUER, OIDC_AUDIENCE`);
  if (strict && cfg.AUTH_DEV_SECRET) p.push(`${cfg.APP_ENV} không được bật đăng nhập dev: bỏ AUTH_DEV_SECRET`);
  if (strict && cfg.SEED_DEMO === 'true') p.push(`${cfg.APP_ENV} không được seed dữ liệu demo: bỏ SEED_DEMO`);
  if (strict && !cfg.METRICS_TOKEN) p.push(`${cfg.APP_ENV} cần METRICS_TOKEN để bảo vệ /metrics`);
  if (cfg.APP_ENV === 'production' && cfg.CORS_ORIGINS.split(',').some((o) => o.trim() === '*')) p.push('production phải liệt kê rõ CORS_ORIGINS, không dùng *');
  if (cfg.APP_ENV === 'production' && cfg.FILE_STORE !== 's3') p.push('production lưu tệp đính kèm ở S3: đặt FILE_STORE=s3 và S3_*');
  if (strict && !cfg.UNSUBSCRIBE_SECRET) p.push(`${cfg.APP_ENV} cần UNSUBSCRIBE_SECRET (ít nhất 16 ký tự) để ký link hủy nhận tin`);
  if (cfg.APP_ENV === 'production' && cfg.EMBED_WORKERS === 'true') p.push('production chạy worker riêng: bỏ EMBED_WORKERS');
  const services = cfg.SERVICES.split(',').map((x) => x.trim());
  if (cfg.APP_ENV !== 'dev' && services.includes('llm-gateway') && (cfg.LLM_GATEWAY_TOKEN ?? '').length < 16) {
    p.push(`${cfg.APP_ENV} chạy llm-gateway phải đặt LLM_GATEWAY_TOKEN (ít nhất 16 ký tự), nếu không ai cũng gọi được /v1/chat bằng khóa LLM của cửa hàng`);
  }
  return p;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const cfg = Schema.parse({
    ...env, GIT_COMMIT: env.GIT_COMMIT ?? env.RENDER_GIT_COMMIT,
    PUBLIC_BASE_URL: env.PUBLIC_BASE_URL ?? env.RENDER_EXTERNAL_URL,
  });
  const problems = environmentProblems(cfg);
  if (problems.length) throw new Error(`Cấu hình môi trường ${cfg.APP_ENV} chưa đúng:\n- ${problems.join('\n- ')}`);
  return cfg;
}
