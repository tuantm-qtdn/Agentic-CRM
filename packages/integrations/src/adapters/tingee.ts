import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AdapterContext, CreatePaymentInput, CreatePaymentOutput, PaymentProvider, PaymentResult, RawWebhookInput } from '../types';

/**
 * Tingee: QR động theo tài khoản định danh (VA), tiền về tài khoản ngân hàng của cửa hàng, Tingee báo về qua webhook.
 * Ký yêu cầu và xác minh webhook: HMAC-SHA512(secretToken, `${timestamp}:${JSON body}`), hex.
 * Tài liệu: https://developers.tingee.vn/docs/webhook-ipn
 */
export const TINGEE_URL = { uat: 'https://uat-open-api.tingee.vn', prod: 'https://open-api.tingee.vn' } as const;

/** Thời điểm yêu cầu theo định dạng Tingee: yyyyMMddHHmmssSSS, giờ Việt Nam. */
export function tingeeTimestamp(d = new Date()): string {
  return new Date(d.getTime() + 7 * 3600_000).toISOString().replace(/[-T:.Z]/g, '').slice(0, 17);
}

export const tingeeSign = (secret: string, timestamp: string, body: string) => createHmac('sha512', secret).update(`${timestamp}:${body}`, 'utf8').digest('hex');

function sameHex(a: string, b: string) {
  const x = Buffer.from(a.toLowerCase(), 'utf8'), y = Buffer.from(b.toLowerCase(), 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

type TingeeWebhook = {
  clientId?: string; transactionCode?: string; transactionId?: string; amount?: number | string; content?: string; bank?: string; bankName?: string;
  accountNumber?: string; vaAccountNumber?: string; transactionDate?: string; type?: string; event?: string;
  additionalData?: { billId?: string; key?: string; value?: string }[] | Record<string, unknown>;
};

export class TingeePayment implements PaymentProvider {
  readonly kind = 'payment' as const;
  readonly id = 'tingee';
  readonly displayName = 'Tingee (QR động, đối soát tự động)';
  readonly configFields = [
    { key: 'env', label: 'Môi trường', required: true, options: [{ value: 'uat', label: 'Thử nghiệm (UAT)' }, { value: 'prod', label: 'Chính thức' }] },
    { key: 'vaAccountNumber', label: 'Số tài khoản định danh (VA)', required: true },
    { key: 'bankBin', label: 'Mã BIN ngân hàng của VA', required: true, placeholder: 'VD 970418 (BIDV)' },
    { key: 'clientId', label: 'Client ID', secret: true, required: true },
    { key: 'secretToken', label: 'Secret Token', secret: true, required: true },
  ];
  /** Tingee coi 200 là đã nhận; trả đúng mã thành công theo tài liệu */
  readonly ackBody = { code: '00', message: 'Success' };

  private base(ctx: AdapterContext) {
    return ctx.settings.env === 'prod' ? TINGEE_URL.prod : TINGEE_URL.uat;
  }

  async createPayment(ctx: AdapterContext, input: CreatePaymentInput): Promise<CreatePaymentOutput> {
    const { clientId, secretToken } = ctx.secrets;
    const va = String(ctx.settings.vaAccountNumber ?? '');
    const bankBin = String(ctx.settings.bankBin ?? '');
    if (!clientId || !secretToken || !va || !bankBin) throw new Error('Tingee chưa cấu hình đủ: Client ID, Secret Token, số VA, mã ngân hàng');
    const expire = Math.min(Math.max(input.expireMinutes ?? 1440, 1), 43_200);
    const body = JSON.stringify({ vaAccountNumber: va, qrCodeType: 'DYNAMIC', bankBin, amount: input.amountVnd, purpose: input.description.slice(0, 50), expireInMinute: expire, extraInfo: input.orderCode });
    const ts = tingeeTimestamp();
    const f = ctx.fetch ?? fetch;
    const r = await f(`${this.base(ctx)}/v1/generate-dynamic-qr`, {
      method: 'POST', body,
      headers: { 'content-type': 'application/json', 'x-client-id': clientId, 'x-request-timestamp': ts, 'x-signature': tingeeSign(secretToken, ts, body) },
    });
    const j = (await r.json().catch(() => ({}))) as { code?: string; message?: string; data?: { qrCode?: string; qrAccount?: string; billId?: string } };
    if (!r.ok || (j.code && j.code !== '00') || !j.data?.qrCode) throw new Error(`Tingee từ chối tạo QR: ${j.message ?? r.status}`);
    return { qrPayload: j.data.qrCode, billId: j.data.billId, expiresAt: new Date(Date.now() + expire * 60_000).toISOString() };
  }

  /** Bắt tay xác minh URL webhook: encryptedToken = HMAC-SHA256(secretToken, plainToken), hex. */
  handshake(ctx: AdapterContext, req: RawWebhookInput) {
    const b = req.body as { event?: string; plainToken?: string };
    if (req.headers['webhook-type'] !== 'url-validation' && b?.event !== 'url-validation') return null;
    if (!ctx.secrets.secretToken || !b?.plainToken) return null;
    return { plainToken: b.plainToken, encryptedToken: createHmac('sha256', ctx.secrets.secretToken).update(b.plainToken).digest('hex') };
  }

  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput): PaymentResult | null {
    const secret = ctx.secrets.secretToken;
    const sig = req.headers['x-signature'];
    const ts = req.headers['x-request-timestamp'];
    if (!secret || !sig || !ts) return null;
    // Ký trên chuỗi JSON Tingee gửi; ưu tiên body thô, phòng khi khoảng trắng khác bản tuần tự hóa lại
    const candidates = [req.rawBody, JSON.stringify(req.body)].filter((x): x is string => !!x);
    if (!candidates.some((c) => sameHex(tingeeSign(secret, ts, c), sig))) return null;
    const b = req.body as TingeeWebhook;
    if (ctx.secrets.clientId && b.clientId && b.clientId !== ctx.secrets.clientId) return null;
    const code = b.transactionCode ?? b.transactionId;
    const amount = Number(b.amount);
    if (!code || !Number.isFinite(amount)) return null;
    const extra = Array.isArray(b.additionalData) ? b.additionalData : [];
    const billId = extra.find((x) => x.billId)?.billId ?? extra.find((x) => x.key === 'billId')?.value;
    return {
      providerTxnId: String(code), amountVnd: Math.round(amount), success: amount > 0, billId, content: b.content, bank: b.bankName ?? b.bank,
      accountNumber: b.vaAccountNumber ?? b.accountNumber, at: b.transactionDate, raw: b,
    };
  }
}
