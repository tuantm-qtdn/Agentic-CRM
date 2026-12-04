import { z } from 'zod';

/** Cấu hình chung cho mọi dịch vụ, đọc từ biến môi trường (12-factor). */
const Schema = z.object({
  APP_ENV: z.enum(['dev', 'demo', 'staging', 'production']).default('dev'),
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
});
export type AppConfig = z.infer<typeof Schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const cfg = Schema.parse(env);
  if (cfg.APP_ENV === 'production' && !cfg.OIDC_JWKS_URL) throw new Error('Production bắt buộc OIDC (Keycloak): đặt OIDC_JWKS_URL');
  if (!cfg.OIDC_JWKS_URL && !cfg.AUTH_DEV_SECRET) throw new Error('Cần AUTH_DEV_SECRET (dev/demo) hoặc OIDC_JWKS_URL');
  return cfg;
}
