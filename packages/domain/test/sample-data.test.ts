import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  clearSampleData, createOrder, INDUSTRY_KEYS, isSampleContact, loadSampleData, previewClearSample, sampleStatus, SAMPLES, signupTenant,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('Dữ liệu mẫu theo ngành (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const suffix = Date.now().toString(36);
  beforeAll(async () => { db = createDb({ connectionString: url, max: 3 }); await migrate(db); });
  afterAll(async () => { await db?.destroy(); });

  const setup = async (industry: string) => {
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Mẫu ${industry} ${suffix}`, ownerEmail: `${industry}.${suffix}@mau.vn`, ownerName: 'Chủ', industry }));
    const t = r.tenant.id;
    const owner: Actor = { type: 'user', id: r.owner!.id };
    const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, t, fn);
    return { t, owner, run };
  };
  const count = (run: any, table: string) => run((tx: any) => tx.selectFrom(table).select((eb: any) => eb.fn.countAll().as('n')).executeTakeFirst()).then((x: any) => Number(x.n));

  for (const industry of INDUSTRY_KEYS) {
    it(`${industry}: nạp đủ, mọi bản ghi được đánh dấu, xóa sạch nhưng giữ cấu hình`, async () => {
      const { t, owner, run } = await setup(industry);
      const configBefore = { stages: await count(run, 'pipeline_stages'), fields: await count(run, 'custom_field_defs'), canned: await count(run, 'canned_responses') };
      const loaded = await run((tx) => loadSampleData(tx, t, owner));
      expect(loaded.counts.contacts).toBeGreaterThanOrEqual(SAMPLES[industry].contactCount);
      expect(loaded.counts.orders ?? 0).toBeGreaterThan(0);
      expect(await count(run, 'contacts')).toBe(loaded.counts.contacts);
      // SĐT mẫu đầu 0100, email @example.vn (S02)
      const phones = await run((tx) => tx.selectFrom('contacts').select('phone').where('phone', 'is not', null).execute());
      expect(phones.every((p) => p.phone!.startsWith('0100'))).toBe(true);
      const staff = await run((tx) => tx.selectFrom('users').select(['email', 'account_id']).where('role', '!=', 'owner').where('role', 'not in', ['agent', 'workflow']).execute());
      expect(staff.every((u) => u.email.endsWith('@example.vn') && u.account_id === null)).toBe(true);

      // Nạp lần hai bị chặn (S04)
      await expect(run((tx) => loadSampleData(tx, t, owner))).rejects.toThrow(/đang có dữ liệu mẫu/);
      const st = await run((tx) => sampleStatus(tx, t));
      expect(st.active?.industry).toBe(industry);

      // Người dùng tạo đơn cho khách mẫu: đơn đó cũng bị xóa (S03)
      const c = await run((tx) => tx.selectFrom('contacts').select('id').orderBy('created_at', 'desc').executeTakeFirstOrThrow());
      expect(await run((tx) => isSampleContact(tx, t, c.id))).toBe(true);
      const p = await run((tx) => tx.selectFrom('products').select('id').where('track_stock', '=', false).executeTakeFirst())
        ?? await run((tx) => tx.selectFrom('products').select('id').executeTakeFirstOrThrow());
      await run((tx) => createOrder(tx, t, { contactId: c.id, items: [{ productId: p.id, quantity: 1 }] }, owner));

      const preview = await run((tx) => previewClearSample(tx, t));
      expect(preview.total).toBeGreaterThan(0);
      await expect(run((tx) => clearSampleData(tx, t, preview.total - 1, owner))).rejects.toThrow(/thay đổi/);
      await run((tx) => clearSampleData(tx, t, preview.total, owner));

      for (const table of ['contacts', 'leads', 'deals', 'orders', 'order_items', 'payments', 'quotes', 'conversations', 'messages', 'tasks', 'products', 'stock_levels', 'timeline_events']) {
        expect(await count(run, table), table).toBe(0);
      }
      expect(await count(run, 'users')).toBeLessThanOrEqual(3); // chủ cửa hàng (và agent, workflow nếu có)
      expect(await count(run, 'branches')).toBe(1);
      // Cấu hình ở lại (S05)
      expect({ stages: await count(run, 'pipeline_stages'), fields: await count(run, 'custom_field_defs'), canned: await count(run, 'canned_responses') }).toEqual(configBefore);
      expect((await run((tx) => sampleStatus(tx, t))).canLoad).toBe(true);
    }, 60_000);
  }

  it('cửa hàng đã có hơn 50 khách thật thì không nạp mẫu (S06); dữ liệu mẫu không lọt sang cửa hàng khác', async () => {
    const a = await setup('retail');
    await a.run(async (tx) => {
      for (let i = 0; i < 51; i++) await tx.insertInto('contacts').values({ tenant_id: a.t, id: crypto.randomUUID(), full_name: `Khách thật ${i}` } as never).execute();
    });
    const st = await a.run((tx) => sampleStatus(tx, a.t));
    expect(st.canLoad).toBe(false);
    await expect(a.run((tx) => loadSampleData(tx, a.t, a.owner))).rejects.toThrow(/hơn 50 khách thật/);

    const b = await setup('spa');
    await b.run((tx) => loadSampleData(tx, b.t, b.owner));
    expect(await a.run((tx) => tx.selectFrom('sample_records').select('record_id').execute())).toEqual([]);
  }, 60_000);
});
