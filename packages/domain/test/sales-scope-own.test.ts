import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, newId, withSystem, withTenant, type Db } from '@crm/db';
import { SYSTEM_ROLES } from '@crm/auth';
import type { Actor } from '@crm/contracts';
import {
  createContact, getRole, listContacts, ListQuery, loadSampleData, phoneOwnedElsewhere, searchContacts, signupTenant, type DataAccess,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('Vai sale mặc định chỉ thấy khách mình phụ trách (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let tenantId: string;
  let owner: Actor;
  let sale: DataAccess;
  let otherSale: string;
  const suffix = Date.now().toString(36);
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, tenantId, fn);
  const count = (a?: DataAccess) => run(async (tx) => (await listContacts(tx, ListQuery.parse({ pageSize: '1' }), {}, a)).total);

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 4 });
    await migrate(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Spa phạm vi ${suffix}`, ownerEmail: `chu.${suffix}@pv.vn`, ownerName: 'Chủ', industry: 'spa' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
    await run((tx) => loadSampleData(tx, tenantId, owner));
    // Nhân viên bán hàng mẫu có nhiều khách nhất và một nhân viên khác
    const owners = await run((tx) => tx.selectFrom('contacts').innerJoin('users', 'users.id', 'contacts.owner_id')
      .select(['contacts.owner_id', (eb) => eb.fn.countAll<number>().as('n')]).where('users.id', '!=', owner.id).groupBy('contacts.owner_id').orderBy('n', 'desc').execute());
    sale = { scope: SYSTEM_ROLES.sales.dataScope, userId: owners[0]!.owner_id! };
    otherSale = owners[1]!.owner_id!;
  });
  afterAll(async () => { await db?.destroy(); });

  it('mặc định vai sale là "own"; cửa hàng chưa sửa vai sale nhận mặc định mới', async () => {
    expect(SYSTEM_ROLES.sales.dataScope).toBe('own');
    expect((await run((tx) => getRole(tx, 'sales')))?.dataScope).toBe('own');
  });

  it('sale chỉ thấy khách mình phụ trách; chủ thấy toàn bộ', async () => {
    const all = await count();
    const mine = await count(sale);
    expect(all).toBeGreaterThan(20);
    expect(mine).toBeGreaterThan(0);
    expect(mine).toBeLessThan(all);
  });

  it('khách chưa của mình nhưng mình được giao hội thoại hoặc lead thì vẫn mở được hồ sơ', async () => {
    const before = await count(sale);
    const c1 = await run((tx) => createContact(tx, tenantId, { fullName: `Khách lạ ${suffix}`, phone: null } as never, { type: 'system', id: 'inbox' }));
    expect(c1.owner_id).toBeNull();
    expect(await count(sale)).toBe(before);
    await run((tx) => tx.insertInto('conversations').values({ tenant_id: tenantId, id: newId(), contact_id: c1.id, channel: 'zalo', channel_account_id: null, assignee_id: sale.userId, last_human_reply_at: null, last_message_at: new Date() }).execute());
    expect(await count(sale)).toBe(before + 1);
    const c2 = await run((tx) => createContact(tx, tenantId, { fullName: `Khách lead ${suffix}`, phone: null } as never, { type: 'system', id: 'web' }));
    await run((tx) => tx.insertInto('leads').values({ tenant_id: tenantId, id: newId(), contact_id: c2.id, source: 'web', score: null, score_reason: null, owner_id: sale.userId }).execute());
    expect(await count(sale)).toBe(before + 2);
  });

  it('SĐT của khách người khác: tìm không lộ hồ sơ, tạo mới bị chặn kèm tên người phụ trách', async () => {
    const phone = '0912' + String(Date.now()).slice(-6);
    await run((tx) => createContact(tx, tenantId, { fullName: `Khách của người khác ${suffix}`, phone } as never, { type: 'user', id: otherSale }));
    expect(await run((tx) => searchContacts(tx, { query: phone }, sale))).toHaveLength(0);
    const taken = await run((tx) => phoneOwnedElsewhere(tx, phone, sale));
    expect(taken?.ownerName).toBeTruthy();
    await expect(run((tx) => createContact(tx, tenantId, { fullName: 'Trùng', phone } as never, { type: 'user', id: sale.userId }, { access: sale })))
      .rejects.toThrow(/đang do .* phụ trách/);
    // Chủ (toàn cửa hàng) thì không bị chặn bởi kiểm tra này
    expect(await run((tx) => phoneOwnedElsewhere(tx, phone, undefined))).toBeNull();
  });
});
