import { conversationKey, createEvent, Topics, type Actor } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { z } from 'zod';
import { CONTACT_PARAM_PREFIX, contactCustomParams } from './custom-fields';
import { audit } from './audit';
import { channelSettings } from './channels';
import { contactSearch } from './contacts';
import { invalid, notFound } from './errors';
import { json } from './json';
import { onDutySince } from './presence';
import { contactScope, type DataAccess } from './scope';
import { addBusinessMinutes, businessHours, notifyUsers, usersWithRole } from './workflow-engine';

// =====================================================================
// M4 bước 2: làm việc nhóm trong hộp thư (IB-03, 04, 06, 07, 08, 10, 11)
// =====================================================================

/** Cấu hình hộp thư (theo chi nhánh, thiếu thì lấy mặc định cả cửa hàng). Q2, Q3, Q4, Q5 đã chốt. */
export const InboxSettings = z.object({
  assignment: z.object({
    /** none = để trống chờ nhân viên tự nhận; round_robin / least_loaded trong một nhóm (không chọn nhóm: nhân viên bán hàng đang trực) */
    mode: z.enum(['none', 'round_robin', 'least_loaded']).default('none'),
    teamId: z.string().uuid().nullable().default(null),
    /** Khách đã có người phụ trách thì giao thẳng cho người đó */
    preferContactOwner: z.boolean().default(true),
    /** D5: người phụ trách khách đang vắng vẫn được giao (giữ quan hệ khách quen); tắt thì chỉ giao khi họ đang trực */
    ownerEvenIfAway: z.boolean().default(true),
  }).default({ mode: 'none', teamId: null, preferContactOwner: true, ownerEvenIfAway: true }),
  sla: z.object({
    enabled: z.boolean().default(true),
    /** Hạn phản hồi đầu kể từ khi hội thoại cần người (phút) */
    firstResponseMinutes: z.number().int().min(1).max(1440).default(5),
    /** Hạn trả lời tiếp khi khách nhắn thêm (phút) */
    nextResponseMinutes: z.number().int().min(1).max(1440).default(15),
    businessHoursOnly: z.boolean().default(true),
    remindAssignee: z.boolean().default(true),
    /** Quá hạn gấp N lần thì nhắc trưởng nhóm (và quản lý nếu bật) */
    escalateMultiplier: z.number().min(1).max(10).default(2),
    escalateManagers: z.boolean().default(false),
  }).default({ enabled: true, firstResponseMinutes: 5, nextResponseMinutes: 15, businessHoursOnly: true, remindAssignee: true, escalateMultiplier: 2, escalateManagers: false }),
  /** Tự đóng sau N giờ không ai nhắn; 0 = tắt */
  autoCloseHours: z.number().int().min(0).max(24 * 30).default(24),
  /** Khách nhắn lại trong N ngày sau khi đóng thì mở lại hội thoại cũ, quá thì tạo mới */
  reopenDays: z.number().int().min(0).max(90).default(7),
  /** Tự trả lại AI sau N phút nhân viên không trả lời; null = tắt (Q5) */
  autoReturnToAiMinutes: z.number().int().min(5).max(1440).nullable().default(null),
  /** Tin tự động khi khách nhắn ngoài giờ làm việc (giờ mở cửa của cửa hàng) */
  outOfHours: z.object({
    enabled: z.boolean().default(false),
    /** Biến: {ten_cua_hang}, {gio_mo_cua} (lần mở cửa kế tiếp) */
    message: z.string().trim().max(1000).default('Dạ {ten_cua_hang} đã nhận tin nhắn của anh/chị. Hiện ngoài giờ làm việc, nhân viên sẽ trả lời từ {gio_mo_cua}. Em cảm ơn ạ!'),
    /** Chỉ gửi khi không có AI trả lời (hội thoại đang cần người, hoặc AI tắt) */
    onlyWhenNoAi: z.boolean().default(true),
    /** Mỗi hội thoại gửi tối đa một lần trong N giờ */
    repeatHours: z.number().int().min(1).max(72).default(12),
  }).prefault({}),
});
export type InboxSettings = z.infer<typeof InboxSettings>;
const DEFAULTS = InboxSettings.parse({});

/** Cấu hình áp cho một chi nhánh: bản của chi nhánh, không có thì bản chung, không có nữa thì mặc định. */
export async function getInboxSettings(tx: Tx, branchId?: string | null): Promise<InboxSettings> {
  const rows = await tx.selectFrom('inbox_settings').select(['branch_id', 'settings']).where((eb) => eb.or([
    eb('branch_id', 'is', null), ...(branchId ? [eb('branch_id', '=', branchId)] : []),
  ])).execute();
  const row = rows.find((r) => r.branch_id && r.branch_id === branchId) ?? rows.find((r) => !r.branch_id);
  const r = InboxSettings.safeParse(row?.settings ?? {});
  return r.success ? r.data : DEFAULTS;
}

export async function listInboxSettings(tx: Tx) {
  const rows = await tx.selectFrom('inbox_settings').select(['branch_id', 'settings', 'updated_at']).execute();
  const common = rows.find((r) => !r.branch_id);
  return {
    common: InboxSettings.parse(common?.settings ?? {}),
    branches: rows.filter((r) => r.branch_id).map((r) => ({ branchId: r.branch_id!, settings: InboxSettings.parse(r.settings ?? {}) })),
  };
}

export async function saveInboxSettings(tx: Tx, tenantId: string, branchId: string | null, raw: unknown, actor: Actor) {
  const s = InboxSettings.parse(raw);
  if (branchId && !(await tx.selectFrom('branches').select('id').where('id', '=', branchId).executeTakeFirst())) throw notFound('chi nhánh');
  const cur = await tx.selectFrom('inbox_settings').select(['id', 'settings']).where(branchId ? (eb) => eb('branch_id', '=', branchId) : (eb) => eb('branch_id', 'is', null)).executeTakeFirst();
  if (cur) await tx.updateTable('inbox_settings').set({ settings: json(s), updated_at: new Date() }).where('id', '=', cur.id).execute();
  else await tx.insertInto('inbox_settings').values({ tenant_id: tenantId, id: newId(), branch_id: branchId, settings: json(s) }).execute();
  await audit(tx, tenantId, actor, 'inbox.settings', 'inbox_settings', branchId ?? tenantId, cur?.settings ?? null, s);
  return s;
}

/** Xóa cấu hình riêng của chi nhánh (quay về cấu hình chung). */
export async function deleteInboxSettings(tx: Tx, tenantId: string, branchId: string, actor: Actor) {
  await tx.deleteFrom('inbox_settings').where('branch_id', '=', branchId).execute();
  await audit(tx, tenantId, actor, 'inbox.settings.delete', 'inbox_settings', branchId, null, null);
  return { ok: true as const };
}

// ---------- Tin hệ thống, sự kiện ----------

type Conv = { id: string; contact_id: string; branch_id?: string | null; assignee_id: string | null; channel: string };

/** Dòng sự kiện trong luồng chat (giao, chuyển, đóng...): chỉ nhân viên thấy, không bao giờ gửi ra ngoài (I07). */
async function systemLine(tx: Tx, tenantId: string, convId: string, text: string, actor: Actor) {
  await tx.insertInto('messages').values({
    tenant_id: tenantId, id: newId(), conversation_id: convId, direction: 'out', sender_type: 'system', sender_id: actor.id, text, external_id: null, status: 'internal', kind: 'system',
  }).execute();
}

async function emit(tx: Tx, tenantId: string, conv: Conv, change: string, actor: Actor, extra: Record<string, unknown> = {}) {
  await enqueue(tx, Topics.ConversationUpdated, createEvent({
    type: Topics.ConversationUpdated, tenantId, actor, key: conversationKey(tenantId, conv.id),
    data: { conversationId: conv.id, contactId: conv.contact_id, change, ...extra },
  }));
}

async function userName(tx: Tx, id: string | null | undefined) {
  if (!id) return '';
  return (await tx.selectFrom('users').select('full_name').where('id', '=', id).executeTakeFirst())?.full_name ?? 'nhân viên';
}
const ACTIVE_EXCLUDED = ['locked', 'left', 'expired'];
async function isActiveUser(tx: Tx, id: string | null | undefined) {
  return !!id && !!(await tx.selectFrom('users').select('id').where('id', '=', id).where('status', 'not in', ACTIVE_EXCLUDED).where('role', 'not in', ['agent', 'workflow']).executeTakeFirst());
}
const link = (id: string) => `/inbox?c=${id}`;

async function loadConv(tx: Tx, id: string) {
  const c = await tx.selectFrom('conversations').selectAll().where('id', '=', id).executeTakeFirst();
  if (!c) throw notFound('hội thoại');
  return c;
}

// ---------- Hạn phản hồi (IB-11) ----------

async function dueFrom(tx: Tx, s: InboxSettings, minutes: number, from = new Date()) {
  return s.sla.businessHoursOnly ? addBusinessMinutes(from, minutes, await businessHours(tx)) : new Date(from.getTime() + minutes * 60_000);
}

/** Hội thoại cần người: bắt đầu đếm hạn phản hồi (nếu chưa đếm). */
export async function startResponseClock(tx: Tx, conv: { id: string; branch_id?: string | null; first_response_at?: Date | null; response_due_at?: Date | null; waiting_since?: Date | null }, now = new Date()) {
  // Mốc khách bắt đầu chờ người (cho báo cáo thời gian phản hồi), đếm kể cả khi cửa hàng tắt hạn phản hồi
  if (!conv.waiting_since) await tx.updateTable('conversations').set({ waiting_since: now }).where('id', '=', conv.id).where('waiting_since', 'is', null).execute();
  if (conv.response_due_at) return;
  const s = await getInboxSettings(tx, conv.branch_id);
  if (!s.sla.enabled) return;
  const due = await dueFrom(tx, s, conv.first_response_at ? s.sla.nextResponseMinutes : s.sla.firstResponseMinutes, now);
  await tx.updateTable('conversations').set({ response_due_at: due, sla_reminded_at: null, sla_escalated_at: null }).where('id', '=', conv.id).execute();
}

// ---------- Giao, nhận, chuyển (IB-04) ----------

async function pickFromTeam(tx: Tx, teamId: string | null, mode: 'round_robin' | 'least_loaded', branchId: string | null | undefined) {
  // Chỉ người đang trực (M12c): tự bật Đang trực và web còn gửi tín hiệu trong 10 phút; cả nhóm vắng thì để trống chờ nhận
  // Không chọn nhóm: chia cho nhân viên bán hàng đang trực (cùng chi nhánh hoặc chưa gắn chi nhánh)
  let mq = tx.selectFrom('users').select('id');
  mq = teamId ? mq.where('team_id', '=', teamId) : mq.where('role', '=', 'sales')
    .where((eb) => branchId ? eb.or([eb('branch_id', 'is', null), eb('branch_id', '=', branchId)]) : eb.lit(true));
  const members = (await mq.where('status', 'not in', ACTIVE_EXCLUDED)
    .where('role', 'not in', ['agent', 'workflow']).where('presence', '=', 'on_duty').where('last_seen_at', '>=', onDutySince())
    .orderBy('id').execute()).map((m) => m.id);
  if (!members.length) return null;
  if (mode === 'least_loaded') {
    const loads = await tx.selectFrom('conversations').select(['assignee_id', (eb) => eb.fn.countAll<string>().as('n')])
      .where('status', '!=', 'closed').where('assignee_id', 'in', members).groupBy('assignee_id').execute();
    const n = new Map(loads.map((x) => [x.assignee_id, Number(x.n)]));
    return [...members].sort((a, b) => (n.get(a) ?? 0) - (n.get(b) ?? 0))[0]!;
  }
  // Xoay vòng: người sau người được giao gần nhất trong nhóm (theo chi nhánh)
  let q = tx.selectFrom('conversations').select('assignee_id').where('assignee_id', 'in', members).where('assigned_at', 'is not', null);
  if (branchId) q = q.where('branch_id', '=', branchId);
  const last = await q.orderBy('assigned_at', 'desc').limit(1).executeTakeFirst();
  const i = members.indexOf(last?.assignee_id ?? '');
  return members[(i + 1) % members.length]!;
}

async function setAssignee(tx: Tx, tenantId: string, conv: Conv, userId: string | null, actor: Actor, why: string, notify = true) {
  await tx.updateTable('conversations').set({ assignee_id: userId, assigned_at: userId ? new Date() : null }).where('id', '=', conv.id).execute();
  const name = userId ? await userName(tx, userId) : '';
  await systemLine(tx, tenantId, conv.id, userId ? `Giao cho ${name}${why ? ` (${why})` : ''}` : `Bỏ giao${why ? ` (${why})` : ''}`, actor);
  if (userId && notify && userId !== actor.id) {
    const c = await tx.selectFrom('contacts').select('full_name').where('id', '=', conv.contact_id).executeTakeFirst();
    await notifyUsers(tx, tenantId, [userId], { title: `Bạn được giao hội thoại với ${c?.full_name ?? 'khách'}`, body: why || undefined, link: link(conv.id) });
  }
  await emit(tx, tenantId, conv, 'assigned', actor, { assigneeId: userId });
}

/** Tự giao hội thoại mới (Q2): người phụ trách khách → quy tắc của chi nhánh → để trống chờ nhận. */
export async function autoAssignConversation(tx: Tx, tenantId: string, convId: string, actor: Actor) {
  const conv = await loadConv(tx, convId);
  if (conv.assignee_id) return conv.assignee_id;
  const s = await getInboxSettings(tx, conv.branch_id);
  if (s.assignment.preferContactOwner) {
    const c = await tx.selectFrom('contacts').select('owner_id').where('id', '=', conv.contact_id).executeTakeFirst();
    const ownerOk = await isActiveUser(tx, c?.owner_id) && (s.assignment.ownerEvenIfAway
      || !!(await tx.selectFrom('users').select('id').where('id', '=', c!.owner_id!).where('presence', '=', 'on_duty').where('last_seen_at', '>=', onDutySince()).executeTakeFirst()));
    if (ownerOk) { await setAssignee(tx, tenantId, conv, c!.owner_id!, actor, 'người đang phụ trách khách'); return c!.owner_id!; }
  }
  if (s.assignment.mode !== 'none') {
    const uid = await pickFromTeam(tx, s.assignment.teamId, s.assignment.mode, conv.branch_id);
    if (uid) {
      if (s.assignment.teamId) await tx.updateTable('conversations').set({ team_id: s.assignment.teamId }).where('id', '=', conv.id).execute();
      await setAssignee(tx, tenantId, conv, uid, actor, s.assignment.mode === 'round_robin' ? 'xoay vòng' : 'người ít việc nhất');
      return uid;
    }
  }
  return null;
}

export const AssignInput = z.object({
  userId: z.string().uuid().nullable(),
  reason: z.string().trim().max(300).optional(),
});

/** Giao hoặc chuyển cho đồng nghiệp (ghi lý do), hoặc bỏ giao. */
export async function assignConversation(tx: Tx, tenantId: string, convId: string, raw: unknown, actor: Actor) {
  const b = AssignInput.parse(raw);
  const conv = await loadConv(tx, convId);
  if (b.userId && !(await isActiveUser(tx, b.userId))) throw invalid('Người nhận không còn hoạt động');
  if (b.userId === conv.assignee_id) return { ok: true as const };
  const transfer = !!conv.assignee_id && !!b.userId;
  await setAssignee(tx, tenantId, conv, b.userId, actor, [transfer ? `chuyển từ ${await userName(tx, conv.assignee_id)}` : '', b.reason ?? ''].filter(Boolean).join(': '));
  return { ok: true as const };
}

/** Nhân viên tự nhận hội thoại chưa giao. */
export async function claimConversation(tx: Tx, tenantId: string, convId: string, actor: Actor) {
  const conv = await loadConv(tx, convId);
  if (conv.assignee_id === actor.id) return { ok: true as const };
  if (conv.assignee_id) throw invalid(`Hội thoại đã giao cho ${await userName(tx, conv.assignee_id)}`);
  await setAssignee(tx, tenantId, conv, actor.id, actor, 'tự nhận', false);
  // R1: khách chưa ai phụ trách thì người nhận hội thoại thành người phụ trách khách
  if (actor.type === 'user') {
    await tx.updateTable('contacts').set({ owner_id: actor.id, updated_at: new Date() }).where('id', '=', conv.contact_id).where('owner_id', 'is', null).execute();
  }
  return { ok: true as const };
}

// ---------- Người tiếp quản, trả lại AI (Q5, I05) ----------

/** Nhân viên tiếp quản: AI dừng trên hội thoại này tới khi bấm Trả lại AI hoặc đóng. */
export async function takeOver(tx: Tx, tenantId: string, convId: string, actor: Actor) {
  const conv = await loadConv(tx, convId);
  if (conv.mode === 'human' && conv.assignee_id) return { ok: true as const };
  await tx.updateTable('conversations').set({ mode: 'human' }).where('id', '=', convId).execute();
  if (!conv.assignee_id && actor.type === 'user') await setAssignee(tx, tenantId, conv, actor.id, actor, 'tiếp quản', false);
  const aiWasOn = (await aiActiveByAccount(tx, [conv.channel_account_id]))(conv.channel_account_id);
  await systemLine(tx, tenantId, convId, `${await userName(tx, actor.id) || 'Nhân viên'} ${aiWasOn ? 'tiếp quản, AI tạm dừng' : 'nhận xử lý'}`, actor);
  await emit(tx, tenantId, conv, 'taken_over', actor);
  return { ok: true as const };
}

export async function returnToAi(tx: Tx, tenantId: string, convId: string, actor: Actor) {
  const conv = await loadConv(tx, convId);
  await tx.updateTable('conversations').set({ mode: 'ai', status: conv.status === 'closed' ? 'closed' : 'open', response_due_at: null, handoff_reason: null, waiting_since: null })
    .where('id', '=', convId).execute();
  await systemLine(tx, tenantId, convId, 'Trả lại cho AI', actor);
  await emit(tx, tenantId, conv, 'returned_to_ai', actor);
  return { ok: true as const };
}

/** Nhân viên vừa trả lời khách: hội thoại sang chế độ người, dừng đếm hạn, ghi lần phản hồi đầu. */
export async function onHumanReply(tx: Tx, tenantId: string, convId: string, actor: Actor, opts: { keepMode?: boolean } = {}, now = new Date()) {
  const conv = await loadConv(tx, convId);
  // Số liệu báo cáo: thời gian từ lúc khách chờ người đến lúc nhân viên trả lời, trả lời sau hạn thì tính một lần quá hạn
  const waited = conv.waiting_since ? Math.max(0, Math.round((now.getTime() - new Date(conv.waiting_since).getTime()) / 1000)) : null;
  const late = !!conv.response_due_at && now > new Date(conv.response_due_at);
  await tx.updateTable('conversations').set({
    // Duyệt nháp của AI không tính là tiếp quản: AI vẫn tiếp tục
    mode: opts.keepMode ? conv.mode : 'human', status: conv.status === 'pending' ? 'open' : conv.status, first_response_at: conv.first_response_at ?? now,
    response_due_at: null, sla_reminded_at: null, sla_escalated_at: null, waiting_since: null,
    ...(waited !== null ? {
      first_response_seconds: conv.first_response_seconds ?? waited,
      response_count: sql<number>`response_count + 1`, response_seconds_total: sql<number>`response_seconds_total + ${waited}`,
    } : {}),
    ...(late ? { sla_breaches: sql<number>`sla_breaches + 1` } : {}),
  }).where('id', '=', convId).execute();
  if (!conv.assignee_id && actor.type === 'user') await setAssignee(tx, tenantId, conv, actor.id, actor, 'trả lời khách', false);
}

// ---------- Đóng, mở lại (IB-10, Q3) ----------

export async function closeConversation(tx: Tx, tenantId: string, convId: string, actor: Actor, why = '') {
  const conv = await loadConv(tx, convId);
  if (conv.status === 'closed') return { ok: true as const };
  // Đóng khi khách còn chờ quá hạn: tính một lần quá hạn
  const overdue = !!conv.response_due_at && new Date() > new Date(conv.response_due_at);
  await tx.updateTable('conversations').set({ status: 'closed', closed_at: new Date(), closed_by: actor.type === 'user' ? actor.id : null, response_due_at: null, mode: 'ai', waiting_since: null,
    ...(overdue ? { sla_breaches: sql<number>`sla_breaches + 1` } : {}) })
    .where('id', '=', convId).execute();
  await systemLine(tx, tenantId, convId, `Đóng hội thoại${why ? ` (${why})` : ''}`, actor);
  await emit(tx, tenantId, conv, 'closed', actor);
  return { ok: true as const };
}

export async function reopenConversation(tx: Tx, tenantId: string, convId: string, actor: Actor, why = '') {
  const conv = await loadConv(tx, convId);
  if (conv.status !== 'closed') return { ok: true as const };
  await tx.updateTable('conversations').set({ status: 'open', closed_at: null, closed_by: null }).where('id', '=', convId).execute();
  await systemLine(tx, tenantId, convId, `Mở lại hội thoại${why ? ` (${why})` : ''}`, actor);
  await emit(tx, tenantId, conv, 'reopened', actor);
  return { ok: true as const };
}

/** Hội thoại đã đóng gần nhất còn trong hạn mở lại (Q3) của khách trên đúng tài khoản kênh. */
export async function reopenableConversation(tx: Tx, p: { contactId: string; channel: string; accountId: string | null; branchId?: string | null }, now = new Date()) {
  const s = await getInboxSettings(tx, p.branchId);
  if (!s.reopenDays) return null;
  let q = tx.selectFrom('conversations').selectAll().where('contact_id', '=', p.contactId).where('channel', '=', p.channel).where('status', '=', 'closed')
    .where('closed_at', '>=', new Date(now.getTime() - s.reopenDays * 86_400_000));
  q = p.accountId ? q.where('channel_account_id', '=', p.accountId) : q.where('channel_account_id', 'is', null);
  return (await q.orderBy('closed_at', 'desc').executeTakeFirst()) ?? null;
}

// ---------- Ghi chú nội bộ có @ (IB-07, I07) ----------

export const NoteInput = z.object({
  text: z.string().trim().min(1, 'Nhập nội dung ghi chú').max(4000),
  mentions: z.array(z.string().uuid()).max(20).default([]),
});

/** Ghi chú trong luồng chat, khách không thấy: không bao giờ phát sự kiện gửi (I07). */
export async function addNote(tx: Tx, tenantId: string, convId: string, raw: unknown, actor: Actor) {
  const b = NoteInput.parse(raw);
  const conv = await loadConv(tx, convId);
  const mentions = [...new Set(b.mentions)].filter((u) => u !== actor.id);
  const id = newId();
  await tx.insertInto('messages').values({
    tenant_id: tenantId, id, conversation_id: convId, direction: 'out', sender_type: 'user', sender_id: actor.id, text: b.text, external_id: null,
    status: 'internal', kind: 'note', mentions,
  }).execute();
  if (mentions.length) {
    const c = await tx.selectFrom('contacts').select('full_name').where('id', '=', conv.contact_id).executeTakeFirst();
    await notifyUsers(tx, tenantId, mentions, { title: `${await userName(tx, actor.id)} nhắc bạn trong hội thoại với ${c?.full_name ?? 'khách'}`, body: b.text.slice(0, 300), link: link(convId) });
  }
  await emit(tx, tenantId, conv, 'note', actor);
  return { messageId: id };
}

// ---------- Đã đọc (IB-03) ----------

export async function markConversationRead(tx: Tx, tenantId: string, convId: string, userId: string, at = new Date()) {
  await tx.insertInto('conversation_reads').values({ tenant_id: tenantId, conversation_id: convId, user_id: userId, last_read_at: at })
    .onConflict((oc) => oc.columns(['tenant_id', 'conversation_id', 'user_id']).doUpdateSet({ last_read_at: at })).execute();
  return { ok: true as const };
}

// ---------- Nhãn (IB-08) ----------

export const LABEL_COLORS = ['blue', 'green', 'gold', 'orange', 'red', 'magenta', 'purple', 'cyan', 'geekblue', 'lime', 'volcano', 'default'] as const;
export const LabelInput = z.object({
  name: z.string().trim().min(1, 'Nhập tên nhãn').max(40),
  color: z.enum(LABEL_COLORS).default('blue'),
  position: z.number().int().min(0).max(1000).optional(),
  active: z.boolean().optional(),
});

export async function listLabels(tx: Tx, includeInactive = false) {
  let q = tx.selectFrom('inbox_labels').select(['id', 'name', 'color', 'position', 'active']);
  if (!includeInactive) q = q.where('active', '=', true);
  return q.orderBy('position').orderBy('name').execute();
}

export async function saveLabel(tx: Tx, tenantId: string, id: string | null, raw: unknown, actor: Actor) {
  const b = id ? LabelInput.partial().parse(raw) : LabelInput.parse(raw);
  const dup = b.name ? await tx.selectFrom('inbox_labels').select('id').where(sql`lower(name)`, '=', b.name.toLowerCase()).executeTakeFirst() : undefined;
  if (dup && dup.id !== id) throw invalid(`Đã có nhãn "${b.name}"`);
  let row;
  if (id) {
    row = await tx.updateTable('inbox_labels').set(b).where('id', '=', id).returning(['id', 'name', 'color', 'position', 'active']).executeTakeFirst();
    if (!row) throw notFound('nhãn');
  } else {
    row = await tx.insertInto('inbox_labels').values({ tenant_id: tenantId, id: newId(), name: b.name!, color: b.color ?? 'blue', position: b.position ?? 0 })
      .returning(['id', 'name', 'color', 'position', 'active']).executeTakeFirstOrThrow();
  }
  await audit(tx, tenantId, actor, id ? 'inbox.label.update' : 'inbox.label.create', 'inbox_labels', row.id, null, b);
  return row;
}

/** Gắn đúng bộ nhãn cho hội thoại (thay toàn bộ). */
export async function setConversationLabels(tx: Tx, tenantId: string, convId: string, labelIds: string[], actor: Actor) {
  const conv = await loadConv(tx, convId);
  const ids = [...new Set(z.array(z.string().uuid()).max(20).parse(labelIds))];
  if (ids.length) {
    const found = await tx.selectFrom('inbox_labels').select('id').where('id', 'in', ids).execute();
    if (found.length !== ids.length) throw notFound('nhãn');
  }
  await tx.deleteFrom('conversation_labels').where('conversation_id', '=', convId).execute();
  if (ids.length) await tx.insertInto('conversation_labels').values(ids.map((label_id) => ({ tenant_id: tenantId, conversation_id: convId, label_id }))).execute();
  await emit(tx, tenantId, conv, 'labels', actor, { labelIds: ids });
  return { ok: true as const };
}

// ---------- Trả lời mẫu (IB-06) ----------

export const CannedInput = z.object({
  title: z.string().trim().min(1, 'Nhập tiêu đề').max(100),
  shortcut: z.string().trim().min(1, 'Nhập phím tắt').max(30).regex(/^[\p{L}\p{N}_-]+$/u, 'Phím tắt chỉ gồm chữ, số, gạch'),
  body: z.string().trim().min(1, 'Nhập nội dung').max(4000),
  scope: z.enum(['shared', 'personal']).default('shared'),
  branchId: z.string().uuid().nullable().optional(),
});
/** Biến dùng được trong mẫu */
export const CANNED_VARIABLES = ['ten_khach', 'ten_nhan_vien', 'ten_cua_hang', 'link_thanh_toan'] as const;

/** Mẫu chung của cửa hàng (và của chi nhánh mình) cộng mẫu cá nhân của người xem. */
export async function listCanned(tx: Tx, userId: string, branchId?: string | null) {
  return tx.selectFrom('canned_responses').select(['id', 'title', 'shortcut', 'body', 'scope', 'owner_id', 'branch_id', 'updated_at'])
    .where((eb) => eb.or([
      eb.and([eb('scope', '=', 'shared'), eb.or([eb('branch_id', 'is', null), ...(branchId ? [eb('branch_id', '=', branchId)] : [])])]),
      eb.and([eb('scope', '=', 'personal'), eb('owner_id', '=', userId)]),
    ])).orderBy('shortcut').execute();
}

/** Lưu mẫu: mẫu chung cần quyền cấu hình (kiểm ở controller); mẫu cá nhân chỉ chủ của mẫu sửa được. */
export async function saveCanned(tx: Tx, tenantId: string, id: string | null, raw: unknown, actor: Actor, canManageShared: boolean) {
  const b = CannedInput.parse(raw);
  if (b.scope === 'shared' && !canManageShared) throw invalid('Chỉ quản lý tạo, sửa mẫu dùng chung; bạn có thể lưu thành mẫu cá nhân');
  if (id) {
    const cur = await tx.selectFrom('canned_responses').select(['id', 'scope', 'owner_id']).where('id', '=', id).executeTakeFirst();
    if (!cur) throw notFound('mẫu trả lời');
    if (cur.scope === 'personal' && cur.owner_id !== actor.id) throw notFound('mẫu trả lời');
    if (cur.scope === 'shared' && !canManageShared) throw invalid('Chỉ quản lý sửa được mẫu dùng chung');
  }
  const values = { title: b.title, shortcut: b.shortcut, body: b.body, scope: b.scope, owner_id: b.scope === 'personal' ? actor.id : null, branch_id: b.scope === 'shared' ? b.branchId ?? null : null, updated_at: new Date() };
  const row = id
    ? await tx.updateTable('canned_responses').set(values).where('id', '=', id).returningAll().executeTakeFirstOrThrow()
    : await tx.insertInto('canned_responses').values({ tenant_id: tenantId, id: newId(), created_by: actor.id, ...values }).returningAll().executeTakeFirstOrThrow();
  await audit(tx, tenantId, actor, id ? 'inbox.canned.update' : 'inbox.canned.create', 'canned_responses', row.id, null, { title: b.title, shortcut: b.shortcut, scope: b.scope });
  return row;
}

export async function deleteCanned(tx: Tx, tenantId: string, id: string, actor: Actor, canManageShared: boolean) {
  const cur = await tx.selectFrom('canned_responses').select(['id', 'scope', 'owner_id', 'title']).where('id', '=', id).executeTakeFirst();
  if (!cur || (cur.scope === 'personal' && cur.owner_id !== actor.id)) throw notFound('mẫu trả lời');
  if (cur.scope === 'shared' && !canManageShared) throw invalid('Chỉ quản lý xóa được mẫu dùng chung');
  await tx.deleteFrom('canned_responses').where('id', '=', id).execute();
  await audit(tx, tenantId, actor, 'inbox.canned.delete', 'canned_responses', id, { title: cur.title }, null);
  return { ok: true as const };
}

/** Điền biến của mẫu theo hội thoại: tên khách, tên nhân viên, tên cửa hàng, link thanh toán của đơn đang chờ trả. */
export async function renderCanned(tx: Tx, convId: string, body: string, userId: string) {
  const conv = await loadConv(tx, convId);
  const vars: Record<string, string> = {};
  const need = (k: string) => body.includes(`{${k}}`);
  if (need('ten_khach')) vars.ten_khach = (await tx.selectFrom('contacts').select('full_name').where('id', '=', conv.contact_id).executeTakeFirst())?.full_name ?? '';
  if (need('ten_nhan_vien')) vars.ten_nhan_vien = await userName(tx, userId);
  if (need('ten_cua_hang')) vars.ten_cua_hang = (await tx.selectFrom('tenants').select('name').executeTakeFirst())?.name ?? '';
  if (need('link_thanh_toan')) {
    const pr = await tx.selectFrom('payment_requests').innerJoin('orders', 'orders.id', 'payment_requests.order_id').select(['payment_requests.pay_url'])
      .where('orders.contact_id', '=', conv.contact_id).where('payment_requests.status', '=', 'pending').where('payment_requests.pay_url', 'is not', null)
      .orderBy('payment_requests.created_at', 'desc').executeTakeFirst();
    vars.link_thanh_toan = pr?.pay_url ?? '';
  }
  // Trường tùy chỉnh của khách: {khach.ma_truong} (không nhạy cảm)
  if (body.includes(`{${CONTACT_PARAM_PREFIX}`)) Object.assign(vars, await contactCustomParams(tx, conv.contact_id));
  const missing: string[] = [];
  const text = body.replace(/\{([a-z_]+(?:\.[a-z0-9_]+)?)\}/g, (m, k: string) => {
    if (k.startsWith(CONTACT_PARAM_PREFIX)) return vars[k] ?? '';
    if (!(CANNED_VARIABLES as readonly string[]).includes(k)) return m;
    if (!vars[k]) missing.push(k);
    return vars[k] ?? '';
  });
  return { text, missing };
}

// ---------- Danh sách hội thoại có lọc (IB-03, I02) ----------

export const InboxQuery = z.object({
  tab: z.enum(['mine', 'unassigned', 'all']).default('all'),
  status: z.enum(['open', 'pending', 'closed', 'active']).default('active'),
  channel: z.string().max(20).optional(),
  accountId: z.string().uuid().optional(),
  assigneeId: z.string().uuid().optional(),
  labelId: z.string().uuid().optional(),
  unread: z.coerce.boolean().optional(),
  overdue: z.coerce.boolean().optional(),
  q: z.string().trim().max(100).optional(),
  before: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export type InboxQuery = z.infer<typeof InboxQuery>;

/**
 * Phạm vi hộp thư (I02): khách trong phạm vi dữ liệu (M1) cộng hội thoại chưa giao của chi nhánh mình,
 * cộng hội thoại đang giao cho chính mình.
 */
export function inboxScope(a: DataAccess | undefined) {
  return (eb: any) => {
    if (!a || a.scope === 'all') return eb.lit(true);
    const parts = [contactScope(a)(eb), eb('conversations.assignee_id', '=', a.userId)];
    if (a.branchId) parts.push(eb.and([eb('conversations.assignee_id', 'is', null), eb('conversations.branch_id', '=', a.branchId)]));
    // R1: khách mới chưa ai phụ trách, hội thoại chưa giao: nhân viên (cùng chi nhánh, hoặc hội thoại chưa gắn chi nhánh) thấy và tự nhận được
    parts.push(eb.and([
      eb('conversations.assignee_id', 'is', null), eb('contacts.owner_id', 'is', null), eb('conversations.status', '!=', 'closed'),
      ...(a.branchId ? [eb.or([eb('conversations.branch_id', 'is', null), eb('conversations.branch_id', '=', a.branchId)])] : []),
    ]));
    return eb.or(parts);
  };
}

/**
 * R2: AI có thật sự trả lời các hội thoại này không (agent bán hàng không tắt và kênh bật AI).
 * Hội thoại mode 'ai' mà AI không chạy thì giao diện hiện "Chờ nhân viên" thay vì "AI".
 */
export async function aiActiveByAccount(tx: Tx, accountIds: (string | null)[]): Promise<(accountId: string | null) => boolean> {
  const cfg = await tx.selectFrom('agent_configs').select('autonomy').where('agent_key', '=', 'sales_chat').executeTakeFirst();
  const agentOn = !!cfg && cfg.autonomy !== 'off';
  const ids = [...new Set(accountIds.filter((x): x is string => !!x))];
  const accs = agentOn && ids.length ? await tx.selectFrom('channel_accounts').select(['id', 'settings']).where('id', 'in', ids).execute() : [];
  const off = new Set(accs.filter((a) => !channelSettings(a.settings).aiEnabled).map((a) => a.id));
  return (accountId) => agentOn && !(accountId && off.has(accountId));
}

const unreadExpr = (userId: string) => sql<number>`(select count(*)::int from messages m where m.conversation_id = conversations.id and m.direction = 'in'
  and m.created_at > coalesce((select r.last_read_at from conversation_reads r where r.conversation_id = conversations.id and r.user_id = ${userId}), 'epoch'::timestamptz))`;

export async function listInbox(tx: Tx, raw: unknown, userId: string, access?: DataAccess) {
  const f = InboxQuery.parse(raw);
  let q = tx.selectFrom('conversations').innerJoin('contacts', 'contacts.id', 'conversations.contact_id')
    .leftJoin('channel_accounts', 'channel_accounts.id', 'conversations.channel_account_id')
    .leftJoin('users as assignee', 'assignee.id', 'conversations.assignee_id')
    .select([
      'conversations.id', 'conversations.channel', 'conversations.status', 'conversations.mode', 'conversations.last_message_at', 'conversations.assignee_id',
      'conversations.response_due_at', 'conversations.branch_id', 'conversations.handoff_reason', 'conversations.channel_account_id',
      'contacts.id as contact_id', 'contacts.full_name', 'contacts.phone', 'channel_accounts.name as account_name', 'assignee.full_name as assignee_name',
      unreadExpr(userId).as('unread'),
      sql<string>`(select coalesce(nullif(m.text, ''), '[' || m.kind || ']') from messages m where m.conversation_id = conversations.id and m.kind not in ('note', 'system') and m.status <> 'draft' order by m.created_at desc limit 1)`.as('preview'),
    ])
    .where(inboxScope(access));
  if (f.status === 'active') q = q.where('conversations.status', '!=', 'closed');
  else q = q.where('conversations.status', '=', f.status);
  if (f.tab === 'mine') q = q.where('conversations.assignee_id', '=', userId);
  if (f.tab === 'unassigned') q = q.where('conversations.assignee_id', 'is', null);
  if (f.channel) q = q.where('conversations.channel', '=', f.channel);
  if (f.accountId) q = q.where('conversations.channel_account_id', '=', f.accountId);
  if (f.assigneeId) q = q.where('conversations.assignee_id', '=', f.assigneeId);
  if (f.labelId) q = q.where((eb) => eb.exists(eb.selectFrom('conversation_labels').select('conversation_labels.label_id')
    .whereRef('conversation_labels.conversation_id', '=', 'conversations.id').where('conversation_labels.label_id', '=', f.labelId!)));
  if (f.unread) q = q.where(sql<boolean>`${unreadExpr(userId)} > 0`);
  if (f.overdue) q = q.where('conversations.response_due_at', '<=', new Date());
  if (f.q) {
    const like = `%${f.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    const digits = f.q.replace(/\D/g, '');
    q = q.where((eb) => eb.or([
      contactSearch(f.q!)(eb),
      ...(digits.length >= 3 ? [eb('contacts.phone', 'like', `%${digits.replace(/^0/, '')}%`)] : []),
      eb.exists(eb.selectFrom('messages').select('messages.id').whereRef('messages.conversation_id', '=', 'conversations.id').where('messages.text', 'ilike', like)),
    ]));
  }
  if (f.before) q = q.where('conversations.last_message_at', '<', new Date(f.before));
  const rows = await q.orderBy('conversations.last_message_at', 'desc').limit(f.limit + 1).execute();
  const items = rows.slice(0, f.limit);
  const labels = items.length ? await tx.selectFrom('conversation_labels').innerJoin('inbox_labels', 'inbox_labels.id', 'conversation_labels.label_id')
    .select(['conversation_labels.conversation_id', 'inbox_labels.id', 'inbox_labels.name', 'inbox_labels.color'])
    .where('conversation_labels.conversation_id', 'in', items.map((r) => r.id)).execute() : [];
  const aiOn = await aiActiveByAccount(tx, items.map((r) => r.channel_account_id));
  return {
    items: items.map((r) => ({ ...r, ai_active: aiOn(r.channel_account_id), unread: Number(r.unread), labels: labels.filter((l) => l.conversation_id === r.id).map(({ id, name, color }) => ({ id, name, color })) })),
    nextBefore: rows.length > f.limit ? (items[items.length - 1]!.last_message_at as Date).toISOString() : null,
  };
}

/** Số hội thoại có tin chưa đọc của người xem (badge trên menu): hội thoại của mình và chưa giao trong phạm vi. */
export async function inboxCounts(tx: Tx, userId: string, access?: DataAccess) {
  const base = tx.selectFrom('conversations').innerJoin('contacts', 'contacts.id', 'conversations.contact_id')
    .where(inboxScope(access)).where('conversations.status', '!=', 'closed');
  const r = await base.select([
    sql<number>`count(*) filter (where conversations.assignee_id = ${userId} and ${unreadExpr(userId)} > 0)::int`.as('mine_unread'),
    sql<number>`count(*) filter (where conversations.assignee_id is null)::int`.as('unassigned'),
    sql<number>`count(*) filter (where conversations.response_due_at <= now())::int`.as('overdue'),
  ]).executeTakeFirstOrThrow();
  return { mineUnread: Number(r.mine_unread), unassigned: Number(r.unassigned), overdue: Number(r.overdue) };
}

// ---------- Quét định kỳ: nhắc SLA, tự đóng, tự trả lại AI ----------

const SYSTEM: Actor = { type: 'system', id: 'inbox-sweeper' };

export async function sweepInbox(tx: Tx, tenantId: string, now = new Date()) {
  let reminded = 0, escalated = 0, closed = 0, returned = 0;
  const cache = new Map<string, InboxSettings>();
  const settingsOf = async (b: string | null | undefined) => {
    const k = b ?? '';
    if (!cache.has(k)) cache.set(k, await getInboxSettings(tx, b));
    return cache.get(k)!;
  };
  // 1) Quá hạn phản hồi: nhắc người phụ trách một lần, quá N lần thời hạn thì nhắc trưởng nhóm/quản lý
  const overdue = await tx.selectFrom('conversations as c').innerJoin('contacts as k', 'k.id', 'c.contact_id')
    .select(['c.id', 'c.contact_id', 'c.channel', 'c.branch_id', 'c.assignee_id', 'c.response_due_at', 'c.sla_reminded_at', 'c.sla_escalated_at', 'c.first_response_at', 'c.last_inbound_at', 'k.full_name'])
    .where('c.status', '!=', 'closed').where('c.response_due_at', '<=', now).limit(500).execute();
  for (const c of overdue) {
    const s = await settingsOf(c.branch_id);
    const due = new Date(c.response_due_at!);
    const start = c.last_inbound_at ? new Date(c.last_inbound_at) : due;
    const span = Math.max(due.getTime() - start.getTime(), 60_000);
    if (!c.sla_reminded_at) {
      const to = c.assignee_id && s.sla.remindAssignee ? [c.assignee_id] : await leadersFor(tx, c.branch_id, null);
      await notifyUsers(tx, tenantId, to, { title: `Khách ${c.full_name} đang chờ trả lời`, body: 'Quá hạn phản hồi', link: link(c.id) });
      await tx.updateTable('conversations').set({ sla_reminded_at: now }).where('id', '=', c.id).execute();
      reminded++;
    } else if (!c.sla_escalated_at && now.getTime() - start.getTime() >= span * s.sla.escalateMultiplier) {
      const to = await leadersFor(tx, c.branch_id, c.assignee_id);
      if (s.sla.escalateManagers) to.push(...await usersWithRole(tx, 'manager'));
      await notifyUsers(tx, tenantId, to, { title: `Khách ${c.full_name} chờ quá lâu`, body: c.assignee_id ? `Đang giao ${await userName(tx, c.assignee_id)}` : 'Chưa ai nhận', link: link(c.id) });
      await tx.updateTable('conversations').set({ sla_escalated_at: now }).where('id', '=', c.id).execute();
      await enqueue(tx, Topics.ConversationUpdated, createEvent({ type: Topics.ConversationUpdated, tenantId, actor: SYSTEM, key: conversationKey(tenantId, c.id), data: { conversationId: c.id, contactId: c.contact_id, change: 'sla_breached' } }));
      escalated++;
    }
  }
  // 2) Tự trả lại AI khi nhân viên tiếp quản mà không trả lời trong N phút (mặc định tắt)
  const human = await tx.selectFrom('conversations').select(['id', 'branch_id', 'last_human_reply_at', 'last_inbound_at']).where('mode', '=', 'human').where('status', '!=', 'closed').limit(500).execute();
  for (const c of human) {
    const s = await settingsOf(c.branch_id);
    if (!s.autoReturnToAiMinutes || !c.last_inbound_at) continue;
    const lastHuman = c.last_human_reply_at ? new Date(c.last_human_reply_at).getTime() : 0;
    const waiting = new Date(c.last_inbound_at).getTime();
    if (waiting > lastHuman && now.getTime() - waiting >= s.autoReturnToAiMinutes * 60_000) { await returnToAi(tx, tenantId, c.id, SYSTEM); returned++; }
  }
  // 3) Tự đóng hội thoại im lặng quá N giờ
  const idle = await tx.selectFrom('conversations').select(['id', 'branch_id', 'last_message_at']).where('status', '!=', 'closed').where('last_message_at', '<', new Date(now.getTime() - 3_600_000)).limit(1000).execute();
  for (const c of idle) {
    const s = await settingsOf(c.branch_id);
    if (!s.autoCloseHours || !c.last_message_at) continue;
    if (now.getTime() - new Date(c.last_message_at).getTime() >= s.autoCloseHours * 3_600_000) { await closeConversation(tx, tenantId, c.id, SYSTEM, `không ai nhắn ${s.autoCloseHours} giờ`); closed++; }
  }
  return { reminded, escalated, closed, returned };
}

/** Trưởng nhóm của người phụ trách; chưa ai nhận thì quản lý (và chủ nếu không có quản lý). */
export async function leadersFor(tx: Tx, branchId: string | null | undefined, assigneeId: string | null) {
  const out: string[] = [];
  if (assigneeId) {
    const l = await tx.selectFrom('users as u').innerJoin('teams as t', 't.id', 'u.team_id').select('t.leader_id').where('u.id', '=', assigneeId).executeTakeFirst();
    if (l?.leader_id) out.push(l.leader_id);
  }
  if (!out.length) {
    let q = tx.selectFrom('users').select('id').where('role', '=', 'manager').where('status', 'not in', ACTIVE_EXCLUDED);
    if (branchId) q = q.where((eb) => eb.or([eb('branch_id', '=', branchId), eb('branch_id', 'is', null)]));
    out.push(...(await q.execute()).map((u) => u.id));
  }
  if (!out.length) out.push(...await usersWithRole(tx, 'owner'));
  return out;
}
