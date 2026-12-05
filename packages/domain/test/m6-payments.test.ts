import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, seedDemo, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  cancelOrder, createContact, CreateContactInput, createOrder, createProduct, findOrderCode, getOrder, ignoreBankTransaction, listBankTransactions, listPayments,
  ListQuery, listReasons, listReceivables, matchBankTransaction, paymentSummary, receiveBankTransaction, recordPayment, refundPayment, savePaymentRequest, signupTenant,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe('M6: thanh toán (không cần DB)', () => {
  it('tìm mã đơn trong nội dung chuyển khoản dù ngân hàng thêm chữ, đổi hoa thường', () => {
    expect(findOrderCode('NGUYEN VAN A chuyen tien dh241205abcde FT2434')).toBe('DH241205ABCDE');
    expect(findOrderCode('Thanh toan DH 241205 ABCDE')).toBe('DH241205ABCDE');
    expect(findOrderCode('chuyen tien an trua')).toBeNull();
  });
});

describe.skipIf(!url)('M6: thu tiền nhiều lần, hoàn tiền, đối soát ngân hàng, công nợ (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let tenantId: string;
  let owner: Actor;
  let branch: string;
  let contactId: string;
  let productId: string;
  const suffix = Date.now().toString(36);
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, tenantId, fn);
  const bank: Actor = { type: 'integration', id: 'tingee' };
  const newOrder = (qty = 1, shippingFeeVnd = 0) => run((tx) => createOrder(tx, tenantId, { contactId, items: [{ productId, quantity: qty }], shippingFeeVnd }, owner, { branchId: branch }));

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 4 });
    await migrate(db);
    await seedDemo(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Shop Thu ${suffix}`, ownerEmail: `chu.${suffix}@thu.vn`, ownerName: 'Chủ Thu' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
    branch = (await run((tx) => tx.selectFrom('branches').select('id').executeTakeFirstOrThrow())).id;
    contactId = (await run((tx) => createContact(tx, tenantId, CreateContactInput.parse({ fullName: `Cô Hạnh ${suffix}`, phone: '0987654321' }), owner))).id;
    productId = (await run((tx) => createProduct(tx, tenantId, { sku: `NOI-${suffix}`, name: 'Nồi cơm điện', priceVnd: 1_000_000, vatRate: 10, openingStock: 50 }, owner, { branchId: branch }))).id;
  });
  afterAll(async () => { await db?.destroy(); });

  it('ghi thu nhiều lần (tiền mặt rồi COD), đơn nháp tự xác nhận; mã tham chiếu trùng bị chặn; hoàn tiền không quá số đã thu', async () => {
    const o = await newOrder(1, 30_000);
    const r1 = await run((tx) => recordPayment(tx, tenantId, o.id, { amountVnd: 300_000, method: 'cash', reference: 'PT001' }, owner));
    expect(r1).toMatchObject({ paymentStatus: 'partial', confirmed: true });
    await expect(run((tx) => recordPayment(tx, tenantId, o.id, { amountVnd: 1_000, method: 'cash', reference: 'PT001' }, owner))).rejects.toThrow(/đã được ghi nhận/);
    await run((tx) => recordPayment(tx, tenantId, o.id, { amountVnd: 730_000, method: 'cod', note: 'Shipper nộp về' }, owner));
    let d = await run((tx) => getOrder(tx, o.id));
    expect(d).toMatchObject({ status: 'confirmed', payment_status: 'paid', paid_vnd: 1_030_000, due_vnd: 0 });
    expect(d.payments.map((p) => [p.kind, p.method, p.amount_vnd])).toEqual([['payment', 'cod', 730_000], ['payment', 'cash', 300_000]]);

    await expect(run((tx) => refundPayment(tx, tenantId, o.id, { amountVnd: 2_000_000, method: 'cash', note: 'Trả lại' }, owner))).rejects.toThrow(/tối đa/);
    await expect(run((tx) => refundPayment(tx, tenantId, o.id, { amountVnd: 30_000, method: 'cash' }, owner))).rejects.toThrow(/lý do/);
    await run((tx) => refundPayment(tx, tenantId, o.id, { amountVnd: 30_000, method: 'transfer', note: 'Hoàn phí ship do giao trễ' }, owner));
    d = await run((tx) => getOrder(tx, o.id));
    expect(d).toMatchObject({ payment_status: 'partial', paid_vnd: 1_000_000, due_vnd: 30_000 });
    const log = await run((tx) => listPayments(tx, ListQuery.parse({ q: o.code }), { kind: 'refund' }));
    expect(log.items.map((x: any) => Number(x.amount_vnd))).toEqual([30_000]);
  });

  it('tiền về qua Tingee: khớp theo billId của QR động, rồi theo mã đơn trong nội dung; trùng mã giao dịch thì bỏ qua', async () => {
    const o1 = await newOrder(1);
    await run((tx) => savePaymentRequest(tx, tenantId, { orderId: o1.id, provider: 'tingee', amountVnd: 1_000_000, billId: `BILL-${suffix}`, qrPayload: '000201...' }, owner));
    const a = await run((tx) => receiveBankTransaction(tx, tenantId, { provider: 'tingee', providerTxnId: `FT1-${suffix}`, amountVnd: 1_000_000, billId: `BILL-${suffix}`, content: 'chuyen khoan' }, bank));
    expect(a).toMatchObject({ matched: true, orderCode: o1.code, paymentStatus: 'paid', confirmed: true });
    const again = await run((tx) => receiveBankTransaction(tx, tenantId, { provider: 'tingee', providerTxnId: `FT1-${suffix}`, amountVnd: 1_000_000, billId: `BILL-${suffix}` }, bank));
    expect(again.duplicate).toBe(true);
    expect((await run((tx) => getOrder(tx, o1.id))).paid_vnd).toBe(1_000_000);
    const req = await run((tx) => tx.selectFrom('payment_requests').select('status').where('order_id', '=', o1.id).executeTakeFirstOrThrow());
    expect(req.status).toBe('paid');

    const o2 = await newOrder(2);
    const b = await run((tx) => receiveBankTransaction(tx, tenantId, { provider: 'tingee', providerTxnId: `FT2-${suffix}`, amountVnd: 500_000, content: `NGUYEN THI HANH CK ${o2.code.toLowerCase()} coc truoc` }, bank));
    expect(b).toMatchObject({ matched: true, orderCode: o2.code, paymentStatus: 'partial' });
  });

  it('giao dịch không khớp được nằm ở danh sách chưa khớp: khớp tay vào đơn, hoặc bỏ qua có lý do', async () => {
    const o = await newOrder(1);
    const t1 = await run((tx) => receiveBankTransaction(tx, tenantId, { provider: 'tingee', providerTxnId: `FT3-${suffix}`, amountVnd: 1_000_000, content: 'co hanh chuyen tien noi com' }, bank));
    const t2 = await run((tx) => receiveBankTransaction(tx, tenantId, { provider: 'tingee', providerTxnId: `FT4-${suffix}`, amountVnd: 50_000, content: 'tien an trua' }, bank));
    expect(t1.matched).toBe(false);
    const open = await run((tx) => listBankTransactions(tx, ListQuery.parse({}), { status: 'unmatched' }));
    expect(open.items.map((x: any) => x.txn_code)).toEqual(expect.arrayContaining([`FT3-${suffix}`, `FT4-${suffix}`]));
    expect((await run((tx) => paymentSummary(tx))).unmatched).toBe(2);

    const m = await run((tx) => matchBankTransaction(tx, tenantId, t1.bankTxnId!, { orderId: o.id }, owner));
    expect(m).toMatchObject({ orderCode: o.code, paymentStatus: 'paid', confirmed: true });
    await expect(run((tx) => matchBankTransaction(tx, tenantId, t1.bankTxnId!, { orderId: o.id }, owner))).rejects.toThrow(/đã được xử lý/);
    await expect(run((tx) => ignoreBankTransaction(tx, tenantId, t2.bankTxnId!, {}, owner))).rejects.toThrow(/lý do/);
    await run((tx) => ignoreBankTransaction(tx, tenantId, t2.bankTxnId!, { note: 'Tiền cá nhân' }, owner));
    expect((await run((tx) => paymentSummary(tx))).unmatched).toBe(0);
  });

  it('tiền về cho đơn đã hủy không ghi vào đơn mà chờ xử lý; công nợ tổng hợp theo khách', async () => {
    const o = await newOrder(1);
    const reason = (await run((tx) => listReasons(tx, 'order_cancelled'))).find((r) => r.label === 'Khách đổi ý')!;
    await run((tx) => cancelOrder(tx, tenantId, o.id, { reasonId: reason.id }, owner));
    const t = await run((tx) => receiveBankTransaction(tx, tenantId, { provider: 'tingee', providerTxnId: `FT5-${suffix}`, amountVnd: 1_000_000, content: `CK ${o.code}` }, bank));
    expect(t.matched).toBe(false);
    expect((await run((tx) => getOrder(tx, o.id))).paid_vnd).toBe(0);

    const debt = await run((tx) => listReceivables(tx, ListQuery.parse({})));
    const mine = debt.items.find((x: any) => x.contact_id === contactId) as any;
    // Còn nợ: đơn 1 còn 30.000 (đã hoàn phí ship), đơn 2 trả cọc 500.000/2.000.000
    expect(mine).toMatchObject({ order_count: 2 });
    expect(Number(mine.due_vnd)).toBe(30_000 + 1_500_000);
    const s = await run((tx) => paymentSummary(tx));
    expect(s.dueVnd).toBe(1_530_000);
    expect(s.collectedTodayVnd).toBe(1_030_000 - 30_000 + 1_000_000 + 500_000 + 1_000_000);
  });
});
