import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDb, migrate, seedDemo, withSystem, withTenant, type Db, type Tx } from '@crm/db';
import type { Actor } from '@crm/contracts';
import { createContact, CreateContactInput, detectInsights, weeklyInsightDigest, parsePlanJson, parseQuestion, periodRange, runQueryPlan, signupTenant } from '../src';

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date('2026-12-05T05:00:00Z'); // 12h thứ Bảy 05/12/2026 giờ VN

describe('M9: đọc câu hỏi, kỳ thời gian', () => {
  it('đọc câu hỏi có dấu, không dấu thành kế hoạch truy vấn', () => {
    expect(parseQuestion('Doanh thu tháng này so với tháng trước?', NOW)).toMatchObject({ metric: 'revenue', period: 'this_month', groupBy: 'none', compare: true });
    expect(parseQuestion('san pham ban chay nhat 30 ngay qua', NOW)).toMatchObject({ metric: 'revenue', period: 'last_30_days', groupBy: 'product' });
    expect(parseQuestion('Bao nhiêu đơn hàng hôm nay?', NOW)).toMatchObject({ metric: 'orders', period: 'today' });
    expect(parseQuestion('Lead mới tuần này theo nguồn', NOW)).toMatchObject({ metric: 'new_leads', period: 'this_week', groupBy: 'source' });
    expect(parseQuestion('Khách nào đang nợ nhiều nhất?', NOW)).toMatchObject({ metric: 'debt', groupBy: 'customer' });
    expect(parseQuestion('Doanh số tháng 11', NOW)).toMatchObject({ metric: 'revenue', period: 'custom', from: '2026-11-01', to: '2026-11-30' });
    expect(parseQuestion('Ticket khiếu nại tháng này theo loại', NOW)).toMatchObject({ metric: 'tickets', groupBy: 'kind' });
    expect(parseQuestion('Thời tiết hôm nay thế nào', NOW)).toBeNull();
  });
  it('kỳ theo giờ Việt Nam; kỳ trước cùng độ dài', () => {
    const m = periodRange({ period: 'this_month' }, NOW);
    expect(m.start.toISOString()).toBe('2026-11-30T17:00:00.000Z');
    expect(m.end.toISOString()).toBe('2026-12-05T17:00:00.000Z');
    expect(m.prevStart.toISOString()).toBe('2026-10-31T17:00:00.000Z');
    expect(periodRange({ period: 'this_week' }, NOW).from).toBe('2026-11-30');
    expect(periodRange({ period: 'last_week' }, NOW)).toMatchObject({ from: '2026-11-23', to: '2026-11-29' });
  });
  it('kế hoạch LLM ngoài danh mục thì bỏ', () => {
    expect(parsePlanJson('{"metric":"revenue","period":"last_month","groupBy":"staff"}')).toMatchObject({ metric: 'revenue', groupBy: 'staff' });
    expect(parsePlanJson('{"metric":"drop table","period":"x"}')).toBeNull();
    expect(parsePlanJson('{"metric":"new_contacts","groupBy":"product"}')).toBeNull();
  });
});

describe.skipIf(!url)('M9 số liệu từ DB, phạm vi dữ liệu (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const suffix = Date.now().toString(36);
  let tenantId: string;
  let owner: Actor;
  let seller: string;
  const tx = <R>(fn: (t: Tx) => Promise<R>) => withTenant(db, tenantId, fn);

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    const r = await withSystem(db, (t) => signupTenant(t, { name: `Shop SL ${suffix}`, ownerEmail: `chu.${suffix}@m9.vn`, ownerName: 'Chủ SL' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
    seller = randomUUID();
    await tx((t) => t.insertInto('users').values({ tenant_id: tenantId, id: seller, email: `ban.${suffix}@m9.vn`, full_name: 'Bán Hàng', role: 'sales', branch_id: null, external_id: null, status: 'active' }).execute());
    const a = await tx((t) => createContact(t, tenantId, CreateContactInput.parse({ fullName: 'Khách A' }), { type: 'user', id: seller }));
    const b = await tx((t) => createContact(t, tenantId, CreateContactInput.parse({ fullName: 'Khách B' }), owner));
    const order = (contact: string, total: number, paid: number, at: string, status = 'completed', ownerId: string | null = null) => tx((t) => t.insertInto('orders').values({
      tenant_id: tenantId, id: randomUUID(), code: `DH${randomUUID().slice(0, 8)}`, contact_id: contact, status, total_vnd: total, paid_vnd: paid, created_at: new Date(at), owner_id: ownerId, source: 'manual',
    } as never).execute());
    await order(a.id, 1_000_000, 1_000_000, '2026-12-02T03:00:00Z', 'completed', seller);
    await order(a.id, 500_000, 0, '2026-12-04T03:00:00Z', 'confirmed', seller);
    await order(b.id, 2_000_000, 2_000_000, '2026-12-01T03:00:00Z', 'completed', owner.id);
    await order(b.id, 9_000_000, 0, '2026-12-03T03:00:00Z', 'cancelled', owner.id);
    await order(b.id, 3_000_000, 1_000_000, '2026-11-03T03:00:00Z', 'completed', owner.id);
  });
  afterAll(async () => { await db?.destroy(); });

  it('doanh thu tháng, so kỳ trước, theo nhân viên, theo ngày; đơn hủy không tính', async () => {
    const r = await tx((t) => runQueryPlan(t, { metric: 'revenue', period: 'this_month', compare: true }, undefined, NOW));
    expect(r.total).toBe(3_500_000);
    expect(r.previous).toBe(3_000_000);
    expect(r.change).toBe(16.7);
    expect(r.answer).toBe('Doanh thu tháng này: 3.500.000đ, tăng 16,7% so với kỳ trước (3.000.000đ).');
    const s = await tx((t) => runQueryPlan(t, { metric: 'revenue', period: 'this_month', groupBy: 'staff' }, undefined, NOW));
    expect(s.rows.map((x) => [x.label, x.value])).toEqual([['Chủ SL', 2_000_000], ['Bán Hàng', 1_500_000]]);
    const d = await tx((t) => runQueryPlan(t, { metric: 'orders', period: 'this_month', groupBy: 'day' }, undefined, NOW));
    expect(d.rows.map((x) => x.label)).toEqual(['01/12/2026', '02/12/2026', '04/12/2026']);
    const debt = await tx((t) => runQueryPlan(t, { metric: 'debt', groupBy: 'customer' }, undefined, NOW));
    expect(debt.total).toBe(2_500_000);
    expect(debt.rows[0]).toMatchObject({ label: 'Khách B', value: 2_000_000 });
    expect(debt.period).toBeNull();
    // Mọi cách chia nhóm hợp lệ đều chạy được
    for (const [metric, groupBy] of [['revenue', 'product'], ['orders', 'product'], ['revenue', 'branch'], ['revenue', 'source'], ['avg_order', 'week'], ['new_contacts', 'month'], ['new_leads', 'source'], ['won_deals', 'staff'], ['tickets', 'kind'], ['revenue', 'customer']] as const) {
      const x = await tx((t) => runQueryPlan(t, { metric, groupBy, period: 'this_year' }, undefined, NOW));
      expect(x.answer).toContain(':');
    }
  });

  it('nhân viên phạm vi "của mình" chỉ thấy số của khách mình phụ trách', async () => {
    const r = await tx((t) => runQueryPlan(t, { metric: 'revenue', period: 'this_month' }, { scope: 'own', userId: seller }, NOW));
    expect(r.total).toBe(1_500_000);
  });

  it('A7: thấy công nợ quá 30 ngày; chỉ đọc', async () => {
    const list = await tx((t) => detectInsights(t, undefined, new Date('2026-12-20T05:00:00Z')));
    const debt = list.find((i) => i.key === 'debt_overdue');
    expect(debt?.value).toBe(2_000_000);
  });

  it('A7 báo cáo tuần: tắt thì không gửi; bật thì gửi chủ một lần trong ngày', async () => {
    const mon = new Date('2026-12-07T02:00:00Z');
    expect((await tx((t) => weeklyInsightDigest(t, tenantId, mon))).sent).toBe(0);
    await tx((t) => t.updateTable('agent_configs').set({ autonomy: 'auto' }).where('agent_key', '=', 'analytics').execute());
    expect((await tx((t) => weeklyInsightDigest(t, tenantId, mon))).sent).toBe(1);
    expect((await tx((t) => weeklyInsightDigest(t, tenantId, mon))).sent).toBe(0);
    const n = await tx((t) => t.selectFrom('notifications').select(['title', 'body']).where('user_id', '=', owner.id).where('title', 'like', 'Tuần này cần chú ý%').executeTakeFirstOrThrow());
    expect(n.body).toContain('Doanh thu tuần qua');
  });
});
