import { createHmac, randomUUID } from 'node:crypto';
import { safeEqual } from '../safe-equal';
import type { AdapterContext, CreatePaymentInput, PaymentProvider, PaymentResult, RawWebhookInput } from '../types';

/**
 * VNPay: tạo URL thanh toán có chữ ký HMAC-SHA512 trên tham số đã sắp xếp.
 * Cấu hình: settings.payUrl, settings.tmnCode, settings.returnUrl và secrets.hashSecret.
 */
export function vnpSign(params: Record<string, string>, secret: string): string {
  const query = Object.keys(params)
    .filter((k) => params[k] !== '' && k !== 'vnp_SecureHash' && k !== 'vnp_SecureHashType')
    .sort()
    .map((k) => new URLSearchParams([[k, params[k]]]).toString())
    .join('&');
  return createHmac('sha512', secret).update(query, 'utf8').digest('hex');
}

const vnDate = (d: Date): string => {
  const t = new Date(d.getTime() + 7 * 3600_000).toISOString();
  return t.slice(0, 19).replace(/[-T:]/g, '');
};

export class VnpayPayment implements PaymentProvider {
  readonly kind = 'payment' as const;
  readonly id = 'vnpay';
  readonly displayName = 'VNPay';
  readonly configFields = [
    { key: 'payUrl', label: 'URL cổng thanh toán', required: true, placeholder: 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html' },
    { key: 'tmnCode', label: 'Mã website VNPAY (TmnCode)', required: true },
    { key: 'returnUrl', label: 'URL đưa khách quay lại sau thanh toán', required: true },
    { key: 'hashSecret', label: 'Khóa chữ ký VNPAY (HashSecret)', secret: true, required: true },
  ];

  async createPayment(ctx: AdapterContext, input: CreatePaymentInput) {
    const tmnCode = String(ctx.settings.tmnCode ?? '').trim();
    const hashSecret = ctx.secrets.hashSecret;
    const returnUrl = input.returnUrl ?? String(ctx.settings.returnUrl ?? '');
    const payUrl = new URL(String(ctx.settings.payUrl ?? ''));
    if (payUrl.protocol !== 'https:' || new URL(returnUrl).protocol !== 'https:' || !tmnCode || !hashSecret) {
      throw new Error('Chưa cấu hình URL HTTPS, TmnCode hoặc HashSecret của VNPAY');
    }
    if (!Number.isSafeInteger(input.amountVnd) || input.amountVnd <= 0) throw new Error('Số tiền VNPAY không hợp lệ');
    const billId = randomUUID().replace(/-/g, '');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + (input.expireMinutes ?? 15) * 60_000);
    const params: Record<string, string> = {
      vnp_Version: '2.1.0',
      vnp_Command: 'pay',
      vnp_TmnCode: tmnCode,
      vnp_Amount: String(Math.round(input.amountVnd) * 100),
      vnp_CurrCode: 'VND',
      vnp_TxnRef: billId,
      vnp_OrderInfo: input.description,
      vnp_OrderType: 'other',
      vnp_Locale: 'vn',
      vnp_ReturnUrl: returnUrl,
      vnp_IpAddr: input.clientIp ?? '127.0.0.1',
      vnp_CreateDate: vnDate(now),
      vnp_ExpireDate: vnDate(expiresAt),
    };
    const hash = vnpSign(params, hashSecret);
    const qs = new URLSearchParams({ ...params, vnp_SecureHash: hash }).toString();
    payUrl.search = qs;
    return { payUrl: payUrl.toString(), billId, expiresAt: expiresAt.toISOString() };
  }

  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput): PaymentResult | null {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return null;
    const entries = Object.entries(req.body).filter(([k]) => k.startsWith('vnp_'));
    if (entries.some(([, value]) => typeof value !== 'string')) return null;
    const q = Object.fromEntries(entries) as Record<string, string>;
    if (!q.vnp_SecureHash || !ctx.secrets.hashSecret || !safeEqual(vnpSign(q, ctx.secrets.hashSecret), q.vnp_SecureHash.toLowerCase())) return null;
    if (q.vnp_TmnCode !== String(ctx.settings.tmnCode ?? '').trim() || !/^[A-Za-z0-9]{1,100}$/.test(q.vnp_TxnRef ?? '')) return null;
    if (!/^\d+$/.test(q.vnp_Amount ?? '')) return null;
    const amountVnd = Number(q.vnp_Amount) / 100;
    if (!Number.isSafeInteger(amountVnd) || amountVnd <= 0) return null;
    const success = q.vnp_ResponseCode === '00' && q.vnp_TransactionStatus === '00';
    if (success && !/^[1-9]\d{0,14}$/.test(q.vnp_TransactionNo ?? '')) return null;
    return { billId: q.vnp_TxnRef, amountVnd, providerTxnId: q.vnp_TransactionNo ?? '', success };
  }
}
