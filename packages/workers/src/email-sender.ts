import { Topics, type EventEnvelope } from '@crm/contracts';
import { withTenant } from '@crm/db';
import { markEmailSent } from '@crm/domain';
import type { EmailProvider } from '@crm/integrations';
import { processOnce } from '@crm/kafka';
import { z } from 'zod';
import { resolveAdapter } from './adapters';
import type { WorkerDeps } from './deps';

const GROUP = 'worker-email';
const Data = z.object({ emailId: z.string().uuid() });

/**
 * M17: gửi email đã xếp hàng qua adapter email của cửa hàng (chưa cấu hình thì bản giả lập, không gửi ra ngoài).
 * Lỗi máy chủ gửi thì email ở trạng thái "Lỗi" kèm lý do; không gửi lặp ngầm.
 */
export async function startEmailSender(d: WorkerDeps) {
  await d.bus.subscribe(GROUP, [Topics.EmailSendRequested], (ev) => handleEmailSend(d, ev));
}

/** Link hủy đăng ký nằm ở chân email (do queueEmail gắn): lấy lại để đặt header List-Unsubscribe */
const unsubscribeIn = (html: string) => html.match(/href="([^"]*\/unsubscribe\?t=[^"]+)"/)?.[1];

export async function handleEmailSend(d: Pick<WorkerDeps, 'db' | 'integrations' | 'log'>, ev: EventEnvelope) {
  const { emailId } = Data.parse(ev.data);
  await withTenant(d.db, ev.tenantId, (tx) => processOnce(tx, GROUP, ev, async () => {
    const m = await tx.selectFrom('email_messages').select(['id', 'status', 'to_email', 'subject', 'html', 'text', 'purpose']).where('id', '=', emailId).executeTakeFirst();
    if (!m || m.status !== 'queued') return;
    let provider = 'unknown';
    try {
      const { adapter, ctx } = await resolveAdapter<EmailProvider>(tx, d.integrations, ev.tenantId, 'email');
      provider = adapter.id;
      const r = await adapter.send(ctx, { to: m.to_email, subject: m.subject, html: m.html, text: m.text ?? undefined, tags: [m.purpose], unsubscribeUrl: unsubscribeIn(m.html) });
      await markEmailSent(tx, m.id, { provider, externalId: r.messageId });
    } catch (e) {
      await markEmailSent(tx, m.id, { provider, error: (e as Error).message });
      d.log.warn({ emailId, err: (e as Error).message }, 'không gửi được email');
    }
  }));
}
