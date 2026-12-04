import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, seedDemo, withTenant, DEMO_TENANT_ID, type Db } from '@crm/db';
import { InMemoryEventBus, relayOutboxOnce } from '@crm/kafka';
import { Topics, type Actor } from '@crm/contracts';
import { canContact, createContact, getUserProfile, saveGridPref, saveUiPrefs, createOrder, markOrderPaid, normalizeVnPhone, recordConsent, recordInbound, removeVietnameseTones, searchContacts } from '../src';

describe('chuẩn hóa', () => {
  it('số điện thoại VN', () => {
    expect(normalizeVnPhone('0912 345 678')).toBe('0912345678');
    expect(normalizeVnPhone('+84 912345678')).toBe('0912345678');
    expect(normalizeVnPhone('84912345678')).toBe('0912345678');
    expect(normalizeVnPhone('abc')).toBeNull();
  });
  it('bỏ dấu tiếng Việt', () => {
    expect(removeVietnameseTones('Nguyễn Thị Đào')).toBe('Nguyen Thi Dao');
  });
});

const url = process.env.TEST_DATABASE_URL;
const staff: Actor = { type: 'user', id: '0193a0b2-7c1e-7000-8000-0000000000a1' };

describe.skipIf(!url)('nghiệp vụ trên Postgres (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
  });
  afterAll(async () => { await db?.destroy(); });

  it('tạo khách, tìm không dấu, ghi outbox', async () => {
    const c = await withTenant(db, DEMO_TENANT_ID, (tx) => createContact(tx, DEMO_TENANT_ID, { fullName: 'Lê Văn Thưởng', phone: '0988 111 222' }, staff));
    expect(c.phone).toBe('0988111222');
    const found = await withTenant(db, DEMO_TENANT_ID, (tx) => searchContacts(tx, { query: 'thuong' }));
    expect(found.some((x) => x.id === c.id)).toBe(true);
    const out = await withTenant(db, DEMO_TENANT_ID, (tx) => tx.selectFrom('outbox').select('topic').execute());
    expect(out.some((o) => o.topic === Topics.ContactChanged)).toBe(true);
  });

  it('tin nhắn đến tự ghép khách theo định danh kênh', async () => {
    const a = await withTenant(db, DEMO_TENANT_ID, (tx) => recordInbound(tx, DEMO_TENANT_ID, { channel: 'zalo', externalUserId: 'zl-1', externalMessageId: 'm1', text: 'Shop ơi còn hàng không', displayName: 'Chị Hoa' }));
    const b = await withTenant(db, DEMO_TENANT_ID, (tx) => recordInbound(tx, DEMO_TENANT_ID, { channel: 'zalo', externalUserId: 'zl-1', externalMessageId: 'm2', text: 'Giá bao nhiêu' }));
    expect(b.contactId).toBe(a.contactId);
    expect(b.conversationId).toBe(a.conversationId);
  });

  it('đơn lấy giá từ danh mục, thanh toán nhiều lần và idempotent', async () => {
    const { contact, product } = await withTenant(db, DEMO_TENANT_ID, async (tx) => ({
      contact: await tx.selectFrom('contacts').select('id').executeTakeFirstOrThrow(),
      product: await tx.selectFrom('products').selectAll().where('active', '=', true).executeTakeFirstOrThrow(),
    }));
    const order = await withTenant(db, DEMO_TENANT_ID, (tx) => createOrder(tx, DEMO_TENANT_ID, { contactId: contact.id, items: [{ productId: product.id, quantity: 2 }] }, staff));
    const txn = `t-${order.code}`;
    expect(order.totalVnd).toBe(Number(product.price_vnd) * 2);
    await expect(withTenant(db, DEMO_TENANT_ID, (tx) => markOrderPaid(tx, DEMO_TENANT_ID, { orderCode: order.code, provider: 'vnpay', providerTxnId: `${txn}-0`, amountVnd: 0 }, staff))).rejects.toThrow(/không hợp lệ/);
    const p0 = await withTenant(db, DEMO_TENANT_ID, (tx) => markOrderPaid(tx, DEMO_TENANT_ID, { orderCode: order.code, provider: 'vnpay', providerTxnId: `${txn}-a`, amountVnd: 1000 }, staff));
    expect(p0).toMatchObject({ alreadyProcessed: false, paymentStatus: 'partial' });
    const p1 = await withTenant(db, DEMO_TENANT_ID, (tx) => markOrderPaid(tx, DEMO_TENANT_ID, { orderCode: order.code, provider: 'vnpay', providerTxnId: txn, amountVnd: order.totalVnd - 1000 }, staff));
    const p2 = await withTenant(db, DEMO_TENANT_ID, (tx) => markOrderPaid(tx, DEMO_TENANT_ID, { orderCode: order.code, provider: 'vnpay', providerTxnId: txn, amountVnd: order.totalVnd - 1000 }, staff));
    expect(p1).toMatchObject({ alreadyProcessed: false, paymentStatus: 'paid' });
    expect(p2.alreadyProcessed).toBe(true);
    const saved = await withTenant(db, DEMO_TENANT_ID, (tx) => tx.selectFrom('orders').select(['paid_vnd', 'payment_status']).where('id', '=', order.id).executeTakeFirstOrThrow());
    expect(Number(saved.paid_vnd)).toBe(order.totalVnd);
  });

  it('marketing cần đồng ý, giao dịch thì không', async () => {
    const c = await withTenant(db, DEMO_TENANT_ID, (tx) => createContact(tx, DEMO_TENANT_ID, { fullName: 'Khách Consent' }, staff));
    await withTenant(db, DEMO_TENANT_ID, async (tx) => {
      expect(await canContact(tx, c.id, 'sms', 'marketing')).toBe(false);
      expect(await canContact(tx, c.id, 'sms', 'transactional')).toBe(true);
      await recordConsent(tx, DEMO_TENANT_ID, { contactId: c.id, channel: 'sms', purpose: 'marketing', granted: true, source: 'form' });
      expect(await canContact(tx, c.id, 'sms', 'marketing')).toBe(true);
    });
  });

  it('outbox relay (vai trò owner, không phải superuser) đẩy được sự kiện của mọi tenant', async () => {
    const bus = new InMemoryEventBus();
    let n = 0;
    while ((n = await relayOutboxOnce(db, bus)) > 0) { /* hết lô */ }
    expect(bus.published.length).toBeGreaterThan(0);
    expect(n).toBe(0);
  });

  it('lưu tùy chọn giao diện và cột lưới theo người dùng', async () => {
    const u = await withTenant(db, DEMO_TENANT_ID, (tx) => tx.selectFrom('users').select('id').where('email', '=', 'chu@shop-demo.vn').executeTakeFirstOrThrow());
    await withTenant(db, DEMO_TENANT_ID, async (tx) => {
      await saveUiPrefs(tx, u.id, { mode: 'dark' });
      await saveGridPref(tx, u.id, 'contacts', { order: ['email', 'full_name'], hidden: ['tags'] });
    });
    let p = await withTenant(db, DEMO_TENANT_ID, (tx) => getUserProfile(tx, u.id));
    expect(p?.ui_prefs).toEqual({ mode: 'dark' });
    expect(p?.grid_prefs.contacts).toEqual({ order: ['email', 'full_name'], hidden: ['tags'] });
    await expect(withTenant(db, DEMO_TENANT_ID, (tx) => saveGridPref(tx, u.id, 'x y/z', null))).rejects.toThrow('Mã lưới không hợp lệ');
    await withTenant(db, DEMO_TENANT_ID, (tx) => saveGridPref(tx, u.id, 'contacts', null));
    p = await withTenant(db, DEMO_TENANT_ID, (tx) => getUserProfile(tx, u.id));
    expect(p?.grid_prefs).toEqual({});
  });
});
