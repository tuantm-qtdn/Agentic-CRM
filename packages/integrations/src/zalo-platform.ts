import type { AdapterContext, RawWebhookInput } from './types';

export const ZALO_PLATFORM_ADAPTER = 'zalo-oa-shared';

/** Khóa ứng dụng do VNPT quản lý trên API, ingest và worker trong cùng môi trường. */
export function zaloPlatformContext(tenantId: string): AdapterContext | null {
  const appId = process.env.ZALO_PLATFORM_APP_ID?.trim();
  const appSecret = process.env.ZALO_PLATFORM_APP_SECRET?.trim();
  const oaSecretKey = process.env.ZALO_PLATFORM_WEBHOOK_SECRET?.trim();
  if (!appId || !/^\d{1,30}$/.test(appId) || !appSecret || !oaSecretKey) return null;
  return { tenantId, settings: { appId }, secrets: { appSecret, oaSecretKey } };
}

/** Chỉ định tuyến các sự kiện hội thoại đã hỗ trợ. recipient.id là OA nhận tin. */
export function zaloConversationRecipient(raw: RawWebhookInput): string | null {
  const body = raw.body as { event_name?: unknown; recipient?: { id?: unknown } } | null;
  const event = body?.event_name;
  if (typeof event !== 'string' || (!event.startsWith('user_send_') && event !== 'user_seen_message') || event.startsWith('user_send_group')) return null;
  const id = body?.recipient?.id;
  return typeof id === 'string' && /^\d{1,30}$/.test(id) ? id : null;
}
