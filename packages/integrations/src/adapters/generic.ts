import { randomUUID } from 'node:crypto';
import type {
  AdapterContext, EmailMessage, EmailProvider, RawWebhookInput, SmsProvider, SmsStatusEvent, VoiceEvent, VoiceProvider,
} from '../types';

/**
 * SMS qua HTTP chung: POST JSON tới settings.endpoint, khóa trong secrets.apiKey.
 * Dùng được với đa số nhà cung cấp SMS brandname có API REST; adapter riêng sẽ làm ở GĐ2.
 */
export class GenericHttpSms implements SmsProvider {
  readonly kind = 'sms' as const;
  readonly id = 'generic-http';
  readonly displayName = 'SMS qua HTTP (chung)';

  async send(ctx: AdapterContext, p: { to: string; text: string; brandname?: string; templateId?: string }) {
    const f = ctx.fetch ?? fetch;
    const res = await f(String(ctx.settings.endpoint), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${ctx.secrets.apiKey}` },
      body: JSON.stringify({ to: p.to, text: p.text, brandname: p.brandname ?? ctx.settings.brandname, templateId: p.templateId }),
    });
    if (!res.ok) throw new Error(`Gửi SMS lỗi HTTP ${res.status}`);
    const body = (await res.json().catch(() => ({}))) as { messageId?: string; id?: string };
    return { messageId: body.messageId ?? body.id ?? randomUUID() };
  }

  parseWebhook(req: RawWebhookInput): SmsStatusEvent[] {
    const b = req.body as { messageId: string; status: SmsStatusEvent['status'] };
    return b?.messageId ? [{ messageId: b.messageId, status: b.status, at: new Date().toISOString() }] : [];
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

  parseWebhook(req: RawWebhookInput): VoiceEvent[] {
    const b = req.body as Partial<VoiceEvent>;
    if (!b?.callId || !b.type) return [];
    return [{ type: b.type, callId: b.callId, from: b.from ?? '', to: b.to ?? '', extension: b.extension, durationSec: b.durationSec, recordingUrl: b.recordingUrl, at: b.at ?? new Date().toISOString() }];
  }
}

/** Email qua SMTP (nodemailer). */
export class SmtpEmail implements EmailProvider {
  readonly kind = 'email' as const;
  readonly id = 'smtp';
  readonly displayName = 'Email SMTP';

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
      headers: { 'List-Unsubscribe': String(ctx.settings.unsubscribeUrl ?? '') },
    });
    return { messageId: String(info.messageId) };
  }

  parseWebhook() { return []; }
}
