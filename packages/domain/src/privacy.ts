import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { audit } from './audit';
import { withdrawMarketing } from './consent';
import { addTimeline } from './contacts';
import { DomainError, invalid, notFound } from './errors';
import { json } from './json';
import { paginate, type ListQuery, type Page } from './list';
import { contactInScope, type DataAccess } from './scope';

// ---------- Yêu cầu của chủ thể dữ liệu (M13-02) ----------

export const DSR_KINDS = ['access', 'rectify', 'erase', 'withdraw', 'restrict'] as const;
export type DsrKind = (typeof DSR_KINDS)[number];
/**
 * Hạn xử lý theo loại, tính từ lúc xác minh danh tính (luật L09, theo bản tóm tắt Nghị định 356/2025; cần luật sư xác nhận).
 * Rút đồng ý nhận tin thì hệ thống làm ngay khi tạo phiếu.
 */
export const DSR_DUE_DAYS: Record<DsrKind, number> = { access: 10, rectify: 10, withdraw: 15, restrict: 15, erase: 20 };
/** Cảnh báo khi còn từng này ngày. */
export const DSR_WARN_DAYS = 3;

export const CreateDsrInput = z.object({
  contactId: z.string().uuid(),
  kind: z.enum(DSR_KINDS),
  receivedVia: z.enum(['phone', 'email', 'chat', 'in_person', 'letter', 'web']),
  /** Cách đã xác minh đúng là chủ hồ sơ (gọi lại SĐT trong hồ sơ, OTP, giấy tờ tại quầy...). Bắt buộc theo luật. */
  verification: z.string().trim().min(5, 'Ghi rõ cách đã xác minh danh tính khách').max(300),
  note: z.string().trim().max(1000).optional(),
});

const dsrCode = () => `YC${new Date().toISOString().slice(2, 10).replace(/-/g, '')}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

/**
 * Nhân viên tạo phiếu thay khách (Q6: trang công khai để giai đoạn 2). Hạn xử lý tự tính theo loại.
 * Phiếu rút đồng ý: rút ngay mọi kênh rồi đóng phiếu.
 */
export async function createDsr(tx: Tx, tenantId: string, input: z.infer<typeof CreateDsrInput>, actor: Actor, access?: DataAccess) {
  const c = await tx.selectFrom('contacts').select(['id', 'full_name', 'anonymized_at']).where('id', '=', input.contactId).where('deleted_at', 'is', null).executeTakeFirst();
  if (!c || !(await contactInScope(tx, input.contactId, access))) throw notFound('khách hàng');
  if (c.anonymized_at) throw invalid('Hồ sơ đã ẩn danh');
  const now = new Date();
  const by = actor.type === 'user' ? actor.id : null;
  const row = await tx.insertInto('data_subject_requests').values({
    tenant_id: tenantId, id: newId(), code: dsrCode(), contact_id: input.contactId, kind: input.kind, received_via: input.receivedVia,
    verification: input.verification, note: input.note ?? null, verified_at: now, due_at: new Date(now.getTime() + DSR_DUE_DAYS[input.kind] * 86_400_000), created_by: by,
  }).returningAll().executeTakeFirstOrThrow();
  await addTimeline(tx, tenantId, input.contactId, 'dsr.created', `Khách yêu cầu ${DSR_LABEL[input.kind]} (phiếu ${row.code})`, actor, row.id);
  await audit(tx, tenantId, actor, 'dsr.create', 'data_subject_requests', row.id, null, row);
  await enqueue(tx, Topics.DsrCreated, createEvent({ type: Topics.DsrCreated, tenantId, actor, data: { requestId: row.id, contactId: input.contactId, kind: input.kind, dueAt: row.due_at } }));
  if (input.kind === 'withdraw') {
    await withdrawMarketing(tx, tenantId, input.contactId, 'all', 'dsr', actor, { requestId: row.id });
    return completeDsr(tx, tenantId, row.id, { result: 'Đã rút đồng ý chăm sóc và quảng cáo trên mọi kênh' }, actor);
  }
  return row;
}

export const DSR_LABEL: Record<DsrKind, string> = { access: 'xem dữ liệu', rectify: 'sửa dữ liệu', erase: 'xóa dữ liệu', withdraw: 'rút đồng ý', restrict: 'hạn chế xử lý' };

export const DsrFilter = z.object({
  status: z.enum(['open', 'completed', 'rejected']).optional(),
  contactId: z.string().uuid().optional(),
  /** Đang mở và đã quá hạn hoặc còn dưới 3 ngày */
  urgent: z.enum(['true']).optional(),
});

const dsrColumns = ['r.id', 'r.code', 'r.contact_id', 'r.kind', 'r.status', 'r.received_via', 'r.verification', 'r.note', 'r.verified_at', 'r.due_at',
  'r.completed_at', 'r.result', 'r.created_at'] as const;

export async function listDsr(tx: Tx, query: ListQuery, f: z.infer<typeof DsrFilter>): Promise<Page<Record<string, unknown>>> {
  let qb = tx.selectFrom('data_subject_requests as r').leftJoin('contacts as c', 'c.id', 'r.contact_id')
    .leftJoin('users as cu', 'cu.id', 'r.created_by').leftJoin('users as hu', 'hu.id', 'r.handled_by')
    .select([...dsrColumns, 'c.full_name as contact_name', 'cu.full_name as created_by_name', 'hu.full_name as handled_by_name']);
  if (f.status) qb = qb.where('r.status', '=', f.status);
  if (f.contactId) qb = qb.where('r.contact_id', '=', f.contactId);
  if (f.urgent) qb = qb.where('r.status', '=', 'open').where('r.due_at', '<', new Date(Date.now() + DSR_WARN_DAYS * 86_400_000));
  if (query.q) qb = qb.where((eb) => eb.or([eb('r.code', 'ilike', `%${query.q}%`), eb('c.full_name', 'ilike', `%${query.q}%`)]));
  return paginate(qb, query, { due_at: 'r.due_at', created_at: 'r.created_at' }, { defaultSort: 'due_at:asc', tiebreak: 'r.id' });
}

export async function getDsr(tx: Tx, id: string) {
  const r = await tx.selectFrom('data_subject_requests').selectAll().where('id', '=', id).executeTakeFirst();
  if (!r) throw notFound('phiếu yêu cầu');
  return r;
}

export async function countUrgentDsr(tx: Tx) {
  const r = await tx.selectFrom('data_subject_requests').select([
    sql<string>`count(*) filter (where due_at < now())`.as('overdue'),
    sql<string>`count(*) filter (where due_at >= now() and due_at < now() + make_interval(days => ${DSR_WARN_DAYS}))`.as('soon'),
    sql<string>`count(*)`.as('open'),
  ]).where('status', '=', 'open').executeTakeFirst();
  return { open: Number(r?.open ?? 0), soon: Number(r?.soon ?? 0), overdue: Number(r?.overdue ?? 0) };
}

const ResolveInput = z.object({ result: z.string().trim().min(3, 'Ghi kết quả xử lý').max(1000) });
export const CompleteDsrInput = ResolveInput;
export const RejectDsrInput = ResolveInput;

async function openDsr(tx: Tx, id: string) {
  const r = await getDsr(tx, id);
  if (r.status !== 'open') throw new DomainError('conflict', 'Phiếu đã đóng');
  return r;
}

export async function completeDsr(tx: Tx, tenantId: string, id: string, input: z.infer<typeof CompleteDsrInput>, actor: Actor) {
  const r = await openDsr(tx, id);
  const after = await tx.updateTable('data_subject_requests').set({ status: 'completed', completed_at: new Date(), handled_by: actor.type === 'user' ? actor.id : null, result: input.result })
    .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
  await addTimeline(tx, tenantId, r.contact_id, 'dsr.completed', `Đã xử lý yêu cầu ${DSR_LABEL[r.kind as DsrKind]} (phiếu ${r.code})`, actor, id);
  await audit(tx, tenantId, actor, 'dsr.complete', 'data_subject_requests', id, r, after);
  await enqueue(tx, Topics.DsrCompleted, createEvent({ type: Topics.DsrCompleted, tenantId, actor, data: { requestId: id, contactId: r.contact_id, kind: r.kind, status: 'completed' } }));
  return after;
}

export async function rejectDsr(tx: Tx, tenantId: string, id: string, input: z.infer<typeof RejectDsrInput>, actor: Actor) {
  const r = await openDsr(tx, id);
  const after = await tx.updateTable('data_subject_requests').set({ status: 'rejected', completed_at: new Date(), handled_by: actor.type === 'user' ? actor.id : null, result: input.result })
    .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, 'dsr.reject', 'data_subject_requests', id, r, after);
  await enqueue(tx, Topics.DsrCompleted, createEvent({ type: Topics.DsrCompleted, tenantId, actor, data: { requestId: id, contactId: r.contact_id, kind: r.kind, status: 'rejected' } }));
  return after;
}

/** Phiếu quá hạn chưa báo: đánh dấu và phát sự kiện một lần (scheduler gọi, withSystem). */
export async function flagOverdueDsr(tx: Tx): Promise<number> {
  const rows = await tx.updateTable('data_subject_requests').set({ overdue_notified_at: new Date() })
    .where('status', '=', 'open').where('due_at', '<', new Date()).where('overdue_notified_at', 'is', null)
    .returning(['tenant_id', 'id', 'contact_id', 'kind', 'due_at']).execute();
  for (const r of rows) {
    await enqueue(tx, Topics.DsrOverdue, createEvent({ type: Topics.DsrOverdue, tenantId: r.tenant_id, data: { requestId: r.id, contactId: r.contact_id, kind: r.kind, dueAt: r.due_at } }));
  }
  return rows.length;
}

// ---------- Xuất toàn bộ dữ liệu của một khách (yêu cầu xem dữ liệu) ----------

/** Mọi dữ liệu cá nhân của khách trong cửa hàng, dạng JSON để gửi cho khách. */
export async function exportContactData(tx: Tx, contactId: string) {
  const contact = await tx.selectFrom('contacts').selectAll().where('id', '=', contactId).executeTakeFirst();
  if (!contact) throw notFound('khách hàng');
  const { tenant_id: _t, name_plain: _n, ...profile } = contact;
  const by = <T extends 'contact_identities' | 'consents' | 'timeline_events' | 'orders' | 'leads' | 'deals' | 'tasks' | 'conversations'>(t: T) =>
    (tx.selectFrom(t) as any).selectAll().where('contact_id', '=', contactId).execute() as Promise<Record<string, unknown>[]>;
  const strip = (rows: Record<string, unknown>[]) => rows.map(({ tenant_id: _x, ...r }) => r);
  const conversations = strip(await by('conversations'));
  const messages = conversations.length ? strip(await tx.selectFrom('messages').selectAll().where('conversation_id', 'in', conversations.map((c) => c.id as string)).orderBy('created_at').execute()) : [];
  const orders = strip(await by('orders'));
  const items = orders.length ? strip(await tx.selectFrom('order_items').innerJoin('products', 'products.id', 'order_items.product_id')
    .select(['order_items.order_id', 'products.name', 'order_items.quantity', 'order_items.unit_price_vnd']).where('order_items.order_id', 'in', orders.map((o) => o.id as string)).execute()) : [];
  const files = await tx.selectFrom('attachments').select(['id', 'file_name', 'content_type', 'size_bytes', 'created_at'])
    .where('entity', '=', 'contact').where('entity_id', '=', contactId).where('deleted_at', 'is', null).execute();
  return {
    exportedAt: new Date().toISOString(),
    profile, identities: strip(await by('contact_identities')), consents: strip(await by('consents')),
    orders: orders.map((o) => ({ ...o, items: items.filter((i) => i.order_id === o.id) })),
    leads: strip(await by('leads')), deals: strip(await by('deals')), tasks: strip(await by('tasks')),
    conversations: conversations.map((c) => ({ ...c, messages: messages.filter((m) => m.conversation_id === c.id) })),
    timeline: strip(await by('timeline_events')), files,
  };
}

// ---------- Ẩn danh (xóa theo yêu cầu, Q1 + L10) ----------

export const ANONYMIZED_NAME = 'Khách đã ẩn danh';
const REDACTED = '[Đã xóa theo yêu cầu của khách]';

/**
 * Ẩn danh hồ sơ: xóa mọi thông tin nhận diện (tên, SĐT, email, địa chỉ, ngày sinh, trường tùy biến, danh tính kênh,
 * nội dung chat, tệp đính kèm), giữ số liệu đơn hàng cho kế toán và bản ghi đồng ý làm bằng chứng. Không khôi phục được.
 * Nhật ký thao tác cũ giữ nguyên theo L11 (cần luật sư xác nhận).
 */
export async function anonymizeContact(tx: Tx, tenantId: string, contactId: string, actor: Actor, opts: { requestId?: string; access?: DataAccess } = {}) {
  const c = await tx.selectFrom('contacts').select(['id', 'anonymized_at', 'deleted_at']).where('id', '=', contactId).executeTakeFirst();
  if (!c || !(await contactInScope(tx, contactId, opts.access))) throw notFound('khách hàng');
  if (c.anonymized_at) throw invalid('Hồ sơ đã ẩn danh');
  await tx.updateTable('contacts').set({
    full_name: ANONYMIZED_NAME, phone: null, email: null, address: null, birthday: null, gender: null, summary: null,
    custom: json({}), tags: [], anonymized_at: new Date(), updated_at: new Date(),
  }).where('id', '=', contactId).execute();
  await tx.deleteFrom('contact_identities').where('contact_id', '=', contactId).execute();
  const convs = tx.selectFrom('conversations').select('id').where('contact_id', '=', contactId);
  await tx.updateTable('messages').set({ text: REDACTED }).where('conversation_id', 'in', convs).execute();
  await tx.updateTable('timeline_events').set({ summary: '[Đã ẩn danh]' }).where('contact_id', '=', contactId).execute();
  await tx.updateTable('attachments').set({ deleted_at: new Date() }).where('entity', '=', 'contact').where('entity_id', '=', contactId).where('deleted_at', 'is', null).execute();
  await tx.deleteFrom('duplicate_candidates').where('status', '=', 'pending').where((eb) => eb.or([eb('contact_a', '=', contactId), eb('contact_b', '=', contactId)])).execute();
  await addTimeline(tx, tenantId, contactId, 'contact.anonymized', 'Hồ sơ đã được ẩn danh theo yêu cầu của khách', actor, opts.requestId);
  await audit(tx, tenantId, actor, 'contact.anonymize', 'contacts', contactId, null, { requestId: opts.requestId ?? null });
  await enqueue(tx, Topics.ContactAnonymized, createEvent({ type: Topics.ContactAnonymized, tenantId, actor, data: { contactId, requestId: opts.requestId ?? null } }));
}

// ---------- Nhật ký truy cập dữ liệu cá nhân (M13-03, L11) ----------

export type AccessAction = 'view' | 'export' | 'download';

/** Ghi một lượt xem hồ sơ, xuất dữ liệu hoặc tải tệp. Chỉ ghi cho nhân viên (agent có nhật ký lượt chạy riêng). */
export async function logAccess(tx: Tx, tenantId: string, userId: string, action: AccessAction, contactId: string | null, detail: Record<string, unknown> = {}) {
  await tx.insertInto('data_access_logs').values({ tenant_id: tenantId, id: newId(), user_id: userId, contact_id: contactId, action, detail: json(detail) }).execute();
}

export const AccessLogFilter = z.object({
  contactId: z.string().uuid().optional(),
  userId: z.string().uuid().optional(),
  action: z.enum(['view', 'export', 'download']).optional(),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
});

export async function listAccessLogs(tx: Tx, query: ListQuery, f: z.infer<typeof AccessLogFilter>): Promise<Page<Record<string, unknown>>> {
  let qb = tx.selectFrom('data_access_logs as l').leftJoin('users as u', 'u.id', 'l.user_id').leftJoin('contacts as c', 'c.id', 'l.contact_id')
    .select(['l.id', 'l.at', 'l.action', 'l.user_id', 'l.contact_id', 'l.detail', 'u.full_name as user_name', 'c.full_name as contact_name']);
  if (f.contactId) qb = qb.where('l.contact_id', '=', f.contactId);
  if (f.userId) qb = qb.where('l.user_id', '=', f.userId);
  if (f.action) qb = qb.where('l.action', '=', f.action);
  if (f.from) qb = qb.where('l.at', '>=', new Date(f.from));
  if (f.to) qb = qb.where('l.at', '<', new Date(new Date(f.to).getTime() + 86_400_000));
  return paginate(qb, query, { at: 'l.at' }, { defaultSort: 'at:desc', tiebreak: 'l.id' });
}
