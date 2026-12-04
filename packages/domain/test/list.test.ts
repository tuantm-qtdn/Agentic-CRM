import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, seedDemo, withTenant, DEMO_TENANT_ID, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import { createContact, listContacts, listLeads, listOrders, ListQuery, updateContact } from '../src';

const url = process.env.TEST_DATABASE_URL;

describe('ListQuery', () => {
  it('mặc định trang 1, 50 dòng; chặn sort lạ và pageSize quá lớn', () => {
    expect(ListQuery.parse({})).toEqual({ page: 1, pageSize: 50 });
    expect(ListQuery.parse({ page: '3', pageSize: '20', sort: 'full_name:asc' })).toMatchObject({ page: 3, pageSize: 20, sort: 'full_name:asc' });
    expect(ListQuery.safeParse({ sort: 'full_name; drop table' }).success).toBe(false);
    expect(ListQuery.safeParse({ pageSize: '1000' }).success).toBe(false);
  });
});

describe.skipIf(!url)('danh sách chuẩn và sửa khách (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let owner: Actor;
  const t = DEMO_TENANT_ID;
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, t, fn);
  const tag = `k2_${Date.now().toString(36)}`;

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    const u = await run((tx) => tx.selectFrom('users').select('id').where('email', '=', 'chu@shop-demo.vn').executeTakeFirstOrThrow());
    owner = { type: 'user', id: u.id };
    for (const n of ['Đặng Văn Bình', 'An Thị Cúc', 'Châu Minh Đức']) await run((tx) => createContact(tx, t, { fullName: n, tags: [tag] }, owner));
  });
  afterAll(async () => { await db?.destroy(); });

  it('phân trang, đếm tổng, sắp xếp ổn định, lọc theo nhãn', async () => {
    const p1 = await run((tx) => listContacts(tx, ListQuery.parse({ pageSize: '2', sort: 'full_name:asc' }), { tag }));
    expect(p1.total).toBe(3);
    expect(p1.items.map((r) => r.full_name)).toEqual(['An Thị Cúc', 'Châu Minh Đức']);
    const p2 = await run((tx) => listContacts(tx, ListQuery.parse({ page: '2', pageSize: '2', sort: 'full_name:asc' }), { tag }));
    expect(p2.items.map((r) => r.full_name)).toEqual(['Đặng Văn Bình']);
    // Tìm không dấu vẫn ra tên có dấu.
    const s = await run((tx) => listContacts(tx, ListQuery.parse({ q: 'chau minh' }), { tag }));
    expect(s.items.map((r) => r.full_name)).toEqual(['Châu Minh Đức']);
  });

  it('sửa khách: chuẩn hóa SĐT, ghi dòng thời gian, báo lỗi khi không tìm thấy', async () => {
    const c = (await run((tx) => listContacts(tx, ListQuery.parse({ q: 'An Thi Cuc' }), { tag }))).items[0]!;
    const r = await run((tx) => updateContact(tx, t, c.id as string, { phone: '0912 345 678', tags: [tag, 'vip'] }, owner));
    expect(r).toMatchObject({ phone: '0912345678', tags: [tag, 'vip'] });
    const tl = await run((tx) => tx.selectFrom('timeline_events').select('summary').where('contact_id', '=', c.id as string).execute());
    expect(tl.length).toBeGreaterThan(0);
    await expect(run((tx) => updateContact(tx, t, '00000000-0000-7000-8000-000000000000', { fullName: 'X' }, owner))).rejects.toThrow('Không tìm thấy');
  });

  it('lead và đơn hàng trả trang chuẩn', async () => {
    const leads = await run((tx) => listLeads(tx, ListQuery.parse({ pageSize: '5' }), {}));
    const orders = await run((tx) => listOrders(tx, ListQuery.parse({ pageSize: '5', sort: 'total_vnd:desc' }), {}));
    for (const p of [leads, orders]) {
      expect(p).toMatchObject({ page: 1, pageSize: 5 });
      expect(p.items.length).toBeLessThanOrEqual(5);
      expect(p.total).toBeGreaterThanOrEqual(p.items.length);
    }
  });
});
