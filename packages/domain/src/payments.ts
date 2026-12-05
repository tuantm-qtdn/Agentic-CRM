import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { audit } from './audit';
import { addTimeline, contactSearch, likeEsc } from './contacts';
import { DomainError, invalid, notFound } from './errors';
import { json } from './json';
import { paginate, type ListQuery, type Page } from './list';
import { confirmOrder, paymentStatus, scopedOrder } from './orders';
import { contactScope, type DataAccess } from './scope';
import { onOrderFullyPaid, onOrderMoneyReduced } from './invoices';

export const PAYMENT_METHODS = ['cash', 'transfer', 'cod', 'card', 'vnpay', 'other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
const fmt = (n: number) => `${n.toLocaleString('vi-VN')}đ`;

type OrderRow = { id: string; code: string; contact_id: string; status: string; total_vnd: string | number; paid_vnd: string | number };

/**
 * Ghi một khoản thu hoặc hoàn vào đơn đang khóa dòng (L07): cộng dồn số đã thu, tính lại trạng thái thanh toán.
 * Khoản thu vào đơn nháp thì tự xác nhận đơn (L12); thiếu hàng thì giữ nháp, ghi lên timeline, tiền vẫn được ghi.
 * Idempotent theo (provider, providerTxnId) khi có mã giao dịch.
 */
async function applyPayment(tx: Tx, tenantId: string, order: OrderRow, p: {
  provider: string; providerTxnId?: string | null; amountVnd: number; method: PaymentMethod; kind?: 'payment' | 'refund';
  note?: string | null; paidAt?: Date; bankTxnId?: string | null;
}, actor: Actor) {
  const kind = p.kind ?? 'payment';
  if (!Number.isInteger(p.amountVnd) || p.amountVnd <= 0) throw invalid(`Số tiền ${p.amountVnd} không hợp lệ`);
  const id = newId();
  const inserted = await tx.insertInto('payments').values({
    tenant_id: tenantId, id, order_id: order.id, provider: p.provider, provider_txn_id: p.providerTxnId ?? null, amount_vnd: p.amountVnd, status: 'succeeded', pay_url: null,
    kind, method: p.method, note: p.note ?? null, recorded_by: actor.type === 'user' ? actor.id : null, paid_at: p.paidAt ?? new Date(), bank_txn_id: p.bankTxnId ?? null,
  }).onConflict((oc) => oc.columns(['tenant_id', 'provider', 'provider_txn_id']).doNothing()).returning('id').executeTakeFirst();
  if (!inserted) return { alreadyProcessed: true as const, orderId: order.id, paymentId: null, paymentStatus: null, confirmed: false };
  const paid = Number(order.paid_vnd) + (kind === 'refund' ? -p.amountVnd : p.amountVnd);
  const status = paymentStatus(paid, Number(order.total_vnd));
  await tx.updateTable('orders').set({ paid_vnd: paid, payment_status: status, updated_at: sql`now()` }).where('id', '=', order.id).execute();
  const label = kind === 'refund' ? `Hoàn ${fmt(p.amountVnd)} cho đơn ${order.code}` : `Đơn ${order.code} nhận ${fmt(p.amountVnd)} (${METHOD_LABEL[p.method]})`;
  await addTimeline(tx, tenantId, order.contact_id, kind === 'refund' ? 'payment.refunded' : 'payment.succeeded', label, actor, order.id);
  const topic = kind === 'refund' ? Topics.PaymentRefunded : Topics.PaymentSucceeded;
  await enqueue(tx, topic, createEvent({ type: topic, tenantId, actor, data: {
    orderId: order.id, contactId: order.contact_id, provider: p.provider, providerTxnId: p.providerTxnId ?? id, amountVnd: p.amountVnd, method: p.method,
    paymentStatus: status, fullyPaid: status === 'paid' || status === 'overpaid',
  } }));
  let confirmed = false;
  if (kind === 'payment' && order.status === 'draft') {
    try {
      await confirmOrder(tx, tenantId, order.id, actor);
      confirmed = true;
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      await addTimeline(tx, tenantId, order.contact_id, 'order.confirm_failed', `Đơn ${order.code} đã nhận tiền nhưng chưa xác nhận được: ${e.message}`, actor, order.id);
    }
  }
  // M12a: thu đủ thì tạo nháp hoá đơn (cửa hàng đã bật); hoàn tiền sau khi đã có hoá đơn thì tạo nháp điều chỉnh giảm
  const wasPaid = ['paid', 'overpaid'].includes(paymentStatus(Number(order.paid_vnd), Number(order.total_vnd)));
  if (kind === 'payment' && (status === 'paid' || status === 'overpaid') && !wasPaid) await onOrderFullyPaid(tx, tenantId, order.id, actor);
  if (kind === 'refund') await onOrderMoneyReduced(tx, tenantId, order.id, { amountVnd: p.amountVnd, reason: p.note ? `Hoàn ${fmt(p.amountVnd)}: ${p.note}` : `Hoàn ${fmt(p.amountVnd)}` }, actor);
  if (status === 'paid' || status === 'overpaid') {
    await tx.updateTable('payment_requests').set({ status: 'paid' }).where('order_id', '=', order.id).where('status', '=', 'pending').execute();
  }
  return { alreadyProcessed: false as const, orderId: order.id, paymentId: id, paymentStatus: status, confirmed };
}

export const METHOD_LABEL: Record<PaymentMethod, string> = { cash: 'tiền mặt', transfer: 'chuyển khoản', cod: 'thu hộ COD', card: 'quẹt thẻ', vnpay: 'VNPay', other: 'khác' };

async function lockOrderByCode(tx: Tx, code: string) {
  return tx.selectFrom('orders').select(['id', 'code', 'contact_id', 'status', 'total_vnd', 'paid_vnd']).where('code', '=', code).forUpdate().executeTakeFirst();
}

/** Cổng thanh toán báo đơn đã trả (theo mã đơn), idempotent theo (provider, providerTxnId). */
export async function markOrderPaid(tx: Tx, tenantId: string, p: { orderCode: string; provider: string; providerTxnId: string; amountVnd: number }, actor: Actor) {
  const order = await lockOrderByCode(tx, p.orderCode);
  if (!order) throw notFound(`đơn ${p.orderCode}`);
  return applyPayment(tx, tenantId, order, { provider: p.provider, providerTxnId: p.providerTxnId, amountVnd: p.amountVnd, method: p.provider === 'vnpay' ? 'vnpay' : 'transfer' }, actor);
}

export const RecordPaymentInput = z.object({
  amountVnd: z.number().int().positive('Số tiền phải lớn hơn 0').max(100_000_000_000),
  method: z.enum(['cash', 'transfer', 'cod', 'card', 'other']),
  /** Mã giao dịch ngân hàng, số phiếu thu: ghi trùng mã thì báo lỗi */
  reference: z.string().trim().max(100).optional(),
  note: z.string().trim().max(1000).optional(),
  paidAt: z.iso.datetime({ offset: true }).optional(),
});

/** Nhân viên ghi nhận khoản thu (tiền mặt, chuyển khoản, COD nộp về, quẹt thẻ). Thu thừa vẫn ghi, đơn hiện "thu thừa". */
export async function recordPayment(tx: Tx, tenantId: string, orderId: string, raw: unknown, actor: Actor, opts: { access?: DataAccess } = {}) {
  const input = RecordPaymentInput.parse(raw);
  const order = await scopedOrder(tx, orderId, opts.access, true);
  if (order.status === 'cancelled') throw invalid('Đơn đã hủy, không ghi nhận thu tiền');
  if (input.paidAt && new Date(input.paidAt).getTime() > Date.now() + 5 * 60_000) throw invalid('Thời điểm thu không được ở tương lai');
  const res = await applyPayment(tx, tenantId, order, {
    provider: 'manual', providerTxnId: input.reference ? `${input.method}:${input.reference}` : null, amountVnd: input.amountVnd, method: input.method,
    note: input.note, paidAt: input.paidAt ? new Date(input.paidAt) : undefined,
  }, actor);
  if (res.alreadyProcessed) throw new DomainError('conflict', `Mã tham chiếu ${input.reference} đã được ghi nhận trước đó`);
  await audit(tx, tenantId, actor, 'payment.record', 'order', orderId, { paid: Number(order.paid_vnd) }, { amount: input.amountVnd, method: input.method, reference: input.reference });
  return res;
}

export const RefundInput = z.object({
  amountVnd: z.number().int().positive('Số tiền phải lớn hơn 0'),
  method: z.enum(['cash', 'transfer', 'card', 'other']),
  note: z.string({ error: 'Ghi lý do hoàn tiền' }).trim().min(1, 'Ghi lý do hoàn tiền').max(1000),
});
/** Hoàn tiền cho khách (cần quyền hoàn tiền): không hoàn quá số đã thu. */
export async function refundPayment(tx: Tx, tenantId: string, orderId: string, raw: unknown, actor: Actor, opts: { access?: DataAccess } = {}) {
  const input = RefundInput.parse(raw);
  const order = await scopedOrder(tx, orderId, opts.access, true);
  if (input.amountVnd > Number(order.paid_vnd)) throw invalid(`Chỉ hoàn tối đa số đã thu ${fmt(Number(order.paid_vnd))}`);
  const res = await applyPayment(tx, tenantId, order, { provider: 'manual', amountVnd: input.amountVnd, method: input.method, kind: 'refund', note: input.note }, actor);
  await audit(tx, tenantId, actor, 'payment.refund', 'order', orderId, { paid: Number(order.paid_vnd) }, { amount: input.amountVnd, method: input.method, note: input.note });
  return res;
}

// ===================== Yêu cầu thanh toán (QR) =====================

/** Đơn để tạo QR: số tiền là phần còn phải thu, lấy từ DB. */
export async function orderForPaymentRequest(tx: Tx, orderId: string, access?: DataAccess) {
  const o = await scopedOrder(tx, orderId, access);
  if (o.status === 'cancelled') throw invalid('Đơn đã hủy');
  const due = Number(o.total_vnd) - Number(o.paid_vnd);
  if (due <= 0) throw invalid(`Đơn ${o.code} không còn khoản cần thu`);
  return { id: o.id, code: o.code, contactId: o.contact_id, dueVnd: due };
}

export async function savePaymentRequest(tx: Tx, tenantId: string, p: {
  orderId: string; provider: string; amountVnd: number; billId?: string | null; qrPayload?: string | null; payUrl?: string | null; expiresAt?: string | null;
}, actor: Actor) {
  // Một đơn chỉ giữ một yêu cầu đang chờ: tạo mới thì hủy cái cũ
  await tx.updateTable('payment_requests').set({ status: 'cancelled' }).where('order_id', '=', p.orderId).where('status', '=', 'pending').execute();
  return tx.insertInto('payment_requests').values({
    tenant_id: tenantId, id: newId(), order_id: p.orderId, provider: p.provider, amount_vnd: p.amountVnd, bill_id: p.billId ?? null, qr_payload: p.qrPayload ?? null,
    pay_url: p.payUrl ?? null, expires_at: p.expiresAt ? new Date(p.expiresAt) : null, created_by_type: actor.type,
  }).returningAll().executeTakeFirstOrThrow();
}

// ===================== Giao dịch ngân hàng và đối soát =====================

/** Mã đơn trong nội dung chuyển khoản (ngân hàng có thể bỏ dấu cách, đổi hoa thường). */
const ORDER_CODE_RE = /DH\d{6}[A-HJ-NP-Z2-9]{5}/i;
export const findOrderCode = (text?: string | null) => text?.replace(/\s+/g, '').match(ORDER_CODE_RE)?.[0]?.toUpperCase() ?? null;

export interface BankTxnInput {
  provider: string; providerTxnId: string; amountVnd: number; content?: string; billId?: string; orderCode?: string; accountNumber?: string; bank?: string; at?: string; raw?: unknown;
}

/**
 * Nhận giao dịch tiền về tài khoản (webhook Tingee, dịch vụ đối soát). Idempotent theo mã giao dịch.
 * Tự khớp đơn theo billId của QR động, mã đơn trong yêu cầu, hoặc mã đơn trong nội dung chuyển khoản;
 * không khớp được thì để ở danh sách "chưa khớp" cho nhân viên xử lý.
 */
export async function receiveBankTransaction(tx: Tx, tenantId: string, t: BankTxnInput, actor: Actor) {
  const at = t.at && !Number.isNaN(Date.parse(t.at)) ? new Date(t.at) : new Date();
  const row = await tx.insertInto('bank_transactions').values({
    tenant_id: tenantId, id: newId(), provider: t.provider, txn_code: t.providerTxnId, amount_vnd: t.amountVnd, content: t.content ?? null, account_number: t.accountNumber ?? null,
    bank: t.bank ?? null, bill_id: t.billId ?? null, received_at: at, raw: json(t.raw ?? {}), status: t.amountVnd > 0 ? 'unmatched' : 'ignored',
    note: t.amountVnd > 0 ? null : 'Tiền ra, không phải khoản thu',
  }).onConflict((oc) => oc.columns(['tenant_id', 'provider', 'txn_code']).doNothing()).returning(['id', 'status']).executeTakeFirst();
  if (!row) return { duplicate: true, matched: false };
  if (row.status === 'ignored') return { duplicate: false, matched: false, bankTxnId: row.id };

  let order: OrderRow | undefined;
  if (t.billId) {
    const req = await tx.selectFrom('payment_requests').select('order_id').where('provider', '=', t.provider).where('bill_id', '=', t.billId).executeTakeFirst();
    if (req) order = await tx.selectFrom('orders').select(['id', 'code', 'contact_id', 'status', 'total_vnd', 'paid_vnd']).where('id', '=', req.order_id).forUpdate().executeTakeFirst();
  }
  const code = !order ? (t.orderCode?.toUpperCase() || findOrderCode(t.content)) : null;
  if (code) order = await lockOrderByCode(tx, code);
  if (!order || order.status === 'cancelled') {
    if (order) await tx.updateTable('bank_transactions').set({ note: `Đơn ${order.code} đã hủy` }).where('id', '=', row.id).execute();
    await enqueue(tx, Topics.BankTransactionUnmatched, createEvent({ type: Topics.BankTransactionUnmatched, tenantId, actor, data: { bankTxnId: row.id, amountVnd: t.amountVnd, content: t.content ?? null } }));
    return { duplicate: false, matched: false, bankTxnId: row.id };
  }
  const res = await applyPayment(tx, tenantId, order, { provider: t.provider, providerTxnId: t.providerTxnId, amountVnd: t.amountVnd, method: 'transfer', paidAt: at, bankTxnId: row.id, note: t.content ?? null }, actor);
  await tx.updateTable('bank_transactions').set({ status: 'matched', order_id: order.id, payment_id: res.paymentId, resolved_at: sql`now()` }).where('id', '=', row.id).execute();
  return { duplicate: false, matched: true, bankTxnId: row.id, orderId: order.id, orderCode: order.code, paymentStatus: res.paymentStatus, confirmed: res.confirmed };
}

async function lockBankTxn(tx: Tx, id: string) {
  const t = await tx.selectFrom('bank_transactions').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  if (!t) throw notFound('giao dịch');
  if (t.status !== 'unmatched') throw invalid('Giao dịch đã được xử lý');
  return t;
}

export const MatchBankTxnInput = z.object({ orderId: z.string().uuid('Chọn đơn hàng') });
/** Nhân viên khớp tay giao dịch chưa khớp vào một đơn. */
export async function matchBankTransaction(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { access?: DataAccess } = {}) {
  const input = MatchBankTxnInput.parse(raw);
  const t = await lockBankTxn(tx, id);
  const order = await scopedOrder(tx, input.orderId, opts.access, true);
  if (order.status === 'cancelled') throw invalid('Đơn đã hủy');
  const res = await applyPayment(tx, tenantId, order, { provider: t.provider, providerTxnId: t.txn_code, amountVnd: Number(t.amount_vnd), method: 'transfer', paidAt: t.received_at, bankTxnId: t.id, note: t.content }, actor);
  if (res.alreadyProcessed) throw new DomainError('conflict', 'Giao dịch này đã được ghi vào một đơn');
  await tx.updateTable('bank_transactions').set({ status: 'matched', order_id: order.id, payment_id: res.paymentId, resolved_by: actor.type === 'user' ? actor.id : null, resolved_at: sql`now()` }).where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'bank_txn.match', 'bank_transaction', id, null, { orderId: order.id, code: order.code, amount: Number(t.amount_vnd) });
  return { ...res, orderCode: order.code };
}

export const IgnoreBankTxnInput = z.object({ note: z.string({ error: 'Ghi lý do bỏ qua' }).trim().min(1, 'Ghi lý do bỏ qua').max(500) });
/** Bỏ qua giao dịch không phải tiền bán hàng (tiền cá nhân, hoàn ứng...), bắt ghi lý do. */
export async function ignoreBankTransaction(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor) {
  const input = IgnoreBankTxnInput.parse(raw);
  await lockBankTxn(tx, id);
  await tx.updateTable('bank_transactions').set({ status: 'ignored', note: input.note, resolved_by: actor.type === 'user' ? actor.id : null, resolved_at: sql`now()` }).where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'bank_txn.ignore', 'bank_transaction', id, null, { note: input.note });
  return { ok: true };
}

export const BankTxnFilter = z.object({ status: z.enum(['matched', 'unmatched', 'ignored']).optional() });
export async function listBankTransactions(tx: Tx, query: ListQuery, f: z.infer<typeof BankTxnFilter>): Promise<Page<Record<string, unknown>>> {
  let qb = tx.selectFrom('bank_transactions as t').leftJoin('orders as o', 'o.id', 't.order_id').leftJoin('users as u', 'u.id', 't.resolved_by')
    .select(['t.id', 't.provider', 't.txn_code', 't.amount_vnd', 't.content', 't.account_number', 't.bank', 't.received_at', 't.status', 't.note', 't.order_id', 'o.code as order_code', 'u.full_name as resolved_by_name', 't.resolved_at']);
  if (f.status) qb = qb.where('t.status', '=', f.status);
  if (query.q) { const q = `%${likeEsc(query.q)}%`; qb = qb.where((eb) => eb.or([eb('t.content', 'ilike', q), eb('t.txn_code', 'ilike', q)])); }
  return paginate(qb, query, { received_at: 't.received_at', amount_vnd: 't.amount_vnd' }, { defaultSort: 'received_at:desc', tiebreak: 't.id' });
}

// ===================== Công nợ =====================

const DUE = sql<boolean>`orders.status not in ('draft','cancelled') and orders.payment_status in ('unpaid','partial')`;

/** Công nợ theo khách: số đơn còn nợ, tổng còn phải thu, đơn nợ lâu nhất (tính từ lúc xác nhận). */
export async function listReceivables(tx: Tx, query: ListQuery, access?: DataAccess): Promise<Page<Record<string, unknown>>> {
  let inner = tx.selectFrom('orders').innerJoin('contacts', 'contacts.id', 'orders.contact_id').where(DUE).where(contactScope(access))
    .select(['contacts.id as contact_id', 'contacts.full_name', 'contacts.phone',
      sql<number>`count(*)::int`.as('order_count'),
      sql<string>`sum(orders.total_vnd - orders.paid_vnd)`.as('due_vnd'),
      sql<Date>`min(coalesce(orders.confirmed_at, orders.created_at))`.as('oldest_at')])
    .groupBy(['contacts.id', 'contacts.full_name', 'contacts.phone']);
  if (query.q) inner = inner.where(contactSearch(query.q));
  const qb = tx.selectFrom(inner.as('r')).selectAll('r');
  return paginate(qb, query, { due_vnd: 'r.due_vnd', oldest_at: 'r.oldest_at', order_count: 'r.order_count' }, { defaultSort: 'due_vnd:desc', tiebreak: 'r.contact_id' });
}

/** Số liệu đầu trang Thanh toán: tổng còn phải thu, số khách nợ, nợ quá 30 ngày, giao dịch chưa khớp, đã thu hôm nay. */
export async function paymentSummary(tx: Tx, access?: DataAccess) {
  const d = await tx.selectFrom('orders').innerJoin('contacts', 'contacts.id', 'orders.contact_id').where(DUE).where(contactScope(access)).select([
    sql<string>`coalesce(sum(orders.total_vnd - orders.paid_vnd), 0)`.as('due'),
    sql<number>`count(distinct orders.contact_id)::int`.as('customers'),
    sql<string>`coalesce(sum(orders.total_vnd - orders.paid_vnd) filter (where coalesce(orders.confirmed_at, orders.created_at) < now() - interval '30 days'), 0)`.as('overdue'),
  ]).executeTakeFirst();
  const u = await tx.selectFrom('bank_transactions').where('status', '=', 'unmatched').select([sql<number>`count(*)::int`.as('n'), sql<string>`coalesce(sum(amount_vnd), 0)`.as('amount')]).executeTakeFirst();
  const today = await tx.selectFrom('payments').where(sql<boolean>`(paid_at at time zone 'Asia/Ho_Chi_Minh')::date = (now() at time zone 'Asia/Ho_Chi_Minh')::date`)
    .select(sql<string>`coalesce(sum(case when kind = 'refund' then -amount_vnd else amount_vnd end), 0)`.as('v')).executeTakeFirst();
  return {
    dueVnd: Number(d?.due ?? 0), dueCustomers: d?.customers ?? 0, overdue30Vnd: Number(d?.overdue ?? 0),
    unmatched: u?.n ?? 0, unmatchedVnd: Number(u?.amount ?? 0), collectedTodayVnd: Number(today?.v ?? 0),
  };
}

/** Sổ thu chi theo ngày: mọi khoản thu và hoàn (để kế toán đối chiếu). */
export const PaymentLogFilter = z.object({
  method: z.enum(PAYMENT_METHODS).optional(),
  kind: z.enum(['payment', 'refund']).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export async function listPayments(tx: Tx, query: ListQuery, f: z.infer<typeof PaymentLogFilter>, access?: DataAccess): Promise<Page<Record<string, unknown>>> {
  let qb = tx.selectFrom('payments').innerJoin('orders', 'orders.id', 'payments.order_id').innerJoin('contacts', 'contacts.id', 'orders.contact_id')
    .leftJoin('users as u', 'u.id', 'payments.recorded_by').where('payments.status', '=', 'succeeded').where(contactScope(access))
    .select(['payments.id', 'payments.kind', 'payments.method', 'payments.provider', 'payments.provider_txn_id', 'payments.amount_vnd', 'payments.paid_at', 'payments.note',
      'orders.id as order_id', 'orders.code as order_code', 'contacts.full_name', 'u.full_name as recorded_by_name']);
  if (f.method) qb = qb.where('payments.method', '=', f.method);
  if (f.kind) qb = qb.where('payments.kind', '=', f.kind);
  if (f.from) qb = qb.where(sql`(payments.paid_at at time zone 'Asia/Ho_Chi_Minh')::date`, '>=', f.from);
  if (f.to) qb = qb.where(sql`(payments.paid_at at time zone 'Asia/Ho_Chi_Minh')::date`, '<=', f.to);
  if (query.q) { const q = query.q; qb = qb.where((eb) => eb.or([eb('orders.code', 'ilike', `%${likeEsc(q)}%`), contactSearch(q)(eb)])); }
  return paginate(qb, query, { paid_at: 'payments.paid_at', amount_vnd: 'payments.amount_vnd' }, { defaultSort: 'paid_at:desc', tiebreak: 'payments.id' });
}
