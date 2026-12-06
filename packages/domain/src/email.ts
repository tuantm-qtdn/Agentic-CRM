import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { CONTACT_PARAM_PREFIX, contactCustomParams } from './custom-fields';
import { addTimeline } from './contacts';
import { canContact, withdrawMarketing, type Purpose } from './consent';
import { DomainError, invalid, notFound } from './errors';
import { json } from './json';
import { paginate, type ListQuery, type Page } from './list';
import { contactInScope, contactScope, type DataAccess } from './scope';
import { isSampleContact } from './sample-data';

// ===================== M17 Email: mẫu email, gửi khách, theo dõi mở/click/bounce, hủy đăng ký =====================

export const EMAIL_PURPOSES = ['transactional', 'care', 'marketing'] as const;
export const EMAIL_STATUSES = ['queued', 'sent', 'delivered', 'bounced', 'failed', 'skipped'] as const;
/** Email chăm sóc, quảng cáo chỉ gửi trong khung giờ này (giờ Việt Nam), giống SMS */
export const EMAIL_QUIET = { from: 8, to: 21 } as const;

const EMAIL_RE = /^[^\s@<>()"',;]+@[^\s@<>()"',;]+\.[a-z]{2,}$/i;
export const isEmail = (v: string | null | undefined): v is string => !!v && EMAIL_RE.test(v.trim());

export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Thay {tham_so}; giá trị luôn được escape HTML (chống chèn mã qua tên khách, nội dung tham số). Thiếu tham số thì báo lỗi. */
export function renderEmailText(tpl: string, params: Record<string, string | number | null | undefined>, html: boolean): string {
  const missing: string[] = [];
  const out = tpl.replace(/\{([a-z_][a-z0-9_]*(?:\.[a-z0-9_]+)?)\}/gi, (_, k: string) => {
    const v = params[k];
    if (v === undefined || v === null || v === '') { if (!k.startsWith(CONTACT_PARAM_PREFIX)) missing.push(k); return ''; }
    return html ? escapeHtml(String(v)) : String(v);
  });
  if (missing.length) throw invalid(`Thiếu giá trị cho: ${[...new Set(missing)].join(', ')}`);
  return out;
}

export const emailParams = (...parts: string[]) => [...new Set(parts.flatMap((p) => [...p.matchAll(/\{([a-z_][a-z0-9_]*(?:\.[a-z0-9_]+)?)\}/gi)].map((m) => m[1])))];

/** Nội dung tự soạn (chữ thường) sang HTML: escape, xuống dòng thành đoạn, link http(s) bấm được. */
export function textToHtml(text: string): string {
  return text.trim().split(/\n{2,}/).map((para) => `<p>${escapeHtml(para).replace(/\n/g, '<br>').replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')}</p>`).join('\n');
}

/** Bản chữ thường của email (cho trình đọc không hiển thị HTML) */
export function htmlToText(html: string): string {
  return html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n').replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, '$2 ($1)').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Gắn theo dõi: link http(s) đổi sang link theo dõi (trỏ theo thứ tự, không nhận URL tùy ý nên không thành chuyển hướng mở),
 * thêm ảnh 1px để biết đã mở, chân email có link hủy đăng ký.
 */
export function trackEmail(html: string, p: { trackBase: string; token: string; unsubscribeUrl?: string | null; shop: string }) {
  const links: string[] = [];
  const body = html.replace(/<a\s([^>]*?)href="(https?:\/\/[^"]+)"/gi, (_, pre: string, url: string) => {
    links.push(url.replace(/&amp;/g, '&'));
    return `<a ${pre}href="${p.trackBase}/c/${p.token}/${links.length - 1}"`;
  });
  const foot = `<hr style="border:none;border-top:1px solid #eee;margin:24px 0 8px"><p style="font-size:12px;color:#888">Email từ ${escapeHtml(p.shop)}.${
    p.unsubscribeUrl ? ` <a href="${p.unsubscribeUrl}" style="color:#888">Hủy nhận email</a>` : ''}</p>`;
  const pixel = `<img src="${p.trackBase}/o/${p.token}.gif" width="1" height="1" alt="" style="display:none">`;
  return { html: `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#222">${body}${foot}</div>${pixel}`, links };
}

// ---------- Mẫu email ----------

const Code = z.string().trim().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Mã chỉ gồm chữ thường không dấu, số, gạch dưới');
export const EmailTemplateInput = z.object({
  code: Code,
  name: z.string().trim().min(1).max(80),
  subject: z.string().trim().min(1).max(200),
  /** Nội dung HTML đơn giản (người quản trị cửa hàng soạn); tham số {ten} */
  body: z.string().trim().min(1).max(50_000),
  purpose: z.enum(EMAIL_PURPOSES).default('transactional'),
  active: z.boolean().default(true),
});
export const UpdateEmailTemplateInput = EmailTemplateInput.partial().omit({ code: true });

export const DEFAULT_EMAIL_TEMPLATES: z.input<typeof EmailTemplateInput>[] = [
  { code: 'order_confirmed', name: 'Xác nhận đơn hàng', subject: '{shop}: xác nhận đơn {order_code}', purpose: 'transactional',
    body: '<p>Chào {name},</p><p>Đơn <b>{order_code}</b> của bạn đã được xác nhận, tổng tiền <b>{total}</b>.</p><p>Cảm ơn bạn đã mua hàng tại {shop}!</p>' },
  { code: 'quote_sent', name: 'Gửi báo giá', subject: '{shop}: báo giá {quote_code}', purpose: 'transactional',
    body: '<p>Chào {name},</p><p>{shop} gửi bạn báo giá <b>{quote_code}</b>. Xem chi tiết tại: <a href="{link}">{link}</a></p><p>Báo giá có hiệu lực đến {valid_until}.</p>' },
  { code: 'invoice_issued', name: 'Hoá đơn điện tử', subject: '{shop}: hoá đơn điện tử số {invoice_no} cho đơn {order_code}', purpose: 'transactional',
    body: '<p>Chào {name},</p><p>{shop} đã xuất hoá đơn điện tử cho đơn <b>{order_code}</b>:</p><ul><li>Người mua: {buyer}</li><li>Ký hiệu: {series}, số hoá đơn: <b>{invoice_no}</b></li><li>Tổng tiền: <b>{total}</b></li><li>Mã tra cứu: <b>{lookup_code}</b></li></ul><p>Cảm ơn bạn đã mua hàng tại {shop}!</p>' },
  { code: 'thank_you', name: 'Cảm ơn khách hàng', subject: '{shop} cảm ơn bạn', purpose: 'care',
    body: '<p>Chào {name},</p><p>Cảm ơn bạn đã tin chọn {shop}. Nếu cần hỗ trợ, bạn chỉ cần trả lời email này.</p>' },
  // Mẫu quảng cáo mặc định để chủ cửa hàng thử chiến dịch ngay
  { code: 'promo', name: 'Ưu đãi cho khách quen (quảng cáo)', subject: '{shop}: ưu đãi riêng cho {name}', purpose: 'marketing',
    body: '<p>Chào {name},</p><p>{shop} có ưu đãi riêng dành cho bạn trong tuần này. Trả lời email này hoặc ghé cửa hàng để nhận quà nhé!</p>' },
];

export async function ensureEmailTemplates(tx: Tx, tenantId: string) {
  const have = new Set((await tx.selectFrom('email_templates').select('code').where('tenant_id', '=', tenantId).execute()).map((r) => r.code));
  const rows = DEFAULT_EMAIL_TEMPLATES.filter((t) => !have.has(t.code)).map((t) => ({
    tenant_id: tenantId, id: newId(), code: t.code, name: t.name, subject: t.subject, body: t.body, purpose: t.purpose ?? 'transactional',
  }));
  if (rows.length) await tx.insertInto('email_templates').values(rows).onConflict((oc) => oc.columns(['tenant_id', 'code']).doNothing()).execute();
}

export async function listEmailTemplates(tx: Tx, tenantId: string, opts: { includeInactive?: boolean } = {}) {
  await ensureEmailTemplates(tx, tenantId);
  let q = tx.selectFrom('email_templates').selectAll();
  if (!opts.includeInactive) q = q.where('active', '=', true);
  return (await q.orderBy('name').execute()).map((r) => ({ ...r, params: emailParams(r.subject, r.body) }));
}

export async function createEmailTemplate(tx: Tx, tenantId: string, raw: unknown) {
  const b = EmailTemplateInput.parse(raw);
  if (await tx.selectFrom('email_templates').select('id').where('code', '=', b.code).executeTakeFirst()) throw new DomainError('conflict', `Đã có mẫu mã "${b.code}"`);
  const id = newId();
  await tx.insertInto('email_templates').values({ tenant_id: tenantId, id, code: b.code, name: b.name, subject: b.subject, body: b.body, purpose: b.purpose, active: b.active }).execute();
  return tx.selectFrom('email_templates').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
}

export async function updateEmailTemplate(tx: Tx, id: string, raw: unknown) {
  const b = UpdateEmailTemplateInput.parse(raw);
  const r = await tx.updateTable('email_templates').set({
    ...(b.name !== undefined && { name: b.name }), ...(b.subject !== undefined && { subject: b.subject }), ...(b.body !== undefined && { body: b.body }),
    ...(b.purpose !== undefined && { purpose: b.purpose }), ...(b.active !== undefined && { active: b.active }), updated_at: new Date(),
  }).where('id', '=', id).returningAll().executeTakeFirst();
  if (!r) throw notFound('mẫu email');
  return r;
}

// ---------- Gửi email ----------

export const SendEmailInput = z.object({
  contactId: z.string().uuid().optional(),
  email: z.string().trim().max(200).optional(),
  templateId: z.string().uuid().optional(),
  subject: z.string().trim().min(1).max(200).optional(),
  /** Nội dung tự soạn (chữ thường, tự đổi sang HTML) */
  text: z.string().trim().min(1).max(20_000).optional(),
  params: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
  purpose: z.enum(EMAIL_PURPOSES).optional(),
  ref: z.object({ type: z.string().max(30), id: z.string().uuid() }).optional(),
}).refine((v) => v.contactId || v.email, { message: 'Chọn khách hoặc nhập email' })
  .refine((v) => v.templateId || (v.subject && v.text), { message: 'Chọn mẫu email hoặc nhập tiêu đề và nội dung' });

export interface EmailLinks {
  /** Gốc link theo dõi công khai, ví dụ https://api.example.vn/api/v1/public/email */
  trackBase: string;
  /** Link hủy đăng ký cho một khách (null khi gửi tới email chưa có trong danh bạ) */
  unsubscribeUrl: (contactId: string) => string | null;
}

const vnHour = (d: Date) => (d.getUTCHours() + 7) % 24;

/**
 * Xếp email vào hàng gửi. Kiểm tra: email hợp lệ, khách mẫu không gửi, đồng ý nhận email theo mục đích,
 * email chăm sóc, quảng cáo chỉ gửi 8h đến 21h. Gắn theo dõi mở/click và link hủy đăng ký. Email bị chặn vẫn ghi lại kèm lý do.
 */
export async function queueEmail(tx: Tx, tenantId: string, raw: unknown, actor: Actor, links: EmailLinks, opts: { access?: DataAccess; source?: 'user' | 'agent' | 'workflow' | 'system'; now?: Date } = {}) {
  const b = SendEmailInput.parse(raw);
  const now = opts.now ?? new Date();
  let contactId = b.contactId ?? null;
  let to = b.email?.trim().toLowerCase() ?? null;
  if (to && !isEmail(to)) throw invalid('Email không hợp lệ');
  const c = contactId ? await tx.selectFrom('contacts').select(['id', 'email', 'full_name']).where('id', '=', contactId).where('deleted_at', 'is', null).executeTakeFirst() : null;
  if (contactId) {
    if (!c || !(await contactInScope(tx, contactId, opts.access))) throw notFound('khách hàng');
    to = to ?? (isEmail(c.email) ? c.email.trim().toLowerCase() : null);
    if (!to) throw invalid('Khách chưa có email hợp lệ');
  } else if (to) {
    const found = await tx.selectFrom('contacts').select('id').where(sql`lower(email)`, '=', to).where('deleted_at', 'is', null).executeTakeFirst();
    contactId = found && (await contactInScope(tx, found.id, opts.access)) ? found.id : null;
  }
  const tpl = b.templateId ? await tx.selectFrom('email_templates').selectAll().where('id', '=', b.templateId).executeTakeFirst() : null;
  if (b.templateId && (!tpl || !tpl.active)) throw notFound('mẫu email');
  const purpose: Purpose = (tpl?.purpose as Purpose | undefined) ?? b.purpose ?? 'transactional';
  const shop = (await tx.selectFrom('tenants').select('name').where('id', '=', tenantId).executeTakeFirst())?.name ?? '';
  const contactName = c?.full_name ?? (contactId ? (await tx.selectFrom('contacts').select('full_name').where('id', '=', contactId).executeTakeFirst())?.full_name : null);
  const params = { shop, name: contactName ?? 'bạn', ...(await contactCustomParams(tx, contactId)), ...b.params };
  const subject = renderEmailText(tpl?.subject ?? b.subject!, params, false).replace(/\s+/g, ' ').trim();
  const bodyHtml = tpl ? renderEmailText(tpl.body, params, true) : textToHtml(b.text!);

  let skip: string | null = null;
  if (contactId && (await isSampleContact(tx, tenantId, contactId))) skip = 'Khách mẫu: email không gửi ra ngoài';
  else if (contactId && !(await canContact(tx, contactId, 'email', purpose))) {
    skip = purpose === 'transactional' ? 'Khách đã từ chối nhận email' : `Khách chưa đồng ý nhận email ${purpose === 'care' ? 'chăm sóc' : 'quảng cáo'}`;
  } else if (!contactId && purpose !== 'transactional') skip = 'Email chưa có trong danh bạ: không có đồng ý nhận email chăm sóc, quảng cáo';
  else if (purpose !== 'transactional' && (vnHour(now) < EMAIL_QUIET.from || vnHour(now) >= EMAIL_QUIET.to)) skip = `Email chăm sóc, quảng cáo chỉ gửi từ ${EMAIL_QUIET.from}h đến ${EMAIL_QUIET.to}h`;

  const token = randomBytes(18).toString('base64url');
  const tracked = trackEmail(bodyHtml, { trackBase: links.trackBase, token, unsubscribeUrl: contactId ? links.unsubscribeUrl(contactId) : null, shop });
  const id = newId();
  await tx.insertInto('email_messages').values({
    tenant_id: tenantId, id, contact_id: contactId, to_email: to!, template_id: tpl?.id ?? null, subject, html: tracked.html, text: htmlToText(bodyHtml), purpose,
    status: skip ? 'skipped' : 'queued', error: skip, track_token: token, links: json(tracked.links), ref_type: b.ref?.type ?? null, ref_id: b.ref?.id ?? null,
    source: opts.source ?? (actor.type === 'agent' ? 'agent' : actor.type === 'user' ? 'user' : 'system'), created_by: actor.type === 'user' ? actor.id : null,
  }).execute();
  if (!skip) {
    await enqueue(tx, Topics.EmailSendRequested, createEvent({ type: Topics.EmailSendRequested, tenantId, actor, data: { emailId: id } }));
    if (contactId) await addTimeline(tx, tenantId, contactId, 'email.sent', `Gửi email: ${subject}`.slice(0, 500), actor, id);
  }
  return getEmailRow(tx, id);
}

export async function markEmailSent(tx: Tx, id: string, r: { provider: string; externalId?: string; error?: string }) {
  await tx.updateTable('email_messages').set(r.error
    ? { status: 'failed', provider: r.provider, error: r.error.slice(0, 500) }
    : { status: 'sent', provider: r.provider, external_id: r.externalId ?? null, sent_at: new Date(), error: null }).where('id', '=', id).execute();
}

/** Mở email (ảnh theo dõi). Trả true nếu mã đúng. Lần mở đầu ghi dòng thời gian của khách. */
export async function recordEmailOpen(tx: Tx, token: string, at = new Date()) {
  const m = await tx.selectFrom('email_messages').select(['id', 'tenant_id', 'contact_id', 'subject', 'opened_at']).where('track_token', '=', token).executeTakeFirst();
  if (!m) return false;
  await tx.updateTable('email_messages').set((eb) => ({ open_count: eb('open_count', '+', 1), opened_at: m.opened_at ?? at })).where('id', '=', m.id).execute();
  if (!m.opened_at && m.contact_id) await addTimeline(tx, m.tenant_id, m.contact_id, 'email.opened', `Khách đã mở email: ${m.subject}`.slice(0, 500), { type: 'system', id: 'email-tracking' }, m.id);
  return true;
}

/** Bấm link trong email: trả link gốc (theo thứ tự đã lưu) để chuyển hướng; mã hoặc thứ tự sai thì null. */
export async function recordEmailClick(tx: Tx, token: string, index: number, at = new Date()): Promise<string | null> {
  const m = await tx.selectFrom('email_messages').select(['id', 'links', 'opened_at']).where('track_token', '=', token).executeTakeFirst();
  const url = m ? ((m.links ?? []) as unknown as string[])[index] : undefined;
  if (!m || !url) return null;
  // Bấm link nghĩa là đã mở (trình đọc chặn ảnh vẫn tính)
  await tx.updateTable('email_messages').set((eb) => ({ click_count: eb('click_count', '+', 1), clicked_at: sql`coalesce(clicked_at, ${at})`, opened_at: m.opened_at ?? at })).where('id', '=', m.id).execute();
  return url;
}

const RANK: Record<string, number> = { queued: 0, sent: 1, failed: 2, delivered: 2, bounced: 3 };

/** Sự kiện từ dịch vụ gửi (webhook): đã đến hộp thư, mở, click, bị trả lại, hủy đăng ký. */
export async function applyEmailEvent(tx: Tx, tenantId: string, provider: string, e: { messageId: string; type: 'delivered' | 'opened' | 'clicked' | 'bounced' | 'unsubscribed'; at: string; error?: string }) {
  const m = await tx.selectFrom('email_messages').select(['id', 'status', 'contact_id', 'track_token', 'opened_at']).where('provider', '=', provider).where('external_id', '=', e.messageId).executeTakeFirst();
  if (!m) return false;
  const at = new Date(e.at || Date.now());
  if (e.type === 'opened') return recordEmailOpen(tx, m.track_token, at);
  if (e.type === 'clicked') {
    await tx.updateTable('email_messages').set((eb) => ({ click_count: eb('click_count', '+', 1), clicked_at: sql`coalesce(clicked_at, ${at})`, opened_at: m.opened_at ?? at })).where('id', '=', m.id).execute();
    return true;
  }
  if (e.type === 'unsubscribed') {
    if (m.contact_id) await withdrawMarketing(tx, tenantId, m.contact_id, 'email', 'unsubscribe_link', { type: 'integration', id: provider }, { emailId: m.id });
    return true;
  }
  if ((RANK[e.type] ?? 0) <= (RANK[m.status] ?? 0)) return false;
  await tx.updateTable('email_messages').set({
    status: e.type, ...(e.type === 'delivered' && { delivered_at: at }), ...(e.type === 'bounced' && { error: (e.error ?? 'Email bị trả lại (địa chỉ không nhận thư)').slice(0, 500) }),
  }).where('id', '=', m.id).execute();
  if (e.type === 'bounced' && m.contact_id) {
    await addTimeline(tx, tenantId, m.contact_id, 'email.bounced', `Email bị trả lại: ${e.error ?? 'địa chỉ không nhận thư'}`.slice(0, 500), { type: 'integration', id: provider }, m.id);
  }
  return true;
}

// ---------- Xem, lọc ----------

export const EmailFilter = z.object({
  status: z.enum(EMAIL_STATUSES).optional(),
  purpose: z.enum(EMAIL_PURPOSES).optional(),
  contactId: z.string().uuid().optional(),
  opened: z.enum(['true', 'false']).optional(),
});

function emailBase(tx: Tx, access?: DataAccess) {
  let q = tx.selectFrom('email_messages').leftJoin('contacts', 'contacts.id', 'email_messages.contact_id').leftJoin('email_templates as t', 't.id', 'email_messages.template_id')
    .leftJoin('users as u', 'u.id', 'email_messages.created_by')
    .select([
      'email_messages.id', 'email_messages.contact_id', 'email_messages.to_email', 'email_messages.template_id', 'email_messages.subject', 'email_messages.purpose',
      'email_messages.status', 'email_messages.provider', 'email_messages.error', 'email_messages.source', 'email_messages.open_count', 'email_messages.click_count',
      'email_messages.opened_at', 'email_messages.clicked_at', 'email_messages.created_at', 'email_messages.sent_at', 'email_messages.delivered_at',
      'contacts.full_name as contact_name', 't.name as template_name', 'u.full_name as created_by_name',
    ]);
  if (access && access.scope !== 'all') {
    q = q.where((eb) => eb.or([eb('email_messages.created_by', '=', access.userId), eb.and([eb('email_messages.contact_id', 'is not', null), contactScope(access)(eb as never) as never])]));
  }
  return q;
}
export type EmailRow = Awaited<ReturnType<typeof getEmailRow>>;
async function getEmailRow(tx: Tx, id: string) {
  const r = await emailBase(tx).where('email_messages.id', '=', id).executeTakeFirst();
  if (!r) throw notFound('email');
  return r;
}

/** Xem nội dung email đã gửi (HTML lưu khi gửi) */
export async function getEmail(tx: Tx, id: string, access?: DataAccess) {
  const r = await emailBase(tx, access).select(['email_messages.html', 'email_messages.text']).where('email_messages.id', '=', id).executeTakeFirst();
  if (!r) throw notFound('email');
  return r;
}

export async function listEmails(tx: Tx, query: ListQuery, f: z.infer<typeof EmailFilter>, access?: DataAccess): Promise<Page<EmailRow>> {
  let q = emailBase(tx, access);
  if (f.status) q = q.where('email_messages.status', '=', f.status);
  if (f.purpose) q = q.where('email_messages.purpose', '=', f.purpose);
  if (f.contactId) q = q.where('email_messages.contact_id', '=', f.contactId);
  if (f.opened === 'true') q = q.where('email_messages.opened_at', 'is not', null);
  if (f.opened === 'false') q = q.where('email_messages.opened_at', 'is', null);
  if (query.q) {
    const term = `%${query.q.replace(/[%_]/g, '')}%`;
    q = q.where((eb) => eb.or([eb('email_messages.to_email', 'ilike', term), eb('contacts.full_name', 'ilike', term), eb('email_messages.subject', 'ilike', term)]));
  }
  return paginate<EmailRow>(q, query, { created_at: 'email_messages.created_at' }, { defaultSort: 'created_at:desc', tiebreak: 'email_messages.id' });
}

export async function contactEmails(tx: Tx, contactId: string) {
  return emailBase(tx).where('email_messages.contact_id', '=', contactId).orderBy('email_messages.created_at', 'desc').limit(100).execute();
}

/** Tỉ lệ đến, mở, click trong khoảng thời gian (trên số email đã gửi đi) */
export async function emailStats(tx: Tx, from: Date, to: Date) {
  const r = await tx.selectFrom('email_messages').select((eb) => [
    eb.fn.count<string>(sql`case when status in ('sent', 'delivered', 'bounced') then 1 end`).as('sent'),
    eb.fn.count<string>(sql`case when status = 'delivered' then 1 end`).as('delivered'),
    eb.fn.count<string>(sql`case when status = 'bounced' then 1 end`).as('bounced'),
    eb.fn.count<string>(sql`case when status = 'failed' then 1 end`).as('failed'),
    eb.fn.count<string>('opened_at').as('opened'),
    eb.fn.count<string>('clicked_at').as('clicked'),
  ]).where('created_at', '>=', from).where('created_at', '<', to).executeTakeFirstOrThrow();
  const n = (k: keyof typeof r) => Number(r[k] ?? 0);
  const sent = n('sent');
  const pct = (x: number) => (sent ? Math.round((x / sent) * 1000) / 10 : 0);
  return { sent, delivered: n('delivered'), bounced: n('bounced'), failed: n('failed'), opened: n('opened'), clicked: n('clicked'), openRate: pct(n('opened')), clickRate: pct(n('clicked')), bounceRate: pct(n('bounced')) };
}

// ---------- Xác thực tên miền gửi (SPF, DKIM, DMARC) ----------

export interface DnsTxt { resolveTxt(host: string): Promise<string[][]> }
export interface DomainCheck { domain: string; spf: { ok: boolean; record: string | null; note: string }; dkim: { ok: boolean; selector: string; note: string }; dmarc: { ok: boolean; record: string | null; note: string } }

/**
 * Kiểm tra bản ghi DNS của tên miền gửi email: SPF (v=spf1 ở tên miền), DKIM (v=DKIM1 ở <selector>._domainkey), DMARC (v=DMARC1 ở _dmarc).
 * Thiếu bản ghi thì email dễ vào thư rác hoặc bị từ chối (Gmail, Yahoo bắt buộc với người gửi số lượng lớn).
 */
export async function checkEmailDomain(dns: DnsTxt, rawDomain: string, selector = 'default'): Promise<DomainCheck> {
  const domain = rawDomain.trim().toLowerCase().replace(/^.*@/, '').replace(/\.$/, '');
  if (!/^(?=.{3,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/.test(domain)) throw invalid('Tên miền không hợp lệ');
  if (!/^[a-z0-9._-]{1,63}$/i.test(selector)) throw invalid('Selector DKIM không hợp lệ');
  const txt = async (host: string) => { try { return (await dns.resolveTxt(host)).map((r) => r.join('')); } catch { return []; } };
  const [root, dkim, dmarc] = await Promise.all([txt(domain), txt(`${selector}._domainkey.${domain}`), txt(`_dmarc.${domain}`)]);
  const spf = root.find((r) => /^v=spf1\b/i.test(r)) ?? null;
  const dk = dkim.find((r) => /v=DKIM1|k=rsa|p=/i.test(r)) ?? null;
  const dm = dmarc.find((r) => /^v=DMARC1\b/i.test(r)) ?? null;
  const policy = dm?.match(/;\s*p=(\w+)/i)?.[1]?.toLowerCase();
  return {
    domain,
    spf: { ok: !!spf, record: spf, note: spf ? (/[~-]all\b/.test(spf) ? 'Có SPF' : 'Có SPF nhưng thiếu ~all hoặc -all ở cuối') : 'Chưa có bản ghi SPF (TXT bắt đầu bằng v=spf1). Thêm include của dịch vụ gửi email' },
    dkim: { ok: !!dk, selector, note: dk ? 'Có khóa DKIM' : `Chưa thấy khóa DKIM ở ${selector}._domainkey.${domain}. Lấy bản ghi từ dịch vụ gửi email` },
    dmarc: { ok: !!dm, record: dm, note: dm ? `Có DMARC, chính sách ${policy ?? 'không rõ'}` : 'Chưa có DMARC. Gợi ý: TXT ở _dmarc với v=DMARC1; p=none; rua=mailto:<email nhận báo cáo>' },
  };
}
