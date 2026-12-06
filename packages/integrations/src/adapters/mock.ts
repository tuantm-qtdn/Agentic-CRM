import { randomUUID } from 'node:crypto';
import type {
  AdapterContext, Attachment, ChatChannel, MessageKind, SeenEvent, SendInput, EmailEvent, EmailMessage, EmailProvider, InboundMessage, MessagingProvider, PaymentProvider,
  RawWebhookInput, SmsProvider, SmsStatusEvent, InboundSms, VoiceProvider, CreatePaymentInput, PaymentResult, VoiceEvent,
} from '../types';

/** Adapter giả lập: dùng cho dev, test và demo khi chưa có tài khoản nhà cung cấp thật. */
export interface SentRecord { kind: string; to: string; text: string }

const MOCK_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const MOCK_PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n';

export class MockMessaging implements MessagingProvider {
  readonly kind = 'messaging' as const;
  readonly displayName: string;
  readonly sent: (SentRecord & { attachments?: Attachment[]; humanAgent?: boolean })[] = [];
  /** Đặt chuỗi lỗi để giả lập kênh từ chối gửi (test trạng thái lỗi và gửi lại) */
  failWith: string | null = null;
  constructor(readonly channel: ChatChannel, readonly id = `mock-${channel}`) {
    this.displayName = `Giả lập ${channel}`;
  }
  async send(_ctx: AdapterContext, p: SendInput) {
    if (this.failWith) throw new Error(this.failWith);
    this.sent.push({ kind: this.channel, ...p });
    return { externalMessageId: randomUUID() };
  }
  /** Webhook giả lập: header x-mock-signature = "sai" để thử nhật ký "Sai chữ ký" (M12c) */
  verifyWebhook(_ctx?: AdapterContext, req?: RawWebhookInput): boolean { return req?.headers['x-mock-signature'] !== 'sai'; }
  async check() { return `Giả lập ${this.channel}: luôn sẵn sàng, không gửi tin thật`; }
  /** Tệp giả lập theo mã: "mock-pdf-..." ra PDF nhỏ, "mock-loi-..." báo lỗi, còn lại ra ảnh PNG 1x1 */
  async downloadMedia(_ctx: AdapterContext, mediaId: string) {
    if (mediaId.startsWith('mock-loi')) throw new Error('Kênh giả lập không trả tệp');
    if (mediaId.startsWith('mock-pdf')) return { data: Buffer.from(MOCK_PDF), mime: 'application/pdf', fileName: `${mediaId}.pdf` };
    return { data: Buffer.from(MOCK_PNG, 'base64'), mime: 'image/png', fileName: `${mediaId}.png` };
  }
  parseWebhook(req: RawWebhookInput): InboundMessage[] {
    const b = req.body as { event?: string; userId: string; accountId?: string; messageId?: string; text?: string; name?: string; kind?: MessageKind; attachments?: Attachment[] };
    if (b?.event === 'seen' || !b?.userId) return [];
    return [{
      externalUserId: b.userId, accountExternalId: b.accountId, externalMessageId: b.messageId ?? randomUUID(), text: b.text ?? '', displayName: b.name,
      kind: b.kind ?? b.attachments?.[0]?.type ?? 'text', attachments: b.attachments ?? [], at: new Date().toISOString(),
    }];
  }
  parseSeen(req: RawWebhookInput): SeenEvent[] {
    const b = req.body as { event?: string; userId: string; accountId?: string; messageIds?: string[] };
    return b?.event === 'seen' ? [{ externalUserId: b.userId, accountExternalId: b.accountId, externalMessageIds: b.messageIds ?? [], at: new Date().toISOString() }] : [];
  }
}

export class MockVoice implements VoiceProvider {
  readonly kind = 'voice' as const;
  readonly id = 'mock';
  readonly displayName = 'Tổng đài giả lập';
  readonly calls: { extension: string; to: string; callId: string }[] = [];
  /** Đặt chuỗi lỗi để giả lập tổng đài từ chối gọi */
  failWith: string | null = null;
  async clickToCall(_ctx: AdapterContext, p: { extension: string; to: string }) {
    if (this.failWith) throw new Error(this.failWith);
    const callId = `mock-${randomUUID()}`;
    this.calls.push({ ...p, callId });
    return { callId };
  }
  parseWebhook(req: RawWebhookInput): VoiceEvent[] {
    const list = (Array.isArray(req.body) ? req.body : [req.body]) as VoiceEvent[];
    return list.filter((e) => e?.callId && e.type).map((e) => ({ ...e, at: e.at ?? new Date().toISOString() }));
  }
}

export class MockSms implements SmsProvider {
  readonly kind = 'sms' as const;
  readonly id = 'mock';
  readonly displayName = 'SMS giả lập';
  readonly sent: SentRecord[] = [];
  /** Đặt chuỗi lỗi để giả lập nhà mạng từ chối gửi */
  failWith: string | null = null;
  async send(_ctx: AdapterContext, p: { to: string; text: string }) {
    if (this.failWith) throw new Error(this.failWith);
    this.sent.push({ kind: 'sms', to: p.to, text: p.text });
    return { messageId: `mock-${randomUUID()}` };
  }
  parseWebhook(req: RawWebhookInput): SmsStatusEvent[] {
    const list = (Array.isArray(req.body) ? req.body : [req.body]) as Partial<SmsStatusEvent & { type: string }>[];
    return list.filter((b) => b?.messageId && b.status && b.type !== 'inbound').map((b) => ({ messageId: b.messageId!, status: b.status!, error: b.error, at: b.at ?? new Date().toISOString() }));
  }
  parseInbound(req: RawWebhookInput): InboundSms[] {
    const list = (Array.isArray(req.body) ? req.body : [req.body]) as { type?: string; from?: string; text?: string; at?: string }[];
    return list.filter((b) => b?.type === 'inbound' && b.from).map((b) => ({ from: b.from!, text: b.text ?? '', at: b.at ?? new Date().toISOString() }));
  }
}

export class MockEmail implements EmailProvider {
  readonly kind = 'email' as const;
  readonly id = 'mock';
  readonly displayName = 'Email giả lập';
  readonly sent: EmailMessage[] = [];
  failWith: string | null = null;
  async send(_ctx: AdapterContext, msg: EmailMessage) {
    if (this.failWith) throw new Error(this.failWith);
    this.sent.push(msg);
    return { messageId: `mock-${randomUUID()}` };
  }
  parseWebhook(req: RawWebhookInput): EmailEvent[] {
    const list = (Array.isArray(req.body) ? req.body : [req.body]) as Partial<EmailEvent>[];
    return list.filter((b) => b?.messageId && b.type).map((b) => ({ messageId: b.messageId!, type: b.type!, error: b.error, at: b.at ?? new Date().toISOString() }));
  }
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
