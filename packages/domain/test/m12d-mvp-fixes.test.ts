import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, seedDemo, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  connectShop, createProduct, defaultBranchId, listMarketplaceOrders, listShops, ListQuery, marketplaceCounts, receiveMarketplaceOrder, receiveStock,
  retryMarketplaceOrder, saveBranch, signupTenant, updateShop,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('Sửa sau dùng thử MVP: đơn sàn thiếu hàng, kho sàn mặc định (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let tenantId: string;
  let owner: Actor;
  let mainBranch: string;
  let stockBranch: string;
  let shopId: string;
  let pA: string;
  const suffix = Date.now().toString(36);
  const sys: Actor = { type: 'integration', id: 'mock-shopee' };
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, tenantId, fn);
  const now = new Date().toISOString();
  const mo = (externalOrderId: string, status: string, qty: number) => ({
    externalOrderId, status, buyer: { externalId: `buyer-${externalOrderId}`, name: 'Người mua sàn', phone: null },
    lines: [{ externalItemId: 'i-a', externalSku: `A-${suffix}`, name: 'Áo thun', quantity: qty, unitPriceVnd: 139_000 }],
    totalVnd: qty * 139_000, shippingFeeVnd: 0, placedAt: now, updatedAt: now,
  });
  const notes = () => run((tx) => tx.selectFrom('notifications').select(['user_id', 'title', 'link']).where('title', 'like', '%chưa cập nhật được%').execute());

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 4 });
    await migrate(db);
    await seedDemo(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Sàn MVP ${suffix}`, ownerEmail: `chu.${suffix}@mvp.vn`, ownerName: 'Chủ MVP' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
    mainBranch = await run((tx) => defaultBranchId(tx));
    stockBranch = (await run((tx) => saveBranch(tx, tenantId, null, { name: 'Kho online' }, owner))).id;
    pA = (await run((tx) => createProduct(tx, tenantId, { sku: `A-${suffix}`, name: 'Áo thun', priceVnd: 150_000, vatRate: 8, openingStock: 5, trackStock: true }, owner, { branchId: stockBranch }))).id;
  });
  afterAll(async () => { await db?.destroy(); });

  it('N4: kết nối shop sàn mặc định chọn chi nhánh còn nhiều hàng nhất, không phải chi nhánh đầu tiên đang trống', async () => {
    const shop = await run((tx) => connectShop(tx, tenantId, { platform: 'shopee', adapter: 'mock-shopee', externalShopId: `shop-${suffix}`, name: 'Shop thử' }, owner));
    shopId = shop.id;
    expect(shop.branch_id).toBe(stockBranch);
    expect(shop.branch_id).not.toBe(mainBranch);
  });

  it('N3: đơn sàn đã xác nhận mà kho shop không đủ hàng: ghi lý do, đếm "chưa cập nhật được", báo người phụ trách và chủ một lần; nhập hàng rồi thử lại thì hết lỗi', async () => {
    // Kho sàn là chi nhánh trống
    await run((tx) => updateShop(tx, tenantId, shopId, { branchId: mainBranch, ownerId: owner.id }, owner));
    const r = await run((tx) => receiveMarketplaceOrder(tx, tenantId, shopId, mo('THIEU1', 'confirmed', 2), sys));
    expect(r.orderId).toBeTruthy();
    const o = await run((tx) => tx.selectFrom('orders').select('status').where('id', '=', r.orderId!).executeTakeFirstOrThrow());
    expect(o.status).toBe('draft');

    expect(await run((tx) => marketplaceCounts(tx))).toMatchObject({ syncFailed: 1 });
    const failed = await run((tx) => listMarketplaceOrders(tx, ListQuery.parse({}), { syncFailed: '1' })) as { items: any[] };
    expect(failed.items).toHaveLength(1);
    expect(failed.items[0].sync_error).toBeTruthy();
    expect((await run((tx) => listShops(tx))).find((s) => s.id === shopId)?.sync_failed).toBe(1);
    // Người phụ trách cũng là chủ: một thông báo, có link tới danh sách đơn lỗi
    let n = await notes();
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ user_id: owner.id, link: '/marketplaces?tab=orders&syncFailed=1' });

    // Sàn gửi lại webhook cùng trạng thái: không báo lặp
    await run((tx) => receiveMarketplaceOrder(tx, tenantId, shopId, mo('THIEU1', 'confirmed', 2), sys));
    expect(await notes()).toHaveLength(1);

    // Thử lại khi vẫn thiếu: còn lỗi
    const still = await run((tx) => retryMarketplaceOrder(tx, tenantId, failed.items[0].id, owner));
    expect(still.syncError).toBeTruthy();

    // Nhập hàng vào kho của đơn rồi thử lại: đơn chuyển Đã xác nhận, hết lỗi
    await run((tx) => receiveStock(tx, tenantId, { productId: pA, branchId: mainBranch, quantity: 10 }, owner));
    const ok = await run((tx) => retryMarketplaceOrder(tx, tenantId, failed.items[0].id, owner));
    expect(ok.syncError).toBeNull();
    const o2 = await run((tx) => tx.selectFrom('orders').select('status').where('id', '=', r.orderId!).executeTakeFirstOrThrow());
    expect(o2.status).toBe('confirmed');
    expect(await run((tx) => marketplaceCounts(tx))).toMatchObject({ syncFailed: 0 });
    n = await notes();
    expect(n).toHaveLength(1);
  });
});
