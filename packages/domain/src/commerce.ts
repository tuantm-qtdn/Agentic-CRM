import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { addTimeline } from './contacts';
import { DomainError, notFound } from './errors';
import { confirmOrder, paymentStatus } from './orders';
import { pickProducts } from './products';

/** Agent tool tra sản phẩm: chỉ hàng đang bán, `stock` là số có thể bán (null = không quản tồn). */
export async function searchProducts(tx: Tx, query: string, limit = 5) {
  const rows = await pickProducts(tx, { query, limit });
  return rows.map((r) => ({ id: r.id, sku: r.sku, name: r.name, unit: r.unit, priceVnd: r.priceVnd, stock: r.stock }));
}

/**
 * Ghi nhận một khoản thanh toán thành công, idempotent theo (provider, providerTxnId).
 * Cộng dồn vào số đã thu, tính lại trạng thái thanh toán (L07). Đơn nháp được trả tiền thì tự xác nhận (L12);
 * thiếu hàng thì giữ nháp và ghi lại để nhân viên xử lý, tiền vẫn được ghi nhận.
 */
export async function markOrderPaid(tx: Tx, tenantId: string, p: { orderCode: string; provider: string; providerTxnId: string; amountVnd: number }, actor: Actor) {
  const order = await tx.selectFrom('orders').selectAll().where('code', '=', p.orderCode).forUpdate().executeTakeFirst();
  if (!order) throw notFound(`đơn ${p.orderCode}`);
  if (!Number.isInteger(p.amountVnd) || p.amountVnd <= 0) throw new DomainError('invalid', `Số tiền ${p.amountVnd} không hợp lệ`);
  const inserted = await tx.insertInto('payments').values({
    tenant_id: tenantId, id: newId(), order_id: order.id, provider: p.provider, provider_txn_id: p.providerTxnId, amount_vnd: p.amountVnd, status: 'succeeded', pay_url: null,
  }).onConflict((oc) => oc.columns(['tenant_id', 'provider', 'provider_txn_id']).doNothing()).returning('id').executeTakeFirst();
  if (!inserted) return { alreadyProcessed: true, orderId: order.id };
  const paid = Number(order.paid_vnd) + p.amountVnd;
  const status = paymentStatus(paid, Number(order.total_vnd));
  await tx.updateTable('orders').set({ paid_vnd: paid, payment_status: status, updated_at: sql`now()` }).where('id', '=', order.id).execute();
  await addTimeline(tx, tenantId, order.contact_id, 'payment.succeeded', `Đơn ${order.code} nhận ${p.amountVnd.toLocaleString('vi-VN')}đ qua ${p.provider}`, actor, order.id);
  await enqueue(tx, Topics.PaymentSucceeded, createEvent({ type: Topics.PaymentSucceeded, tenantId, actor, data: { orderId: order.id, contactId: order.contact_id, provider: p.provider, providerTxnId: p.providerTxnId, amountVnd: p.amountVnd, paymentStatus: status, fullyPaid: status === 'paid' || status === 'overpaid' } }));
  let confirmed = false;
  if (order.status === 'draft') {
    try {
      await confirmOrder(tx, tenantId, order.id, actor);
      confirmed = true;
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      await addTimeline(tx, tenantId, order.contact_id, 'order.confirm_failed', `Đơn ${order.code} đã nhận tiền nhưng chưa xác nhận được: ${e.message}`, actor, order.id);
    }
  }
  return { alreadyProcessed: false, orderId: order.id, paymentStatus: status, confirmed };
}
