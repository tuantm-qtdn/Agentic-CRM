import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { audit } from './audit';
import { addTimeline, contactSearch, likeEsc } from './contacts';
import { assertStageFields, carryCustom, checkCustomFilter, customRedactor, customWhere, CustomFilter, resolveCustom, type CustomEntity, trustedWrite } from './custom-fields';
import { DomainError, invalid, notFound } from './errors';
import { json } from './json';
import { getSalesSettings } from './leads';
import { paginate, type ListQuery, type Page } from './list';
import { normalizeVnPhone } from './phone';
import { checkQuantity, defaultBranchId, getCommerceSettings, stockForOrder } from './products';
import { contactScope, type DataAccess } from './scope';
import { assertSellable, claimHoldsForOrder } from './unit-holds';

// ===================== Tính tiền (L01, L02) =====================

export const LineInput = z.object({
  productId: z.string().uuid(),
  quantity: z.number().positive('Số lượng phải lớn hơn 0').max(1_000_000),
  discountPct: z.number().min(0).max(100).optional(),
});
export type LineInput = z.infer<typeof LineInput>;

export interface PricedLine {
  productId: string; name: string; sku: string; unit: string; quantity: number; unitPrice: number; discountPct: number;
  discountVnd: number; vatRate: number; vatVnd: number; lineTotal: number; trackStock: boolean;
}
export interface Totals { subtotal: number; discount: number; shippingFee: number; vat: number; total: number; pricesIncludeVat: boolean }

/**
 * Giá luôn lấy từ danh mục (hoặc giá đã chốt trong báo giá), không nhận giá từ client hay LLM.
 * Tổng = Σ(SL × đơn giá − CK dòng) − CK đơn + phí ship (+ VAT nếu giá chưa gồm VAT).
 * CK đơn chia cho các dòng theo tỉ lệ thành tiền để tính VAT; làm tròn đến đồng ở từng dòng.
 */
export async function priceLines(tx: Tx, items: LineInput[], opts: {
  orderDiscountVnd?: number; shippingFeeVnd?: number; pricesIncludeVat: boolean; maxDiscountPct?: number | null;
  /** Giá đã chốt (báo giá được chấp nhận): productId → đơn giá */
  fixedPrices?: Map<string, number>; requireActive?: boolean;
}): Promise<{ lines: PricedLine[]; totals: Totals }> {
  if (!items.length) throw invalid('Đơn cần ít nhất một sản phẩm');
  const ids = [...new Set(items.map((i) => i.productId))];
  const products = await tx.selectFrom('products').select(['id', 'name', 'sku', 'unit', 'price_vnd', 'vat_rate', 'track_stock', 'active']).where('id', 'in', ids).execute();
  const settings = await getCommerceSettings(tx);
  const lines: PricedLine[] = items.map((i) => {
    const p = products.find((x) => x.id === i.productId);
    if (!p) throw notFound(`sản phẩm ${i.productId}`);
    if (opts.requireActive !== false && !p.active && !opts.fixedPrices?.has(p.id)) throw invalid(`"${p.name}" đã ngừng bán`);
    const unitPrice = opts.fixedPrices?.get(p.id) ?? Number(p.price_vnd);
    const discountPct = Math.round((i.discountPct ?? 0) * 100) / 100;
    const quantity = checkQuantity(settings, p, i.quantity);
    const gross = Math.round(unitPrice * quantity);
    const discountVnd = Math.round(gross * discountPct / 100);
    return { productId: p.id, name: p.name, sku: p.sku, unit: p.unit, quantity, unitPrice, discountPct, discountVnd, vatRate: p.vat_rate, vatVnd: 0, lineTotal: gross - discountVnd, trackStock: p.track_stock };
  });
  const subtotal = lines.reduce((a, l) => a + l.lineTotal, 0);
  const discount = Math.round(opts.orderDiscountVnd ?? 0);
  if (discount < 0 || discount > subtotal) throw invalid('Chiết khấu đơn không được lớn hơn tiền hàng');
  const gross = lines.reduce((a, l) => a + Math.round(l.unitPrice * l.quantity), 0);
  if (opts.maxDiscountPct != null && gross > 0) {
    const pct = (lines.reduce((a, l) => a + l.discountVnd, 0) + discount) / gross * 100;
    if (pct > opts.maxDiscountPct + 1e-9) throw new DomainError('forbidden', `Tổng chiết khấu ${Math.round(pct * 100) / 100}% vượt hạn mức ${opts.maxDiscountPct}% của bạn`);
  }
  let left = discount;
  lines.forEach((l, idx) => {
    const alloc = idx === lines.length - 1 ? left : subtotal ? Math.floor(discount * l.lineTotal / subtotal) : 0;
    left -= alloc;
    const base = l.lineTotal - alloc;
    l.vatVnd = l.vatRate ? Math.round(opts.pricesIncludeVat ? base * l.vatRate / (100 + l.vatRate) : base * l.vatRate / 100) : 0;
  });
  const vat = lines.reduce((a, l) => a + l.vatVnd, 0);
  const shippingFee = Math.round(opts.shippingFeeVnd ?? 0);
  return { lines, totals: { subtotal, discount, shippingFee, vat, total: subtotal - discount + shippingFee + (opts.pricesIncludeVat ? 0 : vat), pricesIncludeVat: opts.pricesIncludeVat } };
}

/** Hạn mức chiết khấu: người được phép không giới hạn thì null. */
export async function discountLimit(tx: Tx, unlimited?: boolean) {
  if (unlimited) return null;
  return (await getSalesSettings(tx)).deals.maxDiscountPct;
}

export const PricePreviewInput = z.object({
  items: z.array(LineInput).min(1).max(200),
  discountVnd: z.number().int().min(0).optional(),
  shippingFeeVnd: z.number().int().min(0).optional(),
});
/** Xem trước tiền đơn/báo giá do server tính, để màn hình hiện đúng con số sẽ lưu. */
export async function previewPrice(tx: Tx, raw: unknown, opts: { unlimitedDiscount?: boolean } = {}) {
  const input = PricePreviewInput.parse(raw);
  const s = await getCommerceSettings(tx);
  return priceLines(tx, input.items, { orderDiscountVnd: input.discountVnd, shippingFeeVnd: input.shippingFeeVnd, pricesIncludeVat: s.pricesIncludeVat, maxDiscountPct: await discountLimit(tx, opts.unlimitedDiscount) });
}

// ===================== Đơn hàng =====================

export const ORDER_SOURCES = ['manual', 'chat', 'lead', 'deal', 'quote', 'api', 'shopee', 'tiktok_shop'] as const;
/** Đơn từ sàn TMĐT (M12b): sàn thu hộ, không nhắc nợ khách, sàn xuất hoá đơn */
export const MARKETPLACE_SOURCES = ['shopee', 'tiktok_shop'] as const;
const phone = z.string().trim().max(20).optional().nullable().transform((v, ctx) => {
  if (!v) return null;
  const n = normalizeVnPhone(v);
  if (!n) { ctx.addIssue({ code: 'custom', message: 'Số điện thoại không hợp lệ' }); return z.NEVER; }
  return n;
});
const ShippingFields = {
  recipientName: z.string().trim().max(120).optional().nullable(),
  recipientPhone: phone,
  shipAddress: z.string().trim().max(500).optional().nullable(),
  note: z.string().trim().max(2000).optional().nullable(),
  cod: z.boolean().optional(),
};

export const CreateOrderInput = z.object({
  contactId: z.string().uuid(),
  items: z.array(LineInput).min(1, 'Đơn cần ít nhất một sản phẩm').max(200),
  discountVnd: z.number().int().min(0).optional(),
  shippingFeeVnd: z.number().int().min(0).max(100_000_000).optional(),
  ownerId: z.string().uuid().optional().nullable(),
  ...ShippingFields,
  /** Trường tùy chỉnh của đơn (hợp đồng): số HĐ, CCCD người mua... */
  custom: z.record(z.string(), z.unknown()).optional(),
});

/** Mã đơn ngắn, dễ đọc qua điện thoại, không cần đếm bảng (tránh khóa/quét toàn bảng khi scale). */
export function orderCode(now = new Date(), prefix = 'DH'): string {
  const d = now.toISOString().slice(2, 10).replace(/-/g, '');
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let r = '';
  for (let i = 0; i < 5; i++) r += alphabet[Math.floor(Math.random() * alphabet.length)];
  return `${prefix}${d}${r}`;
}

/** Ghi lại toàn bộ dòng hàng của đơn hoặc báo giá (dùng chung). */
export async function writePricedLines(tx: Tx, tenantId: string, table: 'order_items' | 'quote_items', parentId: string, lines: PricedLine[]) {
  const key = table === 'order_items' ? 'order_id' : 'quote_id';
  await tx.deleteFrom(table).where(key as any, '=', parentId).execute();
  await tx.insertInto(table).values(lines.map((l, i) => ({
    tenant_id: tenantId, id: newId(), [key]: parentId, product_id: l.productId, product_name: l.name, sku: l.sku, unit: l.unit, quantity: l.quantity,
    unit_price_vnd: l.unitPrice, discount_pct: l.discountPct, discount_vnd: l.discountVnd, vat_rate: l.vatRate, vat_vnd: l.vatVnd, line_total_vnd: l.lineTotal,
    track_stock: l.trackStock, position: i,
  })) as any).execute();
}

export const totalsColumns = (t: Totals) => ({ subtotal_vnd: t.subtotal, discount_vnd: t.discount, shipping_fee_vnd: t.shippingFee, vat_vnd: t.vat, total_vnd: t.total, prices_include_vat: t.pricesIncludeVat });

async function history(tx: Tx, tenantId: string, orderId: string, from: string | null, to: string, actor: Actor, note?: string | null) {
  await tx.insertInto('order_status_history').values({ tenant_id: tenantId, id: newId(), order_id: orderId, from_status: from, to_status: to, note: note ?? null, actor_type: actor.type, actor_id: actor.id ?? null }).execute();
}

const fmt = (n: number) => `${n.toLocaleString('vi-VN')}đ`;

/**
 * Tạo đơn nháp. Giá, VAT, tổng do server tính (L01). Chi nhánh bán: chi nhánh người tạo, không có thì của khách.
 * Địa chỉ giao bỏ trống thì lấy từ hồ sơ khách.
 */
export async function createOrder(tx: Tx, tenantId: string, raw: z.input<typeof CreateOrderInput>, actor: Actor, opts: {
  branchId?: string | null; unlimitedDiscount?: boolean; source?: (typeof ORDER_SOURCES)[number];
  dealId?: string | null; leadId?: string | null; quoteId?: string | null; fixedPrices?: Map<string, number>; access?: DataAccess;
  /** Chép trường cùng mã từ lead hoặc cơ hội (A4) */
  carryFrom?: { entity: CustomEntity; custom: unknown };
} = {}) {
  const input = CreateOrderInput.parse(raw);
  // Đơn do kênh/agent tạo không bị chặn vì thiếu trường; nhân viên tạo tay thì kiểm trường bắt buộc
  let custom = await resolveCustom(tx, 'order', input.custom, {}, { creating: true, checkRequired: !!opts.access && actor.type === 'user' && !opts.carryFrom && !opts.quoteId, access: opts.access, trusted: trustedWrite(actor, opts.access) });
  if (opts.carryFrom) custom = await carryCustom(tx, opts.carryFrom.entity, 'order', opts.carryFrom.custom, custom);
  if (opts.access && actor.type === 'user') await assertStageFields(tx, 'order', custom, 'draft');
  const contact = await tx.selectFrom('contacts').select(['id', 'full_name', 'phone', 'address', 'branch_id', 'owner_id']).where('id', '=', input.contactId).where('deleted_at', 'is', null)
    .where(contactScope(opts.access)).executeTakeFirst();
  if (!contact) throw notFound('khách hàng');
  const s = await getCommerceSettings(tx);
  const { lines, totals } = await priceLines(tx, input.items, {
    orderDiscountVnd: input.discountVnd, shippingFeeVnd: input.shippingFeeVnd, pricesIncludeVat: s.pricesIncludeVat,
    maxDiscountPct: opts.fixedPrices ? null : await discountLimit(tx, opts.unlimitedDiscount), fixedPrices: opts.fixedPrices,
  });
  // Căn Chưa mở bán, CĐT khoá: chặn ngay lúc tạo đơn, không đợi đến lúc xác nhận
  await assertSellable(tx, lines.filter((l) => l.trackStock).map((l) => l.productId));
  const id = newId();
  const code = orderCode();
  const branchId = opts.branchId ?? contact.branch_id ?? null;
  const order = await tx.insertInto('orders').values({
    tenant_id: tenantId, id, code, contact_id: contact.id, branch_id: branchId, status: 'draft', created_by_type: actor.type, ...totalsColumns(totals),
    recipient_name: input.recipientName || contact.full_name, recipient_phone: input.recipientPhone ?? contact.phone ?? null, ship_address: input.shipAddress || contact.address || null,
    note: input.note ?? null, cod: input.cod ?? false, owner_id: input.ownerId ?? (actor.type === 'user' ? actor.id : contact.owner_id) ?? null,
    source: opts.source ?? (actor.type === 'agent' ? 'chat' : 'manual'), deal_id: opts.dealId ?? null, lead_id: opts.leadId ?? null, quote_id: opts.quoteId ?? null,
    custom: json(custom),
  }).returningAll().executeTakeFirstOrThrow();
  await writePricedLines(tx, tenantId, 'order_items', id, lines);
  await history(tx, tenantId, id, null, 'draft', actor);
  await addTimeline(tx, tenantId, contact.id, 'order.created', `Đơn ${code}: ${fmt(totals.total)}`, actor, id);
  await audit(tx, tenantId, actor, 'order.create', 'order', id, null, { code, total: totals.total, items: lines.length, source: order.source });
  await enqueue(tx, Topics.OrderCreated, createEvent({ type: Topics.OrderCreated, tenantId, actor, data: { orderId: id, code, totalVnd: totals.total, contactId: contact.id } }));
  return { ...order, totalVnd: totals.total };
}

/** Đơn trong phạm vi dữ liệu người xem (theo khách của đơn). `lock` khóa dòng để đổi trạng thái an toàn. */
export async function scopedOrder(tx: Tx, id: string, access?: DataAccess, lock = false) {
  let q = tx.selectFrom('orders').innerJoin('contacts', 'contacts.id', 'orders.contact_id').selectAll('orders').where('orders.id', '=', id).where(contactScope(access));
  if (lock) q = q.forUpdate('orders' as any);
  const o = await q.executeTakeFirst();
  if (!o) throw notFound('đơn hàng');
  return o;
}

export const UpdateOrderInput = z.object({
  items: z.array(LineInput).min(1).max(200).optional(),
  discountVnd: z.number().int().min(0).optional(),
  shippingFeeVnd: z.number().int().min(0).max(100_000_000).optional(),
  ownerId: z.string().uuid().optional().nullable(),
  ...ShippingFields,
  custom: z.record(z.string(), z.unknown()).optional(),
});

/** L05: nháp sửa tự do; đã xác nhận chỉ sửa giao hàng, ghi chú, phí ship; đang giao trở đi chỉ sửa ghi chú. */
export async function updateOrder(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { access?: DataAccess; unlimitedDiscount?: boolean } = {}) {
  const input = UpdateOrderInput.parse(raw);
  const o = await scopedOrder(tx, id, opts.access, true);
  if (o.status === 'cancelled') throw invalid('Đơn đã hủy, không sửa được');
  const pricing = input.items !== undefined || input.discountVnd !== undefined || input.shippingFeeVnd !== undefined;
  if ((input.items || input.discountVnd !== undefined) && o.status !== 'draft') throw invalid('Đơn đã xác nhận: muốn đổi hàng hoặc chiết khấu hãy đưa đơn về nháp');
  if (input.shippingFeeVnd !== undefined && !['draft', 'confirmed'].includes(o.status)) throw invalid('Chỉ đổi phí ship khi đơn chưa giao');
  const shipping = input.recipientName !== undefined || input.recipientPhone !== undefined || input.shipAddress !== undefined || input.cod !== undefined;
  if (shipping && !['draft', 'confirmed'].includes(o.status)) throw invalid('Đơn đang giao hoặc đã xong: không đổi thông tin giao hàng');
  const set: Record<string, unknown> = {};
  if (pricing) {
    const items = input.items ?? (await tx.selectFrom('order_items').select(['product_id', 'quantity', 'discount_pct']).where('order_id', '=', id).orderBy('position').execute())
      .map((i) => ({ productId: i.product_id, quantity: i.quantity, discountPct: Number(i.discount_pct) }));
    // L03: đơn nháp tính lại theo giá danh mục hiện tại; đơn đã xác nhận giữ nguyên đơn giá đã chốt
    const fixed = o.status === 'draft' && !o.quote_id ? undefined
      : new Map((await tx.selectFrom('order_items').select(['product_id', 'unit_price_vnd']).where('order_id', '=', id).execute()).map((i) => [i.product_id, Number(i.unit_price_vnd)]));
    const { lines, totals } = await priceLines(tx, items, {
      orderDiscountVnd: input.discountVnd ?? Number(o.discount_vnd), shippingFeeVnd: input.shippingFeeVnd ?? Number(o.shipping_fee_vnd), pricesIncludeVat: o.prices_include_vat,
      maxDiscountPct: fixed ? null : await discountLimit(tx, opts.unlimitedDiscount), fixedPrices: fixed, requireActive: !fixed,
    });
    if (input.items) await assertSellable(tx, lines.filter((l) => l.trackStock).map((l) => l.productId));
    if (input.items || o.status === 'draft') await writePricedLines(tx, tenantId, 'order_items', id, lines);
    Object.assign(set, totalsColumns(totals), { payment_status: paymentStatus(Number(o.paid_vnd), totals.total) });
  }
  if (input.recipientName !== undefined) set.recipient_name = input.recipientName || null;
  if (input.recipientPhone !== undefined) set.recipient_phone = input.recipientPhone;
  if (input.shipAddress !== undefined) set.ship_address = input.shipAddress || null;
  if (input.note !== undefined) set.note = input.note || null;
  if (input.cod !== undefined) set.cod = input.cod;
  if (input.ownerId !== undefined) set.owner_id = input.ownerId;
  if (input.custom !== undefined) {
    const custom = await resolveCustom(tx, 'order', input.custom, (o.custom ?? {}) as Record<string, unknown>, { access: opts.access, recordId: id, trusted: trustedWrite(actor, opts.access) });
    await assertStageFields(tx, 'order', custom, o.status);
    set.custom = json(custom);
  }
  if (!Object.keys(set).length) return getOrder(tx, id, opts.access);
  await tx.updateTable('orders').set({ ...set, updated_at: sql`now()` }).where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'order.update', 'order', id, { total: Number(o.total_vnd) }, { ...set, items: input.items?.length });
  return getOrder(tx, id, opts.access);
}

/** Trạng thái thanh toán tính từ số đã thu so với tổng (L07), không ghi tay. */
export function paymentStatus(paid: number, total: number): 'unpaid' | 'partial' | 'paid' | 'overpaid' {
  if (paid <= 0) return total <= 0 ? 'paid' : 'unpaid';
  if (paid < total) return 'partial';
  return paid === total ? 'paid' : 'overpaid';
}

const STATUS_LABEL: Record<string, string> = { draft: 'Nháp', confirmed: 'Đã xác nhận', shipping: 'Đang giao', completed: 'Hoàn thành', cancelled: 'Đã hủy' };

async function orderLines(tx: Tx, orderId: string) {
  return (await tx.selectFrom('order_items').select(['product_id', 'product_name', 'quantity', 'track_stock']).where('order_id', '=', orderId).execute())
    .map((l) => ({ productId: l.product_id, name: l.product_name ?? '', quantity: l.quantity, trackStock: l.track_stock }));
}

async function warehouseOf(tx: Tx, o: { branch_id?: string | null }) {
  return o.branch_id ?? defaultBranchId(tx);
}

async function transition(tx: Tx, tenantId: string, o: { id: string; code: string; contact_id: string; status: string }, to: string, actor: Actor, set: Record<string, unknown> = {}, note?: string | null) {
  // Bắt buộc theo giai đoạn (A3): ví dụ số hợp đồng bắt buộc khi đơn sang "Đã xác nhận"
  const cur = await tx.selectFrom('orders').select('custom').where('id', '=', o.id).executeTakeFirst();
  if (actor.type !== 'system') await assertStageFields(tx, 'order', cur?.custom, to);
  await tx.updateTable('orders').set({ status: to, ...set, updated_at: sql`now()` }).where('id', '=', o.id).execute();
  await history(tx, tenantId, o.id, o.status, to, actor, note);
  await addTimeline(tx, tenantId, o.contact_id, `order.${to}`, `Đơn ${o.code}: ${STATUS_LABEL[to] ?? to}${note ? ` (${note})` : ''}`, actor, o.id);
  await audit(tx, tenantId, actor, `order.${to}`, 'order', o.id, { status: o.status }, { status: to, ...(note ? { note } : {}) });
  await enqueue(tx, Topics.OrderStatusChanged, createEvent({ type: Topics.OrderStatusChanged, tenantId, actor, data: { orderId: o.id, code: o.code, contactId: o.contact_id, from: o.status, to } }));
}

/** Xác nhận đơn: chốt giá, giữ hàng ở kho chi nhánh của đơn (L04); thiếu hàng thì không xác nhận được. */
export async function confirmOrder(tx: Tx, tenantId: string, id: string, actor: Actor, opts: { access?: DataAccess } = {}) {
  const o = await scopedOrder(tx, id, opts.access, true);
  if (o.status !== 'draft') throw invalid(`Đơn đang ở trạng thái ${STATUS_LABEL[o.status]}, chỉ xác nhận được đơn nháp`);
  const branchId = await warehouseOf(tx, o);
  const lines = await orderLines(tx, id);
  // Căn, lô đang giữ chỗ cho khách khác thì không cọc được; giữ chỗ của chính khách chuyển thành đã cọc (Q2)
  await claimHoldsForOrder(tx, tenantId, o, lines.filter((l) => l.trackStock).map((l) => l.productId), actor);
  await stockForOrder(tx, tenantId, { orderId: id, orderCode: o.code, branchId, kind: 'reserve', lines }, actor);
  await transition(tx, tenantId, o, 'confirmed', actor, { confirmed_at: sql`now()`, branch_id: branchId });
  return getOrder(tx, id, opts.access);
}

/** Về nháp để đổi hàng (L05): nhả hàng đang giữ. */
export async function reopenOrderDraft(tx: Tx, tenantId: string, id: string, actor: Actor, opts: { access?: DataAccess } = {}) {
  const o = await scopedOrder(tx, id, opts.access, true);
  if (o.status !== 'confirmed') throw invalid('Chỉ đưa về nháp được đơn đã xác nhận, chưa giao');
  await stockForOrder(tx, tenantId, { orderId: id, orderCode: o.code, branchId: await warehouseOf(tx, o), kind: 'release', lines: await orderLines(tx, id) }, actor);
  await transition(tx, tenantId, o, 'draft', actor, { confirmed_at: null }, 'Về nháp để sửa');
  return getOrder(tx, id, opts.access);
}

/** Giao hàng: trừ tồn thực, bỏ phần đang giữ (L04). */
export async function shipOrder(tx: Tx, tenantId: string, id: string, actor: Actor, opts: { access?: DataAccess } = {}) {
  const o = await scopedOrder(tx, id, opts.access, true);
  if (o.status !== 'confirmed') throw invalid('Chỉ giao được đơn đã xác nhận');
  await stockForOrder(tx, tenantId, { orderId: id, orderCode: o.code, branchId: await warehouseOf(tx, o), kind: 'ship', lines: await orderLines(tx, id) }, actor);
  await transition(tx, tenantId, o, 'shipping', actor, { shipped_at: sql`now()` });
  return getOrder(tx, id, opts.access);
}

/** Hoàn thành: khách đã nhận. Bán tại quầy (đơn đã xác nhận) thì xuất kho và hoàn thành luôn. */
export async function completeOrder(tx: Tx, tenantId: string, id: string, actor: Actor, opts: { access?: DataAccess } = {}) {
  const o = await scopedOrder(tx, id, opts.access, true);
  if (!['confirmed', 'shipping'].includes(o.status)) throw invalid('Chỉ hoàn thành được đơn đã xác nhận hoặc đang giao');
  if (o.status === 'confirmed') {
    await stockForOrder(tx, tenantId, { orderId: id, orderCode: o.code, branchId: await warehouseOf(tx, o), kind: 'ship', lines: await orderLines(tx, id) }, actor);
  }
  await transition(tx, tenantId, o, 'completed', actor, { completed_at: sql`now()`, ...(o.status === 'confirmed' ? { shipped_at: sql`now()` } : {}) });
  return getOrder(tx, id, opts.access);
}

export const CancelOrderInput = z.object({
  reasonId: z.string({ error: 'Chọn lý do hủy' }).uuid('Chọn lý do hủy'),
  note: z.string().trim().max(1000).optional(),
});
/** Hủy đơn (L06): bắt lý do; nhả hàng giữ hoặc nhập lại kho; đơn đã thu tiền phải hoàn tiền trước; đơn hoàn thành không hủy. */
export async function cancelOrder(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { access?: DataAccess } = {}) {
  const input = CancelOrderInput.parse(raw);
  const o = await scopedOrder(tx, id, opts.access, true);
  if (o.status === 'completed') throw invalid('Đơn đã hoàn thành, không hủy được');
  if (o.status === 'cancelled') throw invalid('Đơn đã hủy');
  if (Number(o.paid_vnd) > 0) throw new DomainError('conflict', `Đơn đã thu ${fmt(Number(o.paid_vnd))}; ghi nhận hoàn tiền trước khi hủy`);
  const reason = await tx.selectFrom('sales_reasons').select(['id', 'label', 'needs_note']).where('id', '=', input.reasonId).where('kind', '=', 'order_cancelled').executeTakeFirst();
  if (!reason) throw invalid('Lý do hủy không hợp lệ');
  if (reason.needs_note && !input.note) throw invalid(`Lý do "${reason.label}" cần ghi chú thêm`);
  const branchId = o.status === 'draft' ? null : await warehouseOf(tx, o);
  if (branchId) {
    await stockForOrder(tx, tenantId, { orderId: id, orderCode: o.code, branchId, kind: o.status === 'shipping' ? 'return' : 'release', lines: await orderLines(tx, id) }, actor);
  }
  await transition(tx, tenantId, o, 'cancelled', actor, { cancelled_at: sql`now()`, cancel_reason_id: reason.id, cancel_note: input.note ?? null }, input.note ? `${reason.label}: ${input.note}` : reason.label);
  return getOrder(tx, id, opts.access);
}

// ===================== Xem =====================

export const OrderFilter = z.object({
  status: z.string().max(30).optional(),
  paymentStatus: z.enum(['unpaid', 'partial', 'paid', 'overpaid', 'due']).optional(),
  contactId: z.string().uuid().optional(),
  source: z.enum(ORDER_SOURCES).optional(),
  owner: z.string().max(40).optional(),
  branchId: z.string().uuid().optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** Lọc theo trường tùy chỉnh (JSON) */
  cf: CustomFilter,
});

/** Danh sách đơn phân trang phía server; `q` tìm theo mã đơn hoặc tên/SĐT khách. */
export async function listOrders(tx: Tx, query: ListQuery, f: z.infer<typeof OrderFilter>, access?: DataAccess): Promise<Page<Record<string, unknown>>> {
  let qb = tx.selectFrom('orders').innerJoin('contacts', 'contacts.id', 'orders.contact_id').leftJoin('users as o', 'o.id', 'orders.owner_id')
    .leftJoin('branches as b', 'b.id', 'orders.branch_id').where(contactScope(access))
    .select(['orders.id', 'orders.code', 'orders.status', 'orders.payment_status', 'orders.total_vnd', 'orders.paid_vnd', 'orders.source', 'orders.cod', 'orders.created_by_type',
      'orders.created_at', 'orders.confirmed_at', 'contacts.full_name', 'contacts.phone', 'orders.contact_id', 'o.full_name as owner_name', 'b.name as branch_name', 'orders.custom',
      sql<number>`(select count(*)::int from order_items i where i.order_id = orders.id)`.as('item_count')]);
  if (f.status === 'open') qb = qb.where('orders.status', 'in', ['draft', 'confirmed', 'shipping']);
  else if (f.status) qb = qb.where('orders.status', '=', f.status);
  if (f.paymentStatus === 'due') qb = qb.where('orders.payment_status', 'in', ['unpaid', 'partial']).where('orders.status', 'not in', ['draft', 'cancelled']);
  else if (f.paymentStatus) qb = qb.where('orders.payment_status', '=', f.paymentStatus);
  if (f.contactId) qb = qb.where('orders.contact_id', '=', f.contactId);
  if (f.source) qb = qb.where('orders.source', '=', f.source);
  if (f.branchId) qb = qb.where('orders.branch_id', '=', f.branchId);
  if (f.owner === 'me' && access) qb = qb.where('orders.owner_id', '=', access.userId);
  else if (f.owner && /^[0-9a-f-]{36}$/i.test(f.owner)) qb = qb.where('orders.owner_id', '=', f.owner);
  if (f.from) qb = qb.where(sql`(orders.created_at at time zone 'Asia/Ho_Chi_Minh')::date`, '>=', f.from);
  if (f.to) qb = qb.where(sql`(orders.created_at at time zone 'Asia/Ho_Chi_Minh')::date`, '<=', f.to);
  if (query.q) { const q = query.q; qb = qb.where((eb) => eb.or([eb('orders.code', 'ilike', `%${likeEsc(q)}%`), contactSearch(q)(eb)])); }
  if (f.cf) qb = qb.where(customWhere('orders', await checkCustomFilter(tx, 'order', f.cf, access)));
  const redact = await customRedactor(tx, 'order', access);
  const page = await paginate<Record<string, unknown>>(qb, query, { created_at: 'orders.created_at', total_vnd: 'orders.total_vnd', code: 'orders.code' }, { defaultSort: 'created_at:desc', tiebreak: 'orders.id' });
  return { ...page, items: page.items.map(redact) };
}

/** Số đơn theo nhóm cho các nút lọc nhanh. */
export async function orderCounts(tx: Tx, access?: DataAccess) {
  const r = await tx.selectFrom('orders').innerJoin('contacts', 'contacts.id', 'orders.contact_id').where(contactScope(access)).select([
    sql<number>`count(*) filter (where orders.status = 'draft')::int`.as('draft'),
    sql<number>`count(*) filter (where orders.status = 'confirmed')::int`.as('confirmed'),
    sql<number>`count(*) filter (where orders.status = 'shipping')::int`.as('shipping'),
    sql<number>`count(*) filter (where orders.status not in ('draft','cancelled') and orders.payment_status in ('unpaid','partial'))::int`.as('due'),
    sql<string>`coalesce(sum(orders.total_vnd - orders.paid_vnd) filter (where orders.status not in ('draft','cancelled') and orders.payment_status in ('unpaid','partial')), 0)`.as('due_vnd'),
  ]).executeTakeFirst();
  return { draft: r?.draft ?? 0, confirmed: r?.confirmed ?? 0, shipping: r?.shipping ?? 0, due: r?.due ?? 0, dueVnd: Number(r?.due_vnd ?? 0) };
}

export async function getOrder(tx: Tx, id: string, access?: DataAccess) {
  const o = await scopedOrder(tx, id, access);
  const [contact, items, hist, payments, owner, branch, reason, quote, deal] = await Promise.all([
    tx.selectFrom('contacts').select(['id', 'full_name', 'phone', 'email', 'address']).where('id', '=', o.contact_id).executeTakeFirst(),
    tx.selectFrom('order_items').selectAll().where('order_id', '=', id).orderBy('position').execute(),
    tx.selectFrom('order_status_history as h').leftJoin('users as u', (j) => j.on('h.actor_type', '=', 'user').on(sql`u.id::text`, '=', sql.ref('h.actor_id')))
      .select(['h.id', 'h.from_status', 'h.to_status', 'h.note', 'h.actor_type', 'u.full_name as actor_name', 'h.changed_at']).where('h.order_id', '=', id).orderBy('h.changed_at', 'desc').execute(),
    tx.selectFrom('payments as p').leftJoin('users as u', 'u.id', 'p.recorded_by').select(['p.id', 'p.kind', 'p.method', 'p.provider', 'p.provider_txn_id', 'p.amount_vnd', 'p.status', 'p.note', 'p.paid_at', 'p.created_at', 'u.full_name as recorded_by_name']).where('p.order_id', '=', id).orderBy('p.paid_at', 'desc').execute(),
    o.owner_id ? tx.selectFrom('users').select(['id', 'full_name']).where('id', '=', o.owner_id).executeTakeFirst() : undefined,
    o.branch_id ? tx.selectFrom('branches').select(['id', 'name']).where('id', '=', o.branch_id).executeTakeFirst() : undefined,
    o.cancel_reason_id ? tx.selectFrom('sales_reasons').select(['id', 'label']).where('id', '=', o.cancel_reason_id).executeTakeFirst() : undefined,
    o.quote_id ? tx.selectFrom('quotes').select(['id', 'code', 'version']).where('id', '=', o.quote_id).executeTakeFirst() : undefined,
    o.deal_id ? tx.selectFrom('deals').select(['id', 'title']).where('id', '=', o.deal_id).executeTakeFirst() : undefined,
  ]);
  const num = (v: unknown) => Number(v ?? 0);
  const { tenant_id: _t, ...rest } = o;
  return {
    ...(await customRedactor(tx, 'order', access))(rest), total_vnd: num(o.total_vnd), paid_vnd: num(o.paid_vnd), subtotal_vnd: num(o.subtotal_vnd), discount_vnd: num(o.discount_vnd), shipping_fee_vnd: num(o.shipping_fee_vnd),
    vat_vnd: num(o.vat_vnd), due_vnd: Math.max(num(o.total_vnd) - num(o.paid_vnd), 0),
    contact, owner: owner ?? null, branch: branch ?? null, cancel_reason_label: reason?.label ?? null, quote: quote ?? null, deal: deal ?? null,
    items: items.map(({ tenant_id: _x, ...i }) => ({ ...i, unit_price_vnd: num(i.unit_price_vnd), discount_pct: num(i.discount_pct), discount_vnd: num(i.discount_vnd), vat_vnd: num(i.vat_vnd), line_total_vnd: num(i.line_total_vnd) })),
    history: hist, payments: payments.map((p) => ({ ...p, amount_vnd: num(p.amount_vnd) })),
  };
}
