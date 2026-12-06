import { timingSafeEqual } from 'node:crypto';

const safeEqual = (a: string | undefined, b: string) => { if (!a) return false; const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/**
 * Ai được gọi LLM Gateway: có LLM_GATEWAY_TOKEN thì header phải là `Bearer <token>` (so sánh hằng thời gian);
 * chưa đặt khóa thì chỉ môi trường dev (máy lập trình, compose) được gọi, các môi trường khác từ chối.
 */
export function gatewayAuthorized(appEnv: string | undefined, token: string | undefined, authorization: string | undefined): boolean {
  if (token) return safeEqual(authorization, `Bearer ${token}`);
  return (appEnv ?? 'dev') === 'dev';
}
