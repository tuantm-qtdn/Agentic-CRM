import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, newId, seedDemo, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  createContact, CreateContactInput, getCompany, getContact, listContacts, listDuplicates, ListQuery, mergeContacts, recordConsent, saveCompany, SaveCompanyInput, saveSegment,
  scanDuplicates, signupTenant, autoMergeDuplicates, updateTenantSettings, listContacts as listAll, createOrder, undoMerge, updateContact, canContact, dismissDuplicate, listSegments,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('M2: khách hàng 360, công ty, gộp trùng, phân khúc (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const suffix = Date.now().toString(36);
  let tenantId: string;
  let owner: Actor;
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, tenantId, fn);
  const order = (contactId: string, status: string, total: number, daysAgo = 0) => run((tx) => tx.insertInto('orders').values({
    tenant_id: tenantId, id: newId(), code: `DH${Math.random().toString(36).slice(2, 9)}`, contact_id: contactId, total_vnd: total,
    // Trạng thái 'paid' cũ nay là đơn đã xác nhận và thu đủ tiền
    ...(status === 'paid' ? { status: 'confirmed', payment_status: 'paid', paid_vnd: total } : { status }),
    created_at: new Date(Date.now() - daysAgo * 86_400_000),
  }).execute());

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Shop M2 ${suffix}`, ownerEmail: `chu.${suffix}@m2.vn`, ownerName: 'Chủ M2' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
  });
  afterAll(async () => { await db?.destroy(); });

  it('hồ sơ có thông tin mở rộng; số đơn, tổng chi tiêu tính từ bảng đơn', async () => {
    const c = await run((tx) => createContact(tx, tenantId, { fullName: 'Lê Thu Hà', phone: '0912000001', birthday: '1990-05-17', gender: 'female', address: 'Hà Nội' }, owner));
    expect(c).toMatchObject({ birthday: '1990-05-17', gender: 'female', source: 'manual' });
    await order(c.id, 'paid', 500_000);
    await order(c.id, 'completed', 300_000);
    await order(c.id, 'confirmed', 200_000);
    await order(c.id, 'cancelled', 900_000);
    const full = await run((tx) => getContact(tx, c.id)) as any;
    expect(full.stats).toMatchObject({ orderCount: 3, totalSpentVnd: 800_000 });
    expect(CreateContactInput.safeParse({ fullName: 'X', birthday: '2999-01-01' }).success).toBe(false);
  });

  it('công ty: mã số thuế 10 hoặc 13 số, không trùng; trang công ty cộng đơn của mọi người liên hệ', async () => {
    const co = await run((tx) => saveCompany(tx, tenantId, null, SaveCompanyInput.parse({ name: 'Công ty TNHH Ánh Dương', taxCode: '0101234567001' }), owner));
    expect(co.tax_code).toBe('0101234567-001');
    await expect(run((tx) => saveCompany(tx, tenantId, null, SaveCompanyInput.parse({ name: 'Trùng', taxCode: '0101234567-001' }), owner))).rejects.toThrow(/Mã số thuế đã dùng/);
    expect(SaveCompanyInput.safeParse({ name: 'Sai', taxCode: '12345' }).success).toBe(false);
    const a = await run((tx) => createContact(tx, tenantId, { fullName: 'Người A', companyId: co.id }, owner));
    const b = await run((tx) => createContact(tx, tenantId, { fullName: 'Người B' }, owner));
    await run((tx) => updateContact(tx, tenantId, b.id, { companyId: co.id }, owner));
    await order(a.id, 'paid', 1_000_000);
    await order(b.id, 'shipping', 2_000_000);
    const g = await run((tx) => getCompany(tx, co.id));
    expect(g.contacts.length).toBe(2);
    expect(g.stats).toMatchObject({ orderCount: 2, totalSpentVnd: 3_000_000 });
  });

  it('phân khúc: mua từ 2 lần, 90 ngày chưa quay lại; phân khúc riêng chỉ người tạo thấy', async () => {
    const tag = `seg${suffix}`;
    const loyal = await run((tx) => createContact(tx, tenantId, { fullName: 'Khách cũ', tags: [tag] }, owner));
    const recent = await run((tx) => createContact(tx, tenantId, { fullName: 'Khách mới mua', tags: [tag] }, owner));
    await order(loyal.id, 'completed', 100_000, 200);
    await order(loyal.id, 'completed', 100_000, 120);
    await order(recent.id, 'completed', 100_000, 150);
    await order(recent.id, 'completed', 100_000, 5);
    const seg = await run((tx) => saveSegment(tx, tenantId, null, { name: 'Lâu chưa quay lại', filter: { tags: [tag], minOrders: 2, noOrderDays: 90 }, shared: false }, owner, true));
    const page = await run((tx) => listContacts(tx, ListQuery.parse({}), { segmentId: seg.id }, undefined, owner.id));
    expect(page.items.map((r) => r.id)).toEqual([loyal.id]);
    const other = await run((tx) => tx.selectFrom('users').select('id').where('id', '!=', owner.id).executeTakeFirst());
    if (other) expect((await run((tx) => listSegments(tx, other.id))).map((s) => s.id)).not.toContain(seg.id);
    await expect(run((tx) => saveSegment(tx, tenantId, null, { name: 'Chung', filter: {}, shared: true }, owner, false))).rejects.toThrow(/quyền quản lý phân khúc/);
  });

  it('quét trùng theo SĐT; gộp chuyển hết dữ liệu, từ chối thắng; hoàn tác trả lại như cũ', async () => {
    const phone = `09${Date.now().toString().slice(-8)}`;
    const keep = await run((tx) => createContact(tx, tenantId, { fullName: 'Nguyễn Văn Bình', phone, tags: ['vip'] }, owner));
    // Hồ sơ thứ hai cùng SĐT (tạo từ kênh Zalo, SĐT khách gõ sau)
    const dup = await run((tx) => createContact(tx, tenantId, { fullName: 'Binh Zalo', email: `binh.${suffix}@x.vn`, tags: ['zalo'], source: 'zalo' }, owner));
    await run((tx) => tx.updateTable('contacts').set({ phone }).where('id', '=', dup.id).execute());
    await order(dup.id, 'paid', 700_000);
    await run((tx) => recordConsent(tx, tenantId, { contactId: keep.id, channel: 'zalo', purpose: 'marketing', granted: true, source: 'form' }));
    await run((tx) => recordConsent(tx, tenantId, { contactId: dup.id, channel: 'zalo', purpose: 'marketing', granted: false, source: 'chat' }));

    expect(await run((tx) => scanDuplicates(tx))).toBeGreaterThan(0);
    const list = await run((tx) => listDuplicates(tx, ListQuery.parse({ pageSize: '200' }), { status: 'pending' }));
    const pair = list.items.find((d: any) => [d.a.id, d.b.id].sort().join() === [keep.id, dup.id].sort().join()) as any;
    expect(pair).toMatchObject({ reason: 'phone' });

    const r = await run((tx) => mergeContacts(tx, tenantId, { keepId: keep.id, mergeId: dup.id, takeFromMerged: ['source'] }, owner));
    expect(r.contact).toMatchObject({ full_name: 'Nguyễn Văn Bình', email: `binh.${suffix}@x.vn`, source: 'zalo' });
    expect([...r.contact.tags].sort()).toEqual(['vip', 'zalo']);
    const after = await run((tx) => getContact(tx, keep.id)) as any;
    expect(after.stats.orderCount).toBe(1);
    expect(await run((tx) => canContact(tx, keep.id, 'zalo', 'marketing'))).toBe(false);
    expect(await run((tx) => getContact(tx, dup.id))).toEqual({ id: dup.id, mergedInto: keep.id });
    expect((await run((tx) => listDuplicates(tx, ListQuery.parse({ pageSize: '200' }), { status: 'merged' }))).items.some((d: any) => d.id === pair.id)).toBe(true);

    await run((tx) => undoMerge(tx, tenantId, r.merge.id, owner));
    const back = await run((tx) => getContact(tx, dup.id)) as any;
    expect(back).toMatchObject({ full_name: 'Binh Zalo', merged_into: null });
    expect(back.stats.orderCount).toBe(1);
    const kept = await run((tx) => getContact(tx, keep.id)) as any;
    expect(kept).toMatchObject({ email: null, source: 'manual', tags: ['vip'] });
    expect(await run((tx) => canContact(tx, keep.id, 'zalo', 'marketing'))).toBe(true);
    await expect(run((tx) => undoMerge(tx, tenantId, r.merge.id, owner))).rejects.toThrow(/đã được hoàn tác/);

    // Đánh dấu không trùng: quét lại không hiện lại
    await run((tx) => dismissDuplicate(tx, tenantId, pair.id, owner));
    await run((tx) => scanDuplicates(tx));
    const pending = await run((tx) => listDuplicates(tx, ListQuery.parse({ pageSize: '200' }), { status: 'pending' }));
    expect(pending.items.some((d: any) => d.id === pair.id)).toBe(false);
  });

  it('nghi trùng theo tên giống nhau trong cùng công ty', async () => {
    const co = await run((tx) => saveCompany(tx, tenantId, null, { name: `Cty Tên ${suffix}` }, owner));
    const x = await run((tx) => createContact(tx, tenantId, { fullName: 'Trần Minh Khôi', companyId: co.id }, owner));
    const y = await run((tx) => createContact(tx, tenantId, { fullName: 'Tran Minh Khoi', companyId: co.id }, owner));
    await run((tx) => scanDuplicates(tx));
    const list = await run((tx) => listDuplicates(tx, ListQuery.parse({ pageSize: '200' }), { status: 'pending' }));
    expect(list.items.find((d: any) => [d.a.id, d.b.id].sort().join() === [x.id, y.id].sort().join())).toMatchObject({ reason: 'name' });
  });

  it('bật tự gộp: cặp trùng SĐT gộp luôn, giữ hồ sơ tạo trước; tắt thì chờ người duyệt', async () => {
    const phone = `08${Date.now().toString().slice(-8)}`;
    const first = await run((tx) => createContact(tx, tenantId, { fullName: 'Hồ sơ đầu', phone }, owner));
    const second = await run((tx) => createContact(tx, tenantId, { fullName: 'Hồ sơ sau', email: `sau.${suffix}@x.vn` }, owner));
    await run((tx) => tx.updateTable('contacts').set({ phone }).where('id', '=', second.id).execute());
    await run((tx) => scanDuplicates(tx));
    expect(await run((tx) => autoMergeDuplicates(tx, tenantId))).toBe(0);
    await run((tx) => updateTenantSettings(tx, tenantId, { autoMergeDuplicates: true }, owner));
    expect(await run((tx) => autoMergeDuplicates(tx, tenantId))).toBeGreaterThanOrEqual(1);
    expect(await run((tx) => getContact(tx, second.id))).toEqual({ id: second.id, mergedInto: first.id });
    expect(await run((tx) => getContact(tx, first.id))).toMatchObject({ email: `sau.${suffix}@x.vn` });
    await run((tx) => updateTenantSettings(tx, tenantId, { autoMergeDuplicates: false }, owner));
  });

  it('phạm vi chi nhánh: thấy khách của chi nhánh khác nếu khách có đơn ở chi nhánh mình', async () => {
    const [b1, b2] = await run(async (tx) => Promise.all(['CN Một', 'CN Hai'].map((name) => tx.insertInto('branches').values({ tenant_id: tenantId, id: newId(), name: `${name} ${suffix}` }).returning('id').executeTakeFirstOrThrow())));
    const c = await run((tx) => createContact(tx, tenantId, { fullName: `Khách CN1 ${suffix}` }, owner, { branchId: b1!.id }));
    const viewer = { scope: 'branch' as const, userId: owner.id, branchId: b2!.id };
    const seen = () => run((tx) => listAll(tx, ListQuery.parse({ q: `Khách CN1 ${suffix}` }), {}, viewer));
    expect((await seen()).total).toBe(0);
    const prod = await run((tx) => tx.insertInto('products').values({ tenant_id: tenantId, id: newId(), sku: `SP${suffix}`, name: 'Áo', price_vnd: 100000, stock: 10 }).returning('id').executeTakeFirstOrThrow());
    await run((tx) => createOrder(tx, tenantId, { contactId: c.id, items: [{ productId: prod.id, quantity: 1 }] }, owner, { branchId: b2!.id }));
    expect((await seen()).total).toBe(1);
  });
});
