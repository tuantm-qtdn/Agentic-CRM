import { safeEqual } from '../safe-equal';
import type { AdapterContext, CreatePaymentInput, PaymentProvider, PaymentResult } from '../types';

/**
 * Sinh chuỗi VietQR (chuẩn EMVCo/NAPAS) cho chuyển khoản ngân hàng.
 * Đối soát dựa trên webhook của ngân hàng/dịch vụ trung gian (cấu hình riêng theo tenant).
 */
const tlv = (id: string, value: string): string => `${id}${value.length.toString().padStart(2, '0')}${value}`;

export function crc16ccitt(input: string): string {
  let crc = 0xffff;
  for (let i = 0; i < input.length; i++) {
    crc ^= input.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

export function buildVietQrPayload(p: { bankBin: string; accountNo: string; amountVnd?: number; addInfo?: string }): string {
  const beneficiary = tlv('00', p.bankBin) + tlv('01', p.accountNo);
  const merchant = tlv('00', 'A000000727') + tlv('01', beneficiary) + tlv('02', 'QRIBFTTA');
  let body =
    tlv('00', '01') +
    tlv('01', p.amountVnd ? '12' : '11') +
    tlv('38', merchant) +
    tlv('53', '704') +
    (p.amountVnd ? tlv('54', String(Math.round(p.amountVnd))) : '') +
    tlv('58', 'VN') +
    (p.addInfo ? tlv('62', tlv('08', p.addInfo)) : '');
  body += '6304';
  return body + crc16ccitt(body);
}

export class VietQrPayment implements PaymentProvider {
  readonly kind = 'payment' as const;
  readonly id = 'vietqr';
  readonly displayName = 'VietQR chuyển khoản (QR tĩnh)';
  readonly configFields = [
    { key: 'bankBin', label: 'Mã BIN ngân hàng', required: true, placeholder: 'VD 970436 (Vietcombank)' },
    { key: 'accountNo', label: 'Số tài khoản nhận', required: true },
    { key: 'accountName', label: 'Tên chủ tài khoản' },
    { key: 'webhookSecret', label: 'Secret webhook đối soát (nếu dùng dịch vụ đối soát riêng)', secret: true },
  ];

  async createPayment(ctx: AdapterContext, input: CreatePaymentInput) {
    const bankBin = String(ctx.settings.bankBin ?? '');
    const accountNo = String(ctx.settings.accountNo ?? '');
    if (!bankBin || !accountNo) throw new Error('Chưa cấu hình ngân hàng và số tài khoản cho VietQR');
    return { qrPayload: buildVietQrPayload({ bankBin, accountNo, amountVnd: input.amountVnd, addInfo: input.orderCode }) };
  }

  /** Webhook dạng chuẩn hóa từ dịch vụ đối soát: { orderCode, amountVnd, txnId }. */
  verifyWebhook(ctx: AdapterContext, req: { headers: Record<string, string>; body: unknown }): PaymentResult | null {
    if (!safeEqual(req.headers['x-webhook-secret'], ctx.secrets.webhookSecret)) return null;
    const b = req.body as { orderCode?: string; amountVnd?: number; txnId?: string; content?: string };
    if (!b.txnId || typeof b.amountVnd !== 'number') return null;
    return { orderCode: b.orderCode, amountVnd: b.amountVnd, providerTxnId: b.txnId, content: b.content ?? b.orderCode, success: true };
  }
}
