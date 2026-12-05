import { createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { addTimeline, findOrCreateByIdentity } from './contacts';
import { canContact } from './consent';
import { invalid, notFound } from './errors';
import { paginate, type ListQuery, type Page } from './list';
import { normalizeVnPhone } from './phone';
import { contactInScope, contactScope, type DataAccess } from './scope';
import { changeTaskStatus, createTask, taskTypeIdByCode } from './tasks';
import { addBusinessMinutes, businessHours } from './workflow-engine';

// ===================== M15 Tổng đài: lịch sử cuộc gọi, popup, gọi nhỡ tạo việc gọi lại =====================

export const CALL_STATUSES = ['dialing', 'ringing', 'answered', 'ended', 'missed', 'failed'] as const;
export const CALL_DIRECTIONS = ['inbound', 'outbound'] as const;
/** Trạng thái chưa kết thúc: popup còn hiện */
export const LIVE_CALL = ['dialing', 'ringing', 'answered'] as const;
/** Kết quả gợi ý khi nhân viên ghi chú cuộc gọi (khớp loại việc "Gọi điện" mặc định) */
export const CALL_OUTCOMES = ['Nghe máy, đã trao đổi', 'Không nghe máy', 'Hẹn gọi lại', 'Sai số'] as const;
/** Hạn gọi lại khách gọi nhỡ, tính theo phút làm việc của cửa hàng */
export const CALLBACK_MINUTES = 30;

/** Sự kiện cuộc gọi đã chuẩn hóa từ adapter tổng đài (trùng VoiceEvent của @crm/integrations, khai lại để domain không phụ thuộc gói tích hợp) */
export interface CallEvent {
  type: 'started' | 'answered' | 'ended' | 'missed';
  callId: string; from: string; to: string; direction?: 'inbound' | 'outbound';
  extension?: string; durationSec?: number; recordingUrl?: string; at: string;
}

const phoneOf = (raw: string) => normalizeVnPhone(raw) ?? raw.replace(/\s+/g, '');

/** Tìm khách theo SĐT: định danh đã ghép trước, rồi cột phone của hồ sơ. */
export async function contactByPhone(tx: Tx, phone: string): Promise<string | null> {
  const p = phoneOf(phone);
  const ident = await tx.selectFrom('contact_identities').select('contact_id').where('kind', '=', 'phone').where('value', '=', p).executeTakeFirst();
  if (ident) return ident.contact_id;
  const c = await tx.selectFrom('contacts').select('id').where('phone', '=', p).where('deleted_at', 'is', null).orderBy('created_at').executeTakeFirst();
  return c?.id ?? null;
}

async function userByExtension(tx: Tx, ext: string | undefined | null): Promise<string | null> {
  if (!ext) return null;
  const u = await tx.selectFrom('users').select('id').where('extension', '=', ext).where('status', 'not in', ['locked', 'left', 'expired']).executeTakeFirst();
  return u?.id ?? null;
}

function callEvent(tx: Tx, type: string, tenantId: string, actor: Actor, data: Record<string, unknown>) {
  return enqueue(tx, type, createEvent({ type, tenantId, actor, data }));
}

const TOPIC: Record<CallEvent['type'], string> = {
  started: Topics.VoiceCallStarted, answered: Topics.VoiceCallAnswered, ended: Topics.VoiceCallEnded, missed: Topics.VoiceCallMissed,
};

/**
 * Ghi một sự kiện từ tổng đài (webhook hoặc giả lập) vào lịch sử cuộc gọi. Các sự kiện của cùng một cuộc ghép theo (adapter, mã cuộc gọi).
 * - Khách gọi vào: ghép khách theo SĐT (chưa có thì tạo hồ sơ), ghép nhân viên theo máy nhánh, phát sự kiện để hiện popup.
 * - Kết thúc hoặc nhỡ: ghi dòng thời gian của khách; nhỡ từ khách thì tạo việc gọi lại (một việc mở cho mỗi SĐT).
 * - Gọi ra được nghe máy: đóng việc gọi lại đang mở của SĐT đó.
 * Sự kiện đến trễ hoặc lặp (tổng đài gửi lại) không làm lùi trạng thái.
 */
export async function recordCallEvent(tx: Tx, tenantId: string, adapter: string, e: CallEvent, actor: Actor = { type: 'integration', id: adapter }) {
  const at = new Date(e.at || Date.now());
  const existing = await tx.selectFrom('calls').selectAll().where('adapter', '=', adapter).where('external_id', '=', e.callId).executeTakeFirst();
  const direction = existing?.direction ?? e.direction ?? 'inbound';
  const phone = existing?.customer_phone ?? phoneOf(direction === 'inbound' ? e.from : e.to);
  if (!phone) throw invalid('Sự kiện cuộc gọi thiếu số điện thoại khách');
  // Tổng đài không gửi máy nhánh riêng: phía nhân viên của cuộc gọi (to khi gọi đến, from khi gọi ra) thường là máy nhánh
  const staffSide = (direction === 'inbound' ? e.to : e.from) || null;
  const userId = existing?.user_id ?? (await userByExtension(tx, e.extension ?? staffSide));
  const extension = e.extension ?? existing?.extension ?? (userId ? staffSide : null);
  let contactId = existing?.contact_id ?? (await contactByPhone(tx, phone));
  // Khách lạ gọi vào: tạo hồ sơ để nhân viên ghi chú ngay trong popup
  if (!contactId && direction === 'inbound') contactId = (await findOrCreateByIdentity(tx, tenantId, 'phone', phone, undefined, actor)).contactId;

  const terminal = existing && ['ended', 'missed', 'failed'].includes(existing.status);
  let id = existing?.id;
  if (!existing) {
    id = newId();
    await tx.insertInto('calls').values({
      tenant_id: tenantId, id, direction, status: statusOf(e.type), adapter, external_id: e.callId, customer_phone: phone, extension, user_id: userId, contact_id: contactId,
      started_at: at, answered_at: e.type === 'answered' ? at : null, ended_at: e.type === 'ended' || e.type === 'missed' ? at : null,
      duration_sec: e.durationSec ?? null, recording_url: e.recordingUrl ?? null,
    }).execute();
  } else if (!terminal) {
    await tx.updateTable('calls').set({
      status: statusOf(e.type), updated_at: new Date(), extension, user_id: userId, contact_id: contactId,
      ...(e.type === 'answered' && !existing.answered_at && { answered_at: at }),
      ...((e.type === 'ended' || e.type === 'missed') && { ended_at: at }),
      ...(e.durationSec != null && { duration_sec: e.durationSec }),
      ...(e.recordingUrl && { recording_url: e.recordingUrl }),
    }).where('id', '=', existing.id).execute();
  } else {
    // Cuộc đã kết thúc: chỉ bổ sung file ghi âm, thời lượng nếu tổng đài gửi sau
    if (e.recordingUrl || e.durationSec != null) {
      await tx.updateTable('calls').set({ ...(e.recordingUrl && { recording_url: e.recordingUrl }), ...(e.durationSec != null && { duration_sec: e.durationSec }), updated_at: new Date() })
        .where('id', '=', existing.id).execute();
    }
    return getCallRow(tx, existing.id);
  }
  const callId = id!;
  // Nhỡ: "ended" mà chưa ai nghe máy cũng tính là nhỡ
  const missed = e.type === 'missed' || (e.type === 'ended' && !existing?.answered_at && direction === 'inbound' && !(e.durationSec && e.durationSec > 0));
  if (missed && e.type === 'ended') await tx.updateTable('calls').set({ status: 'missed' }).where('id', '=', callId).execute();

  if (contactId && (e.type === 'ended' || e.type === 'missed')) {
    const dur = e.durationSec ?? 0;
    const summary = missed
      ? (direction === 'inbound' ? `Cuộc gọi nhỡ từ ${phone}` : `Gọi ${phone} không nghe máy`)
      : `${direction === 'inbound' ? 'Khách gọi đến' : 'Gọi cho khách'} ${phone} (${fmtDuration(dur)})`;
    await addTimeline(tx, tenantId, contactId, missed ? 'call.missed' : 'call.ended', summary, actor, callId);
  }
  if (missed && direction === 'inbound' && contactId) await createCallback(tx, tenantId, callId, contactId, phone, userId, actor);
  if (!missed && direction === 'outbound' && (e.type === 'answered' || (e.type === 'ended' && (e.durationSec ?? 0) > 0))) await closeCallback(tx, tenantId, phone, actor);

  await callEvent(tx, missed ? Topics.VoiceCallMissed : TOPIC[e.type], tenantId, actor, {
    callId, externalId: e.callId, direction, status: missed ? 'missed' : statusOf(e.type), phone, contactId, userId, extension,
  });
  return getCallRow(tx, callId);
}

/** Đổ chuông quá số phút này mà tổng đài không gửi thêm sự kiện thì coi là nhỡ */
export const STALE_RINGING_MINUTES = 2;

/**
 * Cuộc gọi đang đổ chuông mà tổng đài không gửi tiếp sự kiện (mất kết nối, webhook lỗi) quá 2 phút: đánh dấu nhỡ
 * như một cuộc nhỡ bình thường (ghi dòng thời gian, tạo việc gọi lại) để popup không treo mãi và khách không bị bỏ sót.
 */
export async function sweepStaleRingingCalls(tx: Tx, tenantId: string, now = new Date()) {
  const stale = await tx.selectFrom('calls').select(['adapter', 'external_id', 'customer_phone', 'direction', 'extension'])
    .where('status', '=', 'ringing').where('external_id', 'is not', null)
    .where('updated_at', '<', new Date(now.getTime() - STALE_RINGING_MINUTES * 60_000)).limit(200).execute();
  for (const c of stale) {
    await recordCallEvent(tx, tenantId, c.adapter, {
      type: 'missed', callId: c.external_id!, from: c.customer_phone, to: c.extension ?? '', direction: c.direction as 'inbound' | 'outbound', at: now.toISOString(),
    }, { type: 'system', id: 'call-sweeper' });
  }
  return { missed: stale.length };
}

const statusOf = (t: CallEvent['type']) => (t === 'started' ? 'ringing' : t);

export function fmtDuration(sec: number) {
  const m = Math.floor(sec / 60), s = sec % 60;
  return m ? `${m} phút ${s} giây` : `${s} giây`;
}

/** Việc gọi lại cho khách gọi nhỡ: giao người có máy nhánh nhận cuộc gọi, không có thì người phụ trách khách. Một SĐT chỉ một việc mở. */
async function createCallback(tx: Tx, tenantId: string, callId: string, contactId: string, phone: string, userId: string | null, actor: Actor) {
  const c = await tx.selectFrom('contacts').select(['full_name', 'owner_id']).where('id', '=', contactId).executeTakeFirst();
  const hours = await businessHours(tx);
  const task = await createTask(tx, tenantId, {
    title: `Gọi lại cho ${c?.full_name && c.full_name !== phone ? `${c.full_name} (${phone})` : phone}`,
    typeId: await taskTypeIdByCode(tx, tenantId, 'call'),
    priority: 'high', contactId, assigneeId: userId ?? c?.owner_id ?? null,
    dueAt: addBusinessMinutes(new Date(), CALLBACK_MINUTES, hours),
    description: 'Khách gọi đến nhưng không ai nghe máy.',
  }, actor, { source: 'system', dedupKey: `callback:${phone}`, kind: 'callback', defaultAssignee: null });
  await tx.updateTable('calls').set({ callback_task_id: task.id }).where('id', '=', callId).execute();
}

/** Đã gọi lại được cho khách: đóng việc gọi lại đang mở của SĐT đó. */
async function closeCallback(tx: Tx, tenantId: string, phone: string, actor: Actor) {
  const t = await tx.selectFrom('tasks').leftJoin('task_types as tt', 'tt.id', 'tasks.type_id').select(['tasks.id', 'tt.outcomes'])
    .where('tasks.dedup_key', '=', `callback:${phone}`).where('tasks.status', 'in', ['open', 'in_progress']).executeTakeFirst();
  if (!t) return;
  const outcomes = (t.outcomes ?? []) as string[];
  // Loại việc "Gọi điện" có thể đã được cửa hàng hoặc gói ngành sửa: chọn kết quả "nghe máy" gần nhất
  const outcome = outcomes.find((o) => o === CALL_OUTCOMES[0]) ?? outcomes.find((o) => /^nghe máy/i.test(o)) ?? outcomes[0];
  await changeTaskStatus(tx, tenantId, t.id, { status: 'done', outcome, note: 'Đã gọi lại được cho khách' }, actor);
}

// ---------- Gọi ra (click-to-call) ----------

export const DialInput = z.object({
  contactId: z.string().uuid().optional(),
  phone: z.string().trim().min(3).max(20).optional(),
}).refine((v) => v.contactId || v.phone, { message: 'Chọn khách hoặc nhập số điện thoại' });

/**
 * Chuẩn bị cuộc gọi ra: kiểm tra máy nhánh của nhân viên, quyền xem khách, khách chưa từ chối nhận cuộc gọi.
 * Ghi cuộc gọi trạng thái "đang quay số"; tầng gọi adapter điền mã cuộc gọi của tổng đài bằng `markDialed`.
 */
export async function prepareDial(tx: Tx, tenantId: string, userId: string, raw: unknown, access?: DataAccess) {
  const b = DialInput.parse(raw);
  const u = await tx.selectFrom('users').select(['extension']).where('id', '=', userId).executeTakeFirst();
  if (!u?.extension) throw invalid('Bạn chưa có máy nhánh tổng đài. Nhập máy nhánh ở Lịch > Cài đặt của tôi hoặc nhờ quản trị gán');
  let contactId = b.contactId ?? null;
  let phone = b.phone ? phoneOf(b.phone) : null;
  if (contactId) {
    if (!(await contactInScope(tx, contactId, access))) throw notFound('khách hàng');
    const c = await tx.selectFrom('contacts').select(['phone']).where('id', '=', contactId).executeTakeFirst();
    phone = phone ?? (c?.phone ? phoneOf(c.phone) : null);
    if (!phone) throw invalid('Khách chưa có số điện thoại');
  } else if (phone) {
    contactId = await contactByPhone(tx, phone);
    if (contactId && !(await contactInScope(tx, contactId, access))) contactId = null;
  }
  if (contactId && !(await canContact(tx, contactId, 'call', 'transactional'))) throw invalid('Khách đã từ chối nhận cuộc gọi (xem Đồng ý liên hệ trên hồ sơ khách)');
  const id = newId();
  await tx.insertInto('calls').values({
    tenant_id: tenantId, id, direction: 'outbound', status: 'dialing', adapter: 'pending', customer_phone: phone!, extension: u.extension, user_id: userId, contact_id: contactId,
  }).execute();
  return { id, phone: phone!, extension: u.extension, contactId };
}

/** Tổng đài đã nhận lệnh gọi: lưu mã cuộc gọi để ghép sự kiện sau. Lỗi thì đánh dấu thất bại kèm lý do. */
export async function markDialed(tx: Tx, tenantId: string, id: string, r: { adapter: string; externalId?: string; error?: string }, actor: Actor) {
  if (r.error) {
    await tx.updateTable('calls').set({ adapter: r.adapter, status: 'failed', error: r.error.slice(0, 500), ended_at: new Date(), updated_at: new Date() }).where('id', '=', id).execute();
  } else {
    await tx.updateTable('calls').set({ adapter: r.adapter, external_id: r.externalId ?? null, updated_at: new Date() }).where('id', '=', id).execute();
    const c = await getCallRow(tx, id);
    await callEvent(tx, Topics.VoiceCallStarted, tenantId, actor, { callId: id, externalId: r.externalId, direction: 'outbound', status: 'dialing', phone: c.customer_phone, contactId: c.contact_id, userId: c.user_id, extension: c.extension });
  }
  return getCallRow(tx, id);
}

// ---------- Xem, lọc, ghi chú ----------

export const CallFilter = z.object({
  direction: z.enum(CALL_DIRECTIONS).optional(),
  status: z.enum(CALL_STATUSES).optional(),
  userId: z.string().uuid().optional(),
  mine: z.enum(['true', 'false']).optional(),
  contactId: z.string().uuid().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

const CALL_COLS = [
  'calls.id', 'calls.direction', 'calls.status', 'calls.adapter', 'calls.external_id', 'calls.customer_phone', 'calls.extension', 'calls.user_id', 'calls.contact_id',
  'calls.started_at', 'calls.answered_at', 'calls.ended_at', 'calls.duration_sec', 'calls.recording_url', 'calls.outcome', 'calls.note', 'calls.error', 'calls.callback_task_id',
] as const;

/**
 * Cuộc gọi nhân viên được xem: khách trong phạm vi dữ liệu của mình, hoặc cuộc do chính mình gọi/nghe.
 * Số lạ không gắn khách chỉ người nghe/gọi (hoặc người xem toàn cửa hàng) thấy.
 */
function callBase(tx: Tx, access?: DataAccess) {
  let q = tx.selectFrom('calls').leftJoin('contacts', 'contacts.id', 'calls.contact_id').leftJoin('users as u', 'u.id', 'calls.user_id')
    .select([...CALL_COLS, 'contacts.full_name as contact_name', 'u.full_name as user_name']);
  if (access && access.scope !== 'all') {
    q = q.where((eb) => eb.or([eb('calls.user_id', '=', access.userId), eb.and([eb('calls.contact_id', 'is not', null), contactScope(access)(eb as never) as never])]));
  }
  return q;
}

export type CallRow = Awaited<ReturnType<typeof getCallRow>>;
async function getCallRow(tx: Tx, id: string) {
  const r = await callBase(tx).where('calls.id', '=', id).executeTakeFirst();
  if (!r) throw notFound('cuộc gọi');
  return r;
}

export async function getCall(tx: Tx, id: string, access?: DataAccess) {
  const r = await callBase(tx, access).where('calls.id', '=', id).executeTakeFirst();
  if (!r) throw notFound('cuộc gọi');
  return r;
}

export async function listCalls(tx: Tx, query: ListQuery, f: z.infer<typeof CallFilter>, access: DataAccess | undefined, me: string): Promise<Page<CallRow>> {
  let q = callBase(tx, access);
  if (f.direction) q = q.where('calls.direction', '=', f.direction);
  if (f.status) q = q.where('calls.status', '=', f.status);
  if (f.userId) q = q.where('calls.user_id', '=', f.userId);
  if (f.mine === 'true') q = q.where('calls.user_id', '=', me);
  if (f.contactId) q = q.where('calls.contact_id', '=', f.contactId);
  if (f.from) q = q.where('calls.started_at', '>=', f.from);
  if (f.to) q = q.where('calls.started_at', '<', f.to);
  if (query.q) {
    const term = `%${query.q.replace(/[%_]/g, '')}%`;
    q = q.where((eb) => eb.or([eb('calls.customer_phone', 'like', term), eb('contacts.full_name', 'ilike', term)]));
  }
  return paginate<CallRow>(q, query, { started_at: 'calls.started_at', duration_sec: 'calls.duration_sec' }, { defaultSort: 'started_at:desc', tiebreak: 'calls.id' });
}

export async function contactCalls(tx: Tx, contactId: string) {
  return callBase(tx).where('calls.contact_id', '=', contactId).orderBy('calls.started_at', 'desc').limit(100).execute();
}

export const CallNoteInput = z.object({
  outcome: z.string().trim().max(60).nullish(),
  note: z.string().trim().max(2000).nullish(),
});

/** Nhân viên ghi kết quả và ghi chú cuộc gọi (trong popup hoặc lịch sử); ghi chú lên dòng thời gian của khách. */
export async function noteCall(tx: Tx, tenantId: string, id: string, raw: unknown, actor: Actor, access?: DataAccess) {
  const b = CallNoteInput.parse(raw);
  const c = await getCall(tx, id, access);
  await tx.updateTable('calls').set({ outcome: b.outcome ?? null, note: b.note ?? null, updated_at: new Date() }).where('id', '=', id).execute();
  if (c.contact_id && (b.note || b.outcome) && (b.note !== c.note || b.outcome !== c.outcome)) {
    await addTimeline(tx, tenantId, c.contact_id, 'call.note', `Ghi chú cuộc gọi${b.outcome ? ` (${b.outcome})` : ''}${b.note ? `: ${b.note}` : ''}`.slice(0, 500), actor, id);
  }
  return getCall(tx, id, access);
}

/**
 * Cuộc gọi đang diễn ra của nhân viên (mở lại popup khi tải lại trang). Tổng đài có thể không gửi sự kiện kết thúc:
 * bỏ cuộc đang đổ chuông quá 10 phút và cuộc đang nói quá 2 giờ.
 */
export async function liveCalls(tx: Tx, userId: string, now = new Date()) {
  return callBase(tx).where('calls.status', 'in', [...LIVE_CALL])
    .where((eb) => eb.or([
      eb.and([eb('calls.status', '=', 'answered'), eb('calls.answered_at', '>', new Date(now.getTime() - 2 * 3_600_000))]),
      eb.and([eb('calls.status', '!=', 'answered'), eb('calls.started_at', '>', new Date(now.getTime() - 10 * 60_000))]),
    ]))
    // Cuộc gọi đến chưa gán máy nhánh chỉ hiện cho người có máy nhánh (kế toán, quản trị không nghe máy thì không bị làm phiền)
    .where((eb) => eb.or([eb('calls.user_id', '=', userId), eb.and([
      eb('calls.user_id', 'is', null), eb('calls.direction', '=', 'inbound'),
      eb.exists(eb.selectFrom('users').select('users.id').where('users.id', '=', userId).where('users.extension', 'is not', null)),
    ])]))
    .orderBy('calls.started_at', 'desc').limit(5).execute();
}

/**
 * Thông tin khách cho popup cuộc gọi: hồ sơ, người phụ trách, cơ hội đang mở, đơn gần đây, việc đang mở, lần gọi trước.
 * Khách ngoài phạm vi dữ liệu của nhân viên thì chỉ hiện SĐT (không lộ thông tin).
 */
export async function callerCard(tx: Tx, phone: string, access?: DataAccess) {
  const p = phoneOf(phone);
  const contactId = await contactByPhone(tx, p);
  if (!contactId || !(await contactInScope(tx, contactId, access))) return { phone: p, contact: null };
  const contact = await tx.selectFrom('contacts').leftJoin('users as o', 'o.id', 'contacts.owner_id')
    .select(['contacts.id', 'contacts.full_name', 'contacts.phone', 'contacts.email', 'contacts.tags', 'contacts.summary', 'o.full_name as owner_name'])
    .where('contacts.id', '=', contactId).executeTakeFirstOrThrow();
  const [deals, orders, tasks, lastCalls, debt, appointments] = await Promise.all([
    tx.selectFrom('deals').select(['id', 'title', 'amount_vnd', 'stage_id']).where('contact_id', '=', contactId).where('status', '=', 'open').orderBy('created_at', 'desc').limit(3).execute(),
    tx.selectFrom('orders').select(['id', 'code', 'total_vnd', 'status', 'created_at']).where('contact_id', '=', contactId).orderBy('created_at', 'desc').limit(3).execute(),
    tx.selectFrom('tasks').select(['id', 'title', 'due_at']).where('contact_id', '=', contactId).where('status', 'in', ['open', 'in_progress']).orderBy('due_at').limit(3).execute(),
    callBase(tx).where('calls.contact_id', '=', contactId).where('calls.status', 'in', ['ended', 'missed']).orderBy('calls.started_at', 'desc').limit(3).execute(),
    sql<{ due: string | null }>`select sum(total_vnd - paid_vnd)::text as due from orders where contact_id = ${contactId} and status not in ('cancelled', 'draft') and total_vnd > paid_vnd`.execute(tx),
    // K4: lịch hẹn sắp tới của khách để nhân viên nhắc ngay khi nghe máy
    tx.selectFrom('appointments as a').leftJoin('users as s', 's.id', 'a.staff_id').select(['a.id', 'a.title', 'a.starts_at', 'a.status', 's.full_name as staff_name'])
      .where('a.contact_id', '=', contactId).where('a.starts_at', '>=', new Date(Date.now() - 3_600_000)).where('a.status', 'in', ['booked', 'confirmed', 'checked_in'])
      .orderBy('a.starts_at').limit(3).execute(),
  ]);
  return { phone: p, contact, deals, orders, tasks, lastCalls, appointments, debtVnd: Number(debt.rows[0]?.due ?? 0) };
}

/** Thống kê cuộc gọi theo nhân viên trong khoảng thời gian (cho trang lịch sử) */
export async function callStats(tx: Tx, from: Date, to: Date, access?: DataAccess) {
  const rows = await callBase(tx, access).clearSelect()
    .select((eb) => [
      'calls.user_id', 'u.full_name as user_name',
      eb.fn.countAll<string>().as('total'),
      eb.fn.count<string>(sql`case when calls.direction = 'inbound' then 1 end`).as('inbound'),
      eb.fn.count<string>(sql`case when calls.direction = 'outbound' then 1 end`).as('outbound'),
      eb.fn.count<string>(sql`case when calls.status = 'missed' then 1 end`).as('missed'),
      sql<string>`coalesce(sum(calls.duration_sec), 0)`.as('talk_sec'),
    ])
    .where('calls.started_at', '>=', from).where('calls.started_at', '<', to)
    .groupBy(['calls.user_id', 'u.full_name']).execute();
  return rows.map((r) => ({ userId: r.user_id, userName: r.user_name, total: Number(r.total), inbound: Number(r.inbound), outbound: Number(r.outbound), missed: Number(r.missed), talkSec: Number(r.talk_sec) }));
}

/** Gán máy nhánh cho nhân viên (trống để bỏ). Trùng máy nhánh với người khác thì báo lỗi. */
export async function setExtension(tx: Tx, userId: string, ext: string | null) {
  const v = ext?.trim() || null;
  if (v && !/^[0-9A-Za-z*#_-]{1,20}$/.test(v)) throw invalid('Máy nhánh chỉ gồm số, chữ, tối đa 20 ký tự');
  if (v) {
    const other = await tx.selectFrom('users').select(['full_name']).where('extension', '=', v).where('id', '!=', userId).executeTakeFirst();
    if (other) throw invalid(`Máy nhánh ${v} đang gán cho ${other.full_name}`);
  }
  await tx.updateTable('users').set({ extension: v }).where('id', '=', userId).execute();
  return { extension: v };
}
