import { createHmac } from 'node:crypto';
import { safeEqual } from '../safe-equal';
import type { AdapterContext, CreatePaymentInput, PaymentProvider, PaymentResult, RawWebhookInput } from '../types';

/**
 * VNPay: tạo URL thanh toán có chữ ký HMAC-SHA512 trên tham số đã sắp xếp.
 * Cấu hình: settings.payUrl, settings.tmnCode; secrets.hashSecret. Đối chiếu tài liệu VNPay khi tích hợp thật.
 */
export function vnpSign(params: Record<string, string>, secret: string): string {
  const query = Object.keys(params)
    .filter((k) => params[k] !== '' && k !== 'vnp_SecureHash' && k !== 'vnp_SecureHashType')
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k]).replace(/%20/g, '+')}`)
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

  async createPayment(ctx: AdapterContext, input: CreatePaymentInput) {
    const params: Record<string, string> = {
      vnp_Version: '2.1.0',
      vnp_Command: 'pay',
      vnp_TmnCode: String(ctx.settings.tmnCode),
      vnp_Amount: String(Math.round(input.amountVnd) * 100),
      vnp_CurrCode: 'VND',
      vnp_TxnRef: input.orderCode,
      vnp_OrderInfo: input.description,
      vnp_OrderType: 'other',
      vnp_Locale: 'vn',
      vnp_ReturnUrl: input.returnUrl ?? String(ctx.settings.returnUrl ?? ''),
      vnp_IpAddr: input.clientIp ?? '127.0.0.1',
      vnp_CreateDate: vnDate(new Date()),
    };
    const hash = vnpSign(params, ctx.secrets.hashSecret);
    const qs = new URLSearchParams({ ...params, vnp_SecureHash: hash }).toString();
    return { payUrl: `${String(ctx.settings.payUrl)}?${qs}` };
  }

  verifyWebhook(ctx: AdapterContext, req: RawWebhookInput): PaymentResult | null {
    const q = req.body as Record<string, string>;
    if (!q?.vnp_SecureHash || !ctx.secrets.hashSecret || !safeEqual(vnpSign(q, ctx.secrets.hashSecret).toLowerCase(), String(q.vnp_SecureHash).toLowerCase())) return null;
    return {
      orderCode: q.vnp_TxnRef,
      amountVnd: Number(q.vnp_Amount) / 100,
      providerTxnId: q.vnp_TransactionNo,
      success: q.vnp_ResponseCode === '00',
    };
  }
}
