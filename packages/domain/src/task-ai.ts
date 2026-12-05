import type { Actor } from '@crm/contracts';
import { sql, type Tx } from '@crm/db';
import { z } from 'zod';
import { contactSearch } from './contacts';
import { invalid } from './errors';
import { normalizeVnPhone, removeVietnameseTones } from './phone';
import { contactScope, taskScope, type DataAccess } from './scope';
import { createTask, TASK_PRIORITIES, vnDayBounds, type TaskInput, type TaskRow } from './tasks';
import { addBusinessMinutes, businessHours } from './workflow-engine';

// ===================== M7 bước 3: tạo việc bằng câu lệnh (A4), gợi ý việc tiếp, báo cáo =====================

const nullStr = (max: number) => z.preprocess((v) => (v === '' || v === 'null' ? null : v), z.string().trim().max(max).nullish());
/** JSON LLM trích từ câu lệnh. Hạn, khách, người làm đều được CRM kiểm lại. */

const TIME = String.raw`(?:lúc\s+)?\d{1,2}\s*(?:h|giờ|g)(?:\s*\d{1,2})?(?:\s*(?:sáng|trưa|chiều|tối))?(?:\s*(?:hôm nay|ngày mai|ngày kia|nay|mai|mốt))?`;
const DAY = String.raw`(?:(?:sáng|trưa|chiều|tối)\s+(?:nay|mai|mốt)|hôm nay|ngày mai|ngày kia)`;
/**
 * K10: tiêu đề việc do AI tạo bỏ phần giờ hạn và độ gấp (đã tách thành hạn, ưu tiên):
 * "Gọi lại chị Lan 3h chiều mai về báo giá sofa, gấp" thành "Gọi lại chị Lan về báo giá sofa".
 */
export function cleanTaskTitle(title: string): string {
  const t = title
    .replace(new RegExp(`(^|[\\s,])${TIME}(?=$|[\\s,.])`, 'giu'), '$1')
    .replace(new RegExp(`(^|[\\s,])${DAY}(?=$|[\\s,.])`, 'giu'), '$1')
    .replace(/(^|[\s,])(?:gấp|khẩn|khẩn cấp|ưu tiên|quan trọng)(?=$|[\s,.!])/giu, '$1')
    .replace(/\s*,\s*(?=,|$)/g, '').replace(/\s{2,}/g, ' ').replace(/^[\s,]+|[\s,]+$/g, '').trim();
  const out = t.length >= 2 ? t : title.trim();
  return out.charAt(0).toUpperCase() + out.slice(1);
}

export const TaskDraft = z.object({
  title: z.string().trim().min(2).max(200),
  customer: nullStr(200),
  phone: nullStr(30),
  dueAt: z.preprocess((v) => (v === '' || v === 'null' ? null : v), z.coerce.date().nullish()).catch(null),
  type: nullStr(40),
  priority: z.enum(TASK_PRIORITIES).catch('normal').default('normal'),
  assignee: nullStr(100),
});
export type TaskDraft = z.infer<typeof TaskDraft>;

export function parseTaskDraft(text: string): TaskDraft | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const r = TaskDraft.safeParse(JSON.parse(m[0]));
    return r.success ? r.data : null;
  } catch { return null; }
}

/** Giờ Việt Nam hiện tại để đưa vào lời dặn LLM, ví dụ "Thứ Bảy 05/12/2026 13:30". */
export function vnNowText(now = new Date()) {
  const l = new Date(now.getTime() + 7 * 3_600_000);
  const day = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'][l.getUTCDay()];
  const iso = l.toISOString();
  return `${day} ${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)} ${iso.slice(11, 16)}`;
}

const HONORIFIC = /^(anh|chị|chi|em|cô|co|chú|chu|bác|bac|ông|ong|bà|ba|khách|khach)\s+/i;

/**
 * A4: tạo việc từ JSON đã trích. Khách tìm theo SĐT rồi theo tên (trong phạm vi người tạo); nhiều khách trùng tên thì báo để chọn.
 * Người làm: tên khớp đúng một nhân viên thì giao, không thì giao người tạo. Hạn trong quá khứ thì bỏ (để nhân viên đặt lại).
 */
export async function taskFromDraft(tx: Tx, tenantId: string, d: TaskDraft, actor: Actor, opts: { contactId?: string | null; access?: DataAccess; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const base = () => tx.selectFrom('contacts').select(['id', 'full_name']).where('deleted_at', 'is', null).where(contactScope(opts.access));
  let contact: { id: string; full_name: string } | undefined;
  if (opts.contactId) contact = await base().where('id', '=', opts.contactId).executeTakeFirst();
  const phone = normalizeVnPhone(d.phone ?? '');
  if (!contact && phone) contact = await base().where('phone', '=', phone).executeTakeFirst();
  if (!contact && d.customer) {
    const name = d.customer.replace(HONORIFIC, '');
    const rows = await base().where(contactSearch(name)).limit(2).execute();
    if (rows.length > 1) throw invalid(`Có nhiều khách tên "${name}". Anh/chị chọn khách ở ô Khách hàng rồi tạo lại.`);
    contact = rows[0];
  }
  let assigneeId: string | undefined;
  if (d.assignee) {
    const key = removeVietnameseTones(d.assignee.replace(HONORIFIC, '')).toLowerCase().trim();
    const users = await tx.selectFrom('users').select(['id', 'full_name']).where('status', 'not in', ['locked', 'left', 'expired']).where('role', 'not in', ['agent', 'workflow']).execute();
    const hit = users.filter((u) => removeVietnameseTones(u.full_name).toLowerCase().includes(key));
    if (hit.length === 1) assigneeId = hit[0]!.id;
  }
  const typeId = d.type ? (await tx.selectFrom('task_types').select('id').where('code', '=', d.type).where('active', '=', true).executeTakeFirst())?.id ?? null : null;
  const dueAt = d.dueAt && d.dueAt > now ? d.dueAt : null;
  const task = await createTask(tx, tenantId, {
    title: cleanTaskTitle(d.title), typeId, priority: d.priority, contactId: contact?.id ?? null, dueAt, ...(assigneeId ? { assigneeId } : {}),
  }, actor, { access: opts.access, source: actor.type === 'agent' ? 'agent' : 'user' });
  return { task, contact: contact ? { id: contact.id, fullName: contact.full_name } : null, droppedDue: !!d.dueAt && !dueAt, unmatchedAssignee: !!d.assignee && !assigneeId };
}

// ---------- Gợi ý việc tiếp theo ----------

export interface NextTaskSuggestion { reason: string; input: TaskInput }

const atVnHour = (base: Date, addDays: number, hour: number) => {
  const { start } = vnDayBounds(base);
  return new Date(start.getTime() + addDays * 86_400_000 + hour * 3_600_000);
};

/**
 * Gợi ý việc tiếp theo khi vừa xong một việc (theo quy tắc, không gọi LLM): hẹn gọi lại thì gọi lại sáng mai,
 * không nghe máy thì gọi lại sau 2 giờ làm việc, gửi báo giá xong thì gọi hỏi sau 2 ngày, giao hàng xong thì chăm sóc sau 3 ngày.
 * Trả null khi không có gợi ý hoặc khách đã có việc khác đang mở.
 */
export async function suggestNextTask(tx: Tx, t: Pick<TaskRow, 'id' | 'title' | 'status' | 'outcome' | 'type_code' | 'contact_id' | 'contact_name' | 'assignee_id' | 'ref_type' | 'ref_id'>, now = new Date()): Promise<NextTaskSuggestion | null> {
  if (t.status !== 'done' || !t.contact_id) return null;
  const open = await tx.selectFrom('tasks').select('id').where('contact_id', '=', t.contact_id).where('status', 'in', ['open', 'in_progress']).where('id', '!=', t.id).executeTakeFirst();
  if (open) return null;
  const typeId = async (code: string) => (await tx.selectFrom('task_types').select('id').where('code', '=', code).where('active', '=', true).executeTakeFirst())?.id ?? null;
  const name = t.contact_name ?? 'khách';
  const ref = t.ref_type && t.ref_id && ['order', 'quote', 'lead', 'deal', 'conversation'].includes(t.ref_type) ? { type: t.ref_type as 'order', id: t.ref_id } : null;
  const common = { contactId: t.contact_id, assigneeId: t.assignee_id, ref };
  const o = removeVietnameseTones(t.outcome ?? '').toLowerCase();
  if (/hen goi lai|doi lich|hen lai/.test(o)) {
    return { reason: `Kết quả "${t.outcome}"`, input: { ...common, title: `Gọi lại ${name}`, typeId: await typeId('call'), dueAt: atVnHour(now, 1, 9) } };
  }
  if (/khong nghe|khong lien lac|thue bao/.test(o)) {
    return { reason: `Kết quả "${t.outcome}"`, input: { ...common, title: `Gọi lại ${name} (lần sau)`, typeId: await typeId('call'), dueAt: addBusinessMinutes(now, 120, await businessHours(tx)) } };
  }
  if (t.type_code === 'send_quote') {
    return { reason: 'Đã gửi báo giá', input: { ...common, title: `Gọi hỏi ${name} về báo giá`, typeId: await typeId('call'), dueAt: atVnHour(now, 2, 9) } };
  }
  if (t.type_code === 'delivery' && !/loi|hen lai/.test(o)) {
    return { reason: 'Đã giao hàng', input: { ...common, title: `Hỏi thăm ${name} sau khi nhận hàng`, typeId: await typeId('after_sale'), dueAt: atVnHour(now, 3, 10) } };
  }
  if (t.type_code === 'meeting' && /da gap/.test(o)) {
    return { reason: 'Đã gặp khách', input: { ...common, title: `Gửi báo giá cho ${name}`, typeId: await typeId('send_quote'), dueAt: atVnHour(now, 1, 10) } };
  }
  return null;
}

// ---------- Báo cáo công việc, lịch hẹn ----------

export const TaskReportQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

/**
 * Báo cáo trong khoảng ngày (giờ Việt Nam): theo người (giao, xong, xong đúng hạn, đang trễ, thời gian xử lý trung bình),
 * theo loại việc (kết quả), lịch hẹn (khách đến, không đến, hủy) và bảng việc đang trễ (SLA).
 */
export async function taskReport(tx: Tx, raw: unknown, access?: DataAccess, now = new Date()) {
  const q = TaskReportQuery.parse(raw);
  const from = new Date(`${q.from}T00:00:00+07:00`), to = new Date(new Date(`${q.to}T00:00:00+07:00`).getTime() + 86_400_000);
  if (to <= from) throw invalid('Ngày kết thúc phải sau ngày bắt đầu');
  const scoped = () => tx.selectFrom('tasks').where(taskScope(access));

  const byUser = await scoped().leftJoin('users as u', 'u.id', 'tasks.assignee_id')
    .select((eb) => [
      'tasks.assignee_id', 'u.full_name',
      eb.fn.count<string>(sql`case when tasks.created_at >= ${from} and tasks.created_at < ${to} then 1 end`).as('created'),
      eb.fn.count<string>(sql`case when tasks.status = 'done' and tasks.completed_at >= ${from} and tasks.completed_at < ${to} then 1 end`).as('done'),
      eb.fn.count<string>(sql`case when tasks.status = 'done' and tasks.completed_at >= ${from} and tasks.completed_at < ${to} and (tasks.due_at is null or tasks.completed_at <= tasks.due_at) then 1 end`).as('on_time'),
      eb.fn.count<string>(sql`case when tasks.status in ('open', 'in_progress') and tasks.due_at < ${now} then 1 end`).as('overdue'),
      eb.fn.count<string>(sql`case when tasks.status in ('open', 'in_progress') then 1 end`).as('open'),
      sql<string | null>`avg(extract(epoch from tasks.completed_at - tasks.created_at) / 3600) filter (where tasks.status = 'done' and tasks.completed_at >= ${from} and tasks.completed_at < ${to})`.as('avg_hours'),
    ])
    .groupBy(['tasks.assignee_id', 'u.full_name']).execute();

  const byType = await scoped().leftJoin('task_types as tt', 'tt.id', 'tasks.type_id')
    .select((eb) => ['tt.name', 'tasks.outcome', eb.fn.countAll<string>().as('n')])
    .where('tasks.status', '=', 'done').where('tasks.completed_at', '>=', from).where('tasks.completed_at', '<', to)
    .groupBy(['tt.name', 'tasks.outcome']).execute();

  const appts = await tx.selectFrom('appointments as a').innerJoin('contacts', 'contacts.id', 'a.contact_id').leftJoin('users as s', 's.id', 'a.staff_id')
    .select((eb) => ['a.staff_id', 's.full_name', 'a.status', eb.fn.countAll<string>().as('n')])
    .where('a.starts_at', '>=', from).where('a.starts_at', '<', to)
    .where((eb) => (!access || access.scope === 'all' ? eb.lit(true) : eb.or([eb('a.staff_id', '=', access.userId), contactScope(access)(eb)])))
    .groupBy(['a.staff_id', 's.full_name', 'a.status']).execute();

  const overdue = await scoped().leftJoin('users as u', 'u.id', 'tasks.assignee_id').leftJoin('contacts as c', 'c.id', 'tasks.contact_id').leftJoin('task_types as tt', 'tt.id', 'tasks.type_id')
    .select(['tasks.id', 'tasks.title', 'tasks.due_at', 'tasks.priority', 'u.full_name as assignee_name', 'c.full_name as contact_name', 'tt.name as type_name'])
    .where('tasks.status', 'in', ['open', 'in_progress']).where('tasks.due_at', '<', now).orderBy('tasks.due_at').limit(50).execute();

  const n = (v: unknown) => Number(v ?? 0);
  const staff = new Map<string, { staffId: string | null; name: string; total: number; done: number; noShow: number; cancelled: number }>();
  for (const r of appts) {
    const k = r.staff_id ?? 'none';
    const s = staff.get(k) ?? { staffId: r.staff_id, name: r.full_name ?? 'Chưa giao', total: 0, done: 0, noShow: 0, cancelled: 0 };
    s.total += n(r.n);
    if (r.status === 'done' || r.status === 'checked_in') s.done += n(r.n);
    if (r.status === 'no_show') s.noShow += n(r.n);
    if (r.status === 'cancelled') s.cancelled += n(r.n);
    staff.set(k, s);
  }
  const types = new Map<string, { type: string; done: number; outcomes: Record<string, number> }>();
  for (const r of byType) {
    const k = r.name ?? 'Chưa chọn loại';
    const t = types.get(k) ?? { type: k, done: 0, outcomes: {} };
    t.done += n(r.n);
    if (r.outcome) t.outcomes[r.outcome] = (t.outcomes[r.outcome] ?? 0) + n(r.n);
    types.set(k, t);
  }
  const people = byUser.map((r) => ({
    userId: r.assignee_id, name: r.full_name ?? (r.assignee_id ? 'Không rõ' : 'Chưa giao'), created: n(r.created), done: n(r.done), onTime: n(r.on_time),
    onTimeRate: n(r.done) ? Math.round((n(r.on_time) / n(r.done)) * 1000) / 10 : null, open: n(r.open), overdue: n(r.overdue),
    avgHours: r.avg_hours === null ? null : Math.round(Number(r.avg_hours) * 10) / 10,
  })).filter((p) => p.created || p.done || p.open).sort((a, b) => b.overdue - a.overdue || b.done - a.done);
  const apptTotal = [...staff.values()].reduce((s, x) => ({ total: s.total + x.total, done: s.done + x.done, noShow: s.noShow + x.noShow, cancelled: s.cancelled + x.cancelled }), { total: 0, done: 0, noShow: 0, cancelled: 0 });
  const totals = people.reduce((s, p) => ({ created: s.created + p.created, done: s.done + p.done, onTime: s.onTime + p.onTime, overdue: s.overdue + p.overdue, open: s.open + p.open }), { created: 0, done: 0, onTime: 0, overdue: 0, open: 0 });
  return {
    from: q.from, to: q.to,
    totals: { ...totals, onTimeRate: totals.done ? Math.round((totals.onTime / totals.done) * 1000) / 10 : null },
    people, types: [...types.values()].sort((a, b) => b.done - a.done),
    appointments: { ...apptTotal, showRate: apptTotal.done + apptTotal.noShow ? Math.round((apptTotal.done / (apptTotal.done + apptTotal.noShow)) * 1000) / 10 : null, byStaff: [...staff.values()].sort((a, b) => b.total - a.total) },
    overdue,
  };
}
