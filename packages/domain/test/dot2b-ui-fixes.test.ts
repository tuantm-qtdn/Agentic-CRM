import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, migrate, withSystem, withTenant, type Db, type Tx } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  autoContactName, callerCard, cleanTaskTitle, createAppointment, createContact, findOrCreateByIdentity, myTasks, prettyPhone, saveMyName, signupTenant,
} from '../src';

const url = process.env.TEST_DATABASE_URL;

describe('Đợt 2b: tên khách tự đặt, tiêu đề việc (không cần DB)', () => {
  it('K8: khách mới chưa có tên thì đặt tên dễ đọc theo kênh', () => {
    expect(prettyPhone('0912345678')).toBe('0912 345 678');
    expect(prettyPhone('+84912345678')).toBe('+84912345678');
    expect(autoContactName('phone', '0912345678')).toBe('Khách 0912 345 678');
    expect(autoContactName('zalo', '7712349988')).toBe('Khách Zalo …9988');
    expect(autoContactName('messenger', 'psid-001234')).toBe('Khách Messenger …1234');
    expect(autoContactName('email', 'lan@vd.vn')).toBe('Khách lan@vd.vn');
    expect(autoContactName('kenh_la', 'abc12345')).toBe('Khách kenh_la …2345');
  });

  it('K10: tiêu đề việc bỏ giờ hạn và độ gấp, giữ nội dung', () => {
    expect(cleanTaskTitle('Gọi lại chị Lan 3h chiều mai về báo giá sofa, gấp')).toBe('Gọi lại chị Lan về báo giá sofa');
    expect(cleanTaskTitle('gửi báo giá cho anh Nam lúc 9h sáng nay')).toBe('Gửi báo giá cho anh Nam');
    expect(cleanTaskTitle('Nhắc khách ký hợp đồng ngày mai, khẩn')).toBe('Nhắc khách ký hợp đồng');
    expect(cleanTaskTitle('Gặp anh Hùng tối nay')).toBe('Gặp anh Hùng');
    // Không có gì để bỏ thì giữ nguyên; bỏ hết thì giữ tiêu đề gốc
    expect(cleanTaskTitle('Kiểm kho Hà Nội')).toBe('Kiểm kho Hà Nội');
    expect(cleanTaskTitle('gấp')).toBe('Gấp');
  });
});

describe.skipIf(!url)('Đợt 2b trên DB (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  let tenantId: string;
  let owner: Actor;
  let ownerId: string;
  const suffix = Date.now().toString(36);
  const run = <R>(fn: (t: Tx) => Promise<R>) => withTenant(db, tenantId, fn);

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    const r = await withSystem(db, (tx) => signupTenant(tx, { name: `Nội thất 2b ${suffix}`, ownerEmail: `chu.${suffix}@dot2b.vn`, ownerName: 'Chủ', industry: 'furniture' }));
    tenantId = r.tenant.id;
    ownerId = r.owner!.id;
    owner = { type: 'user', id: ownerId };
  });
  afterAll(async () => { await db?.destroy(); });

  it('K8: khách gọi đến lần đầu có tên "Khách 0xxx xxx xxx" và lưu luôn SĐT; khách Zalo có tên theo kênh', async () => {
    const phone = `09${String(Date.now()).slice(-8)}`;
    const a = await run((tx) => findOrCreateByIdentity(tx, tenantId, 'phone', phone, undefined, owner));
    expect(a.created).toBe(true);
    const c = await run((tx) => tx.selectFrom('contacts').select(['full_name', 'phone']).where('id', '=', a.contactId).executeTakeFirstOrThrow());
    expect(c.full_name).toBe(`Khách ${prettyPhone(phone)}`);
    expect(c.phone).toBe(phone);
    const z = await run((tx) => findOrCreateByIdentity(tx, tenantId, 'zalo', `zl${suffix}5566`, '  ', owner));
    const zc = await run((tx) => tx.selectFrom('contacts').select('full_name').where('id', '=', z.contactId).executeTakeFirstOrThrow());
    expect(zc.full_name).toBe('Khách Zalo …5566');
    // Lần sau tìm lại đúng khách, không tạo thêm
    expect((await run((tx) => findOrCreateByIdentity(tx, tenantId, 'phone', phone, undefined, owner))).contactId).toBe(a.contactId);
  });

  it('K7: tự đặt tên hiển thị; tên rỗng, quá ngắn hoặc là email thì báo lỗi', async () => {
    expect(await run((tx) => saveMyName(tx, ownerId, '  Trần   Mạnh  Tuấn '))).toEqual({ fullName: 'Trần Mạnh Tuấn' });
    const u = await run((tx) => tx.selectFrom('users').select('full_name').where('id', '=', ownerId).executeTakeFirstOrThrow());
    expect(u.full_name).toBe('Trần Mạnh Tuấn');
    await expect(run((tx) => saveMyName(tx, ownerId, 'a'))).rejects.toThrow('2 đến 120');
    await expect(run((tx) => saveMyName(tx, ownerId, 'tuan@vd.vn'))).rejects.toThrow('không nhập email');
    await expect(run((tx) => saveMyName(tx, ownerId, 42))).rejects.toThrow();
  });

  it('K4: việc của tôi có lịch hẹn hôm nay; thẻ người gọi có lịch hẹn sắp tới', async () => {
    const phone = `08${String(Date.now()).slice(-8)}`;
    const c = await run((tx) => createContact(tx, tenantId, { fullName: 'Chị Hoa', phone }, owner));
    // Đặt lịch 1 giờ tới (nếu sát nửa đêm VN thì lùi về trước 1 giờ để vẫn trong ngày)
    const now = new Date();
    const vnHour = (now.getUTCHours() + 7) % 24;
    const startsAt = new Date(now.getTime() + (vnHour >= 22 ? -60 : 60) * 60_000);
    const appt = await run((tx) => createAppointment(tx, tenantId, { contactId: c.id, startsAt, durationMinutes: 30, title: 'Tư vấn tủ bếp' }, owner));
    const mine = await run((tx) => myTasks(tx, ownerId));
    expect(mine.appointments.map((a) => a.id)).toContain(appt.id);
    expect(mine.appointments.find((a) => a.id === appt.id)!.contact_name).toBe('Chị Hoa');
    if (vnHour < 22) {
      const card = await run((tx) => callerCard(tx, phone));
      expect(card.appointments!.map((a) => a.title)).toContain('Tư vấn tủ bếp');
    }
    // Lịch đã hủy không hiện
    await run((tx) => tx.updateTable('appointments').set({ status: 'cancelled' }).where('id', '=', appt.id).execute());
    expect((await run((tx) => myTasks(tx, ownerId))).appointments.map((a) => a.id)).not.toContain(appt.id);
  });
});
