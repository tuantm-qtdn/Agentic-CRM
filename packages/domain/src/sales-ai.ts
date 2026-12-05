import type { Actor } from '@crm/contracts';
import { newId, type Tx } from '@crm/db';
import { z } from 'zod';
import { contactSearch } from './contacts';
import { invalid } from './errors';
import { normalizeVnPhone, removeVietnameseTones } from './phone';
import { getCommerceSettings, pickProducts, quantityDecimalsFor } from './products';
import { addDays, createQuote, vnToday } from './quotes';
import { contactScope, type DataAccess } from './scope';
import { taskTypeIdByCode } from './tasks';

const fmt = (n: number) => `${n.toLocaleString('vi-VN')}đ`;
const viDate = (iso: string) => iso.split('-').reverse().join('/');

// ===================== A3: nhắc thu tiền và gọi lại báo giá =====================

export const DEBT_REMINDER = 'debt_reminder';
export const QUOTE_FOLLOW_UP = 'quote_follow_up';

export interface ReminderCreated { kind: string; refType: 'order' | 'quote'; refId: string; code: string; title: string; assigneeId: string | null }

/**
 * A3 (chỉ tạo việc nhắc, không gửi gì cho khách):
 * - đơn đã xác nhận còn nợ quá `debtReminderDays` ngày: việc "nhắc thu tiền" cho người phụ trách đơn (hoặc khách);
 *   bỏ qua đơn COD chưa giao xong vì tiền thu khi giao;
 * - báo giá đã gửi sắp hết hạn trong `quoteFollowUpDays` ngày: việc "gọi lại khách".
 * Mỗi đơn/báo giá chỉ có một việc nhắc mỗi loại (unique theo kind + ref_id), quét lại không tạo trùng.
 */
export async function collectionReminders(tx: Tx, tenantId: string, now = new Date()) {
  const s = await getCommerceSettings(tx);
  const created: ReminderCreated[] = [];
  const debtCutoff = new Date(now.getTime() - s.debtReminderDays * 86_400_000);
  const orders = await tx.selectFrom('orders').innerJoin('contacts', 'contacts.id', 'orders.contact_id')
    .select(['orders.id', 'orders.code', 'orders.contact_id', 'orders.owner_id', 'contacts.owner_id as contact_owner', 'contacts.full_name', 'orders.total_vnd', 'orders.paid_vnd'])
    .where('orders.status', 'in', ['confirmed', 'shipping', 'completed'])
    .where('orders.payment_status', 'in', ['unpaid', 'partial'])
    .where('orders.confirmed_at', '<=', debtCutoff)
    .where((eb) => eb.or([eb('orders.cod', '=', false), eb('orders.status', '=', 'completed')]))
    // Đơn sàn TMĐT: sàn thu hộ, không nhắc nợ khách (M12b)
    .where('orders.source', 'not in', ['shopee', 'tiktok_shop'])
    .where((eb) => eb.not(eb.exists(eb.selectFrom('tasks').select('tasks.id').where('tasks.kind', '=', DEBT_REMINDER).whereRef('tasks.ref_id', '=', 'orders.id'))))
    .orderBy('orders.confirmed_at').limit(500).execute();
  for (const o of orders) {
    const due = Number(o.total_vnd) - Number(o.paid_vnd);
    if (due <= 0) continue;
    const title = `Nhắc thu tiền đơn ${o.code} (${o.full_name}): còn nợ ${fmt(due)}`.slice(0, 200);
    const assigneeId = o.owner_id ?? o.contact_owner ?? null;
    if (await insertReminder(tx, tenantId, { kind: DEBT_REMINDER, refType: 'order', refId: o.id, contactId: o.contact_id, assigneeId, title, dueAt: now })) {
      created.push({ kind: DEBT_REMINDER, refType: 'order', refId: o.id, code: o.code, title, assigneeId });
    }
  }

  const today = vnToday(now);
  const until = addDays(today, s.quoteFollowUpDays);
  const quotes = await tx.selectFrom('quotes').innerJoin('contacts', 'contacts.id', 'quotes.contact_id')
    .select(['quotes.id', 'quotes.code', 'quotes.contact_id', 'quotes.owner_id', 'contacts.owner_id as contact_owner', 'contacts.full_name', 'quotes.valid_until', 'quotes.total_vnd'])
    .where('quotes.status', '=', 'sent').where('quotes.valid_until', '>=', today).where('quotes.valid_until', '<=', until)
    .where((eb) => eb.not(eb.exists(eb.selectFrom('tasks').select('tasks.id').where('tasks.kind', '=', QUOTE_FOLLOW_UP).whereRef('tasks.ref_id', '=', 'quotes.id'))))
    .orderBy('quotes.valid_until').limit(500).execute();
  for (const q of quotes) {
    const title = `Gọi lại ${q.full_name} về báo giá ${q.code} (${fmt(Number(q.total_vnd))}), hết hạn ${viDate(String(q.valid_until))}`.slice(0, 200);
    const assigneeId = q.owner_id ?? q.contact_owner ?? null;
    if (await insertReminder(tx, tenantId, { kind: QUOTE_FOLLOW_UP, refType: 'quote', refId: q.id, contactId: q.contact_id, assigneeId, title, dueAt: now })) {
      created.push({ kind: QUOTE_FOLLOW_UP, refType: 'quote', refId: q.id, code: q.code, title, assigneeId });
    }
  }
  return { debt: created.filter((c) => c.kind === DEBT_REMINDER).length, quotes: created.filter((c) => c.kind === QUOTE_FOLLOW_UP).length, created };
}

async function insertReminder(tx: Tx, tenantId: string, t: { kind: string; refType: string; refId: string; contactId: string; assigneeId: string | null; title: string; dueAt: Date }) {
  const r = await tx.insertInto('tasks').values({
    tenant_id: tenantId, id: newId(), title: t.title, contact_id: t.contactId, assignee_id: t.assigneeId, due_at: t.dueAt, created_by_type: 'agent', source: 'agent',
    kind: t.kind, ref_type: t.refType, ref_id: t.refId, type_id: await taskTypeIdByCode(tx, tenantId, 'call'), priority: t.kind === DEBT_REMINDER ? 'high' : 'normal',
  }).onConflict((oc) => oc.columns(['tenant_id', 'kind', 'ref_id']).doNothing()).returning('id').executeTakeFirst();
  return !!r;
}

// ===================== A4: tạo báo giá bằng câu lệnh =====================

const num = (min: number, max: number) => z.preprocess((v) => (v === null || v === '' ? undefined : typeof v === 'string' ? Number(v.replace(/[^\d.]/g, '')) : v), z.number().min(min).max(max).optional());

/** JSON mà LLM trích ra từ câu lệnh. LLM không được đưa giá: giá luôn lấy từ danh mục. */
export const QuoteDraft = z.object({
  customer: z.string().trim().max(200).nullish(),
  phone: z.string().trim().max(30).nullish(),
  items: z.array(z.object({
    name: z.string().trim().min(1).max(200),
    // Số lượng có thể lẻ (3,2 md); làm tròn theo đơn vị của sản phẩm khi khớp danh mục
    quantity: z.preprocess((v) => (v === null || v === '' ? undefined : typeof v === 'string' ? Number(v.replace(/[^\d.,]/g, '').replace(',', '.')) : v),
      z.number().min(0).max(1_000_000).optional()).transform((v) => (v && v > 0 ? Math.round(v * 1000) / 1000 : 1)),
    discountPct: num(0, 100),
  })).min(1).max(50),
  discountVnd: num(0, 10_000_000_000).transform((v) => (v === undefined ? undefined : Math.round(v))),
  validDays: num(1, 365).transform((v) => (v === undefined ? undefined : Math.round(v))),
  note: z.string().trim().max(2000).nullish(),
});
export type QuoteDraft = z.infer<typeof QuoteDraft>;

/** Lấy JSON đầu tiên trong câu trả lời của LLM; sai định dạng thì trả null. */
export function parseQuoteDraft(text: string): QuoteDraft | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const r = QuoteDraft.safeParse(JSON.parse(m[0]));
    return r.success ? r.data : null;
  } catch { return null; }
}

const words = (s: string) => removeVietnameseTones(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * Tìm sản phẩm theo tên LLM trích ra: thử cả cụm, không có thì thử dần ít từ hơn; chọn tên trùng nhiều từ nhất.
 * Phải trùng quá nửa số từ khách hỏi (bỏ đơn vị tính), không thì coi là chưa tìm thấy để nhân viên tự thêm, tránh khớp nhầm.
 */
async function matchProduct(tx: Tx, name: string) {
  const w = words(removeVietnameseTones(name).toLowerCase().replace(UNIT_WORDS, ' '));
  if (!w.length) return null;
  const want = new Set(w);
  const score = (p: { name: string; sku: string }) => new Set(words(`${p.name} ${p.sku}`).filter((x) => want.has(x))).size;
  for (let n = w.length; n >= 1; n--) {
    const cands = await pickProducts(tx, { query: w.slice(0, n).join(' '), limit: 20 });
    if (cands.length === 0) continue;
    const ranked = [...cands].sort((a, b) => score(b) - score(a) || a.name.length - b.name.length);
    const best = ranked[0]!;
    if (score(best) * 2 <= w.length) return null;
    // Hai sản phẩm trùng số từ như nhau ("tủ bếp" khớp cả tủ bếp trên và dưới): không đoán, để nhân viên chọn
    if (ranked[1] && score(ranked[1]) === score(best)) return { ambiguous: true as const };
    return { product: best, alternatives: cands.length - 1 };
  }
  return null;
}
/** Đơn vị đo (không dấu) bỏ khi so tên: "md", "mét dài", "m2", "m²", "mét vuông" */
const UNIT_WORDS = /(?:^|\s)(?:met dai|met vuong|md|m2|m²)(?=\s|$)/g;

/** Khách: ưu tiên khách đã chọn, rồi SĐT, rồi tên (chỉ nhận khi đúng một người khớp). */
async function resolveContact(tx: Tx, d: QuoteDraft, contactId: string | undefined, access?: DataAccess) {
  const base = () => tx.selectFrom('contacts').select(['id', 'full_name', 'phone']).where('deleted_at', 'is', null).where(contactScope(access));
  if (contactId) return base().where('id', '=', contactId).executeTakeFirst();
  const phone = normalizeVnPhone(d.phone ?? '');
  if (phone) {
    const c = await base().where('phone', '=', phone).executeTakeFirst();
    if (c) return c;
  }
  if (d.customer) {
    const name = d.customer.replace(/^(anh|chị|chi|em|cô|co|chú|chu|bác|bac|ông|ong|bà|ba|khách|khach)\s+/i, '');
    const rows = await base().where(contactSearch(name)).limit(2).execute();
    if (rows.length === 1) return rows[0];
    if (rows.length > 1) throw invalid(`Có nhiều khách tên "${name}". Anh/chị chọn khách ở ô Khách hàng rồi tạo lại.`);
  }
  return undefined;
}

/**
 * A4: tạo báo giá nháp từ JSON LLM đã trích. Giá, VAT, hạn mức chiết khấu đều theo danh mục và quy tắc như tạo tay;
 * báo giá ở trạng thái nháp để nhân viên xem lại trước khi gửi. Trả về các dòng không tìm thấy sản phẩm.
 */
export async function quoteFromDraft(tx: Tx, tenantId: string, d: QuoteDraft, actor: Actor, opts: { contactId?: string; access?: DataAccess; unlimitedDiscount?: boolean; branchId?: string | null } = {}) {
  const contact = await resolveContact(tx, d, opts.contactId, opts.access);
  if (!contact) {
    const who = [d.customer, d.phone].filter(Boolean).join(', ');
    throw invalid(who ? `Không tìm thấy khách "${who}". Anh/chị chọn khách ở ô Khách hàng rồi tạo lại.` : 'Câu lệnh chưa nói báo giá cho khách nào. Anh/chị chọn khách ở ô Khách hàng.');
  }
  const matched: { asked: string; productId: string; name: string; quantity: number; discountPct?: number; alternatives: number }[] = [];
  const unmatched: string[] = [];
  const settings = await getCommerceSettings(tx);
  for (const it of d.items) {
    const m = await matchProduct(tx, it.name);
    if (!m) { unmatched.push(it.name); continue; }
    if ('ambiguous' in m) { unmatched.push(`${it.name} (khớp nhiều sản phẩm)`); continue; }
    const dec = m.product.trackStock ? 0 : quantityDecimalsFor(settings, m.product.unit);
    const quantity = Math.max(1 / 10 ** dec, Math.round(it.quantity * 10 ** dec) / 10 ** dec);
    const same = matched.find((x) => x.productId === m.product.id);
    if (same) { same.quantity = Math.round((same.quantity + quantity) * 10 ** dec) / 10 ** dec; continue; }
    matched.push({ asked: it.name, productId: m.product.id, name: m.product.name, quantity, discountPct: it.discountPct, alternatives: m.alternatives });
  }
  if (matched.length === 0) throw invalid(`Không tìm thấy sản phẩm nào trong danh mục: ${unmatched.join(', ')}`);
  const validUntil = d.validDays ? addDays(vnToday(), d.validDays) : undefined;
  const quote = await createQuote(tx, tenantId, {
    contactId: contact.id, items: matched.map((m) => ({ productId: m.productId, quantity: m.quantity, ...(m.discountPct ? { discountPct: m.discountPct } : {}) })),
    discountVnd: d.discountVnd, validUntil, note: d.note ?? null,
  }, actor, { access: opts.access, unlimitedDiscount: opts.unlimitedDiscount, branchId: opts.branchId });
  return { quote, contact: { id: contact.id, fullName: contact.full_name }, matched, unmatched };
}
