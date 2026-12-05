import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createDb, migrate, seedDemo, withTenant, DEMO_TENANT_ID, type Db, type Tx } from '@crm/db';
import type { Actor } from '@crm/contracts';
import {
  applySmsStatus, canContact, contactSms, createContact, createSmsTemplate, handleInboundSms, listSms, listSmsTemplates, markSmsSent, queueSms, recordConsent, renderSms, smsSegments,
} from '../src';

const url = process.env.TEST_DATABASE_URL;
const T = DEMO_TENANT_ID;
const phone = () => `09${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
// 10h sáng giờ Việt Nam và 22h tối
const DAY = new Date('2026-12-05T03:00:00Z');
const NIGHT = new Date('2026-12-05T15:00:00Z');

describe('M16: nội dung và số phần tin', () => {
  it('thay tham số, bỏ dấu khi gửi không dấu, báo thiếu tham số', () => {
    expect(renderSms('Chào {name}, đơn {code} đã xác nhận', { name: 'Hằng', code: 'DH1' }, false)).toBe('Chao Hang, don DH1 da xac nhan');
    expect(renderSms('Chào {name}', { name: 'Hằng' }, true)).toBe('Chào Hằng');
    expect(() => renderSms('Đơn {code} {total}', {}, false)).toThrow(/code, total/);
  });
  it('đếm phần tin: không dấu 160/153, có dấu 70/67', () => {
    expect(smsSegments('a'.repeat(160), false)).toBe(1);
    expect(smsSegments('a'.repeat(161), false)).toBe(2);
    expect(smsSegments('ă'.repeat(70), true)).toBe(1);
    expect(smsSegments('ă'.repeat(135), true)).toBe(3);
  });
});

describe.skipIf(!url)('M16 SMS: gửi theo mẫu, đồng ý nhận tin, trạng thái, từ chối (cần TEST_DATABASE_URL)', () => {
  let db: Db;
  const run = randomUUID().slice(0, 6);
  const u1 = randomUUID();
  const A: Actor = { type: 'user', id: u1 };
  const tx = <R>(fn: (t: Tx) => Promise<R>) => withTenant(db, T, fn);

  beforeAll(async () => {
    db = createDb({ connectionString: url, max: 3 });
    await migrate(db);
    await seedDemo(db);
    await tx((t) => t.insertInto('users').values({ tenant_id: T, id: u1, email: `${u1}@sms.test`, full_name: `SMS ${run}`, role: 'sales', branch_id: null, external_id: null, status: 'active' }).execute());
  });
  afterAll(async () => { await db?.destroy(); });

  it('mẫu mặc định có sẵn; gửi theo mẫu tự điền tên cửa hàng, ghi dòng thời gian; trạng thái nhà mạng không lùi', async () => {
    await tx(async (t) => {
      const tpls = await listSmsTemplates(t, T);
      const order = tpls.find((x) => x.code === 'order_confirmed')!;
      expect(order.params).toEqual(['shop', 'order_code', 'total']);
      const p = phone();
      const c = await createContact(t, T, { fullName: `Khách SMS ${run}`, phone: p }, A);
      const m = await queueSms(t, T, { contactId: c.id, templateId: order.id, params: { order_code: 'DH9', total: '1.200.000d' } }, A, { now: DAY });
      expect(m).toMatchObject({ status: 'queued', to_phone: p, purpose: 'transactional', segments: 1, template_name: 'Xác nhận đơn hàng', created_by_name: `SMS ${run}` });
      expect(m.text).toMatch(/: Don DH9 cua quy khach da duoc xac nhan, tong 1\.200\.000d/);
      const tl = await t.selectFrom('timeline_events').select('kind').where('contact_id', '=', c.id).where('kind', '=', 'sms.sent').execute();
      expect(tl).toHaveLength(1);
      await markSmsSent(t, m.id, { provider: 'mock', externalId: `ext-${m.id}` });
      expect(await applySmsStatus(t, 'mock', { messageId: `ext-${m.id}`, status: 'delivered', at: DAY.toISOString() })).toBe(true);
      expect(await applySmsStatus(t, 'mock', { messageId: `ext-${m.id}`, status: 'sent', at: DAY.toISOString() })).toBe(false);
      const [row] = await contactSms(t, c.id);
      expect(row).toMatchObject({ status: 'delivered' });
      expect(row.delivered_at).not.toBeNull();
    });
  });

  it('tin chăm sóc cần đồng ý và trong khung 8h đến 21h; tin bị chặn ghi lý do, không xếp hàng', async () => {
    await tx(async (t) => {
      const care = await createSmsTemplate(t, T, { code: `cham_soc_${run}`, name: `Chăm sóc ${run}`, body: 'Cam on {name}!', purpose: 'care' });
      const c = await createContact(t, T, { fullName: `Chăm sóc ${run}`, phone: phone() }, A);
      expect(await queueSms(t, T, { contactId: c.id, templateId: care.id }, A, { now: DAY })).toMatchObject({ status: 'skipped', error: 'Khách chưa đồng ý nhận SMS chăm sóc' });
      await recordConsent(t, T, { contactId: c.id, channel: 'sms', purpose: 'care', granted: true, source: 'staff', actor: A });
      expect(await queueSms(t, T, { contactId: c.id, templateId: care.id }, A, { now: NIGHT })).toMatchObject({ status: 'skipped', error: expect.stringMatching(/8h đến 21h/) });
      expect(await queueSms(t, T, { contactId: c.id, templateId: care.id }, A, { now: DAY })).toMatchObject({ status: 'queued', text: `Cam on Cham soc ${run}!` });
      // Số lạ: không có đồng ý thì không gửi tin chăm sóc
      expect(await queueSms(t, T, { phone: phone(), text: 'Uu dai cuoi tuan', purpose: 'care' }, A, { now: DAY })).toMatchObject({ status: 'skipped', error: expect.stringMatching(/chưa có trong danh bạ/) });
      // Tin quá dài
      await expect(queueSms(t, T, { contactId: c.id, text: 'x'.repeat(700) }, A, { now: DAY })).rejects.toThrow(/tối đa 4 phần/);
    });
  });

  it('khách nhắn TC: rút đồng ý SMS chăm sóc, quảng cáo; tin giao dịch vẫn gửi', async () => {
    const p = phone();
    // Ghi đồng ý ở transaction riêng: trong một transaction now() không đổi nên không phân biệt được thứ tự
    const c = await tx(async (t) => {
      const c = await createContact(t, T, { fullName: `Từ chối ${run}`, phone: p }, A);
      await recordConsent(t, T, { contactId: c.id, channel: 'sms', purpose: 'marketing', granted: true, source: 'staff', actor: A });
      return c;
    });
    await tx(async (t) => {
      expect(await handleInboundSms(t, T, { from: p, text: 'xin chào', provider: 'mock' })).toBe(0);
      expect(await handleInboundSms(t, T, { from: p.replace(/^0/, '+84'), text: 'TC', provider: 'mock' })).toBe(1);
      expect(await canContact(t, c.id, 'sms', 'marketing')).toBe(false);
      expect(await canContact(t, c.id, 'sms', 'transactional')).toBe(true);
    });
  });

  it('lọc theo trạng thái, tìm theo nội dung; nhân viên phạm vi riêng chỉ thấy tin mình gửi hoặc khách của mình', async () => {
    await tx(async (t) => {
      const other: Actor = { type: 'user', id: randomUUID() };
      await t.insertInto('users').values({ tenant_id: T, id: other.id, email: `${other.id}@sms.test`, full_name: 'Khác', role: 'sales', branch_id: null, external_id: null, status: 'active' }).execute();
      const c = await createContact(t, T, { fullName: `Lọc ${run}`, phone: phone() }, other);
      const m = await queueSms(t, T, { contactId: c.id, text: `Ma ${run} xin chao` }, other, { now: DAY });
      const all = await listSms(t, { page: 1, pageSize: 20, q: `Ma ${run}` }, { status: 'queued' });
      expect(all.items.map((x) => x.id)).toEqual([m.id]);
      const mine = await listSms(t, { page: 1, pageSize: 20, q: `Ma ${run}` }, {}, { scope: 'own', userId: u1 });
      expect(mine.items).toHaveLength(0);
    });
  });
});
