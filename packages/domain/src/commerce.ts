import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { addTimeline, contactSearch, likeEsc } from './contacts';
import { paginate, type ListQuery, type Page } from './list';
import { contactScope, type DataAccess } from './scope';
import { DomainError, invalid, notFound } from './errors';
import { removeVietnameseTones } from './phone';

export async function searchProducts(tx: Tx, query: string, limit = 5) {
  const q = `%${removeVietnameseTones(query).toLowerCase()}%`;
  const rows = await tx.selectFrom('products').select(['id', 'sku', 'name', 'price_vnd', 'stock']).where('active', '=', true).execute();
  // Dev: lọc trong bộ nhớ trên danh mục nhỏ; production dùng OpenSearch.
  return rows.filter((r) => `%${removeVietnameseTones(r.name).toLowerCase()}%`.includes(q.slice(1, -1)) || r.sku.toLowerCase().includes(query.toLowerCase()))
    .slice(0, limit)
    .map((r) => ({ id: r.id, sku: r.sku, name: r.name, priceVnd: Number(r.price_vnd), stock: r.stock }));
}

export const CreateOrderInput = z.object({
  contactId: z.string().uuid(),
  items: z.array(z.object({ productId: z.string().uuid(), quantity: z.number().int().positive() })).min(1),
});

/** Tạo đơn: GIÁ LUÔN LẤY TỪ DANH MỤC, không nhận giá từ client hay LLM. */
/** Đơn ghi chi nhánh bán: chi nhánh của nhân viên tạo đơn, không có thì chi nhánh của khách. */
export async function createOrder(tx: Tx, tenantId: string, input: z.infer<typeof CreateOrderInput>, actor: Actor, opts: { branchId?: string | null } = {}) {
  const ids = input.items.map((i) => i.productId);
  const products = await tx.selectFrom('products').selectAll().where('id', 'in', ids).execute();
  let total = 0;
  const lines = input.items.map((i) => {
    const p = products.find((x) => x.id === i.productId);
    if (!p || !p.active) throw notFound(`sản phẩm ${i.productId}`);
    if (p.stock < i.quantity) throw new DomainError('conflict', `Sản phẩm ${p.name} chỉ còn ${p.stock}`);
    total += Number(p.price_vnd) * i.quantity;
    return { ...i, unitPrice: Number(p.price_vnd) };
  });
  const code = orderCode();
  const orderId = newId();
  const branchId = opts.branchId ?? (await tx.selectFrom('contacts').select('branch_id').where('id', '=', input.contactId).executeTakeFirst())?.branch_id ?? null;
  const order = await tx.insertInto('orders').values({
    tenant_id: tenantId, id: orderId, code, contact_id: input.contactId, branch_id: branchId, total_vnd: total, status: 'draft', created_by_type: actor.type,
  }).returningAll().executeTakeFirstOrThrow();
  await tx.insertInto('order_items').values(lines.map((l) => ({
    tenant_id: tenantId, id: newId(), order_id: orderId, product_id: l.productId, quantity: l.quantity, unit_price_vnd: l.unitPrice,
  }))).execute();
  await addTimeline(tx, tenantId, input.contactId, 'order.created', `Đơn ${code}: ${total.toLocaleString('vi-VN')}đ`, actor, orderId);
  await enqueue(tx, Topics.OrderCreated, createEvent({ type: Topics.OrderCreated, tenantId, actor, data: { orderId, code, totalVnd: total, contactId: input.contactId } }));
  return { ...order, totalVnd: total };
}

/** Ghi nhận thanh toán thành công, idempotent theo (provider, providerTxnId). Kiểm tra số tiền khớp đơn. */
export async function markOrderPaid(tx: Tx, tenantId: string, p: { orderCode: string; provider: string; providerTxnId: string; amountVnd: number }, actor: Actor) {
  const order = await tx.selectFrom('orders').selectAll().where('code', '=', p.orderCode).executeTakeFirst();
  if (!order) throw notFound(`đơn ${p.orderCode}`);
  if (Number(order.total_vnd) !== p.amountVnd) throw invalid(`Số tiền ${p.amountVnd} không khớp đơn ${order.total_vnd}`);
  const inserted = await tx.insertInto('payments').values({
    tenant_id: tenantId, id: newId(), order_id: order.id, provider: p.provider, provider_txn_id: p.providerTxnId, amount_vnd: p.amountVnd, status: 'succeeded', pay_url: null,
  }).onConflict((oc) => oc.columns(['tenant_id', 'provider', 'provider_txn_id']).doNothing()).returning('id').executeTakeFirst();
  if (!inserted) return { alreadyProcessed: true, orderId: order.id };
  await tx.updateTable('orders').set({ status: 'paid' }).where('id', '=', order.id).execute();
  await addTimeline(tx, tenantId, order.contact_id, 'payment.succeeded', `Đã thanh toán đơn ${order.code} qua ${p.provider}`, actor, order.id);
  await enqueue(tx, Topics.PaymentSucceeded, createEvent({ type: Topics.PaymentSucceeded, tenantId, actor, data: { orderId: order.id, provider: p.provider, providerTxnId: p.providerTxnId, amountVnd: p.amountVnd } }));
  return { alreadyProcessed: false, orderId: order.id };
}

/** Mã đơn ngắn, dễ đọc qua điện thoại, không cần đếm bảng (tránh khóa/quét toàn bảng khi scale). */
export function orderCode(now = new Date()): string {
  const d = now.toISOString().slice(2, 10).replace(/-/g, '');
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let r = '';
  for (let i = 0; i < 5; i++) r += alphabet[Math.floor(Math.random() * alphabet.length)];
  return `DH${d}${r}`;
}

export const OrderFilter = z.object({ status: z.string().max(30).optional(), contactId: z.string().uuid().optional() });

/** Danh sách đơn phân trang phía server; `q` tìm theo mã đơn hoặc tên/SĐT khách. */
export async function listOrders(tx: Tx, query: ListQuery, filter: z.infer<typeof OrderFilter>, access?: DataAccess): Promise<Page<Record<string, unknown>>> {
  let qb = tx.selectFrom('orders').innerJoin('contacts', 'contacts.id', 'orders.contact_id').where(contactScope(access))
    .select(['orders.id', 'orders.code', 'orders.status', 'orders.total_vnd', 'orders.created_by_type', 'orders.created_at', 'contacts.full_name', 'orders.contact_id']);
  if (filter.status) qb = qb.where('orders.status', '=', filter.status);
  if (filter.contactId) qb = qb.where('orders.contact_id', '=', filter.contactId);
  if (query.q) { const q = query.q; qb = qb.where((eb) => eb.or([eb('orders.code', 'ilike', `%${likeEsc(q)}%`), contactSearch(q)(eb)])); }
  return paginate(qb, query, { created_at: 'orders.created_at', total_vnd: 'orders.total_vnd', code: 'orders.code' }, { defaultSort: 'created_at:desc', tiebreak: 'orders.id' });
}
