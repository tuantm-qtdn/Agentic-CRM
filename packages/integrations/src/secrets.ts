import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Secret tích hợp do chủ cửa hàng nhập (Client ID, Secret Token...) được mã hóa AES-256-GCM trước khi lưu DB.
 * Khóa chính đặt ở biến môi trường INTEGRATION_SECRET_KEY (32 byte, base64); DB và bản sao lưu chỉ thấy bản mã.
 */
const VERSION = 'v1';

function masterKey(raw = process.env.INTEGRATION_SECRET_KEY): Buffer {
  if (!raw) throw new Error('Máy chủ chưa cấu hình INTEGRATION_SECRET_KEY nên chưa lưu được secret tích hợp');
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('INTEGRATION_SECRET_KEY phải là 32 byte mã hóa base64');
  return key;
}

export const secretKeyConfigured = () => {
  try { masterKey(); return true; } catch { return false; }
};

/** Mã hóa bộ secret; `aad` gắn bản mã với tenant và adapter để không chép được sang chỗ khác. */
export function sealSecrets(secrets: Record<string, string>, aad: string, rawKey?: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', masterKey(rawKey), iv);
  c.setAAD(Buffer.from(aad));
  const data = Buffer.concat([c.update(JSON.stringify(secrets), 'utf8'), c.final()]);
  return [VERSION, iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join('.');
}

export function openSecrets(sealed: string, aad: string, rawKey?: string): Record<string, string> {
  const [v, iv, tag, data] = sealed.split('.');
  if (v !== VERSION || !iv || !tag || !data) throw new Error('Secret tích hợp hỏng định dạng');
  const d = createDecipheriv('aes-256-gcm', masterKey(rawKey), Buffer.from(iv, 'base64'));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8'));
}

/** Gợi ý hiển thị: chỉ 4 ký tự cuối của mỗi secret. */
export const secretHint = (secrets: Record<string, string>) =>
  Object.entries(secrets).filter(([, v]) => v).map(([k, v]) => `${k}: …${v.slice(-4)}`).join(', ');
