import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  addDays, approvalLevel, computeSheet, createPriceSheet, createProduct, createProject, decidePriceSheet, discountBlocker, getCommerceSettings, getPriceSheet, holdUnit,
  listPriceSheets, markPriceSheetSent, PaymentPlanInput, previewPriceSheet, priceSheetText, renderPriceSheetPdf, saveBlock, saveDiscount, savePaymentPlan, seedSamplePricing,
  setUnitStatus, signupTenant, updateCommerceSettings, vnToday,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

const standard = {
  installments: [
    { label: 'Đặt cọc', percent: null, amountVnd: 50_000_000, due: { type: 'days' as const, days: 0 }, loan: false },
    { label: 'Đợt 1', percent: 30, amountVnd: null, due: { type: 'days' as const, days: 15 }, loan: false },
    { label: 'Đợt 2', percent: 70, amountVnd: null, due: { type: 'milestone' as const, milestone: 'Cất nóc' }, loan: false },
  ],
  loan: null,
};

describe('BĐS 3: tính giá (không cần DB)', () => {
  it('chiết khấu lần lượt trên giá chưa gồm KPBT, lịch đợt trừ tiền cọc, đợt mốc chưa có ngày, KPBT đóng khi bàn giao', () => {
    const c = computeSheet({
      priceVnd: 3_120_000_000, maintenanceVnd: 60_000_000, extraDiscountVnd: 10_000_000, depositDate: '2026-12-10', plan: standard,
      discounts: [{ id: 'a', name: 'Mở bán', kind: 'percent', value: 2 }, { id: 'b', name: 'Khách quen', kind: 'amount', value: 30_000_000 }],
    });
    // base 3.060 tỷ; -2% = 61.2tr → 2.9988 tỷ; -30tr → 2.9688; -10tr → 2.9588
    expect(c.baseVnd).toBe(3_060_000_000);
    expect(c.discounts.map((d) => d.amountVnd)).toEqual([61_200_000, 30_000_000]);
    expect(c.netVnd).toBe(2_958_800_000);
    expect(c.discountVnd).toBe(101_200_000);
    expect(c.extraPct).toBe(0.327);
    expect(c.schedule.map((r) => [r.label, r.amountVnd, r.dueDate])).toEqual([
      ['Đặt cọc', 50_000_000, '2026-12-10'], ['Đợt 1', 887_640_000 - 50_000_000, '2026-12-25'], ['Đợt 2', 2_958_800_000 - 887_640_000, null], ['Kinh phí bảo trì', 60_000_000, null],
    ]);
    expect(c.schedule[1]!.note).toMatch(/Đã trừ 50\.000\.000/);
    expect(c.schedule[2]!.dueText).toBe('Khi cất nóc');
    expect(c.schedule.reduce((a, r) => a + r.amountVnd, 0)).toBe(c.totalPayableVnd);
  });

  it('phương án vay: ngân hàng giải ngân phần vay, trả góp dư nợ giảm dần sau ân hạn', () => {
    const c = computeSheet({
      priceVnd: 2_000_000_000, discounts: [], extraDiscountVnd: 0, depositDate: '2026-12-10', loanPct: 50,
      plan: {
        installments: [
          { label: 'Đợt 1', percent: 30, amountVnd: null, due: { type: 'days', days: 0 }, loan: false },
          { label: 'Ngân hàng giải ngân', percent: 70, amountVnd: null, due: { type: 'days', days: 60 }, loan: true },
        ],
        loan: { bank: null, maxPct: 70, ratePct: 12, months: 120, graceMonths: 0 },
      },
    });
    expect(c.loan).toMatchObject({ loanVnd: 1_000_000_000, loanPct: 50, months: 120 });
    expect(c.schedule[1]).toMatchObject({ amountVnd: 1_400_000_000, bankVnd: 1_000_000_000, customerVnd: 400_000_000 });
    // gốc 8.333.333 + lãi tháng đầu 10.000.000
    expect(c.loan!.firstPaymentVnd).toBe(18_333_333);
    expect(c.loan!.totalInterestVnd).toBe(605_000_000);
    // K3: vượt tỷ lệ vay tối đa thì báo rõ, không tự hạ
    expect(() => computeSheet({
      priceVnd: 2_000_000_000, discounts: [], extraDiscountVnd: 0, depositDate: '2026-12-10', loanPct: 80,
      plan: { installments: [{ label: 'Đợt 1', percent: 100, amountVnd: null, due: { type: 'days', days: 0 }, loan: true }], loan: { bank: null, maxPct: 70, ratePct: 12, months: 120, graceMonths: 0 } },
    })).toThrow(/tối đa 70%/);
  });

  it('kiểm phương án: tổng 100%, đợt cố định phải có đợt % phía sau, vay cần điều kiện', () => {
    const bad = PaymentPlanInput.safeParse({ name: 'X', installments: [{ label: 'A', percent: 60, due: { type: 'days', days: 0 } }] });
    expect(bad.success).toBe(false);
    expect(JSON.stringify(bad.error!.issues)).toMatch(/Tổng % các đợt phải bằng 100%/);
    const fixedLast = PaymentPlanInput.safeParse({ name: 'X', installments: [{ label: 'A', percent: 100, due: { type: 'days', days: 0 } }, { label: 'Cọc', amountVnd: 1e6, due: { type: 'days', days: 1 } }] });
    expect(JSON.stringify(fixedLast.error!.issues)).toMatch(/phải có đợt tính theo %/);
    const noLoan = PaymentPlanInput.safeParse({ name: 'X', installments: [{ label: 'A', percent: 100, due: { type: 'days', days: 0 }, loan: true }] });
    expect(JSON.stringify(noLoan.error!.issues)).toMatch(/nhập điều kiện vay/);
  });

  it('điều kiện chiết khấu và mức duyệt hai cấp', () => {
    const ctx = { planId: 'p1', unitsCount: 1, returningCustomer: false, today: '2026-12-06', blockId: 'b1' };
    expect(discountBlocker({ name: 'x', active: true, conditions: { planIds: ['p2'] } }, ctx)).toMatch(/phương án/);
    expect(discountBlocker({ name: 'x', active: true, conditions: { minUnits: 2 } }, ctx)).toMatch(/từ 2 căn/);
    expect(discountBlocker({ name: 'x', active: true, conditions: { validTo: '2026-12-01' } }, ctx)).toMatch(/hết hạn/);
    expect(discountBlocker({ name: 'x', active: true, conditions: { returningCustomer: true } }, ctx)).toMatch(/đã từng mua/);
    expect(discountBlocker({ name: 'x', active: true, conditions: { planIds: ['p1'], blockIds: ['b1'] } }, ctx)).toBeNull();
    const s = { freeExtraPct: 0.5, managerMaxExtraPct: 2, sheetValidDays: 7 };
    expect(approvalLevel({ extraPct: 0.4 }, [], s).level).toBeNull();
    expect(approvalLevel({ extraPct: 1.5 }, [], s).level).toBe('manager');
    expect(approvalLevel({ extraPct: 2.5 }, [], s).level).toBe('owner');
    expect(approvalLevel({ extraPct: 0 }, ['Người nhà CĐT'], s)).toMatchObject({ level: 'manager', reason: expect.stringMatching(/Người nhà CĐT/) });
  });
});

describe.skipIf(!url)('BĐS 3: chính sách, phiếu tính giá, duyệt chiết khấu (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const suffix = Date.now().toString(36);
  beforeAll(async () => { db = createDb({ connectionString: url, max: 3 }); await migrate(db); });
  afterAll(async () => { await db?.destroy(); });

  it('phiếu tính giá: giá từ DB, điều kiện chiết khấu kiểm từ DB, chờ duyệt hai cấp, gửi khách, PDF', async () => {
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `bds3 ${suffix}`, ownerEmail: `bds3.${suffix}@bds3.vn`, ownerName: 'Chủ sàn', industry: 'real_estate' }));
    const t = r.tenant.id;
    const owner: Actor = { type: 'user', id: r.owner!.id };
    const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, t, fn);
    const pj = await run((tx) => createProject(tx, t, { code: 'PT', name: 'Phú Thịnh', propertyType: 'apartment' }, owner));
    const bl = await run((tx) => saveBlock(tx, t, pj.id, null, { name: 'A' }, owner));
    const plans = await run((tx) => seedSamplePricing(tx, t, pj.id, owner));
    const mk = (sku: string, price: number) => run((tx) => createProduct(tx, t, {
      sku, name: `Căn ${sku}`, priceVnd: price, unit: 'căn', trackStock: true, openingStock: 1, projectId: pj.id, blockId: bl.id, floor: '12',
      custom: { loai_can: '2PN', dt_thong_thuy: 70, gia_truoc_vat: Math.round(price / 1.12), tien_vat: Math.round(price / 1.12 * 0.1), phi_bao_tri: price - Math.round(price / 1.12) - Math.round(price / 1.12 * 0.1) },
    }, owner));
    const u1 = await mk('PT-A-1201', 3_360_000_000);
    const u2 = await mk('PT-A-1202', 3_000_000_000);
    const mkUser = (role: string, name: string) => run(async (tx) => (await tx.insertInto('users').values({ tenant_id: t, id: crypto.randomUUID(), email: `${role}.${suffix}@bds3.vn`, full_name: name, role, status: 'active' }).returning('id').executeTakeFirstOrThrow()).id);
    const sale: Actor = { type: 'user', id: await mkUser('sales', 'Sale An') };
    const manager: Actor = { type: 'user', id: await mkUser('manager', 'Quản lý Bình') };
    const c = (await run((tx) => tx.insertInto('contacts').values({ tenant_id: t, id: crypto.randomUUID(), full_name: 'Khách Cường', owner_id: sale.id }).returning('id').executeTakeFirstOrThrow())).id;
    const discounts = await run((tx) => tx.selectFrom('re_discounts').select(['id', 'name']).where('project_id', '=', pj.id).execute());
    const d = (n: string) => discounts.find((x) => x.name === n)!.id;

    // Xem trước: chiết khấu thanh toán nhanh chỉ áp với phương án nhanh; mua 2 căn chưa đủ; khách quen chưa
    const pv = await run((tx) => previewPriceSheet(tx, { productId: u1.id, planId: plans.standardId, contactId: c }));
    const blocker = (n: string) => pv.availableDiscounts.find((x) => x.name === n)!.blocker;
    expect(blocker('Thanh toán nhanh')).toMatch(/phương án/);
    expect(blocker('Mua từ 2 căn')).toMatch(/từ 2 căn/);
    expect(blocker('Khách quen')).toMatch(/đã từng mua/);
    expect(blocker('Mở bán đợt 1')).toBeNull();
    expect(pv.calc.priceVnd).toBe(3_360_000_000);
    await expect(run((tx) => previewPriceSheet(tx, { productId: u1.id, planId: plans.standardId, discountIds: [d('Thanh toán nhanh')] }))).rejects.toThrow(/Chưa áp được "Thanh toán nhanh"/);
    await expect(run((tx) => previewPriceSheet(tx, { productId: u1.id, discountIds: [d('Người nhà chủ đầu tư'), d('Mở bán đợt 1')] }))).rejects.toThrow(/không cộng dồn/);

    // Khách giữ chỗ căn thứ hai thì đủ điều kiện "Mua từ 2 căn" (đếm từ DB, không tin sale nhập)
    await run((tx) => holdUnit(tx, t, { productId: u2.id, contactId: c }, sale));
    const pv2 = await run((tx) => previewPriceSheet(tx, { productId: u1.id, planId: plans.fastId, contactId: c, discountIds: [d('Thanh toán nhanh'), d('Mở bán đợt 1'), d('Mua từ 2 căn')] }));
    expect(pv2.unitsCount).toBe(2);
    expect(pv2.calc.discounts).toHaveLength(3);
    expect(pv2.approval.level).toBeNull();

    // Phiếu không vượt ngưỡng: dùng được ngay; gửi khách ghi lịch sử, tạo tin nhắn
    const ok = await run((tx) => createPriceSheet(tx, t, { productId: u1.id, planId: plans.fastId, contactId: c, discountIds: [d('Thanh toán nhanh'), d('Mở bán đợt 1')] }, sale));
    expect(ok).toMatchObject({ status: 'ready', price_vnd: 3_360_000_000, valid_until: addDays(vnToday(), 7) });
    expect(ok.snapshot.unit).toMatchObject({ sku: 'PT-A-1201', block: 'A', floor: '12', type: '2PN', areaNet: 70 });
    const sent = await run((tx) => markPriceSheetSent(tx, t, ok.id, {}, sale));
    expect(sent.text).toMatch(/PHIẾU TÍNH GIÁ/);
    expect(sent.text).toMatch(/Thanh toán nhanh \(8%\)/);
    const tl = await run((tx) => tx.selectFrom('timeline_events').select('kind').where('contact_id', '=', c).execute());
    expect(tl.map((x) => x.kind)).toEqual(expect.arrayContaining(['price_sheet.created', 'price_sheet.sent']));

    // Chiết khấu thêm 1,5%: quản lý duyệt; 3%: chỉ chủ
    const p15 = await run((tx) => createPriceSheet(tx, t, { productId: u1.id, planId: plans.standardId, contactId: c, extraDiscountVnd: 49_000_000, extraReason: 'Khách chốt nhanh' }, sale));
    expect(p15).toMatchObject({ status: 'pending', approval_level: 'manager' });
    await expect(run((tx) => markPriceSheetSent(tx, t, p15.id, {}, sale))).rejects.toThrow(/chờ duyệt/);
    const notes = await run((tx) => tx.selectFrom('notifications').select(['user_id', 'title']).where('title', 'like', `%${p15.code}%`).execute());
    expect(notes.map((n) => n.user_id).sort()).toEqual([manager.id, owner.id].sort());
    await expect(run((tx) => decidePriceSheet(tx, t, p15.id, { approve: false }, manager, { role: 'manager' }))).rejects.toThrow(/ghi lý do/);
    const ap = await run((tx) => decidePriceSheet(tx, t, p15.id, { approve: true, note: 'OK' }, manager, { role: 'manager' }));
    expect(ap.status).toBe('approved');
    const p3 = await run((tx) => createPriceSheet(tx, t, { productId: u1.id, contactId: c, extraDiscountVnd: 100_000_000, extraReason: 'Khách VIP' }, sale));
    expect(p3.approval_level).toBe('owner');
    await expect(run((tx) => decidePriceSheet(tx, t, p3.id, { approve: true }, manager, { role: 'manager' }))).rejects.toThrow(/chỉ Chủ cửa hàng/);
    await expect(run((tx) => createPriceSheet(tx, t, { productId: u1.id, extraDiscountVnd: 1_000_000 }, sale))).rejects.toThrow(/ghi lý do/);

    // Ngưỡng cấu hình được: nâng ngưỡng miễn duyệt lên 2% thì 1,5% dùng được ngay
    await run((tx) => updateCommerceSettings(tx, t, { rePricing: { freeExtraPct: 2, managerMaxExtraPct: 4 } }, owner));
    expect((await run((tx) => getCommerceSettings(tx))).rePricing).toMatchObject({ freeExtraPct: 2, managerMaxExtraPct: 4, sheetValidDays: 7 });
    const p15b = await run((tx) => createPriceSheet(tx, t, { productId: u1.id, extraDiscountVnd: 49_000_000, extraReason: 'Khách chốt nhanh' }, sale));
    expect(p15b.status).toBe('ready');

    // Sale chỉ thấy phiếu mình lập hoặc của khách mình; căn CĐT khoá không tính giá
    const saleAccess = { scope: 'own' as const, userId: sale.id };
    expect((await run((tx) => listPriceSheets(tx, {}, saleAccess))).length).toBe(4);
    expect((await run((tx) => listPriceSheets(tx, { status: 'pending' }))).map((x) => x.id)).toEqual([p3.id]);
    await run((tx) => setUnitStatus(tx, t, u1.id, { status: 'locked' }, owner, { manage: true }));
    await expect(run((tx) => previewPriceSheet(tx, { productId: u1.id }))).rejects.toThrow(/chưa bán được/);

    // PDF tiếng Việt
    const full = await run((tx) => getPriceSheet(tx, ok.id));
    const pdf = await renderPriceSheetPdf({ code: full.code, createdAt: full.created_at, validUntil: full.valid_until, status: full.status, snapshot: full.snapshot, store: { name: 'Sàn Phú Thịnh' } });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(5000);
    expect(priceSheetText(full)).toMatch(/Giá sau chiết khấu/);
  }, 30_000);
});
