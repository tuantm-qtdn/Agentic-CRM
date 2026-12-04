/**
 * Integration Hub (M14): interface chuẩn theo loại kênh. Nhà cung cấp cụ thể chỉ là một adapter.
 * Xem docs/ARCHITECTURE.md mục 11.
 */
export type IntegrationKind = 'messaging' | 'voice' | 'sms' | 'email' | 'payment' | 'invoice' | 'commerce';

export interface RawWebhookInput {
  headers: Record<string, string>;
  body: unknown;
  rawBody?: string;
}

export interface AdapterContext {
  tenantId: string;
  settings: Record<string, unknown>;
  /** Secret đã lấy từ Vault/biến môi trường, không lưu DB. */
  secrets: Record<string, string>;
  fetch?: typeof fetch;
}

export interface Adapter {
  readonly kind: IntegrationKind;
  readonly id: string;
  readonly displayName: string;
}

// ---- Messaging: Zalo OA, Messenger, webchat ----
export interface InboundMessage { externalUserId: string; externalMessageId: string; text: string; at: string; displayName?: string }
export interface MessagingProvider extends Adapter {
  readonly kind: 'messaging';
  readonly channel: 'zalo' | 'messenger' | 'webchat';
  send(ctx: AdapterContext, p: { to: string; text: string }): Promise<{ externalMessageId: string }>;
  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput): boolean;
  parseWebhook(req: RawWebhookInput): InboundMessage[];
}

// ---- Voice: tổng đài ----
export type VoiceEventType = 'started' | 'answered' | 'ended' | 'missed';
export interface VoiceEvent { type: VoiceEventType; callId: string; from: string; to: string; extension?: string; durationSec?: number; recordingUrl?: string; at: string }
export interface VoiceProvider extends Adapter {
  readonly kind: 'voice';
  clickToCall(ctx: AdapterContext, p: { extension: string; to: string }): Promise<{ callId: string }>;
  parseWebhook(req: RawWebhookInput): VoiceEvent[];
}

// ---- SMS ----
export interface SmsStatusEvent { messageId: string; status: 'sent' | 'delivered' | 'failed'; at: string }
export interface SmsProvider extends Adapter {
  readonly kind: 'sms';
  send(ctx: AdapterContext, p: { to: string; text: string; brandname?: string; templateId?: string }): Promise<{ messageId: string }>;
  parseWebhook(req: RawWebhookInput): SmsStatusEvent[];
}

// ---- Email ----
export interface EmailMessage { to: string; subject: string; html: string; text?: string; from?: string; tags?: string[] }
export interface EmailEvent { messageId: string; type: 'delivered' | 'opened' | 'clicked' | 'bounced' | 'unsubscribed'; at: string }
export interface EmailProvider extends Adapter {
  readonly kind: 'email';
  send(ctx: AdapterContext, msg: EmailMessage): Promise<{ messageId: string }>;
  parseWebhook(req: RawWebhookInput): EmailEvent[];
}

// ---- Thanh toán ----
export interface CreatePaymentInput { orderCode: string; amountVnd: number; description: string; returnUrl?: string; clientIp?: string }
export interface PaymentResult { providerTxnId: string; orderCode: string; amountVnd: number; success: boolean }
export interface PaymentProvider extends Adapter {
  readonly kind: 'payment';
  createPayment(ctx: AdapterContext, input: CreatePaymentInput): Promise<{ payUrl?: string; qrPayload?: string }>;
  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput): PaymentResult | null;
}

export type AnyProvider = MessagingProvider | VoiceProvider | SmsProvider | EmailProvider | PaymentProvider;
