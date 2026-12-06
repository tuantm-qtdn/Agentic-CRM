import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { addTimeline } from './contacts';
import { assertStageFields, checkCustomFilter, customRedactor, customWhere, CustomFilter, resolveCustom, trustedWrite } from './custom-fields';
import { DomainError, invalid, notFound } from './errors';
import { industryPack } from './industry-packs';
import { json } from './json';
import { paginate, type ListQuery, type Page } from './list';
import { contactInScope, taskScope, type DataAccess } from './scope';
import { addBusinessMinutes, businessHours, notifyUsers } from './workflow-engine';

// ===================== M7 bước 1: lõi công việc (T01 đến T07) =====================

export const TASK_STATUSES = ['open', 'in_progress', 'done', 'cancelled'] as const;
export const ACTIVE_TASK = ['open', 'in_progress'] as const;
export const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export const TASK_SOURCES = ['user', 'workflow', 'agent', 'system'] as const;
export const TASK_REF_TYPES = ['order', 'quote', 'lead', 'deal', 'unit_hold', 'conversation'] as const;
export const RECURRENCE_RULES = ['daily', 'weekly', 'monthly', 'after_done'] as const;
export type TaskSource = (typeof TASK_SOURCES)[number];

const VN = 7 * 3_600_000;
const INACTIVE_USER = ['locked', 'left', 'expired'];

// ---------- Loại việc ----------

const Code = z.string().trim().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Mã chỉ gồm chữ thường không dấu, số, gạch dưới');
const ChecklistTemplate = z.array(z.string().trim().min(1).max(200)).max(30);
export const TaskTypeInput = z.object({
  code: Code.optional(),
  name: z.string().trim().min(1).max(60),
  color: z.string().trim().min(1).max(20).default('blue'),
  isAppointment: z.boolean().default(false),
  defaultMinutes: z.number().int().min(5).max(1440).nullish(),
  outcomes: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  checklist: ChecklistTemplate.default([]),
  remindBefore: z.array(z.number().int().min(0).max(10_080)).max(5).default([]),
  escalateAfterMinutes: z.number().int().min(5).max(20_160).nullish(),
  active: z.boolean().default(true),
});
export type TaskTypeInput = z.infer<typeof TaskTypeInput>;
export const UpdateTaskTypeInput = TaskTypeInput.partial().omit({ code: true }).extend({ position: z.number().int().min(0).max(999).optional() });

/** Loại việc mặc định cho mọi cửa hàng; gói ngành thêm loại riêng (lịch dịch vụ, dẫn xem nhà...). */
export const DEFAULT_TASK_TYPES: (TaskTypeInput & { code: string })[] = [
  { code: 'call', name: 'Gọi điện', color: 'blue', isAppointment: false, outcomes: ['Nghe máy, đã trao đổi', 'Không nghe máy', 'Hẹn gọi lại', 'Sai số'], checklist: [], remindBefore: [], active: true },
  { code: 'message', name: 'Nhắn tin', color: 'cyan', isAppointment: false, outcomes: [], checklist: [], remindBefore: [], active: true },
  { code: 'meeting', name: 'Gặp khách', color: 'purple', isAppointment: true, defaultMinutes: 60, outcomes: ['Đã gặp', 'Khách không đến', 'Dời lịch'], checklist: [], remindBefore: [60], active: true },
  { code: 'send_quote', name: 'Gửi báo giá', color: 'gold', isAppointment: false, outcomes: [], checklist: [], remindBefore: [], active: true },
  { code: 'delivery', name: 'Giao hàng, lắp đặt', color: 'orange', isAppointment: true, defaultMinutes: 120, outcomes: ['Đã giao', 'Giao lỗi, hẹn lại'], checklist: ['Gọi khách trước khi đến', 'Kiểm hàng', 'Khách ký nhận'], remindBefore: [120], active: true },
  { code: 'after_sale', name: 'Chăm sóc sau bán', color: 'green', isAppointment: false, outcomes: ['Khách hài lòng', 'Có góp ý', 'Không liên lạc được'], checklist: [], remindBefore: [], active: true },
  { code: 'other', name: 'Khác', color: 'default', isAppointment: false, outcomes: [], checklist: [], remindBefore: [], active: true },
];

/**
 * Bảo đảm cửa hàng có danh mục loại việc: thêm loại mặc định và loại của gói ngành còn thiếu (theo mã).
 * Không sửa loại đã có (cửa hàng có thể đã chỉnh). Trả số loại đã thêm.
 */
export async function ensureTaskTypes(tx: Tx, tenantId: string): Promise<number> {
  const t = await tx.selectFrom('tenants').select('industry').where('id', '=', tenantId).executeTakeFirst();
  const pack = t ? industryPack(t.industry) : undefined;
  // Lọc theo tenant vì có thể chạy bằng withSystem (đăng ký cửa hàng)
  const have = await tx.selectFrom('task_types').select(['code', 'position']).where('tenant_id', '=', tenantId).execute();
  const codes = new Set(have.map((h) => h.code));
  let pos = Math.max(-1, ...have.map((h) => h.position));
  const fromPack: (TaskTypeInput & { code: string })[] = (pack?.taskTypes ?? []).map((tt) => ({
    code: tt.key, name: tt.name, color: tt.appointment ? 'magenta' : 'geekblue', isAppointment: tt.appointment, defaultMinutes: tt.durationMin ?? null,
    outcomes: tt.outcomes, checklist: [], remindBefore: tt.remindBeforeMin, active: true,
  }));
  // Loại của ngành đứng trước loại chung
  const rows = [...fromPack, ...DEFAULT_TASK_TYPES].filter((d) => {
    if (codes.has(d.code)) return false;
    codes.add(d.code);
    return true;
  }).map((d) => ({
    tenant_id: tenantId, id: newId(), code: d.code, name: d.name, color: d.color, is_appointment: d.isAppointment, default_minutes: d.defaultMinutes ?? null,
    outcomes: json(d.outcomes), checklist: json(d.checklist), remind_before: json(d.remindBefore), escalate_after_minutes: d.escalateAfterMinutes ?? null, position: ++pos,
  }));
  if (rows.length) await tx.insertInto('task_types').values(rows).execute();
  return rows.length;
}

export async function listTaskTypes(tx: Tx, tenantId: string, opts: { includeInactive?: boolean } = {}) {
  if (!(await tx.selectFrom('task_types').select('id').where('tenant_id', '=', tenantId).limit(1).executeTakeFirst())) await ensureTaskTypes(tx, tenantId);
  let q = tx.selectFrom('task_types').selectAll().where('tenant_id', '=', tenantId);
  if (!opts.includeInactive) q = q.where('active', '=', true);
  return q.orderBy('position').orderBy('name').execute();
}

const typeValues = (b: Partial<TaskTypeInput>) => ({
  ...(b.name !== undefined && { name: b.name }),
  ...(b.color !== undefined && { color: b.color }),
  ...(b.isAppointment !== undefined && { is_appointment: b.isAppointment }),
  ...(b.defaultMinutes !== undefined && { default_minutes: b.defaultMinutes ?? null }),
  ...(b.outcomes !== undefined && { outcomes: json(b.outcomes) }),
  ...(b.checklist !== undefined && { checklist: json(b.checklist) }),
  ...(b.remindBefore !== undefined && { remind_before: json(b.remindBefore) }),
  ...(b.escalateAfterMinutes !== undefined && { escalate_after_minutes: b.escalateAfterMinutes ?? null }),
  ...(b.active !== undefined && { active: b.active }),
});

export async function createTaskType(tx: Tx, tenantId: string, raw: unknown) {
  const b = TaskTypeInput.parse(raw);
  const code = b.code ?? `t_${Date.now().toString(36)}`;
  if (await tx.selectFrom('task_types').select('id').where('code', '=', code).executeTakeFirst()) throw new DomainError('conflict', `Mã loại việc "${code}" đã có`);
  const pos = await tx.selectFrom('task_types').select((eb) => eb.fn.max('position').as('m')).executeTakeFirst();
  return tx.insertInto('task_types').values({ tenant_id: tenantId, id: newId(), code, position: Number(pos?.m ?? -1) + 1, ...typeValues(b), name: b.name }).returningAll().executeTakeFirstOrThrow();
}

export async function updateTaskType(tx: Tx, id: string, raw: unknown) {
  const b = UpdateTaskTypeInput.parse(raw);
  const row = await tx.updateTable('task_types').set({ ...typeValues(b), ...(b.position !== undefined && { position: b.position }), updated_at: new Date() })
    .where('id', '=', id).returningAll().executeTakeFirst();
  if (!row) throw notFound('loại việc');
  return row;
}

// ---------- Tạo việc ----------

const ChecklistItem = z.object({ id: z.string().min(1).max(40), text: z.string().trim().min(1).max(200), done: z.boolean().default(false) });
export type ChecklistItem = z.infer<typeof ChecklistItem>;

export const TaskInput = z.object({
  title: z.string().trim().min(1).max(200),
  typeId: z.string().uuid().nullish(),
  description: z.string().trim().max(4000).nullish(),
  priority: z.enum(TASK_PRIORITIES).default('normal'),
  assigneeId: z.string().uuid().nullish(),
  /** Giao cho hàng chờ của nhóm (không ghi người làm): ai trong nhóm nhận trước thì làm */
  teamId: z.string().uuid().nullish(),
  dueAt: z.coerce.date().nullish(),
  /** T03: hạn tính theo phút làm việc của cửa hàng (bỏ qua ngoài giờ) */
  dueInMinutes: z.number().int().min(1).max(100_000).optional(),
  contactId: z.string().uuid().nullish(),
  ref: z.object({ type: z.enum(TASK_REF_TYPES), id: z.string().uuid() }).nullish(),
  checklist: z.array(z.union([z.string().trim().min(1).max(200), ChecklistItem])).max(30).optional(),
  recurrence: z.object({ rule: z.enum(RECURRENCE_RULES), every: z.number().int().min(1).max(365).default(1), endsAt: z.coerce.date().nullish() }).nullish(),
  custom: z.record(z.string(), z.unknown()).optional(),
});
export type TaskInput = z.input<typeof TaskInput>;

export interface CreateTaskOptions {
  source?: TaskSource;
  /** T05: một khóa chỉ có một việc đang mở; trùng thì cập nhật hạn việc cũ thay vì tạo mới */
  dedupKey?: string;
  /** Đánh dấu nội bộ (nhắc công nợ, giữ chỗ...) cho các bộ quét */
  kind?: string;
  recurrenceId?: string;
  access?: DataAccess;
  /** Mặc định người tạo làm việc khi không chỉ định ai (người dùng); hệ thống thì để trống */
  defaultAssignee?: string | null;
  /** Không gửi thông báo cho người được giao (ví dụ dữ liệu mẫu) */
  silent?: boolean;
}

const REF_TABLE = { order: 'orders', quote: 'quotes', lead: 'leads', deal: 'deals', unit_hold: 'unit_holds', conversation: 'conversations' } as const;

async function refContact(tx: Tx, ref: { type: (typeof TASK_REF_TYPES)[number]; id: string }) {
  const row = await (tx.selectFrom(REF_TABLE[ref.type]) as any).select('contact_id').where('id', '=', ref.id).executeTakeFirst() as { contact_id: string | null } | undefined;
  if (!row) throw notFound('đối tượng gắn với việc');
  return row.contact_id;
}

async function activeUser(tx: Tx, id: string) {
  const u = await tx.selectFrom('users').select(['id', 'branch_id', 'team_id', 'status']).where('id', '=', id).executeTakeFirst();
  if (!u || INACTIVE_USER.includes(u.status)) throw invalid('Người được giao không còn hoạt động');
  return u;
}

const toChecklist = (items: (string | { id: string; text: string; done?: boolean })[]): ChecklistItem[] =>
  items.map((i) => (typeof i === 'string' ? { id: randomUUID().slice(0, 8), text: i, done: false } : { id: i.id, text: i.text, done: !!i.done }));

const actorUser = (actor: Actor) => (actor.type === 'user' ? actor.id : null);
const sourceOf = (actor: Actor): TaskSource => (actor.type === 'agent' ? 'agent' : actor.type === 'user' ? 'user' : 'system');

function taskEvent(tx: Tx, type: string, tenantId: string, actor: Actor, data: Record<string, unknown>) {
  return enqueue(tx, type, createEvent({ type, tenantId, actor, data }));
}

/** Tạo việc (T01, T03, T05). Mọi chỗ sinh việc (người, workflow, agent, hệ thống) đi qua đây. */
export async function createTask(tx: Tx, tenantId: string, raw: TaskInput, actor: Actor, opts: CreateTaskOptions = {}) {
  const b = TaskInput.parse(raw);
  let contactId = b.contactId ?? null;
  if (b.ref) contactId = (await refContact(tx, b.ref)) ?? contactId;
  if (contactId && opts.access && !(await contactInScope(tx, contactId, opts.access))) throw notFound('khách hàng');

  const type = b.typeId ? await tx.selectFrom('task_types').selectAll().where('id', '=', b.typeId).executeTakeFirst() : undefined;
  if (b.typeId && !type) throw notFound('loại việc');

  let assigneeId = b.assigneeId ?? null;
  if (!assigneeId && !b.teamId) assigneeId = opts.defaultAssignee !== undefined ? opts.defaultAssignee : actorUser(actor);
  const assignee = assigneeId ? await activeUser(tx, assigneeId) : undefined;
  if (b.teamId && !(await tx.selectFrom('teams').select('id').where('id', '=', b.teamId).executeTakeFirst())) throw notFound('nhóm');

  const dueAt = b.dueAt ?? (b.dueInMinutes ? addBusinessMinutes(new Date(), b.dueInMinutes, await businessHours(tx)) : null);
  const checklist = b.checklist?.length ? toChecklist(b.checklist) : toChecklist((type?.checklist as string[] | undefined) ?? []);

  // T05: chống trùng
  if (opts.dedupKey) {
    const open = await tx.selectFrom('tasks').select(['id']).where('dedup_key', '=', opts.dedupKey).where('status', 'in', [...ACTIVE_TASK]).executeTakeFirst();
    if (open) {
      await tx.updateTable('tasks').set({ title: b.title, ...(dueAt && { due_at: dueAt }), updated_at: new Date() }).where('id', '=', open.id).execute();
      return { ...(await getTaskRow(tx, open.id)), deduped: true as const };
    }
  }

  let branchId: string | null = assignee?.branch_id ?? null;
  if (!branchId && contactId) branchId = (await tx.selectFrom('contacts').select('branch_id').where('id', '=', contactId).executeTakeFirst())?.branch_id ?? null;

  let recurrenceId = opts.recurrenceId ?? null;
  if (b.recurrence && !recurrenceId) {
    recurrenceId = newId();
    await tx.insertInto('task_recurrences').values({
      tenant_id: tenantId, id: recurrenceId, rule: b.recurrence.rule, every_n: b.recurrence.every, ends_at: b.recurrence.endsAt ?? null, created_by: actorUser(actor),
      template: json({
        title: b.title, typeId: b.typeId ?? null, description: b.description ?? null, priority: b.priority, assigneeId: b.assigneeId ?? assigneeId, teamId: b.teamId ?? null,
        contactId, ref: b.ref ?? null, checklist: checklist.map((c) => c.text),
      }),
    }).execute();
  }

  const custom = await resolveCustom(tx, 'task', b.custom, {}, { creating: true, checkRequired: !!opts.access && actor.type === 'user' && opts.source !== 'workflow', access: opts.access, trusted: trustedWrite(actor, opts.access) });
  const id = newId();
  await tx.insertInto('tasks').values({
    custom: json(custom),
    tenant_id: tenantId, id, title: b.title, description: b.description ?? null, type_id: b.typeId ?? null, priority: b.priority,
    contact_id: contactId, assignee_id: assigneeId, team_id: b.teamId ?? null, branch_id: branchId, due_at: dueAt,
    created_by_type: actor.type, created_by: actorUser(actor), source: opts.source ?? sourceOf(actor), dedup_key: opts.dedupKey ?? null,
    kind: opts.kind ?? null, ref_type: b.ref?.type ?? null, ref_id: b.ref?.id ?? null, checklist: json(checklist), recurrence_id: recurrenceId,
  }).execute();

  if (assigneeId && assigneeId !== actorUser(actor) && !opts.silent) {
    await notifyUsers(tx, tenantId, [assigneeId], { title: `Việc mới: ${b.title}`, body: dueAt ? `Hạn ${vnTime(dueAt)}` : undefined, link: `/tasks?open=${id}` });
  }
  if (!assigneeId && b.teamId && !opts.silent) {
    const members = await tx.selectFrom('users').select('id').where('team_id', '=', b.teamId).where('status', 'not in', INACTIVE_USER).execute();
    await notifyUsers(tx, tenantId, members.map((m) => m.id).filter((m) => m !== actorUser(actor)), { title: `Việc chờ nhận trong nhóm: ${b.title}`, link: `/tasks?open=${id}` });
  }
  await taskEvent(tx, Topics.TaskCreated, tenantId, actor, { taskId: id, contactId, assigneeId, teamId: b.teamId ?? null, typeId: b.typeId ?? null, source: opts.source ?? sourceOf(actor) });
  return { ...(await customRedactor(tx, 'task', opts.access))(await getTaskRow(tx, id)), deduped: false as const };
}

export function vnTime(d: Date) {
  const l = new Date(d.getTime() + VN).toISOString();
  return `${l.slice(11, 16)} ${l.slice(8, 10)}/${l.slice(5, 7)}`;
}

// ---------- Đọc ----------

const taskSelect = (tx: Tx) => tx.selectFrom('tasks')
  .leftJoin('task_types', 'task_types.id', 'tasks.type_id')
  .leftJoin('contacts', 'contacts.id', 'tasks.contact_id')
  .leftJoin('users as assignee', 'assignee.id', 'tasks.assignee_id')
  .leftJoin('teams', 'teams.id', 'tasks.team_id')
  .selectAll('tasks')
  .select(['task_types.name as type_name', 'task_types.color as type_color', 'task_types.code as type_code', 'task_types.outcomes as type_outcomes',
    'contacts.full_name as contact_name', 'contacts.phone as contact_phone', 'assignee.full_name as assignee_name', 'teams.name as team_name']);

async function getTaskRow(tx: Tx, id: string) {
  const t = await taskSelect(tx).where('tasks.id', '=', id).executeTakeFirst();
  if (!t) throw notFound('công việc');
  return t;
}
export type TaskRow = Awaited<ReturnType<typeof getTaskRow>>;

export async function getTask(tx: Tx, id: string, access?: DataAccess) {
  const t = await taskSelect(tx).where('tasks.id', '=', id).where(taskScope(access)).executeTakeFirst();
  if (!t) throw notFound('công việc');
  return (await customRedactor(tx, 'task', access))(t);
}
/** Giá trị trường tùy chỉnh đang lưu (chưa che), để gộp khi sửa và kiểm bắt buộc theo giai đoạn. */
const rawCustom = async (tx: Tx, id: string) => ((await tx.selectFrom('tasks').select('custom').where('id', '=', id).executeTakeFirst())?.custom ?? {}) as Record<string, unknown>;

export const TaskFilter = z.object({
  /** active = mở hoặc đang làm */
  status: z.enum([...TASK_STATUSES, 'active', 'all']).default('active'),
  assignee: z.union([z.literal('me'), z.literal('none'), z.string().uuid()]).optional(),
  teamId: z.string().uuid().optional(),
  typeId: z.string().uuid().optional(),
  contactId: z.string().uuid().optional(),
  refType: z.enum(TASK_REF_TYPES).optional(),
  refId: z.string().uuid().optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  due: z.enum(['overdue', 'today', 'week', 'none']).optional(),
  source: z.enum(TASK_SOURCES).optional(),
  /** Lọc theo trường tùy chỉnh (JSON) */
  cf: CustomFilter,
});
export type TaskFilter = z.infer<typeof TaskFilter>;

/** Đầu và cuối ngày hôm nay theo giờ Việt Nam. */
export function vnDayBounds(now = new Date()) {
  const local = new Date(now.getTime() + VN);
  const start = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - VN);
  return { start, end: new Date(start.getTime() + 86_400_000) };
}

export async function listTasks(tx: Tx, q: ListQuery, f: TaskFilter, access: DataAccess | undefined, userId?: string): Promise<Page<TaskRow>> {
  let qb = taskSelect(tx).where(taskScope(access));
  if (f.status === 'active') qb = qb.where('tasks.status', 'in', [...ACTIVE_TASK]);
  else if (f.status !== 'all') qb = qb.where('tasks.status', '=', f.status);
  if (f.assignee === 'me' && userId) qb = qb.where('tasks.assignee_id', '=', userId);
  else if (f.assignee === 'none') qb = qb.where('tasks.assignee_id', 'is', null);
  else if (f.assignee && f.assignee !== 'me') qb = qb.where('tasks.assignee_id', '=', f.assignee);
  if (f.teamId) qb = qb.where('tasks.team_id', '=', f.teamId);
  if (f.typeId) qb = qb.where('tasks.type_id', '=', f.typeId);
  if (f.contactId) qb = qb.where('tasks.contact_id', '=', f.contactId);
  if (f.refType) qb = qb.where('tasks.ref_type', '=', f.refType);
  if (f.refId) qb = qb.where('tasks.ref_id', '=', f.refId);
  if (f.priority) qb = qb.where('tasks.priority', '=', f.priority);
  if (f.source) qb = qb.where('tasks.source', '=', f.source);
  const now = new Date();
  const { start, end } = vnDayBounds(now);
  if (f.due === 'overdue') qb = qb.where('tasks.due_at', '<', now);
  else if (f.due === 'today') qb = qb.where('tasks.due_at', '>=', start).where('tasks.due_at', '<', end);
  else if (f.due === 'week') qb = qb.where('tasks.due_at', '<', new Date(start.getTime() + 7 * 86_400_000));
  else if (f.due === 'none') qb = qb.where('tasks.due_at', 'is', null);
  if (q.q) qb = qb.where('tasks.title', 'ilike', `%${q.q.replace(/[%_\\]/g, '\\$&')}%`);
  if (f.cf) qb = qb.where(customWhere('tasks', await checkCustomFilter(tx, 'task', f.cf, access)));
  const redact = await customRedactor(tx, 'task', access);
  const page = await paginate<TaskRow>(qb, q, { due_at: 'tasks.due_at', created_at: 'tasks.created_at', priority: 'tasks.priority', title: 'tasks.title', completed_at: 'tasks.completed_at' },
    { defaultSort: 'due_at:asc', tiebreak: 'tasks.id' });
  return { ...page, items: page.items.map(redact) };
}

const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

/**
 * "Việc của tôi" (T02): việc đang mở được giao cho tôi, cộng việc chờ nhận trong nhóm, chia Quá hạn, Hôm nay, Sắp tới.
 * Trong mỗi nhóm: ưu tiên cao trước, rồi hạn sớm trước.
 */
export async function myTasks(tx: Tx, userId: string, now = new Date()) {
  const me = await tx.selectFrom('users').select('team_id').where('id', '=', userId).executeTakeFirst();
  const rows = await taskSelect(tx).where('tasks.status', 'in', [...ACTIVE_TASK])
    .where((eb) => eb.or([
      eb('tasks.assignee_id', '=', userId),
      ...(me?.team_id ? [eb.and([eb('tasks.team_id', '=', me.team_id), eb('tasks.assignee_id', 'is', null)])] : []),
    ]))
    .orderBy('tasks.due_at', (ob) => ob.asc().nullsLast()).limit(500).execute();
  const { start, end } = vnDayBounds(now);
  const sort = (a: TaskRow, b: TaskRow) => (PRIORITY_RANK[a.priority ?? 'normal']! - PRIORITY_RANK[b.priority ?? 'normal']!)
    || ((a.due_at ? new Date(a.due_at).getTime() : Infinity) - (b.due_at ? new Date(b.due_at).getTime() : Infinity));
  const due = (t: TaskRow) => (t.due_at ? new Date(t.due_at) : null);
  const mine = rows.filter((t) => t.assignee_id === userId);
  const doneToday = await tx.selectFrom('tasks').select((eb) => eb.fn.countAll<string>().as('n'))
    .where('assignee_id', '=', userId).where('status', '=', 'done').where('completed_at', '>=', start).executeTakeFirst();
  // K4: lịch hẹn hôm nay của mình (chỉ xem; bấm vào mở trang Lịch hẹn)
  const appointments = await tx.selectFrom('appointments as a').leftJoin('contacts as c', 'c.id', 'a.contact_id').leftJoin('task_types as tt', 'tt.id', 'a.type_id')
    .select(['a.id', 'a.title', 'a.starts_at', 'a.ends_at', 'a.status', 'a.contact_id', 'c.full_name as contact_name', 'tt.name as type_name', 'tt.color as type_color'])
    .where('a.staff_id', '=', userId).where('a.starts_at', '>=', start).where('a.starts_at', '<', end).where('a.status', '!=', 'cancelled')
    .orderBy('a.starts_at').limit(100).execute();
  return {
    appointments,
    overdue: mine.filter((t) => { const d = due(t); return d && d < now; }).sort(sort),
    today: mine.filter((t) => { const d = due(t); return d && d >= now && d < end; }).sort(sort),
    upcoming: mine.filter((t) => { const d = due(t); return !d || d >= end; }).sort(sort),
    queue: rows.filter((t) => t.assignee_id === null).sort(sort),
    doneToday: Number(doneToday?.n ?? 0),
  };
}

/** Số việc đang mở theo khách (tab Việc trong hồ sơ). */
export async function contactTasks(tx: Tx, contactId: string, access?: DataAccess) {
  return taskSelect(tx).where('tasks.contact_id', '=', contactId).where(taskScope(access))
    .orderBy(sql`case when tasks.status in ('open', 'in_progress') then 0 else 1 end`).orderBy('tasks.due_at', (ob) => ob.asc().nullsLast()).orderBy('tasks.created_at', 'desc').limit(200).execute();
}

// ---------- Sửa, giao, nhận ----------

export const UpdateTaskInput = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  typeId: z.string().uuid().nullish(),
  description: z.string().trim().max(4000).nullish(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  assigneeId: z.string().uuid().nullish(),
  teamId: z.string().uuid().nullish(),
  dueAt: z.coerce.date().nullish(),
  checklist: z.array(ChecklistItem).max(30).optional(),
  custom: z.record(z.string(), z.unknown()).optional(),
});

export async function updateTask(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, access?: DataAccess) {
  const b = UpdateTaskInput.parse(raw);
  const t = await getTask(tx, id, access);
  if (!ACTIVE_TASK.includes(t.status as never)) throw invalid('Việc đã đóng, mở lại trước khi sửa');
  if (b.typeId && !(await tx.selectFrom('task_types').select('id').where('id', '=', b.typeId).executeTakeFirst())) throw notFound('loại việc');
  if (b.teamId && !(await tx.selectFrom('teams').select('id').where('id', '=', b.teamId).executeTakeFirst())) throw notFound('nhóm');
  const reassigned = b.assigneeId !== undefined && b.assigneeId !== t.assignee_id;
  let branchId: string | null | undefined;
  if (reassigned && b.assigneeId) branchId = (await activeUser(tx, b.assigneeId)).branch_id ?? t.branch_id;
  let custom: Record<string, unknown> | undefined;
  if (b.custom !== undefined) {
    custom = await resolveCustom(tx, 'task', b.custom, await rawCustom(tx, id), { access, recordId: id, trusted: trustedWrite(actor, access) });
    await assertStageFields(tx, 'task', custom, t.status);
  }
  await tx.updateTable('tasks').set({
    ...(custom !== undefined && { custom: json(custom) }),
    ...(b.title !== undefined && { title: b.title }),
    ...(b.typeId !== undefined && { type_id: b.typeId ?? null }),
    ...(b.description !== undefined && { description: b.description ?? null }),
    ...(b.priority !== undefined && { priority: b.priority }),
    ...(b.assigneeId !== undefined && { assignee_id: b.assigneeId ?? null }),
    ...(b.teamId !== undefined && { team_id: b.teamId ?? null }),
    ...(b.dueAt !== undefined && { due_at: b.dueAt ?? null, reminded_at: null, escalated_at: null }),
    ...(b.checklist !== undefined && { checklist: json(b.checklist) }),
    ...(branchId !== undefined && { branch_id: branchId }),
    updated_at: new Date(),
  }).where('id', '=', id).execute();
  if (reassigned) {
    if (b.assigneeId && b.assigneeId !== actorUser(actor)) {
      await notifyUsers(tx, tenantId, [b.assigneeId], { title: `Bạn được giao việc: ${b.title ?? t.title}`, link: `/tasks?open=${id}` });
    }
    await taskEvent(tx, Topics.TaskAssigned, tenantId, actor, { taskId: id, from: t.assignee_id, to: b.assigneeId ?? null });
  }
  return (await customRedactor(tx, 'task', access))(await getTaskRow(tx, id));
}

/** Nhận việc chờ trong hàng của nhóm mình. */
export async function claimTask(tx: Tx, tenantId: string, id: string, userId: string, actor: Actor) {
  const me = await tx.selectFrom('users').select('team_id').where('id', '=', userId).executeTakeFirst();
  const r = await tx.updateTable('tasks').set({ assignee_id: userId, updated_at: new Date() })
    .where('id', '=', id).where('assignee_id', 'is', null).where('status', 'in', [...ACTIVE_TASK])
    .where((eb) => eb.or([eb('team_id', 'is', null), ...(me?.team_id ? [eb('team_id', '=', me.team_id)] : [])]))
    .returning('id').executeTakeFirst();
  if (!r) throw new DomainError('conflict', 'Việc đã có người nhận hoặc không thuộc nhóm của bạn');
  await taskEvent(tx, Topics.TaskAssigned, tenantId, actor, { taskId: id, from: null, to: userId, claimed: true });
  return getTaskRow(tx, id);
}

export async function toggleChecklistItem(tx: Tx, id: string, itemId: string, done: boolean, access?: DataAccess) {
  const t = await getTask(tx, id, access);
  const items = ((t.checklist ?? []) as ChecklistItem[]);
  if (!items.some((i) => i.id === itemId)) throw notFound('bước trong danh sách kiểm');
  await tx.updateTable('tasks').set({ checklist: json(items.map((i) => (i.id === itemId ? { ...i, done } : i))), updated_at: new Date() }).where('id', '=', id).execute();
  return getTaskRow(tx, id);
}

// ---------- Trạng thái ----------

export const TaskStatusInput = z.object({
  status: z.enum(TASK_STATUSES),
  outcome: z.string().trim().max(60).nullish(),
  note: z.string().trim().max(2000).nullish(),
  /** Lý do hủy (bắt buộc khi hủy) */
  reason: z.string().trim().max(500).nullish(),
});

/**
 * Đổi trạng thái (T04, T07). Xong: loại việc có danh sách kết quả thì bắt chọn; ghi vào dòng thời gian của khách.
 * Hủy: bắt ghi lý do. Agent chỉ được đóng việc do agent tạo. Việc lặp lại: đóng lần này thì sinh lần kế.
 */
export async function changeTaskStatus(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, access?: DataAccess) {
  const b = TaskStatusInput.parse(raw);
  const t = await getTask(tx, id, access);
  if (t.status === b.status) return t;
  if (actor.type !== 'system') await assertStageFields(tx, 'task', await rawCustom(tx, id), b.status);
  const closing = b.status === 'done' || b.status === 'cancelled';
  if (closing && actor.type === 'agent' && t.source !== 'agent') throw new DomainError('forbidden', 'AI chỉ được đóng việc do AI tạo; việc này cần nhân viên xác nhận');
  const now = new Date();
  if (b.status === 'done') {
    const outcomes = (t.type_outcomes ?? []) as string[];
    if (outcomes.length && !b.outcome) throw invalid(`Chọn kết quả cho việc "${t.type_name}": ${outcomes.join(', ')}`);
    if (outcomes.length && b.outcome && !outcomes.includes(b.outcome)) throw invalid('Kết quả không có trong danh sách của loại việc');
    await tx.updateTable('tasks').set({ status: 'done', outcome: b.outcome ?? null, outcome_note: b.note ?? null, completed_at: now, completed_by: actorUser(actor), cancel_reason: null, updated_at: now }).where('id', '=', id).execute();
    if (t.contact_id) {
      const what = [t.type_name, t.title].filter(Boolean).join(': ');
      await addTimeline(tx, tenantId, t.contact_id, 'task.done', `Xong việc ${what}${b.outcome ? ` (${b.outcome})` : ''}${b.note ? `. ${b.note}` : ''}`.slice(0, 500), actor, id);
    }
    await taskEvent(tx, Topics.TaskCompleted, tenantId, actor, { taskId: id, contactId: t.contact_id, outcome: b.outcome ?? null, typeId: t.type_id, refType: t.ref_type, refId: t.ref_id });
  } else if (b.status === 'cancelled') {
    if (!b.reason) throw invalid('Ghi lý do hủy việc');
    await tx.updateTable('tasks').set({ status: 'cancelled', cancel_reason: b.reason, completed_at: now, completed_by: actorUser(actor), updated_at: now }).where('id', '=', id).execute();
    await taskEvent(tx, Topics.TaskCancelled, tenantId, actor, { taskId: id, contactId: t.contact_id, reason: b.reason });
  } else {
    // Mở lại hoặc bắt đầu làm
    if (t.dedup_key && !ACTIVE_TASK.includes(t.status as never)) {
      const other = await tx.selectFrom('tasks').select('id').where('dedup_key', '=', t.dedup_key).where('status', 'in', [...ACTIVE_TASK]).where('id', '!=', id).executeTakeFirst();
      if (other) throw new DomainError('conflict', 'Đã có việc khác đang mở cho cùng nội dung');
    }
    await tx.updateTable('tasks').set({
      status: b.status, updated_at: now,
      ...(b.status === 'in_progress' && !t.started_at && { started_at: now }),
      ...(!ACTIVE_TASK.includes(t.status as never) && { outcome: null, outcome_note: null, cancel_reason: null, completed_at: null, completed_by: null }),
    }).where('id', '=', id).execute();
  }
  if (closing && t.recurrence_id) await spawnNextOccurrence(tx, tenantId, t.recurrence_id, t.due_at ? new Date(t.due_at) : now, actor, now);
  return getTaskRow(tx, id);
}

// ---------- Lặp lại ----------

/** Hạn của lần kế: theo lịch (ngày, tuần, tháng) từ hạn lần trước, nhảy qua các mốc đã qua; after_done: N ngày sau lúc đóng. */
export function nextDue(rule: (typeof RECURRENCE_RULES)[number], every: number, prevDue: Date, now = new Date()): Date {
  if (rule === 'after_done') return new Date(now.getTime() + every * 86_400_000);
  const step = (d: Date) => {
    const n = new Date(d);
    if (rule === 'daily') n.setUTCDate(n.getUTCDate() + every);
    else if (rule === 'weekly') n.setUTCDate(n.getUTCDate() + 7 * every);
    else n.setUTCMonth(n.getUTCMonth() + every);
    return n;
  };
  let d = step(prevDue);
  for (let guard = 0; d <= now && guard < 1000; guard++) d = step(d);
  return d;
}

async function spawnNextOccurrence(tx: Tx, tenantId: string, recurrenceId: string, prevDue: Date, actor: Actor, now: Date) {
  const r = await tx.selectFrom('task_recurrences').selectAll().where('id', '=', recurrenceId).executeTakeFirst();
  if (!r || !r.active) return;
  // Một chuỗi chỉ có một việc đang mở
  if (await tx.selectFrom('tasks').select('id').where('recurrence_id', '=', recurrenceId).where('status', 'in', [...ACTIVE_TASK]).executeTakeFirst()) return;
  const due = nextDue(r.rule as (typeof RECURRENCE_RULES)[number], r.every_n, prevDue, now);
  if (r.ends_at && due > new Date(r.ends_at)) {
    await tx.updateTable('task_recurrences').set({ active: false }).where('id', '=', recurrenceId).execute();
    return;
  }
  const tpl = r.template as { title: string; typeId: string | null; description: string | null; priority: (typeof TASK_PRIORITIES)[number]; assigneeId: string | null; teamId: string | null; contactId: string | null; ref: { type: (typeof TASK_REF_TYPES)[number]; id: string } | null; checklist: string[] };
  // Người làm đã nghỉ thì đưa vào hàng chờ của nhóm (hoặc để trống)
  let assigneeId = tpl.assigneeId;
  if (assigneeId) {
    const u = await tx.selectFrom('users').select('status').where('id', '=', assigneeId).executeTakeFirst();
    if (!u || INACTIVE_USER.includes(u.status)) assigneeId = null;
  }
  await createTask(tx, tenantId, {
    title: tpl.title, typeId: tpl.typeId, description: tpl.description, priority: tpl.priority, assigneeId, teamId: tpl.teamId,
    contactId: tpl.contactId, ref: tpl.ref, checklist: tpl.checklist, dueAt: due,
  }, actor, { source: 'system', recurrenceId, defaultAssignee: null });
  await tx.updateTable('task_recurrences').set({ occurrences: sql`occurrences + 1` }).where('id', '=', recurrenceId).execute();
}

/** Dừng chuỗi lặp lại (việc đang mở giữ nguyên). */
export async function stopRecurrence(tx: Tx, recurrenceId: string) {
  const r = await tx.updateTable('task_recurrences').set({ active: false }).where('id', '=', recurrenceId).returning('id').executeTakeFirst();
  if (!r) throw notFound('chuỗi việc lặp lại');
}

/** Tra id loại việc theo mã (workflow, dữ liệu mẫu dùng mã ổn định). */
export async function taskTypeIdByCode(tx: Tx, tenantId: string, code: string): Promise<string | null> {
  const row = await tx.selectFrom('task_types').select('id').where('tenant_id', '=', tenantId).where('code', '=', code).executeTakeFirst();
  return row?.id ?? null;
}
