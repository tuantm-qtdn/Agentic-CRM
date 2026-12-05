import { Topics, type EventEnvelope } from '@crm/contracts';
import { withTenant } from '@crm/db';
import { renderNotice } from '@crm/domain';
import type { SmsProvider } from '@crm/integrations';
import { processOnce } from '@crm/kafka';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { resolveAdapter } from './adapters';
import type { WorkerDeps } from './deps';

const GROUP = 'worker-customer-notify';
const Data = z.object({ notificationId: z.string().uuid(), channel: z.enum(['zns', 'sms']) });

/**
 * Gửi tin cho khách ngoài hội thoại (nhắc lịch hẹn...).
 * SMS: adapter SMS của cửa hàng (chưa cấu hình thì bản giả lập). ZNS: chưa có adapter thật (M16), luôn giả lập: ghi "đã gửi (giả lập)", không gửi ra ngoài.
 */
export async function startCustomerNotify(d: WorkerDeps) {
  await d.bus.subscribe(GROUP, [Topics.CustomerNotificationRequested], (ev) => handleCustomerNotification(d, ev));
}

export async function handleCustomerNotification(d: Pick<WorkerDeps, 'db' | 'integrations' | 'log'>, ev: EventEnvelope) {
  const data = Data.parse(ev.data);
  await withTenant(d.db, ev.tenantId, (tx) => processOnce(tx, GROUP, ev, async () => {
    const n = await tx.selectFrom('customer_notifications').selectAll().where('id', '=', data.notificationId).executeTakeFirst();
    if (!n || n.status !== 'queued' || !n.to_phone) return;
    const text = renderNotice(n.template, (n.params ?? {}) as Record<string, string>);
    try {
      let provider: string, externalId: string;
      if (n.channel === 'sms') {
        const { adapter, ctx } = await resolveAdapter<SmsProvider>(tx, d.integrations, ev.tenantId, 'sms');
        externalId = (await adapter.send(ctx, { to: n.to_phone, text, templateId: n.template })).messageId;
        provider = adapter.id === 'mock' ? 'mock-sms' : adapter.id;
      } else {
        provider = 'mock-zns';
        externalId = `mock-${randomUUID()}`;
        d.log.info({ notificationId: n.id, template: n.template }, 'ZNS giả lập: chưa nối kênh thật (M16)');
      }
      await tx.updateTable('customer_notifications').set({ status: 'sent', provider, external_id: externalId, sent_at: new Date(), error: null }).where('id', '=', n.id).execute();
    } catch (e) {
      await tx.updateTable('customer_notifications').set({ status: 'failed', error: (e as Error).message.slice(0, 500) }).where('id', '=', n.id).execute();
      d.log.warn({ notificationId: n.id, err: (e as Error).message }, 'không gửi được tin cho khách');
    }
  }));
}
