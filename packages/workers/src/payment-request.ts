import type { Actor } from '@crm/contracts';
import type { Tx } from '@crm/db';
import { invalid, isSampleContact, orderForPaymentRequest, savePaymentRequest, type DataAccess } from '@crm/domain';
import type { IntegrationRegistry, PaymentProvider } from '@crm/integrations';
import { resolveAdapter } from './adapters';

/** Cổng thanh toán cho QR: ưu tiên Tingee (QR động, tự khớp), rồi VietQR tĩnh, rồi cổng khác đã bật. */
export async function paymentAdapter(tx: Tx, integrations: IntegrationRegistry, tenantId: string) {
  for (const id of ['tingee', 'vietqr']) {
    try { return await resolveAdapter<PaymentProvider>(tx, integrations, tenantId, 'payment', (a) => a.id === id); } catch { /* chưa bật, thử cổng sau */ }
  }
  return resolveAdapter<PaymentProvider>(tx, integrations, tenantId, 'payment');
}

/**
 * Tạo QR/link thanh toán cho đúng số còn nợ của đơn (lấy từ DB) và lưu yêu cầu thanh toán.
 * Dùng chung cho màn hình đơn hàng và tool của agent bán hàng.
 */
export async function requestPayment(tx: Tx, integrations: IntegrationRegistry, tenantId: string, orderId: string, actor: Actor, opts: { access?: DataAccess; expireMinutes?: number } = {}) {
  const o = await orderForPaymentRequest(tx, orderId, opts.access);
  // S02: đơn của khách mẫu không tạo QR thật
  const contactId = (await tx.selectFrom('orders').select('contact_id').where('id', '=', o.id).executeTakeFirst())?.contact_id;
  if (await isSampleContact(tx, tenantId, contactId)) throw invalid('Đơn của khách mẫu: không tạo QR thanh toán thật');
  const { adapter, ctx } = await paymentAdapter(tx, integrations, tenantId);
  let out;
  try {
    out = await adapter.createPayment(ctx, { orderCode: o.code, amountVnd: o.dueVnd, description: `Thanh toan ${o.code}`, expireMinutes: opts.expireMinutes });
  } catch (e) { throw invalid(`Không tạo được yêu cầu thanh toán qua ${adapter.displayName}: ${(e as Error).message}`); }
  const req = await savePaymentRequest(tx, tenantId, { orderId: o.id, provider: adapter.id, amountVnd: o.dueVnd, billId: out.billId, qrPayload: out.qrPayload, payUrl: out.payUrl, expiresAt: out.expiresAt }, actor);
  return {
    id: req.id, provider: adapter.id, providerName: adapter.displayName, orderCode: o.code, amountVnd: o.dueVnd, qrPayload: out.qrPayload ?? null, payUrl: out.payUrl ?? null,
    expiresAt: out.expiresAt ?? null, account: { bankBin: ctx.settings.bankBin ?? null, accountNo: ctx.settings.accountNo ?? ctx.settings.vaAccountNumber ?? null, accountName: ctx.settings.accountName ?? null },
  };
}
