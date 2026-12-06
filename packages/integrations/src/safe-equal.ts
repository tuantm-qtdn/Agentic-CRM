import { timingSafeEqual } from 'node:crypto';

/** So sánh chuỗi bí mật (token, chữ ký) theo thời gian hằng định; thiếu một bên thì là sai. */
export function safeEqual(a: string | undefined | null, b: string | undefined | null): boolean {
  if (!a || !b) return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
