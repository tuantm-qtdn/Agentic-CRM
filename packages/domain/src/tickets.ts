import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { audit } from './audit';
import { addTimeline } from './contacts';
import { requestReply } from './conversations';
import { assertStageFields, checkCustomFilter, customRedactor, customWhere, CustomFilter, resolveCustom, trustedWrite } from './custom-fields';
import { DomainError, invalid, notFound } from './errors';
import { json } from './json';
import { paginate, type ListQuery, type Page } from './list';
import { orderCode } from './orders';
import { refundPayment } from './payments';
import { removeVietnameseTones } from './phone';
import { contactInScope, inScopedContacts, type DataAccess } from './scope';
import { addBusinessMinutes, businessHours, notifyUsers, usersWithRole } from './workflow-engine';

// ===================== M11 Ticket CSKH: khiếu nại, đổi trả, hoàn tiền, bảo hành; SLA; phân loại tự động =====================

export const TICKET_KINDS = ['complaint', 'return', 'exchange', 'refund', 'warranty', 'question', 'other'] as const;
export const TICKET_STATUSES = ['new', 'open', 'pending', 'resolved', 'closed'] as const;
export const OPEN_TICKET = ['new', 'open', 'pending'] as const;
export const TICKET_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export const RESOLUTION_KINDS = ['refund', 'exchange', 'return', 'repair', 'explain', 'compensate', 'other'] as const;
export const TICKET_CHANNELS = ['manual', 'chat', 'phone', 'email', 'sms', 'web', 'marketplace'] as const;
export type TicketKind = (typeof TICKET_KINDS)[number];
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];

export const TICKET_KIND_LABEL: Record<TicketKind, string> = {
  complaint: 'Khiếu nại', return: 'Trả hàng', exchange: 'Đổi hàng', refund: 'Hoàn tiền', warranty: 'Bảo hành', question: 'Hỏi đáp', other: 'Khác',
};

// ---------- Cài đặt SLA ----------

const Sla = z.object({
  firstResponse: z.number().int().min(5, 'Tối thiểu 5 phút').max(10_080),
  resolve: z.number().int().min(15, 'Tối thiểu 15 phút').max(43_200),
}).refine((s) => s.resolve >= s.firstResponse, 'Hạn xử lý xong phải sau hạn phản hồi đầu');
/** Phút làm việc (theo giờ mở cửa của cửa hàng). */
export const DEFAULT_TICKET_SLA: Record<TicketPriority, { firstResponse: number; resolve: number }> = {
  urgent: { firstResponse: 30, resolve: 240 },
  high: { firstResponse: 60, resolve: 480 },
  normal: { firstResponse: 240, resolve: 1_440 },
  low: { firstResponse: 480, resolve: 2_880 },
};
export const TicketSettings = z.object({
  sla: z.object({ urgent: Sla, high: Sla, normal: Sla, low: Sla }).default(DEFAULT_TICKET_SLA),
  /** Bật thì ticket chưa chỉ định người xử lý được giao cho người phụ trách hội thoại hoặc khách */
  autoAssign: z.boolean().default(true),
  /** Bật thì phân loại theo từ khóa khi người tạo không chọn loại, ưu tiên */
  autoClassify: z.boolean().default(true),
});
export type TicketSettings = z.infer<typeof TicketSettings>;

export async function getTicketSettings(tx: Tx): Promise<TicketSettings> {
  const t = await tx.selectFrom('tenants').select('ticket_settings').executeTakeFirst();
  const r = TicketSettings.safeParse(t?.ticket_settings ?? {});
  return r.success ? r.data : TicketSettings.parse({});
}

export async function updateTicketSettings(tx: Tx, tenantId: string, raw: unknown, actor: Actor) {
  const before = await getTicketSettings(tx);
  const next = TicketSettings.parse(raw);
  await tx.updateTable('tenants').set({ ticket_settings: json(next) }).where('id', '=', tenantId).execute();
  await audit(tx, tenantId, actor, 'ticket.settings', 'tenants', tenantId, before, next);
  return next;
}

// ---------- Phân loại tự động theo từ khóa ----------

export interface Triage { by: 'rules' | 'ai'; kind: TicketKind; priority: TicketPriority; category: string | null; reasons: string[]; summary?: string; suggestedReply?: string }

/** Từ khóa không dấu, chữ thường. Thứ tự quan trọng: luật đầu tiên khớp quyết định loại. */
const KIND_RULES: [TicketKind, RegExp, string][] = [
  ['refund', /\b(hoan tien|tra lai tien|hoan lai tien|refund|lay lai tien)\b/, 'nhắc đến hoàn tiền'],
  ['exchange', /\b(doi hang|doi size|doi mau|doi sang|doi cai khac|doi san pham|doi lai)\b/, 'muốn đổi hàng'],
  ['return', /\b(tra hang|tra lai hang|gui tra|khong muon nhan|hoan hang|tra lai san pham)\b/, 'muốn trả hàng'],
  ['warranty', /\b(bao hanh|sua chua|sua giup|khong len nguon|bi liet)\b/, 'cần bảo hành'],
  ['complaint', /\b(hong|loi|vo|be|rach|moc|het han|giao cham|giao nham|sai hang|thieu hang|thai do|kem chat luong|khong giong hinh|tre hen|lua dao|that vong|buc minh|phan nan|khieu nai)\b/, 'phàn nàn về sản phẩm hoặc dịch vụ'],
  ['question', /(\?|\b(cho hoi|hoi chut|lam sao|the nao|bao gio|khi nao|o dau|co khong|duoc khong)\b)/, 'đặt câu hỏi'],
];
const URGENT = /\b(gap|khan cap|ngay lap tuc|lua dao|bao cong an|kien|toa an|boc phot|len mang|di ung|ngo doc|nhap vien|chay no|bi thuong)\b/;
const HIGH = /\b(buc minh|that vong|qua te|te hai|lan thu|nhieu lan|khong ai tra loi|khong ai nghe|mat tien|ca tuan|da lau|cham qua)\b/;
const CATEGORY_RULES: [string, RegExp][] = [
  ['Chất lượng sản phẩm', /\b(hong|loi|vo|be|rach|moc|het han|kem chat luong|khong giong hinh|bi liet|khong len nguon)\b/],
  ['Giao hàng', /\b(giao|ship|van chuyen|shipper|chua nhan|tre hen|giao nham|that lac)\b/],
  ['Thái độ phục vụ', /\b(thai do|nhan vien|khong ai tra loi|khong ai nghe|hon|tho lo)\b/],
  ['Thanh toán', /\b(thanh toan|chuyen khoan|tru tien|hoan tien|tien thua|hoa don)\b/],
  ['Sai, thiếu hàng', /\b(sai hang|thieu hang|giao thieu|khong du|nham mau|nham size)\b/],
];

/** Phân loại theo từ khóa tiếng Việt (có dấu hoặc không). Nhân viên luôn sửa lại được. */
export function classifyTicket(text: string): Triage {
  const t = removeVietnameseTones(text).toLowerCase().replace(/[^a-z0-9?\s]/g, ' ').replace(/\s+/g, ' ');
  const reasons: string[] = [];
  let kind: TicketKind = 'other';
  for (const [k, re, why] of KIND_RULES) if (re.test(t)) { kind = k; reasons.push(`Khách ${why}`); break; }
  let priority: TicketPriority = kind === 'question' || kind === 'other' ? 'low' : 'normal';
  const u = t.match(URGENT);
  const h = t.match(HIGH);
  if (u) { priority = 'urgent'; reasons.push(`Có dấu hiệu khẩn ("${u[0]}")`); }
  else if (h) { priority = 'high'; reasons.push(`Khách đang bực ("${h[0]}")`); }
  const category = CATEGORY_RULES.find(([, re]) => re.test(t))?.[0] ?? null;
  return { by: 'rules', kind, priority, category, reasons };
}

// ---------- Tạo, xem ----------

const strOpt = (max: number) => z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(max).nullish());
export const TicketInput = z.object({
  subject: z.string().trim().min(3, 'Nhập tiêu đề (ít nhất 3 ký tự)').max(200),
  description: strOpt(5000),
  contactId: z.string().uuid('Chọn khách hàng'),
  orderId: z.string().uuid().nullish(),
  conversationId: z.string().uuid().nullish(),
  kind: z.enum(TICKET_KINDS).optional(),
  priority: z.enum(TICKET_PRIORITIES).optional(),
  category: strOpt(80),
  assigneeId: z.string().uuid().nullish(),
  channel: z.enum(TICKET_CHANNELS).default('manual'),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  custom: z.record(z.string(), z.unknown()).optional(),
});
export type TicketInput = z.input<typeof TicketInput>;

const INACTIVE_USER = ['locked', 'left', 'expired'];
const actorUser = (a: Actor) => (a.type === 'user' ? a.id : null);
const isOpen = (s: string) => (OPEN_TICKET as readonly string[]).includes(s);

async function activeUser(tx: Tx, id: string) {
  const u = await tx.selectFrom('users').select(['id', 'status']).where('id', '=', id).executeTakeFirst();
  if (!u || INACTIVE_USER.includes(u.status)) throw invalid('Người xử lý không còn hoạt động');
  return u.id;
}

async function slaDues(tx: Tx, from: Date, priority: TicketPriority) {
  const s = (await getTicketSettings(tx)).sla[priority];
  const hours = await businessHours(tx);
  return { first_response_due: addBusinessMinutes(from, s.firstResponse, hours), resolve_due: addBusinessMinutes(from, s.resolve, hours) };
}

function ticketEvent(tx: Tx, tenantId: string, ticketId: string, kind: string, body: string | null, actor: Actor, data: Record<string, unknown> = {}) {
  return tx.insertInto('ticket_events').values({ tenant_id: tenantId, id: newId(), ticket_id: ticketId, kind, body, data: json(data), actor_type: actor.type, actor_id: actor.id }).execute();
}
function emit(tx: Tx, type: string, tenantId: string, actor: Actor, data: Record<string, unknown>) {
  return enqueue(tx, type, createEvent({ type, tenantId, actor, data }));
}

/** Tạo ticket (tay, từ hội thoại, từ đơn, agent). Loại và ưu tiên trống thì phân loại theo từ khóa; hạn SLA theo giờ làm việc. */
export async function createTicket(tx: Tx, tenantId: string, raw: unknown, actor: Actor, opts: { access?: DataAccess; now?: Date } = {}) {
  const b = TicketInput.parse(raw);
  const now = opts.now ?? new Date();
  const contact = await tx.selectFrom('contacts').select(['id', 'full_name', 'owner_id']).where('id', '=', b.contactId).where('deleted_at', 'is', null).executeTakeFirst();
  if (!contact || !(await contactInScope(tx, contact.id, opts.access))) throw notFound('khách hàng');
  if (b.orderId) {
    const o = await tx.selectFrom('orders').select('contact_id').where('id', '=', b.orderId).executeTakeFirst();
    if (!o) throw notFound('đơn hàng');
    if (o.contact_id !== contact.id) throw invalid('Đơn hàng không thuộc khách này');
  }
  let convAssignee: string | null = null;
  if (b.conversationId) {
    const c = await tx.selectFrom('conversations').select(['contact_id', 'assignee_id']).where('id', '=', b.conversationId).executeTakeFirst();
    if (!c) throw notFound('hội thoại');
    if (c.contact_id !== contact.id) throw invalid('Hội thoại không thuộc khách này');
    convAssignee = c.assignee_id ?? null;
  }
  const settings = await getTicketSettings(tx);
  const triage = settings.autoClassify ? classifyTicket(`${b.subject}\n${b.description ?? ''}`) : null;
  const kind = b.kind ?? triage?.kind ?? 'other';
  const priority = b.priority ?? triage?.priority ?? 'normal';
  let assigneeId = b.assigneeId ?? null;
  if (!assigneeId && settings.autoAssign) assigneeId = convAssignee ?? contact.owner_id ?? actorUser(actor);
  if (assigneeId) {
    // Người phụ trách cũ đã nghỉ: để trống cho quản lý giao (người được chọn tay thì báo lỗi)
    try { assigneeId = await activeUser(tx, assigneeId); } catch (e) { if (b.assigneeId) throw e; assigneeId = null; }
  }
  const custom = await resolveCustom(tx, 'ticket', b.custom, {}, { creating: true, checkRequired: !!opts.access && actor.type === 'user', access: opts.access, trusted: trustedWrite(actor, opts.access) });
  const id = newId();
  const code = orderCode(now, 'TK');
  await tx.insertInto('tickets').values({
    tenant_id: tenantId, id, code, subject: b.subject, description: b.description ?? null, kind, priority, category: b.category ?? triage?.category ?? null,
    status: 'new', channel: b.channel, contact_id: contact.id, order_id: b.orderId ?? null, conversation_id: b.conversationId ?? null, assignee_id: assigneeId,
    ...(await slaDues(tx, now, priority)), triage: triage ? json(triage) : null, tags: b.tags, custom: json(custom),
    created_by_type: actor.type, created_by: actorUser(actor), created_at: now, updated_at: now,
  }).execute();
  await ticketEvent(tx, tenantId, id, 'status', 'Tạo ticket', actor, { to: 'new', triage: triage && !b.kind ? triage.reasons : undefined });
  await addTimeline(tx, tenantId, contact.id, 'ticket.created', `Ticket ${code} (${TICKET_KIND_LABEL[kind]}): ${b.subject}`.slice(0, 500), actor, id);
  if (assigneeId && assigneeId !== actorUser(actor)) {
    await notifyUsers(tx, tenantId, [assigneeId], { title: `Ticket mới ${code}: ${b.subject}`, body: `${TICKET_KIND_LABEL[kind]} của ${contact.full_name}`, link: `/tickets?open=${id}` });
  }
  await emit(tx, Topics.TicketCreated, tenantId, actor, { ticketId: id, code, contactId: contact.id, orderId: b.orderId ?? null, kind, priority, assigneeId });
  return getTicket(tx, id, opts.access);
}

const ticketSelect = (tx: Tx) => tx.selectFrom('tickets')
    .innerJoin('contacts', 'contacts.id', 'tickets.contact_id')
    .leftJoin('users as a', 'a.id', 'tickets.assignee_id')
    .leftJoin('orders', 'orders.id', 'tickets.order_id')
    .selectAll('tickets')
    .select(['contacts.full_name as contact_name', 'contacts.phone as contact_phone', 'a.full_name as assignee_name', 'orders.code as order_code']);
const ticketRow = async (tx: Tx, id: string) => ticketSelect(tx).where('tickets.id', '=', id).executeTakeFirst();
export type TicketRow = NonNullable<Awaited<ReturnType<typeof ticketRow>>>;

/** Phạm vi: ticket của khách trong phạm vi người xem, hoặc ticket giao cho chính họ. */
const ticketScope = (access: DataAccess | undefined) => (eb: any) =>
  !access || access.scope === 'all' ? eb.lit(true) : eb.or([eb('tickets.assignee_id', '=', access.userId), inScopedContacts(access, 'tickets.contact_id')(eb)]);

export async function getTicket(tx: Tx, id: string, access?: DataAccess) {
  const t = await ticketSelect(tx).where('tickets.id', '=', id).where(ticketScope(access)).executeTakeFirst();
  if (!t) throw notFound('ticket');
  const events = await tx.selectFrom('ticket_events as e').leftJoin('users as u', (j) => j.on(sql`u.id::text`, '=', sql.ref('e.actor_id')).on('e.actor_type', '=', 'user'))
    .select(['e.id', 'e.kind', 'e.body', 'e.data', 'e.actor_type', 'e.actor_id', 'e.created_at', 'u.full_name as actor_name'])
    .where('e.ticket_id', '=', id).orderBy('e.created_at').execute();
  const order = t.order_id
    ? await tx.selectFrom('orders').select(['id', 'code', 'status', 'total_vnd', 'paid_vnd', 'created_at']).where('id', '=', t.order_id).executeTakeFirst() ?? null
    : null;
  return { ...(await customRedactor(tx, 'ticket', access))(t), events, order, slaState: slaState(t) };
}

/** Trạng thái SLA để hiển thị: met, breached, at_risk (còn dưới 25% thời gian), ok, none. */
export function slaState(t: Pick<TicketRow, 'status' | 'first_response_due' | 'resolve_due' | 'first_responded_at' | 'resolved_at' | 'created_at' | 'sla_breached'>, now = new Date()) {
  const due = (d: Date | null | undefined) => (d ? new Date(d) : null);
  const late = (at: Date | null, d: Date | null) => !!(at && d && at > d);
  const fr = due(t.first_response_due), rs = due(t.resolve_due);
  const responded = due(t.first_responded_at), resolved = due(t.resolved_at);
  const firstResponse = responded ? (late(responded, fr) ? 'breached' : 'met') : fr && now > fr ? 'breached' : 'pending';
  const resolve = resolved ? (late(resolved, rs) ? 'breached' : 'met') : rs && now > rs ? 'breached' : 'pending';
  let overall: 'met' | 'breached' | 'at_risk' | 'ok' = 'ok';
  if (firstResponse === 'breached' || resolve === 'breached') overall = 'breached';
  else if (!isOpen(t.status)) overall = 'met';
  else {
    const next = !responded ? fr : rs;
    const start = new Date(t.created_at).getTime();
    if (next && next.getTime() - now.getTime() < (next.getTime() - start) * 0.25) overall = 'at_risk';
  }
  return { firstResponse, resolve, overall, nextDue: !responded ? fr : !resolved ? rs : null };
}

export const TicketFilter = z.object({
  status: z.enum([...TICKET_STATUSES, 'active', 'all']).default('active'),
  kind: z.enum(TICKET_KINDS).optional(),
  priority: z.enum(TICKET_PRIORITIES).optional(),
  assignee: z.union([z.literal('me'), z.literal('none'), z.string().uuid()]).optional(),
  contactId: z.string().uuid().optional(),
  orderId: z.string().uuid().optional(),
  sla: z.enum(['breached', 'at_risk']).optional(),
  /** Lọc theo trường tùy chỉnh (JSON) */
  cf: CustomFilter,
});
export type TicketFilter = z.infer<typeof TicketFilter>;

export async function listTickets(tx: Tx, q: ListQuery, f: TicketFilter, access: DataAccess | undefined, userId?: string, now = new Date()): Promise<Page<TicketRow & { slaState: ReturnType<typeof slaState> }>> {
  let qb = ticketSelect(tx).where(ticketScope(access));
  if (f.status === 'active') qb = qb.where('tickets.status', 'in', [...OPEN_TICKET]);
  else if (f.status !== 'all') qb = qb.where('tickets.status', '=', f.status);
  if (f.kind) qb = qb.where('tickets.kind', '=', f.kind);
  if (f.priority) qb = qb.where('tickets.priority', '=', f.priority);
  if (f.assignee === 'me' && userId) qb = qb.where('tickets.assignee_id', '=', userId);
  else if (f.assignee === 'none') qb = qb.where('tickets.assignee_id', 'is', null);
  else if (f.assignee && f.assignee !== 'me') qb = qb.where('tickets.assignee_id', '=', f.assignee);
  if (f.contactId) qb = qb.where('tickets.contact_id', '=', f.contactId);
  if (f.orderId) qb = qb.where('tickets.order_id', '=', f.orderId);
  if (f.sla === 'breached') {
    qb = qb.where((eb) => eb.or([
      eb('tickets.sla_breached', '!=', sql<string[]>`'{}'`),
      eb.and([eb('tickets.status', 'in', [...OPEN_TICKET]), eb.or([
        eb.and([eb('tickets.first_responded_at', 'is', null), eb('tickets.first_response_due', '<', now)]),
        eb('tickets.resolve_due', '<', now),
      ])]),
    ]));
  } else if (f.sla === 'at_risk') {
    // Còn dưới 25% thời gian tới hạn kế tiếp, chưa trễ
    const next = sql`case when tickets.first_responded_at is null then tickets.first_response_due else tickets.resolve_due end`;
    qb = qb.where('tickets.status', 'in', [...OPEN_TICKET])
      .where(sql<boolean>`${next} > ${now} and ${next} - ${now}::timestamptz < (${next} - tickets.created_at) * 0.25`);
  }
  if (q.q) {
    const like = `%${q.q.replace(/[%_\\]/g, '\\$&')}%`;
    qb = qb.where((eb) => eb.or([eb('tickets.code', 'ilike', like), eb('tickets.subject', 'ilike', like), eb('contacts.full_name', 'ilike', like)]));
  }
  if (f.cf) qb = qb.where(customWhere('tickets', await checkCustomFilter(tx, 'ticket', f.cf, access)));
  const redact = await customRedactor(tx, 'ticket', access);
  const page = await paginate<TicketRow>(qb, q, {
    created_at: 'tickets.created_at', updated_at: 'tickets.updated_at', priority: 'tickets.priority', resolve_due: 'tickets.resolve_due', code: 'tickets.code',
  }, { defaultSort: 'created_at:desc', tiebreak: 'tickets.id' });
  return { ...page, items: page.items.map((t) => ({ ...redact(t), slaState: slaState(t, now) })) };
}

export async function contactTickets(tx: Tx, contactId: string) {
  return tx.selectFrom('tickets').select(['id', 'code', 'subject', 'kind', 'priority', 'status', 'created_at', 'resolved_at'])
    .where('contact_id', '=', contactId).orderBy('created_at', 'desc').limit(50).execute();
}

// ---------- Sửa, trao đổi, đổi trạng thái ----------

export const UpdateTicketInput = z.object({
  subject: z.string().trim().min(3).max(200).optional(),
  description: strOpt(5000),
  kind: z.enum(TICKET_KINDS).optional(),
  priority: z.enum(TICKET_PRIORITIES).optional(),
  category: strOpt(80),
  assigneeId: z.string().uuid().nullish(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  custom: z.record(z.string(), z.unknown()).optional(),
});

async function lockTicket(tx: Tx, id: string, access?: DataAccess) {
  const t = await tx.selectFrom('tickets').selectAll().where('id', '=', id).where(ticketScope(access)).forUpdate().executeTakeFirst();
  if (!t) throw notFound('ticket');
  return t;
}

export async function updateTicket(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { access?: DataAccess; now?: Date } = {}) {
  const b = UpdateTicketInput.parse(raw);
  const now = opts.now ?? new Date();
  const t = await lockTicket(tx, id, opts.access);
  if (t.status === 'closed') throw invalid('Ticket đã đóng. Mở lại trước khi sửa');
  const set: Record<string, unknown> = { updated_at: now };
  const changes: string[] = [];
  if (b.subject !== undefined && b.subject !== t.subject) { set.subject = b.subject; changes.push('tiêu đề'); }
  if (b.description !== undefined && (b.description ?? null) !== t.description) { set.description = b.description ?? null; changes.push('mô tả'); }
  if (b.kind && b.kind !== t.kind) { set.kind = b.kind; changes.push(`loại: ${TICKET_KIND_LABEL[b.kind]}`); }
  if (b.category !== undefined && (b.category ?? null) !== t.category) { set.category = b.category ?? null; changes.push(`nhóm lỗi: ${b.category ?? 'trống'}`); }
  if (b.tags) set.tags = b.tags;
  if (b.custom !== undefined) {
    const custom = await resolveCustom(tx, 'ticket', b.custom, (t.custom ?? {}) as Record<string, unknown>, { access: opts.access, recordId: id, trusted: trustedWrite(actor, opts.access) });
    await assertStageFields(tx, 'ticket', custom, t.status);
    if (JSON.stringify(custom) !== JSON.stringify(t.custom ?? {})) { set.custom = json(custom); changes.push('trường tùy chỉnh'); }
  }
  if (b.priority && b.priority !== t.priority) {
    set.priority = b.priority;
    changes.push(`ưu tiên: ${b.priority}`);
    // Đổi ưu tiên: tính lại hạn từ lúc tạo cho phần chưa xong
    const d = await slaDues(tx, new Date(t.created_at), b.priority);
    if (!t.first_responded_at) set.first_response_due = d.first_response_due;
    if (!t.resolved_at) set.resolve_due = d.resolve_due;
  }
  const reassigned = b.assigneeId !== undefined && (b.assigneeId ?? null) !== t.assignee_id;
  if (reassigned) set.assignee_id = b.assigneeId ? await activeUser(tx, b.assigneeId) : null;
  await tx.updateTable('tickets').set(set).where('id', '=', id).execute();
  if (changes.length) {
    await ticketEvent(tx, tenantId, id, 'update', `Sửa ${changes.join(', ')}`, actor);
    if (b.priority && b.priority !== t.priority) await emit(tx, Topics.TicketUpdated, tenantId, actor, { ticketId: id, change: 'priority', priority: b.priority });
  }
  if (reassigned) {
    const name = b.assigneeId ? (await tx.selectFrom('users').select('full_name').where('id', '=', b.assigneeId).executeTakeFirst())?.full_name : null;
    await ticketEvent(tx, tenantId, id, 'assign', name ? `Giao cho ${name}` : 'Bỏ người xử lý', actor, { from: t.assignee_id, to: b.assigneeId ?? null });
    if (b.assigneeId && b.assigneeId !== actorUser(actor)) {
      await notifyUsers(tx, tenantId, [b.assigneeId], { title: `Ticket ${t.code} được giao cho bạn`, body: t.subject, link: `/tickets?open=${id}` });
    }
    await emit(tx, Topics.TicketUpdated, tenantId, actor, { ticketId: id, change: 'assigned', assigneeId: b.assigneeId ?? null });
  }
  return getTicket(tx, id, opts.access);
}

export const TicketCommentInput = z.object({
  body: z.string().trim().min(1, 'Nhập nội dung').max(4000),
  /** true: ghi chú nội bộ; false: trả lời khách (qua hội thoại gắn với ticket nếu có, không thì ghi nhận đã liên hệ) */
  internal: z.boolean().default(true),
});

/** Ghi chú nội bộ hoặc trả lời khách. Lần trả lời khách đầu tiên tính là phản hồi đầu (SLA). */
export async function addTicketComment(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { access?: DataAccess; now?: Date } = {}) {
  const b = TicketCommentInput.parse(raw);
  const now = opts.now ?? new Date();
  const t = await lockTicket(tx, id, opts.access);
  if (t.status === 'closed') throw invalid('Ticket đã đóng. Mở lại trước khi trao đổi');
  let messageId: string | null = null;
  if (!b.internal && t.conversation_id) messageId = (await requestReply(tx, tenantId, t.conversation_id, b.body, actor)).messageId;
  await ticketEvent(tx, tenantId, id, b.internal ? 'note' : 'reply', b.body, actor, { messageId, via: !b.internal ? (t.conversation_id ? 'conversation' : 'manual') : undefined });
  const set: Record<string, unknown> = { updated_at: now };
  if (!b.internal && !t.first_responded_at) set.first_responded_at = now;
  if (!b.internal && t.status === 'new') set.status = 'open';
  await tx.updateTable('tickets').set(set).where('id', '=', id).execute();
  if (!b.internal) await addTimeline(tx, tenantId, t.contact_id, 'ticket.replied', `Ticket ${t.code}: ${b.body}`.slice(0, 500), actor, id);
  return getTicket(tx, id, opts.access);
}

export const TicketStatusInput = z.object({
  status: z.enum(TICKET_STATUSES),
  resolution: strOpt(2000),
  resolutionKind: z.enum(RESOLUTION_KINDS).optional(),
  /** Hoàn tiền kèm khi xử lý xong (cần quyền hoàn tiền); số tiền kiểm theo số đã thu của đơn trong DB */
  refund: z.object({ amountVnd: z.number().int().positive('Số tiền phải lớn hơn 0'), method: z.enum(['cash', 'transfer', 'card', 'other']) }).optional(),
  note: strOpt(1000),
}).superRefine((v, ctx) => {
  if (v.status === 'resolved' && !v.resolution) ctx.addIssue({ code: 'custom', path: ['resolution'], message: 'Ghi cách xử lý trước khi đóng việc' });
  if (v.status === 'resolved' && !v.resolutionKind) ctx.addIssue({ code: 'custom', path: ['resolutionKind'], message: 'Chọn hướng xử lý' });
  if (v.refund && (v.status !== 'resolved' || v.resolutionKind !== 'refund')) ctx.addIssue({ code: 'custom', path: ['refund'], message: 'Chỉ hoàn tiền khi xử lý xong theo hướng hoàn tiền' });
});

const ALLOWED: Record<string, readonly string[]> = {
  new: ['open', 'pending', 'resolved', 'closed'], open: ['pending', 'resolved', 'closed'], pending: ['open', 'resolved', 'closed'],
  resolved: ['open', 'closed'], closed: ['open'],
};
const STATUS_LABEL: Record<string, string> = { new: 'Mới', open: 'Đang xử lý', pending: 'Chờ khách', resolved: 'Đã xử lý', closed: 'Đã đóng' };

export const TicketRefundInput = z.object({
  amountVnd: z.number().int().positive('Số tiền phải lớn hơn 0'),
  method: z.enum(['cash', 'transfer', 'card', 'other']),
  note: z.string().trim().max(500).optional(),
});

/**
 * R5: hoàn tiền ngay trên ticket (kế toán, chủ: quyền payment:refund; không cần quyền sửa ticket).
 * Số tiền kiểm theo số đã thu của đơn trong DB. Cộng dồn vào refund_vnd của ticket để báo cáo tính đúng.
 */
export async function refundTicket(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { access?: DataAccess } = {}) {
  const b = TicketRefundInput.parse(raw);
  const t = await lockTicket(tx, id, opts.access);
  if (!t.order_id) throw invalid('Ticket chưa gắn đơn hàng, không hoàn tiền được');
  if (t.status === 'closed') throw invalid('Ticket đã đóng, mở lại trước khi hoàn tiền');
  await refundPayment(tx, tenantId, t.order_id, { amountVnd: b.amountVnd, method: b.method, note: `Ticket ${t.code}${b.note ? `: ${b.note}` : ''}`.slice(0, 1000) }, actor);
  const total = Number(t.refund_vnd ?? 0) + b.amountVnd;
  await tx.updateTable('tickets').set({ refund_vnd: total, updated_at: new Date() }).where('id', '=', id).execute();
  await ticketEvent(tx, tenantId, id, 'note', `Đã hoàn ${b.amountVnd.toLocaleString('vi-VN')}đ cho khách${b.note ? `: ${b.note}` : ''}`, actor, { refundVnd: b.amountVnd });
  await emit(tx, Topics.TicketUpdated, tenantId, actor, { ticketId: id, change: 'refund', contactId: t.contact_id, refundVnd: b.amountVnd });
  return getTicket(tx, id, opts.access);
}

export async function changeTicketStatus(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, opts: { access?: DataAccess; canRefund?: boolean; now?: Date } = {}) {
  const b = TicketStatusInput.parse(raw);
  const now = opts.now ?? new Date();
  const t = await lockTicket(tx, id, opts.access);
  if (t.status === b.status) return getTicket(tx, id, opts.access);
  if (!ALLOWED[t.status]?.includes(b.status)) throw invalid(`Không chuyển được từ "${STATUS_LABEL[t.status]}" sang "${STATUS_LABEL[b.status]}"`);
  if (b.status === 'closed' && isOpen(t.status)) throw invalid('Đánh dấu đã xử lý trước khi đóng ticket');
  if (actor.type !== 'system') await assertStageFields(tx, 'ticket', t.custom, b.status);
  const set: Record<string, unknown> = { status: b.status, updated_at: now };
  let refunded: number | null = null;
  if (b.status === 'resolved') {
    if (b.refund) {
      if (!opts.canRefund) throw new DomainError('forbidden', 'Anh/chị không có quyền hoàn tiền. Kế toán hoặc chủ cửa hàng bấm "Hoàn tiền" ngay trên ticket này, sau đó anh/chị đánh dấu đã xử lý');
      if (!t.order_id) throw invalid('Ticket chưa gắn đơn hàng, không hoàn tiền được');
      // Số tiền kiểm theo số đã thu của đơn trong DB (refundPayment chặn hoàn quá)
      await refundPayment(tx, tenantId, t.order_id, { amountVnd: b.refund.amountVnd, method: b.refund.method, note: `Ticket ${t.code}: ${b.resolution}`.slice(0, 1000) }, actor);
      refunded = b.refund.amountVnd;
    }
    Object.assign(set, { resolved_at: now, resolution: b.resolution, resolution_kind: b.resolutionKind, refund_vnd: refunded ?? t.refund_vnd ?? null });
    if (!t.first_responded_at) set.first_responded_at = now;
  }
  if (b.status === 'closed') set.closed_at = now;
  if (b.status === 'open' && !isOpen(t.status)) Object.assign(set, { resolved_at: null, closed_at: null });
  await tx.updateTable('tickets').set(set).where('id', '=', id).execute();
  const body = [b.status === 'resolved' ? `Đã xử lý: ${b.resolution}` : `${STATUS_LABEL[t.status]} → ${STATUS_LABEL[b.status]}`, refunded ? `Hoàn ${refunded.toLocaleString('vi-VN')}đ` : null, b.note]
    .filter(Boolean).join('. ');
  await ticketEvent(tx, tenantId, id, 'status', body, actor, { from: t.status, to: b.status, resolutionKind: b.resolutionKind, refundVnd: refunded });
  if (b.status === 'resolved') await addTimeline(tx, tenantId, t.contact_id, 'ticket.resolved', `Ticket ${t.code} đã xử lý: ${b.resolution}`.slice(0, 500), actor, id);
  if (b.status === 'open' && !isOpen(t.status)) await addTimeline(tx, tenantId, t.contact_id, 'ticket.reopened', `Mở lại ticket ${t.code}`, actor, id);
  await emit(tx, Topics.TicketUpdated, tenantId, actor, { ticketId: id, change: 'status', from: t.status, to: b.status, contactId: t.contact_id, refundVnd: refunded });
  return getTicket(tx, id, opts.access);
}

/** Lưu gợi ý phân loại của AI vào ticket (không tự đổi loại, ưu tiên: nhân viên bấm áp dụng). */
export async function saveTicketTriage(tx: Tx, tenantId: string, id: string, triage: Triage, actor: Actor) {
  await tx.updateTable('tickets').set({ triage: json(triage), updated_at: new Date() }).where('id', '=', id).execute();
  await ticketEvent(tx, tenantId, id, 'update', `AI gợi ý: ${TICKET_KIND_LABEL[triage.kind]}, ưu tiên ${triage.priority}${triage.category ? `, ${triage.category}` : ''}`, actor, { triage });
}

// ---------- Quét SLA ----------

/** Đánh dấu ticket trễ hạn phản hồi đầu hoặc xử lý xong, báo người xử lý và quản lý (mỗi mốc một lần). */
export async function sweepTicketSla(tx: Tx, tenantId: string, now = new Date()) {
  const rows = await tx.selectFrom('tickets').select(['id', 'code', 'subject', 'assignee_id', 'first_response_due', 'resolve_due', 'first_responded_at', 'sla_breached', 'contact_id'])
    .where('status', 'in', [...OPEN_TICKET])
    .where((eb) => eb.or([
      eb.and([eb('first_responded_at', 'is', null), eb('first_response_due', '<', now), sql<boolean>`not ('first_response' = any(sla_breached))`]),
      eb.and([eb('resolve_due', '<', now), sql<boolean>`not ('resolve' = any(sla_breached))`]),
    ]))
    .limit(500).forUpdate().skipLocked().execute();
  if (!rows.length) return { breached: 0 };
  const managers = [...(await usersWithRole(tx, 'manager')), ...(await usersWithRole(tx, 'owner'))];
  const system: Actor = { type: 'system', id: 'ticket-sla' };
  let n = 0;
  for (const t of rows) {
    const hit: ('first_response' | 'resolve')[] = [];
    if (!t.first_responded_at && t.first_response_due && new Date(t.first_response_due) < now && !t.sla_breached.includes('first_response')) hit.push('first_response');
    if (t.resolve_due && new Date(t.resolve_due) < now && !t.sla_breached.includes('resolve')) hit.push('resolve');
    if (!hit.length) continue;
    await tx.updateTable('tickets').set({ sla_breached: [...t.sla_breached, ...hit] }).where('id', '=', t.id).execute();
    for (const sla of hit) {
      const what = sla === 'first_response' ? 'chưa phản hồi khách' : 'chưa xử lý xong';
      await ticketEvent(tx, tenantId, t.id, 'sla', `Trễ hạn SLA: ${what}`, system, { sla });
      await notifyUsers(tx, tenantId, [...(t.assignee_id ? [t.assignee_id] : []), ...managers], { title: `Ticket ${t.code} trễ hạn: ${what}`, body: t.subject, link: `/tickets?open=${t.id}` });
      await emit(tx, Topics.TicketSlaBreached, tenantId, system, { ticketId: t.id, code: t.code, sla, contactId: t.contact_id, assigneeId: t.assignee_id });
      n++;
    }
  }
  return { breached: n };
}

// ---------- Báo cáo ----------

export const TicketReportQuery = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) });

/** Báo cáo CSKH: số ticket, tỷ lệ đạt SLA, thời gian phản hồi và xử lý trung bình, theo loại, nhóm lỗi, người xử lý. */
export async function ticketReport(tx: Tx, raw: unknown = {}, now = new Date()) {
  const { days } = TicketReportQuery.parse(raw ?? {});
  const since = new Date(now.getTime() - days * 86_400_000);
  const base = () => tx.selectFrom('tickets').where('created_at', '>=', since);
  const totals = await base().select([
    sql<string>`count(*)`.as('created'),
    sql<string>`count(*) filter (where status in ('resolved', 'closed'))`.as('resolved'),
    sql<string>`count(*) filter (where status in ('new', 'open', 'pending'))`.as('open'),
    sql<string>`count(*) filter (where first_responded_at is not null and first_responded_at <= first_response_due)`.as('fr_met'),
    sql<string>`count(*) filter (where first_responded_at is not null or first_response_due < ${now})`.as('fr_due'),
    sql<string>`count(*) filter (where resolved_at is not null and resolved_at <= resolve_due)`.as('rs_met'),
    sql<string>`count(*) filter (where resolved_at is not null or resolve_due < ${now})`.as('rs_due'),
    sql<string | null>`avg(extract(epoch from first_responded_at - created_at) / 60)`.as('avg_fr_min'),
    sql<string | null>`avg(extract(epoch from resolved_at - created_at) / 3600)`.as('avg_rs_hours'),
    // Hoàn tiền ghi trên ticket; nếu ticket hướng hoàn tiền mà tiền hoàn ở trang đơn thì lấy các lần hoàn của đơn từ lúc mở ticket
    sql<string>`coalesce(sum(coalesce(refund_vnd, case when resolution_kind = 'refund' and order_id is not null then (select sum(p.amount_vnd) from payments p
      where p.order_id = tickets.order_id and p.kind = 'refund' and p.status = 'succeeded' and p.created_at >= tickets.created_at) end)), 0)`.as('refund_vnd'),
  ]).executeTakeFirstOrThrow();
  const byKind = await base().select(['kind', sql<string>`count(*)`.as('n')]).groupBy('kind').orderBy(sql`2`, 'desc').execute();
  const byCategory = await base().select([sql<string>`coalesce(category, 'Chưa phân nhóm')`.as('category'), sql<string>`count(*)`.as('n')]).groupBy(sql`1`).orderBy(sql`2`, 'desc').limit(10).execute();
  const byAssignee = await tx.selectFrom('tickets').leftJoin('users', 'users.id', 'tickets.assignee_id').where('tickets.created_at', '>=', since)
    .select([
      'tickets.assignee_id', sql<string>`coalesce(users.full_name, 'Chưa giao')`.as('name'), sql<string>`count(*)`.as('n'),
      sql<string>`count(*) filter (where tickets.status in ('new', 'open', 'pending'))`.as('open'),
      sql<string>`count(*) filter (where tickets.sla_breached != '{}')`.as('breached'),
    ]).groupBy(['tickets.assignee_id', 'users.full_name']).orderBy(sql`3`, 'desc').execute();
  const pct = (a: string, b: string) => (Number(b) ? Math.round((Number(a) / Number(b)) * 1000) / 10 : null);
  const round = (v: string | null, d = 1) => (v === null ? null : Math.round(Number(v) * 10 ** d) / 10 ** d);
  return {
    days, created: Number(totals.created), resolved: Number(totals.resolved), open: Number(totals.open),
    firstResponseSla: pct(totals.fr_met, totals.fr_due), resolveSla: pct(totals.rs_met, totals.rs_due),
    avgFirstResponseMinutes: round(totals.avg_fr_min, 0), avgResolveHours: round(totals.avg_rs_hours), refundVnd: Number(totals.refund_vnd),
    byKind: byKind.map((r) => ({ kind: r.kind, label: TICKET_KIND_LABEL[r.kind as TicketKind] ?? r.kind, n: Number(r.n) })),
    byCategory: byCategory.map((r) => ({ category: r.category, n: Number(r.n) })),
    byAssignee: byAssignee.map((r) => ({ assigneeId: r.assignee_id, name: r.name, n: Number(r.n), open: Number(r.open), breached: Number(r.breached) })),
  };
}

// ---------- AI (A6): ngữ cảnh và đọc kết quả ----------

/** Ngữ cảnh gửi LLM: nội dung ticket, đơn (mã, trạng thái, số tiền từ DB), trao đổi gần đây. Không gửi SĐT, email khách. */
export async function ticketAiContext(tx: Tx, id: string, access?: DataAccess) {
  const t = await getTicket(tx, id, access);
  const lines = [`Ticket ${t.code} (${TICKET_KIND_LABEL[t.kind as TicketKind] ?? t.kind}, ưu tiên ${t.priority})`, `Tiêu đề: ${t.subject}`];
  if (t.description) lines.push(`Khách mô tả: ${t.description}`);
  if (t.order) lines.push(`Đơn ${t.order.code}: trạng thái ${t.order.status}, tổng ${Number(t.order.total_vnd).toLocaleString('vi-VN')}đ, đã thu ${Number(t.order.paid_vnd).toLocaleString('vi-VN')}đ`);
  const talk = t.events.filter((e) => e.kind === 'note' || e.kind === 'reply').slice(-10).map((e) => `${e.kind === 'reply' ? 'Trả lời khách' : 'Ghi chú'}: ${e.body}`);
  if (talk.length) lines.push('Trao đổi:', ...talk);
  return { ticket: t, text: lines.join('\n') };
}

const AiTriage = z.object({
  kind: z.enum(TICKET_KINDS).catch('other'),
  priority: z.enum(TICKET_PRIORITIES).catch('normal'),
  category: z.string().trim().max(80).nullish().catch(null),
  summary: z.string().trim().max(500).optional().catch(undefined),
  suggestedReply: z.string().trim().max(1500).optional().catch(undefined),
  reasons: z.array(z.string().trim().max(200)).max(5).catch([]).default([]),
});

/** Đọc JSON LLM trả về; sai định dạng thì null. */
export function parseAiTriage(text: string): Triage | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const r = AiTriage.safeParse(JSON.parse(m[0]));
    return r.success ? { by: 'ai', ...r.data, category: r.data.category ?? null } : null;
  } catch { return null; }
}
