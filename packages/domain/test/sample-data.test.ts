import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  clearSampleData, createOrder, industryPack, getCommerceSettings, INDUSTRY_KEYS, priceLines, setDealItems, updateCommerceSettings, isSampleContact, loadSampleData, previewClearSample, sampleStatus, SAMPLES, signupTenant,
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

      // L1: lịch hẹn mẫu nằm trong bảng lịch hẹn (hiện ở trang Lịch hẹn), có lịch hôm nay, lịch đã qua không còn "đã đặt"
      const appts = await run((tx) => tx.selectFrom('appointments').select(['status', 'starts_at']).execute());
      if (appts.length) {
        const todayVn = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
        // Ngành có lịch sinh tự động (spa, phòng khám, bán lẻ) luôn có vài lịch hôm nay
        if (SAMPLES[industry].generatedAppointments) expect(appts.some((a) => new Date(new Date(a.starts_at).getTime() + 7 * 3_600_000).toISOString().slice(0, 10) === todayVn), 'có lịch hôm nay').toBe(true);
        expect(appts.filter((a) => new Date(a.starts_at).getTime() < Date.now() - 3 * 3_600_000).every((a) => a.status !== 'booked')).toBe(true);
      }
      expect(loaded.counts.appointments ?? 0).toBe(appts.length);

      // K6: khách sinh thêm có sale phụ trách xoay vòng; khoảng nửa có trường riêng của ngành (gồm trường nhạy cảm)
      const sample = SAMPLES[industry];
      const gen = await run((tx) => tx.selectFrom('contacts').select(['owner_id', 'custom']).where('phone', 'like', '01000005%').execute());
      if (sample.users.some((u) => u.role === 'sales')) {
        expect(gen.every((c) => c.owner_id && c.owner_id !== owner.id)).toBe(true);
        expect(new Set(gen.map((c) => c.owner_id)).size).toBeGreaterThan(1);
      }
      const pack = industryPack(industry);
      const contactFields = pack.customFields.filter((f) => f.entity === 'contact');
      if (contactFields.length) {
        const filled = gen.filter((c) => Object.keys(c.custom as object).length > 0).length;
        expect(filled).toBeGreaterThan(gen.length * 0.25);
        expect(filled).toBeLessThan(gen.length * 0.75);
        const sensitive = contactFields.find((f) => f.sensitive);
        if (sensitive) expect(gen.some((c) => (c.custom as Record<string, unknown>)[sensitive.key])).toBe(true);
      }
      // Báo giá do sale phụ trách khách tạo; 2 giao dịch ngân hàng chưa khớp; đơn xác nhận theo ngày đơn mẫu
      const quotes = await run((tx) => tx.selectFrom('quotes').innerJoin('contacts', 'contacts.id', 'quotes.contact_id').select(['quotes.owner_id', 'contacts.owner_id as contact_owner']).execute());
      for (const q of quotes) if (q.contact_owner) expect(q.owner_id).toBe(q.contact_owner);
      expect(await run((tx) => tx.selectFrom('bank_transactions').select('id').where('status', '=', 'unmatched').execute())).toHaveLength(2);
      const confirmed = await run((tx) => tx.selectFrom('orders').select(['confirmed_at', 'created_at']).where('confirmed_at', 'is not', null).execute());
      expect(confirmed.every((o) => +new Date(o.confirmed_at!) === +new Date(o.created_at))).toBe(true);
      expect(confirmed.some((o) => +new Date(o.confirmed_at!) < Date.now() - 7 * 86_400_000)).toBe(true);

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

      expect(await run((tx) => tx.selectFrom('bank_transactions').select('id').where('status', '=', 'unmatched').execute())).toHaveLength(0);
      for (const table of ['contacts', 'leads', 'deals', 'orders', 'order_items', 'payments', 'quotes', 'conversations', 'messages', 'tasks', 'appointments', 'products', 'stock_levels', 'timeline_events']) {
        expect(await count(run, table), table).toBe(0);
      }
      expect(await count(run, 'users')).toBeLessThanOrEqual(3); // chủ cửa hàng (và agent, workflow nếu có)
      expect(await count(run, 'branches')).toBe(1);
      // Cấu hình ở lại (S05)
      expect({ stages: await count(run, 'pipeline_stages'), fields: await count(run, 'custom_field_defs'), canned: await count(run, 'canned_responses') }).toEqual(configBefore);
      expect((await run((tx) => sampleStatus(tx, t))).canLoad).toBe(true);
    }, 60_000);
  }

  it('nội thất: số lượng lẻ theo đơn vị (md, m² 2 chữ số), đơn vị khác và hàng tồn kho phải nguyên', async () => {
    const { t, owner, run } = await setup('furniture');
    const cs = await run((tx) => getCommerceSettings(tx));
    expect(cs.quantityDecimals).toMatchObject({ md: 2, 'm²': 2 });
    await run((tx) => loadSampleData(tx, t, owner));
    // Dữ liệu mẫu có dòng lẻ (3,2 md) trong đơn và báo giá
    const odd = await run((tx) => tx.selectFrom('order_items').select(['quantity', 'unit']).execute());
    const qodd = await run((tx) => tx.selectFrom('quote_items').select(['quantity', 'unit']).execute());
    expect([...odd, ...qodd].some((i) => !Number.isInteger(i.quantity) && ['md', 'm²'].includes(i.unit ?? ''))).toBe(true);

    const md = await run((tx) => tx.selectFrom('products').select(['id', 'price_vnd']).where('unit', '=', 'md').where('track_stock', '=', false).executeTakeFirstOrThrow());
    const r = await run((tx) => priceLines(tx, [{ productId: md.id, quantity: 3.2 }], { pricesIncludeVat: true }));
    expect(r.lines[0]!.quantity).toBe(3.2);
    expect(r.totals.subtotal).toBe(Math.round(Number(md.price_vnd) * 3.2));
    await expect(run((tx) => priceLines(tx, [{ productId: md.id, quantity: 3.215 }], { pricesIncludeVat: true }))).rejects.toThrow(/tối đa 2 chữ số/);
    const other = await run((tx) => tx.selectFrom('products').select('id').where('unit', 'not in', ['md', 'm²']).executeTakeFirstOrThrow());
    await expect(run((tx) => priceLines(tx, [{ productId: other.id, quantity: 1.5 }], { pricesIncludeVat: true }))).rejects.toThrow(/số nguyên/);

    // Cơ hội cũng nhận số lẻ; chủ cửa hàng đổi cấu hình thì áp ngay
    const deal = await run((tx) => tx.selectFrom('deals').select('id').where('status', '=', 'open').executeTakeFirstOrThrow());
    const dd = await run((tx) => setDealItems(tx, t, deal.id, { items: [{ productId: md.id, quantity: 2.5 }] }, owner, { unlimitedDiscount: true }));
    expect(dd.items[0]!.quantity).toBe(2.5);
    await run((tx) => updateCommerceSettings(tx, t, { quantityDecimals: { MD: 1 } }, owner));
    expect((await run((tx) => getCommerceSettings(tx))).quantityDecimals).toEqual({ md: 1 });
    await expect(run((tx) => priceLines(tx, [{ productId: md.id, quantity: 3.25 }], { pricesIncludeVat: true }))).rejects.toThrow(/tối đa 1 chữ số/);
  }, 60_000);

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
