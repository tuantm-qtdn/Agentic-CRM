import { Topics, type EventEnvelope } from '@crm/contracts';
import { withTenant } from '@crm/db';
import { markSmsSent } from '@crm/domain';
import type { SmsProvider } from '@crm/integrations';
import { processOnce } from '@crm/kafka';
import { z } from 'zod';
import { resolveAdapter } from './adapters';
import type { WorkerDeps } from './deps';

const GROUP = 'worker-sms';
const Data = z.object({ smsId: z.string().uuid() });

/**
 * M16: gửi tin SMS đã xếp hàng qua adapter SMS của cửa hàng (chưa cấu hình thì bản giả lập, không gửi ra ngoài).
 * Lỗi nhà mạng thì tin ở trạng thái "Lỗi" kèm lý do; không gửi lặp ngầm.
 */
export async function startSmsSender(d: WorkerDeps) {
  await d.bus.subscribe(GROUP, [Topics.SmsSendRequested], (ev) => handleSmsSend(d, ev));
}

export async function handleSmsSend(d: Pick<WorkerDeps, 'db' | 'integrations' | 'log'>, ev: EventEnvelope) {
  const { smsId } = Data.parse(ev.data);
  await withTenant(d.db, ev.tenantId, (tx) => processOnce(tx, GROUP, ev, async () => {
    const m = await tx.selectFrom('sms_messages').leftJoin('sms_templates as t', 't.id', 'sms_messages.template_id')
      .select(['sms_messages.id', 'sms_messages.status', 'sms_messages.to_phone', 'sms_messages.text', 't.provider_template_id', 't.unicode'])
      .where('sms_messages.id', '=', smsId).executeTakeFirst();
    if (!m || m.status !== 'queued') return;
    let provider = 'unknown';
    try {
      const { adapter, ctx } = await resolveAdapter<SmsProvider>(tx, d.integrations, ev.tenantId, 'sms');
      provider = adapter.id;
      const r = await adapter.send(ctx, { to: m.to_phone, text: m.text, templateId: m.provider_template_id ?? undefined, unicode: !!m.unicode });
      await markSmsSent(tx, m.id, { provider, externalId: r.messageId });
    } catch (e) {
      await markSmsSent(tx, m.id, { provider, error: (e as Error).message });
      d.log.warn({ smsId, err: (e as Error).message }, 'không gửi được SMS');
    }
  }));
}
