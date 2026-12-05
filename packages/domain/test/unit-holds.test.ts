import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  clearSampleData, confirmOrder, createContact, createProduct, createOrder, expireStaleHolds, extendHold, getCommerceSettings, getRole, holdUnit, listHolds, loadSampleData,
  previewClearSample, releaseHold, signupTenant, unitStates, productCounts, listProducts, ListQuery, ProductFilter,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('Giữ chỗ căn có hạn, gói bất động sản (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const suffix = Date.now().toString(36);
  beforeAll(async () => { db = createDb({ connectionString: url, max: 3 }); await migrate(db); });
  afterAll(async () => { await db?.destroy(); });

  const setup = async (industry: string, tag: string) => {
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `${tag} ${suffix}`, ownerEmail: `${tag}.${suffix}@giucho.vn`, ownerName: 'Chủ', industry }));
    const t = r.tenant.id;
    const owner: Actor = { type: 'user', id: r.owner!.id };
    const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, t, fn);
    return { t, owner, run };
  };

  it('mẫu bất động sản: giỏ hàng có đủ trạng thái, giao dịch giữ chỗ có hạn; xóa mẫu xóa cả giữ chỗ', async () => {
    const { t, owner, run } = await setup('real_estate', 'bds-mau');
    expect((await run((tx) => getCommerceSettings(tx))).unitHold).toMatchObject({ enabled: true, defaultHoldHours: 48, maxHoldsPerSales: 3 });
    await run((tx) => loadSampleData(tx, t, owner));
    const ids = (await run((tx) => tx.selectFrom('products').select('id').where('unit', '=', 'căn').execute())).map((p) => p.id);
    expect(ids.length).toBe(96);
    const states = await run((tx) => unitStates(tx, ids));
    const count = (s: string) => [...states.values()].filter((x) => x.state === s).length;
    expect(count('held')).toBeGreaterThanOrEqual(5);
    expect(count('deposited')).toBeGreaterThanOrEqual(10);
    expect(count('sold')).toBeGreaterThanOrEqual(15);
    expect(count('available')).toBeGreaterThan(50);
    // Giao dịch "Giữ chỗ" của anh Sơn: căn SG-B-1202 giữ khoảng 6 giờ
    const son = await run((tx) => tx.selectFrom('unit_holds as h').innerJoin('products as p', 'p.id', 'h.product_id').select(['h.expires_at', 'h.deal_id']).where('p.sku', '=', 'SG-B-1202').executeTakeFirstOrThrow());
    expect(son.deal_id).not.toBeNull();
    expect(son.expires_at.getTime() - Date.now()).toBeGreaterThan(5 * 3_600_000);
    expect(son.expires_at.getTime() - Date.now()).toBeLessThan(7 * 3_600_000);

    // K1: trang căn theo cấu hình gói ngành: đếm và lọc theo trạng thái căn, thuộc tính dự án, diện tích, hướng
    const counts = await run((tx) => productCounts(tx));
    expect(counts.view?.mode).toBe('units');
    expect(counts.units).toEqual({ available: count('available'), held: count('held'), deposited: count('deposited'), sold: count('sold') });
    const held = await run((tx) => listProducts(tx, ListQuery.parse({ limit: '100' }), ProductFilter.parse({ unitState: 'held' })));
    expect(held.items).toHaveLength(count('held'));
    const one = held.items[0] as { attrs: Record<string, string | null> };
    expect(one.attrs.project).toBeTruthy();
    expect(one.attrs.area).toMatch(/m²$/);
    expect(one.attrs.direction).toBeTruthy();

    // K2: sale khác (cùng phạm vi khách) chỉ thấy ai đang giữ, không thấy khách; người giữ và chủ thấy khách
    const holdRows = await run((tx) => tx.selectFrom('unit_holds').select(['product_id', 'held_by']).where('status', '=', 'active').where('held_by', 'is not', null).execute());
    const h0 = holdRows[0]!;
    const other = (await run((tx) => tx.selectFrom('users').select('id').where('role', '=', 'sales').where('id', '!=', h0.held_by!).executeTakeFirstOrThrow())).id;
    const all = { scope: 'all' as const, userId: other };
    const asOther = (await run((tx) => unitStates(tx, [h0.product_id], all))).get(h0.product_id)!;
    expect(asOther.hold).toMatchObject({ contactName: null, contactId: null });
    expect(asOther.hold!.heldByName).toBeTruthy();
    const asHolder = (await run((tx) => unitStates(tx, [h0.product_id], { scope: 'all', userId: h0.held_by! }))).get(h0.product_id)!;
    expect(asHolder.hold!.contactName).toBeTruthy();
    expect((await run((tx) => unitStates(tx, [h0.product_id], { scope: 'all', userId: owner.id }, { seeAll: true }))).get(h0.product_id)!.hold!.contactName).toBeTruthy();
    const list = await run((tx) => listHolds(tx, {}, all));
    expect(list.filter((x) => x.held_by !== other).every((x) => x.contact_name === null)).toBe(true);
    expect((await run((tx) => listHolds(tx, {}, all, { seeAll: true }))).every((x) => x.contact_name)).toBe(true);

    const preview = await run((tx) => previewClearSample(tx, t));
    await run((tx) => clearSampleData(tx, t, preview.total, owner));
    expect(await run((tx) => tx.selectFrom('unit_holds').select('id').execute())).toEqual([]);
  }, 90_000);

  it('giữ, chặn khách khác, giới hạn số căn, gia hạn, trả, hết hạn tự trả, cọc chuyển giữ chỗ', async () => {
    const { t, owner, run } = await setup('real_estate', 'bds');
    const branch = (await run((tx) => tx.selectFrom('branches').select('id').executeTakeFirstOrThrow())).id;
    const sales = await run(async (tx) => (await tx.insertInto('users').values({ tenant_id: t, id: crypto.randomUUID(), email: `sale.${suffix}@giucho.vn`, full_name: 'Sale Một', role: 'sales' } as never).returning('id').executeTakeFirstOrThrow()).id);
    const sale: Actor = { type: 'user', id: sales };
    const units: string[] = [];
    for (let i = 1; i <= 5; i++) {
      const p = await run((tx) => createProduct(tx, t, { sku: `U${i}-${suffix}`, name: `Căn ${i}`, unit: 'căn', priceVnd: 3_000_000_000, vatRate: 0, trackStock: true, openingStock: 1 }, owner, { branchId: branch }));
      units.push(p.id);
    }
    const a = (await run((tx) => createContact(tx, t, { fullName: 'Khách A', phone: '0912000001' }, owner))).id;
    const b = (await run((tx) => createContact(tx, t, { fullName: 'Khách B', phone: '0912000002' }, owner))).id;

    const h1 = await run((tx) => holdUnit(tx, t, { productId: units[0]!, contactId: a }, sale));
    expect(h1.expires_at.getTime() - Date.now()).toBeGreaterThan(47 * 3_600_000);
    // Việc nhắc hạn giao cho người giữ
    expect(await run((tx) => tx.selectFrom('tasks').select(['assignee_id', 'kind']).where('ref_id', '=', h1.id).executeTakeFirst())).toMatchObject({ assignee_id: sales, kind: 'hold_expiry' });
    await expect(run((tx) => holdUnit(tx, t, { productId: units[0]!, contactId: b }, owner, { unlimited: true }))).rejects.toThrow(/giữ chỗ cho khách khác/);
    await expect(run((tx) => holdUnit(tx, t, { productId: units[0]!, contactId: a }, sale))).rejects.toThrow(/gia hạn/);
    // Tối đa 3 căn mỗi nhân viên
    await run((tx) => holdUnit(tx, t, { productId: units[1]!, contactId: a }, sale));
    await run((tx) => holdUnit(tx, t, { productId: units[2]!, contactId: b }, sale));
    await expect(run((tx) => holdUnit(tx, t, { productId: units[3]!, contactId: b }, sale))).rejects.toThrow(/tối đa 3 căn/);
    expect((await run((tx) => listHolds(tx, { mine: 'true' }, { scope: 'all', userId: sales }))).length).toBe(3);

    // Gia hạn tối đa 2 lần với nhân viên
    await run((tx) => extendHold(tx, t, h1.id, { hours: 24 }, sale));
    await run((tx) => extendHold(tx, t, h1.id, { hours: 24 }, sale));
    await expect(run((tx) => extendHold(tx, t, h1.id, { hours: 24 }, sale))).rejects.toThrow(/gia hạn 2 lần/);
    const ext = await run((tx) => extendHold(tx, t, h1.id, { hours: 24 }, owner, { unlimited: true }));
    expect(ext.expires_at.getTime() - Date.now()).toBeGreaterThan((48 + 72 - 1) * 3_600_000);

    // Khách B không cọc được căn đang giữ cho khách A
    const ob = await run((tx) => createOrder(tx, t, { contactId: b, items: [{ productId: units[0]!, quantity: 1 }] }, owner));
    await expect(run((tx) => confirmOrder(tx, t, ob.id, owner))).rejects.toThrow(/giữ chỗ cho khách khác/);
    // Khách A cọc: giữ chỗ chuyển thành đã cọc, căn sang trạng thái Đã cọc
    const oa = await run((tx) => createOrder(tx, t, { contactId: a, items: [{ productId: units[0]!, quantity: 1 }] }, owner));
    await run((tx) => confirmOrder(tx, t, oa.id, owner));
    expect(await run((tx) => tx.selectFrom('unit_holds').select(['status', 'order_id']).where('id', '=', h1.id).executeTakeFirstOrThrow())).toEqual({ status: 'converted', order_id: oa.id });
    expect((await run((tx) => unitStates(tx, [units[0]!]))).get(units[0]!)!.state).toBe('deposited');
    expect(await run((tx) => tx.selectFrom('tasks').select('status').where('ref_id', '=', h1.id).executeTakeFirstOrThrow())).toEqual({ status: 'done' });

    // Trả căn trước hạn: chỉ người giữ hoặc quản lý
    const h2 = (await run((tx) => listHolds(tx, { productId: units[1]! })))[0]!;
    const other: Actor = { type: 'user', id: owner.id! };
    await expect(run((tx) => releaseHold(tx, t, h2.id, {}, other))).rejects.toThrow(/người giữ chỗ hoặc quản lý/);
    await run((tx) => releaseHold(tx, t, h2.id, { reason: 'Khách đổi ý' }, sale));
    expect((await run((tx) => unitStates(tx, [units[1]!]))).get(units[1]!)!.state).toBe('available');

    // Hết hạn: bộ quét trả căn, báo người giữ; căn giữ lại được cho khách khác
    const h3 = (await run((tx) => listHolds(tx, { productId: units[2]! })))[0]!;
    const expired = await run((tx) => expireStaleHolds(tx, t, new Date(Date.now() + 49 * 3_600_000)));
    expect(expired.map((x) => x.id)).toContain(h3.id);
    expect((await run((tx) => unitStates(tx, [units[2]!]))).get(units[2]!)!.state).toBe('available');
    await run((tx) => holdUnit(tx, t, { productId: units[2]!, contactId: a }, sale));

    // Phạm vi "own": nhân viên khác không thấy tên khách đang giữ
    const st = await run((tx) => unitStates(tx, [units[2]!], { scope: 'own', userId: crypto.randomUUID() }));
    expect(st.get(units[2]!)!.hold?.contactName).toBeNull();
    // Cửa hàng khác không thấy giữ chỗ (RLS)
    const x = await setup('retail', 'khac');
    expect(await x.run((tx) => tx.selectFrom('unit_holds').select('id').execute())).toEqual([]);
    await expect(x.run((tx) => holdUnit(tx, x.t, { productId: units[3]!, contactId: a }, x.owner))).rejects.toThrow(/chưa bật giữ chỗ/);
  }, 60_000);

  it('phòng khám: bác sĩ (sales) được xem trường nhạy cảm, lễ tân (support) thì không', async () => {
    const { run } = await setup('clinic', 'pk');
    const has = async (k: string, r = run) => (await r((tx) => getRole(tx, k)))!.permissions.includes('contact:sensitive');
    expect(await has('sales')).toBe(true);
    expect(await has('manager')).toBe(true);
    expect(await has('support')).toBe(false);
    const spa = await setup('spa', 'spa');
    expect(await has('sales', spa.run)).toBe(false);
  });
});
