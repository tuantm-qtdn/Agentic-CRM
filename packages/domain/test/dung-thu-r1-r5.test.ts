import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, newId, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  aiActiveByAccount, campaignAudience, claimConversation, contactInScope, createContact, createTicket, listInbox, loadSampleData, refundTicket,
  signupTenant, ticketReport, type DataAccess,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('Dùng thử vòng 2: hội thoại khách mới, AI tắt, chiến dịch chạy thử, hoàn tiền trên ticket (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let tenantId: string;
  let owner: Actor;
  let sale: DataAccess;
  const suffix = Date.now().toString(36);
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, tenantId, fn);

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Spa R ${suffix}`, ownerEmail: `r.${suffix}@r.vn`, ownerName: 'Chủ', industry: 'spa' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
    await run((tx) => loadSampleData(tx, tenantId, owner));
    const u = await run((tx) => tx.selectFrom('users').select('id').where('role', '=', 'sales').orderBy('id').executeTakeFirstOrThrow());
    sale = { scope: 'own', userId: u.id };
  });
  afterAll(async () => { await db?.destroy(); });

  it('R1: hội thoại chưa giao của khách mới chưa ai phụ trách: sale thấy, tự nhận, thành người phụ trách khách', async () => {
    const c = await run((tx) => createContact(tx, tenantId, { fullName: `Khách nhắn tin ${suffix}` } as never, { type: 'system', id: 'inbox' }));
    const convId = newId();
    await run((tx) => tx.insertInto('conversations').values({ tenant_id: tenantId, id: convId, contact_id: c.id, channel: 'zalo', channel_account_id: null, assignee_id: null, last_human_reply_at: null, last_message_at: new Date() }).execute());
    const list = await run((tx) => listInbox(tx, { tab: 'unassigned' }, sale.userId, sale));
    expect(list.items.map((x) => x.id)).toContain(convId);
    expect(await run((tx) => contactInScope(tx, c.id, sale))).toBe(true);
    await run((tx) => claimConversation(tx, tenantId, convId, { type: 'user', id: sale.userId }));
    const after = await run((tx) => tx.selectFrom('contacts').select('owner_id').where('id', '=', c.id).executeTakeFirstOrThrow());
    expect(after.owner_id).toBe(sale.userId);
  });

  it('R2: cửa hàng mới (AI bán hàng tắt): hội thoại không có AI trả lời', async () => {
    const on = await run((tx) => aiActiveByAccount(tx, [null]));
    expect(on(null)).toBe(false);
    const list = await run((tx) => listInbox(tx, {}, owner.id));
    expect(list.items.every((x) => x.ai_active === false)).toBe(true);
  });

  it('R4: khách mẫu có đồng ý nhận tin, chiến dịch có người nhận để chạy thử', async () => {
    const a = await run((tx) => campaignAudience(tx, { channel: 'sms' }));
    expect(a.sampleEligible).toBeGreaterThan(0);
    // Chiến dịch email cũng có khách mẫu nhận chạy thử (khoảng nửa khách sinh thêm có email)
    const e = await run((tx) => campaignAudience(tx, { channel: 'email' }));
    expect(e.sampleEligible).toBeGreaterThan(5);
  });

  it('R5: kế toán hoàn tiền trên ticket, báo cáo ticket đếm tiền hoàn', async () => {
    const o = await run((tx) => tx.selectFrom('orders').select(['id', 'contact_id', 'paid_vnd']).where('paid_vnd', '>', 0 as never).orderBy('id').executeTakeFirstOrThrow());
    const t = await run((tx) => createTicket(tx, tenantId, { subject: 'Khách đòi hoàn tiền', contactId: o.contact_id, orderId: o.id, kind: 'refund' }, owner));
    const acc: Actor = { type: 'user', id: owner.id };
    const before = (await run((tx) => ticketReport(tx, {}))).refundVnd;
    const r = await run((tx) => refundTicket(tx, tenantId, t.id, { amountVnd: 10_000, method: 'cash' }, acc));
    expect(Number(r.refund_vnd)).toBe(10_000);
    expect((await run((tx) => ticketReport(tx, {}))).refundVnd).toBe(before + 10_000);
  });
});
