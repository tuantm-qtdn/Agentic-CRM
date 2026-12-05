import { Topics, type EventEnvelope } from '@crm/contracts';
import { withTenant, type Tx } from '@crm/db';
import { emailLinksFrom, envPublicLinks, issueInvoice, queueInvoiceEmail, type InvoiceIssuer } from '@crm/domain';
import type { IntegrationRegistry, InvoiceProvider, InvoiceRef } from '@crm/integrations';
import { processOnce } from '@crm/kafka';
import { z } from 'zod';
import { resolveAdapter } from './adapters';
import type { WorkerDeps } from './deps';

const GROUP = 'worker-invoice';
const Data = z.object({ invoiceId: z.string().uuid() });

/** Nhà cung cấp hoá đơn của cửa hàng (chưa cấu hình thì bản giả lập) dưới dạng hàm domain dùng được. */
export async function invoiceIssuerFor(tx: Tx, reg: IntegrationRegistry, tenantId: string): Promise<{ issuer: InvoiceIssuer; cancel: (ref: InvoiceRef, reason: string) => Promise<void>; mock: boolean; name: string }> {
  const { adapter, ctx } = await resolveAdapter<InvoiceProvider>(tx, reg, tenantId, 'invoice');
  return {
    issuer: { provider: adapter.id, call: (action, p) => adapter[action](ctx, p) },
    cancel: (original, reason) => adapter.cancel(ctx, { original, reason }),
    mock: adapter.id.startsWith('mock'),
    name: adapter.displayName,
  };
}

/** M12a: cửa hàng chọn "tự phát hành khi thu đủ" thì worker phát hành nháp vừa tạo và gửi email hoá đơn. */
export async function startInvoiceIssuer(d: WorkerDeps) {
  await d.bus.subscribe(GROUP, [Topics.InvoiceIssueRequested], (ev) => handleInvoiceIssue(d, ev));
}

export async function handleInvoiceIssue(d: Pick<WorkerDeps, 'db' | 'integrations' | 'log'>, ev: EventEnvelope) {
  const { invoiceId } = Data.parse(ev.data);
  const actor = { type: 'system' as const, id: 'invoice-auto' };
  await withTenant(d.db, ev.tenantId, (tx) => processOnce(tx, GROUP, ev, async () => {
    const inv = await tx.selectFrom('invoices').select('status').where('id', '=', invoiceId).executeTakeFirst();
    if (!inv || inv.status !== 'draft') return;
    const { issuer } = await invoiceIssuerFor(tx, d.integrations, ev.tenantId);
    const links = emailLinksFrom(envPublicLinks(), ev.tenantId);
    const r = await issueInvoice(tx, ev.tenantId, invoiceId, actor, issuer, { sendEmail: (row) => queueInvoiceEmail(tx, ev.tenantId, row, actor, links) });
    if (r.status === 'failed') d.log.warn({ invoiceId, err: r.error }, 'tự phát hành hoá đơn lỗi');
  }));
}
