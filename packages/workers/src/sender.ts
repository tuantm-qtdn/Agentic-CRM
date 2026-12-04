import { createEvent, conversationKey, MessageSendRequestedSchema, Topics } from '@crm/contracts';
import { withTenant } from '@crm/db';
import { canContact } from '@crm/domain';
import { canSendZaloConsultation, type MessagingProvider } from '@crm/integrations';
import { enqueue, processOnce } from '@crm/kafka';
import { messagingFor, resolveAdapter } from './adapters';
import type { WorkerDeps } from './deps';

const GROUP = 'worker-sender';

/**
 * Gửi tin ra kênh: kiểm tra đồng ý (Luật BVDLCN) và cửa sổ gửi của Zalo, gọi adapter, cập nhật trạng thái.
 * Lỗi tạm thời ném ra để bus retry → DLQ; vi phạm chính sách thì đánh dấu failed, không retry.
 */
export async function startSender(d: WorkerDeps) {
  await d.bus.subscribe(GROUP, [Topics.MessageSendRequested], async (ev) => {
    const data = MessageSendRequestedSchema.parse(ev.data);
    await withTenant(d.db, ev.tenantId, (tx) => processOnce(tx, GROUP, ev, async () => {
      const conv = await tx.selectFrom('conversations').selectAll().where('id', '=', data.conversationId).executeTakeFirstOrThrow();
      const fail = async (reason: string) => {
        await tx.updateTable('messages').set({ status: 'failed' }).where('id', '=', data.messageId).execute();
        await enqueue(tx, Topics.MessageFailed, createEvent({ type: Topics.MessageFailed, tenantId: ev.tenantId, key: conversationKey(ev.tenantId, conv.id), data: { ...data, reason } }));
        d.log.warn({ conversationId: conv.id, reason }, 'không gửi tin');
      };
      // Trả lời trong hội thoại do khách chủ động nhắn: mục đích "care"; khách đã từ chối thì không gửi.
      if (!(await canContact(tx, conv.contact_id, data.channel, 'transactional'))) return fail('Khách đã từ chối nhận tin qua kênh này');
      if (data.channel === 'zalo') {
        const lastIn = await tx.selectFrom('messages').select('created_at').where('conversation_id', '=', conv.id).where('direction', '=', 'in').orderBy('created_at', 'desc').executeTakeFirst();
        if (!lastIn || !canSendZaloConsultation(new Date(lastIn.created_at)).allowed) return fail('Quá 7 ngày từ tương tác cuối: Zalo chỉ cho gửi tin Tư vấn trong cửa sổ này');
      }
      const { adapter, ctx } = await resolveAdapter<MessagingProvider>(tx, d.integrations, ev.tenantId, 'messaging', messagingFor(data.channel));
      const sent = await adapter.send(ctx, { to: data.to, text: data.text });
      await tx.updateTable('messages').set({ status: 'sent', external_id: sent.externalMessageId }).where('id', '=', data.messageId).execute();
      await enqueue(tx, Topics.MessageSent, createEvent({ type: Topics.MessageSent, tenantId: ev.tenantId, key: conversationKey(ev.tenantId, conv.id), data: { ...data, externalMessageId: sent.externalMessageId, adapter: adapter.id } }));
    }));
  });
}
