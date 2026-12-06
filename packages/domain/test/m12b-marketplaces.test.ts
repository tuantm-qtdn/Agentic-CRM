import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, seedDemo, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  collectionReminders, connectShop, createProduct, listMarketplaceItems, listMarketplaceOrders, ListQuery, marketplaceCounts, matchMarketplaceItem,
  receiveMarketplaceOrder, saveBranch, signupTenant, updateShop,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('M12b: đơn sàn TMĐT (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let tenantId: string;
  let owner: Actor;
  let branch2: string;
  let shopId: string;
  let pA: string;
  let pB: string;
  const suffix = Date.now().toString(36);
  const sys: Actor = { type: 'integration', id: 'mock-shopee' };
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, tenantId, fn);
  const stock = async (productId: string, branchId: string) => {
    const r = await run((tx) => tx.selectFrom('stock_levels').select(['on_hand', 'reserved']).where('product_id', '=', productId).where('branch_id', '=', branchId).executeTakeFirst());
    return { onHand: Number(r?.on_hand ?? 0), reserved: Number(r?.reserved ?? 0) };
  };
  const now = new Date().toISOString();
  const mo = (externalOrderId: string, status: string, lines: { item: string; sku?: string; qty: number; price: number }[]) => ({
    externalOrderId, status, buyer: { externalId: `buyer-${externalOrderId}`, name: 'Người mua sàn', phone: null },
    lines: lines.map((l) => ({ externalItemId: l.item, externalSku: l.sku ?? null, name: `Hàng ${l.item}`, quantity: l.qty, unitPriceVnd: l.price })),
    totalVnd: lines.reduce((s, l) => s + l.qty * l.price, 0) + 20_000, shippingFeeVnd: 20_000, platformFeeVnd: 5_000, placedAt: now, updatedAt: now,
  });
  const receive = (o: ReturnType<typeof mo>) => run((tx) => receiveMarketplaceOrder(tx, tenantId, shopId, o, sys));
  const order = (id: string) => run((tx) => tx.selectFrom('orders').selectAll().where('id', '=', id).executeTakeFirstOrThrow());

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 6 });
    await migrate(db);
    await seedDemo(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Shop Sàn ${suffix}`, ownerEmail: `chu.${suffix}@san.vn`, ownerName: 'Chủ Sàn' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
    branch2 = (await run((tx) => saveBranch(tx, tenantId, null, { name: 'Kho online' }, owner))).id;
    pA = (await run((tx) => createProduct(tx, tenantId, { sku: `A-${suffix}`, name: 'Áo thun', priceVnd: 150_000, vatRate: 8, openingStock: 20, trackStock: true }, owner, { branchId: branch2 }))).id;
    pB = (await run((tx) => createProduct(tx, tenantId, { sku: `B-${suffix}`, name: 'Quần jean', priceVnd: 400_000, vatRate: 8, openingStock: 10, trackStock: true }, owner, { branchId: branch2 }))).id;
    shopId = (await run((tx) => connectShop(tx, tenantId, { platform: 'shopee', adapter: 'mock-shopee', externalShopId: `shop-${suffix}`, name: 'Shop Shopee thử' }, owner))).id;
    await run((tx) => updateShop(tx, tenantId, shopId, { branchId: branch2, ownerId: owner.id }, owner));
  });
  afterAll(async () => { await db?.destroy(); });

  it('đơn sàn về Đơn hàng với nguồn Shopee, giá sàn, trừ kho đúng chi nhánh của shop; gửi lại webhook không tạo đơn trùng', async () => {
    const o1 = mo('SP001', 'confirmed', [{ item: 'i-a', sku: `A-${suffix}`, qty: 2, price: 139_000 }]);
    const r = await receive(o1);
    expect(r).toMatchObject({ needsMatching: false, duplicate: false });
    const o = await order(r.orderId!);
    // Giá theo sàn báo (139.000), không theo giá bán trong CRM (150.000)
    expect(o).toMatchObject({ source: 'shopee', status: 'confirmed', branch_id: branch2, owner_id: owner.id });
    expect(Number(o.total_vnd)).toBe(2 * 139_000 + 20_000);
    expect(await stock(pA, branch2)).toEqual({ onHand: 20, reserved: 2 });

    const again = await receive(o1);
    expect(again).toMatchObject({ orderId: r.orderId, duplicate: true });
    const n = await run((tx) => tx.selectFrom('orders').select((eb) => eb.fn.countAll<number>().as('n')).where('source', '=', 'shopee').executeTakeFirstOrThrow());
    expect(Number(n.n)).toBe(1);

    await receive({ ...o1, status: 'shipping' });
    expect(await stock(pA, branch2)).toEqual({ onHand: 18, reserved: 0 });
    // Webhook cũ đến muộn không kéo trạng thái lùi
    await receive({ ...o1, status: 'confirmed' });
    expect((await order(r.orderId!)).status).toBe('shipping');

    await receive({ ...o1, status: 'completed' });
    const done = await order(r.orderId!);
    expect(done).toMatchObject({ status: 'completed', payment_status: 'paid' });
  });

  it('đơn có sản phẩm chưa khớp: báo cần khớp, chưa trừ kho; khớp tay xong thì tạo đơn', async () => {
    const r = await receive(mo('SP002', 'confirmed', [{ item: 'i-b', sku: 'KHONG-CO', qty: 1, price: 380_000 }]));
    expect(r).toMatchObject({ orderId: null, needsMatching: true });
    expect(await run((tx) => marketplaceCounts(tx))).toEqual({ needsMatching: 1, syncFailed: 0 });
    expect(await stock(pB, branch2)).toEqual({ onHand: 10, reserved: 0 });
    const list = await run((tx) => listMarketplaceOrders(tx, ListQuery.parse({}), { needsMatching: '1' })) as { items: any[] };
    expect(list.items[0]).toMatchObject({ external_order_id: 'SP002', needs_matching: true });
    expect(list.items[0]!.note).toMatch(/Cần khớp sản phẩm/);

    const item = (await run((tx) => listMarketplaceItems(tx, ListQuery.parse({}), { unmatched: '1' })) as { items: any[] }).items.find((i) => i.external_item_id === 'i-b')!;
    await run((tx) => matchMarketplaceItem(tx, tenantId, item.id, { productId: pB }, owner));
    expect(await run((tx) => marketplaceCounts(tx))).toEqual({ needsMatching: 0, syncFailed: 0 });
    const after = (await run((tx) => listMarketplaceOrders(tx, ListQuery.parse({}), {})) as { items: any[] }).items.find((i) => i.external_order_id === 'SP002')!;
    expect(after.order_id).toBeTruthy();
    expect(await stock(pB, branch2)).toEqual({ onHand: 10, reserved: 1 });
  });

  it('sàn huỷ đơn: nhả hàng giữ hoặc nhập lại kho; trả hàng: cộng lại kho và mở ticket', async () => {
    const c1 = mo('SP003', 'confirmed', [{ item: 'i-a', qty: 3, price: 139_000 }]);
    await receive(c1);
    expect(await stock(pA, branch2)).toEqual({ onHand: 18, reserved: 3 });
    const rc = await receive({ ...c1, status: 'cancelled' });
    expect((await order(rc.orderId!)).status).toBe('cancelled');
    expect(await stock(pA, branch2)).toEqual({ onHand: 18, reserved: 0 });

    const c2 = mo('SP004', 'shipping', [{ item: 'i-a', qty: 2, price: 139_000 }]);
    await receive(c2);
    expect(await stock(pA, branch2)).toEqual({ onHand: 16, reserved: 0 });
    await receive({ ...c2, status: 'cancelled' });
    expect(await stock(pA, branch2)).toEqual({ onHand: 18, reserved: 0 });

    const c3 = mo('SP005', 'completed', [{ item: 'i-a', qty: 1, price: 139_000 }]);
    const r3 = await receive(c3);
    expect(await stock(pA, branch2)).toEqual({ onHand: 17, reserved: 0 });
    await receive({ ...c3, status: 'returned' });
    await receive({ ...c3, status: 'returned' });
    expect(await stock(pA, branch2)).toEqual({ onHand: 18, reserved: 0 });
    const tickets = await run((tx) => tx.selectFrom('tickets').select(['kind', 'channel']).where('order_id', '=', r3.orderId!).execute());
    expect(tickets).toEqual([{ kind: 'return', channel: 'marketplace' }]);
  });

  it('A3 không nhắc nợ đơn sàn (sàn thu hộ)', async () => {
    const r = await receive(mo('SP006', 'confirmed', [{ item: 'i-a', qty: 1, price: 139_000 }]));
    await run((tx) => tx.updateTable('orders').set({ confirmed_at: new Date(Date.now() - 60 * 86_400_000) }).where('id', '=', r.orderId!).execute());
    const { created } = await run((tx) => collectionReminders(tx, tenantId));
    expect(created.filter((c) => c.refId === r.orderId)).toEqual([]);
    // Đối chứng: cùng đơn đó nếu là đơn thường thì có nhắc nợ
    await run((tx) => tx.updateTable('orders').set({ source: 'manual' }).where('id', '=', r.orderId!).execute());
    const again = await run((tx) => collectionReminders(tx, tenantId));
    expect(again.created.filter((c) => c.refId === r.orderId)).toHaveLength(1);
  });
});
