import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { CONTACT_PARAM_PREFIX, contactCustomParams } from './custom-fields';
import { addTimeline } from './contacts';
import { canContact, isOptOutText, withdrawMarketing, type Purpose } from './consent';
import { DomainError, invalid, notFound } from './errors';
import { paginate, type ListQuery, type Page } from './list';
import { normalizeVnPhone, removeVietnameseTones } from './phone';
import { contactInScope, contactScope, type DataAccess } from './scope';
import { isSampleContact } from './sample-data';

// ===================== M16 SMS: mẫu tin brandname, gửi tin, trạng thái, từ chối nhận tin =====================

export const SMS_PURPOSES = ['transactional', 'care', 'marketing'] as const;
export const SMS_STATUSES = ['queued', 'sent', 'delivered', 'failed', 'skipped'] as const;
/** Tin chăm sóc, quảng cáo chỉ gửi trong khung giờ này (giờ Việt Nam) */
export const SMS_QUIET = { from: 8, to: 21 } as const;
/** Một tin gửi tối đa 4 phần (612 ký tự không dấu) */
const MAX_SEGMENTS = 4;

/** Số phần tin (nhà mạng tính tiền theo phần): không dấu 160 ký tự/tin, ghép 153; có dấu 70, ghép 67. */
export function smsSegments(text: string, unicode: boolean): number {
  const n = [...text].length;
  if (!n) return 0;
  const [one, many] = unicode ? [70, 67] : [160, 153];
  return n <= one ? 1 : Math.ceil(n / many);
}

/** Nội dung tin gửi đi: thay {tham_so}; tin không dấu thì bỏ dấu tiếng Việt. Thiếu tham số thì báo lỗi. */
export function renderSms(body: string, params: Record<string, string | number | null | undefined>, unicode: boolean): string {
  const missing: string[] = [];
  const out = body.replace(/\{([a-z_][a-z0-9_]*(?:\.[a-z0-9_]+)?)\}/gi, (_, k: string) => {
    const v = params[k];
    // Trường tùy chỉnh của khách ({khach.ma_truong}) để trống thì bỏ qua, không chặn gửi
    if (k.startsWith(CONTACT_PARAM_PREFIX) && (v === undefined || v === null)) return '';
    if (v === undefined || v === null || v === '') { if (!k.startsWith(CONTACT_PARAM_PREFIX)) missing.push(k); return ''; }
    return String(v);
  });
  if (missing.length) throw invalid(`Thiếu giá trị cho: ${[...new Set(missing)].join(', ')}`);
  const text = out.replace(/[ \t]+/g, ' ').trim();
  return unicode ? text : removeVietnameseTones(text);
}

export const templateParams = (body: string) => [...new Set([...body.matchAll(/\{([a-z_][a-z0-9_]*(?:\.[a-z0-9_]+)?)\}/gi)].map((m) => m[1]))];

// ---------- Mẫu tin ----------

const Code = z.string().trim().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Mã chỉ gồm chữ thường không dấu, số, gạch dưới');
export const SmsTemplateInput = z.object({
  code: Code,
  name: z.string().trim().min(1).max(80),
  body: z.string().trim().min(1).max(1000),
  purpose: z.enum(SMS_PURPOSES).default('transactional'),
  unicode: z.boolean().default(false),
  providerTemplateId: z.string().trim().max(80).nullish(),
  active: z.boolean().default(true),
});
export const UpdateSmsTemplateInput = SmsTemplateInput.partial().omit({ code: true });

/** Mẫu mặc định cho cửa hàng mới (sửa được); nhà mạng thường yêu cầu đăng ký mẫu trước khi gửi brandname */
export const DEFAULT_SMS_TEMPLATES: z.input<typeof SmsTemplateInput>[] = [
  { code: 'order_confirmed', name: 'Xác nhận đơn hàng', body: '{shop}: Don {order_code} cua quy khach da duoc xac nhan, tong {total}. Cam on quy khach!', purpose: 'transactional' },
  { code: 'payment_reminder', name: 'Nhắc thanh toán', body: '{shop}: Don {order_code} con {amount} chua thanh toan. Quy khach vui long thanh toan som. Xin cam on!', purpose: 'transactional' },
  { code: 'appointment_reminder', name: 'Nhắc lịch hẹn', body: '{shop}: Nhac lich {service} luc {time}. Can doi lich vui long goi {hotline}.', purpose: 'transactional' },
  { code: 'after_sale', name: 'Hỏi thăm sau bán', body: '{shop} cam on {name} da mua hang. Moi gop y xin nhan lai tin nay. Tu choi nhan tin: soan TC.', purpose: 'care' },
  // Mẫu quảng cáo mặc định để chủ cửa hàng thử chiến dịch ngay (tin QC theo quy định phải có chữ QC và cách từ chối)
  { code: 'promo', name: 'Ưu đãi cho khách quen (quảng cáo)', body: 'QC {shop}: Uu dai rieng cho {name} trong tuan nay, lien he shop de nhan qua. Tu choi nhan tin: soan TC.', purpose: 'marketing' },
];

export async function ensureSmsTemplates(tx: Tx, tenantId: string) {
  const have = new Set((await tx.selectFrom('sms_templates').select('code').where('tenant_id', '=', tenantId).execute()).map((r) => r.code));
  const rows = DEFAULT_SMS_TEMPLATES.filter((t) => !have.has(t.code)).map((t) => ({
    tenant_id: tenantId, id: newId(), code: t.code, name: t.name, body: t.body, purpose: t.purpose ?? 'transactional', unicode: t.unicode ?? false,
  }));
  if (rows.length) await tx.insertInto('sms_templates').values(rows).onConflict((oc) => oc.columns(['tenant_id', 'code']).doNothing()).execute();
}

export async function listSmsTemplates(tx: Tx, tenantId: string, opts: { includeInactive?: boolean } = {}) {
  await ensureSmsTemplates(tx, tenantId);
  let q = tx.selectFrom('sms_templates').selectAll();
  if (!opts.includeInactive) q = q.where('active', '=', true);
  const rows = await q.orderBy('name').execute();
  return rows.map((r) => ({ ...r, params: templateParams(r.body), segments: smsSegments(r.unicode ? r.body : removeVietnameseTones(r.body), r.unicode) }));
}

export async function createSmsTemplate(tx: Tx, tenantId: string, raw: unknown) {
  const b = SmsTemplateInput.parse(raw);
  const dup = await tx.selectFrom('sms_templates').select('id').where('code', '=', b.code).executeTakeFirst();
  if (dup) throw new DomainError('conflict', `Đã có mẫu mã "${b.code}"`);
  const id = newId();
  await tx.insertInto('sms_templates').values({
    tenant_id: tenantId, id, code: b.code, name: b.name, body: b.body, purpose: b.purpose, unicode: b.unicode, provider_template_id: b.providerTemplateId ?? null, active: b.active,
  }).execute();
  return tx.selectFrom('sms_templates').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
}

export async function updateSmsTemplate(tx: Tx, id: string, raw: unknown) {
  const b = UpdateSmsTemplateInput.parse(raw);
  const r = await tx.updateTable('sms_templates').set({
    ...(b.name !== undefined && { name: b.name }), ...(b.body !== undefined && { body: b.body }), ...(b.purpose !== undefined && { purpose: b.purpose }),
    ...(b.unicode !== undefined && { unicode: b.unicode }), ...(b.providerTemplateId !== undefined && { provider_template_id: b.providerTemplateId ?? null }),
    ...(b.active !== undefined && { active: b.active }), updated_at: new Date(),
  }).where('id', '=', id).returningAll().executeTakeFirst();
  if (!r) throw notFound('mẫu tin');
  return r;
}

// ---------- Gửi tin ----------

export const SendSmsInput = z.object({
  contactId: z.string().uuid().optional(),
  phone: z.string().trim().min(8).max(20).optional(),
  templateId: z.string().uuid().optional(),
  /** Tin soạn tự do (không theo mẫu): chỉ dùng khi nhà cung cấp cho phép */
  text: z.string().trim().min(1).max(1000).optional(),
  params: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
  purpose: z.enum(SMS_PURPOSES).optional(),
  unicode: z.boolean().optional(),
  ref: z.object({ type: z.string().max(30), id: z.string().uuid() }).optional(),
}).refine((v) => v.contactId || v.phone, { message: 'Chọn khách hoặc nhập số điện thoại' })
  .refine((v) => v.templateId || v.text, { message: 'Chọn mẫu tin hoặc nhập nội dung' });

const vnHour = (d: Date) => (d.getUTCHours() + 7) % 24;

/**
 * Xếp một tin SMS vào hàng gửi (worker gọi adapter). Kiểm tra trước khi gửi:
 * khách mẫu không gửi; đồng ý nhận tin SMS theo mục đích (giao dịch: chưa từ chối; chăm sóc, quảng cáo: đã đồng ý);
 * tin chăm sóc, quảng cáo chỉ gửi 8h đến 21h; tối đa 4 phần tin. Tin bị chặn vẫn ghi lại với lý do (trạng thái "bỏ qua").
 */
export async function queueSms(tx: Tx, tenantId: string, raw: unknown, actor: Actor, opts: { access?: DataAccess; source?: 'user' | 'agent' | 'workflow' | 'system'; now?: Date } = {}) {
  const b = SendSmsInput.parse(raw);
  const now = opts.now ?? new Date();
  let contactId = b.contactId ?? null;
  let phone = b.phone ? normalizeVnPhone(b.phone) : null;
  if (b.phone && !phone) throw invalid('Số điện thoại không hợp lệ');
  const c = contactId ? await tx.selectFrom('contacts').select(['id', 'phone', 'full_name']).where('id', '=', contactId).where('deleted_at', 'is', null).executeTakeFirst() : null;
  if (contactId) {
    if (!c || !(await contactInScope(tx, contactId, opts.access))) throw notFound('khách hàng');
    phone = phone ?? normalizeVnPhone(c.phone);
    if (!phone) throw invalid('Khách chưa có số điện thoại hợp lệ');
  } else if (phone) {
    const found = await tx.selectFrom('contacts').select(['id']).where('phone', '=', phone).where('deleted_at', 'is', null).executeTakeFirst();
    contactId = found && (await contactInScope(tx, found.id, opts.access)) ? found.id : null;
  }
  const tpl = b.templateId ? await tx.selectFrom('sms_templates').selectAll().where('id', '=', b.templateId).executeTakeFirst() : null;
  if (b.templateId && (!tpl || !tpl.active)) throw notFound('mẫu tin');
  const purpose: Purpose = (tpl?.purpose as Purpose | undefined) ?? b.purpose ?? 'transactional';
  const unicode = tpl?.unicode ?? b.unicode ?? false;
  const shop = await tx.selectFrom('tenants').select('name').where('id', '=', tenantId).executeTakeFirst();
  const params = { shop: shop?.name ?? '', name: c?.full_name ?? '', ...(await contactCustomParams(tx, contactId)), ...b.params };
  const text = renderSms(tpl?.body ?? b.text!, params, unicode);
  const segments = smsSegments(text, unicode);
  if (segments > MAX_SEGMENTS) throw invalid(`Tin dài ${segments} phần, tối đa ${MAX_SEGMENTS} phần. Rút gọn nội dung`);

  let skip: string | null = null;
  if (contactId && (await isSampleContact(tx, tenantId, contactId))) skip = 'Khách mẫu: tin không gửi ra ngoài';
  else if (contactId && !(await canContact(tx, contactId, 'sms', purpose))) {
    skip = purpose === 'transactional' ? 'Khách đã từ chối nhận SMS' : `Khách chưa đồng ý nhận SMS ${purpose === 'care' ? 'chăm sóc' : 'quảng cáo'}`;
  } else if (!contactId && purpose !== 'transactional') skip = 'Số chưa có trong danh bạ: không có đồng ý nhận tin chăm sóc, quảng cáo';
  else if (purpose !== 'transactional' && (vnHour(now) < SMS_QUIET.from || vnHour(now) >= SMS_QUIET.to)) skip = `Tin chăm sóc, quảng cáo chỉ gửi từ ${SMS_QUIET.from}h đến ${SMS_QUIET.to}h`;

  const id = newId();
  await tx.insertInto('sms_messages').values({
    tenant_id: tenantId, id, contact_id: contactId, to_phone: phone!, template_id: tpl?.id ?? null, text, purpose, segments,
    status: skip ? 'skipped' : 'queued', error: skip, ref_type: b.ref?.type ?? null, ref_id: b.ref?.id ?? null,
    source: opts.source ?? (actor.type === 'agent' ? 'agent' : actor.type === 'user' ? 'user' : 'system'), created_by: actor.type === 'user' ? actor.id : null,
  }).execute();
  if (!skip) {
    await enqueue(tx, Topics.SmsSendRequested, createEvent({ type: Topics.SmsSendRequested, tenantId, actor, data: { smsId: id } }));
    if (contactId) await addTimeline(tx, tenantId, contactId, 'sms.sent', `Gửi SMS${tpl ? ` "${tpl.name}"` : ''}: ${text}`.slice(0, 500), actor, id);
  }
  return getSmsRow(tx, id);
}

/** Kết quả gửi từ worker (adapter trả mã tin, hoặc lỗi) */
export async function markSmsSent(tx: Tx, id: string, r: { provider: string; externalId?: string; error?: string }) {
  await tx.updateTable('sms_messages').set(r.error
    ? { status: 'failed', provider: r.provider, error: r.error.slice(0, 500) }
    : { status: 'sent', provider: r.provider, external_id: r.externalId ?? null, sent_at: new Date(), error: null }).where('id', '=', id).execute();
}

const RANK: Record<string, number> = { queued: 0, sent: 1, failed: 2, delivered: 2 };

/** Trạng thái từ nhà mạng (webhook): đã gửi, đã đến máy, lỗi. Không lùi trạng thái khi webhook đến trễ. */
export async function applySmsStatus(tx: Tx, provider: string, e: { messageId: string; status: 'sent' | 'delivered' | 'failed'; at: string; error?: string }) {
  const m = await tx.selectFrom('sms_messages').select(['id', 'status']).where('provider', '=', provider).where('external_id', '=', e.messageId).executeTakeFirst();
  if (!m || (RANK[e.status] ?? 0) < (RANK[m.status] ?? 0) || m.status === e.status) return false;
  const at = new Date(e.at || Date.now());
  await tx.updateTable('sms_messages').set({
    status: e.status, ...(e.status === 'delivered' && { delivered_at: at }), ...(e.status === 'failed' && { error: (e.error ?? 'Nhà mạng báo gửi lỗi').slice(0, 500) }),
  }).where('id', '=', m.id).execute();
  return true;
}

/**
 * Khách nhắn lại đầu số SMS: nhắn cú pháp từ chối (TC, HUY, STOP...) thì rút đồng ý chăm sóc, quảng cáo qua SMS ngay.
 * Trả số khách đã ghi nhận từ chối.
 */
export async function handleInboundSms(tx: Tx, tenantId: string, p: { from: string; text: string; provider: string }) {
  if (!isSmsOptOut(p.text)) return 0;
  const phone = normalizeVnPhone(p.from) ?? p.from;
  const contacts = await tx.selectFrom('contacts').select('id').where('phone', '=', phone).where('deleted_at', 'is', null).execute();
  const ids = await tx.selectFrom('contact_identities').select('contact_id').where('kind', '=', 'phone').where('value', '=', phone).execute();
  const all = [...new Set([...contacts.map((c) => c.id), ...ids.map((i) => i.contact_id)])];
  for (const id of all) await withdrawMarketing(tx, tenantId, id, 'sms', 'keyword', { type: 'integration', id: p.provider }, { text: p.text, from: phone });
  return all.length;
}

/** Cú pháp từ chối qua SMS: như kênh chat (HỦY, STOP...) cộng cú pháp brandname quen dùng "TC", "TU CHOI" */
export function isSmsOptOut(text: string): boolean {
  const t = removeVietnameseTones(text).toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  return isOptOutText(text) || t === 'tc' || t === 'tu choi';
}

// ---------- Xem, lọc ----------

export const SmsFilter = z.object({
  status: z.enum(SMS_STATUSES).optional(),
  purpose: z.enum(SMS_PURPOSES).optional(),
  contactId: z.string().uuid().optional(),
  templateId: z.string().uuid().optional(),
});

function smsBase(tx: Tx, access?: DataAccess) {
  let q = tx.selectFrom('sms_messages').leftJoin('contacts', 'contacts.id', 'sms_messages.contact_id').leftJoin('sms_templates as t', 't.id', 'sms_messages.template_id')
    .leftJoin('users as u', 'u.id', 'sms_messages.created_by')
    .select([
      'sms_messages.id', 'sms_messages.contact_id', 'sms_messages.to_phone', 'sms_messages.template_id', 'sms_messages.text', 'sms_messages.purpose', 'sms_messages.segments',
      'sms_messages.status', 'sms_messages.provider', 'sms_messages.external_id', 'sms_messages.error', 'sms_messages.source', 'sms_messages.created_at', 'sms_messages.sent_at',
      'sms_messages.delivered_at', 'sms_messages.ref_type', 'sms_messages.ref_id', 'contacts.full_name as contact_name', 't.name as template_name', 'u.full_name as created_by_name',
    ]);
  if (access && access.scope !== 'all') {
    q = q.where((eb) => eb.or([eb('sms_messages.created_by', '=', access.userId), eb.and([eb('sms_messages.contact_id', 'is not', null), contactScope(access)(eb as never) as never])]));
  }
  return q;
}
export type SmsRow = Awaited<ReturnType<typeof getSmsRow>>;
async function getSmsRow(tx: Tx, id: string) {
  const r = await smsBase(tx).where('sms_messages.id', '=', id).executeTakeFirst();
  if (!r) throw notFound('tin SMS');
  return r;
}

export async function listSms(tx: Tx, query: ListQuery, f: z.infer<typeof SmsFilter>, access?: DataAccess): Promise<Page<SmsRow>> {
  let q = smsBase(tx, access);
  if (f.status) q = q.where('sms_messages.status', '=', f.status);
  if (f.purpose) q = q.where('sms_messages.purpose', '=', f.purpose);
  if (f.contactId) q = q.where('sms_messages.contact_id', '=', f.contactId);
  if (f.templateId) q = q.where('sms_messages.template_id', '=', f.templateId);
  if (query.q) {
    const term = `%${query.q.replace(/[%_]/g, '')}%`;
    q = q.where((eb) => eb.or([eb('sms_messages.to_phone', 'like', term), eb('contacts.full_name', 'ilike', term), eb('sms_messages.text', 'ilike', term)]));
  }
  return paginate<SmsRow>(q, query, { created_at: 'sms_messages.created_at', segments: 'sms_messages.segments' }, { defaultSort: 'created_at:desc', tiebreak: 'sms_messages.id' });
}

export async function contactSms(tx: Tx, contactId: string) {
  return smsBase(tx).where('sms_messages.contact_id', '=', contactId).orderBy('sms_messages.created_at', 'desc').limit(100).execute();
}

/** Số tin, số phần tin theo trạng thái trong khoảng thời gian (ước tính chi phí) */
export async function smsStats(tx: Tx, from: Date, to: Date) {
  const rows = await tx.selectFrom('sms_messages').select((eb) => ['status', eb.fn.countAll<string>().as('n'), eb.fn.sum<string>('segments').as('segments')])
    .where('created_at', '>=', from).where('created_at', '<', to).groupBy('status').execute();
  return Object.fromEntries(rows.map((r) => [r.status, { messages: Number(r.n), segments: Number(r.segments ?? 0) }]));
}
