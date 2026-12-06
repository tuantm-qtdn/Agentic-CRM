import { randomUUID } from 'node:crypto';
import { safeEqual } from '../safe-equal';
import type {
  AdapterContext, ConfigField, EmailMessage, InboundSms, EmailProvider, RawWebhookInput, SmsProvider, SmsStatusEvent, VoiceEvent, VoiceProvider,
} from '../types';

/**
 * SMS qua HTTP chung: POST JSON tới settings.endpoint, khóa trong secrets.apiKey.
 * Dùng được với đa số nhà cung cấp SMS brandname có API REST; adapter riêng sẽ làm ở GĐ2.
 */
export class GenericHttpSms implements SmsProvider {
  readonly kind = 'sms' as const;
  readonly id = 'generic-http';
  readonly displayName = 'SMS qua HTTP (chung)';
  readonly configFields: ConfigField[] = [
    { key: 'endpoint', label: 'URL API gửi tin của nhà cung cấp', required: true, placeholder: 'https://sms.example.vn/api/send' },
    { key: 'brandname', label: 'Brandname đã đăng ký', required: true, placeholder: 'SHOPABC' },
    { key: 'apiKey', label: 'API key', secret: true, required: true },
    { key: 'webhookToken', label: 'Mã xác thực webhook (header x-webhook-token)', secret: true, required: true },
  ];

  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput): boolean {
    const want = ctx.secrets.webhookToken;
    return safeEqual(req.headers['x-webhook-token'], want);
  }

  async send(ctx: AdapterContext, p: { to: string; text: string; brandname?: string; templateId?: string; unicode?: boolean }) {
    const f = ctx.fetch ?? fetch;
    const res = await f(String(ctx.settings.endpoint), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${ctx.secrets.apiKey}` },
      body: JSON.stringify({ to: p.to, text: p.text, brandname: p.brandname ?? ctx.settings.brandname, templateId: p.templateId, unicode: !!p.unicode }),
    });
    if (!res.ok) throw new Error(`Gửi SMS lỗi HTTP ${res.status}`);
    const body = (await res.json().catch(() => ({}))) as { messageId?: string; id?: string };
    return { messageId: body.messageId ?? body.id ?? randomUUID() };
  }

  /** Báo trạng thái: { messageId, status: sent|delivered|failed, error? } (một hoặc mảng) */
  parseWebhook(req: RawWebhookInput): SmsStatusEvent[] {
    const list = (Array.isArray(req.body) ? req.body : [req.body]) as { messageId?: string; status?: string; error?: string; at?: string; type?: string }[];
    return list.filter((b) => b?.messageId && b.type !== 'inbound' && ['sent', 'delivered', 'failed'].includes(String(b.status)))
      .map((b) => ({ messageId: String(b.messageId), status: b.status as SmsStatusEvent['status'], error: b.error, at: b.at ?? new Date().toISOString() }));
  }

  /** Tin khách nhắn lại: { type: 'inbound', from, text } */
  parseInbound(req: RawWebhookInput): InboundSms[] {
    const list = (Array.isArray(req.body) ? req.body : [req.body]) as { type?: string; from?: string; text?: string; at?: string }[];
    return list.filter((b) => b?.type === 'inbound' && b.from && typeof b.text === 'string').map((b) => ({ from: String(b.from), text: String(b.text), at: b.at ?? new Date().toISOString() }));
  }
}

/** Tổng đài qua SIP/webhook chung: click-to-call gọi settings.callUrl; sự kiện cuộc gọi chuẩn hóa theo VoiceEvent. */
export class GenericWebhookVoice implements VoiceProvider {
  readonly kind = 'voice' as const;
  readonly id = 'generic-sip-webhook';
  readonly displayName = 'Tổng đài SIP/webhook (chung)';

  async clickToCall(ctx: AdapterContext, p: { extension: string; to: string }) {
    const f = ctx.fetch ?? fetch;
    const res = await f(String(ctx.settings.callUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${ctx.secrets.apiKey}` },
      body: JSON.stringify({ extension: p.extension, to: p.to }),
    });
    if (!res.ok) throw new Error(`Click-to-call lỗi HTTP ${res.status}`);
    const body = (await res.json().catch(() => ({}))) as { callId?: string };
    return { callId: body.callId ?? randomUUID() };
  }

  readonly configFields: ConfigField[] = [
    { key: 'callUrl', label: 'URL gọi ra (click-to-call) của tổng đài', required: true, placeholder: 'https://pbx.example.vn/api/call' },
    { key: 'apiKey', label: 'API key tổng đài', secret: true, required: true },
    { key: 'webhookToken', label: 'Mã xác thực webhook (tổng đài gửi trong header x-webhook-token)', secret: true, required: true },
  ];

  /** Bắt buộc header x-webhook-token khớp mã đã cấu hình; chưa cấu hình mã thì từ chối (không nhận webhook ẩn danh). */
  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput): boolean {
    const want = ctx.secrets.webhookToken;
    return safeEqual(req.headers['x-webhook-token'], want);
  }

  /** Nhận một sự kiện hoặc mảng sự kiện theo định dạng VoiceEvent */
  parseWebhook(req: RawWebhookInput): VoiceEvent[] {
    const list = (Array.isArray(req.body) ? req.body : [req.body]) as Partial<VoiceEvent>[];
    return list.filter((b) => b?.callId && b.type && ['started', 'answered', 'ended', 'missed'].includes(b.type)).map((b) => ({
      type: b.type!, callId: String(b.callId), from: String(b.from ?? ''), to: String(b.to ?? ''),
      direction: b.direction === 'outbound' ? 'outbound' : b.direction === 'inbound' ? 'inbound' : undefined,
      extension: b.extension ? String(b.extension) : undefined, durationSec: b.durationSec != null ? Number(b.durationSec) : undefined,
      recordingUrl: b.recordingUrl, at: b.at ?? new Date().toISOString(),
    }));
  }
}

/** Email qua SMTP (nodemailer). */
export class SmtpEmail implements EmailProvider {
  readonly kind = 'email' as const;
  readonly id = 'smtp';
  readonly displayName = 'Email SMTP';
  readonly configFields: ConfigField[] = [
    { key: 'host', label: 'Máy chủ SMTP', required: true, placeholder: 'smtp.example.vn' },
    { key: 'port', label: 'Cổng', placeholder: '587' },
    { key: 'from', label: 'Địa chỉ gửi', required: true, placeholder: 'Shop ABC <cskh@shopabc.vn>' },
    { key: 'user', label: 'Tài khoản SMTP', secret: true },
    { key: 'pass', label: 'Mật khẩu SMTP', secret: true },
  ];

  async send(ctx: AdapterContext, msg: EmailMessage) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const nodemailer = require('nodemailer');
    const transport = nodemailer.createTransport({
      host: String(ctx.settings.host),
      port: Number(ctx.settings.port ?? 587),
      secure: ctx.settings.secure === true,
      auth: ctx.secrets.user ? { user: ctx.secrets.user, pass: ctx.secrets.pass } : undefined,
    });
    const info = await transport.sendMail({
      from: msg.from ?? String(ctx.settings.from),
      to: msg.to,
      subject: msg.subject,
      html: msg.html,
      text: msg.text,
      headers: msg.unsubscribeUrl ? { 'List-Unsubscribe': `<${msg.unsubscribeUrl}>` } : undefined,
    });
    return { messageId: String(info.messageId) };
  }

  parseWebhook() { return []; }
}
