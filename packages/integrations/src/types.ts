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

/** Ô cấu hình adapter hiện trên trang Tích hợp. `secret` = lưu mã hóa, không bao giờ trả về giao diện. */
export interface ConfigField { key: string; label: string; secret?: boolean; required?: boolean; placeholder?: string; options?: { value: string; label: string }[] }

export interface Adapter {
  readonly kind: IntegrationKind;
  readonly id: string;
  readonly displayName: string;
  /** Các ô cấu hình (thường và secret) để chủ cửa hàng tự nhập trên trang Tích hợp */
  readonly configFields?: ConfigField[];
}

// ---- Messaging: Zalo OA, Messenger, Instagram, WhatsApp, Telegram, webchat ----
export type ChatChannel = 'zalo' | 'messenger' | 'webchat' | 'instagram' | 'whatsapp' | 'telegram';
export type MessageKind = 'text' | 'image' | 'file' | 'sticker' | 'location' | 'video' | 'audio';
/** Tệp/ảnh/sticker/vị trí kèm tin. URL là của kênh (Zalo, Facebook) hoặc tệp đã tải lên kho của CRM. */
export interface Attachment { type: MessageKind; url?: string; name?: string; size?: number; mime?: string; thumbnail?: string; lat?: number; lng?: number }
export interface InboundMessage {
  externalUserId: string; externalMessageId: string; text: string; at: string; displayName?: string;
  /** Mã OA/Fanpage nhận tin: để ghép đúng tài khoản kênh (I01) và chi nhánh */
  accountExternalId?: string;
  kind?: MessageKind; attachments?: Attachment[];
  /** Kênh lộ SĐT của khách (WhatsApp): dùng để ghép vào hồ sơ khách đã có */
  phone?: string;
}
/** Sự kiện trạng thái từ kênh: khách đã xem tin */
export interface SeenEvent { externalUserId: string; accountExternalId?: string; externalMessageIds: string[]; at: string }
/** Tài khoản kênh có được sau khi chủ cửa hàng ủy quyền (một OA, một hoặc nhiều Fanpage) */
export interface ConnectedAccount { externalId: string; name: string; avatarUrl?: string; secrets: Record<string, string>; expiresAt?: string }
export interface OAuthProvider {
  /** URL trang đăng nhập ủy quyền của kênh */
  authorizeUrl(ctx: AdapterContext, p: { redirectUri: string; state: string; codeChallenge: string }): string;
  /** Đổi mã ủy quyền lấy token, đọc thông tin OA/Fanpage, đăng ký webhook */
  exchange(ctx: AdapterContext, p: { code: string; redirectUri: string; codeVerifier: string; query: Record<string, string> }): Promise<ConnectedAccount[]>;
  /** Làm mới token sắp hết hạn (Zalo: access token 25 giờ, refresh token dùng một lần) */
  refresh?(ctx: AdapterContext, secrets: Record<string, string>): Promise<{ secrets: Record<string, string>; expiresAt?: string }>;
}
export interface SendInput { to: string; text: string; attachments?: Attachment[]; /** Messenger: trả lời của nhân viên ngoài 24 giờ (thẻ HUMAN_AGENT, tối đa 7 ngày) */ humanAgent?: boolean }
export interface MessagingProvider extends Adapter {
  readonly kind: 'messaging';
  readonly channel: ChatChannel;
  send(ctx: AdapterContext, p: SendInput): Promise<{ externalMessageId: string }>;
  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput): boolean;
  /** ctx: cấu hình của tenant (Telegram cần mã bot để biết tin về bot nào) */
  parseWebhook(req: RawWebhookInput, ctx?: AdapterContext): InboundMessage[];
  parseSeen?(req: RawWebhookInput, ctx?: AdapterContext): SeenEvent[];
  readonly oauth?: OAuthProvider;
  /**
   * Kết nối bằng thông tin chủ cửa hàng đã nhập ở trang Tích hợp (không qua trang ủy quyền): kiểm tra token,
   * đăng ký webhook về địa chỉ của CRM, trả tài khoản kênh (WhatsApp: số điện thoại; Telegram: bot).
   */
  connect?(ctx: AdapterContext, p: { webhookUrl: string }): Promise<ConnectedAccount[]>;
}

// ---- Voice: tổng đài ----
export type VoiceEventType = 'started' | 'answered' | 'ended' | 'missed';
/**
 * Sự kiện cuộc gọi chuẩn hóa. `direction`: inbound = khách gọi vào (from là SĐT khách), outbound = nhân viên gọi ra (to là SĐT khách).
 * Tổng đài không báo chiều thì mặc định inbound; cuộc gọi do CRM khởi tạo (click-to-call) tự biết là outbound.
 */
export interface VoiceEvent { type: VoiceEventType; callId: string; from: string; to: string; direction?: 'inbound' | 'outbound'; extension?: string; durationSec?: number; recordingUrl?: string; at: string }
export interface VoiceProvider extends Adapter {
  readonly kind: 'voice';
  clickToCall(ctx: AdapterContext, p: { extension: string; to: string }): Promise<{ callId: string }>;
  verifyWebhook?(ctx: AdapterContext, req: RawWebhookInput): boolean;
  parseWebhook(req: RawWebhookInput): VoiceEvent[];
}

// ---- SMS ----
export interface SmsStatusEvent { messageId: string; status: 'sent' | 'delivered' | 'failed'; at: string; error?: string }
/** Tin khách nhắn lại số brandname/đầu số (để nhận cú pháp từ chối nhận tin) */
export interface InboundSms { from: string; text: string; at: string }
export interface SmsProvider extends Adapter {
  readonly kind: 'sms';
  send(ctx: AdapterContext, p: { to: string; text: string; brandname?: string; templateId?: string; unicode?: boolean }): Promise<{ messageId: string }>;
  verifyWebhook?(ctx: AdapterContext, req: RawWebhookInput): boolean;
  parseWebhook(req: RawWebhookInput): SmsStatusEvent[];
  parseInbound?(req: RawWebhookInput): InboundSms[];
}

// ---- Email ----
export interface EmailMessage { to: string; subject: string; html: string; text?: string; from?: string; tags?: string[]; /** Link hủy đăng ký (header List-Unsubscribe) */ unsubscribeUrl?: string }
export interface EmailEvent { messageId: string; type: 'delivered' | 'opened' | 'clicked' | 'bounced' | 'unsubscribed'; at: string; error?: string }
export interface EmailProvider extends Adapter {
  readonly kind: 'email';
  send(ctx: AdapterContext, msg: EmailMessage): Promise<{ messageId: string }>;
  verifyWebhook?(ctx: AdapterContext, req: RawWebhookInput): boolean;
  parseWebhook(req: RawWebhookInput): EmailEvent[];
}

// ---- Thanh toán ----
export interface CreatePaymentInput { orderCode: string; amountVnd: number; description: string; returnUrl?: string; clientIp?: string; expireMinutes?: number }
export interface CreatePaymentOutput { payUrl?: string; qrPayload?: string; billId?: string; expiresAt?: string }
/**
 * Kết quả webhook thanh toán. Cổng có mã đơn (VNPay) trả `orderCode`; tiền về tài khoản (Tingee, dịch vụ đối soát)
 * trả thông tin giao dịch ngân hàng để CRM tự khớp đơn theo billId hoặc nội dung chuyển khoản.
 */
export interface PaymentResult {
  providerTxnId: string; amountVnd: number; success: boolean; orderCode?: string;
  billId?: string; content?: string; accountNumber?: string; bank?: string; at?: string; raw?: unknown;
}
export interface PaymentProvider extends Adapter {
  readonly kind: 'payment';
  createPayment(ctx: AdapterContext, input: CreatePaymentInput): Promise<CreatePaymentOutput>;
  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput): PaymentResult | null;
  /** Bắt tay xác minh URL webhook (nếu cổng có), trả body phản hồi; null nếu không phải yêu cầu bắt tay */
  handshake?(ctx: AdapterContext, req: RawWebhookInput): unknown | null;
  /** Body phản hồi khi đã nhận webhook (mặc định { ok: true }) */
  ackBody?: unknown;
}

// ---- Sàn TMĐT (M12b): Shopee, TikTok Shop ----
export type MarketplacePlatform = 'shopee' | 'tiktok_shop';
/** Trạng thái đơn sàn đã chuẩn hoá sang trạng thái M5 */
export type MarketplaceOrderStatus = 'pending' | 'confirmed' | 'shipping' | 'completed' | 'cancelled' | 'returned';
/** Dòng hàng đơn sàn: giá là số khách đã trả trên sàn */
export interface MarketplaceOrderLine { externalItemId: string; externalSku?: string | null; name: string; quantity: number; unitPriceVnd: number }
export interface MarketplaceOrder {
  externalOrderId: string; status: MarketplaceOrderStatus;
  /** Sàn thường che SĐT: khớp khách theo mã người mua; có SĐT thật thì khớp vào khách sẵn có */
  buyer: { externalId: string; name?: string | null; phone?: string | null };
  lines: MarketplaceOrderLine[];
  totalVnd: number; shippingFeeVnd: number; platformFeeVnd?: number | null; subsidyVnd?: number | null;
  shipAddress?: string | null; placedAt: string; updatedAt: string;
}
export interface MarketplaceItem { externalItemId: string; externalSku?: string | null; name: string }
/** Webhook sàn: chỉ có mã đơn (lấy chi tiết sau), riêng bản giả lập gửi kèm cả đơn */
export interface MarketplaceWebhook { shopExternalId: string; orderIds: string[]; orders?: MarketplaceOrder[] }
export interface CommerceProvider extends Adapter {
  readonly kind: 'commerce';
  readonly platform: MarketplacePlatform;
  readonly oauth?: OAuthProvider;
  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput): boolean;
  parseWebhook(req: RawWebhookInput): MarketplaceWebhook[];
  /** Lấy chi tiết đơn theo mã (sau webhook) */
  getOrders(ctx: AdapterContext, shopExternalId: string, ids: string[]): Promise<MarketplaceOrder[]>;
  /** Kéo bù đơn đổi trong khoảng thời gian (khi lỡ webhook) */
  listOrders(ctx: AdapterContext, shopExternalId: string, p: { updatedFrom: string; updatedTo: string }): Promise<MarketplaceOrder[]>;
  listProducts(ctx: AdapterContext, shopExternalId: string): Promise<MarketplaceItem[]>;
}

export type AnyProvider = MessagingProvider | VoiceProvider | SmsProvider | EmailProvider | PaymentProvider | CommerceProvider;
