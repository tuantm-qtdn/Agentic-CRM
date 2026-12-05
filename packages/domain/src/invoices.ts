import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { audit } from './audit';
import { addTimeline } from './contacts';
import { DomainError, invalid, notFound } from './errors';
import { json } from './json';
import { paginate, type ListQuery, type Page } from './list';
import { getCommerceSettings } from './products';

/**
 * M12a Hoá đơn điện tử. CRM chỉ gửi dữ liệu đơn (lấy từ DB, không nhận giá từ người dùng) sang nhà cung cấp hoá đơn
 * và lưu kết quả. Luồng mặc định (D2): đơn thu đủ thì tạo nháp, kế toán xem rồi bấm Phát hành.
 * Hoàn tiền, huỷ đơn sau khi đã có hoá đơn chỉ tạo nháp điều chỉnh (D3), kế toán quyết.
 */

export const INVOICE_STATUSES = ['draft', 'issuing', 'issued', 'failed', 'cancelled', 'adjusted', 'replaced'] as const;
export const INVOICE_STATUS_LABEL: Record<string, string> = {
  draft: 'Nháp', issuing: 'Đang phát hành', issued: 'Đã phát hành', failed: 'Lỗi', cancelled: 'Đã huỷ', adjusted: 'Đã điều chỉnh', replaced: 'Đã thay thế',
};
export const INVOICE_KIND_LABEL: Record<string, string> = { original: 'Hoá đơn', adjustment: 'Điều chỉnh giảm', replacement: 'Thay thế' };

// ---------- Cài đặt ----------

const str = (max: number) => z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(max).nullish());
export const InvoiceSettings = z.object({
  enabled: z.boolean().default(false),
  /** draft: tạo nháp khi thu đủ, kế toán bấm phát hành (mặc định); auto: tự phát hành khi thu đủ */
  mode: z.enum(['draft', 'auto']).default('draft'),
  templateCode: str(20),
  series: str(20),
  sellerName: str(200),
  sellerTaxCode: z.preprocess((v) => (v === '' ? null : v), z.string().trim().regex(/^\d{10}(-\d{3})?$/, 'Mã số thuế gồm 10 số hoặc 10 số-3 số').nullish()),
  sellerAddress: str(300),
  /** Ký hiệu riêng theo chi nhánh: { <branchId>: 'C26TBB' } */
  branchSeries: z.record(z.string().uuid(), z.string().trim().min(1).max(20)).default({}),
});
export type InvoiceSettings = z.infer<typeof InvoiceSettings>;

export async function getInvoiceSettings(tx: Tx): Promise<InvoiceSettings> {
  const t = await tx.selectFrom('tenants').select('invoice_settings').executeTakeFirst();
  return InvoiceSettings.parse(t?.invoice_settings ?? {});
}
export async function saveInvoiceSettings(tx: Tx, tenantId: string, raw: unknown, actor: Actor) {
  const s = InvoiceSettings.parse(raw);
  await tx.updateTable('tenants').set({ invoice_settings: json(s) }).where('id', '=', tenantId).execute();
  await audit(tx, tenantId, actor, 'invoice.settings_updated', 'tenant', tenantId, null, { enabled: s.enabled, mode: s.mode });
  return s;
}

// ---------- Người mua ----------

export const InvoiceBuyerInput = z.object({
  type: z.enum(['company', 'person']),
  name: z.string().trim().min(1, 'Nhập tên người mua').max(200),
  companyName: str(300),
  taxCode: z.preprocess((v) => (v === '' ? null : v), z.string().trim().regex(/^\d{10}(-\d{3})?$/, 'Mã số thuế gồm 10 số hoặc 10 số-3 số').nullish()),
  address: str(300),
  email: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(200).email('Email nhận hoá đơn không hợp lệ').nullish()),
  idNumber: str(20),
}).superRefine((v, ctx) => {
  if (v.type === 'company' && !v.taxCode) ctx.addIssue({ code: 'custom', path: ['taxCode'], message: 'Hoá đơn công ty cần mã số thuế' });
  if (v.type === 'company' && !v.companyName) ctx.addIssue({ code: 'custom', path: ['companyName'], message: 'Nhập tên đơn vị' });
});
export type InvoiceBuyer = z.infer<typeof InvoiceBuyerInput>;

/** Người mua mặc định: công ty của khách (nếu có mã số thuế) hoặc cá nhân */
async function defaultBuyer(tx: Tx, contactId: string): Promise<InvoiceBuyer> {
  const c = await tx.selectFrom('contacts').leftJoin('companies as co', 'co.id', 'contacts.company_id')
    .select(['contacts.full_name', 'contacts.email', 'contacts.address', 'co.name as company_name', 'co.tax_code', 'co.address as company_address', 'co.email as company_email'])
    .where('contacts.id', '=', contactId).executeTakeFirstOrThrow();
  if (c.tax_code && c.company_name) {
    return { type: 'company', name: c.full_name, companyName: c.company_name, taxCode: c.tax_code, address: c.company_address ?? c.address ?? null, email: c.company_email ?? c.email ?? null, idNumber: null };
  }
  return { type: 'person', name: c.full_name, companyName: null, taxCode: null, address: c.address ?? null, email: c.email ?? null, idNumber: null };
}

// ---------- Dòng hàng ----------

export interface InvoiceLineRow { name: string; sku: string | null; unit: string | null; quantity: number; unitPriceVnd: number; discountVnd: number; vatRate: number; vatVnd: number; amountVnd: number }

/** Chụp dòng hàng và tổng tiền từ đơn trong DB (L03: dòng đơn đã chụp giá, thuế lúc bán). */
async function orderLines(tx: Tx, orderId: string) {
  const o = await tx.selectFrom('orders').select(['subtotal_vnd', 'discount_vnd', 'vat_vnd', 'total_vnd', 'shipping_fee_vnd']).where('id', '=', orderId).executeTakeFirstOrThrow();
  const items = await tx.selectFrom('order_items').select(['product_name', 'sku', 'unit', 'quantity', 'unit_price_vnd', 'discount_vnd', 'vat_rate', 'vat_vnd', 'line_total_vnd'])
    .where('order_id', '=', orderId).orderBy('position').orderBy('id').execute();
  const lines: InvoiceLineRow[] = items.map((i) => ({
    name: i.product_name ?? 'Hàng hoá', sku: i.sku ?? null, unit: i.unit ?? null, quantity: Number(i.quantity), unitPriceVnd: Number(i.unit_price_vnd),
    discountVnd: Number(i.discount_vnd), vatRate: Number(i.vat_rate), vatVnd: Number(i.vat_vnd), amountVnd: Number(i.line_total_vnd),
  }));
  const ship = Number(o.shipping_fee_vnd);
  if (ship > 0) lines.push({ name: 'Phí vận chuyển', sku: null, unit: 'lần', quantity: 1, unitPriceVnd: ship, discountVnd: 0, vatRate: 0, vatVnd: 0, amountVnd: ship });
  return { lines, subtotal: Number(o.subtotal_vnd), discount: Number(o.discount_vnd), vat: Number(o.vat_vnd), total: Number(o.total_vnd) };
}

// ---------- Đọc ----------

const invoiceSelect = (tx: Tx) => tx.selectFrom('invoices as i')
  .innerJoin('orders as o', 'o.id', 'i.order_id')
  .innerJoin('contacts as c', 'c.id', 'i.contact_id')
  .leftJoin('branches as b', 'b.id', 'i.branch_id')
  .leftJoin('users as u', 'u.id', 'i.issued_by')
  .selectAll('i')
  .select(['o.code as order_code', 'c.full_name as contact_name', 'b.name as branch_name', 'u.full_name as issued_by_name']);

export type InvoiceRow = Awaited<ReturnType<typeof getInvoice>>;
export async function getInvoice(tx: Tx, id: string) {
  const r = await invoiceSelect(tx).where('i.id', '=', id).executeTakeFirst();
  if (!r) throw notFound('hoá đơn');
  const original = r.original_id ? await tx.selectFrom('invoices').select(['id', 'invoice_no', 'series', 'template_code', 'status', 'issued_at', 'total_vnd']).where('id', '=', r.original_id).executeTakeFirst() : null;
  const related = await tx.selectFrom('invoices').select(['id', 'kind', 'status', 'invoice_no', 'total_vnd', 'created_at']).where('original_id', '=', id).orderBy('created_at').execute();
  return { ...r, original: original ?? null, related };
}

export const InvoiceFilter = z.object({
  status: z.enum(INVOICE_STATUSES).optional(),
  kind: z.enum(['original', 'adjustment', 'replacement']).optional(),
  /** Tháng dạng 2026-12 (theo giờ Việt Nam, theo ngày phát hành, chưa phát hành thì ngày tạo) */
  month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  branchId: z.string().uuid().optional(),
  orderId: z.string().uuid().optional(),
});
export type InvoiceFilter = z.infer<typeof InvoiceFilter>;

function monthRange(m: string) {
  const [y, mo] = m.split('-').map(Number) as [number, number];
  return [new Date(Date.UTC(y, mo - 1, 1) - 7 * 3_600_000), new Date(Date.UTC(y, mo, 1) - 7 * 3_600_000)] as const;
}

export async function listInvoices(tx: Tx, query: ListQuery, f: InvoiceFilter): Promise<Page<Record<string, unknown>>> {
  let qb = invoiceSelect(tx);
  if (f.status) qb = qb.where('i.status', '=', f.status);
  if (f.kind) qb = qb.where('i.kind', '=', f.kind);
  if (f.branchId) qb = qb.where('i.branch_id', '=', f.branchId);
  if (f.orderId) qb = qb.where('i.order_id', '=', f.orderId);
  if (f.month) {
    const [from, to] = monthRange(f.month);
    qb = qb.where(sql<Date>`coalesce(i.issued_at, i.created_at)`, '>=', from).where(sql<Date>`coalesce(i.issued_at, i.created_at)`, '<', to);
  }
  if (query.q) {
    const q = `%${query.q.replace(/[%_\\]/g, '\\$&')}%`;
    qb = qb.where((eb) => eb.or([eb('i.invoice_no', 'ilike', q), eb('o.code', 'ilike', q), eb('c.full_name', 'ilike', q), eb(sql`i.buyer->>'taxCode'`, 'ilike', q), eb(sql`i.buyer->>'companyName'`, 'ilike', q)]));
  }
  return paginate(qb, query, { created_at: 'i.created_at', issued_at: 'i.issued_at', total_vnd: 'i.total_vnd', invoice_no: 'i.invoice_no' }, { defaultSort: 'created_at:desc', tiebreak: 'i.id' });
}

/** Số hoá đơn theo trạng thái trong tháng, và số đơn đã thu đủ chưa có hoá đơn (việc của kế toán). */
export async function invoiceStats(tx: Tx, month?: string) {
  let qb = tx.selectFrom('invoices').select(['status', sql<number>`count(*)::int`.as('n'), sql<string>`coalesce(sum(total_vnd), 0)::text`.as('total')]).groupBy('status');
  if (month) {
    const [from, to] = monthRange(month);
    qb = qb.where(sql<Date>`coalesce(issued_at, created_at)`, '>=', from).where(sql<Date>`coalesce(issued_at, created_at)`, '<', to);
  }
  const rows = await qb.execute();
  const byStatus = Object.fromEntries(rows.map((r) => [r.status, { count: r.n, totalVnd: Number(r.total) }]));
  const missing = await paidOrdersWithoutInvoiceQuery(tx).select(sql<number>`count(*)::int`.as('n')).executeTakeFirst();
  return { byStatus, paidWithoutInvoice: missing?.n ?? 0 };
}

const paidOrdersWithoutInvoiceQuery = (tx: Tx) => tx.selectFrom('orders as o')
  .where('o.payment_status', 'in', ['paid', 'overpaid']).where('o.status', '!=', 'cancelled').where('o.source', 'not in', ['shopee', 'tiktok_shop'])
  .where((eb) => eb.not(eb.exists(eb.selectFrom('invoices as i').select('i.id').whereRef('i.order_id', '=', 'o.id').where('i.kind', '=', 'original').where('i.status', '!=', 'cancelled'))));

/** Đơn đã thu đủ chưa có hoá đơn: kế toán bấm "Tạo nháp" cho từng đơn */
export async function paidOrdersWithoutInvoice(tx: Tx, query: ListQuery) {
  const qb = paidOrdersWithoutInvoiceQuery(tx).innerJoin('contacts as c', 'c.id', 'o.contact_id')
    .select(['o.id', 'o.code', 'o.total_vnd', 'o.created_at', 'o.branch_id', 'c.full_name as contact_name']);
  return paginate(qb, query, { created_at: 'o.created_at', total_vnd: 'o.total_vnd' }, { defaultSort: 'created_at:desc', tiebreak: 'o.id' });
}

/** Tình trạng hoá đơn của một đơn: sale chỉ thấy có hay chưa, kế toán thấy số hoá đơn */
export async function orderInvoiceInfo(tx: Tx, orderId: string, canView: boolean) {
  const rows = await tx.selectFrom('invoices').select(['id', 'kind', 'status', 'invoice_no', 'series', 'total_vnd', 'created_at'])
    .where('order_id', '=', orderId).where('status', '!=', 'cancelled').orderBy('created_at').execute();
  const original = rows.find((r) => r.kind === 'original');
  const hasInvoice = !!original && ['issued', 'adjusted', 'replaced'].includes(original.status);
  return { hasInvoice, status: original?.status ?? null, invoices: canView ? rows : [] };
}

// ---------- Tạo nháp ----------

async function sellerSeries(tx: Tx, s: InvoiceSettings, branchId: string | null) {
  return { template_code: s.templateCode ?? null, series: (branchId && s.branchSeries[branchId]) || s.series || null };
}

/**
 * Tạo nháp hoá đơn gốc cho đơn đã thu đủ. Đã có hoá đơn gốc còn hiệu lực thì trả lại hoá đơn đó (không tạo trùng).
 * Dòng hàng, đơn giá, chiết khấu, thuế suất lấy từ đơn trong DB.
 */
export async function createInvoiceDraft(tx: Tx, tenantId: string, orderId: string, actor: Actor) {
  const o = await tx.selectFrom('orders').select(['id', 'code', 'contact_id', 'branch_id', 'status', 'payment_status', 'source']).where('id', '=', orderId).forUpdate().executeTakeFirst();
  if (!o) throw notFound('đơn hàng');
  const existing = await tx.selectFrom('invoices').select('id').where('order_id', '=', orderId).where('kind', '=', 'original').where('status', '!=', 'cancelled').executeTakeFirst();
  if (existing) return { invoice: await getInvoice(tx, existing.id), created: false };
  if (o.status === 'cancelled') throw invalid(`Đơn ${o.code} đã huỷ, không xuất hoá đơn`);
  if (o.payment_status !== 'paid' && o.payment_status !== 'overpaid') throw invalid(`Đơn ${o.code} chưa thu đủ tiền, chưa xuất hoá đơn`);
  const s = await getInvoiceSettings(tx);
  const { lines, subtotal, discount, vat, total } = await orderLines(tx, orderId);
  const id = newId();
  await tx.insertInto('invoices').values({
    tenant_id: tenantId, id, order_id: orderId, contact_id: o.contact_id, branch_id: o.branch_id ?? null, kind: 'original', status: 'draft',
    buyer: json(await defaultBuyer(tx, o.contact_id)), lines: json(lines), subtotal_vnd: subtotal, discount_vnd: discount, vat_vnd: vat, total_vnd: total,
    ...(await sellerSeries(tx, s, o.branch_id ?? null)), reason: null, provider: null, invoice_no: null, lookup_code: null, tax_authority_code: null, pdf_url: null, error: null,
    issued_by: null, created_by_type: actor.type, created_by: actor.type === 'user' ? actor.id : null,
  }).execute();
  await addTimeline(tx, tenantId, o.contact_id, 'invoice.draft', `Tạo nháp hoá đơn cho đơn ${o.code}`, actor, id);
  return { invoice: await getInvoice(tx, id), created: true };
}

/**
 * Gọi trong cùng transaction ghi tiền (payments.applyPayment) khi đơn vừa thu đủ:
 * cửa hàng đã bật hoá đơn thì tạo nháp; chọn tự phát hành thì xếp việc cho worker gọi nhà cung cấp.
 */
export async function onOrderFullyPaid(tx: Tx, tenantId: string, orderId: string, actor: Actor) {
  const s = await getInvoiceSettings(tx);
  if (!s.enabled) return null;
  const src = await tx.selectFrom('orders').select('source').where('id', '=', orderId).executeTakeFirst();
  // Đơn sàn TMĐT: sàn xuất hoá đơn cho người mua (M12b), CRM không xuất
  if (src && ['shopee', 'tiktok_shop'].includes(src.source)) return null;
  const { invoice, created } = await createInvoiceDraft(tx, tenantId, orderId, actor);
  if (created && s.mode === 'auto') {
    await enqueue(tx, Topics.InvoiceIssueRequested, createEvent({ type: Topics.InvoiceIssueRequested, tenantId, actor, data: { invoiceId: invoice.id } }));
  }
  return invoice;
}

async function accountants(tx: Tx) {
  return (await tx.selectFrom('users').select('id').where('role', 'in', ['accountant', 'owner']).where('status', 'not in', ['locked', 'left', 'expired']).execute()).map((u) => u.id);
}
async function notify(tx: Tx, tenantId: string, title: string, body: string, link: string) {
  for (const u of await accountants(tx)) {
    await tx.insertInto('notifications').values({ tenant_id: tenantId, id: newId(), user_id: u, title: title.slice(0, 200), body: body.slice(0, 1000), link }).execute();
  }
}

/**
 * Hoàn tiền hoặc huỷ đơn sau khi đã có hoá đơn (D3): chỉ tạo nháp hoá đơn điều chỉnh giảm và báo kế toán, không tự phát hành.
 * Hoá đơn gốc còn là nháp hoặc lỗi thì huỷ nháp (thu đủ lại sẽ tạo nháp mới).
 * Đã có nháp điều chỉnh đang chờ thì cộng dồn vào nháp đó; tổng điều chỉnh không vượt hoá đơn gốc.
 */
export async function onOrderMoneyReduced(tx: Tx, tenantId: string, orderId: string, p: { amountVnd: number; reason: string }, actor: Actor) {
  const orig = await tx.selectFrom('invoices').selectAll().where('order_id', '=', orderId).where('kind', '=', 'original').where('status', '!=', 'cancelled').forUpdate().executeTakeFirst();
  if (!orig) return null;
  const code = (await tx.selectFrom('orders').select('code').where('id', '=', orderId).executeTakeFirstOrThrow()).code;
  if (orig.status === 'draft' || orig.status === 'failed') {
    await tx.updateTable('invoices').set({ status: 'cancelled', reason: p.reason.slice(0, 500), updated_at: new Date() }).where('id', '=', orig.id).execute();
    await addTimeline(tx, tenantId, orig.contact_id, 'invoice.cancelled', `Huỷ nháp hoá đơn đơn ${code}: ${p.reason}`.slice(0, 500), actor, orig.id);
    return null;
  }
  if (orig.status !== 'issued' && orig.status !== 'adjusted') return null;
  const origTotal = Number(orig.total_vnd);
  // Tổng đã điều chỉnh (đã phát hành) cộng nháp đang chờ
  const done = await tx.selectFrom('invoices').select(sql<string>`coalesce(sum(-total_vnd), 0)::text`.as('n'))
    .where('original_id', '=', orig.id).where('kind', '=', 'adjustment').where('status', '=', 'issued').executeTakeFirst();
  const pending = await tx.selectFrom('invoices').selectAll().where('original_id', '=', orig.id).where('kind', '<>', 'original').where('status', 'in', ['draft', 'failed']).forUpdate().executeTakeFirst();
  const room = origTotal - Number(done?.n ?? 0);
  const want = Math.min(room, (pending ? -Number(pending.total_vnd) : 0) + p.amountVnd);
  if (want <= 0) return null;
  const ratio = origTotal > 0 ? Number(orig.vat_vnd) / origTotal : 0;
  const vat = Math.round(want * ratio);
  const full = want >= room;
  const reason = [pending?.reason, p.reason].filter(Boolean).join('; ').slice(0, 500);
  const line: InvoiceLineRow = {
    name: `Điều chỉnh giảm hoá đơn số ${orig.invoice_no} ${full ? '(toàn bộ)' : ''}`.trim(), sku: null, unit: null, quantity: 1,
    unitPriceVnd: -(want - vat), discountVnd: 0, vatRate: 0, vatVnd: -vat, amountVnd: -(want - vat),
  };
  const values = { lines: json([line]), subtotal_vnd: -(want - vat), discount_vnd: 0, vat_vnd: -vat, total_vnd: -want, reason, updated_at: new Date() };
  let id: string;
  if (pending) {
    id = pending.id;
    await tx.updateTable('invoices').set({ ...values, kind: 'adjustment' }).where('id', '=', id).execute();
  } else {
    id = newId();
    await tx.insertInto('invoices').values({
      tenant_id: tenantId, id, order_id: orderId, contact_id: orig.contact_id, branch_id: orig.branch_id, kind: 'adjustment', original_id: orig.id, status: 'draft',
      buyer: json(orig.buyer), template_code: orig.template_code, series: orig.series, ...values,
      provider: null, invoice_no: null, lookup_code: null, tax_authority_code: null, pdf_url: null, error: null, issued_by: null,
      created_by_type: actor.type, created_by: actor.type === 'user' ? actor.id : null,
    }).execute();
  }
  await addTimeline(tx, tenantId, orig.contact_id, 'invoice.adjustment_requested', `Cần điều chỉnh giảm ${want.toLocaleString('vi-VN')}đ hoá đơn số ${orig.invoice_no} (đơn ${code}): ${p.reason}`.slice(0, 500), actor, id);
  await notify(tx, tenantId, `Cần điều chỉnh hoá đơn số ${orig.invoice_no}`, `Đơn ${code}: ${p.reason}. Nháp điều chỉnh giảm ${want.toLocaleString('vi-VN')}đ đang chờ kế toán xem.`, `/invoices?open=${id}`);
  await enqueue(tx, Topics.InvoiceAdjustmentRequested, createEvent({ type: Topics.InvoiceAdjustmentRequested, tenantId, actor, data: {
    invoiceId: id, originalId: orig.id, orderId, contactId: orig.contact_id, amountVnd: want, full,
  } }));
  return id;
}

// ---------- Sửa nháp ----------

/** Sửa thông tin người mua trên nháp (không sửa được giá, số lượng: lấy từ đơn). */
export async function updateInvoiceBuyer(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor) {
  const b = InvoiceBuyerInput.parse(raw);
  const inv = await tx.selectFrom('invoices').select(['id', 'status', 'contact_id']).where('id', '=', id).forUpdate().executeTakeFirst();
  if (!inv) throw notFound('hoá đơn');
  if (inv.status !== 'draft' && inv.status !== 'failed') throw invalid('Chỉ sửa được hoá đơn nháp hoặc lỗi');
  await tx.updateTable('invoices').set({ buyer: json(b), updated_at: new Date() }).where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'invoice.buyer_updated', 'invoice', id, null, { type: b.type });
  return getInvoice(tx, id);
}

/** Lập nháp hoá đơn thay thế cho hoá đơn đã phát hành (sai thông tin người mua): chép dòng hàng, sửa người mua rồi phát hành. */
export async function createReplacementDraft(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor) {
  const reason = z.object({ reason: z.string().trim().min(3, 'Ghi lý do thay thế').max(500) }).parse(raw).reason;
  const orig = await tx.selectFrom('invoices').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  if (!orig) throw notFound('hoá đơn');
  if (orig.kind !== 'original' || orig.status !== 'issued') throw invalid('Chỉ lập thay thế cho hoá đơn gốc đã phát hành, chưa điều chỉnh');
  const pending = await tx.selectFrom('invoices').select('id').where('original_id', '=', id).where('status', 'in', ['draft', 'issuing', 'failed']).executeTakeFirst();
  if (pending) throw new DomainError('conflict', 'Hoá đơn này đã có nháp điều chỉnh hoặc thay thế đang chờ');
  const nid = newId();
  await tx.insertInto('invoices').values({
    tenant_id: tenantId, id: nid, order_id: orig.order_id, contact_id: orig.contact_id, branch_id: orig.branch_id, kind: 'replacement', original_id: id, status: 'draft',
    buyer: json(orig.buyer), lines: json(orig.lines), subtotal_vnd: Number(orig.subtotal_vnd), discount_vnd: Number(orig.discount_vnd), vat_vnd: Number(orig.vat_vnd), total_vnd: Number(orig.total_vnd),
    reason, template_code: orig.template_code, series: orig.series, provider: null, invoice_no: null, lookup_code: null, tax_authority_code: null, pdf_url: null, error: null,
    issued_by: null, created_by_type: actor.type, created_by: actor.type === 'user' ? actor.id : null,
  }).execute();
  return getInvoice(tx, nid);
}

// ---------- Phát hành ----------

/** Người bán: theo cài đặt hoá đơn, bỏ trống thì lấy tên cửa hàng, mã số thuế, địa chỉ ở cài đặt bán hàng */
async function sellerOf(tx: Tx, s: InvoiceSettings) {
  const c = await getCommerceSettings(tx);
  const t = await tx.selectFrom('tenants').select('name').executeTakeFirst();
  return { name: s.sellerName ?? t?.name ?? null, taxCode: s.sellerTaxCode ?? c.taxCode ?? null, address: s.sellerAddress ?? c.storeAddress ?? null };
}

export interface InvoiceIssuePayload {
  key: string; templateCode: string | null; series: string | null; issueDate: string;
  seller: { name: string | null; taxCode: string | null; address: string | null };
  buyer: InvoiceBuyer; lines: InvoiceLineRow[]; subtotalVnd: number; discountVnd: number; vatVnd: number; totalVnd: number; orderCode: string;
  original?: { key: string; invoiceNo: string; templateCode: string | null; series: string | null; issuedAt: string; lookupCode: string | null };
  reason?: string | null;
}
export interface InvoiceIssueOutcome { invoiceNo: string; templateCode?: string | null; series?: string | null; lookupCode?: string | null; taxAuthorityCode?: string | null; pdfUrl?: string | null; issuedAt: string }
/** Gọi nhà cung cấp hoá đơn (do server/worker truyền vào: domain không phụ thuộc adapter) */
export interface InvoiceIssuer {
  provider: string;
  call(action: 'issue' | 'adjust' | 'replace', p: InvoiceIssuePayload): Promise<InvoiceIssueOutcome>;
}

/**
 * Phát hành hoá đơn (nháp hoặc lỗi). Khoá dòng hoá đơn suốt lúc gọi nhà cung cấp nên bấm hai lần chỉ ra một hoá đơn;
 * khoá chống trùng gửi sang nhà cung cấp là mã hoá đơn trong CRM (gọi lại sau khi mất mạng vẫn không trùng).
 * Lỗi thì lưu trạng thái Lỗi kèm lý do (không ném lỗi, để transaction vẫn ghi lại), kế toán bấm Thử lại.
 */
export async function issueInvoice(tx: Tx, tenantId: string, id: string, actor: Actor, issuer: InvoiceIssuer, opts: { sendEmail?: (inv: InvoiceRow) => Promise<unknown> } = {}) {
  const inv = await tx.selectFrom('invoices').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  if (!inv) throw notFound('hoá đơn');
  if (inv.status === 'issued') return getInvoice(tx, id);
  if (inv.status !== 'draft' && inv.status !== 'failed') throw invalid(`Hoá đơn đang ở trạng thái "${INVOICE_STATUS_LABEL[inv.status]}", không phát hành được`);
  const order = await tx.selectFrom('orders').select(['code', 'status']).where('id', '=', inv.order_id).executeTakeFirstOrThrow();
  if (inv.kind === 'original' && order.status === 'cancelled') throw invalid(`Đơn ${order.code} đã huỷ, không phát hành hoá đơn`);
  const buyer = InvoiceBuyerInput.safeParse(inv.buyer);
  if (!buyer.success) throw invalid(`Thông tin người mua chưa đủ: ${buyer.error.issues[0]?.message ?? 'kiểm tra lại'}`);
  const s = await getInvoiceSettings(tx);
  const original = inv.original_id ? await tx.selectFrom('invoices').selectAll().where('id', '=', inv.original_id).forUpdate().executeTakeFirst() : undefined;
  if (inv.kind !== 'original' && (!original || !['issued', 'adjusted'].includes(original.status) || !original.invoice_no)) throw invalid('Hoá đơn gốc chưa phát hành hoặc đã bị thay thế, huỷ');
  const payload: InvoiceIssuePayload = {
    key: inv.id, templateCode: inv.template_code, series: inv.series, issueDate: new Date().toISOString(),
    seller: await sellerOf(tx, s),
    buyer: buyer.data, lines: inv.lines as unknown as InvoiceLineRow[],
    subtotalVnd: Number(inv.subtotal_vnd), discountVnd: Number(inv.discount_vnd), vatVnd: Number(inv.vat_vnd), totalVnd: Number(inv.total_vnd), orderCode: order.code,
    ...(original && { original: { key: original.id, invoiceNo: original.invoice_no!, templateCode: original.template_code, series: original.series, issuedAt: (original.issued_at ?? original.created_at).toISOString(), lookupCode: original.lookup_code } }),
    reason: inv.reason,
  };
  const action = inv.kind === 'adjustment' ? 'adjust' : inv.kind === 'replacement' ? 'replace' : 'issue';
  const now = new Date();
  let r: InvoiceIssueOutcome;
  try {
    r = await issuer.call(action, payload);
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    await tx.updateTable('invoices').set({ status: 'failed', error: msg, attempts: sql`attempts + 1`, provider: issuer.provider, updated_at: now }).where('id', '=', id).execute();
    await addTimeline(tx, tenantId, inv.contact_id, 'invoice.failed', `Phát hành hoá đơn đơn ${order.code} lỗi: ${msg}`.slice(0, 500), actor, id);
    await enqueue(tx, Topics.InvoiceFailed, createEvent({ type: Topics.InvoiceFailed, tenantId, actor, data: { invoiceId: id, orderId: inv.order_id, contactId: inv.contact_id, error: msg } }));
    if (actor.type !== 'user') await notify(tx, tenantId, `Hoá đơn đơn ${order.code} phát hành lỗi`, msg, `/invoices?open=${id}`);
    return getInvoice(tx, id);
  }
  await tx.updateTable('invoices').set({
    status: 'issued', error: null, attempts: sql`attempts + 1`, provider: issuer.provider, invoice_no: r.invoiceNo, template_code: r.templateCode ?? inv.template_code,
    series: r.series ?? inv.series, lookup_code: r.lookupCode ?? null, tax_authority_code: r.taxAuthorityCode ?? null, pdf_url: r.pdfUrl ?? null,
    issued_at: new Date(r.issuedAt), issued_by: actor.type === 'user' ? actor.id : null, updated_at: now,
  }).where('id', '=', id).execute();
  if (original) await tx.updateTable('invoices').set({ status: inv.kind === 'replacement' ? 'replaced' : 'adjusted', updated_at: now }).where('id', '=', original.id).execute();
  const label = `${INVOICE_KIND_LABEL[inv.kind]} số ${r.invoiceNo}${r.series ? ` ký hiệu ${r.series}` : ''} cho đơn ${order.code}, ${Number(inv.total_vnd).toLocaleString('vi-VN')}đ`;
  await addTimeline(tx, tenantId, inv.contact_id, 'invoice.issued', `Đã phát hành ${label.charAt(0).toLowerCase()}${label.slice(1)}`.slice(0, 500), actor, id);
  await audit(tx, tenantId, actor, 'invoice.issued', 'invoice', id, null, { invoiceNo: r.invoiceNo, kind: inv.kind, totalVnd: Number(inv.total_vnd) });
  await enqueue(tx, Topics.InvoiceIssued, createEvent({ type: Topics.InvoiceIssued, tenantId, actor, data: {
    invoiceId: id, orderId: inv.order_id, contactId: inv.contact_id, invoiceNo: r.invoiceNo, kind: inv.kind, totalVnd: Number(inv.total_vnd),
  } }));
  const row = await getInvoice(tx, id);
  if (opts.sendEmail && buyer.data.email) {
    try { await opts.sendEmail(row); } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      await addTimeline(tx, tenantId, inv.contact_id, 'invoice.email_skipped', `Chưa gửi email hoá đơn: ${e.message}`.slice(0, 500), actor, id);
    }
  }
  return row;
}

/** Tham số cho mẫu email "Hoá đơn điện tử" */
export function invoiceEmailParams(inv: InvoiceRow) {
  return {
    invoice_no: inv.invoice_no ?? '', series: inv.series ?? '', order_code: inv.order_code, total: `${Number(inv.total_vnd).toLocaleString('vi-VN')}đ`,
    lookup_code: inv.lookup_code ?? '', buyer: ((inv.buyer as Record<string, unknown>).companyName as string | undefined) ?? ((inv.buyer as Record<string, unknown>).name as string | undefined) ?? '',
  };
}

/**
 * Huỷ hoá đơn: nháp, lỗi thì huỷ ngay trong CRM; đã phát hành thì gọi nhà cung cấp huỷ (kế toán quyết theo quy định),
 * kèm huỷ các nháp điều chỉnh đang chờ.
 */
export async function cancelInvoice(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, cancelAtProvider?: (p: { key: string; invoiceNo: string; templateCode: string | null; series: string | null; issuedAt: string; lookupCode: string | null }, reason: string) => Promise<void>) {
  const reason = z.object({ reason: z.string().trim().min(3, 'Ghi lý do huỷ').max(500) }).parse(raw).reason;
  const inv = await tx.selectFrom('invoices').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  if (!inv) throw notFound('hoá đơn');
  if (inv.status === 'cancelled') return getInvoice(tx, id);
  if (inv.status === 'issuing') throw invalid('Hoá đơn đang phát hành, thử lại sau');
  if (inv.status === 'issued') {
    if (inv.kind !== 'original') throw invalid('Hoá đơn điều chỉnh, thay thế đã phát hành: lập điều chỉnh mới thay vì huỷ');
    if (!cancelAtProvider) throw invalid('Chưa kết nối nhà cung cấp hoá đơn');
    await cancelAtProvider({ key: inv.id, invoiceNo: inv.invoice_no!, templateCode: inv.template_code, series: inv.series, issuedAt: (inv.issued_at ?? inv.created_at).toISOString(), lookupCode: inv.lookup_code }, reason);
  } else if (inv.status !== 'draft' && inv.status !== 'failed') {
    throw invalid(`Hoá đơn "${INVOICE_STATUS_LABEL[inv.status]}" không huỷ được`);
  }
  await tx.updateTable('invoices').set({ status: 'cancelled', reason, updated_at: new Date() }).where('id', '=', id).execute();
  if (inv.status === 'issued') {
    await tx.updateTable('invoices').set({ status: 'cancelled', reason: `Huỷ theo hoá đơn gốc: ${reason}`.slice(0, 500), updated_at: new Date() })
      .where('original_id', '=', id).where('status', 'in', ['draft', 'failed']).execute();
  }
  await addTimeline(tx, tenantId, inv.contact_id, 'invoice.cancelled', `Huỷ ${inv.invoice_no ? `hoá đơn số ${inv.invoice_no}` : 'nháp hoá đơn'}: ${reason}`.slice(0, 500), actor, id);
  await audit(tx, tenantId, actor, 'invoice.cancelled', 'invoice', id, null, { invoiceNo: inv.invoice_no, reason });
  return getInvoice(tx, id);
}

// ---------- Xuất Excel ----------

export async function exportInvoices(tx: Tx, query: ListQuery, f: InvoiceFilter) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Agentic CRM';
  const ws = wb.addWorksheet('Hoá đơn');
  ws.columns = [
    { header: 'Loại', key: 'kind', width: 16 }, { header: 'Trạng thái', key: 'status', width: 16 }, { header: 'Mẫu số', key: 'template', width: 10 },
    { header: 'Ký hiệu', key: 'series', width: 12 }, { header: 'Số hoá đơn', key: 'no', width: 14 }, { header: 'Ngày phát hành', key: 'issued', width: 18 },
    { header: 'Đơn hàng', key: 'order', width: 16 }, { header: 'Người mua', key: 'buyer', width: 30 }, { header: 'Mã số thuế', key: 'tax', width: 16 },
    { header: 'Tiền hàng', key: 'sub', width: 16 }, { header: 'Chiết khấu', key: 'disc', width: 14 }, { header: 'Tiền thuế', key: 'vat', width: 14 },
    { header: 'Tổng tiền', key: 'total', width: 16 }, { header: 'Mã tra cứu', key: 'lookup', width: 18 }, { header: 'Chi nhánh', key: 'branch', width: 18 },
  ];
  ws.getRow(1).font = { bold: true };
  let total = 0;
  for (let page = 1; total < 50_000; page++) {
    const p = await listInvoices(tx, { ...query, page, pageSize: 1000 }, f);
    for (const r of p.items as any[]) {
      const b = r.buyer as Record<string, string | null>;
      ws.addRow({
        kind: INVOICE_KIND_LABEL[r.kind], status: INVOICE_STATUS_LABEL[r.status], template: r.template_code, series: r.series, no: r.invoice_no,
        issued: r.issued_at ? new Date(r.issued_at) : null, order: r.order_code, buyer: b.companyName ?? b.name, tax: b.taxCode,
        sub: Number(r.subtotal_vnd), disc: Number(r.discount_vnd), vat: Number(r.vat_vnd), total: Number(r.total_vnd), lookup: r.lookup_code, branch: r.branch_name,
      });
    }
    total += p.items.length;
    if (p.items.length < 1000) break;
  }
  ws.getColumn('issued').numFmt = 'dd/mm/yyyy hh:mm';
  for (const k of ['sub', 'disc', 'vat', 'total']) ws.getColumn(k).numFmt = '#,##0';
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), rows: total };
}

/** Gửi email hoá đơn cho người mua theo mẫu "Hoá đơn điện tử" (M17); email nhận hoá đơn lấy trên hoá đơn. */
export async function queueInvoiceEmail(tx: Tx, tenantId: string, inv: InvoiceRow, actor: Actor, links: import('./email').EmailLinks) {
  const { ensureEmailTemplates, queueEmail } = await import('./email');
  await ensureEmailTemplates(tx, tenantId);
  const tpl = await tx.selectFrom('email_templates').select('id').where('code', '=', 'invoice_issued').where('active', '=', true).executeTakeFirst();
  if (!tpl) return null;
  const email = (inv.buyer as Record<string, unknown>).email as string | undefined;
  if (!email) return null;
  return queueEmail(tx, tenantId, { contactId: inv.contact_id, email, templateId: tpl.id, params: invoiceEmailParams(inv), ref: { type: 'invoice', id: inv.id } }, actor, links, { source: actor.type === 'user' ? 'user' : 'system' });
}
