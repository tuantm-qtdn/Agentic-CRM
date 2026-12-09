import { contactScope, type DataAccess } from './scope';
import { conversationKey, createEvent, Topics, type Actor, type ChannelKind } from '@crm/contracts';
import { newId, sql, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { addIdentity, addTimeline, findOrCreateByIdentity } from './contacts';
import { normalizeVnPhone } from './phone';
import { invalid, notFound } from './errors';
import { json } from './json';
import { CHANNEL_NAME, channelSettings, sendWindow } from './channels';
import { z } from 'zod';
import { createTask } from './tasks';
import { autoAssignConversation, onHumanReply, reopenableConversation, startResponseClock } from './inbox';
import { outOfHoursReply } from './inbox-ai';
import { CONSENT_CHANNELS, isOptOutText, withdrawMarketing, type ConsentChannel } from './consent';

export const MESSAGE_KINDS = ['text', 'image', 'file', 'sticker', 'location', 'video', 'audio'] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];
export const MessageAttachment = z.object({
  type: z.enum(MESSAGE_KINDS),
  url: z.string().url().max(2000).optional(),
  name: z.string().max(255).optional(),
  size: z.number().int().min(0).optional(),
  mime: z.string().max(120).optional(),
  thumbnail: z.string().url().max(2000).optional(),
  lat: z.number().optional(), lng: z.number().optional(),
  /** Tệp nhân viên tải lên (kho tệp của CRM); url là link công khai có chữ ký cho kênh tải về */
  attachmentId: z.string().uuid().optional(),
  /** M12c: mã tệp của kênh (WhatsApp, Telegram) chờ worker tải về; lỗi tải thì có error để hiện "thử lại" */
  mediaId: z.string().max(500).optional(),
  error: z.string().max(300).optional(),
});
export type MessageAttachment = z.infer<typeof MessageAttachment>;

/** Nội dung hiển thị ngắn của tin có tệp (danh sách hội thoại, dòng thời gian khách). */
export function messagePreview(m: { text: string; kind?: string | null }) {
  if (m.text) return m.text;
  return ({ image: '[Hình ảnh]', file: '[Tệp]', sticker: '[Sticker]', location: '[Vị trí]', video: '[Video]', audio: '[Ghi âm]' } as Record<string, string>)[m.kind ?? ''] ?? '';
}

/**
 * Ghi tin nhắn đến từ kênh: ghép khách, tìm hội thoại mở của khách trên đúng tài khoản kênh (I01), phát MessageReceived.
 * Tin trùng (kênh gửi lại webhook) theo mã tin của kênh thì bỏ qua (I06).
 */
/** SĐT dạng lưu trong CRM: số Việt Nam về dạng 0xxxxxxxxx, số nước ngoài giữ dạng +mã nước. */
const phoneKey = (raw: string) => normalizeVnPhone(raw) ?? (/^\+\d{8,15}$/.test(raw) ? raw : null);

/** Kênh lần đầu thấy khách nhưng SĐT đã có trong CRM: gắn định danh kênh vào hồ sơ đó (không tạo trùng). */
async function linkChannelByPhone(tx: Tx, tenantId: string, channel: string, externalUserId: string, phone?: string) {
  const key = phone ? phoneKey(phone) : null;
  if (!key) return;
  const known = await tx.selectFrom('contact_identities').select('id').where('kind', '=', channel).where('value', '=', externalUserId).executeTakeFirst();
  if (known) return;
  const byPhone = await tx.selectFrom('contact_identities').select('contact_id').where('kind', '=', 'phone').where('value', '=', key).executeTakeFirst()
    ?? await tx.selectFrom('contacts').select('id as contact_id').where('phone', '=', key).executeTakeFirst();
  if (byPhone) await addIdentity(tx, tenantId, byPhone.contact_id, channel, externalUserId);
}

async function rememberPhone(tx: Tx, tenantId: string, contactId: string, phone: string) {
  const key = phoneKey(phone);
  if (!key) return;
  await addIdentity(tx, tenantId, contactId, 'phone', key);
  if (normalizeVnPhone(key)) await tx.updateTable('contacts').set({ phone: key }).where('id', '=', contactId).where('phone', 'is', null).execute();
}

export async function recordInbound(tx: Tx, tenantId: string, p: {
  channel: ChannelKind; externalUserId: string; externalMessageId: string; text: string; displayName?: string;
  accountExternalId?: string; kind?: MessageKind; attachments?: MessageAttachment[]; at?: string;
  /** SĐT kênh cho biết (WhatsApp): ghép vào khách đã có cùng SĐT thay vì tạo hồ sơ mới */
  phone?: string;
}) {
  const actor: Actor = { type: 'integration', id: p.channel };
  const dup = await tx.selectFrom('messages').innerJoin('conversations', 'conversations.id', 'messages.conversation_id')
    .select(['messages.id', 'messages.conversation_id', 'conversations.contact_id'])
    .where('messages.external_id', '=', p.externalMessageId).where('messages.direction', '=', 'in').executeTakeFirst();
  if (dup) return { conversationId: dup.conversation_id, contactId: dup.contact_id, messageId: dup.id, optedOut: false, duplicate: true };

  const account = p.accountExternalId
    ? await tx.selectFrom('channel_accounts').select(['id', 'branch_id', 'status']).where('channel', '=', p.channel).where('external_id', '=', p.accountExternalId).executeTakeFirst()
    : undefined;
  await linkChannelByPhone(tx, tenantId, p.channel, p.externalUserId, p.phone);
  const { contactId, created } = await findOrCreateByIdentity(tx, tenantId, p.channel, p.externalUserId, p.displayName, actor);
  if (created && p.phone) await rememberPhone(tx, tenantId, contactId, p.phone);
  // Khách mới từ kênh của chi nhánh nào thì thuộc chi nhánh đó (phạm vi dữ liệu M1)
  if (created && account?.branch_id) await tx.updateTable('contacts').set({ branch_id: account.branch_id }).where('id', '=', contactId).execute();
  const now = new Date();
  // Meta có thể gửi lại webhook trễ hoặc gửi các sự kiện sai thứ tự.
  const usesProviderTime = !!account && ['messenger', 'instagram', 'whatsapp'].includes(p.channel);
  const providerTime = usesProviderTime && p.at ? Date.parse(p.at) : NaN;
  const inboundAt = Number.isFinite(providerTime) ? new Date(Math.min(providerTime, now.getTime())) : now;
  let q = tx.selectFrom('conversations').selectAll().where('contact_id', '=', contactId).where('channel', '=', p.channel).where('status', '!=', 'closed');
  q = account ? q.where('channel_account_id', '=', account.id) : q.where('channel_account_id', 'is', null);
  let conv = await q.orderBy('created_at', 'desc').executeTakeFirst();
  let isNew = false;
  if (!conv) {
    // Q3: khách nhắn lại trong hạn thì mở lại hội thoại vừa đóng, quá hạn thì tạo mới
    const old = await reopenableConversation(tx, { contactId, channel: p.channel, accountId: account?.id ?? null, branchId: account?.branch_id }, now);
    if (old) {
      await tx.updateTable('conversations').set({ status: 'open', closed_at: null, closed_by: null }).where('id', '=', old.id).execute();
      await tx.insertInto('messages').values({ tenant_id: tenantId, id: newId(), conversation_id: old.id, direction: 'out', sender_type: 'system', sender_id: actor.id, text: 'Khách nhắn lại, mở lại hội thoại', external_id: null, status: 'internal', kind: 'system' }).execute();
      conv = { ...old, status: 'open', closed_at: null };
    }
  }
  if (!conv) {
    isNew = true;
    conv = await tx.insertInto('conversations').values({
      tenant_id: tenantId, id: newId(), contact_id: contactId, channel: p.channel, channel_account_id: account?.id ?? null, branch_id: account?.branch_id ?? null,
      assignee_id: null, last_human_reply_at: null, last_message_at: now, last_inbound_at: inboundAt,
    }).returningAll().executeTakeFirstOrThrow();
  } else {
    await tx.updateTable('conversations').set({
      last_message_at: now, last_inbound_at: sql<Date>`greatest(last_inbound_at, ${inboundAt})`,
    }).where('id', '=', conv.id).execute();
  }
  const messageId = newId();
  const kind = p.kind ?? p.attachments?.[0]?.type ?? 'text';
  const inserted = await tx.insertInto('messages').values({
    tenant_id: tenantId, id: messageId, conversation_id: conv.id, direction: 'in', sender_type: 'contact', sender_id: p.externalUserId, text: p.text,
    external_id: p.externalMessageId, kind, attachments: json(p.attachments ?? []),
  }).onConflict((oc) => oc.columns(['tenant_id', 'external_id']).where('direction', '=', 'in').where('external_id', 'is not', null).doNothing()).returning('id').executeTakeFirst();
  if (!inserted) return { conversationId: conv.id, contactId, messageId, optedOut: false, duplicate: true };
  // Hộp thư (M4 bước 2): giao người cho hội thoại mới; cần người thì đếm hạn phản hồi
  if (isNew || !conv.assignee_id) await autoAssignConversation(tx, tenantId, conv.id, actor);
  const needsHuman = conv.mode === 'human' || conv.status === 'pending' || !(await aiActive(tx, account?.id ?? null));
  if (needsHuman) await startResponseClock(tx, conv, now);
  // Ngoài giờ làm việc mà không có AI trả lời: báo khách giờ mở cửa (mỗi hội thoại tối đa một lần trong N giờ)
  const ooh = await outOfHoursReply(tx, conv, needsHuman, now);
  const lastInboundAt = conv.last_inbound_at && conv.last_inbound_at > inboundAt ? conv.last_inbound_at : inboundAt;
  if (ooh && (await conversationWindow(tx, { ...conv, last_inbound_at: lastInboundAt }, false)).open) {
    await requestReply(tx, tenantId, conv.id, ooh, { type: 'system', id: 'out-of-hours' });
  }
  await enqueue(tx, Topics.MessageReceived, createEvent({
    type: Topics.MessageReceived, tenantId, actor, key: conversationKey(tenantId, conv.id),
    data: { conversationId: conv.id, contactId, messageId, channel: p.channel, text: messagePreview({ text: p.text, kind }) },
  }));
  // Khách nhắn "HỦY"/"STOP": rút đồng ý chăm sóc, quảng cáo ở kênh này ngay (M13-01)
  const optedOut = isOptOutText(p.text) && (CONSENT_CHANNELS as readonly string[]).includes(p.channel);
  if (optedOut) await withdrawMarketing(tx, tenantId, contactId, p.channel as ConsentChannel, 'keyword', actor, { messageId, text: p.text });
  return { conversationId: conv.id, contactId, messageId, optedOut, duplicate: false };
}

/** AI có trả lời trên kênh này không (bật AI ở kênh và agent bán hàng không tắt). Tắt thì mọi tin cần người. */
export async function aiActive(tx: Tx, accountId: string | null) {
  if (accountId) {
    const acc = await tx.selectFrom('channel_accounts').select('settings').where('id', '=', accountId).executeTakeFirst();
    if (acc && !channelSettings(acc.settings).aiEnabled) return false;
  }
  const cfg = await tx.selectFrom('agent_configs').select('autonomy').where('agent_key', '=', 'sales_chat').executeTakeFirst();
  return !!cfg && cfg.autonomy !== 'off';
}

/** Khách đã xem tin: theo danh sách mã tin (Zalo) hoặc mốc thời gian (Messenger). */
export async function markSeen(tx: Tx, p: { channel: string; externalUserId: string; externalMessageIds: string[]; at: string; channelAccountId?: string }) {
  const ident = await tx.selectFrom('contact_identities').select('contact_id').where('kind', '=', p.channel).where('value', '=', p.externalUserId).executeTakeFirst();
  if (!ident) return 0;
  let convs = tx.selectFrom('conversations').select('id').where('contact_id', '=', ident.contact_id).where('channel', '=', p.channel);
  if (p.channelAccountId) convs = convs.where('channel_account_id', '=', p.channelAccountId);
  let u = tx.updateTable('messages').set({ status: 'seen', seen_at: new Date(p.at) })
    .where('direction', '=', 'out').where('status', '=', 'sent').where('conversation_id', 'in', convs);
  u = p.externalMessageIds.length ? u.where('external_id', 'in', p.externalMessageIds) : u.where('sent_at', '<=', new Date(p.at));
  const r = await u.executeTakeFirst();
  return Number(r.numUpdatedRows ?? 0);
}

/** Cửa sổ gửi hiện tại của hội thoại (I03): màn hình khóa ô nhập khi hết. */
export async function conversationWindow(tx: Tx, conv: { id: string; channel: string; channel_account_id: string | null; last_inbound_at?: Date | null }, byHuman: boolean) {
  const acc = conv.channel_account_id ? await tx.selectFrom('channel_accounts').select('settings').where('id', '=', conv.channel_account_id).executeTakeFirst() : undefined;
  let lastIn = conv.last_inbound_at ?? null;
  if (!lastIn) lastIn = (await tx.selectFrom('messages').select('created_at').where('conversation_id', '=', conv.id).where('direction', '=', 'in').orderBy('created_at', 'desc').executeTakeFirst())?.created_at ?? null;
  return sendWindow({ channel: conv.channel, lastInboundAt: lastIn, settings: channelSettings(acc?.settings), byHuman });
}

export const ReplyInput = z.object({
  text: z.string().trim().max(4000).default(''),
  attachments: z.array(MessageAttachment).max(10).optional(),
}).refine((v) => v.text.length > 0 || (v.attachments?.length ?? 0) > 0, 'Nhập nội dung hoặc đính kèm tệp');

/** Yêu cầu gửi tin (từ nhân viên hoặc agent). Kiểm cửa sổ gửi ngay; worker gọi adapter và cập nhật trạng thái. */
export async function requestReply(tx: Tx, tenantId: string, conversationId: string, text: string, actor: Actor, opts: { attachments?: MessageAttachment[]; fromDraft?: boolean } = {}) {
  const input = ReplyInput.parse({ text, attachments: opts.attachments });
  const conv = await tx.selectFrom('conversations').selectAll().where('id', '=', conversationId).executeTakeFirst();
  if (!conv) throw notFound('hội thoại');
  const byHuman = actor.type === 'user';
  const w = await conversationWindow(tx, conv, byHuman);
  if (!w.open) throw invalid(`Đã quá thời hạn được nhắn cho khách trên ${CHANNEL_NAME[conv.channel] ?? conv.channel}. Chờ khách nhắn lại, hoặc liên hệ qua SMS, ZNS.`);
  const messageId = newId();
  const kind = input.text ? (input.attachments?.length ? input.attachments[0]!.type : 'text') : input.attachments![0]!.type;
  await tx.insertInto('messages').values({
    tenant_id: tenantId, id: messageId, conversation_id: conversationId, direction: 'out', sender_type: actor.type === 'agent' ? 'agent' : actor.type === 'user' ? 'user' : 'system', sender_id: actor.id,
    text: input.text, external_id: null, status: 'queued', kind, attachments: json(input.attachments ?? []),
  }).execute();
  await tx.updateTable('conversations').set({ last_message_at: new Date(), ...(byHuman ? { last_human_reply_at: new Date() } : {}) }).where('id', '=', conversationId).execute();
  // Nhân viên trả lời: hội thoại sang chế độ người, AI dừng (Q5), dừng đếm hạn phản hồi
  if (byHuman) await onHumanReply(tx, tenantId, conversationId, actor, { keepMode: !!opts.fromDraft });
  await enqueueSend(tx, tenantId, conv, messageId, actor, w.humanAgent);
  await addTimeline(tx, tenantId, conv.contact_id, 'message.out', messagePreview({ text: input.text, kind }).slice(0, 120), actor, messageId);
  return { messageId };
}

async function enqueueSend(tx: Tx, tenantId: string, conv: { id: string; contact_id: string; channel: string }, messageId: string, actor: Actor, humanAgent: boolean) {
  const ident = await tx.selectFrom('contact_identities').select('value').where('contact_id', '=', conv.contact_id).where('kind', '=', conv.channel).executeTakeFirst();
  const m = await tx.selectFrom('messages').select(['text']).where('id', '=', messageId).executeTakeFirstOrThrow();
  await enqueue(tx, Topics.MessageSendRequested, createEvent({
    type: Topics.MessageSendRequested, tenantId, actor, key: conversationKey(tenantId, conv.id),
    data: { conversationId: conv.id, messageId, channel: conv.channel, to: ident?.value ?? '', text: m.text, requestedBy: actor.type === 'agent' ? 'agent' : 'user', humanAgent },
  }));
}

/** Gửi lại tin lỗi (nhân viên bấm Gửi lại sau khi sửa kết nối kênh). */
export async function resendMessage(tx: Tx, tenantId: string, messageId: string, actor: Actor) {
  const m = await tx.selectFrom('messages').selectAll().where('id', '=', messageId).executeTakeFirst();
  if (!m || m.direction !== 'out') throw notFound('tin nhắn');
  if (m.status !== 'failed') throw invalid('Chỉ gửi lại được tin bị lỗi');
  const conv = await tx.selectFrom('conversations').selectAll().where('id', '=', m.conversation_id).executeTakeFirstOrThrow();
  const w = await conversationWindow(tx, conv, actor.type === 'user');
  if (!w.open) throw invalid('Đã quá thời hạn được nhắn cho khách trên kênh này, không gửi lại được');
  await tx.updateTable('messages').set({ status: 'queued', error: null }).where('id', '=', messageId).execute();
  await enqueueSend(tx, tenantId, conv, messageId, actor, w.humanAgent);
  return { ok: true };
}

/** Nhân viên vừa trả lời trong N phút thì agent không chen vào hội thoại. */
export function humanIsActive(lastHumanReplyAt: Date | null, now = new Date(), windowMinutes = 30): boolean {
  return !!lastHumanReplyAt && now.getTime() - new Date(lastHumanReplyAt).getTime() < windowMinutes * 60_000;
}

/** Agent ở chế độ nháp: lưu câu trả lời đề xuất để nhân viên xem, sửa rồi gửi. */
export async function saveDraftReply(tx: Tx, tenantId: string, conversationId: string, text: string, agentKey: string) {
  const messageId = newId();
  await tx.insertInto('messages').values({ tenant_id: tenantId, id: messageId, conversation_id: conversationId, direction: 'out', sender_type: 'agent', sender_id: agentKey, text, external_id: null, status: 'draft' }).execute();
  return { messageId };
}

/** Nhân viên duyệt bản nháp của agent (có thể sửa nội dung) rồi gửi đi. */
export async function sendDraft(tx: Tx, tenantId: string, messageId: string, actor: Actor, editedText?: string) {
  const m = await tx.selectFrom('messages').selectAll().where('id', '=', messageId).where('status', '=', 'draft').executeTakeFirst();
  if (!m) throw notFound('bản nháp');
  await tx.deleteFrom('messages').where('id', '=', messageId).execute();
  return requestReply(tx, tenantId, m.conversation_id, editedText ?? m.text, actor, { fromDraft: true });
}

/** Chuyển hội thoại cho người: đánh dấu chờ nhân viên và tạo việc cần làm. */
export async function handoffToHuman(tx: Tx, tenantId: string, conversationId: string, reason: string, actor: Actor) {
  const conv = await tx.selectFrom('conversations').selectAll().where('id', '=', conversationId).executeTakeFirst();
  if (!conv) throw notFound('hội thoại');
  await tx.updateTable('conversations').set({ status: 'pending', mode: 'human', handoff_reason: reason.slice(0, 500), handed_off_at: new Date(), summary: null, summary_at: null }).where('id', '=', conversationId).execute();
  await startResponseClock(tx, { ...conv, response_due_at: null });
  await tx.insertInto('messages').values({ tenant_id: tenantId, id: newId(), conversation_id: conversationId, direction: 'out', sender_type: 'system', sender_id: actor.id, text: `AI chuyển nhân viên: ${reason}`.slice(0, 1000), external_id: null, status: 'internal', kind: 'system' }).execute();
  // Một hội thoại chỉ một việc hỗ trợ đang mở (T05); chưa ai phụ trách thì vào hàng chờ của nhóm
  await createTask(tx, tenantId, {
    title: `Hỗ trợ khách: ${reason}`.slice(0, 200), ref: { type: 'conversation', id: conversationId }, priority: 'high',
    assigneeId: conv.assignee_id, teamId: conv.assignee_id ? null : conv.team_id ?? null, dueAt: new Date(Date.now() + 15 * 60_000),
  }, actor, { dedupKey: `handoff:${conversationId}`, defaultAssignee: null });
  await addTimeline(tx, tenantId, conv.contact_id, 'conversation.handoff', `Chuyển nhân viên: ${reason}`, actor, conversationId);
  // Worker tóm tắt hội thoại cho người nhận (US18)
  await enqueue(tx, Topics.ConversationUpdated, createEvent({
    type: Topics.ConversationUpdated, tenantId, actor, key: conversationKey(tenantId, conversationId), data: { conversationId, contactId: conv.contact_id, change: 'handoff', reason },
  }));
}

export async function listConversations(tx: Tx, q: { status?: string; limit?: number }, access?: DataAccess) {
  let qb = tx.selectFrom('conversations').innerJoin('contacts', 'contacts.id', 'conversations.contact_id')
    .leftJoin('channel_accounts', 'channel_accounts.id', 'conversations.channel_account_id')
    .select(['conversations.id', 'conversations.channel', 'conversations.status', 'conversations.last_message_at', 'conversations.assignee_id', 'contacts.id as contact_id', 'contacts.full_name',
      'channel_accounts.name as account_name']);
  if (q.status) qb = qb.where('conversations.status', '=', q.status);
  qb = qb.where(contactScope(access));
  return qb.orderBy('conversations.last_message_at', 'desc').limit(Math.min(q.limit ?? 50, 200)).execute();
}

export async function conversationMessages(tx: Tx, conversationId: string, limit = 100, before?: Date) {
  let q = tx.selectFrom('messages').selectAll().where('conversation_id', '=', conversationId);
  if (before) q = q.where('created_at', '<', before);
  const rows = (await q.orderBy('created_at', 'desc').limit(limit).execute()).reverse();
  const ids = [...new Set(rows.filter((r) => r.sender_type === 'user' && r.sender_id).map((r) => r.sender_id!))].filter((x) => /^[0-9a-f-]{36}$/i.test(x));
  const names = new Map(ids.length ? (await tx.selectFrom('users').select(['id', 'full_name']).where('id', 'in', ids).execute()).map((u) => [u.id, u.full_name]) : []);
  return rows.map((r) => ({ ...r, sender_name: r.sender_id ? names.get(r.sender_id) ?? null : null }));
}
