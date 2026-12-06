import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { canContact } from './consent';
import { addTimeline } from './contacts';
import { assertStageFields, customRedactor, resolveCustom, trustedWrite } from './custom-fields';
import { DomainError, invalid, notFound } from './errors';
import { leadersFor } from './inbox';
import { json } from './json';
import { isSampleContact } from './sample-data';
import { contactInScope, contactScope, type DataAccess } from './scope';
import { ACTIVE_TASK, vnDayBounds, vnTime } from './tasks';
import { notifyUsers } from './workflow-engine';

// ===================== M7 bước 2: lịch hẹn, nhắc việc, tin nhắc khách =====================

export const APPOINTMENT_STATUSES = ['booked', 'confirmed', 'checked_in', 'done', 'no_show', 'cancelled'] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];
const UPCOMING: AppointmentStatus[] = ['booked', 'confirmed'];
/** Lịch còn chiếm chỗ của nhân viên (dùng khi kiểm trùng). */
const HOLDING: AppointmentStatus[] = ['booked', 'confirmed', 'checked_in'];
const INACTIVE_USER = ['locked', 'left', 'expired'];
const SYSTEM: Actor = { type: 'system', id: 'work-reminders' };

// ---------- Cài đặt của cửa hàng ----------

const Hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Giờ có dạng HH:mm');
export const WorkSettings = z.object({
  appointments: z.object({
    /** Cho phép một nhân viên nhận hai lịch trùng giờ (ví dụ cửa hàng không phân người) */
    allowOverlap: z.boolean().default(false),
    slotMinutes: z.number().int().min(5).max(120).default(30),
    dayStart: Hm.default('08:00'),
    dayEnd: Hm.default('20:00'),
  }).prefault({}),
  /** Tin nhắc khách trước giờ hẹn (ZNS hoặc SMS). Kênh thật nối ở M16; chưa nối thì giả lập, không gửi ra ngoài. */
  customerReminders: z.object({
    enabled: z.boolean().default(true),
    channel: z.enum(['zns', 'sms']).default('zns'),
    template: z.string().trim().min(1).max(60).default('appointment_reminder'),
    /** Mốc nhắc mặc định (phút trước giờ hẹn) khi loại lịch không tự khai báo */
    beforeMinutes: z.array(z.number().int().min(5).max(10_080)).max(3).default([1440, 120]),
  }).prefault({}),
  /** Tóm tắt buổi sáng cho từng nhân viên: việc quá hạn, việc và lịch hôm nay */
  morningSummary: z.object({ enabled: z.boolean().default(true), hour: z.number().int().min(5).max(11).default(7) }).prefault({}),
});
export type WorkSettings = z.infer<typeof WorkSettings>;

export async function getWorkSettings(tx: Tx): Promise<WorkSettings> {
  const t = await tx.selectFrom('tenants').select('work_settings').executeTakeFirst();
  return WorkSettings.parse(t?.work_settings ?? {});
}
export async function saveWorkSettings(tx: Tx, tenantId: string, raw: unknown) {
  const s = WorkSettings.parse(raw);
  if (s.appointments.dayEnd <= s.appointments.dayStart) throw invalid('Giờ kết thúc phải sau giờ bắt đầu');
  await tx.updateTable('tenants').set({ work_settings: json(s) }).where('id', '=', tenantId).execute();
  return s;
}

/** Cài đặt nhắc của từng nhân viên. */
export const NotificationPrefs = z.object({
  morningSummary: z.boolean().default(true),
  /** Nhắc việc trước hạn (phút); loại việc có mốc riêng thì theo loại */
  taskReminderMinutes: z.number().int().min(0).max(1440).default(15),
  appointmentReminderMinutes: z.number().int().min(0).max(1440).default(30),
});
export type NotificationPrefs = z.infer<typeof NotificationPrefs>;
export async function getNotificationPrefs(tx: Tx, userId: string) {
  const u = await tx.selectFrom('users').select(['notification_prefs', 'ical_token']).where('id', '=', userId).executeTakeFirst();
  return { ...NotificationPrefs.parse(u?.notification_prefs ?? {}), hasIcal: !!u?.ical_token };
}
export async function saveNotificationPrefs(tx: Tx, userId: string, raw: unknown) {
  const p = NotificationPrefs.parse(raw);
  await tx.updateTable('users').set({ notification_prefs: json(p) }).where('id', '=', userId).execute();
  return p;
}

// ---------- Lịch hẹn ----------

export const AppointmentInput = z.object({
  contactId: z.string().uuid(),
  typeId: z.string().uuid().nullish(),
  staffId: z.string().uuid().nullish(),
  startsAt: z.coerce.date(),
  durationMinutes: z.number().int().min(5).max(1440).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  note: z.string().trim().max(2000).nullish(),
  ref: z.object({ type: z.enum(['lead', 'deal', 'order', 'conversation']), id: z.string().uuid() }).nullish(),
  /** Trường tùy chỉnh (người dẫn xem nhà, căn đi xem...) */
  custom: z.record(z.string(), z.unknown()).optional(),
});
export type AppointmentInput = z.input<typeof AppointmentInput>;

const apptSelect = (tx: Tx) => tx.selectFrom('appointments as a')
  .leftJoin('task_types as tt', 'tt.id', 'a.type_id')
  .innerJoin('contacts', 'contacts.id', 'a.contact_id')
  .leftJoin('users as s', 's.id', 'a.staff_id')
  .selectAll('a')
  .select(['tt.name as type_name', 'tt.color as type_color', 'tt.outcomes as type_outcomes', 'contacts.full_name as contact_name', 'contacts.phone as contact_phone', 's.full_name as staff_name']);
export type AppointmentRow = Awaited<ReturnType<typeof getAppointmentRow>>;
async function getAppointmentRow(tx: Tx, id: string) {
  const a = await apptSelect(tx).where('a.id', '=', id).executeTakeFirst();
  if (!a) throw notFound('lịch hẹn');
  return a;
}
/** Lịch hẹn trong phạm vi: khách thuộc phạm vi hoặc mình là người tiếp. */
function apptScope(access?: DataAccess) {
  return (eb: any) => (!access || access.scope === 'all' ? eb.lit(true) : eb.or([eb('a.staff_id', '=', access.userId), contactScope(access, 'contacts')(eb)]));
}
export async function getAppointment(tx: Tx, id: string, access?: DataAccess) {
  const a = await apptSelect(tx).where('a.id', '=', id).where((eb) => apptScope(access)(eb)).executeTakeFirst();
  if (!a) throw notFound('lịch hẹn');
  return (await customRedactor(tx, 'appointment', access))(a);
}
const rawCustom = async (tx: Tx, id: string) => ((await tx.selectFrom('appointments').select('custom').where('id', '=', id).executeTakeFirst())?.custom ?? {}) as Record<string, unknown>;

/** Nhân viên đã có lịch khác chồng giờ chưa. */
async function assertFree(tx: Tx, staffId: string, starts: Date, ends: Date, exceptId?: string) {
  if ((await getWorkSettings(tx)).appointments.allowOverlap) return;
  let q = tx.selectFrom('appointments').select(['id', 'title', 'starts_at']).where('staff_id', '=', staffId).where('status', 'in', HOLDING)
    .where('starts_at', '<', ends).where('ends_at', '>', starts);
  if (exceptId) q = q.where('id', '!=', exceptId);
  const clash = await q.executeTakeFirst();
  if (clash) throw new DomainError('conflict', `Nhân viên đã có lịch "${clash.title}" lúc ${vnTime(new Date(clash.starts_at))}. Chọn giờ hoặc người khác.`);
}

/** Đặt lịch hẹn (đặt nhanh từ lịch, hồ sơ khách, hội thoại, AI). */
export async function createAppointment(tx: Tx, tenantId: string, raw: AppointmentInput, actor: Actor, opts: { access?: DataAccess; source?: 'user' | 'agent' | 'web' | 'workflow' | 'system' } = {}) {
  const b = AppointmentInput.parse(raw);
  if (opts.access && !(await contactInScope(tx, b.contactId, opts.access))) throw notFound('khách hàng');
  const contact = await tx.selectFrom('contacts').select(['full_name', 'branch_id']).where('id', '=', b.contactId).where('deleted_at', 'is', null).executeTakeFirst();
  if (!contact) throw notFound('khách hàng');
  const type = b.typeId ? await tx.selectFrom('task_types').select(['name', 'default_minutes']).where('id', '=', b.typeId).executeTakeFirst() : undefined;
  if (b.typeId && !type) throw notFound('loại lịch hẹn');
  const staffId = b.staffId ?? (actor.type === 'user' ? actor.id : null);
  let branchId = contact.branch_id;
  if (staffId) {
    const s = await tx.selectFrom('users').select(['status', 'branch_id']).where('id', '=', staffId).executeTakeFirst();
    if (!s || INACTIVE_USER.includes(s.status)) throw invalid('Nhân viên không còn hoạt động');
    branchId = s.branch_id ?? branchId;
  }
  const minutes = b.durationMinutes ?? type?.default_minutes ?? 60;
  const ends = new Date(b.startsAt.getTime() + minutes * 60_000);
  if (staffId) await assertFree(tx, staffId, b.startsAt, ends);
  const custom = await resolveCustom(tx, 'appointment', b.custom, {}, { creating: true, checkRequired: !!opts.access && actor.type === 'user', access: opts.access, trusted: trustedWrite(actor, opts.access) });
  const id = newId();
  const title = b.title ?? `${type?.name ?? 'Lịch hẹn'}: ${contact.full_name}`;
  await tx.insertInto('appointments').values({
    custom: json(custom),
    tenant_id: tenantId, id, type_id: b.typeId ?? null, contact_id: b.contactId, staff_id: staffId, branch_id: branchId, title: title.slice(0, 200),
    starts_at: b.startsAt, ends_at: ends, note: b.note ?? null, source: opts.source ?? (actor.type === 'agent' ? 'agent' : 'user'),
    ref_type: b.ref?.type ?? null, ref_id: b.ref?.id ?? null, created_by: actor.type === 'user' ? actor.id : null,
  }).execute();
  await addTimeline(tx, tenantId, b.contactId, 'appointment.booked', `Đặt lịch ${title} lúc ${vnTime(b.startsAt)}`.slice(0, 500), actor, id);
  if (staffId && staffId !== (actor.type === 'user' ? actor.id : null)) {
    await notifyUsers(tx, tenantId, [staffId], { title: `Lịch hẹn mới: ${title}`, body: `Lúc ${vnTime(b.startsAt)}`, link: `/calendar?open=${id}` });
  }
  await enqueue(tx, Topics.AppointmentBooked, createEvent({ type: Topics.AppointmentBooked, tenantId, actor, data: { appointmentId: id, contactId: b.contactId, staffId, startsAt: b.startsAt.toISOString() } }));
  return (await customRedactor(tx, 'appointment', opts.access))(await getAppointmentRow(tx, id));
}

export const RescheduleInput = z.object({
  startsAt: z.coerce.date().optional(),
  durationMinutes: z.number().int().min(5).max(1440).optional(),
  staffId: z.string().uuid().nullish(),
  typeId: z.string().uuid().nullish(),
  note: z.string().trim().max(2000).nullish(),
  custom: z.record(z.string(), z.unknown()).optional(),
});

/** Đổi giờ, đổi người tiếp, sửa ghi chú. Đổi giờ thì nhắc khách lại từ đầu. */
export async function updateAppointment(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, access?: DataAccess) {
  const b = RescheduleInput.parse(raw);
  const a = await getAppointment(tx, id, access);
  // Chỉ sửa thông tin thêm (ví dụ đánh giá của khách sau buổi xem nhà) thì được ở mọi trạng thái
  const onlyCustom = Object.entries(b).every(([k, v]) => k === 'custom' || v === undefined);
  if (!onlyCustom && !UPCOMING.includes(a.status as AppointmentStatus)) throw invalid('Chỉ sửa được lịch chưa diễn ra');
  const starts = b.startsAt ?? new Date(a.starts_at);
  const minutes = b.durationMinutes ?? Math.round((new Date(a.ends_at).getTime() - new Date(a.starts_at).getTime()) / 60_000);
  const ends = new Date(starts.getTime() + minutes * 60_000);
  const staffId = b.staffId !== undefined ? b.staffId : a.staff_id;
  if (staffId && !onlyCustom) await assertFree(tx, staffId, starts, ends, id);
  const moved = starts.getTime() !== new Date(a.starts_at).getTime();
  let custom: Record<string, unknown> | undefined;
  if (b.custom !== undefined) {
    custom = await resolveCustom(tx, 'appointment', b.custom, await rawCustom(tx, id), { access, recordId: id, trusted: trustedWrite(actor, access) });
    await assertStageFields(tx, 'appointment', custom, a.status);
  }
  await tx.updateTable('appointments').set({
    ...(custom !== undefined && { custom: json(custom) }),
    starts_at: starts, ends_at: ends, staff_id: staffId ?? null,
    ...(b.typeId !== undefined && { type_id: b.typeId ?? null }),
    ...(b.note !== undefined && { note: b.note ?? null }),
    ...(moved && { customer_reminders: json([]), staff_reminded_at: null, status: 'booked' }),
    updated_at: new Date(),
  }).where('id', '=', id).execute();
  if (moved) await addTimeline(tx, tenantId, a.contact_id, 'appointment.rescheduled', `Dời lịch ${a.title} sang ${vnTime(starts)}`, actor, id);
  if (staffId && staffId !== a.staff_id) await notifyUsers(tx, tenantId, [staffId], { title: `Bạn được giao lịch: ${a.title}`, body: `Lúc ${vnTime(starts)}`, link: `/calendar?open=${id}` });
  await enqueue(tx, Topics.AppointmentChanged, createEvent({ type: Topics.AppointmentChanged, tenantId, actor, data: { appointmentId: id, change: moved ? 'rescheduled' : 'updated' } }));
  return (await customRedactor(tx, 'appointment', access))(await getAppointmentRow(tx, id));
}

export const AppointmentStatusInput = z.object({
  status: z.enum(APPOINTMENT_STATUSES),
  outcome: z.string().trim().max(60).nullish(),
  reason: z.string().trim().max(500).nullish(),
});
const STATUS_TEXT: Record<AppointmentStatus, string> = {
  booked: 'Đặt lại lịch', confirmed: 'Khách xác nhận lịch', checked_in: 'Khách đã đến', done: 'Xong lịch', no_show: 'Khách không đến', cancelled: 'Hủy lịch',
};
const NEXT: Record<AppointmentStatus, AppointmentStatus[]> = {
  booked: ['confirmed', 'checked_in', 'done', 'no_show', 'cancelled'],
  confirmed: ['booked', 'checked_in', 'done', 'no_show', 'cancelled'],
  checked_in: ['done', 'booked'],
  done: ['checked_in'],
  no_show: ['booked'],
  cancelled: ['booked'],
};

/** Khách xác nhận, khách đến (check-in), xong (chọn kết quả nếu loại có), không đến, hủy (ghi lý do). */
export async function setAppointmentStatus(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, access?: DataAccess) {
  const b = AppointmentStatusInput.parse(raw);
  const a = await getAppointment(tx, id, access);
  const from = a.status as AppointmentStatus;
  if (from === b.status) return a;
  if (!NEXT[from].includes(b.status)) throw invalid(`Không chuyển được từ "${STATUS_TEXT[from]}" sang "${STATUS_TEXT[b.status]}"`);
  if (b.status === 'cancelled' && !b.reason) throw invalid('Ghi lý do hủy lịch');
  if (actor.type !== 'system') await assertStageFields(tx, 'appointment', await rawCustom(tx, id), b.status);
  const outcomes = (a.type_outcomes ?? []) as string[];
  if (b.status === 'done' && b.outcome && outcomes.length && !outcomes.includes(b.outcome)) throw invalid('Kết quả không có trong danh sách của loại lịch');
  const now = new Date();
  await tx.updateTable('appointments').set({
    status: b.status, updated_at: now,
    ...(b.status === 'checked_in' && { checked_in_at: now }),
    ...(b.status === 'done' && { completed_at: now, outcome: b.outcome ?? null, ...(!a.checked_in_at && { checked_in_at: now }) }),
    ...(b.status === 'cancelled' && { cancel_reason: b.reason }),
    ...(b.status === 'booked' && { cancel_reason: null, outcome: null, completed_at: null }),
  }).where('id', '=', id).execute();
  await addTimeline(tx, tenantId, a.contact_id, `appointment.${b.status}`,
    `${STATUS_TEXT[b.status]}: ${a.title}${b.outcome ? ` (${b.outcome})` : ''}${b.reason ? `. Lý do: ${b.reason}` : ''}`.slice(0, 500), actor, id);
  await enqueue(tx, Topics.AppointmentChanged, createEvent({ type: Topics.AppointmentChanged, tenantId, actor, data: { appointmentId: id, contactId: a.contact_id, change: b.status, outcome: b.outcome ?? null } }));
  return (await customRedactor(tx, 'appointment', access))(await getAppointmentRow(tx, id));
}

export const AppointmentRange = z.object({
  from: z.coerce.date(),
  to: z.coerce.date(),
  staffId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  contactId: z.string().uuid().optional(),
  includeCancelled: z.coerce.boolean().optional(),
}).refine((r) => r.to > r.from && r.to.getTime() - r.from.getTime() <= 62 * 86_400_000, 'Khoảng xem tối đa 62 ngày');

/** Lịch trong một khoảng (xem theo ngày, tuần, theo cột nhân viên). */
export async function listAppointments(tx: Tx, raw: unknown, access?: DataAccess) {
  const r = AppointmentRange.parse(raw);
  let q = apptSelect(tx).where('a.starts_at', '<', r.to).where('a.ends_at', '>', r.from).where((eb) => apptScope(access)(eb));
  if (!r.includeCancelled) q = q.where('a.status', '!=', 'cancelled');
  if (r.staffId) q = q.where('a.staff_id', '=', r.staffId);
  if (r.branchId) q = q.where('a.branch_id', '=', r.branchId);
  if (r.contactId) q = q.where('a.contact_id', '=', r.contactId);
  const redact = await customRedactor(tx, 'appointment', access);
  return (await q.orderBy('a.starts_at').limit(2000).execute()).map(redact);
}

/** Lịch của một khách (tab trong hồ sơ). */
export async function contactAppointments(tx: Tx, contactId: string) {
  return apptSelect(tx).where('a.contact_id', '=', contactId).orderBy('a.starts_at', 'desc').limit(100).execute();
}

// ---------- Tin gửi khách (ZNS/SMS) ----------

export interface CustomerNotice { contactId: string; channel: 'zns' | 'sms'; template: string; params: Record<string, string>; ref?: { type: string; id: string }; dedupKey?: string }

/**
 * Xếp một tin gửi khách vào hàng chờ (worker gửi). Bỏ qua khi khách mẫu, không có SĐT, đã từ chối nhận tin kênh đó.
 * Trả trạng thái để người gọi biết có gửi hay không.
 */
export async function queueCustomerNotification(tx: Tx, tenantId: string, n: CustomerNotice, actor: Actor = SYSTEM) {
  const c = await tx.selectFrom('contacts').select(['phone']).where('id', '=', n.contactId).executeTakeFirst();
  let skip: string | null = null;
  if (!c?.phone) skip = 'Khách chưa có số điện thoại';
  else if (await isSampleContact(tx, tenantId, n.contactId)) skip = 'Khách mẫu: không gửi ra ngoài';
  else if (!(await canContact(tx, n.contactId, n.channel === 'zns' ? 'zalo' : 'sms', 'transactional'))) skip = 'Khách đã từ chối nhận tin kênh này';
  const id = newId();
  const r = await tx.insertInto('customer_notifications').values({
    tenant_id: tenantId, id, contact_id: n.contactId, channel: n.channel, template: n.template, params: json(n.params), to_phone: c?.phone ?? null,
    status: skip ? 'skipped' : 'queued', error: skip, ref_type: n.ref?.type ?? null, ref_id: n.ref?.id ?? null, dedup_key: n.dedupKey ?? null,
  }).onConflict((oc) => oc.columns(['tenant_id', 'dedup_key']).where('dedup_key', 'is not', null).doNothing()).returning('id').executeTakeFirst();
  if (!r) return { id: null, status: 'duplicate' as const };
  if (!skip) await enqueue(tx, Topics.CustomerNotificationRequested, createEvent({ type: Topics.CustomerNotificationRequested, tenantId, actor, data: { notificationId: id, channel: n.channel } }));
  return { id, status: skip ? ('skipped' as const) : ('queued' as const), reason: skip };
}

export async function listCustomerNotifications(tx: Tx, f: { contactId?: string; refId?: string; limit?: number }) {
  let q = tx.selectFrom('customer_notifications').selectAll();
  if (f.contactId) q = q.where('contact_id', '=', f.contactId);
  if (f.refId) q = q.where('ref_id', '=', f.refId);
  return q.orderBy('created_at', 'desc').limit(f.limit ?? 50).execute();
}

/** Nội dung tin theo mẫu (dùng khi giả lập và cho SMS; ZNS thật gửi mã mẫu + tham số). */
export function renderNotice(template: string, params: Record<string, string>) {
  const text: Record<string, string> = {
    appointment_reminder: 'Nhắc lịch {service} lúc {time} tại {shop}. Cần đổi lịch xin nhắn lại cho shop.',
  };
  return (text[template] ?? `[${template}] ${Object.entries(params).map(([k, v]) => `${k}: ${v}`).join(', ')}`).replace(/\{(\w+)\}/g, (_, k: string) => params[k] ?? '');
}

// ---------- Quét định kỳ: nhắc việc, báo trễ, nhắc lịch, nhắc khách ----------

/**
 * Chạy mỗi phút cho từng cửa hàng:
 * 1) việc sắp đến hạn: nhắc người làm một lần (mốc theo loại việc, không có thì theo cài đặt cá nhân);
 * 2) việc trễ quá mốc báo trễ của loại việc: báo trưởng nhóm (không có thì quản lý) một lần;
 * 3) lịch hẹn sắp tới: nhắc nhân viên tiếp; nhắc khách theo các mốc (ZNS/SMS, mỗi mốc một lần).
 */
export async function sweepWorkReminders(tx: Tx, tenantId: string, now = new Date()) {
  const out = { taskReminded: 0, escalated: 0, staffReminded: 0, customerQueued: 0 };
  const prefs = new Map<string, NotificationPrefs>();
  const prefOf = async (uid: string) => {
    if (!prefs.has(uid)) prefs.set(uid, NotificationPrefs.parse((await tx.selectFrom('users').select('notification_prefs').where('id', '=', uid).executeTakeFirst())?.notification_prefs ?? {}));
    return prefs.get(uid)!;
  };
  const horizon = new Date(now.getTime() + 7 * 86_400_000);

  // 1) Nhắc trước hạn
  const due = await tx.selectFrom('tasks').leftJoin('task_types as tt', 'tt.id', 'tasks.type_id')
    .select(['tasks.id', 'tasks.title', 'tasks.assignee_id', 'tasks.due_at', 'tt.remind_before'])
    .where('tasks.status', 'in', [...ACTIVE_TASK]).where('tasks.assignee_id', 'is not', null).where('tasks.reminded_at', 'is', null)
    .where('tasks.due_at', 'is not', null).where('tasks.due_at', '<=', horizon).limit(1000).execute();
  for (const t of due) {
    const typeMin = Math.max(0, ...(((t.remind_before ?? []) as number[])));
    const before = typeMin || (await prefOf(t.assignee_id!)).taskReminderMinutes;
    const d = new Date(t.due_at!);
    if (d.getTime() - before * 60_000 > now.getTime()) continue;
    const late = d <= now;
    await notifyUsers(tx, tenantId, [t.assignee_id!], { title: `${late ? 'Việc đã đến hạn' : 'Sắp đến hạn'}: ${t.title}`, body: `Hạn ${vnTime(d)}`, link: `/tasks?open=${t.id}` });
    await tx.updateTable('tasks').set({ reminded_at: now }).where('id', '=', t.id).execute();
    out.taskReminded++;
  }

  // 2) Báo trễ cho trưởng nhóm
  const late = await tx.selectFrom('tasks').innerJoin('task_types as tt', 'tt.id', 'tasks.type_id')
    .select(['tasks.id', 'tasks.title', 'tasks.assignee_id', 'tasks.branch_id', 'tasks.due_at', 'tt.escalate_after_minutes'])
    .where('tasks.status', 'in', [...ACTIVE_TASK]).where('tasks.escalated_at', 'is', null).where('tt.escalate_after_minutes', 'is not', null)
    .where('tasks.due_at', '<', now).limit(1000).execute();
  for (const t of late) {
    if (new Date(t.due_at!).getTime() + t.escalate_after_minutes! * 60_000 > now.getTime()) continue;
    const to = (await leadersFor(tx, t.branch_id, t.assignee_id)).filter((u) => u !== t.assignee_id);
    const who = t.assignee_id ? (await tx.selectFrom('users').select('full_name').where('id', '=', t.assignee_id).executeTakeFirst())?.full_name : null;
    await notifyUsers(tx, tenantId, to, { title: `Việc trễ hạn: ${t.title}`, body: `${who ? `${who} phụ trách` : 'Chưa ai nhận'}, hạn ${vnTime(new Date(t.due_at!))}`, link: `/tasks?open=${t.id}` });
    await tx.updateTable('tasks').set({ escalated_at: now }).where('id', '=', t.id).execute();
    out.escalated++;
  }

  // 3) Lịch hẹn sắp tới
  const settings = await getWorkSettings(tx);
  const shop = (await tx.selectFrom('tenants').select('name').executeTakeFirst())?.name ?? '';
  const appts = await tx.selectFrom('appointments as a').leftJoin('task_types as tt', 'tt.id', 'a.type_id')
    .select(['a.id', 'a.title', 'a.contact_id', 'a.staff_id', 'a.starts_at', 'a.staff_reminded_at', 'a.customer_reminders', 'tt.name as type_name', 'tt.remind_before'])
    .where('a.status', 'in', UPCOMING).where('a.starts_at', '>', now).where('a.starts_at', '<=', horizon).limit(2000).execute();
  for (const a of appts) {
    const starts = new Date(a.starts_at);
    const left = (starts.getTime() - now.getTime()) / 60_000;
    if (a.staff_id && !a.staff_reminded_at && left <= (await prefOf(a.staff_id)).appointmentReminderMinutes) {
      await notifyUsers(tx, tenantId, [a.staff_id], { title: `Sắp đến lịch: ${a.title}`, body: `Lúc ${vnTime(starts)}`, link: `/calendar?open=${a.id}` });
      await tx.updateTable('appointments').set({ staff_reminded_at: now }).where('id', '=', a.id).execute();
      out.staffReminded++;
    }
    if (!settings.customerReminders.enabled) continue;
    const offsets = ((a.remind_before ?? []) as unknown as number[]).length ? (a.remind_before as unknown as number[]) : settings.customerReminders.beforeMinutes;
    const sent = (a.customer_reminders ?? []) as unknown as number[];
    // Chỉ gửi mốc gần nhất đã tới (không dồn nhiều tin khi lịch đặt sát giờ)
    const hit = offsets.filter((o) => left <= o && !sent.includes(o)).sort((x, y) => x - y)[0];
    if (hit === undefined) continue;
    await queueCustomerNotification(tx, tenantId, {
      contactId: a.contact_id, channel: settings.customerReminders.channel, template: settings.customerReminders.template,
      params: { service: a.type_name ?? a.title, time: vnTime(starts), shop }, ref: { type: 'appointment', id: a.id }, dedupKey: `appt:${a.id}:${hit}:${starts.getTime()}`,
    });
    // Đánh dấu cả các mốc xa hơn đã qua để không gửi bù
    await tx.updateTable('appointments').set({ customer_reminders: json([...new Set([...sent, ...offsets.filter((o) => o >= hit)])]) }).where('id', '=', a.id).execute();
    out.customerQueued++;
  }
  return out;
}

/**
 * Tóm tắt buổi sáng (mỗi người một lần mỗi ngày, từ giờ cài đặt): số việc quá hạn, việc hôm nay, lịch hẹn hôm nay.
 * Người không có gì thì không gửi.
 */
export async function sendMorningSummaries(tx: Tx, tenantId: string, now = new Date()) {
  const s = await getWorkSettings(tx);
  if (!s.morningSummary.enabled) return 0;
  const local = new Date(now.getTime() + 7 * 3_600_000);
  if (local.getUTCHours() < s.morningSummary.hour) return 0;
  const today = local.toISOString().slice(0, 10);
  const { start, end } = vnDayBounds(now);
  const users = await tx.selectFrom('users').select(['id', 'notification_prefs']).where('status', 'not in', INACTIVE_USER)
    .where('role', 'not in', ['agent', 'workflow']).where((eb) => eb.or([eb('morning_digest_on', 'is', null), eb('morning_digest_on', '<', today)])).execute();
  let sent = 0;
  for (const u of users) {
    await tx.updateTable('users').set({ morning_digest_on: today }).where('id', '=', u.id).execute();
    if (!NotificationPrefs.parse(u.notification_prefs ?? {}).morningSummary) continue;
    const n = async (q: Promise<{ n: string | number | bigint } | undefined>) => Number((await q)?.n ?? 0);
    const base = () => tx.selectFrom('tasks').select((eb) => eb.fn.countAll<string>().as('n')).where('assignee_id', '=', u.id).where('status', 'in', [...ACTIVE_TASK]);
    const overdue = await n(base().where('due_at', '<', start).executeTakeFirst());
    const todayTasks = await n(base().where('due_at', '>=', start).where('due_at', '<', end).executeTakeFirst());
    const appts = await n(tx.selectFrom('appointments').select((eb) => eb.fn.countAll<string>().as('n')).where('staff_id', '=', u.id).where('status', 'in', UPCOMING)
      .where('starts_at', '>=', start).where('starts_at', '<', end).executeTakeFirst());
    if (!overdue && !todayTasks && !appts) continue;
    const parts = [overdue && `${overdue} việc quá hạn`, todayTasks && `${todayTasks} việc hôm nay`, appts && `${appts} lịch hẹn hôm nay`].filter(Boolean);
    await notifyUsers(tx, tenantId, [u.id], { title: `Chào buổi sáng: ${parts.join(', ')}`, link: '/tasks' });
    sent++;
  }
  return sent;
}

// ---------- Lịch iCal ----------

/** Tạo (hoặc tạo lại) mã lịch iCal riêng: link cũ hết hiệu lực. */
export async function rotateIcalToken(tx: Tx, tenantId: string, userId: string) {
  const token = randomBytes(24).toString('base64url');
  await tx.updateTable('users').set({ ical_token: token }).where('id', '=', userId).execute();
  return { token, path: `/ical/${tenantId}/${token}.ics` };
}
export async function disableIcal(tx: Tx, userId: string) {
  await tx.updateTable('users').set({ ical_token: null }).where('id', '=', userId).execute();
}

const icsDate = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsText = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, (m) => `\\${m}`);

/** Lịch iCal của một nhân viên: lịch hẹn và việc có hạn từ 30 ngày trước đến 90 ngày tới. Chỉ tên khách, không SĐT. */
export async function icalFeed(tx: Tx, tenantId: string, token: string, now = new Date()) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw notFound('lịch');
  const u = await tx.selectFrom('users').select(['id', 'full_name', 'status']).where('tenant_id', '=', tenantId).where('ical_token', '=', token).executeTakeFirst();
  if (!u || INACTIVE_USER.includes(u.status)) throw notFound('lịch');
  const from = new Date(now.getTime() - 30 * 86_400_000), to = new Date(now.getTime() + 90 * 86_400_000);
  const appts = await tx.selectFrom('appointments as a').innerJoin('contacts as c', 'c.id', 'a.contact_id').select(['a.id', 'a.title', 'a.starts_at', 'a.ends_at', 'a.status', 'a.updated_at'])
    .where('a.tenant_id', '=', tenantId).where('a.staff_id', '=', u.id).where('a.status', '!=', 'cancelled').where('a.starts_at', '>=', from).where('a.starts_at', '<', to).execute();
  const tasks = await tx.selectFrom('tasks').select(['id', 'title', 'due_at', 'updated_at']).where('tenant_id', '=', tenantId).where('assignee_id', '=', u.id)
    .where('status', 'in', [...ACTIVE_TASK]).where('due_at', 'is not', null).where('due_at', '>=', from).where('due_at', '<', to).execute();
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Agentic CRM//VI', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${icsText(`CRM: ${u.full_name}`)}`];
  for (const a of appts) {
    lines.push('BEGIN:VEVENT', `UID:appt-${a.id}@crm`, `DTSTAMP:${icsDate(new Date(a.updated_at))}`, `DTSTART:${icsDate(new Date(a.starts_at))}`, `DTEND:${icsDate(new Date(a.ends_at))}`,
      `SUMMARY:${icsText(a.title)}`, `STATUS:${a.status === 'booked' ? 'TENTATIVE' : 'CONFIRMED'}`, 'END:VEVENT');
  }
  for (const t of tasks) {
    const d = new Date(t.due_at!);
    lines.push('BEGIN:VEVENT', `UID:task-${t.id}@crm`, `DTSTAMP:${icsDate(new Date(t.updated_at ?? d))}`, `DTSTART:${icsDate(new Date(d.getTime() - 15 * 60_000))}`, `DTEND:${icsDate(d)}`,
      `SUMMARY:${icsText(`Việc: ${t.title}`)}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

/** Có cửa hàng nào cần quét nhắc không (dùng ở scheduler để không mở transaction thừa). */
export async function tenantsNeedingWorkSweep(tx: Tx, now = new Date()) {
  const horizon = new Date(now.getTime() + 7 * 86_400_000);
  const rows = await sql<{ tenant_id: string }>`
    select distinct tenant_id from tasks where status in ('open', 'in_progress') and due_at <= ${horizon} and (reminded_at is null or escalated_at is null)
    union select distinct tenant_id from appointments where status in ('booked', 'confirmed') and starts_at > ${now} and starts_at <= ${horizon}`.execute(tx);
  return rows.rows.map((r) => r.tenant_id);
}
