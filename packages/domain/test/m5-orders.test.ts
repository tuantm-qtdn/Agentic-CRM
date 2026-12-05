import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, seedDemo, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  acceptQuote, cancelOrder, completeOrder, confirmOrder, createContact, CreateContactInput, createOrder, createProduct, createQuote, getOrder, getProduct, getQuote,
  listOrders, ListQuery, listQuotes, listReasons, markOrderPaid, orderCounts, paymentStatus, previewPrice, reopenOrderDraft, sendQuote, shipOrder, signupTenant,
  updateCommerceSettings, updateOrder, updateProduct, updateQuote, vnToday,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe('M5: đơn hàng (không cần DB)', () => {
  it('trạng thái thanh toán tính từ số đã thu', () => {
    expect(paymentStatus(0, 100)).toBe('unpaid');
    expect(paymentStatus(40, 100)).toBe('partial');
    expect(paymentStatus(100, 100)).toBe('paid');
    expect(paymentStatus(120, 100)).toBe('overpaid');
  });
  it('ngày hôm nay theo giờ Việt Nam', () => {
    expect(vnToday(new Date('2026-12-04T17:30:00Z'))).toBe('2026-12-05');
    expect(vnToday(new Date('2026-12-04T16:59:00Z'))).toBe('2026-12-04');
  });
});

describe.skipIf(!url)('M5: đơn hàng, giữ và trừ tồn, báo giá (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let tenantId: string;
  let owner: Actor;
  let branch: string;
  let contactId: string;
  const suffix = Date.now().toString(36);
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, tenantId, fn);
  const product = (sku: string, priceVnd: number, vatRate: 0 | 5 | 8 | 10, openingStock?: number, trackStock = true) =>
    run((tx) => createProduct(tx, tenantId, { sku: `${sku}-${suffix}`, name: `SP ${sku}`, priceVnd, vatRate, openingStock, trackStock }, owner, { branchId: branch }));
  const stock = async (id: string) => {
    const p = await run((tx) => getProduct(tx, id));
    return { onHand: p.on_hand, reserved: p.reserved };
  };
  const reason = async (label: string) => (await run((tx) => listReasons(tx, 'order_cancelled'))).find((r) => r.label === label)!;

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 6 });
    await migrate(db);
    await seedDemo(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Shop Đơn ${suffix}`, ownerEmail: `chu.${suffix}@don.vn`, ownerName: 'Chủ Đơn' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
    branch = (await run((tx) => tx.selectFrom('branches').select('id').executeTakeFirstOrThrow())).id;
    contactId = (await run((tx) => createContact(tx, tenantId, CreateContactInput.parse({ fullName: `Chị Lan ${suffix}`, phone: '0912345678', address: '12 Lê Lợi, Huế' }), owner))).id;
  });
  afterAll(async () => { await db?.destroy(); });

  it('tính tiền: chiết khấu dòng và đơn, VAT theo từng dòng, giá gồm hoặc chưa gồm VAT', async () => {
    const a = await product('A', 100_000, 10, 50);
    const b = await product('B', 55_555, 8, 50);
    const items = [{ productId: a.id, quantity: 2, discountPct: 10 }, { productId: b.id, quantity: 1 }];
    const incl = await run((tx) => previewPrice(tx, { items, discountVnd: 10_001, shippingFeeVnd: 30_000 }));
    // A: 200.000 − 10% = 180.000; B: 55.555; CK đơn 10.001 chia theo tỉ lệ: A 7.642, B 2.359
    expect(incl.lines.map((l) => [l.lineTotal, l.vatVnd])).toEqual([[180_000, 15_669], [55_555, 3_940]]);
    expect(incl.totals).toEqual({ subtotal: 235_555, discount: 10_001, shippingFee: 30_000, vat: 19_609, total: 255_554, pricesIncludeVat: true });

    await run((tx) => updateCommerceSettings(tx, tenantId, { pricesIncludeVat: false }, owner));
    const excl = await run((tx) => previewPrice(tx, { items, discountVnd: 10_001, shippingFeeVnd: 30_000 }));
    expect(excl.totals).toMatchObject({ vat: 21_492, total: 277_046, pricesIncludeVat: false });
    await run((tx) => updateCommerceSettings(tx, tenantId, { pricesIncludeVat: true }, owner));

    // Hạn mức chiết khấu mặc định 20%: vượt thì chặn, người không giới hạn thì được
    await expect(run((tx) => previewPrice(tx, { items: [{ productId: a.id, quantity: 1, discountPct: 25 }] }))).rejects.toThrow(/vượt hạn mức/);
    await expect(run((tx) => previewPrice(tx, { items: [{ productId: a.id, quantity: 1, discountPct: 25 }] }, { unlimitedDiscount: true }))).resolves.toBeTruthy();
    await expect(run((tx) => previewPrice(tx, { items: [{ productId: a.id, quantity: 1 }], discountVnd: 200_000 }))).rejects.toThrow(/lớn hơn tiền hàng/);
  });

  it('vòng đời đơn: xác nhận giữ hàng, về nháp nhả hàng, giao trừ tồn, hủy lúc đang giao nhập lại kho', async () => {
    const p = await product('C', 200_000, 0, 5);
    const o = await run((tx) => createOrder(tx, tenantId, { contactId, items: [{ productId: p.id, quantity: 2 }] }, owner, { branchId: branch }));
    expect(o).toMatchObject({ status: 'draft', payment_status: 'unpaid', recipient_name: `Chị Lan ${suffix}`, ship_address: '12 Lê Lợi, Huế', source: 'manual' });
    expect(await stock(p.id)).toEqual({ onHand: 5, reserved: 0 });

    await run((tx) => confirmOrder(tx, tenantId, o.id, owner));
    expect(await stock(p.id)).toEqual({ onHand: 5, reserved: 2 });
    // Đã xác nhận: không đổi hàng, vẫn đổi được địa chỉ giao
    await expect(run((tx) => updateOrder(tx, tenantId, o.id, { items: [{ productId: p.id, quantity: 1 }] }, owner))).rejects.toThrow(/đưa đơn về nháp/);
    const moved = await run((tx) => updateOrder(tx, tenantId, o.id, { shipAddress: '5 Trần Phú, Huế' }, owner));
    expect(moved.ship_address).toBe('5 Trần Phú, Huế');

    await run((tx) => reopenOrderDraft(tx, tenantId, o.id, owner));
    expect(await stock(p.id)).toEqual({ onHand: 5, reserved: 0 });
    const edited = await run((tx) => updateOrder(tx, tenantId, o.id, { items: [{ productId: p.id, quantity: 3 }] }, owner));
    expect(edited.total_vnd).toBe(600_000);
    await run((tx) => confirmOrder(tx, tenantId, o.id, owner));
    await run((tx) => shipOrder(tx, tenantId, o.id, owner));
    expect(await stock(p.id)).toEqual({ onHand: 2, reserved: 0 });

    await expect(run((tx) => cancelOrder(tx, tenantId, o.id, {}, owner))).rejects.toThrow(/lý do/);
    const other = await reason('Khác');
    await expect(run((tx) => cancelOrder(tx, tenantId, o.id, { reasonId: other.id }, owner))).rejects.toThrow(/ghi chú/);
    const refused = await reason('Khách không nhận hàng');
    const c = await run((tx) => cancelOrder(tx, tenantId, o.id, { reasonId: refused.id }, owner));
    expect(c).toMatchObject({ status: 'cancelled', cancel_reason_label: 'Khách không nhận hàng' });
    expect(await stock(p.id)).toEqual({ onHand: 5, reserved: 0 });
    expect(c.history.map((h) => h.to_status)).toEqual(['cancelled', 'shipping', 'confirmed', 'draft', 'confirmed', 'draft']);
  });

  it('hai đơn xác nhận cùng lúc với hàng chỉ đủ một đơn: chỉ một đơn được giữ hàng', async () => {
    const p = await product('D', 50_000, 0, 3);
    const mk = () => run((tx) => createOrder(tx, tenantId, { contactId, items: [{ productId: p.id, quantity: 2 }] }, owner, { branchId: branch }));
    const [o1, o2] = [await mk(), await mk()];
    const res = await Promise.allSettled([run((tx) => confirmOrder(tx, tenantId, o1.id, owner)), run((tx) => confirmOrder(tx, tenantId, o2.id, owner))]);
    expect(res.filter((r) => r.status === 'fulfilled').length).toBe(1);
    const failed = res.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(String(failed.reason.message)).toMatch(/Kho không đủ hàng: SP D.*cần 2, còn 1/);
    expect(await stock(p.id)).toEqual({ onHand: 3, reserved: 2 });
  });

  it('bán tại quầy: hoàn thành từ đã xác nhận thì xuất kho luôn; hàng không quản tồn không giữ kho', async () => {
    const p = await product('E', 120_000, 8, 4);
    const svc = await product('F', 50_000, 0, undefined, false);
    const o = await run((tx) => createOrder(tx, tenantId, { contactId, items: [{ productId: p.id, quantity: 1 }, { productId: svc.id, quantity: 1 }] }, owner, { branchId: branch }));
    await run((tx) => confirmOrder(tx, tenantId, o.id, owner));
    const done = await run((tx) => completeOrder(tx, tenantId, o.id, owner));
    expect(done.status).toBe('completed');
    expect(done.shipped_at).toBeTruthy();
    expect(await stock(p.id)).toEqual({ onHand: 3, reserved: 0 });
    const changed = await reason('Khách đổi ý');
    await expect(run((tx) => cancelOrder(tx, tenantId, o.id, { reasonId: changed.id }, owner))).rejects.toThrow(/hoàn thành/);
  });

  it('thanh toán: nhiều lần cộng dồn, đơn nháp trả tiền thì tự xác nhận, đơn đã thu không hủy được', async () => {
    const p = await product('G', 300_000, 0, 10);
    const o = await run((tx) => createOrder(tx, tenantId, { contactId, items: [{ productId: p.id, quantity: 1 }], shippingFeeVnd: 20_000 }, owner, { branchId: branch }));
    const r1 = await run((tx) => markOrderPaid(tx, tenantId, { orderCode: o.code, provider: 'manual', providerTxnId: `${o.code}-1`, amountVnd: 100_000 }, owner));
    expect(r1).toMatchObject({ paymentStatus: 'partial', confirmed: true });
    expect(await stock(p.id)).toEqual({ onHand: 10, reserved: 1 });
    await run((tx) => markOrderPaid(tx, tenantId, { orderCode: o.code, provider: 'manual', providerTxnId: `${o.code}-2`, amountVnd: 220_000 }, owner));
    const d = await run((tx) => getOrder(tx, o.id));
    expect(d).toMatchObject({ status: 'confirmed', payment_status: 'paid', paid_vnd: 320_000, due_vnd: 0 });
    expect(d.payments.length).toBe(2);
    const changed = await reason('Khách đổi ý');
    await expect(run((tx) => cancelOrder(tx, tenantId, o.id, { reasonId: changed.id }, owner))).rejects.toThrow(/hoàn tiền trước/);

    const due = await run((tx) => listOrders(tx, ListQuery.parse({}), { paymentStatus: 'due' }));
    expect(due.items.map((x: any) => x.id)).not.toContain(o.id);
    const counts = await run((tx) => orderCounts(tx));
    expect(counts.confirmed).toBeGreaterThanOrEqual(1);
  });

  it('báo giá: sửa bản đã gửi tạo phiên bản mới; chấp nhận tạo đơn theo giá đã báo dù danh mục đổi giá', async () => {
    const p = await product('H', 1_000_000, 10, 10);
    const q1 = await run((tx) => createQuote(tx, tenantId, { contactId, items: [{ productId: p.id, quantity: 2, discountPct: 5 }] }, owner));
    expect(q1).toMatchObject({ version: 1, status: 'draft', total_vnd: 1_900_000 });
    expect(q1.code).toMatch(/^BG/);
    expect(q1.valid_until >= vnToday()).toBe(true);
    await run((tx) => sendQuote(tx, tenantId, q1.id, owner));

    const q2 = await run((tx) => updateQuote(tx, tenantId, q1.id, { items: [{ productId: p.id, quantity: 3, discountPct: 5 }] }, owner));
    expect(q2).toMatchObject({ code: q1.code, version: 2, status: 'draft', total_vnd: 2_850_000 });
    expect((await run((tx) => getQuote(tx, q1.id))).status).toBe('superseded');
    expect(q2.versions.map((v) => v.version)).toEqual([2, 1]);
    const list = await run((tx) => listQuotes(tx, ListQuery.parse({ q: q1.code }), {}));
    expect(list.items.map((x: any) => x.version)).toEqual([2]);

    await run((tx) => updateProduct(tx, tenantId, p.id, { priceVnd: 1_200_000 }, owner));
    const { quote, order } = await run((tx) => acceptQuote(tx, tenantId, q2.id, owner));
    expect(quote.status).toBe('accepted');
    expect(quote.order?.code).toBe(order.code);
    const od = await run((tx) => getOrder(tx, order.id));
    expect(od).toMatchObject({ source: 'quote', total_vnd: 2_850_000, status: 'draft' });
    expect(od.items[0]).toMatchObject({ unit_price_vnd: 1_000_000, discount_pct: 5 });
    await expect(run((tx) => acceptQuote(tx, tenantId, q2.id, owner))).rejects.toThrow(/đã chốt/);
  });

  it('báo giá quá hạn: hiện là hết hạn, không chấp nhận được', async () => {
    const p = await product('I', 10_000, 0, 10);
    const q = await run((tx) => createQuote(tx, tenantId, { contactId, items: [{ productId: p.id, quantity: 1 }] }, owner));
    await run((tx) => tx.updateTable('quotes').set({ valid_until: '2020-01-01' }).where('id', '=', q.id).execute());
    expect((await run((tx) => getQuote(tx, q.id))).display_status).toBe('expired');
    await expect(run((tx) => acceptQuote(tx, tenantId, q.id, owner))).rejects.toThrow(/hết hạn/);
    const expired = await run((tx) => listQuotes(tx, ListQuery.parse({}), { status: 'expired' }));
    expect(expired.items.map((x: any) => x.id)).toContain(q.id);
  });
});
