import { json } from './json';
import { newId, type Tx } from '@crm/db';

export type Purpose = 'transactional' | 'care' | 'marketing';

/** Ghi nhận đồng ý có bằng chứng (Luật BVDLCN): thời điểm, kênh, mục đích, nguồn. */
export async function recordConsent(tx: Tx, tenantId: string, p: { contactId: string; channel: string; purpose: Purpose; granted: boolean; source: string; evidence?: Record<string, unknown> }) {
  await tx.insertInto('consents').values({ tenant_id: tenantId, id: newId(), contact_id: p.contactId, channel: p.channel, purpose: p.purpose, granted: p.granted, source: p.source, evidence: json(p.evidence ?? {}) }).execute();
}

/**
 * Được gửi không? Tin giao dịch (đơn, thanh toán) dựa trên hợp đồng nên cho phép trừ khi khách đã từ chối;
 * chăm sóc/marketing cần đồng ý gần nhất là "có".
 */
export async function canContact(tx: Tx, contactId: string, channel: string, purpose: Purpose): Promise<boolean> {
  const last = await tx.selectFrom('consents').select(['granted']).where('contact_id', '=', contactId).where('channel', '=', channel).where('purpose', '=', purpose)
    .orderBy('recorded_at', 'desc').executeTakeFirst();
  if (purpose === 'transactional') return last?.granted !== false;
  return last?.granted === true;
}
