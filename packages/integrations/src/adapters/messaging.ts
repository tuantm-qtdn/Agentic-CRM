import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AdapterContext, InboundMessage, MessagingProvider, RawWebhookInput } from '../types';

/**
 * Zalo OA: gửi tin tư vấn qua OpenAPI. URL và định dạng lấy từ settings để cập nhật theo tài liệu Zalo mà không sửa code.
 * Lưu ý chính sách: OpenAPI chỉ gửi tin tư vấn trong 7 ngày kể từ tương tác cuối (xem canSendZaloConsultation).
 */
export const ZALO_OPENAPI_WINDOW_DAYS = 7;
export const ZALO_FREE_WINDOW_HOURS = 48;

export function canSendZaloConsultation(lastUserInteraction: Date, now = new Date()): { allowed: boolean; free: boolean } {
  const hours = (now.getTime() - lastUserInteraction.getTime()) / 3600_000;
  return { allowed: hours <= ZALO_OPENAPI_WINDOW_DAYS * 24, free: hours <= ZALO_FREE_WINDOW_HOURS };
}

export class ZaloOaMessaging implements MessagingProvider {
  readonly kind = 'messaging' as const;
  readonly channel = 'zalo' as const;
  readonly id = 'zalo-oa';
  readonly displayName = 'Zalo OA';

  async send(ctx: AdapterContext, p: { to: string; text: string }) {
    const f = ctx.fetch ?? fetch;
    const url = String(ctx.settings.sendUrl ?? 'https://openapi.zalo.me/v3.0/oa/message/cs');
    const res = await f(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', access_token: ctx.secrets.accessToken },
      body: JSON.stringify({ recipient: { user_id: p.to }, message: { text: p.text } }),
    });
    const body = (await res.json()) as { error?: number; message?: string; data?: { message_id?: string } };
    if (!res.ok || (body.error && body.error !== 0)) throw new Error(`Zalo OA lỗi: ${body.message ?? res.status}`);
    return { externalMessageId: body.data?.message_id ?? '' };
  }

  /** Kiểm tra chữ ký webhook theo cấu hình (thuật toán đối chiếu tài liệu Zalo khi tích hợp thật). */
  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput): boolean {
    const sig = req.headers['x-zevent-signature'];
    if (!sig || !req.rawBody) return false;
    const expected = createHmac('sha256', ctx.secrets.oaSecretKey ?? '').update(req.rawBody).digest('hex');
    const a = Buffer.from(sig.replace(/^mac=/, ''));
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  parseWebhook(req: RawWebhookInput): InboundMessage[] {
    const b = req.body as { event_name?: string; sender?: { id: string }; message?: { msg_id: string; text?: string }; timestamp?: string };
    if (b?.event_name !== 'user_send_text' || !b.sender || !b.message) return [];
    return [{
      externalUserId: b.sender.id,
      externalMessageId: b.message.msg_id,
      text: b.message.text ?? '',
      at: b.timestamp ? new Date(Number(b.timestamp)).toISOString() : new Date().toISOString(),
    }];
  }
}

/** Facebook Messenger qua Graph API Send API. */
export class MessengerMessaging implements MessagingProvider {
  readonly kind = 'messaging' as const;
  readonly channel = 'messenger' as const;
  readonly id = 'facebook';
  readonly displayName = 'Facebook Messenger';

  async send(ctx: AdapterContext, p: { to: string; text: string }) {
    const f = ctx.fetch ?? fetch;
    const version = String(ctx.settings.graphVersion ?? 'v23.0');
    const res = await f(`https://graph.facebook.com/${version}/me/messages?access_token=${encodeURIComponent(ctx.secrets.pageAccessToken)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ recipient: { id: p.to }, messaging_type: 'RESPONSE', message: { text: p.text } }),
    });
    const body = (await res.json()) as { message_id?: string; error?: { message: string } };
    if (!res.ok || body.error) throw new Error(`Messenger lỗi: ${body.error?.message ?? res.status}`);
    return { externalMessageId: body.message_id ?? '' };
  }

  /** X-Hub-Signature-256 = sha256=HMAC(appSecret, rawBody). */
  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput): boolean {
    const sig = req.headers['x-hub-signature-256'];
    if (!sig || !req.rawBody) return false;
    const expected = 'sha256=' + createHmac('sha256', ctx.secrets.appSecret ?? '').update(req.rawBody).digest('hex');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  parseWebhook(req: RawWebhookInput): InboundMessage[] {
    const b = req.body as { entry?: { messaging?: { sender: { id: string }; timestamp: number; message?: { mid: string; text?: string } }[] }[] };
    const out: InboundMessage[] = [];
    for (const e of b?.entry ?? []) {
      for (const m of e.messaging ?? []) {
        if (m.message?.text) out.push({ externalUserId: m.sender.id, externalMessageId: m.message.mid, text: m.message.text, at: new Date(m.timestamp).toISOString() });
      }
    }
    return out;
  }
}
