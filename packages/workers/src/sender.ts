import { createEvent, conversationKey, MessageSendRequestedSchema, Topics, type EventEnvelope } from '@crm/contracts';
import { withTenant } from '@crm/db';
import { canContact, conversationWindow, isSampleContact, markChannelError, type MessageAttachment } from "@crm/domain";
import type { MessagingProvider } from '@crm/integrations';
import { enqueue, processOnce } from '@crm/kafka';
import { channelAdapter, messagingFor, resolveAdapter } from './adapters';
import type { WorkerDeps } from './deps';

const GROUP = 'worker-sender';

/**
 * Gửi tin ra kênh: kiểm tra đồng ý (Luật BVDLCN) và cửa sổ gửi của kênh (I03), gọi adapter của đúng OA/Fanpage, cập nhật trạng thái.
 * Kênh từ chối hoặc lỗi mạng thì tin ở trạng thái "Lỗi" kèm lý do để nhân viên bấm Gửi lại; không gửi lặp ngầm.
 */
export async function startSender(d: WorkerDeps) {
  await d.bus.subscribe(GROUP, [Topics.MessageSendRequested], (ev) => handleSendRequested(d, ev));
}

export async function handleSendRequested(d: Pick<WorkerDeps, 'db' | 'integrations' | 'log'>, ev: EventEnvelope) {
  const data = MessageSendRequestedSchema.parse(ev.data);
  await withTenant(d.db, ev.tenantId, (tx) => processOnce(tx, GROUP, ev, async () => {
    const conv = await tx.selectFrom('conversations').selectAll().where('id', '=', data.conversationId).executeTakeFirstOrThrow();
    const msg = await tx.selectFrom('messages').select(['status', 'attachments', 'attempts']).where('id', '=', data.messageId).executeTakeFirst();
    if (!msg || msg.status !== 'queued') return; // đã gửi, đã hủy hoặc đã có lần gửi khác xử lý
    const fail = async (reason: string) => {
      await tx.updateTable('messages').set({ status: 'failed', error: reason.slice(0, 500), attempts: msg.attempts + 1 }).where('id', '=', data.messageId).execute();
      await enqueue(tx, Topics.MessageFailed, createEvent({ type: Topics.MessageFailed, tenantId: ev.tenantId, key: conversationKey(ev.tenantId, conv.id), data: { ...data, reason } }));
      d.log.warn({ conversationId: conv.id, reason }, 'không gửi tin');
    };
    // S02: dữ liệu mẫu không bao giờ ra ngoài (người, workflow hay agent gửi đều chặn ở đây)
    if (await isSampleContact(tx, ev.tenantId, conv.contact_id)) return fail('Khách mẫu: tin không gửi ra ngoài (dữ liệu mẫu)');
    // Trả lời trong hội thoại do khách chủ động nhắn là tin chăm sóc (I04); khách đã từ chối thì không gửi.
    if (!(await canContact(tx, conv.contact_id, data.channel, 'transactional'))) return fail('Khách đã từ chối nhận tin qua kênh này');
    const w = await conversationWindow(tx, conv, data.requestedBy === 'user');
    if (!w.open) return fail('Đã quá thời hạn được nhắn cho khách trên kênh này');
    if (!data.to) return fail('Không có mã người nhận của khách trên kênh này');

    let adapter: MessagingProvider, ctx, accountId: string | null = null;
    try {
      if (conv.channel_account_id) {
        const r = await channelAdapter(tx, d.integrations, ev.tenantId, conv.channel_account_id);
        adapter = r.adapter; ctx = r.ctx; accountId = r.account.id;
      } else {
        ({ adapter, ctx } = await resolveAdapter<MessagingProvider>(tx, d.integrations, ev.tenantId, 'messaging', messagingFor(data.channel)));
      }
    } catch (e) {
      if (conv.channel_account_id) await markChannelError(tx, conv.channel_account_id, (e as Error).message);
      return fail(`Kênh chưa sẵn sàng: ${(e as Error).message}`);
    }
    let sent;
    try {
      sent = await adapter.send(ctx, { to: data.to, text: data.text, attachments: (msg.attachments ?? []) as unknown as MessageAttachment[], humanAgent: data.humanAgent ?? w.humanAgent });
    } catch (e) {
      const reason = (e as Error).message;
      // Lỗi token (hết hạn, bị thu hồi): đánh dấu kênh để chủ cửa hàng kết nối lại
      if (accountId && /token|access|oauth|permission|-216|190/i.test(reason)) await markChannelError(tx, accountId, reason);
      return fail(reason);
    }
    await tx.updateTable('messages').set({ status: 'sent', external_id: sent.externalMessageId || null, sent_at: new Date(), error: null, attempts: msg.attempts + 1 }).where('id', '=', data.messageId).execute();
    await enqueue(tx, Topics.MessageSent, createEvent({ type: Topics.MessageSent, tenantId: ev.tenantId, key: conversationKey(ev.tenantId, conv.id), data: { ...data, externalMessageId: sent.externalMessageId, adapter: adapter.id } }));
  }));
}
