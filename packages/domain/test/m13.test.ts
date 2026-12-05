import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, newId, seedDemo, withSystem, withTenant, type Db } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  anonymizeContact, canContact, completeDsr, createContact, createDsr, CreateDsrInput, createUnsubscribeToken, exportContactData, flagOverdueDsr,
  getContact, isOptOutText, listAccessLogs, ListQuery, logAccess, recordConsent, recordInbound, RecordConsentInput, signupTenant, updateContact,
  verifyUnsubscribeToken, withdrawMarketing,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe('M13: nhận diện tin hủy, link hủy nhận tin', () => {
  it('chỉ coi cả tin "HỦY", "stop" là hủy nhận tin, không nhầm "hủy đơn"', () => {
    for (const t of ['HỦY', 'huỷ', ' Hủy! ', 'STOP', 'hủy đăng ký', 'Không nhận tin']) expect(isOptOutText(t)).toBe(true);
    for (const t of ['hủy đơn giúp em', 'stop lại chút', 'không']) expect(isOptOutText(t)).toBe(false);
  });
  it('link hủy nhận tin ký HMAC, sửa một ký tự là hỏng', () => {
    const t = createUnsubscribeToken('khoa-bi-mat-thu-nghiem', 't1', 'c1', 'sms');
    expect(verifyUnsubscribeToken('khoa-bi-mat-thu-nghiem', t)).toEqual({ tenantId: 't1', contactId: 'c1', channel: 'sms' });
    expect(() => verifyUnsubscribeToken('khoa-khac-hoan-toan', t)).toThrow(/không hợp lệ/);
    expect(() => verifyUnsubscribeToken('khoa-bi-mat-thu-nghiem', t.slice(0, -2) + 'xx')).toThrow(/không hợp lệ/);
  });
  it('ghi đồng ý cần mô tả bằng chứng; rút đồng ý thì không', () => {
    expect(RecordConsentInput.safeParse({ channel: 'zalo', purpose: 'marketing', granted: true }).success).toBe(false);
    expect(RecordConsentInput.safeParse({ channel: 'zalo', purpose: 'marketing', granted: true, evidenceNote: 'Form đăng ký thành viên' }).success).toBe(true);
    expect(RecordConsentInput.safeParse({ channel: 'zalo', purpose: 'marketing', granted: false }).success).toBe(true);
    expect(RecordConsentInput.safeParse({ channel: 'fax', purpose: 'marketing', granted: false }).success).toBe(false);
  });
});

describe.skipIf(!url)('M13: đồng ý, yêu cầu của khách, ẩn danh, nhật ký truy cập (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const suffix = Date.now().toString(36);
  let tenantId: string;
  let owner: Actor;
  const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, tenantId, fn);

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Shop M13 ${suffix}`, ownerEmail: `chu.${suffix}@m13.vn`, ownerName: 'Chủ M13' }));
    tenantId = r.tenant.id;
    owner = { type: 'user', id: r.owner!.id };
  });
  afterAll(async () => { await db?.destroy(); });

  it('khách nhắn "HỦY" trên Zalo: rút đồng ý quảng cáo kênh đó ngay, tin giao dịch vẫn gửi', async () => {
    const zaloId = `z${suffix}`;
    const first = await run((tx) => recordInbound(tx, tenantId, { channel: 'zalo', externalUserId: zaloId, externalMessageId: `m1${suffix}`, text: 'Chào shop', displayName: 'Khách Zalo' }));
    await run((tx) => recordConsent(tx, tenantId, { contactId: first.contactId, channel: 'zalo', purpose: 'marketing', granted: true, source: 'web_form' }));
    expect(await run((tx) => canContact(tx, first.contactId, 'zalo', 'marketing'))).toBe(true);
    const r = await run((tx) => recordInbound(tx, tenantId, { channel: 'zalo', externalUserId: zaloId, externalMessageId: `m2${suffix}`, text: 'HỦY' }));
    expect(r.optedOut).toBe(true);
    expect(await run((tx) => canContact(tx, first.contactId, 'zalo', 'marketing'))).toBe(false);
    expect(await run((tx) => canContact(tx, first.contactId, 'zalo', 'transactional'))).toBe(true);
    const events = await run((tx) => tx.selectFrom('outbox').select('topic').where('topic', '=', 'compliance.consent.withdrawn.v1').execute());
    expect(events.length).toBeGreaterThanOrEqual(2);
  });

  it('phiếu yêu cầu: hạn tính theo loại; rút đồng ý làm ngay và đóng phiếu', async () => {
    const c = await run((tx) => createContact(tx, tenantId, { fullName: 'Khách yêu cầu', phone: '0933000111' }, owner));
    const view = await run((tx) => createDsr(tx, tenantId, CreateDsrInput.parse({ contactId: c.id, kind: 'access', receivedVia: 'phone', verification: 'Gọi lại SĐT trong hồ sơ' }), owner));
    expect(Math.round((new Date(view.due_at).getTime() - new Date(view.verified_at).getTime()) / 86_400_000)).toBe(10);
    const erase = await run((tx) => createDsr(tx, tenantId, CreateDsrInput.parse({ contactId: c.id, kind: 'erase', receivedVia: 'in_person', verification: 'Xem CCCD tại quầy' }), owner));
    expect(Math.round((new Date(erase.due_at).getTime() - Date.now()) / 86_400_000)).toBe(20);
    await run((tx) => recordConsent(tx, tenantId, { contactId: c.id, channel: 'sms', purpose: 'marketing', granted: true, source: 'web_form' }));
    const w = await run((tx) => createDsr(tx, tenantId, CreateDsrInput.parse({ contactId: c.id, kind: 'withdraw', receivedVia: 'chat', verification: 'Nhắn từ Zalo đã gắn hồ sơ' }), owner));
    expect(w.status).toBe('completed');
    expect(await run((tx) => canContact(tx, c.id, 'sms', 'marketing'))).toBe(false);
    // Quá hạn: báo một lần
    await run((tx) => tx.updateTable('data_subject_requests').set({ due_at: new Date(Date.now() - 1000) }).where('id', '=', view.id).execute());
    expect(await withSystem(db, (tx) => flagOverdueDsr(tx))).toBeGreaterThanOrEqual(1);
    expect(await withSystem(db, async (tx) => (await tx.selectFrom('data_subject_requests').select('id').where('id', '=', view.id).where('overdue_notified_at', 'is', null).execute()).length)).toBe(0);
    await run((tx) => completeDsr(tx, tenantId, view.id, { result: 'Đã gửi tệp dữ liệu qua email' }, owner));
    await expect(run((tx) => completeDsr(tx, tenantId, view.id, { result: 'lần hai' }, owner))).rejects.toThrow(/đã đóng/);
  });

  it('xuất dữ liệu đủ hồ sơ, đơn, hội thoại; ẩn danh xóa thông tin nhận diện nhưng giữ đơn', async () => {
    const zaloId = `za${suffix}`;
    const inbound = await run((tx) => recordInbound(tx, tenantId, { channel: 'zalo', externalUserId: zaloId, externalMessageId: `ma${suffix}`, text: 'Địa chỉ em ở 12 Lý Thường Kiệt', displayName: 'Trần Văn Ẩn' }));
    const id = inbound.contactId;
    await run((tx) => updateContact(tx, tenantId, id, { phone: '0944555666', email: `an.${suffix}@x.vn` }, owner));
    await run((tx) => tx.insertInto('orders').values({ tenant_id: tenantId, id: newId(), code: `DHA${suffix}`, contact_id: id, status: 'completed', payment_status: 'paid', paid_vnd: 250_000, total_vnd: 250_000 }).execute());
    const data = await run((tx) => exportContactData(tx, id));
    expect(data.profile).toMatchObject({ full_name: 'Trần Văn Ẩn', phone: '0944555666' });
    expect(data.orders.length).toBe(1);
    expect(data.conversations[0]!.messages[0]).toMatchObject({ text: 'Địa chỉ em ở 12 Lý Thường Kiệt' });

    await run((tx) => anonymizeContact(tx, tenantId, id, owner));
    const after = await run((tx) => getContact(tx, id)) as any;
    expect(after).toMatchObject({ full_name: 'Khách đã ẩn danh', phone: null, email: null, identities: [] });
    expect(after.anonymized_at).toBeTruthy();
    expect(after.stats.orderCount).toBe(1);
    const msgs = await run((tx) => tx.selectFrom('messages').select('text').where('conversation_id', '=', inbound.conversationId).execute());
    expect(msgs.every((m) => m.text.startsWith('[Đã xóa'))).toBe(true);
    await expect(run((tx) => updateContact(tx, tenantId, id, { fullName: 'Khôi phục' }, owner))).rejects.toThrow(/ẩn danh/);
    // Khách nhắn lại từ Zalo cũ: danh tính đã xóa nên tạo hồ sơ mới, không gắn lại hồ sơ đã ẩn danh
    const again = await run((tx) => recordInbound(tx, tenantId, { channel: 'zalo', externalUserId: zaloId, externalMessageId: `mb${suffix}`, text: 'Chào' }));
    expect(again.contactId).not.toBe(id);
  });

  it('nhật ký truy cập: chỉ thêm, không sửa, không xóa được', async () => {
    const c = await run((tx) => createContact(tx, tenantId, { fullName: 'Khách xem hồ sơ' }, owner));
    await run((tx) => logAccess(tx, tenantId, owner.id, 'view', c.id));
    const page = await run((tx) => listAccessLogs(tx, ListQuery.parse({}), { contactId: c.id }));
    expect(page.items).toMatchObject([{ action: 'view', contact_id: c.id }]);
    await expect(run((tx) => tx.deleteFrom('data_access_logs').where('contact_id', '=', c.id).execute())).rejects.toThrow(/permission denied/);
    await expect(run((tx) => tx.updateTable('data_access_logs').set({ action: 'export' }).where('contact_id', '=', c.id).execute())).rejects.toThrow(/permission denied/);
  });

  it('rút đồng ý mọi kênh ghi đủ 5 kênh x 2 mục đích', async () => {
    const c = await run((tx) => createContact(tx, tenantId, { fullName: 'Khách rút hết' }, owner));
    await run((tx) => withdrawMarketing(tx, tenantId, c.id, 'all', 'staff', owner));
    const n = await run((tx) => tx.selectFrom('consents').select('id').where('contact_id', '=', c.id).execute());
    expect(n.length).toBe(10);
  });
});
