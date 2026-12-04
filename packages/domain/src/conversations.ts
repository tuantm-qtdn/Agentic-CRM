import { contactScope, type DataAccess } from './scope';
import { conversationKey, createEvent, Topics, type Actor, type ChannelKind } from '@crm/contracts';
import { newId, type Tx } from '@crm/db';
import { enqueue } from '@crm/kafka';
import { addTimeline, findOrCreateByIdentity } from './contacts';
import { notFound } from './errors';
import { CONSENT_CHANNELS, isOptOutText, withdrawMarketing, type ConsentChannel } from './consent';

/** Ghi tin nhắn đến từ kênh: ghép khách, mở/tìm hội thoại, phát MessageReceived. */
export async function recordInbound(tx: Tx, tenantId: string, p: { channel: ChannelKind; externalUserId: string; externalMessageId: string; text: string; displayName?: string }) {
  const actor: Actor = { type: 'integration', id: p.channel };
  const { contactId } = await findOrCreateByIdentity(tx, tenantId, p.channel, p.externalUserId, p.displayName, actor);
  let conv = await tx.selectFrom('conversations').selectAll()
    .where('contact_id', '=', contactId).where('channel', '=', p.channel).where('status', '!=', 'closed')
    .orderBy('created_at', 'desc').executeTakeFirst();
  if (!conv) {
    conv = await tx.insertInto('conversations').values({ tenant_id: tenantId, id: newId(), contact_id: contactId, channel: p.channel, channel_account_id: null, assignee_id: null, last_human_reply_at: null, last_message_at: new Date() })
      .returningAll().executeTakeFirstOrThrow();
  } else {
    await tx.updateTable('conversations').set({ last_message_at: new Date() }).where('id', '=', conv.id).execute();
  }
  const messageId = newId();
  await tx.insertInto('messages').values({ tenant_id: tenantId, id: messageId, conversation_id: conv.id, direction: 'in', sender_type: 'contact', sender_id: p.externalUserId, text: p.text, external_id: p.externalMessageId }).execute();
  await enqueue(tx, Topics.MessageReceived, createEvent({
    type: Topics.MessageReceived, tenantId, actor, key: conversationKey(tenantId, conv.id),
    data: { conversationId: conv.id, contactId, messageId, channel: p.channel, text: p.text },
  }));
  // Khách nhắn "HỦY"/"STOP": rút đồng ý chăm sóc, quảng cáo ở kênh này ngay (M13-01)
  const optedOut = isOptOutText(p.text) && (CONSENT_CHANNELS as readonly string[]).includes(p.channel);
  if (optedOut) await withdrawMarketing(tx, tenantId, contactId, p.channel as ConsentChannel, 'keyword', actor, { messageId, text: p.text });
  return { conversationId: conv.id, contactId, messageId, optedOut };
}

/** Yêu cầu gửi tin (từ nhân viên hoặc agent). Worker sẽ kiểm tra đồng ý/cửa sổ gửi rồi gọi adapter. */
export async function requestReply(tx: Tx, tenantId: string, conversationId: string, text: string, actor: Actor) {
  const conv = await tx.selectFrom('conversations').selectAll().where('id', '=', conversationId).executeTakeFirst();
  if (!conv) throw notFound('hội thoại');
  const ident = await tx.selectFrom('contact_identities').select('value').where('contact_id', '=', conv.contact_id).where('kind', '=', conv.channel).executeTakeFirst();
  const messageId = newId();
  await tx.insertInto('messages').values({ tenant_id: tenantId, id: messageId, conversation_id: conversationId, direction: 'out', sender_type: actor.type === 'agent' ? 'agent' : 'user', sender_id: actor.id, text, external_id: null, status: 'queued' }).execute();
  if (actor.type === 'user') await tx.updateTable('conversations').set({ last_human_reply_at: new Date() }).where('id', '=', conversationId).execute();
  await enqueue(tx, Topics.MessageSendRequested, createEvent({
    type: Topics.MessageSendRequested, tenantId, actor, key: conversationKey(tenantId, conversationId),
    data: { conversationId, messageId, channel: conv.channel, to: ident?.value ?? '', text, requestedBy: actor.type === 'agent' ? 'agent' : 'user' },
  }));
  await addTimeline(tx, tenantId, conv.contact_id, 'message.out', text.slice(0, 120), actor, messageId);
  return { messageId };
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
  return requestReply(tx, tenantId, m.conversation_id, editedText ?? m.text, actor);
}

/** Chuyển hội thoại cho người: đánh dấu chờ nhân viên và tạo việc cần làm. */
export async function handoffToHuman(tx: Tx, tenantId: string, conversationId: string, reason: string, actor: Actor) {
  const conv = await tx.selectFrom('conversations').selectAll().where('id', '=', conversationId).executeTakeFirst();
  if (!conv) throw notFound('hội thoại');
  await tx.updateTable('conversations').set({ status: 'pending' }).where('id', '=', conversationId).execute();
  await tx.insertInto('tasks').values({ tenant_id: tenantId, id: newId(), title: `Hỗ trợ khách: ${reason}`.slice(0, 200), contact_id: conv.contact_id, assignee_id: conv.assignee_id, due_at: new Date(Date.now() + 15 * 60_000), created_by_type: actor.type }).execute();
  await addTimeline(tx, tenantId, conv.contact_id, 'conversation.handoff', `Chuyển nhân viên: ${reason}`, actor, conversationId);
}

export async function listConversations(tx: Tx, q: { status?: string; limit?: number }, access?: DataAccess) {
  let qb = tx.selectFrom('conversations').innerJoin('contacts', 'contacts.id', 'conversations.contact_id')
    .select(['conversations.id', 'conversations.channel', 'conversations.status', 'conversations.last_message_at', 'conversations.assignee_id', 'contacts.id as contact_id', 'contacts.full_name']);
  if (q.status) qb = qb.where('conversations.status', '=', q.status);
  qb = qb.where(contactScope(access));
  return qb.orderBy('conversations.last_message_at', 'desc').limit(Math.min(q.limit ?? 50, 200)).execute();
}

export async function conversationMessages(tx: Tx, conversationId: string, limit = 100) {
  const rows = await tx.selectFrom('messages').selectAll().where('conversation_id', '=', conversationId).orderBy('created_at', 'desc').limit(limit).execute();
  return rows.reverse();
}
