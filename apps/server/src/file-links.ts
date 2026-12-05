import { createHmac } from 'node:crypto';
import { fileLinkToken } from '@crm/domain';
import type { AppConfig } from '@crm/nest-common';
import { API_PREFIX } from './api/openapi.js';

/** Khóa ký link tệp công khai: dẫn xuất từ INTEGRATION_SECRET_KEY (hoặc khóa hủy nhận tin/dev khi chưa có), không dùng trực tiếp khóa gốc. */
export function fileLinkSecret(cfg: AppConfig): string | null {
  const root = process.env.INTEGRATION_SECRET_KEY ?? cfg.UNSUBSCRIBE_SECRET ?? cfg.AUTH_DEV_SECRET;
  return root ? createHmac('sha256', root).update('crm-file-link-v1').digest('base64url') : null;
}

/** Link công khai (mặc định 30 ngày) để kênh chat tải tệp nhân viên gửi cho khách. */
export function publicFileUrl(cfg: AppConfig, tenantId: string, a: { id: string; file_name: string }, ttlDays = 30) {
  const secret = fileLinkSecret(cfg);
  if (!secret) throw new Error('Máy chủ chưa có khóa ký link tệp (INTEGRATION_SECRET_KEY)');
  const token = fileLinkToken(secret, tenantId, a.id, new Date(Date.now() + ttlDays * 86_400_000));
  return `${cfg.PUBLIC_BASE_URL.replace(/\/$/, '')}/${API_PREFIX}/public/files/${token}/${encodeURIComponent(a.file_name)}`;
}
