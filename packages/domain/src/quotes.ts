import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { audit } from './audit';
import { addTimeline, contactSearch, likeEsc } from './contacts';
import { invalid, notFound } from './errors';
import { paginate, type ListQuery, type Page } from './list';
import { createOrder, discountLimit, LineInput, orderCode, priceLines, totalsColumns, writePricedLines } from './orders';
import { getCommerceSettings } from './products';
import { contactScope, type DataAccess } from './scope';

/** Ngày hôm nay theo giờ Việt Nam (YYYY-MM-DD). */
export function vnToday(now = new Date()) {
  return new Date(now.getTime() + 7 * 3600_000).toISOString().slice(0, 10);
}
export function addDays(date: string, days: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày dạng YYYY-MM-DD');

export const QuoteInput = z.object({
  contactId: z.string().uuid(),
  items: z.array(LineInput).min(1, 'Báo giá cần ít nhất một sản phẩm').max(200),
  discountVnd: z.number().int().min(0).optional(),
  shippingFeeVnd: z.number().int().min(0).max(100_000_000).optional(),
  validUntil: dateStr.optional(),
  terms: z.string().trim().max(4000).optional().nullable(),
  note: z.string().trim().max(2000).optional().nullable(),
  dealId: z.string().uuid().optional().nullable(),
  ownerId: z.string().uuid().optional().nullable(),
});
export const UpdateQuoteInput = QuoteInput.omit({ contactId: true }).partial();

/** Trạng thái hiển thị: báo giá nháp/đã gửi quá hạn thì là "hết hạn" (tính khi đọc, không cần job). */
export function quoteDisplayStatus(q: { status: string; valid_until: string }, today = vnToday()) {
  return ['draft', 'sent'].includes(q.status) && q.valid_until < today ? 'expired' : q.status;
}

async function scopedQuote(tx: Tx, id: string, access?: DataAccess, lock = false) {
  let q = tx.selectFrom('quotes').innerJoin('contacts', 'contacts.id', 'quotes.contact_id').selectAll('quotes').where('quotes.id', '=', id).where(contactScope(access));
  if (lock) q = q.forUpdate('quotes' as any);
  const r = await q.executeTakeFirst();
  if (!r) throw notFound('báo giá');
  return r;
}

const fmt = (n: number) => `${n.toLocaleString('vi-VN')}đ`;

async function quoteEvent(tx: Tx, tenantId: string, actor: Actor, q: { id: string; code: string; version: number; contact_id: string }, status: string) {
  await enqueue(tx, Topics.QuoteUpdated, createEvent({ type: Topics.QuoteUpdated, tenantId, actor, data: { quoteId: q.id, code: q.code, version: q.version, contactId: q.contact_id, status } }));
}

/** Tạo báo giá nháp. Giá lấy từ danh mục, chiết khấu theo hạn mức như đơn hàng. */
export async function createQuote(tx: Tx, tenantId: string, raw: unknown, actor: Actor, opts: { access?: DataAccess; unlimitedDiscount?: boolean; branchId?: string | null } = {}) {
  const input = QuoteInput.parse(raw);
  const contact = await tx.selectFrom('contacts').select(['id', 'company_id', 'branch_id', 'owner_id']).where('id', '=', input.contactId).where('deleted_at', 'is', null)
    .where(contactScope(opts.access)).executeTakeFirst();
  if (!contact) throw notFound('khách hàng');
  const s = await getCommerceSettings(tx);
  const { lines, totals } = await priceLines(tx, input.items, {
    orderDiscountVnd: input.discountVnd, shippingFeeVnd: input.shippingFeeVnd, pricesIncludeVat: s.pricesIncludeVat, maxDiscountPct: await discountLimit(tx, opts.unlimitedDiscount),
  });
  const today = vnToday();
  const validUntil = input.validUntil ?? addDays(today, s.quoteValidDays);
  if (validUntil < today) throw invalid('Hạn báo giá phải từ hôm nay trở đi');
  const id = newId();
  const code = orderCode(new Date(), 'BG');
  const q = await tx.insertInto('quotes').values({
    tenant_id: tenantId, id, code, version: 1, contact_id: contact.id, company_id: contact.company_id ?? null, deal_id: input.dealId ?? null,
    owner_id: input.ownerId ?? (actor.type === 'user' ? actor.id : contact.owner_id) ?? null, branch_id: opts.branchId ?? contact.branch_id ?? null,
    valid_until: validUntil, terms: input.terms ?? s.quoteTerms, note: input.note ?? null, created_by_type: actor.type, ...totalsColumns(totals),
  }).returningAll().executeTakeFirstOrThrow();
  await writePricedLines(tx, tenantId, 'quote_items', id, lines);
  await addTimeline(tx, tenantId, contact.id, 'quote.created', `Báo giá ${code}: ${fmt(totals.total)}`, actor, id);
  await audit(tx, tenantId, actor, 'quote.create', 'quote', id, null, { code, total: totals.total, items: lines.length });
  return getQuote(tx, q.id, opts.access);
}

/**
 * Sửa báo giá. Nháp sửa tại chỗ. Đã gửi thì tạo phiên bản mới (nháp, cùng mã) và đánh dấu bản cũ "đã thay thế",
 * để khách và nhân viên luôn đối chiếu được bản đã gửi.
 */
export async function updateQuote(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { access?: DataAccess; unlimitedDiscount?: boolean } = {}) {
  const input = UpdateQuoteInput.parse(raw);
  const q = await scopedQuote(tx, id, opts.access, true);
  if (!['draft', 'sent'].includes(q.status)) throw invalid('Báo giá đã chốt hoặc đã được thay thế, không sửa được');
  const items = input.items ?? (await tx.selectFrom('quote_items').select(['product_id', 'quantity', 'discount_pct']).where('quote_id', '=', id).orderBy('position').execute())
    .map((i) => ({ productId: i.product_id, quantity: i.quantity, discountPct: Number(i.discount_pct) }));
  const s = await getCommerceSettings(tx);
  const { lines, totals } = await priceLines(tx, items, {
    orderDiscountVnd: input.discountVnd ?? Number(q.discount_vnd), shippingFeeVnd: input.shippingFeeVnd ?? Number(q.shipping_fee_vnd), pricesIncludeVat: s.pricesIncludeVat,
    maxDiscountPct: await discountLimit(tx, opts.unlimitedDiscount),
  });
  const validUntil = input.validUntil ?? (q.valid_until < vnToday() ? addDays(vnToday(), s.quoteValidDays) : q.valid_until);
  if (validUntil < vnToday()) throw invalid('Hạn báo giá phải từ hôm nay trở đi');
  const fields = {
    valid_until: validUntil, terms: input.terms !== undefined ? input.terms : q.terms, note: input.note !== undefined ? input.note : q.note,
    deal_id: input.dealId !== undefined ? input.dealId : q.deal_id, owner_id: input.ownerId !== undefined ? input.ownerId : q.owner_id, ...totalsColumns(totals),
  };
  if (q.status === 'draft') {
    await tx.updateTable('quotes').set({ ...fields, updated_at: sql`now()` }).where('id', '=', id).execute();
    await writePricedLines(tx, tenantId, 'quote_items', id, lines);
    await audit(tx, tenantId, actor, 'quote.update', 'quote', id, { total: Number(q.total_vnd) }, { total: totals.total });
    return getQuote(tx, id, opts.access);
  }
  const newIdV = newId();
  const max = await tx.selectFrom('quotes').select((eb) => eb.fn.max('version').as('v')).where('code', '=', q.code).executeTakeFirst();
  const version = Number(max?.v ?? q.version) + 1;
  await tx.insertInto('quotes').values({
    tenant_id: tenantId, id: newIdV, code: q.code, version, contact_id: q.contact_id, company_id: q.company_id, branch_id: q.branch_id, created_by_type: actor.type, ...fields,
  }).execute();
  await writePricedLines(tx, tenantId, 'quote_items', newIdV, lines);
  await tx.updateTable('quotes').set({ status: 'superseded', updated_at: sql`now()` }).where('id', '=', id).execute();
  await addTimeline(tx, tenantId, q.contact_id, 'quote.revised', `Báo giá ${q.code} bản ${version}: ${fmt(totals.total)}`, actor, newIdV);
  await audit(tx, tenantId, actor, 'quote.revise', 'quote', newIdV, { id, version: q.version, total: Number(q.total_vnd) }, { version, total: totals.total });
  return getQuote(tx, newIdV, opts.access);
}

/** Đánh dấu đã gửi khách (gửi qua kênh chat/email làm ở bước sau). */
export async function sendQuote(tx: Tx, tenantId: string, id: string, actor: Actor, opts: { access?: DataAccess } = {}) {
  const q = await scopedQuote(tx, id, opts.access, true);
  if (q.status !== 'draft') throw invalid('Chỉ gửi được báo giá nháp');
  if (q.valid_until < vnToday()) throw invalid('Báo giá đã hết hạn, hãy sửa hạn trước khi gửi');
  await tx.updateTable('quotes').set({ status: 'sent', sent_at: sql`now()`, updated_at: sql`now()` }).where('id', '=', id).execute();
  await addTimeline(tx, tenantId, q.contact_id, 'quote.sent', `Đã gửi báo giá ${q.code}${q.version > 1 ? ` bản ${q.version}` : ''}`, actor, id);
  await audit(tx, tenantId, actor, 'quote.send', 'quote', id, { status: q.status }, { status: 'sent' });
  await quoteEvent(tx, tenantId, actor, q, 'sent');
  return getQuote(tx, id, opts.access);
}

/** Khách đồng ý: tạo đơn nháp theo đúng giá và chiết khấu đã báo (giá chốt, không tính lại theo danh mục). */
export async function acceptQuote(tx: Tx, tenantId: string, id: string, actor: Actor, opts: { access?: DataAccess; branchId?: string | null } = {}) {
  const q = await scopedQuote(tx, id, opts.access, true);
  if (!['draft', 'sent'].includes(q.status)) throw invalid('Báo giá đã chốt hoặc đã được thay thế');
  if (q.valid_until < vnToday()) throw invalid('Báo giá đã hết hạn; sửa để tạo bản mới với giá hiện tại');
  const items = await tx.selectFrom('quote_items').select(['product_id', 'quantity', 'discount_pct', 'unit_price_vnd']).where('quote_id', '=', id).orderBy('position').execute();
  const order = await createOrder(tx, tenantId, {
    contactId: q.contact_id, items: items.map((i) => ({ productId: i.product_id, quantity: i.quantity, discountPct: Number(i.discount_pct) })),
    discountVnd: Number(q.discount_vnd), shippingFeeVnd: Number(q.shipping_fee_vnd), ownerId: q.owner_id, note: q.note,
  }, actor, {
    branchId: opts.branchId ?? q.branch_id, source: 'quote', quoteId: id, dealId: q.deal_id,
    fixedPrices: new Map(items.map((i) => [i.product_id, Number(i.unit_price_vnd)])), access: opts.access,
  });
  await tx.updateTable('quotes').set({ status: 'accepted', accepted_at: sql`now()`, order_id: order.id, updated_at: sql`now()` }).where('id', '=', id).execute();
  await addTimeline(tx, tenantId, q.contact_id, 'quote.accepted', `Khách đồng ý báo giá ${q.code}, tạo đơn ${order.code}`, actor, id);
  await audit(tx, tenantId, actor, 'quote.accept', 'quote', id, { status: q.status }, { status: 'accepted', orderId: order.id });
  await quoteEvent(tx, tenantId, actor, q, 'accepted');
  return { quote: await getQuote(tx, id, opts.access), order };
}

export const RejectQuoteInput = z.object({ note: z.string().trim().max(1000).optional() });
export async function rejectQuote(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { access?: DataAccess } = {}) {
  const input = RejectQuoteInput.parse(raw ?? {});
  const q = await scopedQuote(tx, id, opts.access, true);
  if (!['draft', 'sent'].includes(q.status)) throw invalid('Báo giá đã chốt hoặc đã được thay thế');
  await tx.updateTable('quotes').set({ status: 'rejected', rejected_at: sql`now()`, reject_note: input.note ?? null, updated_at: sql`now()` }).where('id', '=', id).execute();
  await addTimeline(tx, tenantId, q.contact_id, 'quote.rejected', `Khách từ chối báo giá ${q.code}${input.note ? `: ${input.note}` : ''}`, actor, id);
  await audit(tx, tenantId, actor, 'quote.reject', 'quote', id, { status: q.status }, { status: 'rejected', note: input.note });
  await quoteEvent(tx, tenantId, actor, q, 'rejected');
  return getQuote(tx, id, opts.access);
}

export const QuoteFilter = z.object({
  status: z.enum(['draft', 'sent', 'accepted', 'rejected', 'expired', 'superseded']).optional(),
  contactId: z.string().uuid().optional(),
  dealId: z.string().uuid().optional(),
  owner: z.string().max(40).optional(),
});

/** Danh sách báo giá (ẩn bản đã thay thế trừ khi lọc riêng). */
export async function listQuotes(tx: Tx, query: ListQuery, f: z.infer<typeof QuoteFilter>, access?: DataAccess): Promise<Page<Record<string, unknown>>> {
  const today = vnToday();
  let qb = tx.selectFrom('quotes').innerJoin('contacts', 'contacts.id', 'quotes.contact_id').leftJoin('users as o', 'o.id', 'quotes.owner_id').leftJoin('orders as od', 'od.id', 'quotes.order_id')
    .where(contactScope(access))
    .select(['quotes.id', 'quotes.code', 'quotes.version', 'quotes.status', 'quotes.valid_until', 'quotes.total_vnd', 'quotes.created_at', 'quotes.sent_at', 'quotes.contact_id',
      'contacts.full_name', 'contacts.phone', 'o.full_name as owner_name', 'quotes.order_id', 'od.code as order_code',
      sql<string>`case when quotes.status in ('draft','sent') and quotes.valid_until < ${today}::date then 'expired' else quotes.status end`.as('display_status')]);
  if (f.status === 'expired') qb = qb.where('quotes.status', 'in', ['draft', 'sent']).where('quotes.valid_until', '<', today);
  else if (f.status === 'draft' || f.status === 'sent') qb = qb.where('quotes.status', '=', f.status).where('quotes.valid_until', '>=', today);
  else if (f.status) qb = qb.where('quotes.status', '=', f.status);
  else qb = qb.where('quotes.status', '!=', 'superseded');
  if (f.contactId) qb = qb.where('quotes.contact_id', '=', f.contactId);
  if (f.dealId) qb = qb.where('quotes.deal_id', '=', f.dealId);
  if (f.owner === 'me' && access) qb = qb.where('quotes.owner_id', '=', access.userId);
  else if (f.owner && /^[0-9a-f-]{36}$/i.test(f.owner)) qb = qb.where('quotes.owner_id', '=', f.owner);
  if (query.q) { const q = query.q; qb = qb.where((eb) => eb.or([eb('quotes.code', 'ilike', `%${likeEsc(q)}%`), contactSearch(q)(eb)])); }
  return paginate(qb, query, { created_at: 'quotes.created_at', total_vnd: 'quotes.total_vnd', valid_until: 'quotes.valid_until' }, { defaultSort: 'created_at:desc', tiebreak: 'quotes.id' });
}

export async function getQuote(tx: Tx, id: string, access?: DataAccess) {
  const q = await scopedQuote(tx, id, access);
  const contact = await tx.selectFrom('contacts').select(['id', 'full_name', 'phone', 'email', 'address']).where('id', '=', q.contact_id).executeTakeFirst();
  const items = await tx.selectFrom('quote_items').selectAll().where('quote_id', '=', id).orderBy('position').execute();
  const versions = await tx.selectFrom('quotes').select(['id', 'version', 'status', 'total_vnd', 'created_at']).where('code', '=', q.code).orderBy('version', 'desc').execute();
  const owner = q.owner_id ? await tx.selectFrom('users').select(['id', 'full_name', 'email']).where('id', '=', q.owner_id).executeTakeFirst() : undefined;
  const company = q.company_id ? await tx.selectFrom('companies').select(['id', 'name', 'tax_code', 'address']).where('id', '=', q.company_id).executeTakeFirst() : undefined;
  const order = q.order_id ? await tx.selectFrom('orders').select(['id', 'code', 'status']).where('id', '=', q.order_id).executeTakeFirst() : undefined;
  const deal = q.deal_id ? await tx.selectFrom('deals').select(['id', 'title']).where('id', '=', q.deal_id).executeTakeFirst() : undefined;
  const num = (v: unknown) => Number(v ?? 0);
  const { tenant_id: _t, ...rest } = q;
  return {
    ...rest, display_status: quoteDisplayStatus(q), subtotal_vnd: num(q.subtotal_vnd), discount_vnd: num(q.discount_vnd), shipping_fee_vnd: num(q.shipping_fee_vnd),
    vat_vnd: num(q.vat_vnd), total_vnd: num(q.total_vnd), contact, owner: owner ?? null, company: company ?? null, order: order ?? null, deal: deal ?? null,
    items: items.map(({ tenant_id: _x, ...i }) => ({ ...i, unit_price_vnd: num(i.unit_price_vnd), discount_pct: num(i.discount_pct), discount_vnd: num(i.discount_vnd), vat_vnd: num(i.vat_vnd), line_total_vnd: num(i.line_total_vnd) })),
    versions: versions.map((v) => ({ ...v, total_vnd: num(v.total_vnd) })),
  };
}
