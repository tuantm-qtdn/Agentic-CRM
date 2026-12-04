import { randomUUID } from 'node:crypto';
import type {
  AdapterContext, EmailMessage, EmailProvider, InboundMessage, MessagingProvider, PaymentProvider,
  RawWebhookInput, SmsProvider, VoiceProvider, CreatePaymentInput, PaymentResult, VoiceEvent,
} from '../types';

/** Adapter giả lập: dùng cho dev, test và demo khi chưa có tài khoản nhà cung cấp thật. */
export interface SentRecord { kind: string; to: string; text: string }

export class MockMessaging implements MessagingProvider {
  readonly kind = 'messaging' as const;
  readonly displayName: string;
  readonly sent: SentRecord[] = [];
  constructor(readonly channel: 'zalo' | 'messenger' | 'webchat', readonly id = `mock-${channel}`) {
    this.displayName = `Giả lập ${channel}`;
  }
  async send(_ctx: AdapterContext, p: { to: string; text: string }) {
    this.sent.push({ kind: this.channel, ...p });
    return { externalMessageId: randomUUID() };
  }
  verifyWebhook(): boolean { return true; }
  parseWebhook(req: RawWebhookInput): InboundMessage[] {
    const b = req.body as { userId: string; messageId?: string; text: string; name?: string };
    return [{ externalUserId: b.userId, externalMessageId: b.messageId ?? randomUUID(), text: b.text, displayName: b.name, at: new Date().toISOString() }];
  }
}

export class MockVoice implements VoiceProvider {
  readonly kind = 'voice' as const;
  readonly id = 'mock';
  readonly displayName = 'Tổng đài giả lập';
  async clickToCall() { return { callId: randomUUID() }; }
  parseWebhook(req: RawWebhookInput): VoiceEvent[] { return [req.body as VoiceEvent]; }
}

export class MockSms implements SmsProvider {
  readonly kind = 'sms' as const;
  readonly id = 'mock';
  readonly displayName = 'SMS giả lập';
  readonly sent: SentRecord[] = [];
  async send(_ctx: AdapterContext, p: { to: string; text: string }) {
    this.sent.push({ kind: 'sms', ...p });
    return { messageId: randomUUID() };
  }
  parseWebhook() { return []; }
}

export class MockEmail implements EmailProvider {
  readonly kind = 'email' as const;
  readonly id = 'mock';
  readonly displayName = 'Email giả lập';
  readonly sent: EmailMessage[] = [];
  async send(_ctx: AdapterContext, msg: EmailMessage) {
    this.sent.push(msg);
    return { messageId: randomUUID() };
  }
  parseWebhook() { return []; }
}

export class MockPayment implements PaymentProvider {
  readonly kind = 'payment' as const;
  readonly id = 'mock';
  readonly displayName = 'Thanh toán giả lập';
  async createPayment(_ctx: AdapterContext, input: CreatePaymentInput) {
    return { payUrl: `https://pay.mock.local/${input.orderCode}?amount=${input.amountVnd}` };
  }
  verifyWebhook(_ctx: AdapterContext, req: RawWebhookInput): PaymentResult | null {
    // Giả lập cả hai kiểu: cổng có mã đơn, và tiền về tài khoản (chỉ có nội dung chuyển khoản)
    const b = req.body as PaymentResult;
    if (!b?.providerTxnId || typeof b.amountVnd !== 'number') return null;
    return { ...b, success: b.success ?? true };
  }
}
